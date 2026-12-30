# Steerwick for Python

A synchronous, typed Python 3.9+ client for a personal Steerwick server on the same computer. All routes and request and response types are generated from OpenAPI. The transport uses the Python standard library. The CLI manages its own ChatGPT login. This SDK only receives a local app token.

## Install

From the project root, run `python3 -m pip install ./python` in your virtual environment, or install the wheel from `release/`. The wheel has no runtime dependencies. For a local inference example, start the server and create an app token in a private terminal.

```sh
npm run up
npm run --silent token create notes discovery:read,runs:create,runs:read,runs:steer,runs:cancel
```

Supply only the returned token value via the trusted backend environment variable `STEERWICK_TOKEN`. A separate display credential can be created with `npm run --silent token create dashboard quota:read,monitor:read`. Never supply a ChatGPT credential or OpenAI API key.

## Run responses

`start_run`, `start_run_with_files`, `steer_run`, `cancel_run` and `respond_to_request` return `schema.RunResponse`. With `runs:read` the app gets a full `schema.Run`. Otherwise a successful operation returns a `schema.RunReceipt` with only `id`, `provider`, `status`, `startedAt` and optional `finishedAt`, even after a wait or retry. Check `"threadId" in response` before reading full run fields. Give `client.run()` both `runs:create` and `runs:read`. With create-only access use `start_run` because the polling helper would receive HTTP 403 after starting work.

## Discover and run

```python
import os
import uuid
from steerwick import SteerwickClient, schema

client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
models = client.list_models("ollama")
model = next(m for m in models if m["selectable"])
request: schema.Start = {
    "provider": "ollama",
    "model": model["id"],
    "prompt": "Summarize these notes as a checklist.",
    "executionTimeoutSeconds": 180,
}
key = str(uuid.uuid4())
started = client.start_run_with_files(
    request, [("notes.md", b"Confirm the venue. Order lunch.")],
    idempotency_key=key,
)
for event in client.stream_events(started["id"]):
    if event["type"] == "message.delta":
        print(event["text"], end="", flush=True)
result = client.get_run(started["id"])
print(result["status"], result.get("turnUsage"))
```

Use a path such as `"examples/notes/sample.md"` in the files list to read a file from disk. Each file can also be a plain name and bytes pair. A direct multipart run only requires `runs:create`. Use `upload_file` and `delete_upload` with `uploads:write` to reuse handles.

For an OpenAI run, explicitly choose `"provider": "openai"` and an available model from `list_models("openai")`. This uses your CLI-managed ChatGPT plan and can send content to OpenAI. New runs default to OpenAI. Specify Ollama for local inference.

## App permissions and run overrides

Use `client.get_access()` with `discovery:read` to inspect the caller’s workspace, scope list and effective sandbox without contacting a provider. Use `runs:create` and `runs:read` for the workflow below. The example assumes an existing `drafts` folder under the app workspace.

```python
access = client.get_access()
print(access["workspace"], access["sandbox"], access["scopes"])

review: schema.Start = {
    "provider": "ollama",
    "workspace": "drafts",
    "sandbox": "read-only",
    "prompt": "Check the Markdown drafts for missing headings."
}
result = client.run(review)
print(result["status"], result["workspace"], result["sandbox"])

if access["sandbox"] == "workspace-write":
    started = client.start_run_with_files(
        {"provider": "ollama", "workspace": "drafts", "sandbox": "workspace-write",
         "prompt": "Create outline.md from the attachment if the file does not exist."},
        [("notes.txt", b"Choose a venue. Send invitations.")],
    )
    print(client.wait(started["id"])["status"])
```

Both JSON and multipart starts use `schema.Start`. Set `workspace` to a permitted absolute path or relative child. Omit it for the app root. App tokens default to `read-only`. Writes require `STEERWICK_SANDBOX=workspace-write` on the server and `--sandbox workspace-write` on the token. A saved thread keeps its folder and cannot gain write access after a read-only turn. Catch `SteerwickError` and inspect `exc.code` for `WORKSPACE_DENIED`, `SANDBOX_DENIED` or `WORKSPACE_CONFLICT`. See the [developer guide](../docs/developer-guide.md#configure-two-applications).

## Conversation and review

[Build a multi-turn chat with OpenAI or Ollama](https://github.com/yudupi/steerwick/blob/main/docs/multi-turn.md#python-sdk). The example saves the latest run ID for each follow-up so Codex can resume the thread without your app resending the transcript.

```python
saved = client.run({"provider": "ollama", "prompt": "Suggest a title for a garden journal.", "persist": True})
if saved["status"] == "completed":
    follow_up = client.run({"previousRunId": saved["id"], "prompt": "Shorten that title."})
    print(follow_up.get("output"))
```

- Use `start_run(body, wait_seconds=5, idempotency_key=key)` to receive an ID. Reuse the same key and identical input for submission retries within 24 hours in the same server process. The client never retries a mutation automatically. Inspect `list_runs()` before resubmitting after a restart or uncertain outcome.
- `wait(id, timeout=120)` stops at a pending request or terminal status. `run(body)` starts and waits. A polling timeout leaves the turn active. The separate constructor `timeout` is a socket inactivity limit. Use `executionTimeoutSeconds` for the server deadline.
- Use `steer_run(id, message)` or `cancel_run(id)` on an active turn. For manual review, enable the server switch, use `interaction: "manual"` and grant `requests:read,requests:respond`. Inspect `list_requests(id)` and display the entire action to the user before calling `respond_to_request(id, request_id, {"decision": "decline"})` or sending an explicitly authorized decision. Unanswered requests expire.
- `list_events(id, after=seq)` pages through activity. `stream_events(id, after=seq, max_retries=3)` resumes from the last complete event after transient failures. A 410 raises `EventCursorExpiredError` with `after`. Check the current run and account for the replay gap. Other HTTP errors raise `SteerwickError` with `status`, `code` and `retry_after_seconds`. Socket failures can raise standard transport exceptions.
- `delete_run(id, delete_log=True)` removes a finished adapter record and its log with `runs:delete`. Codex retains its own conversation storage separately.

## Monitor

```python
from contextlib import closing

# Use a client initialized with monitor:read and quota:read.
print(client.get_monitor()["providers"])
print(client.get_quota_history(limit=10)["samples"])
with closing(client.stream_quota()) as events:
    for event in events:
        if event["type"] == "quota.snapshot":
            print(event["quota"]["fiveHour"])
            break
```

`get_monitor()` returns process-wide activity totals across apps and starts no inference. `get_quota(refresh=True)` requests a fresh subscription reading. Reconnect quota streams explicitly after closure. Only the owner can call `delete_quota_history()`. Discovery includes `get_capabilities()`, `get_session()`, `list_providers()`, `list_models()`, `list_skills()` and `list_integrations()`. Use only `list_models("ollama")` for local model discovery without a ChatGPT check.

See the server's `/docs` for parameter names and required scopes. Python method arguments use snake case. JSON dictionary keys retain the API's original spelling.
