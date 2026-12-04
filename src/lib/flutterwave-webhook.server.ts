import { finalizePayment } from "./payments-core";
import { adminClient, gateway, platform, supabaseDb } from "./payments-adapters.server";
import { flutterwaveVerify, flutterwaveWebhookHash, usingFlutterwave } from "./flutterwave-server";

/**
 * POST /api/flutterwave/webhook — wired in src/server.ts next to the Squad one.
 *
 * Flutterwave sends the "Secret hash" from Settings → Webhooks in the
 * `verif-hash` header. We check it, then ask Flutterwave's API for the real
 * status before moving any money, so a forged body can't unlock a material.
 */
export async function handleFlutterwaveWebhook(request: Request): Promise<Response> {
  if (!usingFlutterwave()) return new Response("Flutterwave not configured", { status: 500 });
  const hash = flutterwaveWebhookHash();
  if (!hash) return new Response("FLUTTERWAVE_WEBHOOK_HASH not set", { status: 500 });

  const given = request.headers.get("verif-hash") || "";
  if (!given || given !== hash) {
    console.error("Flutterwave webhook: bad verif-hash");
    return new Response("Invalid signature", { status: 401 });
  }

  let payload: { event?: string; data?: { tx_ref?: string; status?: string } };
  try {
    payload = await request.json();
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  const ref = payload.data?.tx_ref;
  const status = String(payload.data?.status || "").toLowerCase();
  if (payload.event !== "charge.completed" || status !== "successful" || !ref) {
    return new Response("ok", { status: 200 }); // nothing to do; don't make Flutterwave retry
  }

  try {
    // Never trust the body alone: confirm with Flutterwave first
    const v = await flutterwaveVerify(ref);
    if (v.status !== "success") return new Response("ok", { status: 200 });
    const r = await finalizePayment(supabaseDb(adminClient()), gateway(), ref, platform());
    if (r.state !== "success") console.warn(`Flutterwave webhook: ${ref} → ${r.state}`);
  } catch (err) {
    console.error("Flutterwave webhook finalize failed:", err);
    return new Response("retry", { status: 500 });
  }
  return new Response("ok", { status: 200 });
}
