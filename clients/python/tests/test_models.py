"""Model parsing, timestamps and KisaError behaviour."""

from __future__ import annotations

import dataclasses
import datetime as dt
import pickle
from typing import Any

import pytest

from kisa import (
    BatchResult,
    Bucket,
    KisaError,
    Link,
    LinkPage,
    Me,
    RewriteResult,
    Stats,
    StatsOff,
)
from kisa._core import parse_retry_after
from kisa.models import parse_date, parse_timestamp

from fakes import link_json, stats_json

UTC = dt.timezone.utc


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("2026-12-13T18:04:05.123Z", dt.datetime(2026, 12, 13, 18, 4, 5, 123000, tzinfo=UTC)),
        ("2026-12-13T18:04:05Z", dt.datetime(2026, 12, 13, 18, 4, 5, tzinfo=UTC)),
        ("2026-12-13T18:04:05.1Z", dt.datetime(2026, 12, 13, 18, 4, 5, 100000, tzinfo=UTC)),
        ("2026-12-13T18:04:05.123456789Z", dt.datetime(2026, 12, 13, 18, 4, 5, 123456, tzinfo=UTC)),
        ("2026-12-13t18:04:05z", dt.datetime(2026, 12, 13, 18, 4, 5, tzinfo=UTC)),
        ("2026-12-13T21:04:05+03:00", dt.datetime(2026, 12, 13, 18, 4, 5, tzinfo=UTC)),
        ("2026-12-13T13:34:05-04:30", dt.datetime(2026, 12, 13, 18, 4, 5, tzinfo=UTC)),
    ],
)
def test_timestamps_parse_to_aware_datetimes(text: str, expected: dt.datetime) -> None:
    parsed = parse_timestamp(text)
    assert parsed == expected
    assert parsed is not None
    assert parsed.utcoffset() is not None


@pytest.mark.parametrize(
    "text",
    [
        "2026-12-13",
        "2026-12-13T18:04:05",
        "2026-12-13 18:04:05Z",
        "2026-13-01T00:00:00Z",
        "2026-02-30T00:00:00Z",
        "2026-12-13T18:04:05+24:00",
        "2026-12-13T18:04:05.Z",
        "٢٠٢٦-12-13T18:04:05Z",
        "2026-12-13T18:04:05Z\n",
        "",
    ],
)
def test_malformed_timestamps_are_refused(text: str) -> None:
    assert parse_timestamp(text) is None


def test_dates() -> None:
    assert parse_date("2026-12-13") == dt.date(2026, 12, 13)
    assert parse_date("2026-02-30") is None
    assert parse_date("20261213") is None
    assert parse_date("2026-12-13T00:00:00Z") is None
    assert parse_date("٢٠٢٦-12-13") is None  # only ASCII digits


def test_link_from_json() -> None:
    link = Link.from_json(link_json(expires_at="2027-01-12T00:00:00.000Z", note=None))
    assert link.expires_at == dt.datetime(2027, 1, 12, tzinfo=UTC)
    assert link.note is None


def test_unknown_fields_are_ignored() -> None:
    link = Link.from_json({**link_json(), "clicks": 5})
    assert link.id == link_json()["id"]


@pytest.mark.parametrize("model", [Link, LinkPage, Me, BatchResult, RewriteResult, Stats, StatsOff])
def test_from_json_refuses_a_non_object(model: Any) -> None:
    with pytest.raises(KisaError) as info:
        model.from_json(["not", "an", "object"])
    assert (info.value.status, info.value.code) == (0, "invalid_response")


def test_nested_errors_name_the_field() -> None:
    page = {"links": [link_json(), link_json(id=None)], "next_cursor": None}
    with pytest.raises(KisaError) as info:
        LinkPage.from_json(page)
    assert info.value.detail == "LinkPage.links[1].id is not a string"


def test_integers_refuse_booleans_and_floats() -> None:
    body = stats_json()
    body["countries"] = [{"value": "TR", "visits": True}]
    with pytest.raises(KisaError, match=r"Stats\.countries\[0\]\.visits is not an integer"):
        Stats.from_json(body)
    with pytest.raises(KisaError, match=r"RewriteResult\.updated is not an integer"):
        RewriteResult.from_json({"updated": 1.5, "skipped": [], "next": None})


def test_stats_and_stats_off_check_the_analytics_flag() -> None:
    with pytest.raises(KisaError, match=r"StatsOff\.analytics is not false"):
        StatsOff.from_json({"analytics": True})
    off = {**stats_json(), "analytics": False}
    with pytest.raises(KisaError, match=r"Stats\.analytics is not true"):
        Stats.from_json(off)
    bad_date = {**stats_json(), "daily": [{"date": "12/12/2026", "visits": 1}]}
    with pytest.raises(KisaError, match=r"Stats\.daily"):
        Stats.from_json(bad_date)


def test_stats_from_has_the_wire_name_in_its_metadata() -> None:
    fields = {f.name: f for f in dataclasses.fields(Stats)}
    assert fields["from_"].metadata["wire"] == "from"
    assert Stats.from_json(stats_json()).from_ == dt.date(2026, 11, 14)


def test_batch_result_variants() -> None:
    ok = BatchResult.from_json({"status": 201, "link": link_json()})
    assert ok.created
    assert ok.error is None
    failed = BatchResult.from_json({"status": 400, "error": {"code": "invalid_request"}})
    assert failed.link is None
    assert failed.error is not None
    assert (failed.error.status, failed.error.code, failed.error.detail) == (
        400,
        "invalid_request",
        "",
    )
    with pytest.raises(KisaError, match="not a problem details object"):
        BatchResult.from_json({"status": 400, "error": {"detail": "no code"}})


def test_models_are_frozen() -> None:
    bucket = Bucket(value="TR", visits=1)
    with pytest.raises(dataclasses.FrozenInstanceError):
        bucket.visits = 2  # type: ignore[misc]


def test_kisa_error_str_repr_and_pickle() -> None:
    link = Link.from_json(link_json())
    err = KisaError(
        code="slug_taken",
        status=409,
        title="Conflict",
        detail="That slug already points at another URL",
        link=link,
        problem={"code": "slug_taken"},
    )
    assert str(err) == "409 slug_taken: That slug already points at another URL"
    assert repr(err).startswith("KisaError(status=409, code='slug_taken'")
    copy = pickle.loads(pickle.dumps(err))  # noqa: S301 -- our own data
    assert isinstance(copy, KisaError)
    assert (copy.status, copy.code, copy.title, copy.detail) == (
        409,
        "slug_taken",
        "Conflict",
        "That slug already points at another URL",
    )
    assert copy.link == link
    assert copy.problem == {"code": "slug_taken"}


def test_retry_after_parsing() -> None:
    now = dt.datetime(2026, 12, 13, 18, 0, 0, tzinfo=UTC)
    assert parse_retry_after(None) is None
    assert parse_retry_after("60") == 60
    assert parse_retry_after(" 0 ") == 0
    assert parse_retry_after("Sun, 13 Dec 2026 18:01:30 GMT", now=now) == 90
    assert parse_retry_after("Sun, 13 Dec 2026 17:00:00 GMT", now=now) == 0
    assert parse_retry_after("-5") is None
    assert parse_retry_after("soon") is None
    assert parse_retry_after("1.5") is None
    # At most an hour, however it is written: int() alone would refuse 5,000 digits.
    assert parse_retry_after("3601") == 3600
    assert parse_retry_after("0000000060") == 60
    assert parse_retry_after("9" * 5000) == 3600
    assert parse_retry_after("Fri, 31 Dec 9999 23:59:59 GMT", now=now) == 3600
