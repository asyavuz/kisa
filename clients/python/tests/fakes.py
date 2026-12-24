"""Shared test data and a recording httpx.MockTransport handler."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx

from kisa import AsyncKisaClient, KisaClient

# A well-formed key that no server knows: kisa_ + 12 base32 + _ + 43 base62.
KEY = "kisa_abcdefghijkl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
SECRET = KEY.split("_", 2)[2]
BASE = "https://api.example.test"
LINK_ID = "lnk_a2b3c4d5e6f7"
OTHER_ID = "lnk_q2w3e4r5t6y7"

assert len(SECRET) == 43

Answer = httpx.Response | Exception | Callable[[httpx.Request], httpx.Response]


def link_json(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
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
        "created_at": "2026-12-13T18:04:05.123Z",
        "updated_at": "2026-12-13T18:04:05.123Z",
    }
    body.update(overrides)
    return body


def me_json() -> dict[str, Any]:
    return {
        "app": {"id": "gezi", "name": "Gezi Fotoğrafları", "prefix": "k", "analytics": True},
        "key": {
            "id": "k7m2q7xw4tb3",
            "label": "production",
            "allowed_hosts": ["example.com", "*.example.org"],
            "created_at": "2026-12-01T09:00:00.000Z",
        },
        "version": "0.1.0",
    }


def stats_json() -> dict[str, Any]:
    return {
        "analytics": True,
        "from": "2026-11-14",
        "to": "2026-12-13",
        "visits": 1234,
        "daily": [{"date": "2026-12-12", "visits": 40}],
        "countries": [{"value": "TR", "visits": 600}, {"value": "other", "visits": 634}],
        "referrers": [{"value": "t.co", "visits": 50}],
        "devices": [{"value": "mobile", "visits": 700}],
        "browsers": [{"value": "safari", "visits": 400}],
    }


_TITLES = {400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found"}
_TITLES |= {409: "Conflict", 429: "Too Many Requests", 503: "Service Unavailable"}


def problem_json(code: str, status: int, detail: str = "Something", **extra: Any) -> dict[str, Any]:
    return {
        "type": "about:blank",
        "status": status,
        "title": _TITLES.get(status, "Error"),
        "code": code,
        "detail": detail,
        **extra,
    }


def json_response(
    status: int, body: object, headers: dict[str, str] | None = None
) -> httpx.Response:
    return httpx.Response(status, json=body, headers=headers)


def problem_response(
    status: int,
    code: str,
    detail: str = "Something",
    headers: dict[str, str] | None = None,
    **extra: Any,
) -> httpx.Response:
    return httpx.Response(
        status,
        content=json.dumps(problem_json(code, status, detail, **extra)).encode(),
        headers={"content-type": "application/problem+json", **(headers or {})},
    )


class Recorder:
    """A MockTransport handler: records each request and gives the next queued answer."""

    def __init__(self, *answers: Answer) -> None:
        self.answers = list(answers)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if not self.answers:
            raise AssertionError(f"unexpected request: {request.method} {request.url}")
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, httpx.Response):
            return answer
        return answer(request)

    @property
    def last(self) -> httpx.Request:
        return self.requests[-1]

    def body(self, index: int = -1) -> Any:
        return json.loads(self.requests[index].content)

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


def make_client(recorder: Recorder, base_url: str = BASE, **kwargs: Any) -> KisaClient:
    return KisaClient(base_url, KEY, transport=recorder.transport(), **kwargs)


def make_async_client(recorder: Recorder, base_url: str = BASE, **kwargs: Any) -> AsyncKisaClient:
    return AsyncKisaClient(base_url, KEY, transport=recorder.transport(), **kwargs)
