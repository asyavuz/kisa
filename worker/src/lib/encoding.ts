// Random identifiers and encodings.

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Generated-slug alphabet: no 0, 1, i, l or o. 31 characters. */
export const SLUG_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

/** Lower-case base32 (a-z2-7), 5 bits per character, no bias. */
export function randomBase32(length: number): string {
  let out = "";
  for (const b of randomBytes(length)) out += BASE32.charAt(b & 31);
  return out;
}

/** Characters from `alphabet` by rejection sampling, so there is no modulo bias. */
export function randomFrom(alphabet: string, length: number): string {
  const n = alphabet.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < limit && out.length < length) out += alphabet.charAt(b % n);
    }
  }
  return out;
}

/** 32 random bytes as base62, zero-padded to 43 characters (62^43 > 2^256). */
export function randomSecret(): string {
  let n = 0n;
  for (const b of randomBytes(32)) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = BASE62.charAt(Number(n % 62n)) + out;
    n /= 62n;
  }
  return out.padStart(43, "0");
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (const b of u) out += b.toString(16).padStart(2, "0");
  return out;
}

export function fromHex(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCodePoint(b);
  let out = btoa(bin).replaceAll("+", "-").replaceAll("/", "_");
  while (out.endsWith("=")) out = out.slice(0, -1);
  return out;
}

export function base64UrlDecode(text: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(bin, (c) => c.codePointAt(0) ?? 0);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function newLinkId(): string {
  return `lnk_${randomBase32(12)}`;
}

export function newMobileId(): string {
  return `mob_${randomBase32(12)}`;
}

export function newAdminId(): string {
  return `adm_${randomBase32(12)}`;
}
