/**
 * "Send to Google Sheets": the lecturer signs in with Google once (a Google pop-up), then each tap
 * makes a new Google Sheet in their own Drive with the attendance and opens it.
 *
 * Runs entirely in the browser with Google's own sign-in (Google Identity Services). It needs only a
 * public OAuth Client ID (VITE_GOOGLE_CLIENT_ID on Vercel) — no secret. The "drive.file" permission
 * lets Attendly touch only the sheets it creates, nothing else in the lecturer's Drive.
 */
type TokenResponse = { access_token?: string; expires_in?: number; error?: string };
type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void; callback: (r: TokenResponse) => void };
type Gis = { accounts: { oauth2: { initTokenClient: (o: {
  client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e: { type?: string }) => void;
}) => TokenClient } } };

const CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim();
const SCOPE = "https://www.googleapis.com/auth/drive.file";

let gisLoad: Promise<void> | null = null;
let client: TokenClient | null = null;
let token: { value: string; until: number } | null = null;
let pending: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null;

export const googleSheetsSetUp = () => !!CLIENT_ID;

/** Load Google's sign-in script early (on page open), so the tap can open the pop-up straight away. */
export function prepareGoogleSheets(): Promise<void> {
  if (!CLIENT_ID || typeof window === "undefined") return Promise.resolve();
  if (!gisLoad) {
    gisLoad = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = () => {
        const g = (window as unknown as { google?: Gis }).google;
        if (!g) { reject(new Error("Google sign-in didn't load.")); return; }
        client = g.accounts.oauth2.initTokenClient({
          client_id: CLIENT_ID,
          scope: SCOPE,
          callback: (r) => {
            const p = pending; pending = null;
            if (r.access_token) {
              token = { value: r.access_token, until: Date.now() + ((r.expires_in ?? 3600) - 60) * 1000 };
              p?.resolve(r.access_token);
            } else p?.reject(new Error(r.error === "access_denied" ? "You didn't allow Google Sheets." : "Google sign-in didn't finish."));
          },
          error_callback: (e) => {
            const p = pending; pending = null;
            p?.reject(new Error(e?.type === "popup_closed" ? "The Google window was closed before you finished." : e?.type === "popup_failed_to_open" ? "Your browser blocked the Google window. Allow pop-ups for this site and try again." : "Google sign-in didn't finish."));
          },
        });
        resolve();
      };
      s.onerror = () => { gisLoad = null; reject(new Error("Couldn't load Google sign-in. Check your connection.")); };
      document.head.appendChild(s);
    });
  }
  return gisLoad;
}

/** Must be called straight from a tap, so the Google pop-up isn't blocked. */
function getToken(): Promise<string> {
  if (token && token.until > Date.now()) return Promise.resolve(token.value);
  if (!client) return Promise.reject(new Error("Google is still loading. Wait a second and tap again."));
  return new Promise<string>((resolve, reject) => {
    pending = { resolve, reject };
    client!.requestAccessToken({ prompt: "" });
  });
}

async function google(url: string, init: RequestInit & { json?: unknown }, t: string) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.status === 401) { token = null; throw new Error("Your Google sign-in ran out. Tap again to sign in."); }
  if (!res.ok) {
    const msg = (body?.error as { message?: string } | undefined)?.message ?? `status ${res.status}`;
    if (/has not been used|is disabled/i.test(msg)) throw new Error("Google Sheets isn't switched on for this app yet (turn on the Google Sheets API in Google Cloud).");
    throw new Error(`Google Sheets said: ${msg}`);
  }
  return body ?? {};
}

/** Makes a new Google Sheet with these rows (first row = headings). Returns its web address. */
export async function sendToGoogleSheets(title: string, table: string[][]): Promise<string> {
  if (!CLIENT_ID) throw new Error("Google Sheets needs a one-time setup first (a Google Client ID on Vercel).");
  const t = await getToken();
  const made = await google("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    json: { properties: { title }, sheets: [{ properties: { title: "Attendance", gridProperties: { frozenRowCount: 1 } } }] },
  }, t) as { spreadsheetId: string; spreadsheetUrl: string; sheets?: { properties?: { sheetId?: number } }[] };
  const id = made.spreadsheetId;
  const sheetId = made.sheets?.[0]?.properties?.sheetId ?? 0;
  await google(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/Attendance!A1?valueInputOption=RAW`, {
    method: "PUT", json: { values: table },
  }, t);
  const cols = Math.max(1, table[0]?.length ?? 1);
  await google(`https://sheets.googleapis.com/v4/spreadsheets/${id}:batchUpdate`, {
    method: "POST",
    json: { requests: [
      { repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }, backgroundColor: { red: 0.06, green: 0.24, blue: 0.18 } } },
        fields: "userEnteredFormat(textFormat,backgroundColor)",
      } },
      { autoResizeDimensions: { dimensions: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: cols } } },
    ] },
  }, t).catch(() => null); // looks only; the data is already in
  return made.spreadsheetUrl;
}
