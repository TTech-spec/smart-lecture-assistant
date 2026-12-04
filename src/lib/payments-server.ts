/**
 * The only payment endpoints the browser can call. Each one decides prices,
 * confirms payments and picks payout accounts on the server.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { finalizePayment, payOutstanding, PaymentError, startPayment } from "./payments-core";
import { adminClient, gateway, platform, requireLecturer, supabaseDb } from "./payments-adapters.server";
import { flutterwaveBanks, flutterwaveIsTestKey, flutterwaveResolveAccount, flutterwaveSecretKey, flutterwaveWebhookHash, usingFlutterwave } from "./flutterwave-server";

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

/** Lecturer: the real account name for a bank code + account number (Flutterwave account lookup). */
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
    if (!usingFlutterwave()) return { ok: false as const, message: "Account check isn't set up: FLUTTERWAVE_SECRET_KEY is missing on the server." };
    const r = await flutterwaveResolveAccount(data.accountNumber, data.bankCode);
    if (r.ok && r.accountName) return { ok: true as const, accountName: r.accountName };
    const msg = r.message || "";
    console.warn("Flutterwave account lookup failed:", msg);
    if (/not found|invalid|does not exist|could not|unable|no account/i.test(msg)) {
      return { ok: false as const, message: "No account found for that number at this bank. Check both and try again." };
    }
    return { ok: false as const, message: `Account check isn't set up right now${flutterwaveIsTestKey() ? " (Flutterwave test key)" : ""}: ${msg.slice(0, 100)}. Type the name exactly as on the account.` };
  });

/** Lecturer: banks and the codes Flutterwave pays out to. */
export const listPayoutBanks = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({ accessToken: z.string().min(10) }).parse(d))
  .handler(async ({ data }) => {
    try { await requireLecturer(adminClient(), data.accessToken); } catch { return { ok: false as const, banks: [] as { code: string; name: string }[] }; }
    if (!usingFlutterwave()) return { ok: false as const, banks: [] as { code: string; name: string }[] };
    try {
      return { ok: true as const, banks: await flutterwaveBanks() };
    } catch (e) {
      console.warn("Flutterwave bank list failed:", e instanceof Error ? e.message : e);
      return { ok: false as const, banks: [] as { code: string; name: string }[] };
    }
  });

/**
 * Lecturer: a plain-language check of the payment setup, plus the exact answer
 * Flutterwave gives for one account lookup. Shows no secrets, only how the key starts.
 */
export const paymentSetupCheck = createServerFn({ method: "POST" })
  .validator((d: unknown) => z.object({
    accessToken: z.string().min(10),
    bankCode: z.string().regex(/^\d{3,6}$/).optional(),
    accountNumber: z.string().regex(/^\d{10}$/).optional(),
  }).parse(d))
  .handler(async ({ data }) => {
    try { await requireLecturer(adminClient(), data.accessToken); } catch { return { ok: false as const, message: "Sign in as a lecturer." }; }
    const key = flutterwaveSecretKey();
    const keyKind = !key ? "missing" : /^FLWSECK_TEST/i.test(key) ? "test" : /^FLWSECK-/i.test(key) ? "live" : /^FLWPUBK/i.test(key) ? "PUBLIC key (wrong one: use the secret key)" : "unknown format";
    const plat = platform();
    const lines: string[] = [
      `Flutterwave key: ${keyKind}${key ? ` (starts with ${key.slice(0, 12)}…, ${key.length} characters)` : ""}`,
      `Webhook secret hash: ${flutterwaveWebhookHash() ? "set" : "not set (add FLUTTERWAVE_WEBHOOK_HASH)"}`,
      `Platform payout account: ${plat ? `••••${plat.account.slice(-4)} at bank ${plat.bank}` : "not set (fee stays in the Flutterwave balance)"}`,
      `Supabase service key: ${process.env.SUPABASE_SERVICE_ROLE_KEY ? "set" : "missing"}`,
    ];
    let lookup: string | null = null;
    if (key) {
      try {
        const banks = await flutterwaveBanks();
        lines.push(`Flutterwave answered: ${banks.length} banks listed (key accepted)`);
      } catch (e) {
        lines.push(`Flutterwave refused the key: ${e instanceof Error ? e.message.slice(0, 160) : "error"}`);
      }
    }
    if (data.bankCode && data.accountNumber && key) {
      const r = await flutterwaveResolveAccount(data.accountNumber, data.bankCode);
      lookup = r.ok ? `Account lookup: ${r.accountName}` : `Account lookup failed: ${(r.message || "").slice(0, 300)}`;
    }
    return { ok: true as const, lines, lookup };
  });
