"""Destinations per device: what is sent, and what an older Worker leaves out."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from kisa import AsyncKisaClient, KisaClient, KisaError, Link

from fakes import BASE, KEY, LINK_ID, link_json

IOS = "https://apps.apple.com/app/id1"
ANDROID = "https://play.google.com/store/apps/details?id=com.example"


class Recorder:
    def __init__(self) -> None:
        self.bodies: list[object] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.bodies.append(json.loads(request.content))
        return httpx.Response(200, json=link_json())


EXPECTED: list[object] = [
    {"url": "https://example.com/", "ios_url": IOS, "android_url": ANDROID},
    {"url": "https://example.com/"},
    {"ios_url": None},
    {"android_url": ANDROID},
]


def test_sync_client_sends_only_what_is_given() -> None:
    seen = Recorder()
    with KisaClient(BASE, KEY, transport=httpx.MockTransport(seen)) as kisa:
        made = kisa.create_link("https://example.com/", ios_url=IOS, android_url=ANDROID)
        kisa.create_link("https://example.com/")
        kisa.update_link(LINK_ID, ios_url=None)
        kisa.update_link(LINK_ID, android_url=ANDROID)
    assert seen.bodies == EXPECTED
    assert (made.link.ios_url, made.link.android_url) == (IOS, None)


def test_async_client_sends_only_what_is_given() -> None:
    seen = Recorder()

    async def run() -> None:
        async with AsyncKisaClient(BASE, KEY, transport=httpx.MockTransport(seen)) as kisa:
            await kisa.create_link("https://example.com/", ios_url=IOS, android_url=ANDROID)
            await kisa.create_link("https://example.com/")
            await kisa.update_link(LINK_ID, ios_url=None)
            await kisa.update_link(LINK_ID, android_url=ANDROID)

    asyncio.run(run())
    assert seen.bodies == EXPECTED


def test_an_older_worker_reads_as_none() -> None:
    body = link_json()
    del body["ios_url"], body["android_url"]
    link = Link.from_json(body)
    assert link.ios_url is None
    assert link.android_url is None


def test_a_wrong_type_is_refused() -> None:
    with pytest.raises(KisaError):
        Link.from_json(link_json(ios_url=7))
