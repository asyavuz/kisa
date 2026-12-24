"""Typed views of the API's JSON, and the types used to build requests.

Every model is a frozen dataclass whose attribute names are the wire field
names. The one exception is ``Stats.from_``: ``from`` is a Python keyword, so
the attribute carries a trailing underscore and records the wire name in its
field metadata (``{"wire": "from"}``).

``from_json`` checks the type of every field and raises
``KisaError(code="invalid_response")`` on a malformed body. Fields the client
doesn't know about are ignored, so a newer server stays compatible.
"""

from __future__ import annotations

import datetime as _dt
import enum
import re
from dataclasses import dataclass, field
from typing import Any, Final, Literal, TypedDict

from .errors import KisaError, invalid_response

__all__ = [
    "UNSET",
    "App",
    "BatchResult",
    "Bucket",
    "CreateLinkInput",
    "CreateResult",
    "DailyVisits",
    "Key",
    "Link",
    "LinkPage",
    "Me",
    "RewriteResult",
    "RewriteSummary",
    "SkippedLink",
    "Stats",
    "StatsOff",
    "Unset",
]


# --- Request types --------------------------------------------------------------------------


class Unset(enum.Enum):
    """The type of :data:`UNSET`."""

    UNSET = "UNSET"

    def __repr__(self) -> str:
        return "UNSET"


UNSET: Final = Unset.UNSET
"""Marks an argument that wasn't given, as opposed to ``None``, which clears a field."""


class _CreateLinkRequired(TypedDict):
    url: str


class CreateLinkInput(_CreateLinkRequired, total=False):
    """One link to create, as in the spec's ``CreateLink``.

    ``expires_at`` may be a timezone-aware ``datetime`` or an RFC 3339 string.
    """

    ios_url: str | None
    android_url: str | None
    slug: str | None
    expires_at: _dt.datetime | str | None
    note: str | None
    sealed: bool


# --- Field parsing --------------------------------------------------------------------------

# re.ASCII: \d is 0-9 only, as in RFC 3339, not every Unicode digit.
_TIMESTAMP = re.compile(
    r"(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?"
    r"(?:([Zz])|([+-])(\d{2}):(\d{2}))",
    re.ASCII,
)
_DATE = re.compile(r"(\d{4})-(\d{2})-(\d{2})", re.ASCII)


def parse_timestamp(value: str) -> _dt.datetime | None:
    """Parses an RFC 3339 timestamp into an aware datetime, or returns None.

    ``datetime.fromisoformat`` can't be used: before Python 3.11 it rejects
    ``Z`` and fractions that aren't 3 or 6 digits long.
    """
    m = _TIMESTAMP.fullmatch(value)
    if m is None:
        return None
    year, month, day, hour, minute, second = (int(g) for g in m.groups()[:6])
    microsecond = int(((m.group(7) or "") + "000000")[:6])
    try:
        if m.group(8):
            tz = _dt.timezone.utc
        else:
            offset = _dt.timedelta(hours=int(m.group(10)), minutes=int(m.group(11)))
            tz = _dt.timezone(-offset if m.group(9) == "-" else offset)
        return _dt.datetime(year, month, day, hour, minute, second, microsecond, tzinfo=tz)
    except ValueError:
        return None


def parse_date(value: str) -> _dt.date | None:
    """Parses a ``YYYY-MM-DD`` date, or returns None."""
    m = _DATE.fullmatch(value)
    if m is None:
        return None
    try:
        return _dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def _object(data: object, where: str) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise invalid_response(f"{where} is not a JSON object")
    return data


def _get(data: dict[str, Any], key: str, where: str) -> object:
    if key not in data:
        raise invalid_response(f"{where}.{key} is missing")
    return data[key]


def _str(data: dict[str, Any], key: str, where: str) -> str:
    value = _get(data, key, where)
    if not isinstance(value, str):
        raise invalid_response(f"{where}.{key} is not a string")
    return value


def _opt_str(data: dict[str, Any], key: str, where: str) -> str | None:
    value = _get(data, key, where)
    if value is not None and not isinstance(value, str):
        raise invalid_response(f"{where}.{key} is not a string or null")
    return value


def _int(data: dict[str, Any], key: str, where: str) -> int:
    value = _get(data, key, where)
    # bool is a subclass of int, but true is not a number.
    if not isinstance(value, int) or isinstance(value, bool):
        raise invalid_response(f"{where}.{key} is not an integer")
    return value


def _bool(data: dict[str, Any], key: str, where: str) -> bool:
    value = _get(data, key, where)
    if not isinstance(value, bool):
        raise invalid_response(f"{where}.{key} is not a boolean")
    return value


def _timestamp(data: dict[str, Any], key: str, where: str) -> _dt.datetime:
    value = _get(data, key, where)
    parsed = parse_timestamp(value) if isinstance(value, str) else None
    if parsed is None:
        raise invalid_response(f"{where}.{key} is not an RFC 3339 timestamp")
    return parsed


def _opt_timestamp(data: dict[str, Any], key: str, where: str) -> _dt.datetime | None:
    if _get(data, key, where) is None:
        return None
    return _timestamp(data, key, where)


def _date(data: dict[str, Any], key: str, where: str) -> _dt.date:
    value = _get(data, key, where)
    parsed = parse_date(value) if isinstance(value, str) else None
    if parsed is None:
        raise invalid_response(f"{where}.{key} is not a YYYY-MM-DD date")
    return parsed


def _array(data: dict[str, Any], key: str, where: str) -> list[object]:
    value = _get(data, key, where)
    if not isinstance(value, list):
        raise invalid_response(f"{where}.{key} is not an array")
    return value


def _strings(data: dict[str, Any], key: str, where: str) -> tuple[str, ...]:
    items = _array(data, key, where)
    if not all(isinstance(item, str) for item in items):
        raise invalid_response(f"{where}.{key} is not an array of strings")
    return tuple(str(item) for item in items)


# --- Response models ------------------------------------------------------------------------


@dataclass(frozen=True)
class Link:
    """A short link.

    For a sealed link, ``slug``, ``short_url``, ``url``, ``ios_url`` and
    ``android_url`` are None in every response except the one to the create
    call itself.
    """

    id: str
    kind: str
    """``generated``, ``chosen`` or ``root``."""
    sealed: bool
    slug: str | None
    short_url: str | None
    url: str | None
    origin: str
    expires_at: _dt.datetime | None
    note: str | None
    created_at: _dt.datetime
    updated_at: _dt.datetime
    ios_url: str | None = None
    """Where iPhone visitors go instead of ``url``, if anywhere."""
    android_url: str | None = None
    """Where Android visitors go instead of ``url``, if anywhere."""

    @classmethod
    def from_json(cls, data: object) -> Link:
        return _link(data, "Link")


def _link(data: object, where: str) -> Link:
    d = _object(data, where)
    return Link(
        id=_str(d, "id", where),
        kind=_str(d, "kind", where),
        sealed=_bool(d, "sealed", where),
        slug=_opt_str(d, "slug", where),
        short_url=_opt_str(d, "short_url", where),
        url=_opt_str(d, "url", where),
        origin=_str(d, "origin", where),
        expires_at=_opt_timestamp(d, "expires_at", where),
        note=_opt_str(d, "note", where),
        created_at=_timestamp(d, "created_at", where),
        updated_at=_timestamp(d, "updated_at", where),
        # A Worker older than these fields leaves them out.
        ios_url=_opt_str(d, "ios_url", where) if "ios_url" in d else None,
        android_url=_opt_str(d, "android_url", where) if "android_url" in d else None,
    )


@dataclass(frozen=True)
class LinkPage:
    """One page of links, newest first. Pass ``next_cursor`` back to get the next page."""

    links: tuple[Link, ...]
    next_cursor: str | None

    @classmethod
    def from_json(cls, data: object) -> LinkPage:
        where = "LinkPage"
        d = _object(data, where)
        links = _array(d, "links", where)
        return cls(
            links=tuple(_link(item, f"{where}.links[{i}]") for i, item in enumerate(links)),
            next_cursor=_opt_str(d, "next_cursor", where),
        )


@dataclass(frozen=True)
class App:
    """The app a key belongs to."""

    id: str
    name: str
    prefix: str
    """Chosen slugs live at ``/<prefix>/<slug>`` on the short host."""
    analytics: bool

    @classmethod
    def from_json(cls, data: object) -> App:
        return _app(data, "App")


def _app(data: object, where: str) -> App:
    d = _object(data, where)
    return App(
        id=_str(d, "id", where),
        name=_str(d, "name", where),
        prefix=_str(d, "prefix", where),
        analytics=_bool(d, "analytics", where),
    )


@dataclass(frozen=True)
class Key:
    """The calling key. It never includes the secret."""

    id: str
    label: str | None
    allowed_hosts: tuple[str, ...]
    created_at: _dt.datetime

    @classmethod
    def from_json(cls, data: object) -> Key:
        return _key(data, "Key")


def _key(data: object, where: str) -> Key:
    d = _object(data, where)
    return Key(
        id=_str(d, "id", where),
        label=_opt_str(d, "label", where),
        allowed_hosts=_strings(d, "allowed_hosts", where),
        created_at=_timestamp(d, "created_at", where),
    )


@dataclass(frozen=True)
class Me:
    """The calling key and its app, and the release of Kısa that answered."""

    app: App
    key: Key
    version: str

    @classmethod
    def from_json(cls, data: object) -> Me:
        where = "Me"
        d = _object(data, where)
        return cls(
            app=_app(_get(d, "app", where), f"{where}.app"),
            key=_key(_get(d, "key", where), f"{where}.key"),
            version=_str(d, "version", where),
        )


@dataclass(frozen=True)
class BatchResult:
    """The outcome of one item of a batch create.

    On success ``status`` is 201 (created) or 200 (an identical link existed)
    and ``link`` is set; a sealed link is in the limited view, with ``slug``,
    ``short_url`` and ``url`` None. Otherwise ``error`` holds the item's
    problem as a :class:`KisaError` (not raised): for ``slug_taken``,
    ``error.link`` may hold the existing link, and status 503 means the item
    wasn't completed and can be sent again.
    """

    status: int
    link: Link | None
    error: KisaError | None

    @property
    def created(self) -> bool:
        """True if this item created a new link."""
        return self.status == 201

    @classmethod
    def from_json(cls, data: object) -> BatchResult:
        return _batch_result(data, "BatchResult")


def _batch_result(data: object, where: str) -> BatchResult:
    d = _object(data, where)
    status = _int(d, "status", where)
    if status in (200, 201) and "link" in d:
        return BatchResult(status=status, link=_link(d["link"], f"{where}.link"), error=None)
    if "error" in d:
        error = problem_error(status, d["error"])
        if error is None:
            raise invalid_response(f"{where}.error is not a problem details object")
        return BatchResult(status=status, link=None, error=error)
    raise invalid_response(f"{where} has neither a link (status 200 or 201) nor an error")


def batch_results(data: object) -> list[BatchResult]:
    """Parses the body of ``POST /v1/links/batch``."""
    d = _object(data, "BatchResponse")
    items = _array(d, "results", "BatchResponse")
    return [_batch_result(item, f"BatchResponse.results[{i}]") for i, item in enumerate(items)]


@dataclass(frozen=True)
class SkippedLink:
    """A link that an origin rewrite left alone."""

    id: str
    reason: str
    """``url_taken`` or ``too_long``."""


@dataclass(frozen=True)
class RewriteResult:
    """One page of an origin rewrite. Call again with ``after=next`` until ``next`` is None."""

    updated: int
    skipped: tuple[SkippedLink, ...]
    next: str | None

    @classmethod
    def from_json(cls, data: object) -> RewriteResult:
        where = "RewriteResult"
        d = _object(data, where)
        skipped = []
        for i, item in enumerate(_array(d, "skipped", where)):
            s = _object(item, f"{where}.skipped[{i}]")
            skipped.append(
                SkippedLink(
                    id=_str(s, "id", f"{where}.skipped[{i}]"),
                    reason=_str(s, "reason", f"{where}.skipped[{i}]"),
                )
            )
        return cls(
            updated=_int(d, "updated", where),
            skipped=tuple(skipped),
            next=_opt_str(d, "next", where),
        )


@dataclass(frozen=True)
class Bucket:
    """Visits for one value of a dimension, such as a country."""

    value: str
    visits: int


@dataclass(frozen=True)
class DailyVisits:
    """Visits on one UTC day."""

    date: _dt.date
    visits: int


def _buckets(d: dict[str, Any], key: str, where: str) -> tuple[Bucket, ...]:
    out = []
    for i, item in enumerate(_array(d, key, where)):
        b = _object(item, f"{where}.{key}[{i}]")
        out.append(
            Bucket(
                value=_str(b, "value", f"{where}.{key}[{i}]"),
                visits=_int(b, "visits", f"{where}.{key}[{i}]"),
            )
        )
    return tuple(out)


@dataclass(frozen=True)
class Stats:
    """Visit counts for a date range. Counts are estimates from sampled data.

    ``from_`` is the wire field ``from``, a Python keyword.
    """

    analytics: Literal[True]
    from_: _dt.date = field(metadata={"wire": "from"})
    to: _dt.date
    visits: int
    daily: tuple[DailyVisits, ...]
    countries: tuple[Bucket, ...]
    referrers: tuple[Bucket, ...]
    devices: tuple[Bucket, ...]
    browsers: tuple[Bucket, ...]

    @classmethod
    def from_json(cls, data: object) -> Stats:
        where = "Stats"
        d = _object(data, where)
        if _bool(d, "analytics", where) is not True:
            raise invalid_response(f"{where}.analytics is not true")
        daily = []
        for i, item in enumerate(_array(d, "daily", where)):
            v = _object(item, f"{where}.daily[{i}]")
            daily.append(
                DailyVisits(
                    date=_date(v, "date", f"{where}.daily[{i}]"),
                    visits=_int(v, "visits", f"{where}.daily[{i}]"),
                )
            )
        return cls(
            analytics=True,
            from_=_date(d, "from", where),
            to=_date(d, "to", where),
            visits=_int(d, "visits", where),
            daily=tuple(daily),
            countries=_buckets(d, "countries", where),
            referrers=_buckets(d, "referrers", where),
            devices=_buckets(d, "devices", where),
            browsers=_buckets(d, "browsers", where),
        )


@dataclass(frozen=True)
class StatsOff:
    """The answer to a stats request when the app doesn't record visits."""

    analytics: Literal[False] = False

    @classmethod
    def from_json(cls, data: object) -> StatsOff:
        d = _object(data, "StatsOff")
        if _bool(d, "analytics", "StatsOff") is not False:
            raise invalid_response("StatsOff.analytics is not false")
        return cls()


def stats_result(data: object) -> Stats | StatsOff:
    """Parses a stats body, which is either :class:`Stats` or :class:`StatsOff`."""
    d = _object(data, "Stats")
    analytics = _bool(d, "analytics", "Stats")
    return Stats.from_json(d) if analytics else StatsOff.from_json(d)


# --- Client-side results --------------------------------------------------------------------


@dataclass(frozen=True)
class CreateResult:
    """The answer to a create: the link, and whether this call created it.

    ``created`` is True for 201 and False for 200, when an identical link
    already existed (see the README on idempotency).
    """

    link: Link
    created: bool


@dataclass(frozen=True)
class RewriteSummary:
    """The total of every page of an origin rewrite."""

    updated: int
    skipped: tuple[SkippedLink, ...]


# --- Problems -------------------------------------------------------------------------------


def problem_error(status: int, body: object, *, retry_after: int | None = None) -> KisaError | None:
    """Maps an RFC 9457 problem to a KisaError, or returns None if ``body`` isn't one.

    A body counts as a problem when it is an object with a non-empty string
    ``code``. ``status`` is the HTTP status (or a batch item's), not the
    body's ``status`` member.
    """
    if not isinstance(body, dict):
        return None
    code = body.get("code")
    if not isinstance(code, str) or not code:
        return None
    title = body.get("title")
    detail = body.get("detail")
    link = None
    if code == "slug_taken" and isinstance(body.get("link"), dict):
        try:
            link = _link(body["link"], "problem.link")
        except KisaError:
            # Keep the slug_taken error; the raw link stays in `problem`.
            link = None
    return KisaError(
        code=code,
        status=status,
        title=title if isinstance(title, str) else "",
        detail=detail if isinstance(detail, str) else "",
        retry_after=retry_after,
        link=link,
        problem=body,
    )
