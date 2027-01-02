# Build a chat with the Conversations API

[Setup](#setup) · [Swagger and REST](#swagger-and-rest) · [Python](#python) · [TypeScript](#typescript) · [Live controls](#steer-an-active-run) · [Recovery](#recover-a-lost-response) · [Privacy](#retention-and-deletion) · [Architecture](architecture.md#conversations-runs-and-threads)

Save **one conversation ID** per chat. Send each new prompt to that conversation. Steerwick starts a separate run, resumes the saved Codex thread and returns a run ID for live controls. This works with **OpenAI** through the user's eligible Codex login and **Ollama** with a local model. Your app never needs to resend the transcript.

Suppose you're building an expense tracker. In the first turn you ask for a design. While it's being generated, you ask for SQLite. Tomorrow you reopen the chat and ask for the schema. You want the model to remember the design, and you might also want to display it. These are two separate choices.

| What to save | How to choose | What happens after a restart |
| --- | --- | --- |
| A native Codex thread | Required `persist: true` when creating a conversation | The chat can continue while Steerwick's binding and Codex's thread remain available. Codex can retain prompts, attachments, tool activity and answers. |
| Metadata in Steerwick | Default `historyMode: "metadata"` | See chat titles, settings, message ordering and outcomes. Previous message text is unavailable in history. |
| A display transcript in Steerwick | Opt in with `historyMode: "transcript"` in addition to `persist: true` | Read retained prompt, steering and final reply text after a restart, subject to limits and authorization. |

For ephemeral work, submit a [standalone run](first-app.md) with persistence omitted. If your app already maintains the latest saved run ID, [continue using the Runs API](multi-turn.md). The two approaches coexist. One managed chat must always receive its next turn through its messages endpoint.

## Setup

[Start Steerwick](../README.md#quickstart) and choose the provider to try. Creating a chat starts no model turn. Sending a message, including each SDK walkthrough below, does. Use synthetic data first.

- **Ollama** — start Ollama and check `GET /v1/models?provider=ollama` for a selectable local model. A ChatGPT login is unnecessary. Tools may have their own network access.
- **OpenAI** — sign in using the global Codex CLI. Check `GET /v1/models?provider=openai`. Inputs can leave your computer and execution uses plan allowance. Choose a separate conversation to try each provider.

Issue a development credential once in a private terminal. The example includes discovery, steering, stop and cleanup. Store the returned `token` as `STEERWICK_TOKEN` in trusted local code. Keep it out of browser bundles and logs. Preserve the same credential across restarts. A replacement token with the same name owns different data.

```sh
npm run --silent token -- create expense-chat \
  conversations:read,conversations:write,conversations:delete,discovery:read,runs:create,runs:read,runs:steer,runs:cancel,runs:delete
```

For a smaller app, start with `conversations:read,conversations:write,runs:create,runs:read`. Use the [developer guide](developer-guide.md#choose-grants) to add privileges for specific controls. Each row below requires **all** listed grants.

| Operation | Required app grants |
| --- | --- |
| Create or edit settings | `conversations:write` |
| List chats or read settings | `conversations:read` |
| Send a new prompt, including direct multipart files | `conversations:write`, `runs:create` |
| Read message history or open a chat stream | `conversations:read`, `runs:read` |
| Steer through the chat | `conversations:read`, `runs:steer` |
| Delete the chat and linked runs | `conversations:delete`, `runs:delete` |
| Direct run controls | Existing run or request grant for that operation |

With `discovery:read`, inspect `GET /v1/access` for effective grants and sandbox limits. `GET /v1/capabilities` reports `features.conversations` and `features.transcripts` and can contact both providers. A server with transcripts enabled still needs each chat to opt in.

## Swagger and REST

Use [Swagger UI](http://127.0.0.1:8787/docs), choose **Authorize** and enter just the Steerwick token. All routes below use that credential. Supply a new **Idempotency-Key** for each creation or new message. A UUID is a good choice. Save it for exact retries.

### 1. Create the chat

In [POST /v1/conversations](http://127.0.0.1:8787/docs#/Conversations/createConversation), choose **Expense tracker · Ollama** or **Expense tracker · OpenAI** and click **Execute**. The examples opt in to transcript storage. Change `historyMode` to `metadata` if you prefer.

```json
{
  "title": "Expense tracker",
  "provider": "ollama",
  "persist": true,
  "historyMode": "transcript"
}
```

Expect HTTP **201**. Save the response's `id` as the conversation ID. A new conversation has `state: "empty"`, `revision: 1` and no active run. An omitted provider defaults to OpenAI. Model availability and provider access are checked on execution.

### 2. Send the first prompt

In [POST /v1/conversations/{id}/messages](http://127.0.0.1:8787/docs#/Conversations/sendMessage) enter the **conversation** ID, set `waitSeconds` to 30 and choose **1 · Design the app**. The optional `expectedRevision` below protects against changes made from another tab. Use the actual revision.

```json
{
  "prompt": "Design an expense tracker. Keep transactions local.",
  "expectedRevision": 1
}
```

| Response field | What to do with it |
| --- | --- |
| `conversationId` | Keep it across turns. |
| `messageId` | Match the accepted prompt to its history entry. |
| `runId` | Save immediately for polling, streaming, steering, review or cancellation. |
| `status` | Inspect the execution outcome. HTTP success alone does not imply generation succeeded. |
| `run` | With `runs:read`, inspect `run.output` on successful completion. Without that grant this field is a limited [run receipt](developer-guide.md#run-receipts), including on waits and retries. |

**202** acknowledges a submitted turn. Check its status, then poll `GET /v1/runs/{runId}` or connect to its stream if unfinished. **200** means the requested wait returned a terminal result. When polling a run directly, the answer is at the top level in `output`. Do not send a second prompt because an HTTP wait ended.

### 3. Continue on the same thread

Once the first run is `completed`, use the same conversation ID and choose **2 · Generate the schema**. Change the retry key. Do not send the old revision, old run ID or previous text.

```json
{
  "prompt": "Generate a SQLite schema for that design."
}
```

The conversation ID stays constant. The run and message IDs change. With full run access, compare `run.threadId` across responses and check that `run.turnId` changed. The [architecture diagrams](architecture.md#conversations-runs-and-threads) show why. Thread reuse does not guarantee perfect recall.

### 4. Attach a file

After that run completes, select **multipart/form-data** on the same endpoint. Put the prompt and files in separate fields. Use `options` for optional message settings. No upload ID is required. For curl, set `chat_id` to your conversation ID and run from the checkout with `STEERWICK_TOKEN` set.

```sh
base=http://127.0.0.1:8787
chat_id=REPLACE_WITH_CONVERSATION_ID
key=$(node -p 'crypto.randomUUID()')
steerwick_chat_curl() {
  printf 'Authorization: Bearer %s\n' "$STEERWICK_TOKEN" |
    curl --disable --noproxy '*' -H @- "$@"
}
steerwick_chat_curl -sS -H "Idempotency-Key: $key" \
  -F 'prompt=Could my design support importing notes in this format? Identify missing fields.' \
  -F 'files=@examples/notes/sample.md' \
  -F 'options={"executionTimeoutSeconds":180}' \
  "$base/v1/conversations/$chat_id/messages?waitSeconds=30"
```

Repeat `files` for multiple documents. The [existing input limits and supported file types](../README.md#reuse-a-file-across-requests) apply. Reusable upload IDs require `uploads:write` to create, belong to the same credential and expire independently of the conversation. JSON messages can include `attachments`, `skills` and supported `mentions`.

## Python

[Install the Python SDK](../python/README.md) and set `STEERWICK_TOKEN`. Try a three-turn test with a correction. The final answer should reflect the latest headcount and the original budget. Change `provider` at creation to try OpenAI.

```python
import os
from steerwick import SteerwickClient

client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
chat = client.create_conversation({
    "title": "Book club",
    "provider": "ollama",
    "persist": True,
    "historyMode": "transcript",
})
print("Conversation", chat.id)

for prompt in [
    "Juniper book club has six guests and $48 for snacks.",
    "Two more guests are coming. The total budget stays the same.",
    "What is the club name, final guest count and budget per person?",
]:
    run = chat.send(prompt)
    if run["status"] != "completed":
        raise RuntimeError((run["id"], run["status"]))
    print(run.get("output"))

reopened = client.get_conversation(chat.id)
for entry in reopened.messages()["messages"]:
    print(entry["role"], entry.get("text", "[text unavailable]"))
```

Expected facts are **Juniper, eight guests, $6 each**. `send` returns the run or receipt. For a UI, call `started = chat.start_message(prompt)` on a background thread, keep `started["runId"]` and iterate `chat.stream(started["runId"])`. Refresh with `chat.refresh()` after live work settles.

## TypeScript

[Install the TypeScript SDK](../sdk/README.md) in a trusted Node backend. This example sends a direct file, streams progress for the first turn and submits a follow-up. Set `provider` to `ollama` for local inference. Use a synthetic file for testing.

```ts
import { SteerwickClient } from 'steerwick-client'

const token = process.env.STEERWICK_TOKEN
if (!token) throw new Error('Set STEERWICK_TOKEN')
const client = new SteerwickClient({ token })
const chat = await client.createConversation({
  title: 'Expense tracker', provider: 'openai', persist: true, historyMode: 'transcript',
})
console.log('Conversation', chat.id)
const started = await chat.startMessage('List expenses in this sample and total them.', {
  files: [new File(['item,amount\ntrain,12\nlunch,8\n'], 'expenses.csv')],
})
console.log('Run', started.runId)
for await (const event of chat.stream(started.runId)) {
  if (event.type === 'message.delta' && event.text) process.stdout.write(event.text)
}
const result = await client.getRun(started.runId)
if (result.status !== 'completed') throw new Error(result.status)
await chat.refresh()
const followUp = await chat.send('If I add $5 for a ticket, what is the new total?')
if (followUp.status !== 'completed') throw new Error(followUp.status)
if ('threadId' in followUp) console.log(followUp.output)
```

Expected totals are **$20** and **$25**. For a UI, render streamed deltas provisionally and reconcile them with the final answer. Escape untrusted output. A terminal answer must not appear twice. The `'threadId' in followUp` check distinguishes a full run from a receipt.

## Steer an active run

Choose one steering route per instruction. Both deliver extra input to the same Codex turn. A new prompt always requests a **new** run. Sending while busy returns **409 CONVERSATION_BUSY**. Keep the draft and ask the user whether to steer or wait.

| User action | HTTP request |
| --- | --- |
| Redirect the active response | `POST /v1/conversations/{id}/steer` with `{"expectedRunId":"REPLACE_WITH_RUN_ID","message":"Use SQLite."}` |
| Redirect directly using the run ID | `POST /v1/runs/{runId}/steer` with `{"message":"Use SQLite."}` |
| Stop execution | `POST /v1/runs/{runId}/cancel` and wait for terminal status |
| Check for required input | `GET /v1/runs/{runId}/requests` |
| Respond to one request | `POST /v1/runs/{runId}/requests/{requestId}/respond` |

For a live test, submit a longer design request with `waitSeconds=0`. Immediately copy the returned `runId` into [the Swagger steering example](http://127.0.0.1:8787/docs#/Conversations/steerConversation). Python uses `chat.steer(run_id, "Use SQLite.")`. TypeScript uses `await chat.steer(runId, 'Use SQLite.')`.

- The chat route returns the accepted steering message ID and the same run ID. The direct route keeps its normal run response. Either route records the accepted user steer in chat history. Acceptance confirms delivery, not whether the model followed the instruction.
- If the turn finished first, a stale steer cannot jump to the next run. On **409 STALE_RUN**, refresh the chat and let the user decide whether to send a new prompt. Never automatically retry a steer, cancel or approval. At most four steering inputs can be pending on one run. On `429 STEER_CAPACITY_EXCEEDED`, keep the draft until earlier inputs settle. On `STEER_UNCERTAIN`, review the actual outcome before deciding what to do.
- A steer may add attachments, skills or supported mentions. It cannot switch the model, extend the deadline, change permissions or answer an approval. Select skills when starting each turn, or omit `skills` with [automatic selection](developer-guide.md#automatic-skill-selection) enabled. Use `"skills": []` to skip external skill grants on a particular turn.

### Review a request

The example token intentionally lacks review privileges. For a separate trusted test, issue a credential that also has `requests:read,requests:respond` and create a chat under that credential. Start the server with `STEERWICK_MANUAL_REQUESTS=1` and include `"interaction":"manual"` on the particular message. Review is off on every other turn unless explicitly requested.

When `pendingRequests` is positive, display the actual details returned by the run's requests endpoint. For a safe first test, send `{"decision":"decline"}` to the precise response URL. The run may continue afterward. Follow the [approval and question guide](../README.md#manual-review-and-questions) for other decisions. Expired requests cannot be approved. Cancellation cannot roll back actions already performed.

### Stream and reconnect

Use the curl helper above and the exact run ID. Swagger may buffer streaming responses.

```sh
run_id=REPLACE_WITH_RUN_ID
steerwick_chat_curl -sSN \
  "$base/v1/conversations/$chat_id/stream?runId=$run_id&after=0"
```

Save the last processed `seq` together with its run ID. Reconnect to that **same run** using `after` or `Last-Event-ID`. The header takes precedence. The stream ends when that run finishes. A new run starts with its own sequence. Message history cursors and event sequences are independent.

On a lost connection, inspect the run and pending requests. On HTTP 410 the replay buffer has expired. Refresh the run and message history. If no display text was retained, tell the user it is unavailable. Disconnecting a stream leaves the worker running. With multiple local server ports, use the instance that started the live work.

## Reopen a chat

1. Use the same token, server state, primary workspace and physical chat directory. Resume OpenAI work with the original verified Codex account. Ollama chats do not require a ChatGPT login.
2. Fetch `GET /v1/conversations/{id}`, `client.get_conversation(id)` or `await client.getConversation(id)`. Inspect `state`, `activeRunId`, `latestStatus`, `canSend` and `revision`. If a run is active, reconnect to it. After failure, cancellation or interruption, inspect the outcome and any file changes before deciding what to send.
3. Read `GET /v1/conversations/{id}/messages`. Look at each entry's `kind` (`prompt`, `steer`, `reply`), `runId` and `status`. Render `text` only with `contentAvailable: true`. Show `truncated: true` and `hasGaps` honestly. Missing text never implies an empty native thread.
4. Send only the new prompt when the chat is ready. Native context can change or compact. Never infer perfect memory from a stored transcript. If the saved thread itself is lost, the transcript cannot recreate it.

### Pagination

- `GET /v1/conversations?provider=ollama&limit=10` returns recent chats first. Pass `nextCursor` as `cursor` with the same filter. A null cursor ends the list. Activity and renames can move entries between pages. Refresh the first page after changes and deduplicate by chat ID.
- Message history opens on the latest page in chronological order. Pass `olderCursor` as `older` to prepend older entries or `newerCursor` as `newer` to fetch subsequent entries. Use one direction per request. An empty new page means no new messages yet. Deduplicate by message ID. Refresh existing rows for status changes.
- Pages default to 30 entries with a maximum of 100. Keep cursors opaque and scoped to the original app, query and chat. Use the first retained entry's sequence and `hasGaps` to indicate expired history.

### Change settings

For [PATCH /v1/conversations/{id}](http://127.0.0.1:8787/docs#/Conversations/updateConversation), copy the latest revision into the body. This example assumes the server returned revision 3.

```json
{"expectedRevision":3,"title":"Offline expense tracker","effort":null}
```

A revision is a version of chat state. It can advance several times during one turn. Never calculate the next revision yourself. On **409 REVISION_CONFLICT**, fetch current settings and review the other change before retrying. SDK handles use the last observed revision. Call `refresh()` after streaming, steering or cancelling and before editing stale state.

| Setting | Effect |
| --- | --- |
| Provider and workspace | Fixed at creation. Select a different provider or directory by creating another chat. |
| Model and effort | Select an exact model ID and supported effort from discovery. If no model is pinned, the first selected model becomes the default. Override per message or PATCH future defaults. Clear a custom effort with `null`. Check `actualModel` when Codex reports a reroute. |
| Ollama context | A chat-level `contextWindow` applies to each turn. A message override applies once. Clear the chat preference with `null`. The default is 65,536 tokens or the smaller model limit. OpenAI rejects this option. |
| Sandbox | New chats start read-only even with a writer token. Request `workspace-write` explicitly at creation with both server and token authorization. Narrowing to read-only on a later turn applies to future turns too. |
| Turn options | Send `interaction`, timeouts, `outputSchema`, `mode`, tools and other [run options](../README.md#other-options) per message. Plan mode conflicts with structured output. Ollama disallows connected app mentions and hosted search. Set [`webSearch: "approved"`](developer-guide.md#approved-web-access) on a single message with either provider. To remember access, set `approvedWeb: true` on conversation creation or update it with `expectedRevision`. Send `webSearch: "disabled"` for one turn without search or patch `approvedWeb: false` to revoke the preference. |
| IDs and persistence | Omit `previousRunId`, `provider`, `workspace`, `persist` and native IDs from messages. The chat already owns those decisions. |

## Recover a lost response

For chat creation and message submissions, save a fresh `Idempotency-Key` **before** sending. Keep the exact original inputs and key together privately until the outcome is known. The SDKs generate keys when omitted. Pass your own key if the app needs to recover across process restarts.

1. An HTTP timeout can happen after work started. Repeat the same operation against the same target with the same token, key, body, original revision and files. Even if the chat has advanced, leave `expectedRevision` unchanged for this exact retry. The durable retry window is 24 hours. Separate standalone run keys expire on restart.
2. A successful retry identifies the original resource. After a restart the returned run may contain metadata only. Read the chat transcript if opted in. On `SUBMISSION_PENDING`, wait and retry with the same key. A changed body returns `IDEMPOTENCY_CONFLICT`. A deleted or expired result can return 410. After expiry a key no longer protects against duplicates.
3. On `START_UNCERTAIN` or `needs_recovery`, stop automatic retries. Check history, run state and external effects. The service cannot prove whether every native action finished after a crash. If continuation remains blocked, keep the permitted history or delete it and start another chat explicitly.

Use `409 CONVERSATION_MANAGED` as a signal to return to the chat's API. Raw continuation by `previousRunId` and deletion of a single managed run are blocked. On 404, check the originating credential, workspace and expiry. On 403, verify app grants and the original OpenAI login. See [provider, capacity and workspace errors](developer-guide.md#handle-permissions-and-failures).

## Retention and deletion

- `STEERWICK_HISTORY_DAYS` defaults to 30. A chat's idle expiry starts at creation and resets after a terminal run. Reading and renaming do not extend it. Check `expiresAt`. Old runs and transcript bodies can age out independently in a chat still in use.
- [Run inspection](developer-guide.md#inspect-run-activity) is an additional opt-in. Saving a transcript alone does not save command details. Combining it with `inspectTools: true` retains bounded activity for future runs. Disabling inspection or switching to metadata clears saved activity.
- Titles can contain up to 120 characters. Keep them nonsensitive. An app can hold up to 500 chats and 50,000 message records, with room reserved for in-flight work. Delete unused history if the server reports a capacity limit.
- Steerwick retains at most 256 KiB of UTF-8 text per message, 8 MiB per transcript and 64 MiB of transcript text per app. Exceeding text capacity can leave a truncated or missing display body. Transcript limits do not define model context length.
- To remove saved display text while keeping the chat, PATCH the idle chat with `historyMode: "metadata"` and its current `expectedRevision`. This purges saved bodies. Re-enabling transcript mode affects future entries only. Setting `STEERWICK_TRANSCRIPTS=0` prevents new transcript storage without deleting existing records.
- To delete an idle chat, inspect its latest revision and confirm intent. Use `DELETE /v1/conversations/{id}?expectedRevision=3` with the actual revision. This removes managed run records, message history and settings. Add `&deleteLogs=true` to request deletion of associated activity logs. Check `runsDeleted`, `logsDeleted`, `logFailures` and `notice`. Logs otherwise follow [their own retention policy](../README.md#data-and-retention).
- Deletion leaves native Codex threads, provider records, workspace changes, backups and other app copies under their own controls. Bounded retry digests can remain until expiry. Revocation and deletion are different actions. See [privacy and cleanup](../SECURITY.md#saved-conversations).

### Reading results through Runs

For managed conversations the cross-provider run list returns summaries without output, plans, structured results or upstream error text. Use `GET /v1/runs/{id}` to read a result still in memory. Managed OpenAI run reads, event replay, approval details and transcript reads verify the original account. Cancellation stays available if login is unavailable, and omits OpenAI result text. The chat's metadata and deletion remain local. A revoked credential's owner can use the [local cleanup command](../SECURITY.md#cleanup-after-revocation).

[Back to the developer guide](developer-guide.md) · [Read the architecture guide](architecture.md#conversations-runs-and-threads) · [OpenAPI](../openapi.json)
