"""Unit tests for KisaClient against httpx.MockTransport."""

from __future__ import annotations

import datetime as dt
from typing import Any

import httpx
import pytest

import kisa
from kisa import (
    UNSET,
    App,
    Bucket,
    DailyVisits,
    Key,
    KisaClient,
    KisaError,
    Link,
    LinkPage,
    Me,
    RewriteResult,
    RewriteSummary,
    SkippedLink,
    Stats,
    StatsOff,
)

from fakes import (
    BASE,
    KEY,
    LINK_ID,
    OTHER_ID,
    Recorder,
    json_response,
    link_json,
    make_client,
    me_json,
    problem_json,
    problem_response,
    stats_json,
)

UTC = dt.timezone.utc


def expected_link(**overrides: Any) -> Link:
    fields: dict[str, Any] = {
        "id": LINK_ID,
        "kind": "chosen",
        "sealed": False,
        "slug": "a1b2",
        "short_url": "https://s.example.test/k/a1b2",
        "url": "https://example.com/l/a1b2",
        "ios_url": "https://apps.apple.com/app/id1",
        "android_url": None,
        "origin": "https://example.com",
        "expires_at": None,
        "note": "Living room, shelf A",
        "created_at": dt.datetime(2026, 12, 13, 18, 4, 5, 123000, tzinfo=UTC),
        "updated_at": dt.datetime(2026, 12, 13, 18, 4, 5, 123000, tzinfo=UTC),
    }
    fields.update(overrides)
    return Link(**fields)


def path_of(request: httpx.Request) -> str:
    return request.url.raw_path.decode("ascii").split("?", 1)[0]


# --- Requests and parsing -------------------------------------------------------------------


def test_me_sends_the_key_as_a_bearer_token_and_parses_me() -> None:
    rec = Recorder(json_response(200, me_json()))
    with make_client(rec) as client:
        me = client.me()

    req = rec.last
    assert req.method == "GET"
    assert str(req.url) == f"{BASE}/v1/me"
    assert req.headers["authorization"] == f"Bearer {KEY}"
    assert req.headers["accept"] == "application/json"
    assert req.headers["user-agent"] == f"kisa-client-python/{kisa.__version__}"
    assert "x-api-key" not in req.headers
    assert req.content == b""
    assert me == Me(
        app=App(id="gezi", name="Gezi Fotoğrafları", prefix="k", analytics=True),
        key=Key(
            id="k7m2q7xw4tb3",
            label="production",
            allowed_hosts=("example.com", "*.example.org"),
            created_at=dt.datetime(2026, 12, 1, 9, 0, tzinfo=UTC),
        ),
        version="0.1.0",
    )


def test_create_link_sends_only_the_url_and_reports_created_on_201() -> None:
    rec = Recorder(json_response(201, link_json()))
    with make_client(rec) as client:
        result = client.create_link("https://example.com/l/a1b2")

    assert rec.last.method == "POST"
    assert path_of(rec.last) == "/v1/links"
    assert rec.last.headers["content-type"] == "application/json"
    assert rec.body() == {"url": "https://example.com/l/a1b2"}
    assert result.created is True
    assert result.link == expected_link()
    assert result.link.created_at.tzinfo is not None


def test_create_link_reports_an_existing_link_on_200() -> None:
    rec = Recorder(json_response(200, link_json()))
    with make_client(rec) as client:
        result = client.create_link("https://example.com/l/a1b2", slug="a1b2")

    assert result.created is False
    assert result.link == expected_link()


def test_create_link_sends_every_option_with_the_expiry_in_utc() -> None:
    rec = Recorder(json_response(201, link_json(sealed=True)))
    expires = dt.datetime(2027, 1, 12, 3, 0, 0, 250999, tzinfo=dt.timezone(dt.timedelta(hours=3)))
    with make_client(rec) as client:
        client.create_link(
            "https://example.com/s",
            slug="Share-Abc",
            expires_at=expires,
            note="Shared shelf",
            sealed=True,
        )

    assert rec.body() == {
        "url": "https://example.com/s",
        "slug": "Share-Abc",
        "expires_at": "2027-01-12T00:00:00.250Z",
        "note": "Shared shelf",
        "sealed": True,
    }


def test_create_link_sends_a_string_expiry_unchanged() -> None:
    rec = Recorder(json_response(201, link_json()))
    with make_client(rec) as client:
        client.create_link("https://example.com/", expires_at="2027-01-12T00:00:00+03:00")
    assert rec.body() == {"url": "https://example.com/", "expires_at": "2027-01-12T00:00:00+03:00"}


def test_create_link_refuses_a_naive_expiry_without_sending() -> None:
    rec = Recorder()
    with make_client(rec) as client, pytest.raises(ValueError, match="timezone-aware"):
        client.create_link("https://example.com/", expires_at=dt.datetime(2027, 1, 1))
    assert rec.requests == []


def test_create_link_refuses_an_expiry_after_year_9999_in_utc_without_sending() -> None:
    rec = Recorder()
    late = dt.datetime(9999, 12, 31, 23, 59, 59, tzinfo=dt.timezone(dt.timedelta(hours=-1)))
    with make_client(rec) as client, pytest.raises(ValueError, match="9999-12-31"):
        client.create_link("https://example.com/", expires_at=late)
    assert rec.requests == []


def test_create_link_treats_another_2xx_as_invalid() -> None:
    rec = Recorder(json_response(202, link_json()))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.create_link("https://example.com/")
    assert (info.value.status, info.value.code) == (202, "invalid_response")


def test_create_links_posts_a_batch_and_parses_each_result() -> None:
    sealed = link_json(id=OTHER_ID, sealed=True, slug=None, short_url=None, url=None)
    rec = Recorder(
        json_response(
            200,
            {
                "results": [
                    {"status": 201, "link": link_json()},
                    {"status": 200, "link": link_json(id=OTHER_ID)},
                    {"status": 409, "error": problem_json("slug_taken", 409, link=sealed)},
                    {"status": 403, "error": problem_json("host_not_allowed", 403)},
                ]
            },
        )
    )
    items: list[kisa.CreateLinkInput] = [
        {"url": "https://example.com/1"},
        {
            "url": "https://example.com/2",
            "slug": "two",
            "expires_at": dt.datetime(2027, 1, 1, tzinfo=UTC),
            "note": None,
            "sealed": False,
        },
        {"url": "https://example.com/3", "slug": "taken"},
        {"url": "https://evil.test/"},
    ]
    with make_client(rec) as client:
        results = client.create_links(items)

    assert rec.last.method == "POST"
    assert path_of(rec.last) == "/v1/links/batch"
    assert rec.body() == {
        "links": [
            {"url": "https://example.com/1"},
            {
                "url": "https://example.com/2",
                "slug": "two",
                "expires_at": "2027-01-01T00:00:00.000Z",
                "note": None,
                "sealed": False,
            },
            {"url": "https://example.com/3", "slug": "taken"},
            {"url": "https://evil.test/"},
        ]
    }
    assert [r.status for r in results] == [201, 200, 409, 403]
    assert [r.created for r in results] == [True, False, False, False]
    assert results[0].link == expected_link()
    assert results[0].error is None
    assert results[1].link == expected_link(id=OTHER_ID)

    taken = results[2].error
    assert results[2].link is None
    assert isinstance(taken, KisaError)
    assert (taken.status, taken.code, taken.title) == (409, "slug_taken", "Conflict")
    assert taken.link == expected_link(
        id=OTHER_ID, sealed=True, slug=None, short_url=None, url=None
    )
    assert taken.retry_after is None

    refused = results[3].error
    assert refused is not None
    assert (refused.status, refused.code, refused.link) == (403, "host_not_allowed", None)


def test_create_links_refuses_a_malformed_result() -> None:
    rec = Recorder(json_response(200, {"results": [{"status": 201}]}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.create_links([{"url": "https://example.com/"}])
    assert (info.value.status, info.value.code) == (200, "invalid_response")
    assert "results[0]" in info.value.detail


def test_list_links_without_arguments_sends_no_query() -> None:
    rec = Recorder(json_response(200, {"links": [link_json()], "next_cursor": None}))
    with make_client(rec) as client:
        page = client.list_links()

    assert rec.last.method == "GET"
    assert str(rec.last.url) == f"{BASE}/v1/links"
    assert page == LinkPage(links=(expected_link(),), next_cursor=None)


def test_list_links_sends_limit_cursor_and_origin() -> None:
    rec = Recorder(json_response(200, {"links": [], "next_cursor": "abc"}))
    with make_client(rec) as client:
        page = client.list_links(limit=10, cursor="eyJ4Ijox", origin="https://example.com")

    assert path_of(rec.last) == "/v1/links"
    assert dict(rec.last.url.params) == {
        "limit": "10",
        "cursor": "eyJ4Ijox",
        "origin": "https://example.com",
    }
    assert page == LinkPage(links=(), next_cursor="abc")


def test_iter_links_follows_next_cursor_with_the_same_filters() -> None:
    ids = ["lnk_aaaaaaaaaaaa", "lnk_bbbbbbbbbbbb", "lnk_cccccccccccc", "lnk_dddddddddddd"]
    rec = Recorder(
        json_response(
            200, {"links": [link_json(id=ids[0]), link_json(id=ids[1])], "next_cursor": "c1"}
        ),
        json_response(
            200, {"links": [link_json(id=ids[2]), link_json(id=ids[3])], "next_cursor": "c2"}
        ),
        json_response(200, {"links": [], "next_cursor": None}),
    )
    with make_client(rec) as client:
        links = list(client.iter_links(limit=2, origin="https://example.com"))

    assert [link.id for link in links] == ids
    assert [dict(r.url.params) for r in rec.requests] == [
        {"limit": "2", "origin": "https://example.com"},
        {"limit": "2", "origin": "https://example.com", "cursor": "c1"},
        {"limit": "2", "origin": "https://example.com", "cursor": "c2"},
    ]


def test_iter_links_fetches_pages_lazily() -> None:
    rec = Recorder(json_response(200, {"links": [link_json()], "next_cursor": "c1"}))
    with make_client(rec) as client:
        first = next(client.iter_links())
    assert first.id == LINK_ID
    assert len(rec.requests) == 1


def test_iter_links_stops_if_the_server_repeats_a_cursor() -> None:
    page = {"links": [link_json()], "next_cursor": "c1"}
    rec = Recorder(json_response(200, page), json_response(200, page))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        list(client.iter_links())
    assert info.value.code == "invalid_response"


def test_get_link() -> None:
    rec = Recorder(json_response(200, link_json()))
    with make_client(rec) as client:
        link = client.get_link(LINK_ID)
    assert rec.last.method == "GET"
    assert str(rec.last.url) == f"{BASE}/v1/links/{LINK_ID}"
    assert link == expected_link()


def test_get_link_by_slug() -> None:
    rec = Recorder(json_response(200, link_json()))
    with make_client(rec) as client:
        link = client.get_link_by_slug("A1B2")
    assert rec.last.method == "GET"
    assert str(rec.last.url) == f"{BASE}/v1/links/by-slug/A1B2"
    assert link == expected_link()


def test_path_parameters_are_quoted() -> None:
    rec = Recorder(
        json_response(200, link_json()),
        json_response(200, link_json()),
        json_response(204, None),
    )
    with make_client(rec) as client:
        client.get_link("a/b c?d#e")
        client.get_link_by_slug("x/../y")
        client.delete_link("%2F")
    assert [path_of(r) for r in rec.requests] == [
        "/v1/links/a%2Fb%20c%3Fd%23e",
        "/v1/links/by-slug/x%2F..%2Fy",
        "/v1/links/%252F",
    ]


@pytest.mark.parametrize("bad", ["", ".", ".."])
def test_path_parameters_that_would_vanish_are_refused(bad: str) -> None:
    rec = Recorder()
    with make_client(rec) as client:
        for call in (
            lambda: client.get_link(bad),
            lambda: client.get_link_by_slug(bad),
            lambda: client.update_link(bad, note="x"),
            lambda: client.delete_link(bad),
            lambda: client.link_stats(bad),
        ):
            with pytest.raises(ValueError, match="must not be empty"):
                call()
    assert rec.requests == []


def test_update_link_sends_only_the_fields_given() -> None:
    rec = Recorder(json_response(200, link_json(note="New note")))
    with make_client(rec) as client:
        link = client.update_link(LINK_ID, note="New note")

    assert rec.last.method == "PATCH"
    assert path_of(rec.last) == f"/v1/links/{LINK_ID}"
    assert rec.body() == {"note": "New note"}
    assert link.note == "New note"


def test_update_link_none_clears_while_unset_leaves_out() -> None:
    rec = Recorder(json_response(200, link_json(note=None)), json_response(200, link_json()))
    with make_client(rec) as client:
        client.update_link(LINK_ID, expires_at=None, note=None)
        client.update_link(LINK_ID, url=UNSET, expires_at=UNSET, note=UNSET)

    assert rec.body(0) == {"expires_at": None, "note": None}
    assert rec.body(1) == {}


def test_update_link_sends_a_url_and_an_expiry() -> None:
    rec = Recorder(json_response(200, link_json()))
    with make_client(rec) as client:
        client.update_link(
            LINK_ID,
            url="https://example.com/moved",
            expires_at=dt.datetime(2027, 6, 1, 12, 30, tzinfo=UTC),
        )
    assert rec.body() == {
        "url": "https://example.com/moved",
        "expires_at": "2027-06-01T12:30:00.000Z",
    }


def test_update_link_refuses_to_clear_the_url() -> None:
    rec = Recorder()
    with make_client(rec) as client, pytest.raises(ValueError, match="url can't be cleared"):
        client.update_link(LINK_ID, url=None)  # type: ignore[arg-type]
    assert rec.requests == []


def test_unset_is_a_readable_singleton() -> None:
    assert repr(UNSET) == "UNSET"
    assert UNSET is kisa.Unset.UNSET


def test_delete_link_returns_none_on_204() -> None:
    rec = Recorder(httpx.Response(204))
    with make_client(rec) as client:
        assert client.delete_link(LINK_ID) is None  # type: ignore[func-returns-value]
    assert rec.last.method == "DELETE"
    assert path_of(rec.last) == f"/v1/links/{LINK_ID}"
    assert rec.last.content == b""


def test_delete_link_treats_200_as_invalid() -> None:
    rec = Recorder(json_response(200, {}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.delete_link(LINK_ID)
    assert (info.value.status, info.value.code) == (200, "invalid_response")


def test_rewrite_origin_sends_from_and_to_and_parses_the_page() -> None:
    rec = Recorder(
        json_response(
            200,
            {"updated": 2, "skipped": [{"id": OTHER_ID, "reason": "url_taken"}], "next": None},
        )
    )
    with make_client(rec) as client:
        result = client.rewrite_origin("https://old.example.org", "https://new.example.org")

    assert rec.last.method == "POST"
    assert path_of(rec.last) == "/v1/links/rewrite-origin"
    assert rec.body() == {"from": "https://old.example.org", "to": "https://new.example.org"}
    assert result == RewriteResult(
        updated=2, skipped=(SkippedLink(id=OTHER_ID, reason="url_taken"),), next=None
    )


def test_rewrite_origin_sends_after() -> None:
    rec = Recorder(json_response(200, {"updated": 0, "skipped": [], "next": None}))
    with make_client(rec) as client:
        client.rewrite_origin("https://a.example.org", "https://b.example.org", after=LINK_ID)
    assert rec.body() == {
        "from": "https://a.example.org",
        "to": "https://b.example.org",
        "after": LINK_ID,
    }


def test_rewrite_origin_all_loops_until_next_is_none() -> None:
    rec = Recorder(
        json_response(
            200,
            {"updated": 199, "skipped": [{"id": LINK_ID, "reason": "too_long"}], "next": LINK_ID},
        ),
        json_response(
            200, {"updated": 3, "skipped": [{"id": OTHER_ID, "reason": "url_taken"}], "next": None}
        ),
    )
    with make_client(rec) as client:
        summary = client.rewrite_origin_all("https://old.example.org", "https://new.example.org")

    assert [rec.body(i) for i in range(2)] == [
        {"from": "https://old.example.org", "to": "https://new.example.org"},
        {"from": "https://old.example.org", "to": "https://new.example.org", "after": LINK_ID},
    ]
    assert summary == RewriteSummary(
        updated=202,
        skipped=(
            SkippedLink(id=LINK_ID, reason="too_long"),
            SkippedLink(id=OTHER_ID, reason="url_taken"),
        ),
    )


def test_rewrite_origin_all_stops_if_the_server_repeats_a_position() -> None:
    page = {"updated": 0, "skipped": [], "next": LINK_ID}
    rec = Recorder(json_response(200, page), json_response(200, page))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.rewrite_origin_all("https://a.example.org", "https://b.example.org")
    assert info.value.code == "invalid_response"
    assert len(rec.requests) == 2


def test_stats_without_arguments_sends_no_query_and_parses_stats_off() -> None:
    rec = Recorder(json_response(200, {"analytics": False}))
    with make_client(rec) as client:
        result = client.stats()
    assert rec.last.method == "GET"
    assert str(rec.last.url) == f"{BASE}/v1/stats"
    assert result == StatsOff()
    assert result.analytics is False


def test_stats_sends_dates_and_bots_and_parses_stats() -> None:
    rec = Recorder(json_response(200, stats_json()))
    with make_client(rec) as client:
        result = client.stats(
            from_date=dt.date(2026, 11, 14), to_date=dt.date(2026, 12, 13), include_bots=True
        )

    assert path_of(rec.last) == "/v1/stats"
    assert dict(rec.last.url.params) == {
        "from": "2026-11-14",
        "to": "2026-12-13",
        "bots": "include",
    }
    assert result == Stats(
        analytics=True,
        from_=dt.date(2026, 11, 14),
        to=dt.date(2026, 12, 13),
        visits=1234,
        daily=(DailyVisits(date=dt.date(2026, 12, 12), visits=40),),
        countries=(Bucket(value="TR", visits=600), Bucket(value="other", visits=634)),
        referrers=(Bucket(value="t.co", visits=50),),
        devices=(Bucket(value="mobile", visits=700),),
        browsers=(Bucket(value="safari", visits=400),),
    )


def test_link_stats() -> None:
    rec = Recorder(json_response(200, stats_json()))
    with make_client(rec) as client:
        result = client.link_stats(LINK_ID, to_date=dt.date(2026, 12, 13))
    assert rec.last.method == "GET"
    assert path_of(rec.last) == f"/v1/links/{LINK_ID}/stats"
    assert dict(rec.last.url.params) == {"to": "2026-12-13"}
    assert isinstance(result, Stats)


def test_stats_refuses_a_datetime_for_a_date() -> None:
    rec = Recorder()
    with make_client(rec) as client, pytest.raises(TypeError, match="from_date"):
        client.stats(from_date=dt.datetime(2026, 12, 1, tzinfo=UTC))
    assert rec.requests == []


def test_stats_with_an_unknown_analytics_value_is_invalid() -> None:
    rec = Recorder(json_response(200, {"analytics": "yes"}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.stats()
    assert (info.value.status, info.value.code) == (200, "invalid_response")


# --- Errors ---------------------------------------------------------------------------------


def test_a_problem_becomes_a_kisa_error_with_retry_after() -> None:
    rec = Recorder(
        problem_response(
            429, "rate_limited", "Too many requests; try again shortly", {"retry-after": "60"}
        )
    )
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()

    err = info.value
    assert err.status == 429
    assert err.code == "rate_limited"
    assert err.title == "Too Many Requests"
    assert err.detail == "Too many requests; try again shortly"
    assert err.retry_after == 60
    assert err.link is None
    assert err.problem == problem_json("rate_limited", 429, "Too many requests; try again shortly")
    assert str(err) == "429 rate_limited: Too many requests; try again shortly"


def test_retry_after_on_a_503() -> None:
    rec = Recorder(problem_response(503, "unavailable", headers={"retry-after": "60"}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link(LINK_ID)
    assert (info.value.status, info.value.code, info.value.retry_after) == (503, "unavailable", 60)


def test_slug_taken_carries_the_existing_link() -> None:
    existing = link_json(url="https://example.com/elsewhere")
    rec = Recorder(
        problem_response(
            409, "slug_taken", "That slug already points at another URL", link=existing
        )
    )
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.create_link("https://example.com/l/a1b2", slug="a1b2")
    assert info.value.code == "slug_taken"
    assert info.value.link == expected_link(url="https://example.com/elsewhere")


def test_slug_taken_without_a_link() -> None:
    rec = Recorder(problem_response(409, "slug_taken"))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.create_link("https://example.com/", slug="taken")
    assert (info.value.code, info.value.link) == ("slug_taken", None)


def test_slug_taken_with_a_malformed_link_keeps_the_code_and_raw_problem() -> None:
    rec = Recorder(problem_response(409, "slug_taken", link={"id": 5}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.create_link("https://example.com/", slug="taken")
    assert (info.value.code, info.value.link) == ("slug_taken", None)
    assert info.value.problem is not None
    assert info.value.problem["link"] == {"id": 5}


def test_an_unknown_server_code_is_passed_through() -> None:
    rec = Recorder(problem_response(418, "teapot_mode", "No coffee"))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()
    assert (info.value.status, info.value.code, info.value.detail) == (
        418,
        "teapot_mode",
        "No coffee",
    )


def test_a_non_json_502_is_an_invalid_response() -> None:
    rec = Recorder(
        httpx.Response(
            502,
            content=b"<html><body>Bad gateway</body></html>",
            headers={"content-type": "text/html", "retry-after": "30"},
        )
    )
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()

    err = info.value
    assert err.status == 502
    assert err.code == "invalid_response"
    assert err.title == "Invalid response"
    assert err.retry_after == 30
    assert err.problem is None
    assert "Bad gateway" not in err.detail
    assert str(err).startswith("502 invalid_response: HTTP 502 Bad Gateway")


def test_a_json_error_that_is_not_a_problem_is_an_invalid_response() -> None:
    rec = Recorder(json_response(500, {"error": "boom"}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()
    assert (info.value.status, info.value.code, info.value.problem) == (
        500,
        "invalid_response",
        None,
    )


def test_redirects_are_not_followed() -> None:
    rec = Recorder(httpx.Response(308, headers={"location": "https://elsewhere.example/v1/me"}))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()
    assert (info.value.status, info.value.code) == (308, "invalid_response")
    assert len(rec.requests) == 1


def test_a_transport_error_becomes_a_network_error() -> None:
    rec = Recorder(httpx.ConnectError("[Errno 61] Connection refused"))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()

    err = info.value
    assert (err.status, err.code, err.title) == (0, "network", "Network error")
    assert err.detail == "ConnectError: [Errno 61] Connection refused"
    assert err.retry_after is None
    assert err.problem is None
    # httpx's exception isn't kept: its request holds the key.
    assert err.__cause__ is None
    assert err.__context__ is None


def test_a_timeout_becomes_a_timeout_error() -> None:
    rec = Recorder(httpx.ReadTimeout("timed out"))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link(LINK_ID)
    assert (info.value.status, info.value.code) == (0, "timeout")
    assert info.value.__cause__ is None
    assert info.value.__context__ is None


@pytest.mark.parametrize(
    ("content", "where"),
    [
        (b"not json", "not valid JSON"),
        (b"[]", "Link is not a JSON object"),
        (b'{"id": "lnk_a2b3c4d5e6f7"}', "Link.kind is missing"),
        (b"\xff\xfe", "not valid JSON"),
    ],
)
def test_a_malformed_success_body_is_an_invalid_response(content: bytes, where: str) -> None:
    rec = Recorder(httpx.Response(200, content=content))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link(LINK_ID)
    assert (info.value.status, info.value.code) == (200, "invalid_response")
    assert where in info.value.detail


@pytest.mark.parametrize(
    ("override", "where"),
    [
        ({"sealed": "no"}, "Link.sealed is not a boolean"),
        ({"slug": 7}, "Link.slug is not a string or null"),
        ({"created_at": "yesterday"}, "Link.created_at is not an RFC 3339 timestamp"),
        ({"expires_at": "2027-01-01T00:00:00"}, "Link.expires_at is not an RFC 3339 timestamp"),
        ({"origin": None}, "Link.origin is not a string"),
    ],
)
def test_wrong_field_types_are_an_invalid_response(override: dict[str, Any], where: str) -> None:
    rec = Recorder(json_response(200, link_json(**override)))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link(LINK_ID)
    assert (info.value.status, info.value.code, info.value.detail) == (
        200,
        "invalid_response",
        where,
    )


def test_another_2xx_status_is_an_invalid_response() -> None:
    rec = Recorder(httpx.Response(204))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link(LINK_ID)
    assert (info.value.status, info.value.code) == (204, "invalid_response")


# --- Construction ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("base_url", "expected"),
    [
        ("https://api.example.test", "https://api.example.test"),
        ("https://api.example.test/", "https://api.example.test"),
        ("https://example.test/kisa/", "https://example.test/kisa"),
        ("http://localhost:8787", "http://localhost:8787"),
        ("http://127.0.0.1:8787/", "http://127.0.0.1:8787"),
        ("http://api.localhost:8787", "http://api.localhost:8787"),
        ("https://127.0.0.1", "https://127.0.0.1"),
    ],
)
def test_accepted_base_urls(base_url: str, expected: str) -> None:
    rec = Recorder(json_response(200, me_json()))
    with KisaClient(base_url, KEY, transport=rec.transport()) as client:
        assert client.base_url == expected
        client.me()
    assert str(rec.last.url) == f"{expected}/v1/me"


@pytest.mark.parametrize(
    "base_url",
    [
        "http://api.example.test",
        "http://localhost.example.test",
        "ftp://api.example.test",
        "api.example.test",
        "https://",
        "https://user:pass@api.example.test",
        "https://api.example.test/?x=1",
        "https://api.example.test/#top",
        "https://api.example.test:99999",
        "https://api.example.test/v1",
        "https://api.example.test/V1/",
    ],
)
def test_refused_base_urls(base_url: str) -> None:
    with pytest.raises(ValueError, match="base_url"):
        KisaClient(base_url, KEY)


@pytest.mark.parametrize(
    "api_key",
    [
        "",
        "kisa_short",
        KEY + "\n",
        " " + KEY,
        KEY + "x",
        KEY.upper(),
        KEY.replace("kisa_", "kiss_"),
        KEY[:-1] + "/",
    ],
)
def test_malformed_keys_are_refused(api_key: str) -> None:
    with pytest.raises(ValueError, match="not a Kısa app key"):
        KisaClient(BASE, api_key)


def test_user_agent_can_be_replaced() -> None:
    rec = Recorder(json_response(200, me_json()))
    with make_client(rec, user_agent="photo-album/2.1") as client:
        client.me()
    assert rec.last.headers["user-agent"] == "photo-album/2.1"


def test_timeout_is_passed_to_httpx() -> None:
    rec = Recorder(json_response(200, me_json()))
    with make_client(rec, timeout=2.5) as client:
        client.me()
    assert rec.last.extensions["timeout"] == {
        "connect": 2.5,
        "read": 2.5,
        "write": 2.5,
        "pool": 2.5,
    }


def test_the_context_manager_closes_the_client() -> None:
    rec = Recorder()
    with make_client(rec) as client:
        pass
    assert client._http.is_closed


def test_close() -> None:
    client = make_client(Recorder())
    client.close()
    assert client._http.is_closed
