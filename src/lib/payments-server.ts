/**
 * The only payment endpoints the browser can call. Each one decides prices,
 * confirms payments and picks payout accounts on the server.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { finalizePayment, payOutstanding, PaymentError, startPayment } from "./payments-core";
import { adminClient, gateway, platform, requireLecturer, supabaseDb } from "./payments-adapters.server";
import { flutterwaveResolveAccount, usingFlutterwave } from "./flutterwave-server";
import { squadFetch } from "./squad-server";

const PAID_PREFIX = "storage:materials-paid/";

/** Student: start paying for a material (amount comes from the database). */
export const startMaterialPayment = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    materialId: z.string().min(1).max(100),
    matric: z.string().min(3).max(40),
    name: z.string().min(1).max(120),
    phone: z.string().min(1).max(30),
    origin: z.string().url().max(200),
  }).parse(d))
  .handler(async ({ data }) => {
    try {
      const db = supabaseDb(adminClient());
      const callbackUrl = `${new URL(data.origin).origin}/materials`;
      const r = await startPayment(db, gateway(), { materialId: data.materialId, matric: data.matric, name: data.name, phone: data.phone, callbackUrl });
      return { ok: true as const, ...r };
    } catch (e) {
      return { ok: false as const, code: e instanceof PaymentError ? e.code : "error", message: e instanceof Error ? e.message : "Could not start payment." };
    }
  });

/** Student: has this payment gone through? Returns an access token once it has. */
export const confirmMaterialPayment = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ transactionRef: z.string().min(5).max(80) }).parse(d))
  .handler(async ({ data }) => {
    const db = supabaseDb(adminClient());
    return finalizePayment(db, gateway(), data.transactionRef, platform());
  });

/** Student: a short-lived link to a paid file, for a valid purchase token. */
export const getMaterialLink = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ materialId: z.string().min(1).max(100), accessToken: z.string().min(20).max(100) }).parse(d))
  .handler(async ({ data }) => {
    const sb = adminClient();
    const db = supabaseDb(sb);
    if (!(await db.findPurchase(data.materialId, data.accessToken))) return { ok: false as const, message: "No purchase found for this material." };
    const m = await db.getMaterial(data.materialId);
    if (!m) return { ok: false as const, message: "Material not found." };
    if (m.url.startsWith(PAID_PREFIX)) {
      const { data: signed, error } = await sb.storage.from("materials-paid").createSignedUrl(m.url.slice(PAID_PREFIX.length), 60 * 10);
      if (error || !signed) return { ok: false as const, message: "Could not open the file. Try again." };
      return { ok: true as const, url: signed.signedUrl };
    }
    return { ok: true as const, url: m.url };
  });

/** Lecturer: earnings, money still owed, and recent payouts. */
export const lecturerPaymentsSummary = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }) => {
    const sb = adminClient();
    try { await requireLecturer(sb, data.accessToken); } catch (e) { return { ok: false as const, message: e instanceof Error ? e.message : "not_lecturer" }; }
    const sales = (await sb.from("squad_payment_records").select("lecturer_amount, lecturer_paid").eq("status", "successful")).data ?? [];
    const payouts = (await sb.from("payouts").select("kind, amount, status, account_number, created_at, message").order("created_at", { ascending: false }).limit(15)).data ?? [];
    const earned = sales.reduce((t, s) => t + Number(s.lecturer_amount), 0);
    const owed = sales.filter((s) => !s.lecturer_paid).reduce((t, s) => t + Number(s.lecturer_amount), 0);
    return {
      ok: true as const,
      earned, salesCount: sales.length,
      owed, owedCount: sales.filter((s) => !s.lecturer_paid).length,
      payouts: payouts.map((p) => ({ ...p, account_number: p.account_number ? `••••${String(p.account_number).slice(-4)}` : null })),
    };
  });

/** Lecturer: pay out every sale whose automatic payout didn't go through. */
export const lecturerPayOutstanding = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }) => {
    const sb = adminClient();
    try { await requireLecturer(sb, data.accessToken); } catch (e) { return { ok: false as const, message: e instanceof Error ? e.message : "not_lecturer" }; }
    const r = await payOutstanding(supabaseDb(sb), gateway());
    return { ok: true as const, ...r };
  });

/** Lecturer: the real account name for a bank code + account number (Squad account lookup). */
export const lookupBankAccount = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    bankCode: z.string().regex(/^\d{3,6}$/),
    accountNumber: z.string().regex(/^\d{10}$/),
  }).parse(d))
  .handler(async ({ data }) => {
    try {
      await requireLecturer(adminClient(), data.accessToken);
    } catch (e) {
      return { ok: false as const, message: e instanceof Error && /SERVICE_ROLE/.test(e.message) ? e.message : "Sign in as a lecturer to check accounts." };
    }
    if (usingFlutterwave()) {
      const r = await flutterwaveResolveAccount(data.accountNumber, data.bankCode);
      if (r.ok && r.accountName) return { ok: true as const, accountName: r.accountName };
      const msg = r.message || "";
      const notFound = /not found|invalid|does not exist|could not|unable/i.test(msg);
      return { ok: false as const, message: notFound ? "No account found for that number at this bank. Check both and try again." : `Account check isn't set up right now: ${msg.slice(0, 100)}. Type the name exactly as on the account.` };
    }
    try {
      const json = await squadFetch("/payout/account/lookup", { bank_code: data.bankCode, account_number: data.accountNumber }) as { data?: { account_name?: string } };
      const name = json.data?.account_name?.trim();
      if (!name) return { ok: false as const, message: "No account found for that number at this bank." };
      return { ok: true as const, accountName: name };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      console.warn("Squad account lookup failed:", msg);
      if (/secret key not configured/i.test(msg)) return { ok: false as const, message: "Account check isn't set up: SQUAD_SECRET_KEY is missing on the server." };
      // Only say "no account" when the bank really said so; anything else is a problem on our side
      const notFound = /account.*(not found|invalid|does not exist|not exist)|invalid account|could not (resolve|verify)|unable to (resolve|verify|validate)|no record/i.test(msg);
      if (notFound) return { ok: false as const, message: "No account found for that number at this bank. Check both and try again." };
      const test = /^sandbox_/i.test((process.env.SQUAD_SECRET_KEY || "").trim());
      if (/key|unauthori[sz]ed|forbidden|merchant|permission|not (enabled|allowed|activated)|kyc/i.test(msg)) {
        return { ok: false as const, message: `Account check isn't set up: Squad refused the request (${msg.slice(0, 80)}).${test ? " The Squad key on the server is a test (sandbox) key." : ""}` };
      }
      return { ok: false as const, message: `Account check isn't set up right now${test ? " (Squad test key)" : ""}: ${msg.slice(0, 80) || "the bank service didn't answer"}. Type the name exactly as on the account.` };
    }
  });

/**
 * Lecturer: a plain-language check of the payment setup, plus the exact answer
 * Squad gives for one account lookup. Shows no secrets, only how the key starts.
 */
export const paymentSetupCheck = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    bankCode: z.string().regex(/^\d{3,6}$/).optional(),
    accountNumber: z.string().regex(/^\d{10}$/).optional(),
  }).parse(d))
  .handler(async ({ data }) => {
    try { await requireLecturer(adminClient(), data.accessToken); } catch { return { ok: false as const, message: "Sign in as a lecturer." }; }
    const raw = (process.env.SQUAD_SECRET_KEY || "").trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();
    const keyKind = !raw ? "missing" : /^sandbox_/i.test(raw) ? "test (sandbox)" : /^sk_/i.test(raw) ? "live" : /^pk_/i.test(raw) ? "PUBLIC key (wrong one: use the secret key)" : "unknown format";
    const host = /^sandbox_/i.test(raw) ? "sandbox-api-d.squadco.com" : /^sk_/i.test(raw) ? "api-d.squadco.com" : ((process.env.SQUAD_ENV || "sandbox").toLowerCase() === "production" ? "api-d.squadco.com" : "sandbox-api-d.squadco.com");
    const plat = platform();
    const lines: string[] = [
      `Squad key: ${keyKind}${raw ? ` (starts with ${raw.slice(0, 4)}…, ${raw.length} characters)` : ""}`,
      `Squad server used: ${host}`,
      `Merchant ID for transfers: ${(process.env.SQUAD_MERCHANT_ID || "").trim() ? "set" : "not set"}`,
      `Platform payout account: ${plat ? `••••${plat.account.slice(-4)} at bank ${plat.bank}` : "not set"}`,
    ];
    let lookup: string | null = null;
    if (data.bankCode && data.accountNumber && raw) {
      try {
        const res = await fetch(`https://${host}/payout/account/lookup`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${raw}` },
          body: JSON.stringify({ bank_code: data.bankCode, account_number: data.accountNumber }),
        });
        const text = await res.text();
        lookup = `Squad answered HTTP ${res.status}: ${text.slice(0, 300)}`;
      } catch (e) {
        lookup = `Couldn't reach Squad: ${e instanceof Error ? e.message : "network error"}`;
      }
    }
    return { ok: true as const, lines, lookup };
  });
