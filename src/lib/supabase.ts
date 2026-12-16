import { createClient } from "@supabase/supabase-js";

// Support both VITE_ and NEXT_PUBLIC_ prefixes for flexibility
const url = (import.meta.env.VITE_SUPABASE_URL || import.meta.env.NEXT_PUBLIC_SUPABASE_URL) as string | undefined;
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) as string | undefined;

// Debug logging to check if env vars are loaded
if (typeof window !== "undefined") {
  console.log("Supabase URL:", url ? "SET" : "NOT SET");
  console.log("Supabase Key:", key ? "SET" : "NOT SET");
  console.log("URL value:", url);
}

const configured = Boolean(url && key && !url.includes("your-project-id"));

function makeClient() {
  if (!configured) {
    console.error("Supabase not configured: URL or key missing");
    return null;
  }
  try {
    const client = createClient(url!, key!, { 
      auth: { 
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
      // Database functions are small and quick. Give up after 20 s rather than
      // leave a request hanging for minutes, which piles up when the database is busy.
      global: {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (!init?.signal && u.includes("/rest/v1/rpc/") && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
            return fetch(input, { ...init, signal: AbortSignal.timeout(20_000) });
          }
          return fetch(input, init);
        },
      },
    });
    console.log("Supabase client created successfully");
    return client;
  } catch (err) {
    console.error("Failed to create Supabase client:", err);
    return null;
  }
}

export const supabase = makeClient();

/**
 * Check an email + password without touching the signed-in session (used
 * before changing email or password). A throwaway client that stores nothing.
 */
export async function passwordIsCorrect(email: string, password: string): Promise<{ ok: boolean; message?: string }> {
  if (!configured) return { ok: false, message: "Supabase isn't configured." };
  const temp = createClient(url!, key!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "attendly-password-check" },
  });
  const { error } = await temp.auth.signInWithPassword({ email, password });
  return error ? { ok: false, message: error.message } : { ok: true };
}
