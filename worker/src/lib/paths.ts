// Short-path grammar and name rules. See docs/decisions.md §2.

/** One or two segments of [A-Za-z0-9-]{1,64}, with an optional trailing slash. */
const PATH_RE = /^\/([A-Za-z0-9-]{1,64})(?:\/([A-Za-z0-9-]{1,64}))?\/?$/;
export const SLUG_INPUT_RE = /^[A-Za-z0-9-]{1,64}$/;
export const PREFIX_RE = /^[a-z0-9]{1,4}$/;
export const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const RESERVED = ["api", "www", "admin", "robots"] as const;
export const SEALED_MIN_SLUG = 26;
export const GENERATED_LENGTH = 7;

function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Parses a request pathname into a registry path ('x7k2p9q' or 'k/a1b2').
 * Returns null for anything outside the grammar, without decoding: '%',
 * non-ASCII, dots and extra segments never match.
 */
export function parseShortPath(pathname: string): string | null {
  const m = PATH_RE.exec(pathname);
  if (!m) return null;
  const first = asciiLower(m[1] ?? "");
  return m[2] === undefined ? first : `${first}/${asciiLower(m[2])}`;
}

/** Validates and lower-cases a caller-supplied slug. */
export function normaliseSlug(slug: string): string | null {
  return SLUG_INPUT_RE.test(slug) ? asciiLower(slug) : null;
}

export function slugOf(path: string): string {
  const i = path.indexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}
