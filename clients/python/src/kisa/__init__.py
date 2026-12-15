"""A typed Python client for the Kısa URL shortener API (v1)."""

from ._version import __version__
from .async_client import AsyncKisaClient
from .client import KisaClient
from .errors import CLIENT_ERROR_CODES, ERROR_CODES, ClientErrorCode, ErrorCode, KisaError
from .models import (
    UNSET,
    App,
    BatchResult,
    Bucket,
    CreateLinkInput,
    CreateResult,
    DailyVisits,
    Key,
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

__all__ = [
    "CLIENT_ERROR_CODES",
    "ERROR_CODES",
    "UNSET",
    "App",
    "AsyncKisaClient",
    "BatchResult",
    "Bucket",
    "ClientErrorCode",
    "CreateLinkInput",
    "CreateResult",
    "DailyVisits",
    "ErrorCode",
    "Key",
    "KisaClient",
    "KisaError",
    "Link",
    "LinkPage",
    "Me",
    "RewriteResult",
    "RewriteSummary",
    "SkippedLink",
    "Stats",
    "StatsOff",
    "Unset",
    "__version__",
]
