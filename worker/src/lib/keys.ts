// API keys: kisa_<12 base32 key id>_<43 base62 secret>. See docs/decisions.md §5.

import { fromHex, randomBase32, randomSecret, sha256Hex } from "./encoding";

const KEY_RE = /^kisa_([a-z2-7]{12})_([0-9A-Za-z]{43})$/;

export interface NewKey {
  id: string;
  /** The full key, shown to the administrator once and never stored. */
  key: string;
  /** Hex SHA-256 of the full key: the only thing stored. */
  hash: string;
}

export async function generateKey(): Promise<NewKey> {
  const id = randomBase32(12);
  const key = `kisa_${id}_${randomSecret()}`;
  return { id, key, hash: await sha256Hex(key) };
}

/** Returns the key ID if `key` is well formed, otherwise null. */
export function parseKeyId(key: string): string | null {
  const m = KEY_RE.exec(key);
  return m ? (m[1] ?? null) : null;
}

const DUMMY = new Uint8Array(32);

/**
 * Compares the SHA-256 of `key` with a stored hex hash in constant time.
 * With no stored hash, compares against a dummy so timing doesn't reveal
 * whether the key ID exists.
 */
export async function keyMatches(key: string, storedHex: string | null): Promise<boolean> {
  const actual = fromHex(await sha256Hex(key));
  const stored = storedHex ? fromHex(storedHex) : null;
  const expected = stored?.length === 32 ? stored : DUMMY;
  if (actual?.length !== 32) return false;
  const same = crypto.subtle.timingSafeEqual(actual, expected);
  return same && expected !== DUMMY;
}
