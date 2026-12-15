"""The single exception type the client raises for failed API calls."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final, Literal, get_args

if TYPE_CHECKING:
    from .models import Link

__all__ = [
    "CLIENT_ERROR_CODES",
    "ERROR_CODES",
    "ClientErrorCode",
    "ErrorCode",
    "KisaError",
]

ErrorCode = Literal[
    "invalid_request",
    "unauthorized",
    "forbidden",
    "host_not_allowed",
    "app_suspended",
    "not_found",
    "method_not_allowed",
    "slug_taken",
    "url_taken",
    "edit_conflict",
    "payload_too_large",
    "unsupported_media_type",
    "rate_limited",
    "internal",
    "unavailable",
]
"""The stable error codes the API sends in a problem's ``code`` (the spec's ``ErrorCode``)."""

ClientErrorCode = Literal["network", "timeout", "invalid_response"]
"""Codes the client sets itself, when there is no usable problem from the server."""

ERROR_CODES: Final[frozenset[str]] = frozenset(get_args(ErrorCode))
CLIENT_ERROR_CODES: Final[frozenset[str]] = frozenset(get_args(ClientErrorCode))


class KisaError(Exception):
    """A failed API call.

    Attributes:
        status: The HTTP status, or 0 when no response arrived (``network``,
            ``timeout``, or a malformed body that was never tied to a status).
        code: One of :data:`ErrorCode`, or ``network``, ``timeout`` or
            ``invalid_response``. A newer server may send a code this version
            doesn't know; it is passed through unchanged.
        title: The problem's title, or a short client-side summary.
        detail: The problem's detail, or a client-side explanation.
        retry_after: Seconds to wait, from ``Retry-After``, or None.
        link: For ``slug_taken``, the existing link when the server sent it
            (the limited view if it is sealed); otherwise None.
        problem: The raw problem details object, or None if there wasn't one.
    """

    status: int
    code: str
    title: str
    detail: str
    retry_after: int | None
    link: Link | None
    problem: dict[str, Any] | None

    def __init__(
        self,
        *,
        code: str,
        status: int = 0,
        title: str = "",
        detail: str = "",
        retry_after: int | None = None,
        link: Link | None = None,
        problem: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code, detail)
        self.status = status
        self.code = code
        self.title = title
        self.detail = detail
        self.retry_after = retry_after
        self.link = link
        self.problem = problem

    def __str__(self) -> str:
        return f"{self.status} {self.code}: {self.detail}"

    def __repr__(self) -> str:
        return (
            f"KisaError(status={self.status!r}, code={self.code!r}, "
            f"title={self.title!r}, detail={self.detail!r}, retry_after={self.retry_after!r})"
        )

    def __reduce__(self) -> tuple[Any, ...]:
        # Keyword-only arguments don't survive the default exception pickling.
        return (_restore, (self._state(),))

    def _state(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "status": self.status,
            "title": self.title,
            "detail": self.detail,
            "retry_after": self.retry_after,
            "link": self.link,
            "problem": self.problem,
        }

    def _with_status(self, status: int) -> KisaError:
        """A copy of this error with another HTTP status."""
        return KisaError(**{**self._state(), "status": status})


def _restore(state: dict[str, Any]) -> KisaError:
    return KisaError(**state)


def invalid_response(detail: str, *, status: int = 0, retry_after: int | None = None) -> KisaError:
    """An error for a response the client can't use. ``detail`` must never quote the body."""
    return KisaError(
        code="invalid_response",
        status=status,
        title="Invalid response",
        detail=detail,
        retry_after=retry_after,
    )
