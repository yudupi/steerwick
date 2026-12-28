"""Synchronous client for a local Codex Headless installation."""

from . import schema as schema
from .client import CodexClient, CodexError, EventCursorExpiredError
from .schema import VERSION as __version__

__all__ = ["CodexClient", "CodexError", "EventCursorExpiredError", "schema", "__version__"]
