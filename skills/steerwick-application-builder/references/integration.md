# Integration recipes for Steerwick v1.10.0

Use the installed server's contract for exact payloads. The pinned [OpenAPI](https://github.com/yudupi/steerwick/blob/v1.10.0/openapi.json), [developer guide](https://github.com/yudupi/steerwick/blob/v1.10.0/docs/developer-guide.md) and [conversation guide](https://github.com/yudupi/steerwick/blob/v1.10.0/docs/conversations.md) document the baseline. Install the matching Python wheel or npm tarball from the [release](https://github.com/yudupi/steerwick/releases/tag/v1.10.0) after verifying its checksum.

## One action

Both examples call the access endpoint first and require `discovery:read,runs:create,runs:read`. Ephemeral runs can still produce metadata logs.

For a desktop utility, import `SteerwickClient` from the Python distribution `steerwick-client`. Run synchronous SDK work outside the UI thread. This helper expects an application-generated UUID and a local model. It starts real work only when called.

```python
import os
from steerwick import SteerwickClient

def summarize(text, key):
    client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
    access = client.get_access()
    if access["owner"] or not {"runs:create", "runs:read"}.issubset(access["scopes"]):
        raise PermissionError("Use a dedicated app credential with create and read grants")
    started = client.start_run(
        {"provider": "ollama", "sandbox": "read-only",
         "prompt": "Summarize the following in two bullets.\n" + text},
        idempotency_key=key,
    )
    return started["id"]
```

Save the returned ID, then call `client.wait(run_id, timeout=180)` on a client using the same credential. Treat a wait timeout as an incomplete observation. Check `status` and `pendingRequests` before displaying `output`. Polling requires `runs:read`. Without it, an accepted start returns a receipt even if completed. Add `discovery:read` for access and model discovery.

For a trusted Node backend use the TypeScript SDK. Pass the credential from server-side configuration and keep the task definition server-side.

```ts
import { SteerwickClient } from 'steerwick-client'

export async function classify(token: string, text: string, key: string) {
  if (!token) throw new Error('Missing app credential')
  const client = new SteerwickClient({token})
  const access = await client.getAccess()
  if (access.owner || !access.scopes.includes('runs:create') || !access.scopes.includes('runs:read')) {
    throw new Error('Check app grants')
  }
  const job = await client.startRun(
    {provider: 'ollama', sandbox: 'read-only', prompt: 'Classify this note by topic.\n' + text},
    {}, {idempotencyKey: key}
  )
  return job.id
}
```

For structured output supply `outputSchema`, check success, and consume `result`. Avoid combining it with plan mode. For files send multipart `prompt`, repeated `files` parts and optional JSON `options`. Only reusable upload handles require `uploads:write`. Discover enabled skill names and installed integration IDs for `skills` and `mentions`. Ollama disables connected app mentions and provider-hosted search. Offer `webSearch: "approved"` per turn on either provider only when `features.approvedWeb` is true. When `features.conversationWeb` is also true, offer a separate explicit opt-in to save `approvedWeb: true` via conversation creation or revision-checked PATCH. Offer revocation (`false`) and a one-message override (`webSearch: "disabled"`). Show `run.webSearch` and `run.webTools` or live `webTool` event metadata. Search attempt counts describe tool activity only. The model receives the actual results, and any social sentiment summary needs verified original posts. Only Ollama accepts `contextWindow`, in tokens up to the selected model's maximum.

## Managed conversation

Use the same app credential for the life of each conversation. A conversational app that checks grants and reads history typically needs `discovery:read,conversations:read,conversations:write,runs:create,runs:read`.

Use a trusted HTTP client with default base `http://127.0.0.1:8787`, `Authorization: Bearer <app-token>` and redirects disabled. Send JSON unless using multipart. The following sequence assumes explicit agreement to save native context. Metadata-only history omits visible message text. Codex may retain native messages and files. Offer `historyMode: "transcript"` separately if enabled.

| Request | Handle the response |
| --- | --- |
| `POST /v1/conversations` with `{"title":"Garden","provider":"ollama","persist":true,"historyMode":"metadata","sandbox":"read-only"}` | Store `id` and `revision`. This creates an empty conversation. |
| `POST /v1/conversations/{id}/messages` with `{"prompt":"I have two pots and four hours of morning sun.","expectedRevision":1}` | Substitute the actual revision. Store `runId` immediately. Each prompt creates one run on the same Codex thread. |
| `GET /v1/conversations/{id}/stream?runId={runId}&after=0` | Deduplicate by `(runId, seq)`. Handle `message.delta` provisionally and keep plan text separate. |
| `GET /v1/runs/{runId}` | Reconcile with the terminal answer once. Only `turnUsage` is per turn. `usage` may be cumulative. |
| `GET /v1/conversations/{id}` and `GET /v1/conversations/{id}/messages` | Resume `activeRunId` if present. Use the latest revision for the next idle prompt, such as “Which herbs should I plant?” Omit provider, workspace, persistence and thread IDs on messages. |

Python handles use `client.create_conversation(body)`, `client.get_conversation(id)`, `chat.start_message(body)`, `chat.stream(run_id)`, `chat.messages()` and `chat.refresh()`. TypeScript equivalents use camelCase. The SDK supplies the last observed revision on new sends, so refresh after streaming. Distinguish message cursors from stream offsets. Respect `contentAvailable`, `hasGaps` and `truncated` when rendering history.

## Live controls and recovery

- Pin steering to the active run with `POST /v1/conversations/{id}/steer` and `{"expectedRunId":"…","message":"Use basil."}`. This needs `conversations:read` and `runs:steer`. A late steer must stay an unsent draft. For a standalone run use `POST /v1/runs/{runId}/steer` with only `message`.
- To stop work call `POST /v1/runs/{runId}/cancel` with `runs:cancel`. Wait for terminal confirmation. Closing an observer leaves work running. Cancellation cannot undo side effects.
- For trusted human review require `STEERWICK_MANUAL_REQUESTS=1`, `requests:read,requests:respond` and per-turn `interaction: "manual"`. Get `/v1/runs/{runId}/requests`. Display supplied details and expiry. Post the user's explicit decision to `/v1/runs/{runId}/requests/{requestId}/respond` as `{"decision":"approve"}`, `{"decision":"decline"}` or `{"decision":"answer","answers":{"question-id":"response"}}`. Re-query pending requests. Never auto-approve or retry a decision.
- Allocate one `Idempotency-Key` for each create, send or standalone start. For an uncertain HTTP delivery reuse only the identical request, including files, credential and original revision. Conversation keys survive restarts for up to 24 hours. Standalone keys expire on restart. For `START_UNCERTAIN` or `needs_recovery` stop automatic retries and inspect state and external effects. On revision conflict refresh before asking the user to reconcile.
- Resume SSE at the last processed sequence on the same server. On HTTP 410 reload the run, pending requests if granted and retained history. On `REQUEST_RATE_LIMITED` respect `Retry-After`. Distinguish exhausted subscription quota from rate limiting or missing data. Treat quota as account-wide OpenAI usage and never infer a local model's remaining tokens from it.
- Deleting an idle chat requires `conversations:delete,runs:delete` and the latest `expectedRevision`. Deletion includes managed runs. Logs are a separate option. It cannot remove native threads, provider records, workspace changes or backups.
