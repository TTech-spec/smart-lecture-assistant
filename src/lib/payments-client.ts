/** Browser-side helpers for paid materials. Money is only ever moved on the server. */
export { calcFees, GATEWAY_RATE, GATEWAY_FEE_CAP, PLATFORM_FEE } from "./payment-fees";

// ── Purchase tokens (this phone's proof of purchase) ─────────────────────────
const TOKENS_KEY = "att.material.tokens.v1";

function loadTokens(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try { return JSON.parse(localStorage.getItem(TOKENS_KEY) || "{}"); } catch { return {}; }
}

export function savePurchaseToken(materialId: string, token: string) {
  const all = loadTokens();
  all[materialId] = token;
  try { localStorage.setItem(TOKENS_KEY, JSON.stringify(all)); } catch { /* ignore */ }
}

export function getPurchaseToken(materialId: string): string | null {
  return loadTokens()[materialId] ?? null;
}

/**
 * Whether this phone holds a purchase token for the material. A token
 * typed in by hand doesn't help: the server checks it before handing out
 * the file link.
 */
export function hasUserPaidForMaterial(materialId: string, _matricNumber?: string): boolean {
  return Boolean(getPurchaseToken(materialId));
}

// ── Nigerian banks (Flutterwave codes) ───────────────────────────────────────
/**
 * Fallback list for the bank selector, with the 3-digit CBN codes Flutterwave
 * uses for transfers. The Materials page replaces it with the live list from
 * Flutterwave (listPayoutBanks) when the server is set up.
 */
export const NG_BANKS: { code: string; name: string }[] = [
  { code: "044", name: "Access Bank" },
  { code: "023", name: "Citibank" },
  { code: "050", name: "Ecobank" },
  { code: "214", name: "FCMB" },
  { code: "070", name: "Fidelity Bank" },
  { code: "011", name: "First Bank" },
  { code: "103", name: "Globus Bank" },
  { code: "058", name: "Guaranty Trust Bank (GTBank)" },
  { code: "030", name: "Heritage Bank" },
  { code: "301", name: "Jaiz Bank" },
  { code: "082", name: "Keystone Bank" },
  { code: "50211", name: "Kuda MFB" },
  { code: "076", name: "Polaris Bank" },
  { code: "101", name: "Providus Bank" },
  { code: "221", name: "Stanbic IBTC Bank" },
  { code: "068", name: "Standard Chartered" },
  { code: "232", name: "Sterling Bank" },
  { code: "100", name: "SunTrust Bank" },
  { code: "302", name: "Taj Bank" },
  { code: "102", name: "Titan Trust Bank" },
  { code: "033", name: "UBA" },
  { code: "032", name: "Union Bank" },
  { code: "215", name: "Unity Bank" },
  { code: "035", name: "Wema Bank (ALAT)" },
  { code: "057", name: "Zenith Bank" },
];

export const OTHER_BANK = "__other__";
