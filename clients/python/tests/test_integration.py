"""Integration tests against a live Kısa API, such as ``wrangler dev``.

They run only when KISA_BASE_URL and KISA_API_KEY are both set, for example
with a local database seeded by ``worker/scripts/dev-seed.mjs``. With
KISA_INTEGRATION_REQUIRED=1, as in CI, a missing setting fails the run instead
of skipping it. The key's app
must allow ``example.com`` and ``*.example.org`` and have analytics off.

Every run uses fresh random slugs and URLs and deletes the links it made.
The heavy rate limit (10 a minute) covers batch, rewrite and stats, so these
tests make only four such calls.
"""

from __future__ import annotations

import datetime as dt
import os
import secrets
import string
from collections.abc import Iterator

import pytest

from kisa import AsyncKisaClient, KisaClient, KisaError, StatsOff

BASE_URL = os.environ.get("KISA_BASE_URL", "")
API_KEY = os.environ.get("KISA_API_KEY", "")

if os.environ.get("KISA_INTEGRATION_REQUIRED") == "1" and not (BASE_URL and API_KEY):
    pytest.fail(
        "KISA_INTEGRATION_REQUIRED is set, but KISA_BASE_URL or KISA_API_KEY is not",
        pytrace=False,
    )

pytestmark = pytest.mark.skipif(
    not (BASE_URL and API_KEY),
    reason="set KISA_BASE_URL and KISA_API_KEY to run against a live Kısa API",
)

RUN = secrets.token_hex(4)
BASE32 = "abcdefghijklmnopqrstuvwxyz234567"
BASE62 = string.digits + string.ascii_uppercase + string.ascii_lowercase


def random_text(alphabet: str, length: int) -> str:
    return "".join(secrets.choice(alphabet) for _ in range(length))


def unique_url(name: str) -> str:
    return f"https://example.com/kisa-it/{RUN}/{name}/{random_text(BASE32, 6)}"


@pytest.fixture(scope="module")
def client() -> Iterator[KisaClient]:
    with KisaClient(BASE_URL, API_KEY) as c:
        yield c


@pytest.fixture
def created(client: KisaClient) -> Iterator[list[str]]:
    """IDs of links a test made; they are deleted afterwards."""
    ids: list[str] = []
    yield ids
    for link_id in ids:
        try:
            client.delete_link(link_id)
        except KisaError as err:
            if err.code != "not_found":
                raise


def test_me(client: KisaClient) -> None:
    me = client.me()
    assert me.app.analytics is False
    assert {"example.com", "*.example.org"} <= set(me.key.allowed_hosts)
    assert me.key.created_at.utcoffset() is not None


def test_generated_create_is_idempotent(client: KisaClient, created: list[str]) -> None:
    url = unique_url("generated")
    first = client.create_link(url)
    created.append(first.link.id)

    link = first.link
    assert first.created is True
    assert link.kind == "generated"
    assert link.sealed is False
    assert link.slug is not None
    assert len(link.slug) == 7
    assert link.short_url is not None
    assert link.short_url.endswith(f"/{link.slug}")
    assert link.url == url
    assert link.origin == "https://example.com"
    assert link.expires_at is None

    again = client.create_link(url)
    assert again.created is False
    assert again.link.id == link.id


def test_chosen_create_get_and_get_by_slug(client: KisaClient, created: list[str]) -> None:
    prefix = client.me().app.prefix
    slug = f"it-{RUN}-{random_text(BASE32, 6)}"
    url = unique_url("chosen")
    first = client.create_link(url, slug=slug, note="first")
    created.append(first.link.id)

    link = first.link
    assert first.created is True
    assert link.kind == "chosen"
    assert link.slug == slug
    assert link.short_url is not None
    assert link.short_url.endswith(f"/{prefix}/{slug}")
    assert link.note == "first"

    # Same slug (in any case) and URL: the existing link; the note isn't compared.
    again = client.create_link(url, slug=slug.upper(), note="second")
    assert again.created is False
    assert again.link.id == link.id
    assert again.link.note == "first"

    assert client.get_link(link.id) == link
    assert client.get_link_by_slug(slug.upper()) == link

    elsewhere = unique_url("elsewhere")
    with pytest.raises(KisaError) as info:
        client.create_link(elsewhere, slug=slug)
    assert (info.value.status, info.value.code) == (409, "slug_taken")
    assert info.value.link is not None
    assert info.value.link.id == link.id


def test_a_sealed_link_is_revealed_only_on_create(client: KisaClient, created: list[str]) -> None:
    slug = random_text(BASE32, 26)
    url = f"{unique_url('sealed')}?share={random_text(BASE62, 20)}"
    first = client.create_link(url, slug=slug, sealed=True)
    created.append(first.link.id)

    assert first.created is True
    assert first.link.sealed is True
    assert (first.link.slug, first.link.url) == (slug, url)
    assert first.link.short_url is not None

    hidden = client.get_link(first.link.id)
    assert hidden.sealed is True
    assert (hidden.slug, hidden.short_url, hidden.url) == (None, None, None)
    assert hidden.origin == "https://example.com"

    # An idempotent create reveals it again: the caller already knows both.
    again = client.create_link(url, slug=slug, sealed=True)
    assert again.created is False
    assert (again.link.slug, again.link.url) == (slug, url)


def test_list_and_iter_follow_cursors(client: KisaClient, created: list[str]) -> None:
    origin = f"https://it-{RUN}.example.org"
    ids = []
    for i in range(3):
        result = client.create_link(f"{origin}/item/{i}")
        created.append(result.link.id)
        ids.append(result.link.id)

    page = client.list_links(limit=2, origin=origin)
    assert len(page.links) == 2
    assert page.next_cursor is not None
    rest = client.list_links(limit=2, origin=origin, cursor=page.next_cursor)
    assert len(rest.links) == 1
    assert rest.next_cursor is None

    listed = [link.id for link in page.links + rest.links]
    assert sorted(listed) == sorted(ids)
    stamps = [link.created_at for link in page.links + rest.links]
    assert stamps == sorted(stamps, reverse=True)
    assert [link.id for link in client.iter_links(limit=2, origin=origin)] == listed


def test_update_sends_only_the_fields_given(client: KisaClient, created: list[str]) -> None:
    url = unique_url("update")
    link = client.create_link(url, note="original").link
    created.append(link.id)

    expires = dt.datetime.now(dt.timezone.utc).replace(microsecond=0) + dt.timedelta(days=1)
    with_expiry = client.update_link(link.id, expires_at=expires)
    assert with_expiry.expires_at == expires
    assert (with_expiry.note, with_expiry.url) == ("original", url)

    noted = client.update_link(link.id, note="changed")
    assert (noted.note, noted.expires_at) == ("changed", expires)

    cleared = client.update_link(link.id, expires_at=None, note=None)
    assert (cleared.expires_at, cleared.note) == (None, None)

    new_url = unique_url("update-moved")
    moved = client.update_link(link.id, url=new_url)
    assert (moved.id, moved.url) == (link.id, new_url)


def test_delete(client: KisaClient) -> None:
    link = client.create_link(unique_url("delete")).link
    client.delete_link(link.id)

    with pytest.raises(KisaError) as info:
        client.get_link(link.id)
    assert (info.value.status, info.value.code) == (404, "not_found")
    with pytest.raises(KisaError) as again:
        client.delete_link(link.id)
    assert (again.value.status, again.value.code) == (404, "not_found")


def test_rewrite_origin_all(client: KisaClient, created: list[str]) -> None:
    paths = [f"/kisa-it/{RUN}/rewrite/{i}" for i in range(2)]
    ids = []
    for path in paths:
        result = client.create_link(f"https://old.example.org{path}")
        created.append(result.link.id)
        ids.append(result.link.id)

    summary = client.rewrite_origin_all("https://old.example.org", "https://new.example.org")
    assert summary.updated >= len(ids)
    assert not {skip.id for skip in summary.skipped} & set(ids)
    for link_id, path in zip(ids, paths, strict=True):
        link = client.get_link(link_id)
        assert link.url == f"https://new.example.org{path}"
        assert link.origin == "https://new.example.org"


def test_host_not_allowed(client: KisaClient) -> None:
    with pytest.raises(KisaError) as info:
        client.create_link("https://evil.com/")
    err = info.value
    assert (err.status, err.code, err.title, err.link) == (
        403,
        "host_not_allowed",
        "Forbidden",
        None,
    )
    assert str(err).startswith("403 host_not_allowed: ")


def test_batch(client: KisaClient, created: list[str]) -> None:
    sealed_slug = random_text(BASE32, 26)
    sealed_url = unique_url("batch-sealed")
    results = client.create_links(
        [
            {"url": unique_url("batch")},
            {"url": "https://evil.com/"},
            {"url": sealed_url, "slug": sealed_slug, "sealed": True},
        ]
    )
    created.extend(r.link.id for r in results if r.link is not None)
    assert [r.status for r in results] == [201, 403, 201]
    assert [r.created for r in results] == [True, False, True]
    assert results[1].error is not None
    assert results[1].error.code == "host_not_allowed"

    # Unlike create_link, batch results show a sealed link in the limited view.
    sealed = results[2].link
    assert sealed is not None
    assert sealed.sealed is True
    assert (sealed.slug, sealed.short_url, sealed.url) == (None, None, None)
    assert sealed.origin == "https://example.com"
    assert client.get_link_by_slug(sealed_slug).id == sealed.id
    assert sealed_url.startswith(f"{sealed.origin}/")


def test_stats_are_off(client: KisaClient, created: list[str]) -> None:
    assert client.stats() == StatsOff()
    link = client.create_link(unique_url("stats")).link
    created.append(link.id)
    assert client.link_stats(link.id) == StatsOff()


def test_an_unknown_link_is_not_found(client: KisaClient) -> None:
    unknown = f"lnk_{random_text(BASE32, 12)}"
    with pytest.raises(KisaError) as info:
        client.get_link(unknown)
    assert (info.value.status, info.value.code) == (404, "not_found")


def test_a_wrong_key_is_unauthorized() -> None:
    wrong = f"kisa_{random_text(BASE32, 12)}_{random_text(BASE62, 43)}"
    with KisaClient(BASE_URL, wrong) as other, pytest.raises(KisaError) as info:
        other.me()
    assert (info.value.status, info.value.code) == (401, "unauthorized")
    assert wrong not in str(info.value)
    assert wrong not in repr(info.value)


async def test_the_async_client_round_trip() -> None:
    async with AsyncKisaClient(BASE_URL, API_KEY) as client:
        me = await client.me()
        assert me.app.analytics is False
        result = await client.create_link(unique_url("async"))
        try:
            assert result.created is True
            assert await client.get_link(result.link.id) == result.link
        finally:
            await client.delete_link(result.link.id)
