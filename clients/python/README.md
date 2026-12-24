# kisa-client

A typed Python client for the [Kısa](../../README.md) app API (v1): short links
for your own apps, on your own domain. It follows
[`openapi/kisa-v1.yaml`](../../openapi/kisa-v1.yaml) and offers a synchronous
`KisaClient` and an asynchronous `AsyncKisaClient` with the same methods.

- Python 3.10 or later; one dependency, [httpx](https://www.python-httpx.org/).
- Fully typed (`py.typed`); responses are frozen dataclasses whose attributes
  are the wire field names.
- Nothing is retried automatically. You decide what is safe to retry.

## Installation

The client isn't on PyPI, and a package of that name there is someone else's.
Install it from this repository, pinned to a tag or commit (replace `<ref>`):

```sh
# uv
uv add "kisa-client @ git+https://github.com/asyavuz/kisa.git@<ref>#subdirectory=clients/python"

# pip
pip install "kisa-client @ git+https://github.com/asyavuz/kisa.git@<ref>#subdirectory=clients/python"
```

From a local checkout, `uv add ./clients/python` or
`pip install ./clients/python` works too.

## Example

```python
import os

from kisa import KisaClient, KisaError

with KisaClient("https://api.short.example", os.environ["KISA_API_KEY"]) as kisa:
    result = kisa.create_link("https://example.com/shelf/a1", slug="a1", note="Living room")
    print(result.link.short_url, "created" if result.created else "already there")

    for link in kisa.iter_links(origin="https://example.com"):
        print(link.id, link.short_url, link.url)

    try:
        kisa.create_link("https://not-on-the-allowlist.example/")
    except KisaError as err:
        print(err)  # 403 host_not_allowed: This key isn't allowed to link to that host
```

The asynchronous client has the same methods as coroutines, and `iter_links`
is an async iterator:

```python
from kisa import AsyncKisaClient


async def main(key: str) -> None:
    async with AsyncKisaClient("https://api.short.example", key) as kisa:
        me = await kisa.me()
        async for link in kisa.iter_links(limit=200):
            ...
```

## The client

```python
KisaClient(base_url, api_key, *, timeout=10.0, transport=None, user_agent=None)
```

- **`base_url`** is your installation's API host, such as
  `https://api.short.example`, without `/v1`. It must use https; plain http is
  accepted only for `localhost`, `127.0.0.1` and `*.localhost`. A trailing
  slash is removed.
- **`api_key`** is an app key, `kisa_<12 base32>_<43 base62>`. A malformed key
  raises `ValueError` straight away. The key is sent as
  `Authorization: Bearer <key>` and kept only in the HTTP client's headers: it
  never appears in `repr()`, in the client's own traceback locals or in a
  `KisaError`, even if a server, a proxy or a transport echoes it back. A
  `KisaError` doesn't chain httpx's exception, whose request holds the key:
  its name and message are in `detail`. Keep the key in a secret store or an
  environment variable, not in code.
- **`transport`** takes any httpx transport, such as `httpx.MockTransport` in
  tests (`httpx.AsyncBaseTransport` for the async client).
- **`user_agent`** replaces the default `kisa-client-python/<version>`. It must be printable
  ASCII, without line breaks, or the client raises `ValueError`.

Use the client as a context manager, or call `close()` (`await close()` for
the async client) when you are done.

| Method | Endpoint |
| ------ | -------- |
| `me()` | `GET /v1/me` |
| `create_link(url, *, slug=None, expires_at=None, note=None, sealed=False, ios_url=None, android_url=None)` | `POST /v1/links` |
| `create_links(items)` | `POST /v1/links/batch` |
| `list_links(*, limit=None, cursor=None, origin=None)` | `GET /v1/links` |
| `iter_links(*, limit=None, origin=None)` | `GET /v1/links`, following `next_cursor` |
| `get_link(link_id)` | `GET /v1/links/{id}` |
| `get_link_by_slug(slug)` | `GET /v1/links/by-slug/{slug}` |
| `update_link(link_id, *, url=UNSET, expires_at=UNSET, note=UNSET, ios_url=UNSET, android_url=UNSET)` | `PATCH /v1/links/{id}` |
| `delete_link(link_id)` | `DELETE /v1/links/{id}` |
| `rewrite_origin(from_origin, to_origin, *, after=None)` | `POST /v1/links/rewrite-origin` |
| `rewrite_origin_all(from_origin, to_origin)` | the same, until `next` is `None` |
| `stats(*, from_date=None, to_date=None, include_bots=False)` | `GET /v1/stats` |
| `link_stats(link_id, *, from_date=None, to_date=None, include_bots=False)` | `GET /v1/links/{id}/stats` |

`ios_url` and `android_url` are where visitors on those phones go instead of
`url`, such as an app store. The key must be allowed to link to their hosts too.

Timestamps are timezone-aware `datetime` objects and stats dates are
`datetime.date`. When you pass `expires_at` as a `datetime`, it must be
timezone-aware; the client sends it in UTC. A string is sent unchanged.

## Idempotency: `created`

`create_link` returns a `CreateResult(link, created)`. `created` is `True` when
this call made the link (HTTP 201) and `False` when an identical link already
existed (HTTP 200):

- **No slug, no expiry** (a permanent generated link): one link per `url`,
  `ios_url` and `android_url`. Asking again for the same three returns the existing link.
- **A chosen slug:** the same slug with the same URLs, expiry and sealing returns
  the existing link, as long as it hasn't expired. The note isn't compared, and the existing note is kept.
  Anything else is a `slug_taken` error, whose `link` attribute holds the
  existing link when it belongs to your app. Use `update_link` to change it.
- **No slug, with an expiry:** always a new link.

So after a timeout you can safely send the same create again in the first two
cases: you get the link either way, with `created=False` if the first attempt
had succeeded. A generated link with an expiry has no such guarantee; retrying
it can leave a duplicate.

`create_links` handles each item as `create_link` would and returns a
`BatchResult` per item, in order. A failed item doesn't raise: its result has
`error` (a `KisaError`) instead of `link`, and `result.created` tells a new
link from an existing one. An item with status 503 wasn't completed (the
database failed, or the request ran out of queries); it and any later items
can be sent again. Before answering 503, Kısa checks whether the database
saved the item anyway, and answers 201 if it did. Only if that check fails too
can a 503 item exist after all, and a generated link with an expiry is then
made twice.

## Sealed links

A sealed link is for sharing, where the short URL and the destination both
grant access. It needs a **random** chosen slug of at least 26 characters:

```python
import secrets

slug = "".join(secrets.choice("abcdefghijklmnopqrstuvwxyz234567") for _ in range(26))
result = kisa.create_link(share_url, slug=slug, sealed=True)
save(result.link.short_url, result.link.url)  # store them now
```

**Only the response to `create_link` shows a sealed link's `slug`,
`short_url`, `url`, `ios_url` and `android_url`.** Every other response (get, list, by-slug, update,
batch results, and the existing link in a `slug_taken` error) has `None` in
those fields, and keeps `origin`, `expires_at`, `note` and the
timestamps. Store what you need from the create result. Repeating the
identical `create_link` returns the link with the fields filled in again,
because you already know them. Create sealed links with `create_link`, not
`create_links`, if you want the short URL back from the server.

## Updating: `UNSET` and `None`

`update_link` sends only the arguments you give. `None` clears `expires_at`,
`note`, `ios_url` or `android_url`; leaving an argument out (its default, `kisa.UNSET`) leaves the field as
it is. The URL can be changed but not cleared.

```python
kisa.update_link(link_id, note=None)  # clears the note only
kisa.update_link(link_id, expires_at=next_week)  # changes the expiry only
```

## Errors and `retry_after`

Every failure raises `kisa.KisaError`:

| Attribute | Meaning |
| --------- | ------- |
| `status` | The HTTP status, or `0` when there was no response |
| `code` | The API's error code, or `network`, `timeout` or `invalid_response` |
| `title`, `detail` | From the problem details (the server's `detail` never repeats a slug, URL or key), or the client's own explanation |
| `retry_after` | Seconds from the `Retry-After` header, at most 3600, or `None` |
| `link` | For `slug_taken`, the existing link when the server sent it |
| `problem` | The raw problem details object, or `None` |

`str(err)` reads `"<status> <code>: <detail>"`. The API's codes are
`invalid_request`, `unauthorized`, `forbidden`, `host_not_allowed`,
`app_suspended`, `not_found`, `method_not_allowed`, `slug_taken`, `url_taken`,
`edit_conflict`, `payload_too_large`, `unsupported_media_type`,
`rate_limited`, `internal` and `unavailable` (`kisa.ERROR_CODES`). The client
adds:

- `network`: the request failed before a response arrived;
- `timeout`: the server didn't answer in time;
- `invalid_response`: the response wasn't what the API promises, such as a
  proxy's HTML error page or a body of the wrong shape.

`rate_limited` (429) and `unavailable` (503) come with `Retry-After`. The
client never retries by itself; wait for `retry_after` and try again if the
call is safe to repeat:

```python
import time


def with_retry(call, attempts=3):
    for attempt in range(attempts):
        try:
            return call()
        except KisaError as err:
            if err.code not in ("rate_limited", "unavailable") or attempt == attempts - 1:
                raise
            time.sleep(err.retry_after or 1)


result = with_retry(lambda: kisa.create_link(url, slug="a1"))
```

Batches, origin rewrites and stats count against a stricter rate limit (10
calls a minute per key). If `rewrite_origin_all` stops with an error, the
pages before it stay done; calling it again carries on, because moved links no
longer match the old origin.

## Stats

`stats()` and `link_stats()` return `Stats`, or `StatsOff` when the app
doesn't record visits:

```python
from kisa import Stats

report = kisa.stats(include_bots=False)
if isinstance(report, Stats):
    print(report.from_, report.to, report.visits)  # from_ is the wire field "from"
```

Counts are estimates from sampled data, and country, referrer, device and
browser come from the visitor unverified.

## Development

```sh
uv sync
uv run pytest
uv run mypy src tests
uv run ruff check .
uv run ruff format --check .
```

The unit tests use `httpx.MockTransport`. `tests/test_contract.py` checks the
models, request bodies and error codes against `openapi/kisa-v1.yaml`. The
integration tests in `tests/test_integration.py` run only when
`KISA_BASE_URL` and `KISA_API_KEY` are set, against an API whose key allows
`example.com` and `*.example.org`, with analytics off, such as `wrangler dev`
seeded by `worker/scripts/dev-seed.mjs`.

## Licence

Apache License, Version 2.0. See [LICENSE](../../LICENSE). Provided "as is",
without warranty of any kind: see the [disclaimer](../../README.md#disclaimer).
