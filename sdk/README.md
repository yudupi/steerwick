# Steerwick for TypeScript and JavaScript

Install the local package with `npm install ../steerwick/sdk` from a sibling project, or install the `steerwick-client` tarball.

Typed ES module for a trusted local app on Node.js 22.19 or newer. The generated paths and response types come from the server's OpenAPI 3.1 contract. Set `STEERWICK_TOKEN` in your backend environment to a local app credential. For the example below, issue one in the server project with `npm run --silent token create notes discovery:read,runs:create,runs:read` and use the returned token value. Keep it out of browser code and version control. This example uses the CLI’s ChatGPT login and starts an OpenAI turn.

```js
import { SteerwickClient } from 'steerwick-client'

const client = new SteerwickClient({
  token: process.env.STEERWICK_TOKEN,
  baseUrl: 'http://127.0.0.1:8787'
})
console.log(await client.getSession())
const models = await client.listModels()
const model = models.find(m => m.isDefault) ?? models[0]
const run = await client.startRun({
  prompt: 'Review this project and summarize the main components.',
  model: model.id,
  effort: 'Light'
})
console.log(run.id)
for await (const event of client.streamEvents(run.id)) {
  if (event.type === 'message.delta') process.stdout.write(event.text)
}
const result = await client.getRun(run.id)
console.log(result.status, result.error ?? result.output)
```

The return type of `startRun`, `startRunWithFiles`, `steerRun`, `cancelRun` and `respondToRequest` is `RunResponse` (`Run | RunReceipt`). The receipt contains only `id`, `provider`, `status`, `startedAt` and optional `finishedAt`. Use `'threadId' in response` to narrow to a full run. Waiting and retrying preserve these restrictions. Use `runs:create,runs:read` for `client.run()`. Without read access, starting work succeeds but polling or streaming it fails with HTTP 403. When using proxy-enabled Node.js, exclude both `127.0.0.1` and `localhost` from proxying.

If your app has `runs:steer` or `runs:cancel`, while the turn is active call `client.steerRun(run.id, 'Focus on error handling')` or `client.cancelRun(run.id)`. Use `await client.wait(run.id, AbortSignal.timeout(120000))` to wait for a terminal state or a pending manual request. Terminal statuses are `completed`, `failed`, `cancelled`, `timed_out` and `interrupted`. Aborting observation leaves the run active.

Use `listEvents(id, { after, limit })` for pages and `listRuns()` to find recent IDs. The raw OpenAPI client is available as `client.api`. Additional operations below require their own scopes. Keep one scoped credential per app and grant only the operations it needs.

## Conversations in v1.10.0

Give a chat backend `conversations:read,conversations:write,runs:create,runs:read`. Add `runs:steer` or `runs:cancel` for live controls. Save **one conversation ID** to reopen the chat with the same token. Each prompt starts a run on the saved Codex thread. Create a separate chat for each provider. Choosing `openai` uses your eligible Codex login and plan allowance. The following example uses a selectable local Ollama model.

```ts
import { SteerwickClient } from 'steerwick-client'

const token = process.env.STEERWICK_TOKEN
if (!token) throw new Error('Set STEERWICK_TOKEN')
const client = new SteerwickClient({ token })
const chat = await client.createConversation({
  title: 'Garden', provider: 'ollama', persist: true, historyMode: 'transcript',
})
console.log('Save this conversation ID', chat.id)
for (const prompt of ['My garden gets four hours of sun.', 'Which herbs would thrive there?']) {
  const run = await chat.send(prompt, { timeoutMs: 90000 })
  if (run.status !== 'completed') throw new Error(run.id + ' ' + run.status)
  if ('threadId' in run) console.log(run.output)
}

const reopened = await client.getConversation(chat.id)
const page = await reopened.messages({ limit: 20 })
for (const entry of page.messages) console.log(entry.kind, entry.text ?? '[unavailable]')
```

`persist: true` explicitly permits saved native context. Codex may retain prompts, files and replies. `historyMode: 'transcript'` opts into separate local storage of visible text. Omit it for metadata only. Check `contentAvailable`, `truncated` and `hasGaps` before rendering history. Browse chats with `client.listConversations({ provider: 'ollama' })` and use `nextCursor` as `cursor`. Load previous messages with `chat.messages({ older: page.olderCursor })` when the cursor is non-null.

### Interactive turns

Use `startMessage` to get the run ID immediately. Keep that ID for streaming, steering, review and cancellation. This example continues the chat above.

```ts
const input = { prompt: 'Make a planting plan.', expectedRevision: reopened.info.revision }
const key = crypto.randomUUID()
const started = await reopened.startMessage(input, {
  idempotencyKey: key,
  files: [new File(['Two pots, each 20 cm wide.'], 'pots.txt')],
})
for await (const event of reopened.stream(started.runId)) {
  if (event.type === 'message.delta' && event.text) process.stdout.write(event.text)
}
const final = await client.getRun(started.runId)
await reopened.refresh()
console.log(final.status, reopened.info.state)
```

While the turn is active, an input handler can call `await reopened.steer(started.runId, 'Prefer basil.')` or `await client.steerRun(started.runId, 'Prefer basil.')`. Choose one route per instruction. A stale steer cannot target the next turn. Use `client.cancelRun(started.runId)` to stop, and the [manual review](#manual-review) methods to resolve requests. Use a separate task for those controls while streaming. An event cursor belongs to a single run.

- `send` waits for completion, pending input or a caller deadline, returning the current `RunResponse`. Without `runs:read` it returns the receipt immediately. A wait deadline leaves the run active. Check its ID and status before continuing.
- `startMessage` returns a `MessageResponse` with `messageId`, `conversationId`, `runId`, `status` and `run`. Both methods accept a prompt string or `SendMessage` settings. Omit `previousRunId` on managed chats. Direct methods include `client.startMessage(id, body, options)`, `listMessages`, `steerConversation` and `streamConversation`.
- The handle supplies its last observed revision. `send` refreshes it on terminal completion with read access. Call `refresh()` after interactive work or a revision conflict. Inspect the changes before submitting again. A busy chat rejects a second prompt with 409.
- Creates and sends generate a fresh retry key by default. To recover across restarts, save your own key and original input, including revision and file bytes, before submission. For up to 24 hours, retry the identical request using the same `idempotencyKey` option. Never automatically repeat steering, approval or cancellation.
- Rename with `await chat.update({ title: 'Herbs' })`. Switching to `historyMode: 'metadata'` purges saved display text. To delete the idle chat and its managed runs, use `await chat.delete({ deleteLogs: true })` with `conversations:delete,runs:delete`. Check `logFailures` and `notice`. Native Codex history stays separate.

See the [Conversations walkthrough](../docs/conversations.md) for HTTP examples, account checks and recovery, and the [architecture guide](../docs/architecture.md#conversations-runs-and-threads) for how threads relate to messages and runs.

## App permissions and run overrides

Use `getAccess()` with `discovery:read` to check the active token without contacting a provider. The SDK exports `Access`, `Sandbox`, `Start` and `Run` types. The example assumes the client above, `runs:create` and `runs:read` scopes, a local Ollama model and a `drafts` folder under the app workspace.

```js
const access = await client.getAccess()
console.log(access.workspace, access.sandbox, access.scopes)

const review = await client.run({
  provider: 'ollama',
  workspace: 'drafts',
  sandbox: 'read-only',
  prompt: 'Check the Markdown drafts for missing headings.'
})
console.log(review.status, review.workspace, review.sandbox)

if (access.sandbox === 'workspace-write') {
  const started = await client.startRunWithFiles({
    provider: 'ollama',
    workspace: 'drafts',
    sandbox: 'workspace-write',
    prompt: 'Create outline.md from the attachment if the file does not exist.'
  }, [new File(['Choose a venue. Send invitations.'], 'notes.txt')])
  console.log((await client.wait(started.id)).status)
}
```

`run`, `startRun` and `startRunWithFiles` accept the same settings. Use an existing child directory or permitted absolute path. App tokens default to read-only. Writes require `STEERWICK_SANDBOX=workspace-write` on the server and `--sandbox workspace-write` on the token. Omit both fields to use app defaults or continue in the saved folder and mode. A continuation can reduce permissions. Inspect `SteerwickError.code` for `WORKSPACE_DENIED`, `SANDBOX_DENIED` or `WORKSPACE_CONFLICT`. See the [developer guide](../docs/developer-guide.md#configure-two-applications).

## Capabilities, deadlines and retries

```js
const status = await client.getCapabilities()
console.log(status.serverVersion, status.cliVersion, status.providers)
if (!status.providers.ollama.ready) throw new Error(status.providers.ollama.message)

const request = { idempotencyKey: crypto.randomUUID() }
const body = {
  provider: 'ollama',
  prompt: 'Extract the tasks from these notes. Order paper and schedule pickup.',
  executionTimeoutSeconds: Math.min(120, status.maxRunSeconds)
}
const started = await client.startRun(body, { waitSeconds: 10 }, request)
console.log(started.id, started.status)
```

`getCapabilities(signal?)` uses `discovery:read` to check CLI initialization, provider readiness, feature availability, manual review and the maximum run deadline. It can contact both providers without starting a turn. For Ollama-only discovery, use `listModels({provider:'ollama'})`. A successful handshake cannot guarantee that a specific model will complete a run.

The execution deadline bounds the agent turn. `waitSeconds` controls how long the HTTP call waits. `requestTimeoutSeconds` applies to individual manual requests. The SDK never automatically repeats a mutation. To repeat a lost submission safely in the same server process, keep the same client, input and `idempotencyKey`. Use `startRunWithFiles(body, files, query, request)` for multipart. Keys last up to 24 hours. A changed request under the same key returns 409. Check state before resubmitting after a restart or an uncertain outcome.

`streamEvents(id, {after, signal, maxRetries})` reconnects after a temporary transport failure with the last received event sequence. It defaults to three retries with bounded backoff. Set `maxRetries: 0` to disable recovery. Explicit HTTP failures surface as `SteerwickError` with `status` and optional `code` and `retryAfterSeconds`. A 410 raises `EventCursorExpiredError` with the last requested cursor in `after`. Read `getRun(id)` again and, if still live, resume at its `lastEventId` after accounting for any missing events. The helper never silently skips a gap.

## Saved conversations and deletion

[Build a multi-turn chat with OpenAI or Ollama](https://github.com/yudupi/steerwick/blob/main/docs/multi-turn.md#typescript-sdk). The example saves the latest run ID for each follow-up so Codex can resume the thread without your app resending the transcript.

`usage` is the cumulative token count for a thread. Use `turnUsage` for a single turn when a reliable baseline is available. A missing delta means unknown. Neither number measures remaining plan allowance.

When you set `persist: true`, the adapter saves minimal metadata for eligible continuations. Restored records have `restored: true` and may lack prior output or replay events. Continue only the latest saved run using the same client, workspace and provider. The CLI manages the underlying conversation separately.

- `deleteRun(id)` removes a finished run from adapter history. Add `{deleteLog:true}` as the second argument to remove its activity log too. This requires `runs:delete` and leaves CLI-managed threads untouched.
- `deleteUpload(id)` releases one of your temporary upload handles.
- `deleteQuotaHistory()` is owner-only. It clears local samples across accounts. Future reads can record new readings and your plan usage stays unchanged.

## Providers and models

```js
const providers = await client.listProviders()
for (const { id: provider } of providers) {
  try {
    const models = await client.listModels({ provider })
    console.log(provider, models.filter(m => m.selectable).map(m => [m.id, m.efforts]))
  } catch (err) {
    console.error(provider, err.message)
  }
}
const local = await client.startRun(
  { provider: 'ollama', prompt: 'What is 16 + 27?' },
  { waitSeconds: 90 },
)
if ('threadId' in local) console.log(local.provider, local.model, local.status, local.output)
else console.log(local.id, local.status)
```

The SDK exports `Provider` and `ProviderId`. Pass `provider: 'openai'` or `provider: 'ollama'` in the same typed `Start` object for `startRun`, `run` and `startRunWithFiles`. Multipart settings are serialized automatically. Both discovery and new runs default to OpenAI. Continued runs inherit the original provider. To change providers start a new thread. The ChatGPT session check applies to OpenAI only. There is no cross-provider fallback.

## Local monitoring

With `monitor:read`, use `const activity = await client.getMonitor()` for aggregate OpenAI and Ollama activity across clients in this server process. `activity.occupied` includes workers in startup. Each entry in `activity.providers` gives counts and `totalTokens` for finished turns with known deltas, with coverage in `measuredTurns`. Only recent in-memory runs count. This scope does not grant access to any run details or subscription data. Use a dedicated display credential for the server’s `/dashboard`.

## Live Codex subscription quota

```ts
const quota = await client.getQuota({ provider: 'openai' }) // or client.getQuota()
for (const key of ['fiveHour', 'weekly'] as const) {
  const window = quota[key]
  const remaining = window ? window.remainingPercent + '% remaining' : 'Unavailable'
  const reset = window?.resetsAt ? new Date(window.resetsAt).toLocaleString() : 'Unknown'
  console.log(key, remaining, reset)
}
```

The SDK exports `Quota`, `QuotaWindow`, `QuotaHistory` and `QuotaEvent`. Use `fetchedAt` to show when the subscription was last checked. The server shares a 60-second cache across apps. Use `refresh: true` for a refresh button. Only OpenAI has subscription quota. These calls never start a model turn.

```ts
const fresh = await client.getQuota({ refresh: true })
const page = await client.getQuotaHistory({ limit: 20 })
console.log(fresh.fetchedAt, page.samples)
if (page.nextBefore !== null) {
  const older = await client.getQuotaHistory({ limit: 20, before: page.nextBefore })
  console.log(older.samples)
}

async function watchQuota(signal: AbortSignal) {
  for await (const event of client.streamQuota({ signal })) {
    if (event.type === 'quota.error') {
      console.warn(event.status, event.error)
      continue
    }
    const { fetchedAt, fiveHour, weekly } = event.quota
    console.log(fetchedAt, fiveHour?.remainingPercent, weekly?.remainingPercent)
  }
}
```

Pass an `AbortController` signal and call `abort()` when the view closes, or break out of the loop. Catch cancellation in the caller. Initial HTTP errors throw `SteerwickError`. A temporary `quota.error` leaves the stream connected for retries. Account changes or loss of authorization can close it. If the transport drops, reconnect to get the current snapshot. One timer polls for all connected apps. OpenAI run completion also refreshes quota. Use `quota:read` to see recorded readings for the current account, newest first, across restarts. History may have gaps when idle. History queries can check the current login and remote limits to select the correct account.

## Ollama context window (v1.4.0)

```js
const runWithWindow = await client.startRun({
  provider: 'ollama', model: 'gemma4:12b', contextWindow: 131072,
  prompt: 'Explain context compaction in two sentences.',
})
if ('threadId' in runWithWindow) console.log(runWithWindow.contextWindow)
```

Pass the same `contextWindow` property to `run` or `startRunWithFiles`. Use a positive whole number of tokens up to the selected model's `maxContextWindow` from `listModels({ provider: 'ollama' })`. Each omitted value uses the model's default `contextWindow` of at most 65,536 tokens, including on resumed threads. This configures Codex for one run. Your Ollama runner may impose a lower limit.

## Start a run with files in one request

```js
import { readFileSync } from 'node:fs'

const started = await client.startRunWithFiles(
  { prompt: 'Compare these notes.', effort: 'Medium' },
  [
    new File([readFileSync('./before.txt')], 'before.txt'),
    new File([readFileSync('./after.txt')], 'after.txt'),
  ],
  { waitSeconds: 30 },
)
if (!('threadId' in started)) throw new Error('Reading the answer requires runs:read')
const answer = started.finishedAt ? started : await client.wait(started.id)
console.log(answer.status, answer.output)
```

Pass a nonempty array of Node.js or browser `File` objects. This uses multipart **POST /v1/runs** directly and accepts the same typed run settings as `startRun`. The optional settings field is limited to 1 MiB. Up to ten attachments may total 8 MiB and 256,000 text characters. Use `uploadFile` for reusable IDs.

## Upload and get a structured result

```js
import { openAsBlob } from 'node:fs'

const file = await client.uploadFile('report.pdf', await openAsBlob('./report.pdf'))
try {
  const answer = await client.run({
    model: 'gpt-6.3-astra',
    effort: 'Light',
    prompt: 'Return the title of the uploaded report.',
    attachments: [{ uploadId: file.id }],
    outputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false
    }
  }, AbortSignal.timeout(90000))
  if (answer.status !== 'completed') throw new Error(answer.error ?? answer.status)
  console.log(answer.result, answer.usage)
} finally {
  await client.deleteUpload(file.id)
}
```

Use `startRun(body, {waitSeconds:30})` for a bounded HTTP wait that preserves the run ID. The helper `run(body, signal)` starts a run and waits for completion or manual input. Use `listModels()`, `listSkills()` and `listIntegrations()` to discover settings before starting. Use `persist:true` then `previousRunId: answer.id` for another turn in the same thread. Codex may store messages and files when persistence is enabled.

```js
await client.steerRun(run.id, {
  message: 'Check these additional notes too.',
  attachments: [{ name: 'notes.md', text: 'Verify model IDs and effort values.' }],
  skills: ['openai-docs']
})
```

Use names and IDs returned by the server. Raw paths, credentials and arbitrary CLI flags are not accepted.

## Manual review

Start the service with `STEERWICK_MANUAL_REQUESTS=1 npm run up` after stopping it. Check `(await client.getCapabilities()).manualRequests`. Each run defaults to non-interactive. When opting in, handle early returns from `wait` for pending requests. Only grant `requests:read` and `requests:respond` to trusted applications. Review requests must belong to the same authorized client as the run.

```js
// reviewWithHuman is your app's own dialog. It must show the full request.
// It should return a Decision, for example { decision: 'decline' }.
async function runWithReview(client, prompt, reviewWithHuman) {
  let run = await client.startRun({ prompt, interaction: 'manual', requestTimeoutSeconds: 120 })
  while (!run.finishedAt) {
    run = await client.wait(run.id)
    if (!run.pendingRequests) continue
    for (const request of await client.listRequests(run.id)) {
      const response = await reviewWithHuman(request)
      try {
        await client.respondToRequest(run.id, request.id, response)
      } catch (error) {
        if (error.status !== 409) throw error
      }
    }
  }
  return run
}
```

Show every file change, command and permission scope to the human. Use `{decision:'approve'}` only for explicit approval of the displayed operation. For questions, use `{decision:'answer',answers:{q1:'CSV'}}` with the returned IDs. Some questions request consent for external actions. Never auto-select an answer. Timeouts decline unanswered requests, and asynchronous questions can close sooner when the turn ends.
