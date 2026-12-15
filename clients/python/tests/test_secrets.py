"""The API key must never show up in errors, reprs or the locals of the client's own frames."""

from __future__ import annotations

import os
import types
from collections.abc import Callable, Iterator

import httpx
import pytest

import kisa
from kisa import AsyncKisaClient, KisaClient, KisaError

from fakes import BASE, KEY, SECRET, Recorder, make_async_client, make_client, problem_response

PACKAGE_DIR = os.path.dirname(os.path.abspath(kisa.__file__))
# Near-misses of the real key, which fail the format check and must not leak either.
NEAR_MISSES = [KEY + "\n", " " + KEY, KEY + "!"]


def assert_clean(text: str) -> None:
    assert KEY not in text
    assert SECRET not in text


def package_frames(tb: types.TracebackType | None) -> Iterator[types.FrameType]:
    while tb is not None:
        if os.path.abspath(tb.tb_frame.f_code.co_filename).startswith(PACKAGE_DIR):
            yield tb.tb_frame
        tb = tb.tb_next


def assert_locals_clean(exc: BaseException) -> None:
    """Checks every local of every kisa frame in the traceback, and in its causes."""
    seen = 0
    current: BaseException | None = exc
    while current is not None:
        for frame in package_frames(current.__traceback__):
            seen += 1
            for name, value in frame.f_locals.items():
                assert_clean(f"{name}={value!r}")
                assert_clean(str(value))
        current = current.__cause__ or current.__context__
    assert seen > 0, "expected at least one kisa frame in the traceback"


def test_the_client_repr_omits_the_key() -> None:
    client = make_client(Recorder())
    assert repr(client) == f"KisaClient(base_url='{BASE}')"
    assert_clean(repr(client))
    assert_clean(str(client))
    assert_clean(repr(vars(client)))
    client.close()


async def test_the_async_client_repr_omits_the_key() -> None:
    async with make_async_client(Recorder()) as client:
        assert_clean(repr(client))
        assert_clean(str(client))
        assert_clean(repr(vars(client)))


def test_the_key_is_sent_only_in_the_authorization_header() -> None:
    rec = Recorder(problem_response(401, "unauthorized", "A valid API key is required"))
    with make_client(rec) as client, pytest.raises(KisaError):
        client.me()
    assert_clean(str(rec.last.url))
    assert [name for name, value in rec.last.headers.items() if KEY in value] == ["authorization"]


@pytest.mark.parametrize("bad_key", NEAR_MISSES)
@pytest.mark.parametrize("client_class", [KisaClient, AsyncKisaClient])
def test_a_refused_key_leaks_nowhere(
    bad_key: str, client_class: type[KisaClient] | type[AsyncKisaClient]
) -> None:
    with pytest.raises(ValueError, match="not a Kısa app key") as info:
        client_class(BASE, bad_key)
    assert_clean(str(info.value))
    assert_clean(repr(info.value))
    assert_locals_clean(info.value)


@pytest.mark.parametrize(
    "answer",
    [
        problem_response(401, "unauthorized", "A valid API key is required"),
        problem_response(403, "app_suspended", "This app is suspended"),
        httpx.Response(502, content=b"Bad gateway"),
        httpx.Response(200, content=b"{}"),
        httpx.ConnectError("Connection refused"),
        httpx.ReadTimeout("timed out"),
    ],
    ids=["unauthorized", "suspended", "502", "invalid-body", "network", "timeout"],
)
def test_errors_never_contain_the_key(answer: httpx.Response | Exception) -> None:
    rec = Recorder(answer)
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link("lnk_a2b3c4d5e6f7")
    err = info.value
    assert_clean(str(err))
    assert_clean(repr(err))
    assert_clean(repr(err.problem))
    assert_locals_clean(err)


# Made afresh for each test: a response that one client has read can't be read again.
ECHOES: dict[str, Callable[[], httpx.Response | Exception]] = {
    "problem": lambda: problem_response(
        400, "invalid_request", f"Bad header: Bearer {KEY}", title=f"No {SECRET}"
    ),
    "other-json": lambda: httpx.Response(502, json={"echo": [KEY, {SECRET: "x"}]}),
    "network": lambda: httpx.ConnectError(f"proxy refused Authorization: Bearer {KEY}"),
    "timeout": lambda: httpx.ReadTimeout(f"timed out sending {SECRET}"),
}


def assert_error_clean(err: KisaError) -> None:
    assert_clean(str(err))
    assert_clean(repr(err))
    assert_clean(err.title)
    assert_clean(err.detail)
    assert_clean(repr(err.problem))
    assert_clean(repr(err.args))
    # httpx's exception isn't kept as the cause or context: its request holds the key.
    assert err.__cause__ is None
    assert err.__context__ is None
    assert_locals_clean(err)


@pytest.mark.parametrize("echo", ECHOES)
def test_a_key_echoed_back_is_removed_from_the_error(echo: str) -> None:
    rec = Recorder(ECHOES[echo]())
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.get_link("lnk_a2b3c4d5e6f7")
    assert_error_clean(info.value)


@pytest.mark.parametrize("echo", ECHOES)
async def test_a_key_echoed_back_is_removed_from_the_async_error(echo: str) -> None:
    rec = Recorder(ECHOES[echo]())
    async with make_async_client(rec) as client:
        with pytest.raises(KisaError) as info:
            await client.get_link("lnk_a2b3c4d5e6f7")
    assert_error_clean(info.value)


BAD_USER_AGENTS = ["caf\u00e9/1.0", "app/1\r\nX-Evil: 1", "tab\there", "   ", ""]


@pytest.mark.parametrize("user_agent", BAD_USER_AGENTS)
@pytest.mark.parametrize("make", [KisaClient, AsyncKisaClient])
def test_a_bad_user_agent_is_refused_before_the_key_is_used(user_agent: str, make: type) -> None:
    with pytest.raises(ValueError, match="user_agent") as info:
        make(BASE, KEY, user_agent=user_agent)
    assert_clean(str(info.value))
    assert_locals_clean(info.value)


def test_a_user_agent_that_is_not_a_string_is_refused() -> None:
    with pytest.raises(TypeError, match="user_agent"):
        KisaClient(BASE, KEY, user_agent=b"bytes/1.0")  # type: ignore[arg-type]


def test_the_rest_of_an_echoing_problem_is_kept() -> None:
    rec = Recorder(problem_response(400, "invalid_request", f"Bad header: Bearer {KEY}"))
    with make_client(rec) as client, pytest.raises(KisaError) as info:
        client.me()
    assert info.value.code == "invalid_request"
    assert info.value.detail == "Bad header: Bearer kisa_abcdefghijkl_[redacted]"


async def test_async_errors_never_contain_the_key() -> None:
    rec = Recorder(httpx.ConnectError("Connection refused"))
    async with make_async_client(rec) as client:
        with pytest.raises(KisaError) as info:
            await client.me()
    assert_clean(str(info.value))
    assert_locals_clean(info.value)
