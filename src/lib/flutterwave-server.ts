import type { Gateway } from "./payments-core";

/**
 * Flutterwave payment gateway (v3 API): the only gateway Attendly uses.
 * Secrets are server-only: never put them in a VITE_* variable.
 *
 *   FLUTTERWAVE_SECRET_KEY   Settings → API Keys → Secret key (FLWSECK_TEST-… or FLWSECK-…)
 *   FLUTTERWAVE_WEBHOOK_HASH Settings → Webhooks → Secret hash (any string you choose;
 *                            the same value goes in both places)
 *   PLATFORM_ACCOUNT_NUMBER  Bank account that receives Attendly's ₦50 fee (optional)
 *   PLATFORM_BANK_CODE       Its 3-digit Flutterwave bank code, e.g. 058 for GTBank
 */
const API = "https://api.flutterwave.com/v3";

function clean(v: string | undefined): string {
  return (v || "").trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();
}

export function flutterwaveSecretKey(): string {
  const k = clean(process.env.FLUTTERWAVE_SECRET_KEY);
  return k.includes("REPLACE") ? "" : k;
}

export function flutterwaveWebhookHash(): string {
  return clean(process.env.FLUTTERWAVE_WEBHOOK_HASH);
}

export function usingFlutterwave(): boolean {
  return Boolean(flutterwaveSecretKey());
}

/** Where Attendly's own fee is paid out to; null = keep it in the Flutterwave balance. */
export function platformAccount(): { account: string; bank: string } | null {
  const account = clean(process.env.PLATFORM_ACCOUNT_NUMBER);
  const bank = clean(process.env.PLATFORM_BANK_CODE) || "058";
  return /^\d{10}$/.test(account) ? { account, bank } : null;
}

export function flutterwaveIsTestKey(): boolean {
  return /^FLWSECK_TEST/i.test(flutterwaveSecretKey());
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

async function fw(path: string, init: { method?: string; body?: Record<string, unknown> } = {}): Promise<Json> {
  const key = flutterwaveSecretKey();
  if (!key) throw new Error("Flutterwave is not configured. Add FLUTTERWAVE_SECRET_KEY on Vercel and redeploy.");
  const res = await fetch(API + path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text); } catch { json = { message: text.slice(0, 200) }; }
  if (!res.ok || json.status === "error") {
    throw new Error(`Flutterwave answered HTTP ${res.status}: ${json.message || "unknown error"}`);
  }
  return json;
}

/** Status + amount (kobo) of a payment by our own reference. */
export async function flutterwaveVerify(txRef: string): Promise<{ status: string; amountKobo: number; id?: number }> {
  const json = await fw(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`).catch((e: Error) => {
    // "No transaction was found" = the student never reached the payment page
    if (/not found|no transaction/i.test(e.message)) return { data: { status: "pending", amount: 0 } };
    throw e;
  });
  const d = json.data || {};
  const status = String(d.status || "pending").toLowerCase();
  return {
    status: status === "successful" ? "success" : status, // the word payments-core expects
    amountKobo: Math.round(Number(d.amount || 0) * 100),
    id: d.id,
  };
}

export const flutterwaveClient: Gateway = {
  async initiate(p) {
    const json = await fw("/payments", {
      body: {
        tx_ref: p.ref,
        amount: p.amountNGN,
        currency: "NGN",
        redirect_url: p.callbackUrl,
        customer: { email: p.email, name: p.name },
        customizations: { title: "Attendly", description: p.title },
        meta: { material: p.title },
      },
    });
    const url = json.data?.link;
    if (!url) throw new Error("Flutterwave did not return a checkout link.");
    return url;
  },
  verify: flutterwaveVerify,
  async transfer(p) {
    try {
      const json = await fw("/transfers", {
        body: {
          account_bank: p.bank,
          account_number: p.account,
          amount: p.amountNGN,
          currency: "NGN",
          reference: p.transferRef,
          narration: p.remark.slice(0, 100),
          beneficiary_name: p.accountName,
        },
      });
      const st = String(json.data?.status || "").toUpperCase();
      if (st === "FAILED") return { ok: false, message: json.data?.complete_message || json.message || "Transfer failed" };
      return { ok: true, message: json.message || "Transfer queued" };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "Transfer failed" };
    }
  },
};

/** Confirm a bank account holder's name (Flutterwave bank codes are 3 digits). */
export async function flutterwaveResolveAccount(accountNumber: string, bankCode: string): Promise<{ ok: boolean; accountName?: string; message?: string }> {
  try {
    const json = await fw("/accounts/resolve", { body: { account_number: accountNumber, account_bank: bankCode } });
    const name = json.data?.account_name;
    return name ? { ok: true, accountName: name } : { ok: false, message: json.message || "Account not found" };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Lookup failed" };
  }
}

let banksCache: { at: number; banks: { code: string; name: string }[] } | null = null;

/** Nigerian banks with the codes Flutterwave transfers expect (cached for an hour). */
export async function flutterwaveBanks(): Promise<{ code: string; name: string }[]> {
  if (banksCache && Date.now() - banksCache.at < 3600_000) return banksCache.banks;
  const json = await fw("/banks/NG");
  const banks = ((json.data || []) as { code: string; name: string }[])
    .map((b) => ({ code: String(b.code), name: String(b.name) }))
    .filter((b) => b.code && b.name)
    .sort((a, b) => a.name.localeCompare(b.name));
  banksCache = { at: Date.now(), banks };
  return banks;
}
