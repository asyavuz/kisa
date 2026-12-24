// Identifiers of iPhone and Android apps, and the slug patterns whose links they open.
// See docs/decisions.md §2 ("Mobile apps").

import { SEALED_MIN_SLUG } from "./paths";

export type Platform = "ios" | "android";

export const MAX_PATTERNS = 10;
export const MAX_FINGERPRINTS = 5;
/** Shorter than any sealed slug, and '*' is refused, so that no pattern can match a sealed link. */
export const MAX_PATTERN_LENGTH = SEALED_MIN_SLUG - 1;

const PATTERN_RE = /^[a-z0-9?-]+$/;
/** A team ID and a bundle ID: 'ABCDE12345.com.example.app'. */
const IOS_RE = /^[A-Z0-9]{10}(?:\.[A-Za-z0-9-]+)+$/;
const IOS_MAX = 166;
/** A package name: 'com.example.app'. */
const ANDROID_RE = /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/;
const ANDROID_MAX = 255;
const FINGERPRINT_RE = /^(?:[0-9A-F]{64}|[0-9A-F]{2}(?::[0-9A-F]{2}){31})$/;

export function isPlatform(v: unknown): v is Platform {
  return v === "ios" || v === "android";
}

/** The identifier, trimmed, or null if the platform has no such identifier. */
export function parseIdentifier(platform: Platform, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  const [re, max] = platform === "ios" ? [IOS_RE, IOS_MAX] : [ANDROID_RE, ANDROID_MAX];
  return id.length <= max && re.test(id) ? id : null;
}

/** 1 to `max` different strings, each through `one`; null if any is refused. */
function parseList(raw: unknown, max: number, one: (s: string) => string | null): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<string>();
  for (const item of raw) {
    const v = typeof item === "string" ? one(item.trim()) : null;
    if (v === null) return null;
    out.add(v);
  }
  return out.size >= 1 && out.size <= max ? [...out] : null;
}

/** Slug patterns, in lower case: '?' is any one character, everything else is itself. */
export function parsePatterns(raw: unknown): string[] | null {
  return parseList(raw, MAX_PATTERNS, (s) => {
    const p = s.toLowerCase();
    return p.length <= MAX_PATTERN_LENGTH && PATTERN_RE.test(p) ? p : null;
  });
}

/** Whether a slug, in lower case, has a pattern's shape. */
export function matchesPattern(pattern: string, slug: string): boolean {
  return pattern.length === slug.length && Array.from(pattern).every((c, i) => c === "?" || c === slug[i]);
}

/** SHA-256 certificate fingerprints, as Android writes them: upper case, with colons. */
export function parseFingerprints(raw: unknown): string[] | null {
  return parseList(raw, MAX_FINGERPRINTS, (s) => {
    const f = s.toUpperCase();
    return FINGERPRINT_RE.test(f) ? (f.replaceAll(":", "").match(/../g) ?? []).join(":") : null;
  });
}
