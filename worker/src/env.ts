// Bindings and configuration. See docs/decisions.md §1 and §9.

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
  /** Set only when ADMIN_HOST is a .localhost name (local development). */
  devAdminEmail: string | null;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function host(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\.$/, "");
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

  return {
    shortHost,
    shortAliases,
    apiHost,
    adminHost,
    ownHosts,
    // ASCII lower case only, so a Unicode case mapping can't alias an address.
    adminEmails: list(env.ADMIN_EMAILS).map(asciiLower).filter((e): e is string => e !== null),
    access,
    homeUrl: (env.HOME_URL ?? "").trim() || null,
    notFoundUrl: (env.NOT_FOUND_URL ?? "").trim() || null,
    devAdminEmail: isLocalHost(adminHost) && dev ? dev : null,
  };
}

/** Lower-cases ASCII letters only; returns null for anything non-ASCII or empty. */
export function asciiLower(value: string): string | null {
  const v = value.trim();
  if (v.length === 0 || !/^[\x21-\x7e]+$/.test(v)) return null;
  return v.replace(/[A-Z]/g, (c) => c.toLowerCase());
}
