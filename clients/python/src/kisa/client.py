"""The synchronous client."""

from __future__ import annotations

import datetime as _dt
from collections.abc import Iterator, Sequence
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

__all__ = ["KisaClient"]

T = TypeVar("T")


class KisaClient:
    """A client for the Kısa app API.

    Args:
        base_url: The installation's API host, such as ``https://api.example.com``
            (without ``/v1``). It must use https, except for localhost,
            127.0.0.1 and ``*.localhost``.
        api_key: An app key, ``kisa_<key id>_<secret>``. It is sent as
            ``Authorization: Bearer <key>`` and kept only in the HTTP client's
            headers: it never appears in ``repr()`` or in error messages.
        timeout: Seconds to wait for the server, for each phase of a request.
        transport: An httpx transport, for tests (``httpx.MockTransport``) or
            custom networking.
        user_agent: Replaces the default ``User-Agent`` header.

    Raises:
        ValueError: If ``base_url`` or ``api_key`` is malformed.

    Every method raises :class:`kisa.KisaError` on failure. Nothing is retried
    automatically.
    """

    def __init__(
        self,
        base_url: str,
        api_key: str,
        *,
        timeout: float = 10.0,
        transport: httpx.BaseTransport | None = None,
        user_agent: str | None = None,
    ) -> None:
        self._base_url = _core.normalise_base_url(base_url)
        # The key must not outlive this frame as a local: tracebacks and error
        # reporters can show the locals of every frame.
        if not _core.is_api_key(api_key):
            del api_key
            raise ValueError(_core.BAD_API_KEY)
        try:
            # In the try, so the key is gone from this frame by the time a refusal leaves it.
            _core.check_user_agent(user_agent)
            self._http = httpx.Client(
                base_url=self._base_url,
                headers=_core.headers(api_key, user_agent),
                timeout=timeout,
                transport=transport,
                follow_redirects=False,
            )
        finally:
            del api_key

    def __repr__(self) -> str:
        return f"KisaClient(base_url={getattr(self, '_base_url', None)!r})"

    @property
    def base_url(self) -> str:
        """The API base URL, without a trailing slash."""
        return self._base_url

    def __enter__(self) -> KisaClient:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        """Closes the connection pool. The client can't be used afterwards."""
        self._http.close()

    def _send(self, call: _core.Call[T]) -> T:
        sent = self._http.headers
        try:
            response = self._http.request(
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

    def me(self) -> Me:
        """The calling key and its app (``GET /v1/me``)."""
        return self._send(_core.me())

    def create_link(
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
        """Creates a link, or returns the identical one that already exists (``POST /v1/links``).

        Without ``slug`` the link gets a generated slug at the root; with it,
        the link lives at ``/<prefix>/<slug>``. ``created`` in the result is
        False when an identical link already existed. A sealed link's slug,
        short URL and URL appear only in this response: store them now.
        ``expires_at`` must be timezone-aware if it is a datetime. ``ios_url``
        and ``android_url`` are where visitors on those phones go instead of
        ``url``, such as an app store; their hosts must be allowed too.
        """
        return self._send(
            _core.create_link(url, slug, expires_at, note, sealed, ios_url, android_url)
        )

    def create_links(self, items: Sequence[CreateLinkInput]) -> list[BatchResult]:
        """Creates 1 to 20 links in one request (``POST /v1/links/batch``).

        Items are handled in order, each as :meth:`create_link` would. A failed
        item doesn't raise: its result has ``error`` set instead of ``link``.
        Unlike :meth:`create_link`, results show sealed links in the limited
        view, without their slug, short URL or URL. An item with status 503
        wasn't completed; it and any later items can be sent again (see the
        README for the one rare exception).
        """
        return self._send(_core.create_links(items))

    def list_links(
        self, *, limit: int | None = None, cursor: str | None = None, origin: str | None = None
    ) -> LinkPage:
        """One page of the app's links, newest first (``GET /v1/links``).

        ``limit`` is 1 to 200 (the server's default is 50); ``cursor`` is the
        previous page's ``next_cursor``; ``origin`` keeps only links whose
        destination has that origin, such as ``https://example.com``.
        """
        return self._send(_core.list_links(limit, cursor, origin))

    def iter_links(self, *, limit: int | None = None, origin: str | None = None) -> Iterator[Link]:
        """Every link, newest first, fetching pages of ``limit`` as needed."""
        cursor: str | None = None
        while True:
            page = self.list_links(limit=limit, cursor=cursor, origin=origin)
            yield from page.links
            if page.next_cursor is None:
                return
            _core.check_progress(cursor, page.next_cursor, "cursor")
            cursor = page.next_cursor

    def get_link(self, link_id: str) -> Link:
        """One of the app's links, by ID (``GET /v1/links/{id}``)."""
        return self._send(_core.get_link(link_id))

    def get_link_by_slug(self, slug: str) -> Link:
        """One of the app's chosen-slug links, by its slug without the prefix (case-insensitive)."""
        return self._send(_core.get_link_by_slug(slug))

    def update_link(
        self,
        link_id: str,
        *,
        url: str | Unset = UNSET,
        expires_at: _dt.datetime | str | Unset | None = UNSET,
        note: str | Unset | None = UNSET,
        ios_url: str | Unset | None = UNSET,
        android_url: str | Unset | None = UNSET,
    ) -> Link:
        """Changes a link's destinations, expiry or note (``PATCH /v1/links/{id}``).

        Only the arguments given are sent. ``None`` clears any of them but
        ``url``.
        """
        return self._send(_core.update_link(link_id, url, expires_at, note, ios_url, android_url))

    def delete_link(self, link_id: str) -> None:
        """Deletes a link; it stops redirecting at once (``DELETE /v1/links/{id}``)."""
        self._send(_core.delete_link(link_id))

    def rewrite_origin(
        self, from_origin: str, to_origin: str, *, after: str | None = None
    ) -> RewriteResult:
        """Moves up to 200 links from one origin to another (``POST /v1/links/rewrite-origin``).

        Call again with ``after=result.next`` until ``next`` is None, or use
        :meth:`rewrite_origin_all`.
        """
        return self._send(_core.rewrite_origin(from_origin, to_origin, after))

    def rewrite_origin_all(self, from_origin: str, to_origin: str) -> RewriteSummary:
        """Moves every link from one origin to another, one page at a time.

        Each page counts against the heavy rate limit. If a page fails, the
        pages before it stay done; calling again carries on, because moved
        links no longer match ``from_origin``.
        """
        updated = 0
        skipped: list[SkippedLink] = []
        after: str | None = None
        while True:
            result = self.rewrite_origin(from_origin, to_origin, after=after)
            updated += result.updated
            skipped.extend(result.skipped)
            if result.next is None:
                return RewriteSummary(updated=updated, skipped=tuple(skipped))
            _core.check_progress(after, result.next, "rewrite position")
            after = result.next

    def stats(
        self,
        *,
        from_date: _dt.date | None = None,
        to_date: _dt.date | None = None,
        include_bots: bool = False,
    ) -> Stats | StatsOff:
        """Visits to all of the app's links (``GET /v1/stats``).

        Dates are inclusive UTC days; the server defaults to the last 30 days.
        Returns :class:`StatsOff` when the app doesn't record visits.
        """
        return self._send(_core.stats(from_date, to_date, include_bots))

    def link_stats(
        self,
        link_id: str,
        *,
        from_date: _dt.date | None = None,
        to_date: _dt.date | None = None,
        include_bots: bool = False,
    ) -> Stats | StatsOff:
        """Visits to one link (``GET /v1/links/{id}/stats``), as :meth:`stats`."""
        return self._send(_core.link_stats(link_id, from_date, to_date, include_bots))
