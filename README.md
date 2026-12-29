<p align="center"><img src="dashboard/steerwick.svg" width="80" height="80" alt="Steerwick compass"></p>

# Steerwick

**Your agents. Your apps. Your control.**

[![CI](https://github.com/yudupi/steerwick/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yudupi/steerwick/actions/workflows/ci.yml) · **v1.8.0** · macOS preview · [MIT license](LICENSE) · [OpenAPI 3.1](openapi.json)

Steerwick gives your desktop apps, scripts and local web apps a REST API for running AI agents. Start a task with files, stream the answer, change direction mid-run and review a command before it executes. Use the **Python or TypeScript SDK**, or try the API in **Swagger UI**.

Choose **OpenAI through the official Codex CLI** with your own eligible ChatGPT plan, or run a **local model with Ollama**. The server runs on your computer. OpenAI inference sends your input to OpenAI.

[Quickstart](#quickstart) · [First app](docs/first-app.md) · [Architecture](docs/architecture.md) · [API reference](#api) · [Python](python/README.md) · [TypeScript](sdk/README.md) · [Dashboard](#local-monitoring-dashboard) · [Security](SECURITY.md)

**For one person on one computer.** Steerwick listens on loopback. Give access only to trusted local apps. Keep your server, account and credentials private.

> **Upgrading from Codex Headless?** Steerwick reuses your existing private state, tokens, workspace and usage history. See the [upgrade guide](MIGRATION.md) before changing any paths.

## What you can build

| Personal application | What Steerwick handles |
| --- | --- |
| [Notes assistant](examples/notes/README.md) | Attach multiple documents in a single request, summarize them and stream progress. |
| [Coding companion](#manual-review-and-questions) | Select a model and reasoning level, steer an active turn and review file changes. |
| [Menu bar monitor](#local-monitoring-dashboard) | Show current runs and subscription usage with a read-only app token. |
| [Local document processor](#choose-a-provider) | Choose Ollama explicitly, set a context budget and validate a structured response. |

## How it works

Imagine a notes app with a **Summarize selected files** button. Your app sends the notes and shows progress. While the agent works, you can ask it to focus on deadlines. If it asks to write a file, your app can present the action for review. By default, interactive requests are declined.

```mermaid
flowchart LR
  subgraph Local["Your computer"]
    Apps["Personal app or script"] -->|REST or SDK| SW["Steerwick"]
    UI["Swagger UI and dashboard"] -->|Loopback| SW
    SW -->|JSON-RPC| CLI["Codex CLI"]
    SW --> State[("Private state")]
    CLI --> OL["Ollama"]
  end
  CLI -->|OpenAI provider| OA["OpenAI"]
  style SW fill:#0b213c,color:#52ead8,stroke:#00867a
```

Your app uses a scoped Steerwick token. The CLI manages its own login. Choose a provider per run. **OpenAI is the default** and sends input for remote processing. Use `provider: "ollama"` for local inference. Tools and connected apps may still contact other services. [Explore the runtime, permissions and data flow](docs/architecture.md).

## Quickstart

Use macOS with **Node.js 22.19+**, npm and the global Codex CLI. CI covers Node 22, 24 and 26. The preview was tested with CLI 0.180.0. Python is optional for running the server.

For a new installation, clone the repository. If you extracted the source archive instead, open its root directory and start at step 1.

```sh
git clone https://github.com/yudupi/steerwick.git
cd steerwick
```

1. Install the dependencies and check the official CLI. If you already have the global npm installation of Codex, skip the global install command.

   ```sh
   npm ci --ignore-scripts
   npm run generate
   npm install --global @openai/codex
   codex --version
   ```

2. Set up the provider you want to use.

   - **OpenAI** — Run `codex login status`. If needed, run `codex login` and choose ChatGPT. Steerwick refuses API-key sessions.
   - **Ollama** — Start Ollama and run `ollama list` to confirm you have a local model. You can skip ChatGPT login and the OpenAI session check for Ollama runs.

3. Start the local server and check its health. These commands start no model turns.

   ```sh
   npm run check:isolation && npm run up
   npm run doctor
   curl -fsS http://127.0.0.1:8787/health
   ```

   Look for both isolation checks to pass and a health response of `{"status":"ok"}`. If isolation fails, stop and [check your environment](#troubleshooting-on-macos). Doctor can check both providers. Only your chosen provider needs to be ready.

4. Run the [bundled notes app](examples/notes/README.md). Choose **one** command. This submits the included [sample](examples/notes/sample.md) and prints a summary. The OpenAI command uses plan allowance.

   ```sh
   # Local inference
   npm run notes -- --provider ollama examples/notes/sample.md

   # Remote inference using your eligible ChatGPT plan
   npm run notes -- --provider openai examples/notes/sample.md
   ```

### Try the REST API

Create a scoped token in a private terminal. Save the returned `token` value securely.

```sh
npm run --silent token create quickstart discovery:read,runs:create,runs:read,runs:steer
```

1. Open [Swagger UI](http://127.0.0.1:8787/docs). Choose **Authorize** and paste just the token value. Never paste a ChatGPT credential or OpenAI key.
2. Use **GET /v1/models** with your provider. Select a model marked `selectable` or omit the model for the provider default.
3. Open [POST /v1/runs](http://127.0.0.1:8787/docs#/Runs/startRun), set `waitSeconds` to `30` and choose **Try it out** if prompted. For OpenAI use `"provider": "openai"` instead. Click **Execute** once.

```json
{
  "provider": "ollama",
  "prompt": "Turn these notes into a checklist. Book the train. Pack a charger."
}
```

HTTP 200 indicates a terminal result. Read `status` and `output`. For HTTP 202, copy the returned `id` into **GET /v1/runs/{id}** to follow the same run. [Build your first client with curl and a scoped credential](docs/first-app.md).

Open the [dashboard](http://127.0.0.1:8787/dashboard) and choose **Preview with sample data** without a token, or [create a read-only monitoring token](#local-monitoring-dashboard). The quickstart token has no monitoring permissions.

Use `npm run down` to stop the server after active work finishes. To run in the foreground, use `npm start`. Run `npm run --silent steerwick -- paths` to locate your state and workspace.

### Steerwick CLI

Use `npm run --silent steerwick -- doctor` or `node scripts/steerwick.js doctor` from the checkout. The same command supports `up`, `down`, `paths`, `token` and `--version`. For example, `node scripts/steerwick.js token list` lists grants without revealing secrets. The original npm scripts remain available.

## One person, one local installation

Each person installs and runs their own copy. The server listens on `127.0.0.1:8787` by default. Keep it on loopback and give access only to software you trust with your own Codex permissions. Sharing the project means sharing code. Your accounts, credentials and running instance stay under your control.

Steerwick is an independent [MIT-licensed project](LICENSE). It has no affiliation with or endorsement from OpenAI or Ollama. **Upgrading from v1.6.0 or earlier?** Read [migration and rollback](MIGRATION.md) before starting the new server. The default agent workspace and private state locations have changed. See the [changelog](CHANGELOG.md) and [security guide](SECURITY.md).

| Provider | Where inference runs | What you need |
|---|---|---|
| **OpenAI** (`openai`, default) | OpenAI processes the prompt and any supplied content remotely. | Your own eligible ChatGPT plan, a ChatGPT login in the global Codex CLI and available included usage. No separate OpenAI Platform API key is required. |
| **Ollama** (`ollama`) | An installed model runs on your computer through Ollama at `127.0.0.1:11434`. | The global Codex CLI and a local Ollama model that supports completion and tools. Model inference uses no ChatGPT allowance. |

Both paths use `codex app-server --stdio`. Steerwick translates local HTTP requests into Codex JSON-RPC calls and streams events back. For OpenAI, **the CLI owns login and refresh**. The adapter checks the account and allowance without extracting ChatGPT credentials. The bearer token your app sends to the local API is generated by Steerwick and works only with that installation.

Choose `provider: "ollama"` explicitly for local inference. New runs default to OpenAI. A failed run never switches providers automatically. Tools and connected services can have their own network access, so review their permissions before working with sensitive files.

## Personal use and OpenAI guidance

OpenAI describes [building specialized applications with Codex](https://developers.openai.com/blog/codex-as-a-platform) and recommends app-server for interfaces that need live events, ongoing conversations and user approvals. That is the integration pattern behind this project.

- **Existing local integrations.** OpenAI’s [app-server authentication guidance](https://learn.chatgpt.com/docs/app-server#auth-endpoints) says existing local or open-source apps can continue using app-server authentication. It excludes commercial or hosted services from that authentication path. This project is for your own tasks on your own machine. The guidance does not establish blanket permission to offer subscription-backed API access to unrelated tools.
- **Your account and allowance.** Follow the [OpenAI Terms of Use](https://openai.com/policies/terms-of-use/) or your applicable workspace agreement. Keep your login private, use your own account for your own requests and respect usage limits. [Codex authentication](https://learn.chatgpt.com/docs/auth) and [ChatGPT plan usage](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) explain eligibility, shared allowances and credits. An allowance check cannot guarantee a spending cap.
- **Future option.** OpenAI recommends evaluating [Sign in with ChatGPT for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source). That separate app-level authorization flow is deferred. Its [plan-usage terms, section 3.1](https://openai.com/policies/sign-in-with-chatgpt-terms/) limit authorization to the connected app. The current server uses the CLI’s own ChatGPT login.

## Connect a personal app

Give each app its own revocable credential. Create one in a private terminal, then store the returned `token` in the app's trusted local backend. The first command grants only `quota:read`. The second grants enough access to use the [notes example](examples/notes/README.md) with direct attachments.

```sh
npm run --silent token create dashboard
npm run --silent token create notes discovery:read,runs:create,runs:read,runs:cancel
npm run --silent token list
npm run --silent token revoke REPLACE_WITH_CLIENT_ID
```

Each protected operation states its required scope in Swagger and in `x-required-scope`. Runs, approvals and reusable uploads belong to the client that created the run or upload. The owner token supports all operations for its own resources and can clear installation-wide quota history. A client with the wrong scope gets HTTP 403. Another client's run ID returns 404. Revocation ends stream access and blocks future requests. It does not undo work already started.

`npm run doctor` and **GET /v1/capabilities** check the CLI handshake, providers, manual review setting and execution limit without submitting a prompt. They can contact both providers. For local-only discovery, use `npm run notes -- --provider ollama --list`. To run the sample with an installed model, use `npm run notes -- --provider ollama examples/notes/sample.md`. Add `--model MODEL_ID` before the file to choose an exact model.

## Choose a provider

Both providers use the global Codex CLI and the same local bearer token. In [Swagger](http://127.0.0.1:8787/docs#/Discovery/listModels), select a provider in **GET /v1/models**. Choose a row with `selectable: true`. Use its exact `id` and an advertised effort ID or label. In **POST /v1/runs** choose the OpenAI or Ollama example. For multipart requests put `provider`, `model` and `effort` inside **options**.

| Provider | Live catalog | Requirements |
|---|---|---|
| `openai` (default) | `GET /v1/models?provider=openai` | ChatGPT login with confirmed included usage. No API key fallback. |
| `ollama` | `GET /v1/models?provider=ollama` | Ollama running on 127.0.0.1 port 11434 with a local model supporting completion and tools. No ChatGPT allowance check. |

```sh
base=http://127.0.0.1:8787
auth="Authorization: Bearer $(npm run --silent token)"
curl -sS -H "$auth" "$base/v1/providers"
curl -sS -H "$auth" "$base/v1/models?provider=openai"
curl -sS -H "$auth" "$base/v1/models?provider=ollama"
curl -sS -H "$auth" "$base/v1/runs?waitSeconds=90" -H 'Content-Type: application/json' \
  -d '{"provider":"ollama","model":"nemotron-3.5-bolt:e4b","effort":"None","prompt":"What is 16 + 27?"}'
curl -sS -H "$auth" "$base/v1/runs?waitSeconds=90" \
  -F 'prompt=Summarize the attached document.' -F 'files=@report.pdf' \
  -F 'options={"provider":"ollama","model":"gemma4:12b","effort":"None"}'
```

New runs without a provider use OpenAI. Omitting the model selects the provider default. For Ollama this is Nemotron 3.5 Bolt E4B when installed and selectable, otherwise the first eligible local tag. A saved thread inherits the original provider and model. You cannot change its provider. Failed requests never fall back to the other provider. Each run and its first log event identify the provider.

Ollama discovery reads `/api/tags` and `/api/show` without downloading models. Remote aliases are excluded. The provider list describes supported backends even when offline. Unreachable Ollama returns HTTP 503 on local discovery and runs. A model's advertised capabilities determine eligibility. Tool quality, image handling and available context still depend on the model and runtime.

For local turns the server supplies a temporary model catalog to Codex and uses the loopback Responses endpoint. It does not edit or depend on an Ollama CLI profile. GGUF models use fewer tools (no subagents, goals, plugins or Node REPL) because the local runner can default to 4,096 tokens. Increase Ollama's context setting if long prompts exceed the runtime limit. Connected app mentions and web search are disabled for local turns. Local inference alone does not isolate the machine from network traffic by tools or MCP servers.

## Local monitoring dashboard

Version 1.8.0 serves [the dashboard](http://127.0.0.1:8787/dashboard) alongside Swagger. If upgrading a running instance, wait for active work to finish, stop it and start it again with the same settings. Use **Preview with sample data** to try the controls without any token or subscription queries.

For live data, create a dedicated display token in a private terminal from this checkout.

```sh
npm run --silent token create dashboard quota:read,monitor:read
```

Paste only the returned `token` value beginning with `ch_` into **App token**. The page keeps it in memory until you disconnect or reload. Decline any browser offer to save the value. Keep the owner credential and credentials that can start or approve runs out of this view.

| Scope | Data shown |
| --- | --- |
| `quota:read` | Current five-hour and weekly plan percentages, reset times, included usage and local quota history. The live stream can contact OpenAI through the CLI. |
| `monitor:read` | Occupied slots, pending requests, completion and failure counts and measured turn tokens grouped by provider. No model turns or provider checks. |
| Both | Both panels. A missing ChatGPT login still allows viewing local activity. |

For local activity only, issue `npm run --silent token create activity monitor:read`. For a quota-only display, use `npm run --silent token create usage`. The browser checks permissions by calling the read endpoints. An insufficient scope hides the corresponding panel without querying the provider.

Quota uses the shared SSE feed. The chart shows one, six or 24 hours in local time, up to 2,500 recent readings. Gaps longer than 150 seconds are left open. **Refresh** requests a fresh quota reading if authorized. A detected stream closure clears old readings before reconnecting. The dashboard polls activity every five seconds. `GET /v1/monitor` aggregates the current process's last 100 retained in-memory runs **across all local app clients**. Starting workers count as occupied. Deleted and restored records are excluded. Token counts cover finished turns with known deltas only. These counters can decrease as records age out and restart from zero on server restart. Individual prompts, outputs, identifiers, models and permission details stay outside this report.

## Display OpenAI subscription quota

In [Swagger](http://127.0.0.1:8787/docs#/Discovery/getQuota), authorize with the local bearer token. Execute **GET /v1/quota** twice within a minute and compare `fetchedAt`. Set **refresh** to **true** to request a fresh reading. Then try [GET /v1/quota/history](http://127.0.0.1:8787/docs#/Discovery/getQuotaHistory) with **limit** set to **1**. Copy `nextBefore` into **before** for older readings. Stop once the cursor is null. The optional provider on all three routes accepts only `openai`.

```sh
base=http://127.0.0.1:8787
auth="Authorization: Bearer $(npm run --silent token)"
curl -fsS -H "$auth" "$base/v1/quota"
curl -fsS -H "$auth" "$base/v1/quota?refresh=true"
curl -fsS -H "$auth" "$base/v1/quota/history?limit=10"
curl -N -H "$auth" "$base/v1/quota/stream"
```

The stream stays open until you press Ctrl+C. Trigger a refresh in Swagger while curl is listening. Swagger buffers open streams, so use curl or [the SDK](sdk/README.md#live-codex-subscription-quota) to see events as they arrive. Keep the local token on a trusted backend. Send it in the Authorization header only.

### How refreshes work

- The global CLI uses [Codex app-server](https://developers.openai.com/codex/app-server/) method `account/rateLimits/read` to read the signed-in subscription, even when included usage is exhausted. Quota reads start no model turns. Checks before starting and steering OpenAI turns always ask Codex directly.
- One server process shares a snapshot for up to 60 seconds or until a future window reset, whichever comes first. Simultaneous refreshes share one read. Responses retain `Cache-Control: no-store`. Use `refresh=true` after switching accounts.
- Every stream receives `quota.snapshot` on connection and on successful refresh, even if percentages are unchanged. Its JSON data contains `type` and `quota`. One timer refreshes the snapshot every 60 seconds while any streams are connected. The last disconnect stops polling. A reconnect sends the latest snapshot. Read history to fill gaps.
- Each OpenAI run completion schedules a refresh even with no subscribers. During an OpenAI run, `account/rateLimits/updated` invalidates the cache and triggers a fresh read for subscribers. The server groups bursts over 500 ms. Ollama runs never trigger quota checks.
- HTTP 401 indicates an invalid local token. HTTP 403 on a remote read can indicate a missing ChatGPT login. A failed refresh clears the cached reading. After a stream opens, `quota.error` contains `status` and `error`. Mark the display stale until the next snapshot. The server retries while connected.

Display `fiveHour.remainingPercent` and `weekly.remainingPercent` separately. Use `fetchedAt` for the sample time and localize each UTC `resetsAt`. A null window or reset is unavailable. Zero remaining is a real value. `ordinaryUsageAllowed` is the separate included-usage flag and can be null.

### Local history

`GET /v1/quota/history` returns samples for the current account, newest first. Follow `nextBefore` using the `before` parameter. The default page has 100 entries and the maximum is 500. Once history exists, reading it can require checking the CLI login and remote account limits at startup, after an account change or after 60 seconds. An account change clears the previous snapshot and closes existing quota streams when detected. Force a refresh after switching accounts.

The private file `<state>/quota.sqlite` retains the latest 43,200 successful monitor readings across accounts, roughly 30 days at one sample per minute. Extra refreshes can shorten that span. Node may print an experimental SQLite warning. The owner can call **DELETE /v1/quota/history** to clear saved samples across accounts. This leaves plan usage unchanged. Monitoring can record new readings immediately.

The database stores normalized quota readings under a hashed account key. It excludes raw account identifiers, credentials, prompts and raw Codex responses. Cache hits, failed reads and internal allowance checks add no rows. Idle periods can have gaps. OpenAI usage from other clients can affect these percentages. History cannot attribute changes to a specific app or recover usage before monitoring began. If saving fails, the server logs a warning and still delivers the live reading.

## Set an Ollama context window

For **POST /v1/runs**, pass an optional positive integer `contextWindow` in tokens. For multipart uploads, put the same property inside the JSON `options` field. In Swagger, choose **Ollama — override the context window**.

```json
{
  "provider": "ollama",
  "model": "gemma4:12b",
  "contextWindow": 131072,
  "prompt": "Summarize the attached document.",
  "attachments": [{"name":"notes.txt","text":"Begin the migration on Monday."}]
}
```

Check **GET /v1/models?provider=ollama** for each model's `contextWindow` (default) and `maxContextWindow` (largest accepted override). The default is 65,536 or the smaller model limit. If Ollama reports no valid limit, both values are 65,536. Omission always uses the default, including when continuing a saved thread. Invalid, oversized or OpenAI overrides return HTTP 400 before inference.

The run response and `run.starting` event report the context window configured for Codex. This setting does not change the Ollama daemon's memory allocation, active runner limits, attachment limits or other applications' requests.

## Troubleshooting on macOS

If a turn reports `sandbox-exec: sandbox_apply: Operation not permitted`, the server may have inherited an outer sandbox that prevents Codex from starting its own sandbox. Text, model discovery, steering and cancellation can still work. Once active runs finish, restart the service from your regular Terminal. This preserves the Codex sandbox and local token. A normal Terminal is also appropriate if the launcher cannot signal the previous process.

```sh
npm run check:isolation
npm run down && npm run up
npm run doctor
```

The isolation check uses synthetic files and the global CLI sandbox in both access modes. It starts no inference. The optional `npm run check:tools` command uses one real Light turn to verify a temporary workspace file read and counts toward your plan.

## Billing and permissions

- OpenAI runs use the existing [Codex ChatGPT login](https://developers.openai.com/codex/auth/). Steerwick never reads or serves the CLI credential file. Codex handles authentication and refresh. No OpenAI API key or separate Platform billing setup is needed.
- The OpenAI process filters inherited OpenAI and Codex API-key variables, requests the built-in OpenAI provider, checks the account type and refuses API-key sessions. It requires a positive `ordinaryUsageAllowed` from Codex before starting or steering. If the CLI lacks this field, update the CLI. There is no API-key fallback.
- OpenAI runs consume the same [plan allowance](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) as your other Codex work. The check is a snapshot. It cannot enforce a spending cap on an active turn or across concurrent clients. Check account-level credit, auto-recharge and overage settings if you want to prevent spending beyond included usage. The server does not change these settings.
- Keep the owner token private. Clients sharing a credential can see each other’s runs. Any credential with run creation rights can invoke tools with the configured Codex permissions. The server listens only on IPv4 loopback, checks Host and Origin, and rejects cross-origin browser requests. Connect through your application backend. Do not publish the port, embed the token in frontend code or accept prompts from untrusted users.
- The workspace for new installations is `~/.steerwick/workspace`. This starts as an empty directory. Commands run under the Codex read-only sandbox by default. Read-only mode does not ensure confidentiality or disable every configured integration. Review your Codex tools and keep sensitive files out of projects you ask the agent to inspect. Approval requests are denied unless you enable manual review and provide an explicit decision.
- To allow edits in a specific working directory, restart from your terminal with the following settings. All clients share the workspace and sandbox. Requests cannot override them. Avoid concurrent edits in the same files.

```sh
npm run down
STEERWICK_WORKSPACE=/absolute/path/to/your/repo STEERWICK_SANDBOX=workspace-write npm run up
```

Set `PORT` to change 8787. Pass the same value to `up`, `down` and `smoke`, and set the matching SDK baseUrl. The operating system or parent process may impose further restrictions.

## Files, skills and run options

The service runs the global npm launcher at `$(npm prefix --global)/bin/codex`. It launches `codex app-server --stdio` and uses [JSON-RPC](https://developers.openai.com/codex/app-server/) for the lifetime of each turn. This allows steering, streaming and cancellation during execution. It does not spawn a separate `codex exec` per message. Check `GET /v1/session` for `cliPath` and `cliVersion`. The API, runs and model discovery all use the same global executable. A missing executable produces an explicit error. The server does not fall back to a bundled desktop CLI or a local npm dependency.

Upgrade Codex once with `npm install --global @openai/codex@latest`. When this replaces the executable at the same path, the next fresh Codex process picks up the upgrade automatically. Existing turns use their original process. If you change npm prefixes or Node installations, restart the service from the desired Terminal environment, preserving your manual review and workspace settings. Run `npm run check:models` to compare the service with your global installation.

For OpenAI, the CLI's live `model/list` response drives both discovery and validation. The default list contains the picker entries for your account, including their reasoning levels, input modalities and available service tiers. `GET /v1/models?includeHidden=true` adds internal entries for diagnostics. A hidden entry is not a supported selection in this API. Use the visible model's `id`, for example `gpt-6.3-astra` if available. A newer release or account change can affect availability. The server never silently substitutes an unknown model. If Codex reports a reroute, the run includes `actualModel` and emits a `model/rerouted` event.

### Attach files in one request

In [Swagger](http://127.0.0.1:8787/docs#/Runs/startRun), open **POST /v1/runs** and select **multipart/form-data** in the request body menu. Enter a prompt, use the **files** picker, and click **Execute**. You can leave **options** blank or enter a JSON object with any optional run settings from the **Start** schema. Keep the prompt in its own field. Set `waitSeconds` to 30 to wait up to 30 seconds for completion.

```sh
curl 'http://127.0.0.1:8787/v1/runs?waitSeconds=30' \
  -H "Authorization: Bearer $(npm run --silent token)" \
  -F 'prompt=Compare the two documents and summarize the changes.' \
  -F 'files=@before.pdf' -F 'files=@after.pdf' \
  -F 'options={"effort":"Medium","webSearch":"disabled"}'
```

Repeat the `files` field for each file. Let your HTTP client set the multipart boundary. Direct files do not create reusable IDs. The same file types and combined limits apply to direct files and any attachments in `options`. The options field is limited to 1 MiB. HTTP 202 includes a run ID for polling or streaming if the turn is still active.

### Reuse a file across requests

In Swagger, open **POST /v1/uploads**, select a file, and execute. Copy its returned `id` into a run's `attachments`. For example, use this JSON with **POST /v1/runs?waitSeconds=30** after replacing the placeholder.

```json
{
  "model": "gpt-6.3-astra",
  "effort": "Light",
  "prompt": "Summarize the main findings and flag uncertain claims.",
  "attachments": [
    { "uploadId": "REPLACE_WITH_UPLOAD_ID" },
    { "name": "focus.txt", "text": "Focus on delivery risk." }
  ],
  "webSearch": "disabled",
  "verbosity": "low"
}
```

The endpoint normally returns HTTP 202 right after acceptance. Optional `waitSeconds` (0–120) waits after start. A terminal result within this interval returns HTTP 200. Check `status` for success or failure. If you receive 202, follow the same run using its ID. Never resubmit simply because a run is still in progress.

- Send one multipart field named `file` per upload. Reuse an upload ID with the same client until its `expiresAt` time, 15 minutes by default. **DELETE /v1/uploads/{id}** evicts it immediately. This only removes the server cache. It cannot retract bytes already sent to Codex.
- A single JSON request can instead include `{"name":"notes.md","text":"..."}` or `{"name":"sample.png","base64":"..."}`. Use standard padded base64 without a data URL prefix. Arbitrary local file paths and remote URLs are rejected. Supply filenames with extensions.
- Up to ten files per message, 8 MiB combined before encoding, and 256,000 combined text characters. The 12 MiB JSON body limit and model context limits also apply. The in-memory upload cache allows 64 entries and about 64 MiB of content. Restarting clears it.
- UTF-8 code, logs, Markdown, CSV and other text files are sent as labeled text. PDF (up to 300 pages), DOCX, PPTX and XLSX use local text extraction. This omits visual layout, embedded images, OCR, speaker notes and spreadsheet recalculation. Worksheets use stored cell values. Upload important charts as separate images. Only submit trusted documents.
- PNG, JPEG, WebP and GIF use native image input. Set optional `detail` to `auto`, `low`, `high` or `original` when supported. WAV and MP3 use native audio input for audio-enabled models. The underlying model can impose stricter encoding or size limits. No separate transcription service is called.

### Select skills and tools

Use **GET /v1/skills** for enabled skill names. Use **GET /v1/integrations** for enabled plugin and callable app IDs. The server resolves names using this workspace's CLI catalog and passes native skill or mention items. Access still depends on sign-in, permissions and the tools available to Codex. A mention can lead to external tool activity. Choose only trusted skills and integrations.

```json
{
  "prompt": "Check the attached documentation notes against OpenAI's current guidance.",
  "skills": ["openai-docs"],
  "attachments": [{ "name": "notes.txt", "text": "Check the model discovery method." }],
  "webSearch": "live",
  "effort": "Medium"
}
```

`POST /v1/runs/{id}/steer` accepts the same `attachments`, `skills` and `mentions` alongside `message`. Use `mentions: ["ID_FROM_INTEGRATIONS"]` for an app or plugin. Model and other turn settings are fixed once the turn starts.

### Other options

| Start field | How it works |
| --- | --- |
| `serviceTier` | Uses standard speed by default. Select an advertised ID such as `priority` for Fast. Faster tiers may consume more plan usage. |
| `webSearch` | Request `disabled`, `cached`, `indexed` or `live` for built-in search. Availability depends on the model and workspace policy. |
| `verbosity` | Request `low`, `medium` or `high` response detail where supported. |
| `reasoningSummary` | Ask Codex for `auto`, `concise`, `detailed` or `none`. The adapter does not stream private reasoning. |
| `mode` | Opt into native experimental `plan` or `default` mode. A proposed plan is returned in `plan`. Plan mode cannot be combined with `outputSchema`. |
| `outputSchema` | Request a JSON object using the CLI's supported JSON Schema subset. Use explicit required properties and `additionalProperties: false`. Read parsed `result` and raw `output`. The adapter also validates the answer locally. A mismatch fails the run with `OUTPUT_SCHEMA_VALIDATION_FAILED`. |
| `persist` | Set true on a new run to save the conversation with Codex. Stored history can include prompts, attachments and model output. Default false. |
| `previousRunId` | Continue the most recent finished, persisted run of a thread in a new turn. The previous model is inherited unless specified. A retained ID survives a restart for the same client, workspace, provider and applicable ChatGPT login. Use the new run ID for the next continuation. |
| `executionTimeoutSeconds` | Set a whole number from 1 to the server maximum. Omit to use that maximum. |

The local schema validator accepts an object root, explicit types, object properties, required keys, boolean `additionalProperties`, arrays with typed items, item counts, string lengths, numeric bounds, scalar enums and constants, titles and descriptions. Use at most 32 KiB, 128 nodes, eight levels and 64 enum values. Unsupported keywords such as references and regular expressions return 400 before starting a turn. Individual models may impose additional limits.

When available, `usage` is the cumulative Codex thread token count including earlier turns. Use `turnUsage` for this turn. Null means a reliable delta was unavailable. It does not measure remaining plan allowance or pricing. The HTTP contract intentionally excludes arbitrary shell execution endpoints, unrestricted configuration overrides, desktop UI operations, changing accounts, cloud delegation and installation of plugins. These are separate administrative or interactive actions.

## Manual review and questions

Every run is non-interactive by default. Codex can perform operations already allowed by its sandbox and configured tools. An operation requiring an extra grant is denied. A pending command cannot be approved by posting a steering message.

To offer manual review, wait for any active work to finish. In a normal Terminal restart with the server switch enabled. The server remains loopback-only. For an app to review its own runs, grant it `requests:read` and `requests:respond` in addition to its run scopes. Only grant these to trusted clients. An approval can allow access beyond the normal sandbox.

```sh
npm run down
STEERWICK_MANUAL_REQUESTS=1 npm run up
```

Verify `manualRequests: true` through **GET /v1/session**. Use `npm run down && npm run up` without that environment variable to turn the feature off. A run still requires the explicit opt-in below.

```json
{
  "prompt": "Ask me which report format I want before planning the export.",
  "interaction": "manual",
  "requestTimeoutSeconds": 120,
  "mode": "plan"
}
```

1. Watch for `request.pending` in the event stream, or check the run's `pendingRequests` count. Its status stays `running`. HTTP waits and the SDK's `run` and `wait` functions return early if an answer is needed.
2. Call **GET /v1/runs/{id}/requests**. Present the complete details, including command, cwd, file changes, requested permissions, or question choices, to the reviewer. Treat displayed text as untrusted. Do not approve based on a model's recommendation.
3. Call **POST /v1/runs/{id}/requests/{requestId}/respond** using a single decision below. For answers replace `q1` with the actual question ID. Send all question IDs in the same reply. Choose exact labels when free text is unavailable. A question can also represent consent for an external action. Never put passwords, tokens or credentials in an answer.
4. Continue monitoring. Requests expire after 120 seconds by default (configurable from 5 to 600). Expired, cancelled or resolved actions cannot be approved afterwards. Handle HTTP 409 by refreshing the pending list. A declined action does not necessarily end the run.

| Reviewer choice | JSON body |
| --- | --- |
| Decline this request | `{"decision":"decline"}` |
| Approve the specific operation | `{"decision":"approve"}` |
| Answer the question | `{"decision":"answer","answers":{"q1":"CSV"}}` |

A command or file change can only be approved once. A permission approval grants the exact requested filesystem/network profile for the current turn. There is no permanent grant. Incomplete command requests, missing file diffs, secret input fields, MCP forms and unknown request types are refused. Request details and answers are omitted from the adapter's activity logs. Codex can retain answers in saved threads.

Blocking questions use the native response channel. Some CLI models instead issue asynchronous questions. The adapter marks these `asynchronous: true` and sends answers via steering while the turn is active. These questions do not pause the model. A timeout dismisses the question without sending an answer. The turn can also finish before the deadline. If a model asks in plain prose, reply via steering while active or with a new turn in a saved thread after completion.

### Test a command approval in Swagger

Use the [local Swagger UI](http://127.0.0.1:8787/docs). After authorizing with the local token, execute **GET /v1/session** and confirm that `manualRequests` is true. Each test uses one real Codex turn.

1. In [POST /v1/runs](http://127.0.0.1:8787/docs#/Runs/startRun) set `waitSeconds` to 30. Choose **Manual approval test (decline first)** in **Examples**, then **Execute**. Copy the response's `id`, which identifies this run.
2. In [GET /v1/runs/{id}/requests](http://127.0.0.1:8787/docs#/Runs/listRequests), paste the run ID and execute. Check that the request has kind `command` and inspect the entire `details.command`. Expect `printf APPROVAL_TEST`, possibly wrapped in a shell invocation. Copy `requests[0].id`. If the list is empty, check the run status. A model may finish without requesting review.
3. In [POST /v1/runs/{id}/requests/{requestId}/respond](http://127.0.0.1:8787/docs#/Runs/respondToRequest), fill in both IDs and choose **Decline (safe test)**. Execute within 120 seconds of the request appearing.
4. In [GET /v1/runs/{id}/events](http://127.0.0.1:8787/docs#/Runs/listEvents), check for `request.pending` then `request.declined`. A new run is required to test another decision. If you leave the request unanswered, expect `request.expired`. Resubmitting a resolved decision returns HTTP 409.
5. To confirm the default, select **Non-interactive (default)** in POST /v1/runs. A run without the interaction field should show `interaction: "none"` and `pendingRequests: 0`.

## Reliable starts and time limits

For **POST /v1/runs**, generate an optional `Idempotency-Key` header once per logical start. Use 1–128 letters, digits, dots, underscores, colons or hyphens. Reuse the key, credential and identical request if a response is lost. JSON property order can vary. File names, contents, order and upload IDs matter. Concurrent duplicates return one run ID. Changing the input gives 409. A missing original run gives 410. An ambiguous provider failure can return `START_UNCERTAIN` on retry. Inspect recent runs before trying again. The server retains up to 4,096 keys for 24 hours in memory. Keys expire on restart. Unkeyed starts are independent.

`waitSeconds` controls the HTTP wait. `requestTimeoutSeconds` controls each manual request. `executionTimeoutSeconds` counts from the successful turn start, including approval waits. On expiry, the service closes pending requests, interrupts the turn and allows three seconds for completion before closing the worker. The final status is `timed_out`. Cancellation cannot roll back tool actions.

Six runs can execute at once. Two additional CLI slots serve discovery and one serves quota. There is no waiting queue. For HTTP 429, inspect `code` for the cause and honor `Retry-After` when present. Errors include `error`, `code` and optional `retryAfterSeconds`. A failed run can include `errorCode`.

## API

[OpenAPI 3.1 JSON](http://127.0.0.1:8787/openapi.json) is also in `openapi.json`. Send the local bearer token to all /v1 routes. Use JSON for request bodies. A run corresponds to one turn. By default it creates an ephemeral thread. A steering message appends new input to that exact turn using [turn/steer](https://developers.openai.com/codex/app-server/). A completed turn cannot be steered. Use previousRunId to continue a saved conversation.

| Method | Path | Result |
| --- | --- | --- |
| GET | /health | Local HTTP liveness |
| GET | /v1/monitor | Read-only aggregate activity by provider across clients of this process |
| GET | /v1/capabilities | CLI version, provider readiness, features and execution limit |
| GET | /v1/session | Login, included usage flag, sandbox and workspace |
| GET | /v1/quota | Five-hour and weekly OpenAI usage, optional `refresh=true` |
| GET | /v1/quota/stream | Live snapshots and refresh errors via SSE |
| GET | /v1/quota/history | Page through local samples with `limit` and `before` |
| DELETE | /v1/quota/history | Owner only, clear all local subscription history |
| GET | /v1/providers | Supported providers and default |
| GET | /v1/models | Model catalog and effort levels for the selected provider |
| GET | /v1/skills | Enabled workspace skills |
| GET | /v1/integrations | Enabled plugins and callable apps |
| POST | /v1/uploads | Cache one file in memory and get an ID |
| DELETE | /v1/uploads/{id} | Evict an upload |
| POST | /v1/runs | Start a turn with optional waiting, attachments, skills and model settings |
| GET | /v1/runs | Recent runs, newest first |
| GET | /v1/runs/{id} | Status, model, effort, IDs and eventual output or error |
| DELETE | /v1/runs/{id} | Remove a finished record, optionally with `deleteLog=true` |
| POST | /v1/runs/{id}/steer | Send a message during the active turn |
| GET | /v1/runs/{id}/requests | Inspect pending manual requests |
| POST | /v1/runs/{id}/requests/{requestId}/respond | Submit a decision or answer |
| POST | /v1/runs/{id}/cancel | Request interruption, then check for a terminal status |
| GET | /v1/runs/{id}/events | Poll events with after and limit |
| GET | /v1/runs/{id}/stream | Follow server-sent events with after or Last-Event-ID |

```sh
base=http://127.0.0.1:8787
auth="Authorization: Bearer $(npm run --silent token)"
curl -sS -H "$auth" "$base/v1/models"
curl -sS -H "$auth" -H 'Content-Type: application/json' \
  -d '{"prompt":"Draft setup instructions for a simple notes app.","effort":"Light"}' "$base/v1/runs"

# Set id to the returned run id while the turn is running.
id=REPLACE_WITH_RUN_ID
curl -sS -H "$auth" -H 'Content-Type: application/json' \
  -d '{"message":"Prioritize the commands a new user will run."}' "$base/v1/runs/$id/steer"
curl -N -H "$auth" "$base/v1/runs/$id/stream"
curl -sS -H "$auth" "$base/v1/runs/$id"
logs=$(npm run --silent steerwick -- paths | node -p "JSON.parse(require('fs').readFileSync(0)).logs")
tail -f "$logs/$id.jsonl"
```

Each SSE data field is an Activity object. Save its `seq` and reconnect with `?after=SEQ`. Streams close on terminal status. Closing a stream leaves the run active. HTTP 410 indicates unavailable replay. Check the current run and account for any missing events. The SDK reconnects interrupted activity streams with bounded retries and raises `EventCursorExpiredError` for a replay gap.

## Data and retention

Up to 100 recent runs and 4,000 events per run are held in memory. Restarting clears these results. With `persist: true`, the adapter saves minimal metadata in `<state>/runs.sqlite`. Restored records have `restored: true` and lack previous text and event replay. Unfinished saved work becomes `interrupted` after shutdown or detection of an exited worker service. The adapter never replays a command or restores approval grants. Only the latest saved turn can be continued. Deleting it does not reopen an older turn.

Existing installations keep their original settings and paths. The table shows defaults for new installations. See [configuration compatibility](MIGRATION.md).

| Server setting | Default | Effect |
| --- | --- | --- |
| `STEERWICK_STATE_DIR` | `~/.steerwick/state` | Private credentials, databases and logs |
| `STEERWICK_WORKSPACE` | `~/.steerwick/workspace` | Existing directory for custom workspaces, separate from private state |
| `STEERWICK_HISTORY_DAYS` | 30 | Saved run metadata retention, 1–3,650 days |
| `STEERWICK_LOG_DAYS` | 0 | No automatic run log deletion. Set 1–3,650 days to prune |
| `STEERWICK_UPLOAD_SECONDS` | 900 | In-memory upload lifetime, 1–86,400 seconds |
| `STEERWICK_MAX_RUN_SECONDS` | 3,600 | Default and maximum execution time, 1–86,400 seconds |

History and run logs are pruned at startup and daily. Activity logs in `<state>/logs/<run-id>.jsonl` contain timestamps, sequence numbers, provider, model, effort, item types, status, text lengths and command exit codes when present. They exclude prompt bodies, message text, raw commands, tool output and credentials. Manage service diagnostics in `<state>/logs/server.log` separately. Deleting adapter records, logs or uploads leaves any CLI-managed conversations and provider data under their own controls.

## Python SDK

In a Python 3.9+ virtual environment run `python -m pip install ./python` or install the wheel in `release/`. The client uses the standard library at runtime. With a dashboard token supplied as `STEERWICK_TOKEN`, this example reads local activity without starting a model turn.

```python
import os
from steerwick import SteerwickClient

client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
for group in client.get_monitor()["providers"]:
    print(group["provider"], group["active"], group["pendingRequests"])
```

See the [Python guide](python/README.md) for model selection, direct attachments, streaming, approvals, timeouts and retry handling. Use a separate credential with run permissions for agent work.

## TypeScript and JavaScript SDK

From a sibling Node project, run `npm install ../steerwick/sdk` or adjust the relative path to your checkout. To make a portable archive, run `npm pack -w sdk` in the server project and install the resulting tgz. See [the SDK guide](sdk/README.md) for a streaming example. Set `STEERWICK_TOKEN` in your local backend environment to the token returned by `npm run --silent token create myapp runs:create,runs:read`. Keep it out of browser bundles and source control.

```js
import { SteerwickClient } from 'steerwick-client'

const client = new SteerwickClient({
  token: process.env.STEERWICK_TOKEN
})
const run = await client.startRun({ prompt: 'Summarize these notes. The launch is next Tuesday.', effort: 'Medium' })
const result = await client.wait(run.id)
console.log(result.status, result.error ?? result.output)
```

## Develop and test

- `npm run generate` writes the contract from `scripts/spec.js`, generates Python routes and types, generates TypeScript types and compiles the TypeScript SDK. The server registers routes from this contract. Restart it after changing the contract.
- `npm test` runs offline tests with a fake Codex transport and real HTTP requests. It validates OpenAPI and exercises the Python SDK with Python 3.9+ on PATH. Run `npm run test:python` for Python unit tests.
- `npm run check:models` compares the current API and global CLI model lists, effort settings, service tiers and input modalities without starting a model turn.
- `npm run smoke` uses one real Codex turn against the running server to verify model discovery, steering, event replay and the final answer. It counts against your allowance.

Read the [changelog](CHANGELOG.md) for the latest preview. See [contributor instructions](CONTRIBUTING.md) for clean builds, source archives, packaged SDK tests and dependency [notices](THIRD_PARTY_NOTICES.md).
