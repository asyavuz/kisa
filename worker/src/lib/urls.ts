// Destination URLs and per-key allowed hosts. See docs/decisions.md §3.

import { getDomain, getPublicSuffix } from "tldts";

export const MAX_URL_LENGTH = 2048;

/** Control characters, space, DEL and backslash are refused before parsing. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const RAW_FORBIDDEN = /[\u0000- \u007f\\]/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export interface AllowEntry {
  /** 'http' allows http and https; 'https' allows https only. */
  scheme: "http" | "https";
  wildcard: boolean;
  /** Punycode, lower case, no trailing dot. */
  host: string;
  /** '' means the scheme's default port. */
  port: string;
}

export interface Destination {
  href: string;
  origin: string;
  host: string;
}

export type DestinationResult = { ok: true; value: Destination } | { ok: false; reason: "invalid" | "host_not_allowed" };

function isIpHost(hostname: string): boolean {
  return hostname.startsWith("[") || IPV4_RE.test(hostname);
}

function hasEmptyLabel(hostname: string): boolean {
  return hostname.split(".").some((l) => l.length === 0);
}

/**
 * Checks a destination. With `allow` null (an administrator), any port and
 * http are permitted, but every other rule still applies.
 */
export function checkDestination(raw: unknown, ownHosts: Set<string>, allow: AllowEntry[] | null): DestinationResult {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL_LENGTH || RAW_FORBIDDEN.test(raw)) {
    return { ok: false, reason: "invalid" };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "invalid" };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "invalid" };

  let hostname = url.hostname;
  if (hostname.endsWith(".")) {
    hostname = hostname.slice(0, -1);
    url.hostname = hostname;
  }
  if (hostname.length === 0 || !hostname.includes(".") || hasEmptyLabel(hostname) || isIpHost(hostname)) {
    return { ok: false, reason: "invalid" };
  }
  if (ownHosts.has(hostname)) return { ok: false, reason: "invalid" };

  const href = url.href;
  if (href.length > MAX_URL_LENGTH) return { ok: false, reason: "invalid" };

  if (allow !== null && !allowed(allow, url.protocol, hostname, url.port)) {
    return { ok: false, reason: "host_not_allowed" };
  }
  return { ok: true, value: { href, origin: url.origin, host: hostname } };
}

function allowed(entries: AllowEntry[], protocol: string, hostname: string, port: string): boolean {
  // The registrable domain, with the private suffixes of hosting services: the
  // name its owner registered, such as bucket.s3.amazonaws.com or example.com.
  let registrable: string | null | undefined;
  return entries.some((e) => {
    if (protocol === "http:" && e.scheme !== "http") return false;
    if (e.port !== port) return false;
    if (!e.wildcard) return hostname === e.host;
    if (!hostname.endsWith(`.${e.host}`)) return false;
    // A wildcard reaches only names under one registrant: its base must be the
    // destination's registrable domain or below it. *.amazonaws.com must not
    // reach strangers-bucket.s3.amazonaws.com, which anyone can create.
    registrable ??= getDomain(hostname, { allowPrivateDomains: true });
    return registrable !== null && (e.host === registrable || e.host.endsWith(`.${registrable}`));
  });
}

/** True if a stored URL's current host is allowed for the key. */
export function urlAllowed(entries: AllowEntry[], href: string): boolean {
  try {
    const u = new URL(href);
    return allowed(entries, u.protocol, u.hostname, u.port);
  } catch {
    return false;
  }
}

// The host part takes no character that URL parsing would treat as the end of the host or as
// user information (?, #, @, a backslash, %): "example.com@evil.example" must be refused, not read as
// evil.example.
const ENTRY_RE = /^(?:(https?):\/\/)?(\*\.)?([^/:*\s?#@\\%]+)(?::(\d{1,5}))?$/i;

/** Parses one allowlist entry, or returns null if it is not acceptable. */
export function parseAllowEntry(raw: string, ownHosts: Set<string>): AllowEntry | null {
  const m = ENTRY_RE.exec(raw.trim());
  if (!m) return null;
  const scheme = (m[1] ?? "https").toLowerCase() as "http" | "https";
  const wildcard = m[2] !== undefined;
  let host: string;
  try {
    host = new URL(`https://${m[3] ?? ""}`).hostname;
  } catch {
    return null;
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!entryHostAcceptable(host, wildcard, ownHosts)) return null;
  const port = entryPort(m[4], scheme);
  return port === null ? null : { scheme, wildcard, host, port };
}

function entryHostAcceptable(host: string, wildcard: boolean, ownHosts: Set<string>): boolean {
  if (!host.includes(".") && !wildcard) return false;
  if (host.length === 0 || hasEmptyLabel(host) || isIpHost(host) || ownHosts.has(host)) return false;
  const suffix = getPublicSuffix(host, { allowPrivateDomains: true });
  // A wildcard over a public suffix (ICANN or private, such as github.io)
  // would let anyone who can register a name there use the short domain.
  if (wildcard) return suffix !== null && suffix !== host;
  return suffix !== host;
}

/** The port of an entry, "" for the scheme's default, or null if it is out of range. */
function entryPort(raw: string | undefined, scheme: "http" | "https"): string | null {
  if (!raw) return "";
  const n = Number(raw);
  if (n < 1 || n > 65535) return null;
  if ((scheme === "https" && n === 443) || (scheme === "http" && n === 80)) return "";
  return String(n);
}

export function formatAllowEntry(e: AllowEntry): string {
  const scheme = e.scheme === "http" ? "http://" : "";
  const star = e.wildcard ? "*." : "";
  const port = e.port ? ":" + e.port : "";
  return scheme + star + e.host + port;
}

/** Parses the stored JSON array; entries that no longer parse are dropped. */
export function loadAllowList(json: string, ownHosts: Set<string>): AllowEntry[] {
  try {
    const arr: unknown = JSON.parse(json);
    if (!Array.isArray(arr)) return [];
    return arr.flatMap((s) => (typeof s === "string" ? [parseAllowEntry(s, ownHosts)].filter((e): e is AllowEntry => e !== null) : []));
  } catch {
    return [];
  }
}

/**
 * Parses a bare origin for rewrite-origin: scheme, host and optional port,
 * with nothing after it except an optional '/'.
 */
export function parseOrigin(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300 || RAW_FORBIDDEN.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password || u.search || u.hash || u.pathname !== "/") return null;
  if (/[?#@]/.test(raw)) return null;
  const host = u.hostname;
  if (!host.includes(".") || host.endsWith(".") || hasEmptyLabel(host) || isIpHost(host)) return null;
  return u.origin;
}
