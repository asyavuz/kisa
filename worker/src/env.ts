// Bindings and configuration. See docs/decisions.md §1 and §9.

import { checkDestination } from "./lib/urls";

export interface Bindings {
  DB: D1Database;
  VISITS?: AnalyticsEngineDataset;
  VISITS_SQL?: AnalyticsSQLBinding;
  RL_KEY?: RateLimit;
  RL_HEAVY?: RateLimit;
  SHORT_HOST: string;
  SHORT_HOST_ALIASES?: string;
  API_HOST: string;
  ADMIN_HOST: string;
  ADMIN_EMAILS?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ACCESS_IDPS?: string;
  HOME_URL?: string;
  NOT_FOUND_URL?: string;
  DEV_ADMIN_EMAIL?: string;
}

export interface Config {
  shortHost: string;
  shortAliases: string[];
  apiHost: string;
  adminHost: string;
  /** Every host this installation answers on; destinations may never point here. */
  ownHosts: Set<string>;
  adminEmails: string[];
  access: { teamDomain: string; aud: string; idps: string[] } | null;
  homeUrl: string | null;
  notFoundUrl: string | null;
  /** Settings that are set but can't be used, and so are ignored: the panel tells the owners. */
  ignoredSettings: string[];
  /** Set only when ADMIN_HOST is a .localhost name (local development). */
  devAdminEmail: string | null;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * A host setting as requests name it: lower case, without a final dot, and a Unicode name in
 * punycode (kısa.example becomes xn--ksa-…), which is how the Host header carries it.
 */
function host(value: string | undefined): string {
  const v = (value ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!/^[^\s/?#@\\:]+$/.test(v)) return v;
  try {
    return new URL(`https://${v}`).hostname;
  } catch {
    return v;
  }
}

/**
 * HOME_URL or NOT_FOUND_URL: an http or https URL that doesn't lead back to the short host, or
 * null. A value that can't be used is ignored and named in `ignored`: one without a scheme or
 * pointing at the short host would send visitors round in a loop.
 */
function redirectSetting(name: string, value: string | undefined, shortHosts: Set<string>, ignored: string[]): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const checked = checkDestination(v, shortHosts, null);
  if (checked.ok) return checked.value.href;
  ignored.push(name);
  return null;
}

export function isLocalHost(name: string): boolean {
  return name === "localhost" || name.endsWith(".localhost");
}

export function readConfig(env: Bindings): Config {
  const shortHost = host(env.SHORT_HOST);
  const apiHost = host(env.API_HOST);
  const adminHost = host(env.ADMIN_HOST);
  const shortAliases = list(env.SHORT_HOST_ALIASES).map(host);
  const ownHosts = new Set([shortHost, apiHost, adminHost, ...shortAliases].filter(Boolean));

  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase().replace(/^https:\/\//, "").replace(/\/$/, "");
  const aud = (env.ACCESS_AUD ?? "").trim();
  const idps = list(env.ACCESS_IDPS);
  const access = teamDomain && aud && idps.length > 0 ? { teamDomain, aud, idps } : null;

  const dev = (env.DEV_ADMIN_EMAIL ?? "").trim().toLowerCase();
  const shortHosts = new Set([shortHost, ...shortAliases].filter(Boolean));
  const ignoredSettings: string[] = [];
  const homeUrl = redirectSetting("HOME_URL", env.HOME_URL, shortHosts, ignoredSettings);
  const notFoundUrl = redirectSetting("NOT_FOUND_URL", env.NOT_FOUND_URL, shortHosts, ignoredSettings);

  return {
    shortHost,
    shortAliases,
    apiHost,
    adminHost,
    ownHosts,
    // ASCII lower case only, so a Unicode case mapping can't alias an address.
    adminEmails: list(env.ADMIN_EMAILS).map(asciiLower).filter((e): e is string => e !== null),
    access,
    homeUrl,
    notFoundUrl,
    ignoredSettings,
    devAdminEmail: isLocalHost(adminHost) && dev ? dev : null,
  };
}

/** Lower-cases ASCII letters only; returns null for anything non-ASCII or empty. */
export function asciiLower(value: string): string | null {
  const v = value.trim();
  if (v.length === 0 || !/^[\x21-\x7e]+$/.test(v)) return null;
  return v.replace(/[A-Z]/g, (c) => c.toLowerCase());
}
