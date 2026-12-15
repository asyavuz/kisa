# Kısa: design review log

The proposal goes through three rounds of adversarial review before the owner
approves it. Each round uses new reviewers who haven't seen earlier rounds.
This file records what each round found and what changed as a result.

## Round 1 (2026-12-13)

There were two reviewers:

- **Security:** authentication, tenant isolation, Access, cross-site attacks,
  abuse.
- **Platform and correctness:** every Cloudflare claim checked against current
  documentation, plus API semantics.

### Platform claims checked

| Claim | Result | Change |
| ----- | ------ | ------ |
| Analytics Engine keeps three months | Right | None |
| An analytics SQL Worker binding exists, so no API token is needed | Right (Wrangler 4.145 or later). One SELECT per call, a lower time bound is required, no joins or CTEs | Stats designed around single SELECTs |
| KV changes propagate in "about a minute" | Imprecise: "60 s or more". Missing keys are cached too. The free plan allows 1,000 writes and 1,000 deletes a day | **KV removed**; replaced by the Cache API with a 60 s lifetime |
| D1 partial unique indexes | Supported | None |
| D1 foreign keys | **Enforced by default** (unlike stock SQLite) | Apps and keys are never deleted |
| D1 limits | 50 queries per invocation; the free plan allows 5M rows read and 100k written a day | Batch reduced to 50 items, with a fixed query plan |
| Two host names on one Worker | Workers Custom Domains, several per Worker | Now three hosts |
| `workers_dev` and `preview_urls` | Both must be set explicitly | Both `false` |
| Access JWT claims, and service tokens | Service tokens have `common_name` and no email; `iss` is `https://<team>.cloudflareaccess.com` | Verification rules written out in full |
| The `kisa_` prefix gives automatic GitHub secret scanning | **Wrong**: that needs partner registration | Claim reworded |

### Findings

| # | Finding | Severity | Resolution |
| - | ------- | -------- | ---------- |
| 1 | A stale KV entry can keep serving a deleted link: a redirect re-filling the cache races a delete, and failed or capped KV writes leave stale data | High | KV removed. Cache API lookups expire after 60 s and carry `expires_at` |
| 2 | Untrusted text (notes, URLs, referrer hosts, UA families) is rendered on the same origin as the admin sign-in | High | Admin moved to its own `ADMIN_HOST`. Referrers and UA fields reduced to fixed formats or enums. Auto-escaping, strict CSP, `nosniff` |
| 3 | Admin routes can be reached without Access (`/Admin`, `//admin`, encoded paths); a token from another Access application can be replayed if `aud` isn't checked | High | The whole host sits behind Access, and every request is verified there. Exact `iss`, `aud` membership, `type`, email and service-token rules written out. The panel refuses to run without its configuration |
| 4 | Rate-limiting by key ID before verifying the key lets anyone lock an app out; floods of random keys and paths use up the free quotas | High | Rate limit applied after verification; per-IP limits on failed authentication and on misses; WAF rule recommended |
| 5 | Origin rewrite: the partial unique index aborts the whole update; `LIKE` matching hits `old.example.evil.com`; `from` isn't checked | High | Stored `origin` column matched exactly; conflicting links skipped; 200 links per call; both `from` and `to` must be allowed for the key |
| 6 | Batch of 100 exceeds D1's 50 queries per invocation; `db.batch()` is all-or-nothing | High | 50 items, with a fixed query plan using `ON CONFLICT DO NOTHING RETURNING` |
| 7 | Gaps in idempotency: a differing `expires_at` ignored; a dead link returned with 200; races end in 500; PATCH collides with the unique index | High | Create rules rewritten: 200 only when the link is identical, otherwise 409; races are re-read; `url_taken` added |
| 8 | A key's hosts don't limit which existing links it can change; keys can change root slugs made by administrators | Medium | To change a link, its current host must be allowed for the key; root slugs are read-only for keys |
| 9 | The root namespace contradicts itself; uniqueness is checked before writing, which races | Medium | One `paths` registry with a primary key, written in the same batch; reuse rules stated |
| 10 | Path handling underspecified (`%`, `//`, dot segments, Kelvin sign) | Medium | Raw path checked against a strict pattern before decoding; ASCII-only folding |
| 11 | `ADMIN_EMAILS` owners can't be removed, have no `admins` row, and an empty entry matches a service token | Medium | Bootstrap only while no active owner exists; parsed strictly; recovery documented |
| 12 | Last-owner check races | Medium | A single conditional `UPDATE` |
| 13 | Share-link slugs stored in Analytics Engine and logs | Medium | Path never stored; the link ID is the index; Workers logs off |
| 14 | Wildcard allowlist entries over public suffixes; IP literals, ports, loops | Medium | Public Suffix List check, port and IP rules, own hosts refused; the same rules for administrators |
| 15 | Key actions not audited; old URLs lost | Medium | Key mutations audited with old and new values, in the same batch |
| 16 | CSRF check too loose (sibling subdomains, `text/plain; x=application/json`) | Medium | `Sec-Fetch-Site: same-origin` or exact `Origin`; exact MIME match |
| 17 | `q` runs a full `LIKE` scan that can use up the D1 read quota | Medium | `q` replaced by indexed `slug_prefix` and `origin` filters |
| 18 | `D1 down` turns into `404` | Medium | `503` with `Retry-After` |
| 19 | Pagination index can't serve the sort | Medium | `(app_id, created_at, id)` scanned in reverse; opaque cursor |
| 20 | No length limits; timestamp unit unstated | Low | `url` ≤ 2,048 and `note` ≤ 500 characters; milliseconds |
| 21 | Smaller gaps: both auth headers sent at once, 405, CORS on `/v1`, `/me` fields, `no-store` on the page that shows a new key | Low | All specified |
| 22 | 7-character slugs and short label codes can be guessed | Low | Per-IP miss limit; README says only 26-character slugs are confidential |

### Not adopted

- **Per-key scopes** (read, write, stats). Keys within one app exist for
  rotation, and one app is one trust domain. An app that needs separation should
  be two apps.
- **A hash chain and Logpush mirror for the audit log.** Rows are written in the
  same batch as the change and never updated. Tampering would need database
  access, which already allows anything. This can be revisited.
- **Suppressing counts under 5.** Analytics are off by default, and only the
  owning app and administrators see them. Left open for the owner.

## Round 2 (2026-12-13)

There were two new reviewers. Neither saw round 1.

- **Red team:** seven attacker profiles, from an anonymous visitor to a rogue
  administrator to a sibling subdomain.
- **Implementer:** wrote out the queries for every endpoint, checked the new
  platform claims, and judged how well the API fits the apps that will use it.

### Platform claims checked

| Claim | Result | Change |
| ----- | ------ | ------ |
| Cache API on Custom Domains, per location; synthetic keys; `cache.delete` only per location | Right. A global purge needs an API token. **Every Worker in the zone shares the cache** (red team) | **Cache removed**: every redirect reads D1 |
| D1 `ON CONFLICT DO NOTHING RETURNING`; 100 bound parameters; partial unique index; atomic guarded `UPDATE` | Right. A failed `batch()` doesn't say which statement failed; an `UPDATE` matching 0 rows doesn't fail it; a batch counts as one query | Guarded statements (section 6) |
| Rate-limit binding keyed by IP | Works; Cloudflare advises care because of shared IPs | Keyed by IPv4 address or IPv6 /64, used only for redirects and failed authentication |
| Public Suffix List in a Worker | `tldts` (maintained, about 50 KB gzipped); the Worker size limit is far above that | Adopted |
| Analytics SQL binding | Config key `"analytics": {"binding": …}`; one statement of at most 10 KiB; not simulated locally (tests must mock it). The red team believed the binding doesn't exist, but both platform reviewers confirmed it from the documentation | Config key written into the proposal |
| Sampled counts | **Disputed:** round 1 says `SUM(_sample_interval)`; round 2 says this SQL API already weights `COUNT()` | **Round 3 to settle** |
| Hono JSX escapes by default | Right, except `raw` and `dangerouslySetInnerHTML`; it doesn't check URLs | Those are banned, and URLs are shown as text |
| `Sec-Fetch-Site` sent by current browsers | Right | Used for resource isolation |

### Findings

| # | Finding | Severity | Resolution |
| - | ------- | -------- | ---------- |
| 1 | An identity provider that doesn't verify emails (allowed by another Access application in the team) can assert an administrator's email | Critical (if such a provider exists) | `ACCESS_IDPS` required, and the provider is checked per session; the Access application is limited to trusted providers; emails must be ASCII |
| 2 | A sibling Worker in the zone can poison the shared Cache API and send labels to phishing pages | High | Cache removed |
| 3 | A label key can list every share link's slug and token URL; tokens persist in the audit log and panel | High | **Sealed links**: slug, short URL and URL are never returned after creation, are hidden in the panel, and are stored only as a hash in the audit log |
| 4 | On the free plan, 100,000 requests stop every link until midnight UTC | High | Stated plainly; Workers Paid recommended for printed labels; WAF rule in the deployment guide |
| 5 | The batch plan can't be built as written: `RETURNING` results come too late; unguarded inserts attach to retired paths; orphaned paths are left behind | High | Guarded statements; read back after the batch; collision retries |
| 6 | DELETE's effect on the `links` row wasn't specified; a reused chosen path stays retired | High | DELETE removes the row and retires the path; reuse is an upsert that un-retires |
| 7 | A link could attach to another app's path | High | Composite foreign key `(path, app_id, kind)` |
| 8 | A revoked share link kept working for 60 s; an extended expiry briefly gave 404 | Medium | No cache: immediate |
| 9 | rewrite-origin could loop for ever (`remaining` never reaches 0); one long URL aborts the whole call | Medium | Paged by ID with `after`/`next`; skip reasons `url_taken` and `too_long` |
| 10 | `RL_MISS` can't protect D1, since a miss is only known after the lookup | Medium | `RL_REDIRECT` per IP before the lookup |
| 11 | Bootstrap reopens whenever no owner exists; recovery leaves no trace; the last-owner check ignores identities | Medium | One-time bootstrap (only while `admins` is empty); recovery writes an audit row; the guard counts owners with an identity |
| 12 | Disabling an administrator leaves their keys working | Medium | `created_by` on keys and apps; disabling offers revocation |
| 13 | A sibling subdomain can time no-cors requests to the admin host | Medium | Resource isolation on `Sec-Fetch-*`; COOP, CORP and `Referrer-Policy` headers |
| 14 | One app can hurt others: unindexed filters; no way to stop an app | Medium | One filter per list call, each with its own index; `suspended_at` per app |
| 15 | Retry after a timeout got `400` (the 60 s expiry rule ran first); a different `note` caused a `409` | Medium | Idempotency check before the expiry rule; `note` not compared |
| 16 | Re-printing 500 labels took 10 minutes | Medium | `RL_BULK`: a batch counts once; 300 links a minute |
| 17 | Batch: per-item results and whole-batch failures underspecified | Medium | Specified |
| 18 | URL checks on the raw string (`endsWith`, IP regexes, trailing dots, IDNA modes) | Low | Raw input restricted, then every check runs on the parsed URL; wildcards match `'.' + base`; entries use the same parser |
| 19 | Forged referrers and user agents | Low | Registrable domain only; top 10 plus `other`; labelled unverified |
| 20 | PATCH races; its `expires_at` rules unspecified | Low | Conditional write and `edit_conflict`; rules stated |
| 21 | `by-slug`, `short_url` and HTTP behaviour undefined | Low | Defined; `http:` gets `308` |
| 22 | The order of checks on the API host left room for an anonymous oracle | Low | Order fixed: key, then limits, then body |

### Not adopted

- **Per-key scopes, and a per-key slug pattern.** These were raised again. Sealed
  links remove the main risk, which was a label key reading share tokens.
  Scopes can be added later without breaking anything, because the default
  would be "all".
- **Signing cached records with an HMAC.** There is no cache any more.
- **Per-app daily quotas.** Counting would cost reads on every create. Suspend
  an app instead, and see the plan recommendation.
- **Path-prefixed allowlist entries, owner approval of new hosts, and key
  expiry.** Administrators are trusted; the README advises allowing only hosts
  you control.
- **Identities keyed by provider plus email.** `ACCESS_IDPS` closes the attack
  more simply.

### For round 3 to confirm

- Whether a Worker can read the identity provider of an Access session
  (`get-identity`), and how.
- Sampled counts: `COUNT()` or `SUM(_sample_interval)` with the analytics SQL
  binding.
- Which Cloudflare plans include a WAF rate-limiting rule.

## Round 3 (2026-12-13)

There were two new reviewers. Neither saw earlier rounds.

- **Platform verification:** the three open questions, plus every platform claim
  checked again.
- **Whole-design review:** contradictions, regressions, over-engineering,
  testability and operations.

### The three open questions, settled

| Question | Answer | Change |
| -------- | ------ | ------ |
| Can a Worker read the identity provider of an Access session? | The JWT doesn't carry it. Since August 2026 a Worker can call `ctx.access.getIdentity()`, which returns `idp.id`, but not when Workers Static Assets are used. Access itself can also pin providers: through the application's allowed identity providers, and a Require rule on Login Methods | `ctx.access` check, failing closed; Access settings in the deployment guide; **no Static Assets** |
| Sampled counts with the analytics SQL binding | It is a different engine from the older Analytics Engine SQL API, and it already weights `COUNT()`; `SUM(_sample_interval)` would count twice | Use `COUNT()` |
| A WAF rate-limiting rule on Free | One rule, matching on path only (not host), per IP, over 10 s, across the whole zone. Pro can match on host. Whether WAF-blocked requests count as Workers requests isn't documented | §9 rewritten; Workers Paid recommended for printed labels |

Other corrections:

- `tldts` needs `allowPrivateDomains: true` to catch `github.io` and similar.
- Once the Workers Free cap is reached, visitors get Cloudflare's error 1027,
  not Kısa's `503`.
- `INSERT … SELECT … ON CONFLICT` needs a `WHERE` clause on the `SELECT`.
- Custom Domains need the hostname to have no existing DNS record.

### Findings

| # | Finding | Severity | Resolution |
| - | ------- | -------- | ---------- |
| 1 | The `slug_prefix` filter (and slug-ordered lists and cursors) let a key or administrator recover a sealed slug one character at a time | High | `slug_prefix` removed from the API and the panel; cursors hold only `(created_at, id)`; sealed paths never appear in audit rows |
| 2 | A sealed generated link conflicts with the permanent-URL index, and its 7-character slug is guessable | Medium | Sealed links require a chosen slug of at least 26 characters |
| 3 | Guards don't stop UNIQUE failures, which abort the whole batch; one item could sink a batch; a path could be retired while its link remained | Medium | `ON CONFLICT DO NOTHING` on every `links` insert; each guard checks the previous statement's outcome; a live path with no link counts as free; a failed key guard gives `401`/`403` |
| 4 | Static assets would be served on every host without the Access check | Medium | No Static Assets; CSS and JavaScript bundled and served only on the admin host |
| 5 | A leaked key can delete generated links for good, so "restore from the audit log" was false | Medium | An administrator's Restore action on `link.delete`, which can also un-retire generated paths |
| 6 | Renaming the short host breaks every printed label | Medium | `SHORT_HOST_ALIASES` |
| 7 | A Time Travel restore brings revoked keys back to life | Medium | Runbook: export and re-apply revocations made after the restore point |
| 8 | `ACCESS_IDPS` depended on an unconfirmed mechanism; a re-created provider locks everyone out | Medium | Mechanism confirmed (`ctx.access`); the lock-out is fixed by a configuration change, documented |
| 9 | The panel broke its own rules: the return from Access sign-in is cross-site; a bodyless `DELETE` has no `Content-Type`; the `Origin` fallback could never run | Low | A cross-site navigation is redirected to `/`; `DELETE` is exempt from the type check; the fallback was removed |
| 10 | A rewrite audit row listing 200 IDs would exceed the 100 bound parameters | Low | `UPDATE OR IGNORE` over a subquery, with the audit row built in SQL; no IDs are bound |
| 11 | SQLite details: retired root paths changing app; pointless `AUTOINCREMENT`; millisecond timestamps as a version; `CHECK` changes under enforced foreign keys; `/robots.txt` failing the path grammar | Low | Upsert specified; plain `INTEGER PRIMARY KEY`; a `version` column; migration note; `robots.txt` handled first and `robots` reserved |
| 12 | Administration edge cases: the owner guard's wording; identity moves; several bootstrap emails; rotating keys by hand | Low | Guard reworded and extended to moves; one owner per bootstrap email; a Rotate action |

### Cut or simplified, as the reviewer suggested

- **`RL_AUTHFAIL` and `RL_REDIRECT` removed.** With 256-bit secrets,
  `RL_AUTHFAIL` only turned a `401` into a `429`. A per-visitor limit in the
  Worker can't protect the daily cap, which needs the WAF or the plan, and it
  gave false `429`s to visitors sharing one IP behind carrier NAT. Generated
  slugs were never meant to be secret.
- **Six rate limiters down to two:** `RL_KEY` and `RL_HEAVY`.
- **Batch simplified:** 20 items, each processed exactly like a single create.
  This drops the special batch plan, the retry rounds and the SQL-built audit
  row. Batch stays because an app with many links needs bulk creation.
- **Search by slug prefix removed** (finding 1).
- **Kept:** `rewrite-origin` (an app that moves hosts needs it, and it is now one
  statement); `created_by` on keys and apps (cheap, and useful when disabling
  an administrator).

### Not adopted

- **A required staging smoke test in CI.** It needs Cloudflare credentials in CI,
  so it is an optional, manually triggered workflow instead.

## Owner decision after round 3 (2026-12-13)

- **Plan:** the Free plan is enough for family use, because 100,000 requests a
  day won't be reached. The risk of a deliberate flood is accepted. Workers Paid
  is the documented remedy if it ever happens.
