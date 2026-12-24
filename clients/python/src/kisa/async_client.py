"""The asynchronous client: the same methods as :class:`kisa.KisaClient`, as coroutines."""

from __future__ import annotations

import datetime as _dt
from collections.abc import AsyncIterator, Sequence
from types import TracebackType
from typing import TypeVar

import httpx

from . import _core
from .models import (
    UNSET,
    BatchResult,
    CreateLinkInput,
    CreateResult,
    Link,
    LinkPage,
    Me,
    RewriteResult,
    RewriteSummary,
    SkippedLink,
    Stats,
    StatsOff,
    Unset,
)

__all__ = ["AsyncKisaClient"]

T = TypeVar("T")


class AsyncKisaClient:
    """An asynchronous client for the Kısa app API.

    It takes the same arguments as :class:`kisa.KisaClient`, except that
    ``transport`` is an ``httpx.AsyncBaseTransport``. Use it with
    ``async with``, or ``await client.close()`` when done.
    """

    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        timeout: float = 10.0,
        transport: httpx.AsyncBaseTransport | None = None,
        user_agent: str | None = None,
    ) -> None:
        self._base_url = _core.normalise_base_url(base_url)
        # The key must not outlive this frame as a local (see KisaClient).
        if not _core.is_api_key(api_key):
            del api_key
            raise ValueError(_core.BAD_API_KEY)
        try:
            # In the try, so the key is gone from this frame by the time a refusal leaves it.
            _core.check_user_agent(user_agent)
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                headers=_core.headers(api_key, user_agent),
                timeout=timeout,
                transport=transport,
                follow_redirects=False,
            )
        finally:
            del api_key

    def __repr__(self) -> str:
        return f"AsyncKisaClient(base_url={getattr(self, '_base_url', None)!r})"

    @property
    def base_url(self) -> str:
        """The API base URL, without a trailing slash."""
        return self._base_url

    async def __aenter__(self) -> AsyncKisaClient:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.close()

    async def close(self) -> None:
        """Closes the connection pool. The client can't be used afterwards."""
        await self._http.aclose()

    aclose = close
    """An alias of :meth:`close`, for ``contextlib.aclosing``."""

    async def _send(self, call: _core.Call[T]) -> T:
        sent = self._http.headers
        try:
            response = await self._http.request(
                call.method, call.path, params=call.params, json=call.body
            )
        except httpx.RequestError as exc:
            error = _core.transport_error(exc, sent)
        else:
            return _core.finish(call, response, sent)
        # Raised outside the except clause, so that httpx's exception is neither its cause nor
        # its context: that exception's request holds the key.
        raise error

    # --- Endpoints ------------------------------------------------------------------------

    async def me(self) -> Me:
        """The calling key and its app (``GET /v1/me``)."""
        return await self._send(_core.me())

    async def create_link(
        self,
        url: str,
        *,
        slug: str | None = None,
        expires_at: _dt.datetime | str | None = None,
        note: str | None = None,
        sealed: bool = False,
        ios_url: str | None = None,
        android_url: str | None = None,
    ) -> CreateResult:
        """Creates a link, or returns the identical one. See :meth:`KisaClient.create_link`."""
        return await self._send(
            _core.create_link(url, slug, expires_at, note, sealed, ios_url, android_url)
        )

    async def create_links(self, items: Sequence[CreateLinkInput]) -> list[BatchResult]:
        """Creates 1 to 20 links in one request. See :meth:`KisaClient.create_links`."""
        return await self._send(_core.create_links(items))

    async def list_links(
        self, *, limit: int | None = None, cursor: str | None = None, origin: str | None = None
    ) -> LinkPage:
        """One page of the app's links, newest first. See :meth:`KisaClient.list_links`."""
        return await self._send(_core.list_links(limit, cursor, origin))

    async def iter_links(
        self, *, limit: int | None = None, origin: str | None = None
    ) -> AsyncIterator[Link]:
        """Every link, newest first, fetching pages of ``limit`` as needed."""
        cursor: str | None = None
        while True:
            page = await self.list_links(limit=limit, cursor=cursor, origin=origin)
            for link in page.links:
                yield link
            if page.next_cursor is None:
                return
            _core.check_progress(cursor, page.next_cursor, "cursor")
            cursor = page.next_cursor

    async def get_link(self, link_id: str) -> Link:
        """One of the app's links, by ID."""
        return await self._send(_core.get_link(link_id))

    async def get_link_by_slug(self, slug: str) -> Link:
        """One of the app's chosen-slug links, by its slug without the prefix."""
        return await self._send(_core.get_link_by_slug(slug))

    async def update_link(
        self,
        link_id: str,
        *,
        url: str | Unset = UNSET,
        expires_at: _dt.datetime | str | Unset | None = UNSET,
        note: str | Unset | None = UNSET,
        ios_url: str | Unset | None = UNSET,
        android_url: str | Unset | None = UNSET,
    ) -> Link:
        """Changes a link's URL, expiry or note. See :meth:`KisaClient.update_link`."""
        return await self._send(
            _core.update_link(link_id, url, expires_at, note, ios_url, android_url)
        )

    async def delete_link(self, link_id: str) -> None:
        """Deletes a link; it stops redirecting at once."""
        await self._send(_core.delete_link(link_id))

    async def rewrite_origin(
        self, from_origin: str, to_origin: str, *, after: str | None = None
    ) -> RewriteResult:
        """Moves up to 200 links to another origin. See :meth:`KisaClient.rewrite_origin`."""
        return await self._send(_core.rewrite_origin(from_origin, to_origin, after))

    async def rewrite_origin_all(self, from_origin: str, to_origin: str) -> RewriteSummary:
        """Moves every link to another origin. See :meth:`KisaClient.rewrite_origin_all`."""
        updated = 0
        skipped: list[SkippedLink] = []
        after: str | None = None
        while True:
            result = await self.rewrite_origin(from_origin, to_origin, after=after)
            updated += result.updated
            skipped.extend(result.skipped)
            if result.next is None:
                return RewriteSummary(updated=updated, skipped=tuple(skipped))
            _core.check_progress(after, result.next, "rewrite position")
            after = result.next

    async def stats(
        self,
        *,
        from_date: _dt.date | None = None,
        to_date: _dt.date | None = None,
        include_bots: bool = False,
    ) -> Stats | StatsOff:
        """Visits to all of the app's links. See :meth:`KisaClient.stats`."""
        return await self._send(_core.stats(from_date, to_date, include_bots))

    async def link_stats(
        self,
        link_id: str,
        *,
        from_date: _dt.date | None = None,
        to_date: _dt.date | None = None,
        include_bots: bool = False,
    ) -> Stats | StatsOff:
        """Visits to one link. See :meth:`KisaClient.stats`."""
        return await self._send(_core.link_stats(link_id, from_date, to_date, include_bots))
