# Plan: mobile apps and device destinations

Status: agreed with the owner on 2026-12-24. Two branches, neither deployed:

1. `feat/app-links`: a phone opens an installed app from a short link.
2. `feat/device-destinations`, on top of it: a phone without the app, or any
   phone, goes to a different destination.

## What the owner decided

- General, for any app and for iPhone and Android; nothing specific to one app.
- Opening an app is set in the app's settings, for slug patterns.
- A store page is set once per mobile app, not per link, and is optional: an
  app whose links also work in a browser leaves it empty.
- A link can have its own iPhone and Android URL, which win over the store page.

## Facts it rests on (vendor documentation, read 2026-12-24)

- iOS reads `https://<host>/.well-known/apple-app-site-association` and Android
  `https://<host>/.well-known/assetlinks.json`: HTTPS, no redirect, one file per
  host. Android requires `application/json`.
- `?` matches one character and `*` any number, on both. Apple's components are
  case-sensitive unless `caseSensitive` is `false`. Android's documentation
  doesn't say.
- Android 15 and later, with Google services, apply path rules from the file
  (`relation_extensions`, `dynamic_app_link_components`). They can only narrow
  the app's manifest. Malformed or empty rules are discarded, and the manifest
  alone decides. Android 14 and earlier ignore them.
- Android: the rules may be declared once only per site, relation and app.
- An iPad usually sends a Mac's user agent.

## Branch 1: opening an installed app

### Data: migration `0004_mobile_apps.sql`

```sql
CREATE TABLE mobile_apps (
  id           TEXT PRIMARY KEY,      -- 'mob_' + 12 random base32 characters
  app_id       TEXT NOT NULL REFERENCES apps(id),
  platform     TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  identifier   TEXT NOT NULL,         -- 'TEAMID.bundle.id', or the package name
  fingerprints TEXT NOT NULL,         -- JSON array; '[]' for ios
  patterns     TEXT NOT NULL,         -- JSON array of slug patterns, at least one
  version      INTEGER NOT NULL DEFAULT 1,
  created_at, created_by, updated_at, updated_by,
  UNIQUE (platform, identifier)
);
CREATE INDEX mobile_apps_app ON mobile_apps (app_id, created_at, id);
```

`UNIQUE (platform, identifier)` keeps one declaration per mobile app, as
Android requires. One mobile app can't belong to two Kısa apps.

### Rules (`lib/mobile.ts`, pure functions)

- **iPhone identifier:** `^[A-Z0-9]{10}\.` and a bundle ID of letters, digits,
  `-` and `.`, with no empty part and no `*`; at most 166 characters.
- **Android package:** at least two parts, each a letter then letters, digits or
  `_`; at most 255 characters.
- **Fingerprints** (Android only, 1 to 5): SHA-256, 64 hex digits with or
  without colons; stored in upper case with colons, without repeats.
- **Patterns** (1 to 10): `[a-z0-9?-]{1,25}` after lower-casing, without
  repeats. `*` is refused. 25 is one less than a sealed slug's minimum, so no
  pattern can match a sealed link.
- **At most 20** mobile apps per app.
- Anything wrong is `400 invalid_request`, naming the field.

### The two files (`short/wellknown.ts`)

- Fixed paths, answered before the path grammar, on the short host and its
  aliases, for `GET` and `HEAD`; other methods get `405` as today.
- `200`, `application/json`, never a redirect. With nothing to list:
  `{"applinks":{"details":[]}}` and `[]`, never `NOT_FOUND_URL`.
- One D1 query, in a fixed order. When D1 fails: `503` with `Retry-After`.
- `Cache-Control: public, max-age=300`. Nothing is written to `VISITS`.
- Each pattern becomes `/<prefix>/<pattern>`. Apple's components also carry
  `"caseSensitive": false`.
- Suspended apps stay listed: suspending stops keys, not links.
- `/robots.txt` allows these two paths before `Disallow: /`, in case a
  verifier honours it.
- The other headers of the short host stay: HSTS, `nosniff`, `noindex`.

### Changes (`core/mobile.ts`)

Add, edit and remove follow section 6 of the decisions: one guarded batch, the
audit row on the same condition, and the outcome read back. Edits and removals
require the `version` the request read. Audit actions `mobile.add`,
`mobile.update` and `mobile.remove`, with the Kısa app, platform, identifier,
fingerprints and patterns (before and after for an edit). The platform can't be
changed. Refusals: `409` when the identifier is in use or someone else's change
won, `401` when the administrator is no longer active, `404` when it is gone.
The limit of 20 is a condition of the insert itself. An edit uses
`UPDATE OR IGNORE`, so that a taken identifier is a `409`, not a failed batch.
Audit rows follow `changes() = 1`. An edit that changes nothing writes nothing.

### Panel

A **Mobile apps** card on the app's settings page: each entry with its platform,
identifier, fingerprints and full patterns (`/k/?????`), an edit dialog and
**Remove** with a confirmation; an add dialog per platform. Hints say that `?` is one
character, that generated and root slugs can't open an app, that phones may
take a day or more to notice a change, and, for Android, that version 14 and
earlier ignore the patterns, so the app's manifest must keep to the prefix and
to the length of its slugs, or sealed links open in the app there.

### Tests

- Each rule in `lib/mobile.ts`, its limits, and what it refuses: `*`, 26
  characters, an empty list, `/`, a wildcard bundle ID.
- Both files: exact JSON for two Kısa apps with several entries; empty; on an
  alias; `HEAD`; `POST`; D1 down; `NOT_FOUND_URL` set; no visit recorded; other
  `/.well-known/` paths still `404`.
- Panel: add, edit, remove, their audit rows and rendered pages; a taken
  identifier; the 21st entry; another app's entry ID; a lost race and an
  administrator disabled mid-request write nothing (hooked D1); the limit and
  the identifier hold when another request wins the race.
- A suspended app in both files, and every header of both answers.

## Branch 2: device destinations and store pages

### Data: migration `0005_device_destinations.sql`

- `mobile_apps.store_url TEXT`, null for none, at most 2,048 characters. It
  passes the check of an administrator's destination, Kısa's own hosts refused.
- `links.ios_url`, `ios_origin`, `android_url`, `android_origin`, null for none,
  with the same length check as `url`.
- Partial indexes `(app_id, ios_origin, id)` and `(app_id, android_origin, id)`
  where not null, for the origin rewrite.
- `links_app_urls_permanent`, unique on the app, `url` and both device URLs
  (`COALESCE(…, '')`), replaces `links_app_url_permanent`. The new index is
  created before the old one is dropped. The previous Worker keeps running in between: it names no index, and
  the links it makes have no device URLs.
  Once links have device URLs, going back to the previous Worker makes it ignore
  them and take such a link for one without: the README says so.

### Redirect

For a live link, by user agent:

| Visitor | Goes to the first that is set |
| ------- | ----------------------------- |
| iPhone, iPod, an iPad that says so | `ios_url`; the store page of an iPhone entry whose patterns match; `url` |
| Android phone or tablet | `android_url`; the store page of an Android entry whose patterns match; `url` |
| Everything else, bots and link previews included | `url` |

- Windows Phone names both systems in its user agent and counts as neither.
- If several entries match, the oldest with a store page wins.
- Store pages apply to chosen slugs only, as patterns do. Expired and unknown
  links still get the usual answer first.
- Still one D1 query: a subquery returns the app's entries for the visitor's
  platform that have a store page, and the Worker matches the patterns. `HEAD` goes where `GET` does. Visits are recorded as now.

### API

- `ios_url` and `android_url` on create, batch and `PATCH` (`null` clears), and
  in the link object. Both null in every view that hides a sealed link's `url`.
- Each passes the checks of `url`, the key's allowed hosts included. The error
  names the field. The shape of all three is checked before any host, so
  a malformed URL is `400` even beside a host that isn't allowed.
- **Same link:** a create is idempotent only if both device URLs match too.
- **Changing with a key:** as today the link's current `url` must be on an
  allowed host. A device URL can be replaced or cleared only if its current host
  is allowed too, so a key can't undo what an administrator set elsewhere. `DELETE` needs
  every URL of the link to be on an allowed host, for the same reason.
- **`rewrite-origin`** moves every URL of a link that is on `from`, including
  links where only a device URL is, whatever host its other URLs are on.
  `too_long` and `url_taken` cover all three. Each statement picks its links by
  a `UNION` of three indexed ranges, never an `OR` that could scan the app.
- **`origin`** and the origin filter of the list still mean `url` alone.
- The batch body limit rises from 64 KB to 160 KB: 20 links with three URLs of
  2,048 characters don't fit in 64 KB.

### Audit and restore

Details record both device URLs; for a sealed link their origins and SHA-256
only. Restore brings them back, checks them as destinations again, and accepts
older entries that lack them.

### Panel

Two optional fields in the new-link and edit dialogs; the link page lists the
device destinations. A sealed link's are never put in the page: the fields start
empty, meaning keep, with a **Remove** checkbox for each that is set. The mobile
app dialogs gain **Store page**, with a hint to
leave it empty if the links also work in a browser.

### Clients and contract

`openapi/kisa-v1.yaml`, both clients, their tests and READMEs. The clients read
a missing device URL as null, so they still work with an older Worker.

### Tests

- The table above, for every row and precedence, with real user agents.
- Store page: matching and non-matching slugs, capitals in the request, root and
  generated links, an expired link, an older entry without a store page beside a
  newer one with it, the other platform's entry only.
- API: validation and allowed hosts per field, idempotency both ways, two
  permanent links differing only in a device URL, a concurrent create, `PATCH`
  set, clear and the key rule, a full batch at the new size limit.
- Rewrite: only a device URL on `from`, all three, paging over the union,
  `too_long` through a device URL, exactly the moved links in the audit row, and
  the rows read for one device URL in an app of 1,500 links.
- Restore with device URLs, from an older entry, and beside a permanent link that
  differs only in a device URL.
- A leak sweep, which section 11 of the decisions describes but the tests lack:
  a sealed link with both device URLs, through every endpoint and page.
- Clients: a link without the two fields reads as null.

## Documentation

`docs/decisions.md` (sections 2, 3, 4, 6, 8, 9 and 12), `README.md` (a section on
mobile apps, the API table, administration, a FAQ entry), both client READMEs
and `CHANGELOG.md`.

## Known limits, to be documented

- Opens in the app never reach Kısa, so they aren't counted, and expired or
  deleted links still open it.
- Both files are public: they show which apps an installation serves.
- A store doesn't pass the link on: after installing, it has to be opened again.
- With the app installed, a link opened inside a browser can still reach the
  store page.
- Only a real phone and a real app identifier can prove the last step.

## Checks before each branch is finished

`make lint` and `make test`, our Semgrep rules, the panel looked at in a browser
through `wrangler dev`, and a Neon High review of the diff.

## Independent review (Gemini 4 Neon High, 2026-12-24)

15 findings. Each was checked against the code; the plan above has the changes.

| # | Finding | Verdict |
| - | ------- | ------- |
| 1 | `robots.txt` may stop Android's verification | Unconfirmed: the vendors' pages don't mention it. The two files are allowed anyway |
| 2 | The new unique index can't share the old one's name | Confirmed: named |
| 3 | The rewrite over three columns could scan, and miscount a page | Confirmed: `UNION` of indexed ranges, and a test of the rows read |
| 4 | A key could delete what an administrator set; the rewrite reaches links with another main host | First part confirmed: `DELETE` checks every URL. The second is intended, and now written down |
| 5 | `store_url` had no validation | Confirmed |
| 6 | The leak sweep test doesn't exist | Confirmed: written in branch 2 |
| 7 | A sealed link's device URLs in the edit dialog | Confirmed: empty fields and a **Remove** checkbox |
| 8 | Clients must fill in missing fields | Confirmed |
| 9 | Limits and uniqueness need conditions inside the batch | Confirmed |
| 10 | Restore's uniqueness check needs the device URLs | Confirmed |
| 11 | On Android 14 and earlier, a prefix-only manifest opens sealed links | Confirmed: in the hint and the README |
| 12 | Shape of all URLs before any host | Confirmed |
| 13 | Tests a wrong build would pass | Confirmed: added |
| 14 | Going back to the previous Worker | Confirmed: documented |
| 15 | Smaller omissions (section 1, test reset, audit mark) | Confirmed |

## Independent review of the code (Gemini 4 Neon High, 2026-12-24)

No high findings on either branch. Each was checked against the code.

| Branch | Finding | Verdict |
| ------ | ------- | ------- |
| 1 | A change that lost to a removal answered `409`, not `404` | Confirmed: fixed, with a race test |
| 1 | The suspended-app and header tests were too weak | Confirmed: extended |
| 1 | `pathAdvancedPattern` is from Android 8, not 12 | Wrong: Android's reference gives API level 31 for the manifest attribute |
| 1 | Hosts table and schema out of date in the docs | Confirmed: fixed |
| 2 | A rewrite reads every link already on the new origin | Confirmed: a partial index on the marker, and a test of the rows read |
| 2 | The order of store pages rested on a subquery's `ORDER BY` | Confirmed: ordered inside the aggregate; the test now fails without it |
| 2 | The lookup of a permanent link didn't match its index | Confirmed: written as the index has it |
| 2 | Replacing and removing a sealed link's destination at once removed it | Confirmed: refused; an empty field keeps it |
| 2 | The leak sweep checked no status codes, cursors or real stats | Confirmed: extended |
| 2 | Several texts still spoke of one URL | Confirmed: fixed |
