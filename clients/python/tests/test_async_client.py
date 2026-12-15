"""Unit tests for AsyncKisaClient: a representative set, as it shares its core with KisaClient."""

from __future__ import annotations

import contextlib
import datetime as dt

import httpx
import pytest

from kisa import UNSET, AsyncKisaClient, KisaError, RewriteSummary, SkippedLink, Stats, StatsOff

from fakes import (
    BASE,
    KEY,
    LINK_ID,
    OTHER_ID,
    Recorder,
    json_response,
    link_json,
    make_async_client,
    me_json,
    problem_response,
    stats_json,
)


async def test_me_sends_the_key_and_parses_me() -> None:
    rec = Recorder(json_response(200, me_json()))
    async with make_async_client(rec) as client:
        me = await client.me()
    assert rec.last.method == "GET"
    assert str(rec.last.url) == f"{BASE}/v1/me"
    assert rec.last.headers["authorization"] == f"Bearer {KEY}"
    assert me.app.prefix == "k"
    assert me.key.allowed_hosts == ("example.com", "*.example.org")


@pytest.mark.parametrize(("status", "created"), [(201, True), (200, False)])
async def test_create_link_reports_created(status: int, created: bool) -> None:
    rec = Recorder(json_response(status, link_json()))
    async with make_async_client(rec) as client:
        result = await client.create_link("https://example.com/l/a1b2", slug="a1b2", note="n")
    assert rec.body() == {"url": "https://example.com/l/a1b2", "slug": "a1b2", "note": "n"}
    assert result.created is created
    assert result.link.id == LINK_ID


async def test_create_links() -> None:
    rec = Recorder(
        json_response(
            200,
            {
                "results": [
                    {"status": 201, "link": link_json()},
                    {"status": 503, "error": {"code": "unavailable", "detail": "Not attempted"}},
                ]
            },
        )
    )
    async with make_async_client(rec) as client:
        results = await client.create_links(
            [{"url": "https://example.com/1"}, {"url": "https://example.com/2"}]
        )
    assert rec.body() == {
        "links": [{"url": "https://example.com/1"}, {"url": "https://example.com/2"}]
    }
    assert results[0].created
    assert results[1].error is not None
    assert (results[1].error.status, results[1].error.code) == (503, "unavailable")


async def test_iter_links_follows_next_cursor() -> None:
    rec = Recorder(
        json_response(200, {"links": [link_json()], "next_cursor": "c1"}),
        json_response(200, {"links": [link_json(id=OTHER_ID)], "next_cursor": None}),
    )
    async with make_async_client(rec) as client:
        ids = [link.id async for link in client.iter_links(limit=1)]
    assert ids == [LINK_ID, OTHER_ID]
    assert [dict(r.url.params) for r in rec.requests] == [
        {"limit": "1"},
        {"limit": "1", "cursor": "c1"},
    ]


async def test_get_link_and_by_slug() -> None:
    rec = Recorder(json_response(200, link_json()), json_response(200, link_json()))
    async with make_async_client(rec) as client:
        by_id = await client.get_link(LINK_ID)
        by_slug = await client.get_link_by_slug("a1b2")
    assert by_id == by_slug
    assert [str(r.url) for r in rec.requests] == [
        f"{BASE}/v1/links/{LINK_ID}",
        f"{BASE}/v1/links/by-slug/a1b2",
    ]


async def test_update_link_unset_versus_none() -> None:
    rec = Recorder(json_response(200, link_json()), json_response(200, link_json()))
    async with make_async_client(rec) as client:
        await client.update_link(LINK_ID, note=None)
        await client.update_link(
            LINK_ID,
            url="https://example.com/x",
            expires_at=dt.datetime(2027, 1, 1, tzinfo=dt.timezone.utc),
            note=UNSET,
        )
    assert rec.requests[0].method == "PATCH"
    assert rec.body(0) == {"note": None}
    assert rec.body(1) == {"url": "https://example.com/x", "expires_at": "2027-01-01T00:00:00.000Z"}


async def test_delete_link() -> None:
    rec = Recorder(httpx.Response(204), problem_response(404, "not_found", "Not found"))
    async with make_async_client(rec) as client:
        await client.delete_link(LINK_ID)
        with pytest.raises(KisaError) as info:
            await client.delete_link(LINK_ID)
    assert rec.requests[0].method == "DELETE"
    assert (info.value.status, info.value.code) == (404, "not_found")


async def test_rewrite_origin_all() -> None:
    rec = Recorder(
        json_response(200, {"updated": 200, "skipped": [], "next": LINK_ID}),
        json_response(
            200, {"updated": 1, "skipped": [{"id": OTHER_ID, "reason": "url_taken"}], "next": None}
        ),
    )
    async with make_async_client(rec) as client:
        summary = await client.rewrite_origin_all(
            "https://old.example.org", "https://new.example.org"
        )
    assert rec.body(1) == {
        "from": "https://old.example.org",
        "to": "https://new.example.org",
        "after": LINK_ID,
    }
    assert summary == RewriteSummary(updated=201, skipped=(SkippedLink(OTHER_ID, "url_taken"),))


async def test_stats_and_link_stats() -> None:
    rec = Recorder(json_response(200, {"analytics": False}), json_response(200, stats_json()))
    async with make_async_client(rec) as client:
        off = await client.stats(include_bots=True)
        on = await client.link_stats(LINK_ID, from_date=dt.date(2026, 11, 14))
    assert off == StatsOff()
    assert isinstance(on, Stats)
    assert on.from_ == dt.date(2026, 11, 14)
    assert dict(rec.requests[0].url.params) == {"bots": "include"}
    assert str(rec.requests[1].url) == f"{BASE}/v1/links/{LINK_ID}/stats?from=2026-11-14"


async def test_problem_mapping() -> None:
    rec = Recorder(problem_response(429, "rate_limited", "Slow down", {"retry-after": "60"}))
    async with make_async_client(rec) as client:
        with pytest.raises(KisaError) as info:
            await client.stats()
    assert (info.value.status, info.value.code, info.value.retry_after) == (429, "rate_limited", 60)
    assert str(info.value) == "429 rate_limited: Slow down"


async def test_network_error_and_timeout() -> None:
    rec = Recorder(httpx.ConnectError("Connection refused"), httpx.ConnectTimeout("timed out"))
    async with make_async_client(rec) as client:
        with pytest.raises(KisaError) as network:
            await client.me()
        with pytest.raises(KisaError) as timeout:
            await client.me()
    assert (network.value.status, network.value.code) == (0, "network")
    assert (timeout.value.status, timeout.value.code) == (0, "timeout")


async def test_a_non_json_502() -> None:
    rec = Recorder(
        httpx.Response(502, content=b"Bad gateway", headers={"content-type": "text/plain"})
    )
    async with make_async_client(rec) as client:
        with pytest.raises(KisaError) as info:
            await client.get_link(LINK_ID)
    assert (info.value.status, info.value.code) == (502, "invalid_response")


async def test_close_and_aclose() -> None:
    client = make_async_client(Recorder())
    await client.close()
    assert client._http.is_closed

    other = make_async_client(Recorder())
    async with contextlib.aclosing(other):
        pass
    assert other._http.is_closed


def test_constructor_checks_the_url_and_key() -> None:
    with pytest.raises(ValueError, match="base_url"):
        AsyncKisaClient("http://api.example.test", KEY)
    with pytest.raises(ValueError, match="not a Kısa app key"):
        AsyncKisaClient(BASE, KEY + "\n")
    assert repr(AsyncKisaClient(f"{BASE}/", KEY)) == f"AsyncKisaClient(base_url='{BASE}')"
