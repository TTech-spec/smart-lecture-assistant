/** Fee maths shared by the browser (display) and the server (what is charged). */
// ── Flutterwave (Nigeria) ──────────────────────────────────────────────────────
// Collections: 1.4% of the amount, capped at ₦2,000 (local cards, bank transfer, USSD)
export const GATEWAY_RATE    = 0.014;
export const GATEWAY_FEE_CAP = 2000;   // ₦
// Payouts (bank transfer to the lecturer): ₦10.75 up to ₦5,000, ₦26.88 up to ₦50,000, ₦53.75 above
export function transferFeeFor(amountNGN: number): number {
  return amountNGN <= 5000 ? 11 : amountNGN <= 50000 ? 27 : 54;
}
// Attendly's own fee on every sale (also covers the platform's payout transfer)
export const PLATFORM_FEE    = 50;     // ₦

/**
 * Given the lecturer's listed price (what they want to receive),
 * return the full breakdown of what the student pays.
 *
 *  Student pays = lecturerPrice + platformFee + transferFee + gatewayFee
 *  gatewayFee   = 1.4% of (lecturerPrice + platformFee + transferFee), capped ₦2,000
 */
export function calcFees(lecturerPrice: number): {
  lecturerPrice: number;
  platformFee: number;
  transferFee: number;
  gatewayFee: number;
  totalCharge: number;
} {
  const transferFee = transferFeeFor(lecturerPrice);
  const base        = lecturerPrice + PLATFORM_FEE + transferFee;
  const gatewayFee  = Math.min(Math.ceil(base * GATEWAY_RATE), GATEWAY_FEE_CAP);
  return { lecturerPrice, platformFee: PLATFORM_FEE, transferFee, gatewayFee, totalCharge: base + gatewayFee };
}
