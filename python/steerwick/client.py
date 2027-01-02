"""Transport and convenience methods. All route templates come from OpenAPI."""

from __future__ import annotations

import http.client
import json
import math
import re
import secrets
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Mapping, Optional, Sequence, Tuple, Union
from urllib.parse import urlencode, urlsplit

from . import schema as api

File = Union[str, Path, Tuple[str, bytes]]
_MAX_UPLOAD = 8 * 1024 * 1024


class SteerwickError(Exception):
    def __init__(self, status: int, message: str, code: Optional[str] = None,
                 retry_after_seconds: Optional[int] = None):
        self.status = status
        self.code = code
        self.retry_after_seconds = retry_after_seconds
        super().__init__(message)


class EventCursorExpiredError(SteerwickError):
    def __init__(self, error: SteerwickError, after: int):
        self.after = after
        super().__init__(410, str(error), error.code)


def _json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8")


def _submission_key(key: Optional[str]) -> str:
    return secrets.token_urlsafe(24) if key is None else key


def _with_files(body: Mapping[str, Any], files: Sequence[File]) -> tuple[bytes, str]:
    options = {k: v for k, v in body.items() if k != "prompt"}
    fields = {"prompt": body["prompt"], "options": _json(options).decode()}
    return _multipart(fields, "files", files)


def _multipart(fields: Mapping[str, str], key: str, files: Sequence[File]) -> tuple[bytes, str]:
    if isinstance(files, (str, bytes)) or not 1 <= len(files) <= 10:
        raise ValueError("Supply a sequence of one to ten files.")
    boundary = secrets.token_hex(24)
    chunks = []
    remaining = _MAX_UPLOAD
    for field, value in fields.items():
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode())
    for item in files:
        if isinstance(item, tuple):
            name, content = item
        else:
            path = Path(item)
            name = path.name
            with path.open("rb") as handle:
                content = handle.read(remaining + 1)
        if not name or re.search(r'["/\\\x00-\x1f\x7f]', name):
            raise ValueError("Expected a plain filename.")
        if not isinstance(content, bytes) or not 0 < len(content) <= remaining:
            raise ValueError("Use nonempty files totaling at most 8 MiB.")
        remaining -= len(content)
        chunks.extend([
            (f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; filename="{name}"'
             '\r\nContent-Type: application/octet-stream\r\n\r\n').encode(),
            content, b'\r\n',
        ])
    chunks.append(f'--{boundary}--\r\n'.encode())
    return b''.join(chunks), 'multipart/form-data; boundary=' + boundary


def _events(response: http.client.HTTPResponse) -> Iterator[Any]:
    lines: list[str] = []
    for raw in response:
        line = raw.decode('utf-8').rstrip('\r\n')
        if not line and lines:
            yield json.loads('\n'.join(lines))
            lines.clear()
        elif line.startswith('data:'):
            lines.append(line[5:].lstrip(' '))
    # Ignore an incomplete frame. Run stream recovery will replay from the last
    # completely parsed sequence, never from an unconfirmed SSE id.


class SteerwickClient:
    """One token, one local installation. timeout is a socket inactivity limit."""

    def __init__(self, token: str, base_url: str = "http://127.0.0.1:8787", *, timeout: float = 180):
        url = urlsplit(base_url)
        if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "localhost"}
                or url.username is not None or url.path not in ("", "/")
                or url.query or url.fragment or url.port == 0):
            raise ValueError("Expected a loopback HTTP origin.")
        if not token or not re.fullmatch(r'[!-~]+', token.strip()):
            raise ValueError("Supply a local bearer token.")
        if timeout <= 0 or not math.isfinite(timeout):
            raise ValueError("Use a positive finite timeout.")
        self._port = url.port or 80
        self._token = token.strip()
        self._timeout = timeout

    @contextmanager
    def _open(self, operation: str, *, id: Optional[str] = None, request_id: Optional[str] = None,
              query: Optional[Mapping[str, Any]] = None, body: Any = None,
              multipart: Optional[tuple[bytes, str]] = None, key: Optional[str] = None,
              stream: bool = False) -> Iterator[http.client.HTTPResponse]:
        method, path = api.OPERATIONS[operation]
        for field, value in (("id", id), ("requestId", request_id)):
            if '{' + field + '}' in path:
                if not value or not re.fullmatch(r'[a-zA-Z0-9_-]+', value):
                    raise ValueError("Invalid path identifier.")
                path = path.replace('{' + field + '}', value)
        params = {k: str(v).lower() if isinstance(v, bool) else v
                  for k, v in (query or {}).items() if v is not None}
        if params:
            path += "?" + urlencode(params)
        headers = {"Accept": "text/event-stream" if stream else "application/json"}
        if operation != 'health':
            headers["Authorization"] = "Bearer " + self._token
        if key is not None:
            if not re.fullmatch(r'[A-Za-z0-9._:-]{1,128}', key):
                raise ValueError("Invalid idempotency key.")
            headers["Idempotency-Key"] = key
        data = None
        if multipart:
            data, headers["Content-Type"] = multipart
        elif body is not None:
            headers["Content-Type"] = "application/json"
            data = _json(body)
        # Direct socket even when the caller's environment has HTTP_PROXY set.
        connection = http.client.HTTPConnection("127.0.0.1", self._port, timeout=self._timeout)
        try:
            connection.request(method, path, body=data, headers=headers)
            with connection.getresponse() as response:
                if not 200 <= response.status < 300:
                    try:
                        details = json.loads(response.read(65536))
                    except (ValueError, OSError, http.client.HTTPException):
                        # Preserve an already received failure status and Retry-After
                        # even if the server closed while returning the error body.
                        details = {}
                    if not isinstance(details, dict):
                        details = {}
                    delay = str(details.get("retryAfterSeconds", response.getheader("Retry-After")))
                    raise SteerwickError(response.status, details.get("error") or response.reason,
                                     details.get("code"), int(delay) if delay.isdecimal() else None)
                if stream and response.headers.get_content_type() != "text/event-stream":
                    raise SteerwickError(response.status, "Expected an event stream.", "INVALID_STREAM")
                yield response
        finally:
            connection.close()

    def _call(self, operation: str, **kwargs: Any) -> Any:
        with self._open(operation, **kwargs) as response:
            return json.load(response)

    def health(self) -> api.Health:
        return self._call("health")

    def get_access(self) -> api.Access:
        """Return this credential's effective policy without contacting a provider."""
        return self._call("getAccess")

    def get_monitor(self) -> api.Monitor:
        return self._call("getMonitor")

    def get_capabilities(self) -> api.Capabilities:
        return self._call("getCapabilities")

    def get_session(self) -> api.Session:
        return self._call("getSession")

    def list_providers(self) -> list[api.Provider]:
        return self._call("listProviders")["providers"]

    def list_models(self, provider: str = "openai", *, include_hidden: bool = False) -> list[api.Model]:
        return self._call("listModels", query={"provider": provider, "includeHidden": include_hidden})["models"]

    def list_skills(self) -> list[api.Skill]:
        return self._call("listSkills")["skills"]

    def list_integrations(self) -> list[api.Integration]:
        return self._call("listIntegrations")["integrations"]

    def get_quota(self, *, refresh: bool = False, provider: str = "openai") -> api.Quota:
        return self._call("getQuota", query={"refresh": refresh, "provider": provider})

    def get_quota_history(self, *, limit: int = 100, before: Optional[int] = None,
                          provider: str = "openai") -> api.QuotaHistory:
        return self._call("getQuotaHistory", query={"limit": limit, "before": before, "provider": provider})

    def delete_quota_history(self) -> api.Deleted:
        return self._call("deleteQuotaHistory")

    def stream_quota(self, provider: str = "openai") -> Iterator[api.QuotaEvent]:
        with self._open("streamQuota", stream=True, query={"provider": provider}) as response:
            yield from _events(response)

    def upload_file(self, file: File) -> api.Upload:
        return self._call("uploadFile", multipart=_multipart({}, "file", [file]))

    def delete_upload(self, upload_id: str) -> api.Deleted:
        return self._call("deleteUpload", id=upload_id)

    def create_conversation(self, body: api.CreateConversation, *,
                            idempotency_key: Optional[str] = None) -> ConversationHandle:
        info = self._call("createConversation", body=body, key=_submission_key(idempotency_key))
        return ConversationHandle(self, info)

    def get_conversation(self, conversation_id: str) -> ConversationHandle:
        return ConversationHandle(self, self._call("getConversation", id=conversation_id))

    def list_conversations(self, *, cursor: Optional[str] = None, limit: int = 30,
                           provider: Optional[str] = None) -> api.Conversations:
        return self._call("listConversations", query={"cursor": cursor, "limit": limit, "provider": provider})

    def update_conversation(self, conversation_id: str, body: api.UpdateConversation) -> api.Conversation:
        return self._call("updateConversation", id=conversation_id, body=body)

    def delete_conversation(self, conversation_id: str, *, expected_revision: int,
                            delete_logs: bool = False) -> api.ConversationDeletion:
        return self._call("deleteConversation", id=conversation_id,
                          query={"expectedRevision": expected_revision, "deleteLogs": delete_logs})

    def start_message(self, conversation_id: str, body: api.SendMessage, *,
                      files: Optional[Sequence[File]] = None, wait_seconds: int = 0,
                      idempotency_key: Optional[str] = None) -> api.MessageResponse:
        return self._call("sendMessage", id=conversation_id, query={"waitSeconds": wait_seconds},
                          key=_submission_key(idempotency_key), body=body,
                          multipart=_with_files(body, files) if files is not None else None)

    def list_messages(self, conversation_id: str, *, older: Optional[str] = None,
                      newer: Optional[str] = None, limit: int = 30) -> api.Messages:
        return self._call("listMessages", id=conversation_id,
                          query={"older": older, "newer": newer, "limit": limit})

    def steer_conversation(self, conversation_id: str, expected_run_id: str,
                           message: Union[str, api.Steering]) -> api.SteerResponse:
        body = {"message": message} if isinstance(message, str) else message
        return self._call("steerConversation", id=conversation_id,
                          body={**body, "expectedRunId": expected_run_id})

    def stream_conversation(self, conversation_id: str, run_id: str, *, after: int = 0,
                            max_retries: int = 3) -> Iterator[api.Activity]:
        return self._watch_run(run_id, after, max_retries, conversation_id)

    def start_run(self, body: api.Start, *, wait_seconds: int = 0,
                  idempotency_key: Optional[str] = None) -> api.RunResponse:
        """Return a run or, without runs:read, a status receipt even after waiting."""
        return self._call("startRun", body=body, query={"waitSeconds": wait_seconds}, key=idempotency_key)

    def start_run_with_files(self, body: api.Start, files: Sequence[File], *, wait_seconds: int = 0,
                             idempotency_key: Optional[str] = None) -> api.RunResponse:
        return self._call("startRun", multipart=_with_files(body, files),
                          query={"waitSeconds": wait_seconds}, key=idempotency_key)

    def list_runs(self) -> list[api.Run]:
        return self._call("listRuns")["runs"]

    def get_run_activity(self, run_id: str) -> api.RunActivity:
        return self._call("getRunActivity", id=run_id)

    def get_run(self, run_id: str) -> api.Run:
        return self._call("getRun", id=run_id)

    def delete_run(self, run_id: str, *, delete_log: bool = False) -> api.Deleted:
        return self._call("deleteRun", id=run_id, query={"deleteLog": delete_log})

    def steer_run(self, run_id: str, message: Union[str, api.Steering]) -> api.RunResponse:
        body = {"message": message} if isinstance(message, str) else message
        return self._call("steerRun", id=run_id, body=body)

    def cancel_run(self, run_id: str) -> api.RunResponse:
        return self._call("cancelRun", id=run_id)

    def list_requests(self, run_id: str) -> list[api.PendingRequest]:
        return self._call("listRequests", id=run_id)["requests"]

    def respond_to_request(self, run_id: str, request_id: str, decision: api.Decision) -> api.RunResponse:
        return self._call("respondToRequest", id=run_id, request_id=request_id, body=decision)

    def list_events(self, run_id: str, *, after: int = 0, limit: int = 100) -> api.Events:
        return self._call("listEvents", id=run_id, query={"after": after, "limit": limit})

    def stream_events(self, run_id: str, *, after: int = 0, max_retries: int = 3) -> Iterator[api.Activity]:
        return self._watch_run(run_id, after, max_retries)

    def _watch_run(self, run_id: str, after: int, max_retries: int,
                   conversation_id: Optional[str] = None) -> Iterator[api.Activity]:
        if not isinstance(max_retries, int) or not 0 <= max_retries <= 10:
            raise ValueError("max_retries must be between 0 and 10.")
        operation = "streamEvents" if conversation_id is None else "streamConversation"
        resource = run_id if conversation_id is None else conversation_id
        cursor = after
        for attempt in range(max_retries + 1):
            delay = min(0.25 * 2**attempt, 4.0)
            try:
                query = {"after": cursor, "runId": run_id if conversation_id is not None else None}
                with self._open(operation, id=resource, query=query, stream=True) as response:
                    for event in _events(response):
                        if event.get("runId") != run_id:
                            raise SteerwickError(200, "Unexpected run in event stream.", "EVENT_RUN_MISMATCH")
                        if event["seq"] <= cursor:
                            continue
                        if event["seq"] != cursor + 1:
                            raise SteerwickError(200, "Missing event sequence.", "EVENT_GAP")
                        cursor = event["seq"]
                        yield event
                        if event["type"] in {"run.completed", "run.failed", "run.cancelled",
                                             "run.timed_out", "run.interrupted"}:
                            return
                state = self.get_run(run_id)
                if state.get("finishedAt") and state["lastEventId"] == cursor:
                    return
                raise ConnectionError("Stream ended before turn completion.")
            except SteerwickError as error:
                if error.status == 410:
                    raise EventCursorExpiredError(error, cursor) from error
                if (attempt == max_retries or error.status not in {429, 502, 503, 504}
                        or (error.retry_after_seconds or 0) > 5):
                    raise
                delay = max(delay, error.retry_after_seconds or 0)
            except (OSError, http.client.HTTPException):
                if attempt == max_retries:
                    raise
            time.sleep(delay)

    def wait(self, run_id: str, *, timeout: float = 3600, interval: float = 0.5) -> api.Run:
        """Stop polling at a pending question, terminal status or timeout. Never cancel implicitly."""
        if not all(math.isfinite(v) and v > 0 for v in (timeout, interval)):
            raise ValueError("Use a positive finite timeout and polling interval.")
        end = time.monotonic() + timeout
        while True:
            state = self.get_run(run_id)
            if state.get("finishedAt") or state.get("pendingRequests"):
                return state
            remaining = end - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Polling timed out. The run may still be active.")
            time.sleep(min(interval, remaining))

    def run(self, body: api.Start, *, timeout: float = 3600, idempotency_key: Optional[str] = None) -> api.Run:
        started = self.start_run(body, idempotency_key=idempotency_key)
        return self.wait(started["id"], timeout=timeout)


class ConversationHandle:
    """A stable chat ID and the last observed revision for optimistic writes."""

    def __init__(self, client: SteerwickClient, info: api.Conversation):
        self._client = client
        self.id = info["id"]
        self.info = info

    def refresh(self) -> api.Conversation:
        self.info = self._client.get_conversation(self.id).info
        return self.info

    def update(self, changes: api.ConversationChanges) -> api.Conversation:
        body: api.UpdateConversation = {**changes, "expectedRevision": self.info["revision"]}
        self.info = self._client.update_conversation(self.id, body)
        return self.info

    def delete(self, *, delete_logs: bool = False) -> api.ConversationDeletion:
        return self._client.delete_conversation(self.id, expected_revision=self.info["revision"],
                                                delete_logs=delete_logs)

    def start_message(self, message: Union[str, api.SendMessage], *,
                      files: Optional[Sequence[File]] = None, wait_seconds: int = 0,
                      idempotency_key: Optional[str] = None) -> api.MessageResponse:
        body: api.SendMessage = {"prompt": message} if isinstance(message, str) else message.copy()
        body.setdefault("expectedRevision", self.info["revision"])
        return self._client.start_message(self.id, body, files=files, wait_seconds=wait_seconds,
                                          idempotency_key=idempotency_key)

    def send(self, message: Union[str, api.SendMessage], *, timeout: float = 3600,
             files: Optional[Sequence[File]] = None, idempotency_key: Optional[str] = None) -> api.RunResponse:
        """Return on completion, a pending request or the wait deadline. Never cancel the run."""
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("Use a positive finite timeout.")
        started = self.start_message(message, files=files, idempotency_key=idempotency_key)
        run = started["run"]
        if "threadId" not in run:
            return run
        run_id = started["runId"]
        end = time.monotonic() + timeout
        while not run.get("finishedAt") and not run.get("pendingRequests"):
            remaining = end - time.monotonic()
            if remaining <= 0:
                return run
            time.sleep(min(0.5, remaining))
            run = self._client.get_run(run_id)
        if run.get("finishedAt"):
            try:
                current = self._client.get_conversation(self.id).info
            except SteerwickError as exc:
                # A submitter may read this run but lack conversation discovery.
                if exc.code == "INSUFFICIENT_SCOPE":
                    return run
                raise
            if current["latestRunId"] == run_id and current["revision"] > self.info["revision"]:
                self.info = current
        return run

    def steer(self, expected_run_id: str, message: Union[str, api.Steering]) -> api.SteerResponse:
        return self._client.steer_conversation(self.id, expected_run_id, message)

    def stream(self, run_id: str, *, after: int = 0, max_retries: int = 3) -> Iterator[api.Activity]:
        return self._client.stream_conversation(self.id, run_id, after=after, max_retries=max_retries)

    def messages(self, *, older: Optional[str] = None, newer: Optional[str] = None,
                 limit: int = 30) -> api.Messages:
        return self._client.list_messages(self.id, older=older, newer=newer, limit=limit)
