// Verifying the Cloudflare Access session on ADMIN_HOST. See docs/decisions.md §8.

import type { Config } from "../env";
import type { Deps } from "../deps";
import { asciiLower } from "../env";
import { sha256Hex } from "../lib/encoding";

export interface AccessIdentity {
  email: string;
  idpId: string;
}

export type AccessResult = { ok: true; identity: AccessIdentity } | { ok: false; reason: string };

interface Jwk {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

interface KeyCache {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

const SKEW_S = 60;
const REFETCH_MS = 60_000;
const keyCaches = new Map<string, KeyCache>();
const idpCache = new Map<string, { idpId: string; exp: number }>();
const IDP_CACHE_MAX = 200;

/** For tests: forget cached keys and identities. */
export function resetAccessCaches(): void {
  keyCaches.clear();
  idpCache.clear();
}

function b64urlBytes(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(bin, (c) => c.codePointAt(0) ?? 0);
  } catch {
    return null;
  }
}

function b64urlJson(s: string): Record<string, unknown> | null {
  const bytes = b64urlBytes(s);
  if (!bytes) return null;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function loadKeys(team: string, deps: Deps): Promise<KeyCache> {
  const res = await deps.fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`certs ${res.status}`);
  const body = await res.json<{ keys?: Jwk[] }>();
  // Signing keys for RS256 only: a key published for another use or algorithm never verifies a token.
  const usable = (body.keys ?? []).filter(
    (jwk): jwk is Jwk & { kid: string; n: string; e: string } =>
      jwk.kty === "RSA" && !!jwk.kid && !!jwk.n && !!jwk.e && (jwk.use === undefined || jwk.use === "sig") && (jwk.alg === undefined || jwk.alg === "RS256"),
  );
  // One key that fails to import leaves the others usable.
  const imported = await Promise.allSettled(
    usable.map(async (jwk) => {
      const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
      return [jwk.kid, key] as const;
    }),
  );
  const keys = new Map<string, CryptoKey>(imported.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
  const cache = { keys, fetchedAt: deps.now() };
  keyCaches.set(team, cache);
  return cache;
}

async function keyFor(team: string, kid: string, deps: Deps): Promise<CryptoKey | null> {
  let cache = keyCaches.get(team);
  if (!cache || (!cache.keys.has(kid) && deps.now() - cache.fetchedAt > REFETCH_MS)) {
    cache = await loadKeys(team, deps);
  }
  return cache.keys.get(kid) ?? null;
}

type Refused = Extract<AccessResult, { ok: false }>;
const refuse = (reason: string): Refused => ({ ok: false, reason });

interface Token {
  /** The header and payload as they arrived, which the signature covers. */
  signed: string;
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  sig: Uint8Array;
}

function parseToken(token: string): { ok: true; token: Token } | Refused {
  const parts = token.split(".");
  if (parts.length !== 3) return refuse("malformed token");
  const [h, p, s] = parts as [string, string, string];
  const header = b64urlJson(h);
  const claims = b64urlJson(p);
  const sig = b64urlBytes(s);
  if (!header || !claims || !sig) return refuse("malformed token");
  return { ok: true, token: { signed: `${h}.${p}`, header, claims, sig } };
}

/** Null when the signature is good. */
async function checkSignature(t: Token, teamDomain: string, deps: Deps): Promise<Refused | null> {
  // The algorithm comes from configuration, never from the token; jku is ignored.
  if (t.header.alg !== "RS256" || typeof t.header.kid !== "string") return refuse("unexpected algorithm");
  let key: CryptoKey | null;
  try {
    key = await keyFor(teamDomain, t.header.kid, deps);
  } catch {
    return refuse("could not fetch Access keys");
  }
  if (!key) return refuse("unknown key");
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, t.sig, new TextEncoder().encode(t.signed));
  return valid ? null : refuse("bad signature");
}

/** The claims of a signed token: issuer, audience, time, type, and the email it carries. */
function checkClaims(claims: Record<string, unknown>, access: NonNullable<Config["access"]>, nowS: number): { ok: true; email: string; exp: number } | Refused {
  if (claims.iss !== `https://${access.teamDomain}`) return refuse("wrong issuer");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(access.aud)) return refuse("wrong audience");
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S < nowS) return refuse("expired");
  if (typeof claims.nbf === "number" && claims.nbf - SKEW_S > nowS) return refuse("not yet valid");
  if (claims.type !== "app") return refuse("not an application token");
  if ("common_name" in claims) return refuse("service tokens are not accepted");
  const email = typeof claims.email === "string" ? asciiLower(claims.email) : null;
  if (!email?.includes("@")) return refuse("no usable email");
  return { ok: true, email, exp: claims.exp };
}

/**
 * The identity provider, from ctx.access. ctx.access must be there on every request, for this
 * Access application, and must not name another person than the token: a token alone, replayed
 * on a path that Access doesn't cover, gets nowhere. Only the provider is cached, per token until
 * it expires.
 */
async function identityProvider(token: string, claims: { email: string; exp: number }, aud: string, ctx: object): Promise<{ ok: true; idpId: string } | Refused> {
  const ctxAccess = (ctx as { access?: CloudflareAccessContext }).access;
  if (!ctxAccess) return refuse("Access identity is not available to the Worker");
  if (ctxAccess.aud !== aud) return refuse("Access identity is for another application");
  const tokenHash = await sha256Hex(token);
  const cached = idpCache.get(tokenHash);
  if (cached) return { ok: true, idpId: cached.idpId };
  let identity: CloudflareAccessIdentity | undefined;
  try {
    identity = await ctxAccess.getIdentity();
  } catch {
    return refuse("could not read the Access identity");
  }
  const idpId = identity?.idp?.id;
  if (!idpId) return refuse("no identity provider");
  // Some providers give no email here; when one is given, it must be the token's.
  if (typeof identity?.email === "string" && asciiLower(identity.email) !== claims.email) return refuse("Access identity is not the token's");
  if (idpCache.size >= IDP_CACHE_MAX) idpCache.clear();
  idpCache.set(tokenHash, { idpId, exp: claims.exp });
  return { ok: true, idpId };
}

/**
 * Verifies the Access application token from Cf-Access-Jwt-Assertion, then
 * the identity provider through ctx.access. Fails closed at every step.
 */
export async function verifyAccess(request: Request, cfg: Config, deps: Deps, ctx: object): Promise<AccessResult> {
  const access = cfg.access;
  if (!access) return refuse("Access is not configured");
  const raw = request.headers.get("cf-access-jwt-assertion");
  if (!raw) return refuse("missing token");
  const parsed = parseToken(raw);
  if (!parsed.ok) return parsed;
  const badSignature = await checkSignature(parsed.token, access.teamDomain, deps);
  if (badSignature) return badSignature;
  const claims = checkClaims(parsed.token.claims, access, Math.floor(deps.now() / 1000));
  if (!claims.ok) return claims;
  const idp = await identityProvider(raw, claims, access.aud, ctx);
  if (!idp.ok) return idp;
  if (!access.idps.includes(idp.idpId)) return refuse("identity provider not allowed");
  return { ok: true, identity: { email: claims.email, idpId: idp.idpId } };
}
