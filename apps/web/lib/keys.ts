/**
 * API key generation. Mirrors apps/gateway/src/auth.ts — the hash function must
 * stay identical on both sides or issued keys will never authenticate.
 */

const KEY_PREFIX = "sk_live_";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export async function generateApiKey(): Promise<{
  key: string;
  hash: string;
  prefix: string;
  last4: string;
}> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  let body = "";
  for (const b of bytes) body += ALPHABET[b % ALPHABET.length];

  const key = KEY_PREFIX + body;
  return {
    key,
    hash: await sha256Hex(key),
    prefix: key.slice(0, KEY_PREFIX.length + 4),
    last4: key.slice(-4),
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const maskKey = (prefix: string, last4: string): string => `${prefix}${"•".repeat(24)}${last4}`;
