# kisa-client

A small, typed TypeScript client for the v1 app API of
[Kısa](../../README.md), the self-hosted URL shortener that runs on
Cloudflare Workers.

- No runtime dependencies: it uses the platform's `fetch`.
- Node.js 22 or later (or any runtime with `fetch` and `AbortSignal.timeout`).
- Field names stay in snake_case, exactly as the API sends them
  (`short_url`, `expires_at`, `next_cursor`).
- The contract is [`openapi/kisa-v1.yaml`](../../openapi/kisa-v1.yaml), and the
  behaviour behind it is described in
  [`docs/decisions.md`](../../docs/decisions.md).

The API sends no CORS headers, so use the client from servers, not browsers.
An app key belongs on a server anyway.

## Installation

The package isn't published to npm, and a package of that name there is
someone else's. Build it from this repository:

```sh
git clone https://github.com/asyavuz/kisa.git kisa
cd kisa
npm install
npm run build --workspace clients/typescript
```

Then add it to your app, either as a link to the folder:

```sh
npm install /path/to/kisa/clients/typescript
```

or as a tarball, which doesn't depend on the checkout staying where it is:

```sh
cd /path/to/kisa/clients/typescript && npm pack
cd /path/to/your-app && npm install /path/to/kisa/clients/typescript/kisa-client-0.1.0.tgz
```

## Usage

```ts
import { KisaClient } from "kisa-client";

const kisa = new KisaClient({
  baseUrl: "https://api.short.example", // your API_HOST, without /v1
  apiKey: process.env.KISA_API_KEY ?? "",
});

const { link, created } = await kisa.createLink({
  url: "https://example.com/l/a1b2",
  slug: "a1b2",
  note: "Living room, shelf A",
});
console.log(created ? "Created" : "Already there", link.short_url);

for await (const each of kisa.links({ origin: "https://example.com" })) {
  console.log(each.id, each.short_url);
}
```

### Options

| Option      | Default                | Notes |
| ----------- | ---------------------- | ----- |
| `baseUrl`   | (required)             | The API host's origin, without `/v1`. It must be `https`, except for `localhost`, `127.0.0.1` and `*.localhost`. A trailing slash is removed. |
| `apiKey`    | (required)             | An app key, `kisa_` + 12 base32 + `_` + 43 base62 characters. A malformed key is a `TypeError` in the constructor. |
| `fetch`     | the global `fetch`     | For tests, proxies or other runtimes. |
| `timeoutMs` | `10000`                | Per request, including reading the body. |
| `userAgent` | `kisa-client/<version>` | Replaces the `User-Agent` header: printable ASCII, without line breaks. |

### Methods

| Method | API call |
| ------ | -------- |
| `me()` | `GET /v1/me` |
| `createLink(input)` | `POST /v1/links`, giving `{ link, created }` |
| `createLinks(inputs)` | `POST /v1/links/batch`, giving one result per item, in order |
| `listLinks({ limit, cursor, origin })` | `GET /v1/links`, one page |
| `links({ limit, origin })` | Every page of `GET /v1/links`, as an async iterable |
| `getLink(id)` | `GET /v1/links/{id}` |
| `getLinkBySlug(slug)` | `GET /v1/links/by-slug/{slug}` |
| `updateLink(id, changes)` | `PATCH /v1/links/{id}` |
| `deleteLink(id)` | `DELETE /v1/links/{id}` |
| `rewriteOrigin({ from, to, after })` | `POST /v1/links/rewrite-origin`, one page of up to 200 links |
| `rewriteOriginAll({ from, to })` | Calls `rewriteOrigin` until `next` is null |
| `stats({ from, to, includeBots })` | `GET /v1/stats` |
| `linkStats(id, { from, to, includeBots })` | `GET /v1/links/{id}/stats` |

`createLink`, `createLinks` and `updateLink` also take `ios_url` and
`android_url`: where visitors on those phones go instead of `url`, such as an
app store. The key must be allowed to link to their hosts too.

`updateLink` sends only the keys you pass. `null` clears any of them but `url`:

```ts
await kisa.updateLink(link.id, { note: null }); // clears the note, leaves everything else
```

Both stats methods answer `{ analytics: false }` when the app doesn't record
visits, so check `analytics` before reading the counts.

## Idempotent create

`createLink` is safe to repeat, which is what you want after a timeout or a
lost connection:

- **With a `slug`:** if the app already has a live link at that slug with the
  same `url`, `ios_url`, `android_url`, `expires_at` and `sealed`, you get that link back with
  `created: false` (HTTP 200). The note isn't compared, and the existing note
  is kept. Anything else is a `slug_taken` error.
- **Without a `slug` or `expires_at`:** the app has at most one permanent
  generated link per `url`, `ios_url` and `android_url`. Creating it again returns the existing link with
  `created: false`.
- **Without a `slug` but with `expires_at`:** every call creates a new link.
  Repeating it after a timeout can leave you with two.

`created` is `true` only for HTTP 201, when this call made the link.

## Sealed links

A sealed link is for sharing: both its short URL and its destination grant
access, so the API hides them. Create one with `sealed: true` and a random
chosen slug of at least 26 characters, such as 26 lower-case base32 characters
(130 bits):

```ts
const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
const slug = Array.from(crypto.getRandomValues(new Uint8Array(26)), (b) => alphabet[b % 32]).join("");

const { link } = await kisa.createLink({ url: shareUrl, slug, sealed: true });
// Store link.short_url now: no later answer will show it.
```

Only the answer to `createLink` shows a sealed link's `slug`, `short_url`,
`url`, `ios_url` and `android_url`. Repeating the same create also shows them, because you already know
them. Every other answer sets those fields to `null`: `getLink`,
`getLinkBySlug`, `listLinks`, `updateLink`, the existing link in a
`slug_taken` error, and `createLinks` results. So store the short URL when you
create the link; for links made in a batch, build it from the slug you sent and
the app's prefix (`https://<short host>/<prefix>/<slug>`).

## Errors

Every failed call rejects with a `KisaError`. There are no automatic retries.

| Property     | Meaning |
| ------------ | ------- |
| `status`     | The HTTP status, or `0` when there was no response |
| `code`       | The API's `code`, such as `host_not_allowed` or `slug_taken`, or one of the client's own: `network`, `timeout`, `invalid_response` |
| `title`, `detail` | From the problem document |
| `retryAfter` | Seconds to wait, from `Retry-After` (sent with `rate_limited` 429 and `unavailable` 503) and at most 3600, otherwise `null` |
| `link`       | For `slug_taken`: the existing link, when the slug belongs to your app |
| `problem`    | The problem document as received, or `null` |

The message is `` `${status} ${code}: ${detail}` ``, for example
`403 host_not_allowed: This key isn't allowed to link to that host`.

`invalid_response` means the answer wasn't one the API sends: for example, an
HTML error page from a proxy, a body that isn't JSON, or a redirect (the client
doesn't follow redirects).

```ts
import { KisaError } from "kisa-client";

try {
  await kisa.createLink({ url, slug });
} catch (err) {
  if (!(err instanceof KisaError)) throw err;
  if (err.code === "slug_taken") {
    // err.link is the link already at that slug, if it is your app's.
  } else if (err.retryAfter !== null) {
    // rate_limited or unavailable: wait err.retryAfter seconds, then try again.
  } else {
    throw err;
  }
}
```

Batch items don't throw: each result of `createLinks` is either
`{ status: 200 | 201, link }` or `{ status, error }`, where `error` is a
problem document. An item with status 503 wasn't completed (the database
failed, or the request ran out of queries); it and any later items can be sent
again. Before answering 503, Kısa checks whether the database saved the item
anyway, and answers 201 if it did. Only if that check fails too can a 503 item
exist after all, and a generated link with an expiry is then made twice.

`rewriteOriginAll` stops at the first error, for example `rate_limited`, as
rewrites count against the heavy rate limit (10 a minute per key). Calling it
again is safe: links already moved no longer match `from`.

## The API key

The client sends the key only as `Authorization: Bearer <key>`. It keeps the
key in a private field, so it doesn't appear in `JSON.stringify(client)` or
`console.log(client)`. No error message, error property or thrown value
contains it, even if a server or a custom `fetch` echoes it back.

## Development

```sh
npm run build      # tsc -p tsconfig.build.json, into dist/
npm run typecheck
npm run lint
npm test           # unit tests with a fake fetch
```

The integration tests in `test/integration.test.ts` run only when both
`KISA_BASE_URL` and `KISA_API_KEY` are set, for example against `wrangler dev`
with a seeded app whose key allows `example.com` and `*.example.org`, with
analytics off:

```sh
# API_HOST in worker/wrangler.jsonc is api.localhost; use wrangler dev's port.
KISA_BASE_URL=http://api.localhost:8787 KISA_API_KEY=kisa_… npm test
```

Each run uses its own random slugs and URLs, so it can be repeated against the
same database.

## Licence

Apache License, Version 2.0, like the rest of Kısa. Provided "as is", without
warranty of any kind: see the [disclaimer](../../README.md#disclaimer).
