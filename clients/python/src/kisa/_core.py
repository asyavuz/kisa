"""What the synchronous and asynchronous clients share: request building and response handling.

Each operation is described by a :class:`Call`: the method, path, query and
JSON body to send, and the function that turns the response into a result.
The clients only differ in how they send it.
"""

from __future__ import annotations

import datetime as _dt
import email.utils
import json
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Final, Generic, TypeVar
from urllib.parse import quote, urlsplit

import httpx

from ._version import __version__
from .errors import KisaError, invalid_response
from .models import (
    BatchResult,
    CreateLinkInput,
    CreateResult,
    Link,
    LinkPage,
    Me,
    RewriteResult,
    Stats,
    StatsOff,
    Unset,
    batch_results,
    problem_error,
    stats_result,
)

T = TypeVar("T")

API_KEY_PATTERN: Final = re.compile(r"kisa_[a-z2-7]{12}_[0-9A-Za-z]{43}", re.ASCII)
BAD_API_KEY: Final = (
    "api_key is not a Kısa app key (expected kisa_ + 12 base32 characters + _ + "
    "43 base62 characters)"
)
DEFAULT_USER_AGENT: Final = f"kisa-client-python/{__version__}"
REDACTED: Final = "[redacted]"
_LOCAL_HOSTS: Final = frozenset({"localhost", "127.0.0.1"})


# --- Construction ---------------------------------------------------------------------------


def is_api_key(value: object) -> bool:
    """True if ``value`` has the shape of an app key. Uses fullmatch: ``$`` would allow a
    trailing newline."""
    return isinstance(value, str) and API_KEY_PATTERN.fullmatch(value) is not None


def normalise_base_url(base_url: str) -> str:
    """Checks the API base URL and strips any trailing slash.

    It must be https, except for localhost, 127.0.0.1 and ``*.localhost``,
    which may also use http. Error messages never repeat the URL.
    """
    if not isinstance(base_url, str):
        raise TypeError("base_url must be a string")
    try:
        parts = urlsplit(base_url.strip())
        host = parts.hostname
        _ = parts.port  # raises ValueError for a malformed port
    except ValueError:
        raise ValueError("base_url is not a valid URL") from None
    if not host:
        raise ValueError(
            "base_url must be an absolute URL with a host, such as https://api.example.com"
        )
    if parts.username is not None or parts.password is not None:
        raise ValueError("base_url must not contain a user name or password")
    if parts.query or parts.fragment or base_url.rstrip().endswith(("?", "#")):
        raise ValueError("base_url must not have a query or fragment")
    local = host in _LOCAL_HOSTS or host.endswith(".localhost")
    if parts.scheme == "http" and not local:
        raise ValueError("base_url must use https (http is allowed only for localhost)")
    if parts.scheme not in ("https", "http"):
        raise ValueError("base_url must use https")
    path = parts.path.rstrip("/")
    # As the TypeScript client: a base URL ending in /v1 would make every path /v1/v1/...
    if path.lower().endswith("/v1"):
        raise ValueError("base_url must not end in /v1: the client adds it")
    return f"{parts.scheme}://{parts.netloc}{path}"


_HEADER_TEXT = re.compile(r"[\x20-\x7e]+")


def check_user_agent(user_agent: str | None) -> None:
    """Refuses a user agent that httpx would refuse later, with the key in the frame that raised."""
    if user_agent is None:
        return
    if not isinstance(user_agent, str):
        raise TypeError("user_agent must be a string")
    if not _HEADER_TEXT.fullmatch(user_agent) or not user_agent.strip():
        raise ValueError("user_agent must be printable ASCII, not blank and without line breaks")


def headers(api_key: str, user_agent: str | None) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
        "User-Agent": DEFAULT_USER_AGENT if user_agent is None else user_agent,
    }


# --- Request values -------------------------------------------------------------------------


def segment(value: str, name: str) -> str:
    """Quotes one path parameter. ``.`` and ``..`` would be resolved away as dot segments."""
    if not isinstance(value, str):
        raise TypeError(f"{name} must be a string")
    if value in ("", ".", ".."):
        raise ValueError(f"{name} must not be empty, '.' or '..'")
    return quote(value, safe="")


def timestamp(value: _dt.datetime | str, name: str) -> str:
    """An RFC 3339 timestamp in UTC with milliseconds; strings are sent as given."""
    if isinstance(value, str):
        return value
    if not isinstance(value, _dt.datetime):
        raise TypeError(f"{name} must be a datetime, a string or None")
    if value.utcoffset() is None:
        raise ValueError(f"{name} must be timezone-aware")
    try:
        utc = value.astimezone(_dt.timezone.utc).replace(tzinfo=None)
    except OverflowError:
        # Past 9999-12-31 in UTC, which the API refuses anyway.
        raise ValueError(f"{name} must be no later than 9999-12-31T23:59:59Z") from None
    return utc.isoformat(timespec="milliseconds") + "Z"


def _day(value: _dt.date, name: str) -> str:
    # A datetime is a date too, but its isoformat() isn't YYYY-MM-DD.
    if isinstance(value, _dt.datetime) or not isinstance(value, _dt.date):
        raise TypeError(f"{name} must be a datetime.date")
    return value.isoformat()


def _create_body(item: Mapping[str, object]) -> dict[str, object]:
    body = dict(item)
    expires_at = body.get("expires_at")
    if isinstance(expires_at, _dt.datetime):
        body["expires_at"] = timestamp(expires_at, "expires_at")
    return body


# --- Calls ----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Call(Generic[T]):
    method: str
    path: str
    parse: Callable[[httpx.Response], T]
    params: dict[str, str] | None = None
    body: dict[str, object] | None = None


def _decode(response: httpx.Response) -> object:
    try:
        return json.loads(response.content)
    except (ValueError, RecursionError):
        raise invalid_response(
            "The response body is not valid JSON", status=response.status_code
        ) from None


def _unexpected(response: httpx.Response) -> KisaError:
    return invalid_response(
        f"Unexpected HTTP status {response.status_code} for this request",
        status=response.status_code,
    )


def _json(statuses: tuple[int, ...], build: Callable[[object], T]) -> Callable[[httpx.Response], T]:
    """A parser that checks the status, decodes JSON and builds the result."""

    def parse(response: httpx.Response) -> T:
        if response.status_code not in statuses:
            raise _unexpected(response)
        body = _decode(response)
        try:
            return build(body)
        except KisaError as err:
            if err.status == 0:
                raise err._with_status(response.status_code) from None
            raise

    return parse


def _create(body: object) -> Link:
    return Link.from_json(body)


def _parse_create(response: httpx.Response) -> CreateResult:
    link = _json((200, 201), _create)(response)
    return CreateResult(link=link, created=response.status_code == 201)


def _parse_delete(response: httpx.Response) -> None:
    if response.status_code != 204:
        raise _unexpected(response)


def me() -> Call[Me]:
    return Call("GET", "/v1/me", _json((200,), Me.from_json))


def create_link(
    url: str,
    slug: str | None,
    expires_at: _dt.datetime | str | None,
    note: str | None,
    sealed: bool,
    ios_url: str | None,
    android_url: str | None,
) -> Call[CreateResult]:
    body: dict[str, object] = {"url": url}
    if slug is not None:
        body["slug"] = slug
    if expires_at is not None:
        body["expires_at"] = timestamp(expires_at, "expires_at")
    if note is not None:
        body["note"] = note
    if sealed:
        body["sealed"] = True
    if ios_url is not None:
        body["ios_url"] = ios_url
    if android_url is not None:
        body["android_url"] = android_url
    return Call("POST", "/v1/links", _parse_create, body=body)


def create_links(items: Sequence[CreateLinkInput]) -> Call[list[BatchResult]]:
    given: object = items  # checked at run time too, for callers without type checking
    if isinstance(given, (str, bytes)) or not isinstance(given, Sequence):
        raise TypeError("items must be a sequence of CreateLinkInput dicts")
    links = [_create_body(item) for item in items]
    return Call("POST", "/v1/links/batch", _json((200,), batch_results), body={"links": links})


def list_links(limit: int | None, cursor: str | None, origin: str | None) -> Call[LinkPage]:
    params: dict[str, str] = {}
    if limit is not None:
        if isinstance(limit, bool) or not isinstance(limit, int):
            raise TypeError("limit must be an integer")
        params["limit"] = str(limit)
    if cursor is not None:
        params["cursor"] = cursor
    if origin is not None:
        params["origin"] = origin
    return Call("GET", "/v1/links", _json((200,), LinkPage.from_json), params=params)


def get_link(link_id: str) -> Call[Link]:
    return Call("GET", f"/v1/links/{segment(link_id, 'link_id')}", _json((200,), Link.from_json))


def get_link_by_slug(slug: str) -> Call[Link]:
    path = f"/v1/links/by-slug/{segment(slug, 'slug')}"
    return Call("GET", path, _json((200,), Link.from_json))


def update_link(
    link_id: str,
    url: str | Unset,
    expires_at: _dt.datetime | str | Unset | None,
    note: str | Unset | None,
    ios_url: str | Unset | None,
    android_url: str | Unset | None,
) -> Call[Link]:
    path = f"/v1/links/{segment(link_id, 'link_id')}"
    body: dict[str, object] = {}
    if not isinstance(url, Unset):
        supplied: object = url
        if supplied is None:
            raise ValueError("url can't be cleared; leave it out to keep the current URL")
        body["url"] = url
    if not isinstance(expires_at, Unset):
        body["expires_at"] = None if expires_at is None else timestamp(expires_at, "expires_at")
    if not isinstance(note, Unset):
        body["note"] = note
    if not isinstance(ios_url, Unset):
        body["ios_url"] = ios_url
    if not isinstance(android_url, Unset):
        body["android_url"] = android_url
    return Call("PATCH", path, _json((200,), Link.from_json), body=body)


def delete_link(link_id: str) -> Call[None]:
    return Call("DELETE", f"/v1/links/{segment(link_id, 'link_id')}", _parse_delete)


def rewrite_origin(from_origin: str, to_origin: str, after: str | None) -> Call[RewriteResult]:
    body: dict[str, object] = {"from": from_origin, "to": to_origin}
    if after is not None:
        body["after"] = after
    return Call(
        "POST", "/v1/links/rewrite-origin", _json((200,), RewriteResult.from_json), body=body
    )


def _stats_params(
    from_date: _dt.date | None, to_date: _dt.date | None, include_bots: bool
) -> dict[str, str]:
    params: dict[str, str] = {}
    if from_date is not None:
        params["from"] = _day(from_date, "from_date")
    if to_date is not None:
        params["to"] = _day(to_date, "to_date")
    if include_bots:
        params["bots"] = "include"
    return params


def stats(
    from_date: _dt.date | None, to_date: _dt.date | None, include_bots: bool
) -> Call[Stats | StatsOff]:
    params = _stats_params(from_date, to_date, include_bots)
    return Call("GET", "/v1/stats", _json((200,), stats_result), params=params)


def link_stats(
    link_id: str, from_date: _dt.date | None, to_date: _dt.date | None, include_bots: bool
) -> Call[Stats | StatsOff]:
    path = f"/v1/links/{segment(link_id, 'link_id')}/stats"
    params = _stats_params(from_date, to_date, include_bots)
    return Call("GET", path, _json((200,), stats_result), params=params)


# --- Paging guards --------------------------------------------------------------------------


def check_progress(previous: str | None, following: str, what: str) -> None:
    """Stops a pager that would loop forever on a server that repeats itself."""
    if following == previous:
        raise invalid_response(f"The server returned the same {what} twice", status=200)


# --- Responses ------------------------------------------------------------------------------


def finish(call: Call[T], response: httpx.Response, sent: httpx.Headers) -> T:
    """Turns a response into the call's result, or raises a KisaError. ``sent`` are the
    client's headers, whose key is removed from the error if the response echoes it."""
    if not 200 <= response.status_code < 300:
        raise error_from_response(response, sent)
    return call.parse(response)


# --- Keeping the key out of errors ------------------------------------------------------------
# The secret is read from the client's headers only in functions that return, never in one that
# raises: a frame that raises stays in the traceback, with its locals. httpx's Headers hide the
# Authorization header in their repr, so they may be passed around.


def _secret(sent: httpx.Headers) -> str:
    """The secret part of the key that ``sent`` carry, or "" if they carry none."""
    match = API_KEY_PATTERN.search(sent.get("authorization", ""))
    return match.group(0).rsplit("_", 1)[1] if match else ""


def _replace(value: object, secret: str) -> object:
    if isinstance(value, str):
        return value.replace(secret, REDACTED)
    if isinstance(value, list):
        return [_replace(v, secret) for v in value]
    if isinstance(value, dict):
        return {_replace(k, secret): _replace(v, secret) for k, v in value.items()}
    return value


def redact(value: object, sent: httpx.Headers) -> object:
    """``value`` with the secret of the key that ``sent`` carry replaced in every string."""
    secret = _secret(sent)
    return _replace(value, secret) if secret else value


#: The longest wait a ``Retry-After`` is read as. Kısa asks for 60 seconds; a larger value, from a
#: proxy or a broken server, must not make a caller that sleeps for it wait for days.
MAX_RETRY_AFTER = 3600


def parse_retry_after(value: str | None, now: _dt.datetime | None = None) -> int | None:
    """Seconds from a ``Retry-After`` header (delta-seconds or an HTTP date), at most an hour."""
    if value is None:
        return None
    value = value.strip()
    if value.isascii() and value.isdigit():
        # Long digit strings are not converted: int() refuses more than 4,300 digits.
        digits = value.lstrip("0") or "0"
        return MAX_RETRY_AFTER if len(digits) > 4 else min(int(digits), MAX_RETRY_AFTER)
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=_dt.timezone.utc)
    current = now if now is not None else _dt.datetime.now(_dt.timezone.utc)
    return min(MAX_RETRY_AFTER, max(0, math.ceil((when - current).total_seconds())))


def error_from_response(response: httpx.Response, sent: httpx.Headers) -> KisaError:
    """Maps a failed response to a KisaError: the problem if there is one, else invalid_response.
    The key of ``sent`` is removed from both, in case a server or proxy echoes it."""
    status = response.status_code
    retry_after = parse_retry_after(response.headers.get("retry-after"))
    try:
        body: object = redact(json.loads(response.content), sent)
    except (ValueError, RecursionError):
        body = None
    error = problem_error(status, body, retry_after=retry_after)
    if error is not None:
        return error
    reason = str(redact(response.reason_phrase or "Error", sent))
    return invalid_response(
        f"HTTP {status} {reason} without a problem details body",
        status=status,
        retry_after=retry_after,
    )


def transport_error(exc: httpx.RequestError, sent: httpx.Headers) -> KisaError:
    """Maps an httpx failure with no usable response to a KisaError with status 0. Only its
    name and message are kept, without the key of ``sent``: its request holds the key."""
    name = type(exc).__name__
    message = str(redact(str(exc), sent))
    described = f"{name}: {message}" if message else name
    if isinstance(exc, httpx.TimeoutException):
        return KisaError(
            code="timeout", title="Timeout", detail=f"The request timed out ({described})"
        )
    if isinstance(exc, httpx.TransportError):
        return KisaError(code="network", title="Network error", detail=described)
    return invalid_response(described)
