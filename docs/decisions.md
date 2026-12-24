# Kısa: design decisions

Status: **approved by the owner on 2026-12-13**, after three rounds of
adversarial review. What each round found, and what was done about it, is in
[review-log.md](review-log.md). Changes to anything here need the owner's
agreement first.

## Decided (owner, 2026-12-13)

- **Our own shortener**, not Sink behind a gateway. It runs entirely on
  Cloudflare.
- **One shared short domain for several apps** (`short.example` in these
  examples). Every app has its own API keys and sees only its own links.
- **Namespaces.** Each app has a short path prefix for the slugs it chooses
  (`short.example/k/a1b2`). Randomly generated slugs sit at the root
  (`short.example/x7k2p9q`).
- **Root slugs chosen by an administrator.** Only an administrator, in the admin
  panel, can create a chosen slug at the root (`short.example/cv`).
- **Apps may choose their slugs**, for example:
  - labels printed on things: a short code, at most 6 characters;
  - share links: 26 lower-case base32 characters, 130 bits.
- **Analytics Engine** stores visits.
- **Several administrators, each with their own identities.**
- **The Workers Free plan** is enough for family use: 100,000 requests a day
  won't be reached. Workers Paid remains the remedy if someone ever floods the
  short domain on purpose (section 9).
- **Open source** under Apache-2.0, as **Kısa** (`kisa`). Every installation is
  private to its operator. There is no sign-up, and no existing links need to be
  imported.

## Added (owner, 2026-12-24)

- **Mobile apps.** An app's settings name the iPhone and Android apps that open
  its links (section 2, "Mobile apps"). It is general: nothing in it is
  specific to one app.
- **Device destinations.** A link can send iPhone and Android visitors
  elsewhere, and a mobile app can have a store page for those who don't have it
  (section 2, "Device destinations"). The store page is set once, for the app's
  slug patterns, not on every link. The plan and its review are in
  [plans/2026-12-24-mobile-apps.md](plans/2026-12-24-mobile-apps.md).

## 1. Architecture

One Worker serves three host names. All three are configurable and are attached
as Workers Custom Domains.

| Host | Example | Serves |
| ---- | ------- | ------ |
| `SHORT_HOST` (plus any `SHORT_HOST_ALIASES`) | `short.example` | Redirects, and the two files that name the mobile apps (section 2) |
| `API_HOST` | `api.short.example` | The app API under `/v1/`, authenticated with app keys only |
| `ADMIN_HOST` | `admin.short.example` | The admin panel. The **whole host** sits behind one Cloudflare Access application |

- **Routing:** requests are dispatched strictly by `Host`. Any other host, or
  any path a host doesn't serve, gets `404`.
- **HTTPS:** a plain `http:` request to any host gets `308` to `https:`, before
  anything else happens.
- **No Workers Static Assets.** The panel's CSS and JavaScript are bundled into
  the Worker and served only on `ADMIN_HOST`, after the Access check. Two
  reasons:
  - static assets would otherwise be served on every host, before the Worker
    runs;
  - the Worker's `ctx.access` is not available with them.

| Binding | Product | Use |
| ------- | ------- | --- |
| `DB` | D1 | The only store of links, apps, keys, names, administrators and the audit log |
| `VISITS` | Analytics Engine dataset | One data point per visit, only for apps with analytics on |
| `VISITS_SQL` | Analytics SQL binding (`"analytics": { "binding": "VISITS_SQL" }`, Wrangler 4.145 or later) | Stats queries, with bound parameters |
| `RL_KEY`, `RL_HEAVY` | Workers Rate Limiting | Section 9 |

- **No cached copies.** Every redirect reads D1, so a change, expiry or deletion
  takes effect immediately, and there is no shared cache to poison. Visitors far
  from the database's region see extra latency. D1 read replication is a later
  option.
- **No secrets** to configure. Keys are stored only as hashes, and the Access
  JWT is checked against Cloudflare's public keys.
- **Workers settings:** `workers_dev` and `preview_urls` are both set explicitly
  to `false`.
- **Logging:**
  - Workers invocation logs are off.
  - Kısa's own log lines never contain a short path, a destination URL or a
    key.
  - Account members can still see request URLs with `wrangler tail`, and the
    README says so.

## 2. Short URLs

### Path grammar

Three fixed paths are answered first: `/robots.txt`, which answers `Disallow: /`
for everything but the other two, and the two files of "Mobile apps" below.
Every other request path is checked **before any percent-decoding**, and must
match:

```
^/SEG(/SEG)?/?$        SEG = [A-Za-z0-9-]{1,64}
```

- Anything else gets `404` without a database query: `%`, non-ASCII characters,
  dots, `//` and more than two segments.
- The runtime hands the Worker a URL already parsed by the URL Standard, as a
  browser would send it: dot segments (`/x/../abc`, and `%2e%2e`) are resolved
  and a backslash reads as a slash before the check, so `/x/../abc` is looked
  up as `/abc`. A dot that survives parsing still gets `404`.
- The query string is ignored.
- ASCII letters are lower-cased; nothing else is folded.
- One segment is a root path: a generated slug or a root slug. Two segments are
  an app prefix followed by a chosen slug.

### Names

| Kind | Path | Who creates it | Rules |
| ---- | ---- | -------------- | ----- |
| Generated | `/x7k2p9q` | An app, or an administrator | 7 characters from `23456789abcdefghjkmnpqrstuvwxyz` |
| Chosen | `/<prefix>/<slug>` | The app that owns the prefix, or an administrator for that app | `[a-z0-9-]{1,64}` |
| Root | `/<slug>` | Administrators only | `[a-z0-9-]{1,64}`, owned by an app the administrator picks |
| App prefix | `/<prefix>/…` | Administrators, when creating the app | `[a-z0-9]{1,4}`. Never changes, never reused |
| Reserved | `api`, `www`, `admin`, `robots` | Nobody | |

- **One registry.** Every name lives in one table, `paths` (section 6), whose
  primary key makes names unique across all kinds.
  - A link references its path, its app and its kind through one composite
    foreign key, so a link can never attach to another app's name or to a
    name of a different kind.
- **Generating a slug.** Kısa inserts the new path with
  `ON CONFLICT DO NOTHING`, and retries with a new slug up to 5 times.
- **Deleting a link** removes its `links` row and marks its `paths` row retired,
  in one batch. A retired path can be reused as follows:
  - An app can reuse a retired chosen path in its own namespace.
  - An administrator can reuse a retired root path, for any app.
  - A generated path is reused only when an administrator restores the deleted
    link (section 8).
- **Apps are never deleted.** Prefixes never change, so a printed label can
  never come to point at another app.
- **`short_url`** is always `https://<SHORT_HOST>/<path>`.
  - `SHORT_HOST_ALIASES` (optional, comma-separated) are extra hosts that answer
    redirects in exactly the same way. They keep printed labels working after a
    change of short domain.

### Redirects

| Request | Response |
| ------- | -------- |
| A live link (`GET`) | `302` (so a destination can be changed), with `Cache-Control: private, no-store` and `X-Robots-Tag: noindex` |
| A live link (`HEAD`) | The same response without a body. It isn't counted as a visit |
| Methods other than `GET` and `HEAD` | `405` |
| Unknown, expired or retired | `404`, with the same body in every case. `NOT_FOUND_URL`, if set, turns this into a redirect, but it never receives the requested path |
| `/` | Redirects to `HOME_URL` if set; otherwise answers as an unknown link: `404`, or the redirect to `NOT_FOUND_URL` |

- **`HOME_URL` and `NOT_FOUND_URL`** pass the check a destination does
  (section 3): a whole `http` or `https` URL that doesn't lead back to a short
  host. One that fails is ignored, as if unset, and the Apps page names it to
  owners. A host setting written in Unicode is converted to punycode, the form
  the `Host` header carries.
- **Every response** from the three hosts carries
  `Strict-Transport-Security: max-age=31536000`, without `includeSubDomains`:
  the zone's other hosts aren't Kısa's to decide for.

- **Lookup:** one D1 query by path, joined with the app, returns the
  destination, the expiry and the app's analytics switch.
- **When D1 fails** (an error, or the free plan's daily cap): the answer is
  `503` with `Retry-After: 60`, never a `404`.
- **Recording a visit** never delays or fails a redirect.
- **Floods** are left to Cloudflare's WAF and to the plan (section 9). A
  per-visitor limit inside the Worker can't stop requests from counting against
  the daily cap.

### Device destinations

Where a live link leads depends on the visitor's phone, by its user agent:

| Visitor | Goes to the first that is set |
| ------- | ----------------------------- |
| iPhone, iPod, or an iPad that says it is one | the link's `ios_url`; the store page of an iPhone app whose patterns match; `url` |
| Android phone or tablet | the link's `android_url`; the store page of an Android app whose patterns match; `url` |
| Everyone else, bots and link previews included | `url` |

- **The store page** belongs to a mobile app (below) and is optional. An app
  whose links work only in it sets one. An app whose links also work in a
  browser leaves it empty, and then visitors without the app get the web page.
  If several apps match, the oldest with a store page wins.
- **Chosen slugs only**, for store pages, as for patterns. A link's own
  destinations work for every kind.
- **Most iPads** ask for desktop sites, look like a Mac and get `url`. Windows
  Phone names both systems in its user agent and also gets `url`.
- **A store doesn't pass the link on.** After installing the app, the visitor
  has to open the link again.
- **With the app installed**, a link opened inside a browser, such as one typed
  in, still reaches Kısa, and so the store page.
- The user agent can be forged. Nothing secret depends on it.

### Mobile apps

A phone opens an app from a link only if the link's own host names that app in a
file. The phone reads the file through its maker's servers or by itself, never
through a redirect, and then opens matching links **without asking Kısa**.

| File | Read by |
| ---- | ------- |
| `/.well-known/apple-app-site-association` | iPhone and iPad |
| `/.well-known/assetlinks.json` | Android |

- **Set per app, by administrators**, on the app's settings page. An app has 0
  to 20 mobile apps, each with:
  - a platform, which never changes;
  - an identifier: the team ID and bundle ID, or the Android package name. Each
    belongs to one app of the installation, because Android reads one
    declaration of an app per site;
  - for Android, 1 to 5 SHA-256 certificate fingerprints;
  - 1 to 10 slug patterns;
  - optionally a store page ("Device destinations", above).
- **Patterns** are written without the prefix, which Kısa adds, so one app can
  never claim another's links. They hold letters, digits, `-` and `?`, which is
  any one character. `*` is refused, and so is a pattern of more than 25
  characters: a sealed slug has at least 26, so **no pattern matches a sealed
  link**, and shared secrets stay in the browser.
- **Chosen slugs only.** Generated and root slugs share the root with every app,
  so they never open a mobile app.
- **The answer** is `200` with `application/json` on the short host and every
  alias, never a redirect, and an empty list when nothing is set. It may be
  cached for 5 minutes; the makers' servers and the phones keep it for a day or
  more. When D1 fails it is `503`. It isn't counted as a visit.
- **Case:** Apple's file says `caseSensitive: false`, as Kısa ignores case.
  Android's format has no such setting, so its patterns are in lower case.
- **Android 14 and earlier ignore the patterns.** There the app's own manifest
  decides, and Kısa can't limit it: a manifest that takes the whole prefix opens
  sealed links too. The panel and the README say so.
- **Suspended apps stay in the files:** suspending stops keys, not links.
- **What it costs:** links opened in an app aren't counted, and expired or
  deleted links still open it. The files are public, so anyone can see which
  mobile apps an installation serves.
- **Left out:** the makers' other uses of these files, such as shared passwords.
  They apply to the whole host, which unrelated apps share.

## 3. Destinations and keys

### Destination URLs

The same checks apply to every destination (`url`, `ios_url`, `android_url` and
a mobile app's store page), whether it comes from an app or an administrator.

- **Raw input:** rejected if it contains control characters, `DEL`, spaces or
  `\`, or is over **2,048 characters**. Then it is parsed as a WHATWG URL, and
  **every later check runs on the parsed result**, never on the raw string. The
  normalised `href` is stored, and it must also be at most 2,048 characters.
- **Scheme:** `https`. `http` is allowed only where the matching allowlist
  entry is written `http://host`. Administrators may also use `http`.
- **No username or password.**
- **Host:**
  - a DNS name with at least one dot and no empty labels;
  - one trailing dot is removed;
  - not an IPv4 or IPv6 address. The parser has already turned forms like
    `0x7f.1` into `127.0.0.1`, so they are caught too;
  - stored in punycode, which is how the panel shows it.
- **Port:** none, or the scheme's default. Another port is allowed only where
  the allowlist entry names it (`host:8443`). Administrators may use any port.
- **Never one of Kısa's own hosts or aliases,** which would create redirect
  loops.

### Allowed hosts (set per key by an administrator)

- **Entries:**
  - `photos.example.com`: an exact host.
  - `*.example.com`: any subdomain, but not `example.com` itself. It matches a host
    that ends in `.example.com`, so `evilexample.com` doesn't match.
  - A wildcard reaches only names of one registrant: it matches a host only
    if its base is that host's registrable domain or a name under it
    (`tldts` `getDomain`, with private suffixes). Some public suffixes lie
    below a name that is not one: `*.amazonaws.com` is accepted, but anyone
    can create `bucket.s3.amazonaws.com`, because `s3.amazonaws.com` is a
    suffix. The entry can't be checked for such suffixes when it is saved, so
    the match refuses them.
  - An optional `http://` in front, to allow `http` as well as `https`.
  - An optional `:port`.
- **Normalisation:** entries are normalised by the same parser as destinations,
  so both sides compare in the same form.
- **Rejected entries:**
  - `*` on its own;
  - wildcards over a public suffix, including private suffixes such as
    `github.io`, `pages.dev` and `workers.dev`. This uses `tldts` with
    `allowPrivateDomains: true`; by default it checks only the ICANN section;
  - IP addresses;
  - Kısa's own hosts and aliases.
- **At least one entry** per key. The README advises allowing only hosts you
  control: a host with an open redirect or user uploads lets anyone with a key
  put the short domain in front of malware.
- **Shared platforms that aren't public suffixes.** `*.wordpress.com` is
  accepted: `wordpress.com` is not on the public suffix list, though anyone can
  have a site under it. No list can tell such a platform from a company's own
  name, so the panel's hint, where hosts are entered, says to keep wildcards to
  names you control.

### What a key can do

| Action | Allowed when |
| ------ | ------------ |
| Read (list, get, by-slug, stats) | The link belongs to the key's app. Sealed links show only limited fields (section 4) |
| Create | The host of every destination is allowed for the key |
| Change (`PATCH`, `DELETE`, `rewrite-origin`) | All of the following: the link belongs to the key's app; its **current** host is allowed for the key; any **new** host is allowed for the key; and the link is not a root slug. Root slugs are read-only for keys. For `PATCH` and `DELETE`, the current host is that of `url`; to replace or clear a device destination, its own current host must be allowed too, and to delete a link or change its expiry, that of every destination. For `rewrite-origin`, both hosts are those it names, whatever host a link's other destinations are on. A key can so never undo what an administrator set elsewhere |
| Anything | The app is not suspended. A suspended app's keys get `403 app_suspended`, but its links keep redirecting |

### Key authentication

- **Where the key goes:** `Authorization: Bearer <key>` or `X-API-Key: <key>`.
  - Both headers at once: `400`.
  - Never in a query string.
- **Failures:** an unknown, malformed, wrong or revoked key gets **the same**
  `401` body.
- **Look-ups:** every request looks the key up in D1 (never a read replica, and
  never cached), so revocation takes effect immediately.
- **Order of checks** on `API_HOST`:
  1. Parse the key header.
  2. Verify the key: `401` on failure.
  3. Check the app is not suspended.
  4. Apply the rate limits.
  5. Check `Content-Type` and size, then parse and validate the body.
  6. Run the handler, which looks up what the request names (a link, say).
- **Routes:** a path that names a link matches link IDs only
  (`lnk_` and 12 base32 characters), so fixed paths such as `/v1/links/batch`
  are never taken for an ID: an unsupported method on them answers `405` with
  `Allow`, not `404`.
- **Guarded writes:** every write batch checks that the key is still not revoked
  and the app still not suspended. If that check fails, the request answers
  `401` or `403` and nothing is written.
- **Separation:** `/v1` never accepts an Access cookie or JWT, and `ADMIN_HOST`
  never accepts an API key.
- **Response headers on `/v1`:**
  - `Cache-Control: no-store`
  - `X-Content-Type-Options: nosniff`
  - `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`
  - no CORS headers.

## 4. API v1

- Base URL `https://<API_HOST>/v1`.
- JSON with snake_case fields and RFC 3339 timestamps in UTC.
  - A timestamp sent to the API must be a real date and time (no 30 February,
    no `24:00`), with upper-case `T` and `Z` or an offset, and no later than
    `9999-12-31T23:59:59Z`. So every answer can write it back in RFC 3339. The
    admin panel applies the same rule.
- Request bodies must have `Content-Type: application/json`.
- An OpenAPI document in the repository is the single source for both clients.

### Endpoints

| Method and path | Purpose |
| --------------- | ------- |
| `GET /v1/me` | `{ app: { id, name, prefix, analytics }, key: { id, label, allowed_hosts, created_at }, version }`. `version` is Kısa's release, such as `0.1.0` |
| `POST /v1/links` | Create a link |
| `POST /v1/links/batch` | Create up to 20 links |
| `GET /v1/links` | The app's links, newest first. `limit` (1–200, default 50), `cursor`, and optionally `origin`. Returns `links` and `next_cursor` (null on the last page) |
| `GET /v1/links/{id}` | One link |
| `GET /v1/links/by-slug/{slug}` | A chosen slug in the app's namespace. The slug is checked against `[A-Za-z0-9-]{1,64}` and lower-cased, then `/<prefix>/<slug>` is looked up. Root slugs are reached by ID |
| `PATCH /v1/links/{id}` | Change `url`, `ios_url`, `android_url`, `expires_at` or `note` |
| `DELETE /v1/links/{id}` | Delete the link and retire its path: `204`. Repeating it gets `404`, also when two deletes race: only the one that deleted the link gets `204` and an audit row |
| `POST /v1/links/rewrite-origin` | Move links from one origin to another |
| `GET /v1/links/{id}/stats` | Visits for one link |
| `GET /v1/stats` | Visits for all of the app's links |

There is no search by slug prefix, because it would let a caller recover a
sealed slug one character at a time.

### Link object

```json
{
  "id": "lnk_3f9k2m7q4x8w",
  "kind": "chosen",
  "sealed": false,
  "slug": "a1b2",
  "short_url": "https://short.example/k/a1b2",
  "url": "https://photos.example.com/l/a1b2",
  "ios_url": null,
  "android_url": null,
  "origin": "https://photos.example.com",
  "expires_at": null,
  "note": "Living room, shelf A",
  "created_at": "2026-12-13T18:04:05.123Z",
  "updated_at": "2026-12-13T18:04:05.123Z"
}
```

- `kind` is `generated`, `chosen` or `root`.
- `ios_url` and `android_url` are where those visitors go instead (section 2), or
  `null`. `origin` is always that of `url`, and so is the list's origin filter.
- **Sealed links** are for share links, where both the short URL and the
  destination grant access.
  - Set `sealed: true` at creation; it never changes. A sealed link needs a
    **chosen slug of at least 26 characters**, which the README says must be
    random.
  - Only the answer to the create call itself (`201`, or an idempotent `200`)
    contains `slug`, `short_url`, `url`, `ios_url` and `android_url`. Every
    other answer sets those fields to `null`, and keeps `origin`, `expires_at`, `note` and the
    timestamps. That covers get, list, by-slug, `PATCH`, the existing link in a
    `409`, and batch results.
  - The admin panel shows the same limited view.
  - The audit log stores only the origin and a SHA-256 hash of each
    destination, never the path or a URL.
  - D1 still holds both, because the redirect needs them. Anyone with access to
    the database can read them, and the README says so.

### Create: `POST /v1/links`

```json
{ "url": "https://…", "ios_url": null, "android_url": null, "slug": "a1b2", "expires_at": "2027-01-12T00:00:00Z", "note": "…", "sealed": false }
```

- **Fields:**
  - `url` is required. `ios_url` and `android_url` are optional, and follow the
    same rules.
  - `slug`, if given, must match `^[A-Za-z0-9-]{1,64}$` and is then lower-cased.
  - `note` is at most 500 characters.
  - `sealed` defaults to `false`, and requires a slug of at least 26
    characters.
- **The order of checks:**
  1. Shape: the fields above.
  2. Host, of every destination: `403 host_not_allowed`.
  3. Idempotent match: `200` with the existing link.
  4. For a new link only: `expires_at` must be at least 60 s in the future.
     Because this comes after step 3, a retry after a timeout always gets `200`.
- **With `slug`** (a chosen slug, at `/<prefix>/<slug>`):

  | Situation | Answer |
  | --------- | ------ |
  | The path is free, retired by this app, or live with no link | `201` |
  | A live link of this app with the same `url`, `ios_url` and `android_url`, the same `expires_at` and the same `sealed` | `200`, unchanged. `note` is not compared, and the existing note is kept |
  | A live link of this app with anything else different, or an expired one | `409 slug_taken`, with the existing link in the body (the limited view if it is sealed). Use `PATCH` to change or extend it |

- **Without `slug` and without `expires_at`** (a permanent generated link):
  idempotent by its destinations. If the app already has a permanent generated link to the
  same normalised destinations, the answer is `200` with that link; otherwise `201`.
  - A unique partial index enforces this, so concurrent creates can't
    duplicate a link.
- **Without `slug` but with `expires_at`:** always a new link, `201`.
- **Races:** if a create loses a race, Kısa reads the row again and applies the
  same rules, answering `200` or `409`, never `500` (section 6).

### Batch: `POST /v1/links/batch`

- **Request:** `{ "links": [ <create body>, … ] }`, with 1 to 20 items.
- **Processing:** the items are processed **in order**, each exactly like a
  single create, with its own guarded write and audit row. A later item
  therefore sees what earlier items created.
- **Whole-batch failures** (`400` for a malformed body, `401`, `403`, `413`,
  `415`, `429`) are decided before anything is written, and then nothing is
  written.
- **Answer:** otherwise `200` with `{ "results": [ … ] }`, in request order.
  Each entry is one of:
  - `{ "status": 201 | 200, "link": {…} }`;
  - `{ "status": 400 | 401 | 403 | 409 | 503, "error": { problem details } }`.
    A `409` includes the existing link (the limited view if it is sealed).
    `401` and `403` mean the key was revoked or the app suspended part-way
    through; every later item gets the same answer without being tried. A
    `503` means the item wasn't done: D1 failed, or the request ran out of D1
    queries. It and the later items can be sent again.
  - D1 can commit a batch and still fail to answer it. So before an item gets
    `503`, the Worker looks for the link it was creating, and answers `201` if
    the link is there. Only if that lookup fails too can a `503` item exist
    after all. For a generated link with an expiry, which a retry doesn't find,
    sending it again then makes a second link.
- **Budget:** each item needs about 2 D1 queries, so 20 items fit within the
  free plan's limit of 50 queries per invocation.

### Update: `PATCH /v1/links/{id}`

- **Fields:** `url`, `ios_url` and `android_url` (`null` clears them), `expires_at` (`null` clears it; a new expiry must be at
  least 60 s in the future, but resending the current one is allowed) and
  `note`. The checks in section 3 apply.
- **Conditional write:** the `UPDATE` only applies if the link's `version` is
  the one that was read. If it isn't, the answer is `409 edit_conflict`; read it
  and try again.
- **Duplicate URLs:** if the change would give the app two permanent generated
  links with the same destinations, the answer is `409 url_taken`.
- **Audit:** the audit log records the old and new values (sealed: origin and
  URL hash only).

### Origin rewrite: `POST /v1/links/rewrite-origin`

- **Body:**
  `{ "from": "https://old.example", "to": "https://new.example", "after": null }`.
  - Both `from` and `to` must be bare origins (scheme, host, optional port).
  - Both must be allowed for the key, and they must differ.
- **Matching:** links match on the stored `origin` column by exact equality,
  never with `LIKE`. The same goes for `ios_url` and `android_url`, whose origins
  are stored too: a link is taken if any of the three matches, whatever host the
  others are on, and each that matches moves. Only the origin is replaced; path, query and fragment are
  kept. Root slugs are left alone.
- **Sealed links move too**, so that share links keep working when an app
  moves host. Their path and query, which may carry the secret, then go to the
  new host. That host is allowed for the key, and a key can already change a
  sealed link's URL with `PATCH`, so this grants nothing new. (Decided by the
  owner, 2026-12-13.)
- **Paging:** each call handles **up to 200 links**, in ID order, after
  `after`. The answer is:

  ```json
  { "updated": 200, "skipped": [{ "id": "lnk_…", "reason": "url_taken" }], "next": "lnk_…" }
  ```

  Call again with `after = next` until `next` is `null`. `updated` counts
  the links this call moved, which are also the ones its audit row lists. A
  link deleted meanwhile is neither updated nor skipped.
- **Skips:** a link is skipped with reason `url_taken` if moving it would break
  the rule of one permanent generated link per set of destinations, or `too_long`
  if a new URL would exceed 2,048 characters. It is skipped whole. Skipped links keep their old origin, and an
  administrator can fix them.
- **How it runs:** one `UPDATE OR IGNORE` over a subquery that selects the page.
  No link IDs are bound as parameters. One audit row, built in SQL from the
  changed rows, records `from`, `to` and the IDs changed.

### Stats: `GET /v1/links/{id}/stats` and `GET /v1/stats`

- **Ownership first:** Kısa checks in D1 that the link belongs to the app
  before any Analytics Engine query. Every query also filters on the app ID.
- **Dates:**
  - `from` and `to` are UTC dates (`YYYY-MM-DD`), both inclusive.
  - `from` may be no earlier than today − 89 days, because Analytics Engine
    keeps three months.
  - The default is the last 30 days, today included.
- **Bots** are excluded unless `bots=include`.
- **Lists** show the top 10 values plus an `other` entry.

```json
{
  "analytics": true,
  "from": "2026-11-14", "to": "2026-12-13",
  "visits": 1234,
  "daily":     [{ "date": "2026-12-12", "visits": 40 }],
  "countries": [{ "value": "TR", "visits": 600 }],
  "referrers": [{ "value": "t.co", "visits": 50 }],
  "devices":   [{ "value": "mobile", "visits": 700 }],
  "browsers":  [{ "value": "safari", "visits": 400 }]
}
```

- **Counts are estimates:** Analytics Engine samples when traffic is high. The
  analytics SQL binding already corrects `COUNT()` for sampling, so Kısa uses
  `COUNT()`, not `SUM(_sample_interval)`, which would count twice.
- **Unverified values:** referrer, device, browser and country come from the
  visitor and can be forged. The panel labels them as unverified.
- **Analytics off:** when the app's analytics are off, the answer is
  `{ "analytics": false }`.

### Errors

RFC 9457 problem details (`application/problem+json`):

```json
{ "type": "about:blank", "status": 409, "title": "Conflict", "code": "slug_taken", "detail": "That slug already points at another URL" }
```

`detail` never repeats a slug, URL, key, hash or request header.

| Code | Status |
| ---- | ------ |
| `invalid_request` | 400 (including when both auth headers are sent) |
| `unauthorized` | 401, with `WWW-Authenticate: Bearer` |
| `forbidden` | 403. Changing a root slug, or a link whose current host the key can't use |
| `host_not_allowed` | 403 |
| `app_suspended` | 403 |
| `not_found` | 404, also for another app's links |
| `method_not_allowed` | 405 |
| `slug_taken` | 409 |
| `url_taken` | 409 |
| `edit_conflict` | 409 |
| `payload_too_large` | 413 |
| `unsupported_media_type` | 415 |
| `rate_limited` | 429, with `Retry-After` |
| `internal` | 500 |
| `unavailable` | 503, with `Retry-After` |

## 5. Key format

```
kisa_<key id>_<secret>
kisa_k7m2q5xw4tb3_8fJ2kQ0zP1x…   (61 characters)
```

| Part | Format |
| ---- | ------ |
| Key ID | 12 characters of lower-case base32 (`a-z2-7`), random. Public: shown in the panel, safe to log, used as the rate-limit key **after** verification |
| Secret | 32 random bytes in base62, zero-padded to 43 characters |
| Stored | The key ID and the hex SHA-256 of the whole key. Nothing else |

- **Verification:** match `^kisa_[a-z2-7]{12}_[0-9A-Za-z]{43}$`, look up the key
  ID, compare the SHA-256 hashes with `crypto.subtle.timingSafeEqual`, then
  check that the key isn't revoked.
- **The prefix:** it makes keys easy to recognise with custom secret-scanning
  patterns (GitHub custom patterns, gitleaks). GitHub's automatic partner
  scanning is a different scheme and needs a registered partner endpoint.
- **`last_used_at`:** written at most once every 5 minutes per key.

## 6. D1 schema

All timestamps are **milliseconds** since the Unix epoch, in UTC. D1 enforces
foreign keys.

```sql
CREATE TABLE apps (                        -- never deleted; id and prefix never change
  id           TEXT PRIMARY KEY,           -- [a-z0-9-]{1,32}
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL UNIQUE,       -- [a-z0-9]{1,4}; also registered in paths
  analytics    INTEGER NOT NULL DEFAULT 0,
  suspended_at INTEGER,
  created_at   INTEGER NOT NULL,
  created_by   TEXT NOT NULL               -- admin id
);

CREATE TABLE api_keys (                    -- never deleted; revoked instead
  id            TEXT PRIMARY KEY,
  app_id        TEXT NOT NULL REFERENCES apps(id),
  label         TEXT,
  key_hash      TEXT NOT NULL,
  allowed_hosts TEXT NOT NULL,             -- JSON array, at least one entry
  created_at    INTEGER NOT NULL,
  created_by    TEXT NOT NULL,             -- admin id
  revoked_at    INTEGER,
  last_used_at  INTEGER
);
CREATE INDEX api_keys_app     ON api_keys (app_id);
CREATE INDEX api_keys_creator ON api_keys (created_by);

CREATE TABLE paths (                       -- every name on the short host, live or retired
  path       TEXT PRIMARY KEY,             -- 'x7k2p9q', 'cv', 'k', 'k/a1b2'
  kind       TEXT NOT NULL CHECK (kind IN ('reserved', 'prefix', 'generated', 'root', 'chosen')),
  app_id     TEXT REFERENCES apps(id),     -- NULL only for reserved names
  retired_at INTEGER,
  UNIQUE (path, app_id, kind)              -- target of the composite foreign key below
);

CREATE TABLE links (                       -- a deleted link's row is removed; its path is retired
  id         TEXT PRIMARY KEY,             -- 'lnk_' + 12 random base32 characters
  path       TEXT NOT NULL UNIQUE,
  app_id     TEXT NOT NULL REFERENCES apps(id),
  kind       TEXT NOT NULL CHECK (kind IN ('generated', 'chosen', 'root')),
  sealed     INTEGER NOT NULL DEFAULT 0,
  url        TEXT NOT NULL CHECK (length(url) <= 2048),
  origin     TEXT NOT NULL,                -- scheme://host[:port] of url
  ios_url        TEXT,                     -- for iPhone visitors (0005); the same length check
  ios_origin     TEXT,
  android_url    TEXT,                     -- for Android visitors (0005); the same length check
  android_origin TEXT,
  expires_at INTEGER,
  note       TEXT CHECK (note IS NULL OR length(note) <= 500),
  version    INTEGER NOT NULL DEFAULT 1,   -- bumped on every change; used by conditional writes
  created_by TEXT NOT NULL,                -- 'key:<id>' or 'admin:<id>'
  updated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (path, app_id, kind) REFERENCES paths (path, app_id, kind)
);
CREATE INDEX links_app_created ON links (app_id, created_at, id);          -- newest first, scanned in reverse
CREATE INDEX links_app_origin  ON links (app_id, origin, created_at, id);  -- origin filter
CREATE INDEX links_app_origin_id ON links (app_id, origin, id);            -- rewrite, in ID order (0002)
CREATE INDEX links_app_ios_origin     ON links (app_id, ios_origin, id)     WHERE ios_origin IS NOT NULL;     -- rewrite (0005)
CREATE INDEX links_app_android_origin ON links (app_id, android_origin, id) WHERE android_origin IS NOT NULL; -- rewrite (0005)
CREATE INDEX links_rewrite_marker ON links (updated_by) WHERE substr(updated_by, 1, 8) = 'rewrite:'; -- the links a rewrite has just moved; else empty (0005)
CREATE UNIQUE INDEX links_app_urls_permanent                               -- replaces links_app_url_permanent (0005)
  ON links (app_id, url, COALESCE(ios_url, ''), COALESCE(android_url, '')) WHERE kind = 'generated' AND expires_at IS NULL;

CREATE TABLE admins (
  id          TEXT PRIMARY KEY,            -- 'adm_' + 12 random base32 characters
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'admin')),
  created_at  INTEGER NOT NULL,
  created_by  TEXT,                        -- admin id; NULL for bootstrap owners
  disabled_at INTEGER
);

CREATE TABLE mobile_apps (                 -- the apps that open an app's links (0004)
  id           TEXT PRIMARY KEY,           -- 'mob_' + 12 random base32 characters
  app_id       TEXT NOT NULL REFERENCES apps(id),
  platform     TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  identifier   TEXT NOT NULL,              -- 'TEAMID.bundle.id', or the package name
  fingerprints TEXT NOT NULL,              -- JSON array; '[]' for ios
  patterns     TEXT NOT NULL,              -- JSON array, at least one entry
  store_url    TEXT,                       -- where phones without the app go (0005); at most 2,048 characters
  version      INTEGER NOT NULL DEFAULT 1, -- bumped on every change; used by conditional writes
  created_at   INTEGER NOT NULL,
  created_by   TEXT NOT NULL,              -- admin id
  updated_at   INTEGER NOT NULL,
  updated_by   TEXT NOT NULL,              -- admin id
  UNIQUE (platform, identifier)
);
CREATE INDEX mobile_apps_app ON mobile_apps (app_id, created_at, id);

CREATE TABLE app_icons (                   -- an app's own icon in the panel (0006)
  app_id     TEXT PRIMARY KEY REFERENCES apps(id),
  tag        TEXT NOT NULL,                -- the start of the picture's SHA-256, for its address
  png        BLOB NOT NULL,                -- 144 × 144 pixels, at most 96 KB
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL                 -- admin id
);

CREATE TABLE admin_identities (
  email        TEXT PRIMARY KEY,           -- ASCII lower case; non-ASCII addresses are refused
  admin_id     TEXT NOT NULL REFERENCES admins(id),
  added_at     INTEGER NOT NULL,
  added_by     TEXT,                       -- admin id; NULL for bootstrap identities
  last_idp_id  TEXT,                       -- identity provider of the latest sign-in
  last_seen_at INTEGER
);
CREATE INDEX admin_identities_admin ON admin_identities (admin_id);

CREATE TABLE audit_log (                   -- append-only: no code path updates or deletes rows
  id       INTEGER PRIMARY KEY,
  at       INTEGER NOT NULL,
  actor    TEXT NOT NULL,                  -- 'admin:<id>', 'key:<id>' or 'recovery'
  identity TEXT,                           -- the Access email used, for admin actions
  action   TEXT NOT NULL,                  -- e.g. 'link.create', 'link.update', 'link.delete', 'link.restore', 'links.rewrite', 'key.revoke', 'admin.add'
  target   TEXT,
  detail   TEXT                            -- JSON with old and new values; for sealed links only origin and URL hash; never a key, hash of a key, or secret
);
CREATE INDEX audit_log_at    ON audit_log (at);
CREATE INDEX audit_log_actor_id ON audit_log (actor, id);  -- the audit log filtered by actor (0003)
```

### Statement patterns

- **Guards.** Every write is one `db.batch()`, which runs as one transaction.
  Two facts shape how it is written:
  - a statement that matches no rows doesn't fail the batch;
  - a broken UNIQUE constraint aborts the whole batch, and the error doesn't
    say which statement failed.

  So every statement is guarded, and **each guard checks the outcome of the
  statement before it**:
  - every `links` insert is `INSERT … SELECT … WHERE … ON CONFLICT DO NOTHING`.
    It requires the key to be unrevoked (or the administrator active), the app
    not suspended, the path live, of this app and kind, and **no link on that
    path yet**;
  - a path is retired only `WHERE NOT EXISTS (SELECT 1 FROM links WHERE path = ?)`;
  - updates and deletes require `version = :read_version`;
  - each audit row is inserted only if the change it records happened, and
    this request made it. Statements in a batch run in order, in one
    transaction. So where a write sets columns from what the request read
    (renaming an app, editing a key, changing an administrator, moving an
    identity), the audit row comes first, and the audit row and the write both
    require the row **as read**.
    A request that lost a race then changes nothing and isn't credited; it
    never undoes the winner's change. It answers `409 edit_conflict`, unless
    the winner left the row as this request asked (two owners disabling the
    same person, say), which answers `200`.
  - a delete first claims its row: it moves `version` on, with a marker in
    `updated_by` that no other write uses, and everything else in the batch
    requires that claim. An origin rewrite marks the links it moves in the same
    way until the end of its batch, so that its audit row lists exactly those;
  - where two requests could leave a row exactly alike (two identical `PATCH`es
    in the same millisecond, or two owners adding the same identity), the audit
    row requires `changes() = 1` straight after the write: only the request
    whose own statement applied is credited. The other `PATCH` answers
    `409 edit_conflict`; the other identity add finds the identity where it
    asked for it, and answers as done.

  After the batch, the Worker reads the result back to classify it. If nothing
  was written because the key was revoked or the app suspended, the request
  answers `401` or `403`.
- **Reusing a retired path:**
  `INSERT INTO paths … SELECT … WHERE true ON CONFLICT (path) DO UPDATE SET retired_at = NULL, app_id = excluded.app_id WHERE paths.kind = excluded.kind AND paths.retired_at IS NOT NULL AND (paths.kind = 'root' OR paths.app_id = excluded.app_id)`.
  - Root paths can move to another app, because only administrators reach that
    branch. Chosen paths stay with their app.
  - `WHERE true` resolves SQLite's parsing ambiguity with
    `INSERT … SELECT … ON CONFLICT`.
  - A test pins the behaviour with the redundant `UNIQUE (path, app_id, kind)`.
- **Path with no link.** A live path that has no link (left by a lost race) is
  treated as free.
- **List cursors** are opaque encodings of `(created_at, id)`. The app always
  comes from the key, never from the cursor.
- **Migrations:** D1 enforces foreign keys, so changing a `CHECK` list needs a
  table rebuild under `PRAGMA defer_foreign_keys = ON`.
- **The `paths` table only grows.** At about 50 bytes a row, it can hold
  millions of names before D1's size limit matters.

## 7. Analytics

- **Off by default** for each app. When off, a redirect records nothing.
- **When on,** each `GET` redirect writes one data point:
  - index: the **link ID**, so sampling is evened out per link;
  - blobs:
    - the app ID;
    - the country (two letters);
    - the referrer's **registrable domain** (through `tldts`), or `none` or
      `other`. Only a name under an ICANN suffix is kept: a private name
      (`laptop.local`, `payroll.corp`, `nas.home.arpa`, a single-label intranet
      host) and an IP address count as `other`;
    - the device class, as a fixed enum (`mobile`, `tablet`, `desktop`, `bot`,
      `other`);
    - the browser family, as a fixed enum.
- **Never stored:** the short path (it can be a 130-bit share slug), the IP
  address, the raw user agent, city or coordinates, the full referrer URL, query
  strings.
- **Queries** go through `VISITS_SQL` with bound parameters only (`$name`),
  reading `events.analyticsEngine.kisa_visits` with a lower time bound. A
  dataset whose name isn't a plain SQL identifier would need double quotes.
- **The switch** is read with the link on every redirect, so it takes effect
  immediately.

## 8. Admin panel

- `https://<ADMIN_HOST>/`. One Cloudflare Access application covers the
  **whole host**. In Access, the deployment guide sets:
  - **allowed identity providers:** only the ones you trust;
  - **a Require rule on Login Methods** for those same providers;
  - **sign-in through the Cloudflare One Client:** off.
- **Default deny:** the Worker verifies the Access JWT on **every** request to
  that host, including the panel's own files: stylesheet, script, fonts and
  arc field.
- **Required configuration:** if `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` or
  `ACCESS_IDPS` is empty, the admin host answers `500` with a configuration
  message instead of serving the panel.

### Verifying the Access session

- **Source:** the token comes only from the `Cf-Access-Jwt-Assertion` header.
- **Signature:** RS256, taken from configuration, never from the token's header.
  Any `jku` is ignored.
- **Issuer:** must equal `https://<team>.cloudflareaccess.com` exactly.
- **Audience:** the `aud` array must contain `ACCESS_AUD`.
- **Time:** `exp` and `nbf` are checked, with at most 60 s of clock skew.
- **Claims:** `type` must be `app`, and `email` must be present, non-empty and
  ASCII. Any token with `common_name` (a service token) is refused.
- **Keys:** Cloudflare's public keys (`/cdn-cgi/access/certs`) are cached in
  memory and matched by `kid`. An unknown `kid` triggers a new fetch, at most
  once a minute. The keys rotate every six weeks.
- **Identity provider:** `(await ctx.access.getIdentity()).idp.id` must be one
  of `ACCESS_IDPS`.
  - Every request needs `ctx.access`, cached token or not, and its `aud` must
    be `ACCESS_AUD`. When Access gives an email, it must be the token's.
  - Only then is the provider cached in memory, under a hash of the JWT, until
    the JWT expires.
  - If `ctx.access` or `idp` is missing, the request is refused.
  - If an identity provider is re-created in Zero Trust, its ID changes. Update
    `ACCESS_IDPS`, which is a configuration change, not a code change.

### Administrators and identities

- **Two gates.** Access decides who can reach `ADMIN_HOST` at all. Kısa then
  requires the token's email to belong to an active administrator. Adding someone
  in Kısa doesn't let them through Access, so the panel reminds you to add them
  to the Access policy as well.
- **An administrator is a person** with a name, a role (`owner` or `admin`) and
  one or more identities: the email addresses they sign in with, through any of
  the trusted providers. Owners can manage administrators; admins can do
  everything else.
- **Bootstrap (one time only).** `ADMIN_EMAILS` (comma-separated; trimmed,
  ASCII-lower-cased, empty entries dropped) is honoured **only while the
  `admins` table is empty**.
  - The first sign-in by any listed email creates **one owner per listed
    email**, each with that identity, and writes `admin.bootstrap` audit rows,
    in one guarded batch.
  - From then on the variable is ignored, and the panel suggests setting it to
    `""`: with `keep_vars`, a deploy keeps a variable the file no longer names.
- **Recovery** of a locked-out installation uses a documented
  `wrangler d1 execute` script. The script also writes an `admin.recover` audit
  row.
- **Safeguards:**
  - An owner can't disable or demote themselves, nor remove or move the
    identity they are signed in with.
  - Disabling or demoting an owner, and removing or moving any owner's identity,
    are single guarded statements. Each does nothing if, afterwards, no active
    owner with at least one identity would remain.
  - Moving an identity from one administrator to another is logged with both
    names.
  - Every guarded write by an administrator also needs them to still hold the
    email they signed in with. Two owners removing each other's sign-in
    emails at the same moment can't both succeed: the later request is
    refused as `unauthorized`.
- **Disabling an administrator** lists the keys and apps they created and offers
  to revoke the keys.

### Protection against other sites and injected content

- **Resource isolation**, based on `Sec-Fetch-Site`:

  | Request | Response |
  | ------- | -------- |
  | `Sec-Fetch-Site` is `same-origin` or `none` | Served |
  | A top-level `GET` navigation from another site (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`), for example the return from Access sign-in | `/` is served; any other page gets `302` to `/` |
  | Anything else, including requests with no `Sec-Fetch-Site` | `403` |

  This stops pages on sibling subdomains from timing or triggering admin
  requests.
- **State changes:**
  - only `POST`, `PATCH` and `DELETE`;
  - they also require `Sec-Fetch-Site: same-origin`;
  - `POST` and `PATCH` bodies must have a `Content-Type` whose MIME type is
    exactly `application/json`. `DELETE` has no body;
  - `GET` never changes state.
- **Response headers:**
  - `Cache-Control: no-store`, including on the page that shows a new key once.
    The panel's own files are the exception: their names change with their
    content, so they are `private, max-age=31536000, immutable`;
  - `X-Content-Type-Options: nosniff`;
  - `Referrer-Policy: no-referrer`;
  - `Cross-Origin-Opener-Policy: same-origin`;
  - `Cross-Origin-Resource-Policy: same-origin`;
  - `Strict-Transport-Security: max-age=31536000`;
  - no CORS headers;
  - CSP: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`.
- **Rendering:**
  - templates escape automatically (Hono JSX), with no `raw`, `html` or
    `dangerouslySetInnerHTML`, and there is no `innerHTML`;
  - URLs are shown as text, never as links, broken after slashes in at most
    16 pieces;
  - hosts are shown in punycode;
  - names and key labels are stored without control and direction characters
    (bidi overrides and isolates), and confirmations drop them from older
    rows, so a sentence that names something reads as its button acts;
  - forms sent by the script are `method="post"`, so a submit before the script
    runs doesn't put their fields in the URL;
  - a new key's secret leaves the page when its dialog closes.

### Look

- **Short arcs.** Kısa's mark is an arc diagram: points along a line, joined
  by short arcs, as a short link joins two addresses. The page is warm white
  and ink, and the menu is ink in both schemes, with the arcs across its band.
  Vermilion acts and marks. Taking something away is wine, never vermilion, and
  always says so in words beside its icon. Green appears only as a tick beside
  words. Light and dark follow the system setting. Headings are set in
  Bricolage Grotesque, text in Instrument Sans, and links, IDs and keys in
  JetBrains Mono. A fallback font is drawn at the x-height of each while it
  loads.
- **Each app has an emblem:** its own few points and arcs on ink, one of them
  vermilion, drawn from a seed of its ID, so it is the same on every page.
  Each administrator's initials sit in a ring with their own arc of vermilion.
- **An app can have its own icon instead,** chosen on its Settings tab. The
  browser crops the picture to its middle square and draws it anew as a PNG of
  144 pixels, so nothing else in the file is sent. The Worker accepts only that
  size and form, and serves it from the panel's own host, behind the Access
  check. It is kept in a table of its own, so reading an app never reads the
  picture. SVG isn't accepted.
- **The arc field** is drawn by `worker/scripts/assets.mjs` from a fixed seed,
  as one SVG. The same script copies the ten woff2 files it uses from
  `@fontsource/bricolage-grotesque`, `@fontsource/instrument-sans` and
  `@fontsource/jetbrains-mono` (SIL OFL 1.1, named in NOTICE) into
  `worker/src/admin/generated/assets.ts`, and projects the world map into
  `worker/src/admin/generated/world.ts`. The Worker serves them itself, after
  the Access check, so the deployment needs no Workers Static Assets and the
  Deploy button works as before. `npm run lint` fails if the generated
  modules no longer match the script.
- **Dialogs, not long pages.** Each app has four tabs: Links, Keys, Visits and
  Settings. Creating and editing happen in native `<dialog>`s, opened with
  Invoker Commands (`commandfor`); the script stands in where a browser lacks
  them. A confirmation is a dialog of its own, not `window.confirm`, and names
  what will happen. A new key or sealed link is shown in a dialog that Escape
  doesn't close; leaving it opens the page that follows.
- **Visits** are drawn as server-rendered SVG: a column for each day, a map of
  the countries, and a bar for each country, referrer, device and browser.
  Each column and country has its count as a tooltip, and the days and the
  countries can be read as tables.
- **The map** shows the countries of Natural Earth (public domain) at 1:110m,
  from world-atlas, in the Equal Earth projection, which keeps the areas of
  countries true to each other. Antarctica is left out.
  - Each country with visits is shaded in one of five steps of vermilion, on a
    log scale from one visit to the busiest country, so that one visit still
    shows. A key names the counts of each step.
  - A country too small for that map (such as Singapore or Malta) is a dot at
    its place on the 1:50m map, drawn only when it has visits. Visits from no
    country (`XX`) or through Tor (`T1`) are named under the map.
  - The panel asks Analytics Engine for every country, not only the top 10
    that `GET /v1/stats` returns, with the same filter and bots left out. The
    API's answer doesn't change.

### Pages

- **Apps:** create (ID, name, prefix, analytics), rename, switch analytics,
  suspend.
- **Mobile apps**, on an app's settings page: add, edit, remove (section 2). The
  visits of an app that has one, and of each link that opens in one, say that
  those opens aren't counted.
- **Keys:**
  - create (the key is shown once);
  - **rotate**: a new key with the same app, label and hosts; the old one stays
    valid until you revoke it;
  - list with creator and last use;
  - revoke;
  - edit allowed hosts.
- **Links:**
  - list per app (newest first, or filtered by origin);
  - find by exact slug or ID;
  - create, edit and delete for any app, including root slugs;
  - optional URLs for iPhone and Android. A sealed link's are never put in the
    page: an empty field keeps the current one, and a box removes it.

  Sealed links show the limited view.
- **Analytics:** an overview per app and a view per link, with the unverified
  values labelled.
- **Administrators** (owners only): add, edit identities, change role, disable.
- **Audit log:** newest first, filterable by actor.
  - **Restore** on a `link.delete` row re-creates the link with the same ID,
    path and URL, and un-retires the path for the same app and kind. This also
    works for generated links.
    - It needs the ID and path to be free, and for a permanent generated link,
      its URL too. Otherwise it answers `409` and changes nothing: the path
      stays retired. If two administrators restore at once, only the one that
      restored it gets an audit row and `200`.
  - **Edit forms** send only the fields the person changed. A form opened
    before someone else's change can't quietly undo it.
  - Sealed links can't be restored this way, because their URL isn't recorded.
    The app creates them again.

## 9. Limits, quotas and plans

| Limit | Value |
| ----- | ----- |
| Requests per key | 120 a minute (`RL_KEY`) |
| Heavy calls per key: batch (up to 20), rewrite (up to 200), stats | 10 a minute (`RL_HEAVY`) |
| Request body | 16 KiB; 160 KiB for a batch, room for 20 links with three URLs each; 64 KiB in the admin panel. Reading stops at the limit, with or without `Content-Length` |

- **Rate limits:** Cloudflare applies them per location and approximately, over
  periods of 10 or 60 seconds. They stop abuse rather than act as exact quotas.
- **Re-printing labels:** 200 links a minute through batches, so 500 labels take
  about two and a half minutes.
- **The free plan's daily caps** reset at 00:00 UTC. Nothing inside the Worker
  can stop requests from being counted, so **anyone can use up the 100,000
  Workers requests a day**. Once that happens, every link shows Cloudflare's
  error 1027 until midnight UTC. The caps are:
  - Workers: 100,000 requests;
  - D1: 5 million rows read and 100,000 written;
  - Analytics Engine: 100,000 writes and 10,000 queries.
- **One key can spend a budget every app shares** (accepted by the owner,
  2026-12-15). A stats call runs 6 Analytics Engine queries, so 10 calls a
  minute spend the 10,000 daily queries in under 3 hours; stats then fail for
  every app until 00:00 UTC. A rewrite call writes about 800 D1 rows, so
  moving links back and forth spends the 100,000 daily writes in about
  12 minutes (plain creates take about 5 hours); changes then fail until
  00:00 UTC. Redirects keep working: they only read. Keys go to an
  installation's own apps, so the limits stay as they are, and the README
  says to revoke a key that misbehaves.
- **WAF rule:** the deployment guide sets up a Cloudflare WAF rate-limiting
  rule, which acts before the Worker.
  - On the Free plan it can match only on path, counts per IP over 10 s, and
    applies to the whole zone, so it also counts API and admin requests.
  - Pro can limit it to the short host.
  - Cloudflare doesn't document whether requests the WAF blocks count towards
    Workers requests.
- **Plan:** the Free plan is enough for family or personal use. Workers Paid
  (USD 5 a month) removes the daily caps. Move to it if the short domain is ever
  flooded on purpose, or if an installation serves enough traffic to come near
  them. Switching takes minutes and needs no change to Kısa.
- **Configuration variables:** `SHORT_HOST`, `SHORT_HOST_ALIASES`, `API_HOST`,
  `ADMIN_HOST`, `ADMIN_EMAILS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
  `ACCESS_IDPS`, `HOME_URL`, `NOT_FOUND_URL`.

## 10. Operations

The README documents each of these procedures.

- **Deploy:**
  - D1 migrations are applied first, then the Worker is deployed.
  - Migrations only add things, so the previous Worker keeps running against
    the new schema. (0005 replaces a unique index with a wider one, which the
    previous Worker's writes fit too.)
  - Once links have device destinations, a Worker from before 0005 ignores them,
    and takes such a link for one without. Don't go back to one.
  - The Custom Domains must have no existing DNS record.
- **Key rotation:** rotate in the panel, deploy the new key to the app, check
  its `last_used_at`, then revoke the old key.
- **Changing the short domain:** add the new host, move the old one to
  `SHORT_HOST_ALIASES`, and keep it for as long as printed labels exist.
- **Restoring D1 with Time Travel:**
  - **Before** restoring, export every audit row after the restore point, not a
    list of actions, which a new action could be missing from. Afterwards,
    apply again those that took access away. Otherwise revoked keys, and the
    sign-in emails of administrators that were removed or moved, work again.
  - The panel stays closed to everyone else, in Access, until that is done.
  - Apps then replay their idempotent creates. This is safe for an app that
    keeps its slugs and URLs.
- **Lost owners:** the recovery script (section 8).

## 11. Testing

Tests use `vitest` with `@cloudflare/vitest-plugin` (formerly `@cloudflare/vitest-pool-workers`), and CI runs lint,
type-check and tests on every push.

- **Seams:** the Worker takes its bindings from `env`, so tests pass doubles:
  - a D1 wrapper that runs a hook just before `batch()`, used to revoke the
    key or insert a competing slug or URL mid-request. Tests assert that no
    `500` occurs and nothing is written;
  - a failing D1, which must give `503`;
  - fake rate limiters, for deterministic `429`s;
  - a recording `VISITS`, which must write nothing when analytics are off and
    never a path or IP;
  - a fake `VISITS_SQL`, which must always receive the app filter and never be
    called for another app's link.
- **Access:** tests sign RS256 tokens with a test key, and inject the JWKS
  fetcher and `ctx.access`. They cover a wrong `aud`, `iss`, `exp` or `nbf`, a
  token with `common_name`, an unknown `kid`, a disallowed identity provider, a
  non-administrator email, and the resource-isolation rules.
- **Isolation and requirements:** for every endpoint:
  - no key, a bad key or a revoked key gets `401`;
  - app A can't list, get, change, delete or see stats for app B's links;
  - a host outside the allowlist gets `403`;
  - each idempotency case is covered.
- **Leak sweep:** one test creates a key and a sealed link, then calls every
  endpoint and panel page. It scans bodies, headers, cursors, audit rows and
  console output for the key, its hash, the slug and the URL.
- **Configuration:** a test reads the Wrangler config and checks that
  `workers_dev` and `preview_urls` are `false`, invocation logs are off, and no
  static assets are configured.
- **Clients:** both the TypeScript and Python clients are tested against
  `wrangler dev` in CI.
- **Lint:** forbids `===` comparisons on key hashes, and forbids `raw`, `html`
  and `dangerouslySetInnerHTML`.
- **Staging (optional, manual workflow):** a smoke test against a real D1
  database checks the limits that Miniflare doesn't enforce, such as bound
  parameters, queries per invocation and upsert behaviour. A Playwright run
  through real Access sign-in is also part of it. Both need Cloudflare
  credentials, so they don't run on every push.

## 12. Settled during the build

Small choices made while writing the code, within the design above.

- **Local development:** when `ADMIN_HOST` is a `.localhost` name,
  `DEV_ADMIN_EMAIL` signs requests in without Access. On any other host it is
  ignored. Plain `http:` is not redirected on `localhost` or `.localhost`
  names.
- **Configuration files:** `worker/wrangler.jsonc` serves development and
  tests. Each operator keeps their real settings in
  `worker/wrangler.production.jsonc`, which git ignores, copied from
  `wrangler.production.example.jsonc`.
- **Stats without the SQL binding:** if `VISITS_SQL` isn't bound, the stats
  endpoints answer `503` and the panel says how to add it. The development
  config leaves it out because it isn't simulated locally.
- **Strict bodies:** unknown fields in a request body are refused with
  `invalid_request`.
- **Scripts:** `worker/scripts/dev-seed.mjs` seeds a local database with an
  app and key; `worker/scripts/recover-owner.mjs` is the recovery script of
  section 8.
- **Clients:** `clients/typescript` and `clients/python` follow
  `openapi/kisa-v1.yaml`. They aren't published to npm or PyPI yet; that is
  the owner's decision.
