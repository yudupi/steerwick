# Continue a standalone run with OpenAI or Ollama

[Quickstart](../README.md#quickstart) · [Swagger and REST](#swagger-and-rest) · [Python](#python-sdk) · [TypeScript](#typescript-sdk) · [Resume after restart](#resume-after-restart)

**Building a new chat app?** The [Conversations API](conversations.md) manages continuation, chat preferences and optional transcripts for you. This guide covers the lower-level **Runs API** for apps that manage their own conversation state. Existing v1.9.0 clients can keep using this flow. A run already linked to a managed conversation must continue through that chat's messages endpoint.

Both OpenAI and Ollama support native continuation. Your app sends only the new prompt and the latest run ID. Steerwick uses Codex `thread/start` for the first message, then `thread/resume` and `turn/start` for follow-ups. You can keep a transcript for display without sending it back to the model. [See the data model](architecture.md#conversations-runs-and-threads).

Imagine a personal assistant for a book club. Tell it the club name, headcount and budget. Change the headcount in a second message. Ask for the cost per person in a third. The answer needs facts from both previous turns.

| Message | What the app sends to `POST /v1/runs` | What the app saves |
| --- | --- | --- |
| 1. Start a chat | `provider`, `persist: true` and the first `prompt` | Response `id` as R1 |
| 2. Correct a detail | `previousRunId` set to R1 and the new `prompt` | Replace R1 with R2 |
| 3. Ask a follow-up | `previousRunId` set to R2 and the new `prompt` | Replace R2 with R3 |

R1, R2 and R3 stand for different Steerwick run IDs. The returned `threadId` stays the same. **Use `id` for the next request.** Neither `threadId` nor `turnId` is a continuation handle. You cannot pass in an arbitrary Codex desktop or CLI conversation.

## Before you start

1. [Start Steerwick](../README.md#quickstart) and [choose a provider](../README.md#choose-a-provider). OpenAI uses your eligible Codex login and plan allowance. Ollama requires a running local service and a selectable model. Each walkthrough submits three real turns. To try both providers, start a separate chat for each.
2. Use one [app token](developer-guide.md#choose-grants) with `runs:create` and `runs:read`. A create-only token gets a receipt without the answer. Add `discovery:read` to check `GET /v1/models?provider=ollama` or `GET /v1/models?provider=openai`. The examples use the provider default. You can specify a selectable `model` on turn 1.
3. If you need a new credential, run the command below once in a private terminal in the checkout. Store its `token` value securely. Paste the token value alone into Swagger **Authorize** or supply it as `STEERWICK_TOKEN` to your local backend for the SDK examples. Keep it out of browser code.

```sh
npm run --silent token -- create book-club discovery:read,runs:create,runs:read
```

Persistence is opt-in. A new run without `persist: true` is ephemeral and cannot be saved later. Codex may retain messages, attachments and responses in a saved thread. Use test data for this walkthrough.

## Swagger and REST

Open [POST /v1/runs in Swagger UI](http://127.0.0.1:8787/docs#/Runs/startRun), choose **Try it out**, select **application/json** and set `waitSeconds` to `30`. For another HTTP client, send each body below to `POST /v1/runs?waitSeconds=30` with the app's bearer token. Leave `Idempotency-Key` blank for this walkthrough.

**After each submission**, save the returned `id` immediately. HTTP 202 means the wait ended before the run finished. Poll `GET /v1/runs/{id}` for that ID. Even with HTTP 200, check `status`. Continue this example only when it is `completed`. Read the answer from `output`.

### 1. Start a saved chat

Choose **Chat 1 · Start with Ollama** and click **Execute**.

```json
{
  "provider": "ollama",
  "persist": true,
  "prompt": "My book club is called Juniper. Six people are coming and our total snack budget is $48. Remember these details for this chat."
}
```

For OpenAI, choose **Chat 1 · Start with OpenAI** instead. The only change is `"provider": "openai"`. The next two requests are identical for both providers.

### 2. Correct the headcount

Choose **Chat 2 · Update the headcount**. Replace the example UUID with the **first** response's `id` and execute. Persistence and the provider carry forward automatically.

```json
{
  "previousRunId": "11111111-1111-4111-8111-111111111111",
  "prompt": "Two more people are coming. Keep the total budget unchanged."
}
```

### 3. Check the answer

Choose **Chat 3 · Check what the agent remembers**. Replace the example UUID with the **second** response's `id` and execute.

```json
{
  "previousRunId": "22222222-2222-4222-8222-222222222222",
  "prompt": "What is the club name, final headcount and snack budget per person?"
}
```

An expected answer is **Juniper, 8 people, $6 per person**. The original $48 budget is now split eight ways. Compare all three `threadId` values to verify thread reuse independently of answer quality. Each model's recall is limited by its context window.

## Python SDK

[Install the Python client](../python/README.md#install). Save as `chat.py` and run `python3 chat.py ollama` or `python3 chat.py openai`. Each invocation starts a fresh chat.

```python
import os
import sys
from steerwick import SteerwickClient

provider = sys.argv[1] if len(sys.argv) > 1 else "ollama"
if provider not in ("openai", "ollama"):
    raise SystemExit("Choose openai or ollama")

client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
latest_id = None
for prompt in [
    "My book club is called Juniper. Six people are coming and our total snack budget is $48. Remember these details for this chat.",
    "Two more people are coming. Keep the total budget unchanged.",
    "What is the club name, final headcount and snack budget per person?",
]:
    if latest_id is None:
        body = {"provider": provider, "persist": True, "prompt": prompt}
    else:
        body = {"previousRunId": latest_id, "prompt": prompt}
    started = client.start_run(body)
    latest_id = started["id"]
    print("Run", latest_id)
    result = client.wait(latest_id)
    if result["status"] != "completed":
        raise RuntimeError(result["status"])
    print(result["threadId"], result.get("output"))
```

## TypeScript SDK

[Install the TypeScript client](../sdk/README.md). Save as `chat.mts` in your Node.js app and run `node --experimental-strip-types chat.mts ollama` or `node --experimental-strip-types chat.mts openai` with Node.js 22.19 or newer.

```ts
import { SteerwickClient, type Start } from 'steerwick-client'

const provider = process.argv[2] ?? 'ollama'
if (provider !== 'ollama' && provider !== 'openai') throw new Error('Choose openai or ollama')
const token = process.env.STEERWICK_TOKEN
if (!token) throw new Error('Set STEERWICK_TOKEN')
const client = new SteerwickClient({ token })
let latestId: string | undefined
for (const prompt of [
  'My book club is called Juniper. Six people are coming and our total snack budget is $48. Remember these details for this chat.',
  'Two more people are coming. Keep the total budget unchanged.',
  'What is the club name, final headcount and snack budget per person?',
]) {
  const body: Start = latestId === undefined
    ? { provider, persist: true, prompt }
    : { previousRunId: latestId, prompt }
  const started = await client.startRun(body)
  latestId = started.id
  console.log('Run', latestId)
  const result = await client.wait(latestId)
  if (result.status !== 'completed') throw new Error(result.status)
  console.log(result.threadId, result.output)
}
```

## Manage multiple chats

- **Keep one latest run ID per chat.** The examples use one variable. In a personal app, store it under your own conversation ID as soon as the server accepts a message. Keep separate entries for the book club and a work project. A **New chat** action starts with `persist: true` and omits `previousRunId`.
- **Queue messages per chat.** Only the latest finished saved run can continue. If the run is active, wait for it or use `POST /v1/runs/{id}/steer` with `{"message":"Focus on the budget."}` and the `runs:steer` grant to redirect the current turn. A steering message keeps the same run ID. If a turn fails or needs input, inspect it before proceeding.
- **Recover a lost response.** For production clients, use a fresh [idempotency key](../README.md#reliable-starts-and-time-limits) per message. Retry an uncertain submission with the same key and identical body. Keys are held in memory and expire on restart.
- **Keep the same settings where required.** The provider and workspace stay fixed. Omit `workspace` and `sandbox` to keep the saved settings. A thread can narrow its sandbox but cannot widen it later. The model is inherited by default. Repeat a custom Ollama `contextWindow` on each turn or it returns to the default of 65,536 tokens or the smaller model limit.

## Resume after restart

Reopen the chat with the **same app token**, server state, primary workspace and chat directory. OpenAI also requires the same verified Codex account. Fetch `GET /v1/runs/{id}` with the last saved ID. If the run completed, send the next message with that ID as `previousRunId`. A newly issued token with the same label is a different app identity.

Steerwick retains minimal metadata in `<state>/runs.sqlite` for 30 days by default (`STEERWICK_HISTORY_DAYS`). Continuation needs both the retained record and the underlying Codex thread. A record with `restored: true` can support continuation even though previous output and replay events are unavailable. Store a private copy of messages and replies in your app if users need scrollback. See [data and retention](../README.md#data-and-retention).

| Response | What to check |
| --- | --- |
| `400` | The first turn must have been saved. Omit `persist: false` and keep the original provider. |
| `403` | Check grants, workspace access and the original OpenAI account if applicable. |
| `404` | Verify the app token and run ID. The record may have expired or been deleted. |
| `409` | Check for an active turn, a newer run or a workspace change. Using an older ID cannot fork the conversation. For `CONVERSATION_MANAGED`, use the [conversation ID](conversations.md#swagger-and-rest). |
