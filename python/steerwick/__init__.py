"""Synchronous client for a local Steerwick installation."""

from . import schema as schema
from .client import SteerwickClient, SteerwickError, EventCursorExpiredError
from .schema import VERSION as __version__

CodexClient = SteerwickClient
CodexError = SteerwickError

__all__ = ["CodexClient", "CodexError", "SteerwickClient", "SteerwickError", "EventCursorExpiredError", "schema", "__version__"]
