# Build personal apps with Steerwick’s Local AI Agent Platform

[Overview](../README.md) · [First app with curl](first-app.md) · [Conversations](conversations.md) · [Python](../python/README.md) · [TypeScript](../sdk/README.md) · [OpenAPI](../openapi.json) · [Security](../SECURITY.md)

Build your own AI experiences. Stay in control.

Use one Steerwick installation to power a desktop app, a script or the backend of a local web app. You build the interface and decide what the user can ask for. Steerwick manages the agent runs, file permissions, progress events and requests for human review. The official Codex CLI handles the agent runtime and your ChatGPT login.

This guide builds toward two apps on the same Mac. A **report writer** can create drafts. A **research assistant** can inspect notes in a separate directory. Both can use OpenAI through an eligible ChatGPT plan or an installed Ollama model. Choose a provider per run based on where you want the model to process your files.

| If you are building… | Start with… | Then add… |
| --- | --- | --- |
| A personal chat app | [Conversations for OpenAI and Ollama](conversations.md) | Stable chat IDs, saved preferences and optional transcripts |
| An app with its own chat storage | [Multi-turn standalone runs](multi-turn.md) | Save the latest run ID yourself |
| A desktop utility or automation | [Python SDK](#desktop-app-or-script) | A dedicated workspace and a progress view |
| A local web app | [TypeScript SDK on the backend](#local-web-app) | Live steering, cancellation or a review screen |
| An app in another language | [REST walkthrough](first-app.md) and [OpenAPI](../openapi.json) | A client for the event stream |
| A menu bar widget | [Monitoring grants](#choose-grants) | [Activity and quota displays](../README.md#local-monitoring-dashboard) |

Use [Swagger UI](#test-in-swagger) to try a request before writing client code. See the [architecture diagram](architecture.md#platform-boundaries) for the boundary between your app, Steerwick, Codex and the provider.

## In this guide

1. [Install and start](#install-and-start)
2. [Configure the server](#configure-the-server)
3. [Create and manage tokens](#create-and-manage-tokens)
4. [Choose grants](#choose-grants)
5. [Configure two applications](#configure-two-applications)
6. [Choose a workspace and sandbox for a run](#choose-a-workspace-and-sandbox-for-a-run)
7. [Build a client](#build-a-client)
8. [Test in Swagger](#test-in-swagger)
9. [Handle permissions and failures](#handle-permissions-and-failures)

## Install and start

Use an ordinary macOS Terminal, Node.js 22.19 or later, npm and a global npm installation of Codex. Run the following from the checkout. Skip the global install if already installed.

```sh
npm install --global @openai/codex
codex --version
npm ci --ignore-scripts
npm run generate
npm run check:isolation
```

Confirm both synthetic checks pass before using real documents. For OpenAI, check `codex login status` and sign in with ChatGPT using `codex login` if needed. For Ollama, start it locally and check `ollama list` for an installed model that supports tools and completion. Only your chosen provider needs to be ready.

```sh
npm run up
curl --disable --noproxy '*' -fsS http://127.0.0.1:8787/health
npm run doctor
```

The default server permits read-only runs in `~/.steerwick/workspace`. Health returns `{"status":"ok"}`. Doctor probes both providers and may contact OpenAI. To avoid remote discovery use `GET /v1/access` and `GET /v1/models?provider=ollama`. None of these checks submits a model prompt.

| Command | When to use it |
| --- | --- |
| `npm run up` | Start the background process. An existing process keeps its current settings. |
| `npm start` | Run in the foreground and watch diagnostics. Use Ctrl+C to stop. |
| `npm run down` | Stop the matching process. Wait for work to finish first. |
| `npm run --silent steerwick -- paths` | Inspect paths and settings resolved from the current shell. For the running process check `GET /v1/access`. |
| `npm run --silent steerwick -- --version` | Check the checkout version. Compare it with `serverVersion` in `GET /v1/capabilities`. |
| `npm run check:models` | Compare OpenAI model discovery to the global CLI. |
| `npm run smoke` or `npm run check:tools` | Optional live OpenAI checks. Each uses plan allowance. |

### Upgrade an existing installation

1. Finish or cancel active work. Stop every instance using the same state directory, including servers on other ports. Use `npm run down` with each instance's port and settings. Stop foreground servers in their own terminals.
2. Locate the private state directory with `npm run --silent steerwick -- paths`. Back it up privately while stopped, preserving permissions. It contains credentials. Keep the backup outside app workspaces and source control. Codex manages its own saved threads separately.
3. Install the updated server and SDKs. Keep the same state directory, primary workspace and existing app credentials. Start the server with your usual settings. Conversation tables are added to `runs.sqlite`. Existing saved standalone runs remain available through [their original continuation API](multi-turn.md). They are not imported as managed chats.
4. Verify the running version and `features.conversations` in `GET /v1/capabilities`. Check `features.transcripts` before offering transcript storage. Discovery can contact both providers. Existing app tokens keep their scopes. Create a dedicated token for a new chat app.

Avoid mixing server versions against one state directory. Older servers cannot operate on the separate managed run records. To roll back, stop all instances first and use a compatible, private pre-upgrade snapshot. Restoring older state can reinstate revoked tokens, lose newer records and leave saved continuation pointers behind Codex's actual history. Review grants and reconcile any work done since the snapshot before submitting another turn.

## Configure the server

These are environment variables. Set them in your shell or launcher. A one-command assignment applies to that invocation. Repeat it on the next start or keep your non-secret settings in a private startup script outside agent workspaces. Steerwick does not automatically read a `.env` file.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | IPv4 loopback port, 1–65535. Use the same port for start, stop, diagnostics and your SDK base URL. |
| `STEERWICK_STATE_DIR` | `~/.steerwick/state` | Owner-only storage for tokens, logs, PID markers and databases. Use the same setting in token and service commands. Changing it selects a different credential store. |
| `STEERWICK_WORKSPACE` | `~/.steerwick/workspace` | Primary workspace for the owner and apps without a pinned folder. Steerwick creates the default. A custom directory must exist. |
| `STEERWICK_WORKSPACE_ROOTS` | Unset | Additional existing absolute directory trees separated by `:` on macOS. The primary directory stays allowed. |
| `STEERWICK_CORS_ORIGINS` | Unset | Same-origin by default. Use a comma-separated list of exact browser origins or `*` for every origin. Protected routes require a scoped bearer token. |
| `STEERWICK_SANDBOX` | `read-only` | Server limit and owner default. The other supported value is `workspace-write`. |
| `STEERWICK_MANUAL_REQUESTS` | Off | `1` enables review for runs that request `interaction: "manual"`. Other runs stay non-interactive. |
| `STEERWICK_WEB_ALLOW` | Unset | Exact public hostnames or IPs for [approved web access](#approved-web-access) on explicitly selected turns. |
| `STEERWICK_WEB_BLOCK` | Unset | Comma-separated hostnames or IPs to exclude. Takes precedence over the allowlist. |
| `STEERWICK_AUTO_SKILLS` | Off | `1` enables [automatic skill selection](#automatic-skill-selection) for every app when a turn omits `skills`. |
| `STEERWICK_MAX_RUN_SECONDS` | `3600` | Execution limit and default in seconds, 1–86400. Each run may request a shorter deadline. |
| `STEERWICK_UPLOAD_SECONDS` | `900` | In-memory reusable upload lifetime, 1–86400 seconds. |
| `STEERWICK_HISTORY_DAYS` | `30` | Retention of saved runs, chat messages and idle conversations, 1–3650 days. [Retention details](conversations.md#retention-and-deletion). |
| `STEERWICK_TRANSCRIPTS` | Enabled | Set to `0` to prevent new transcript storage. Metadata mode is the default for each chat. This switch does not erase previously saved text or prevent native Codex persistence. |
| `STEERWICK_LOG_DAYS` | `0` | Zero disables automatic run log deletion. Use 1–3650 days to prune. |
| `STEERWICK_TOKEN` | App supplies it | Local bearer credential for client code and bundled scripts. Pass it to an SDK constructor. This variable does not configure server authentication. |
| `CODEX_HOME` | CLI default, usually `~/.codex` | Optional CLI-managed configuration and credentials directory. Keep it outside all workspace roots. |

For a custom port, use `PORT=8790 npm run up` and `PORT=8790 npm run down`. Client URLs then start with `http://127.0.0.1:8790`. Keep the listener private. Do not expose it via tunnels or shared proxies.

## Approved web access

Both providers support live lookups through the same opt-in setting. Start with a short list. Stop an existing instance after its runs finish and keep your other startup settings.

```sh
STEERWICK_WEB_ALLOW='www.bing.com,html.duckduckgo.com,news.google.com,en.wikipedia.org,developer.mozilla.org' \
STEERWICK_WEB_BLOCK='example.org' \
npm run up
```

Use comma-separated **exact hostnames or public IP literals**. Add each desired subdomain and redirect destination separately. Omit schemes, paths, wildcards, ports and CIDR ranges. Block entries win, including parent domains of listed hosts. Literal IP rules apply to IP destinations. Block a hostname by name to exclude it regardless of address. Private, loopback and link-local IPs cannot be approved. An empty effective list turns the feature off. Restart after editing either setting.

1. Check `GET /v1/capabilities` for `features.approvedWeb`. Any client with permission to submit a turn can request the configured policy. Clients cannot supply their own list.
2. In Chat, click the globe in the composer for **Web · Once**. Choose **Remember for this chat** to keep it on. Click **Web · Chat** to revoke it. In Swagger, choose **Search approved news sites** under **POST /v1/runs**. For a conversation, send the same `webSearch` value on the message alongside `expectedRevision`. For multipart, put it inside `options`.
3. Choose the policy before sending. Steering keeps the current policy. Omit manual review and app mentions on approved turns. Requests for approved search when disabled return 403. Conflicting options return 400.

```json
{
  "provider": "ollama",
  "model": "gemma4:12b",
  "sandbox": "read-only",
  "webSearch": "approved",
  "prompt": "Find one current astronomy headline and cite the publisher, date and link."
}
```

For OpenAI, change `provider` to `openai` and omit the model or choose one from discovery. OpenAI's existing `live` option uses provider-hosted search and does not enable command networking.

### Remember access in one conversation

When both `features.conversationWeb` and `features.approvedWeb` are true, offer a separate opt-in. Send `approvedWeb: true` in `POST /v1/conversations` or use `PATCH /v1/conversations/{id}` with the latest revision, for example

```json
{ "expectedRevision": 3, "approvedWeb": true }
```

Future messages that omit `webSearch` request the current approved list. Send `webSearch: "disabled"` on one message to skip search once. To revoke the saved preference, PATCH with `approvedWeb: false` and the current revision. This restores provider defaults. OpenAI's provider-hosted search has separate settings. Changes apply to future runs. Other conversations and standalone runs are unaffected.

### Search results and Activity

| Approved host | Steerwick MCP search source |
| --- | --- |
| `www.bing.com` | Web results via RSS |
| `html.duckduckgo.com` | DuckDuckGo web results |
| `news.google.com` | News headlines via RSS |
| `en.wikipedia.org` | Wikipedia title search |

The helper tries the requested source first. On failure or no relevant matches it tries Bing, DuckDuckGo and Google News in that order, skipping unapproved and already attempted engines. Wikipedia requires an explicit reference query. Filtering and ranking use query terms, including explicit tickers and site filters. Search coverage and freshness vary.

The model receives the same report in MCP `structuredContent` and JSON text. `results` contains up to six titles and links plus descriptions, publishers and dates when supplied. `source` identifies a successful engine and `attempts` reports diagnostics. An empty `results` array means no usable matches. For social sentiment, ask for multiple independent dated original posts. Headlines and snippets alone cannot establish it.

Check `run.webSearch` for the effective mode. Inspect SSE `webTool` events and the last 32 completed calls in `run.webTools` for observed tools, status, engine attempts and counts. These records omit raw search queries and results. A completed tool call can have zero matches. Responses, transcripts and Codex threads may contain sources or queries.

Other approved hosts are available to proxy-aware commands such as `curl -fsSL --max-time 15`. Check the exit code before piping output into filters. A result link is not an automatic grant to open that site. Sites can rate-limit or reject requests. The helper uses fixed HTTPS endpoints, no redirects and a bounded response. No additional search key is needed.

Queries and data sent to approved hosts leave the computer even with local inference. The host list is included in the turn context. Use public hostnames and avoid sensitive content. The [Codex network proxy](https://developers.openai.com/codex/permissions/) limits sandboxed commands. External MCP servers, plugins, hooks and provider-side tools have independent permissions. This setting is separate from browser CORS, generated-app previews and file permissions. Run `npm run check:isolation` after CLI changes.

## Inspect run activity

Check `features.runActivity` before displaying inspection controls. The app must own the run and hold both `runs:read` and `conversations:read`. Managed OpenAI runs require the original account. Use the run ID from the send response.

| Interface | Read the current snapshot |
| --- | --- |
| REST | `GET /v1/runs/{id}/activity` |
| Python | `client.get_run_activity(run_id)` |
| TypeScript | `await client.getRunActivity(runId)` |

For a managed conversation, ask before enabling tool inspection. Pass `inspectTools: true` at creation or PATCH the idle conversation using its latest revision. For example, this request enables inspection for future turns on a metadata-only chat.

```json
{ "expectedRevision": 3, "inspectTools": true }
```

- **Sources** appear in `calls[].sources` when Steerwick approved search returns results. They include clickable HTTP(S) links, titles and available descriptions, publishers and dates. A result was returned to the model. It may never have been opened or cited. Provider-native tools may omit results entirely.
- **Inspection** adds the observed shell command, working directory, tool names, arguments, file changes and available text output, duration and exit code. Refresh while the view is open. Output appears on completion. This describes reported Codex actions and cannot establish all operating system activity. Approval answers and private reasoning are excluded.
- **Storage** defaults to memory for recent runs. Only managed conversations with inspection and transcript history enabled save detailed activity after completion. `retention` is `memory`, `transcript` or `unavailable`. Inspecting a run cannot recover previously discarded details. Disabling inspection or switching to metadata purges saved activity. Deletion and history expiry apply. A server with transcripts disabled does not read or write saved snapshots.
- **Limits** keep up to 64 calls within 128 KiB per snapshot, with up to 8,192 characters of command, argument or output text per field. `truncated` flags omitted calls. Oversized fields include a truncation marker. Saved snapshots have a separate 16 MiB per-app budget. Older ones are evicted first.
- **Privacy** matters even on a local computer. Output can include private files, tokens and personal information. Common secret patterns are masked on a best-effort basis. Render text literally and never execute a returned command or automatically fetch a link. These details stay out of the JSONL activity logs, SSE and ordinary run summaries.

## Browser access

A page at `http://localhost:8000` and an API at `http://127.0.0.1:8787` have different origins. For a trusted local development page, start Steerwick with the exact origins you use. Stop an existing service first and keep your usual workspace, sandbox and approval variables when restarting.

```sh
STEERWICK_CORS_ORIGINS='http://localhost:8000,http://127.0.0.1:8000' npm run up
```

To allow **any origin**, including unrelated websites, use the following setting.

```sh
STEERWICK_CORS_ORIGINS='*' npm run up
```

Unset the variable and restart to restore same-origin access. This option covers `/health`, `/openapi.json` and `/v1/*` including streams. Swagger UI and Dashboard remain same-origin. The server still binds to IPv4 loopback and verifies Host. Cross-origin protected operations require an explicit scoped app bearer token and reject the owner token. Use `credentials: 'omit'`. The server handles OPTIONS preflight for GET, POST, PATCH and DELETE and allows Authorization, Content-Type, Idempotency-Key and Last-Event-ID. Browser local-network permissions may also apply.

Any allowed site can read public discovery responses and can use a token it obtains. Keep tokens out of generated HTML, JavaScript bundles, URLs and storage. Prefer a trusted application backend with narrow session-protected routes. Steerwick Chat's managed previews need no CORS setting.

## Create and manage tokens

Three credentials have different jobs.

- **Codex login** belongs to the CLI. Your app never needs to extract a ChatGPT token. OpenAI runs use the signed-in account's eligible plan allowance. Ollama runs use the local model.
- **Steerwick owner token** is available with `npm run --silent token`. This prints a secret. Reserve it for local administration. It can use all server roots, run with the server's maximum sandbox and clear quota history. Owner runs and uploads have their own identity.
- **App token** is a revocable bearer credential with its own ID, scopes and optional folder and mode. Create a separate one for every application. Anyone with the value can exercise its grants.

```sh
npm run --silent token -- --help
npm run --silent token -- create usage
npm run --silent token -- create notes discovery:read,runs:create,runs:read
npm run --silent token -- list
npm run --silent token -- revoke REPLACE_WITH_CLIENT_ID
```

The `--` after `token` passes subsequent arguments to Steerwick. Keep it when specifying `--workspace` so npm does not interpret that option itself. Use a single comma-separated scope argument without spaces. Omitting scopes grants only `quota:read`. A list you provide replaces that default.

Creation prints a JSON object. Newly issued app tokens begin with `sw_`. Send the whole value in the `Authorization: Bearer <token>` header. Save its `token` field once in a local secret store such as macOS Keychain. The `id` is for revocation. The `name` is a label and may repeat. Listing shows grants and IDs without secrets. The server stores a digest for each app credential. Reissuing a token creates a new identity that cannot continue another token's conversation. Finish or cancel work and remove unwanted records before revoking. Revocation stops future access and closes streams. Already started work can continue.

For a temporary development shell, capture the credential directly without printing it. Run this from the checkout.

```sh
export STEERWICK_TOKEN="$(npm run --silent token -- create notes \
  discovery:read,runs:create,runs:read,runs:cancel |
  node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).token")"
```

Use `unset STEERWICK_TOKEN` when finished. Avoid putting secrets in command history, screenshots, prompts, git, browser bundles, URLs or logs.

## Choose grants

A scope allows an API operation. A workspace limits which files the worker can use. The sandbox controls whether the worker can edit them. For example, `runs:read` allows polling an existing run. It grants no ability to start an agent to read a file.

| Grant | What it permits | When to add it |
| --- | --- | --- |
| `discovery:read` | Inspect own access, capabilities, session, providers, models, skills and integrations | App setup, provider picker, policy checks |
| `conversations:read` | List and inspect owned chat metadata. Combine with `runs:read` for history and streams and `runs:steer` for the chat steering route. | Chat sidebar, reopen or live controls |
| `conversations:write` | Create and edit chat settings. Combine with `runs:create` for new chat messages. | Chat creation, renaming, preferences and sending |
| `conversations:delete` | Remove a chat and its managed runs in conjunction with `runs:delete` | Confirmed deletion of idle chats |
| `runs:create` | Start a new turn, including direct attachments and multipart files | Any app that asks an agent to work. Can invoke tools and consume plan usage. |
| `runs:read` | List own runs, fetch status and results, poll or stream events | Progress view, SDK wait helpers and result retrieval |
| `runs:steer` | Send input to an active turn owned by this credential | A follow-up box while work is running |
| `runs:cancel` | Interrupt an active turn owned by this credential | Stop button |
| `runs:delete` | Remove a finished standalone record and optionally its activity log. Managed runs are deleted with the whole chat. | History controls |
| `uploads:write` | Create or clear reusable upload IDs | Reusing files across calls. Direct multipart submissions use the same grants as a JSON send. |
| `requests:read` | Inspect pending questions, command details and proposed changes | Trusted review UI |
| `requests:respond` | Answer, approve or decline a pending request | Trusted human review only. Approval can allow actions beyond the ordinary sandbox. |
| `quota:read` | Read and refresh OpenAI quota, history and stream for the current account | Subscription gauge. This is the default when no list is supplied. |
| `monitor:read` | See aggregate activity across clients in this server process | Local status bar or dashboard. Excludes prompts, answers and run IDs. |

`GET /health` is public on loopback. `DELETE /v1/quota/history` requires the owner. There is no grant named `owner` for apps. Each protected operation in [OpenAPI](../openapi.json) records its requirements under `x-required-scope`. A string specifies one grant. An array requires **all** listed grants. Scopes do not imply one another. For example, a client can start work without being able to retrieve its eventual answer.

### Run receipts

A token with only `runs:create` can start work. It receives a `RunReceipt`, even if the model finishes before the POST returns. The same policy applies to multipart submissions, `waitSeconds`, idempotent retries, steering, cancellation and responses to approval requests. Each operation still needs its own grant. An example of a completed receipt follows.

```json
{
  "id": "c2e24f90-731b-4c9e-a38b-9e89a64bf283",
  "provider": "ollama",
  "status": "completed",
  "startedAt": "2026-12-29T15:00:00Z",
  "finishedAt": "2026-12-29T15:00:02Z"
}
```

Active receipts omit `finishedAt`. Only the owner for its own runs or the originating app with `runs:read` gets the full `Run`, including available output, plans, structured results, errors, workspace, thread IDs and usage. Polling and event streams require read access. A create-only credential can still invoke tools, change files within its sandbox and consume usage. Treat `requests:read` separately because proposed actions and questions may contain sensitive details.

### Common combinations

| Application | Scope list |
| --- | --- |
| Local dashboard with both panels | `quota:read,monitor:read` |
| Basic request and result | `runs:create,runs:read` |
| Basic managed chat | `conversations:read,conversations:write,runs:create,runs:read` |
| Chat with provider picker, live steering, stop and deletion | `discovery:read,conversations:read,conversations:write,conversations:delete,runs:create,runs:read,runs:steer,runs:cancel,runs:delete` |
| Assistant with model selection, progress, steering and stop | `discovery:read,runs:create,runs:read,runs:steer,runs:cancel` |
| Human review client | `discovery:read,runs:create,runs:read,runs:cancel,requests:read,requests:respond` |

## Configure two applications

Keep the primary workspace small and separate. Add two sibling folders so neither app can reach the other's files through a parent grant. Avoid using your home directory or a broad documents folder as an allowed root. Keep private state, Codex configuration, service code and logs outside the directories given to agents.

```sh
reports="$HOME/Documents/SteerwickApps/Reports"
research="$HOME/Documents/SteerwickApps/Research"
mkdir -p "$reports/drafts" "$research"

# After active runs finish
npm run down
STEERWICK_WORKSPACE_ROOTS="$reports:$research" \
STEERWICK_SANDBOX=workspace-write \
npm run up

npm run --silent token -- create reporter discovery:read,runs:create,runs:read \
  --workspace "$reports" --sandbox workspace-write

npm run --silent token -- create researcher discovery:read,runs:create,runs:read \
  --workspace "$research" --sandbox read-only
```

The token command checks the folder locally and records its physical path. The running server checks its own allowed roots on use. Creating a token cannot add a new server root. When the server already allows the folder you can issue or revoke credentials without restarting.

Set `STEERWICK_TOKEN` in your local app's environment to the reporter's token value. Keep shell tracing off. The curl examples read the header from standard input and bypass proxies and local curl configuration. To inspect the effective configuration without a model call, use the same app credential that will start the run.

```sh
printf 'Authorization: Bearer %s\n' "$STEERWICK_TOKEN" |
  curl --disable --noproxy '*' -H @- -fsS \
  http://127.0.0.1:8787/v1/access
```

Example output with a shortened illustrative absolute path follows.

```json
{
  "owner": false,
  "scopes": ["discovery:read", "runs:create", "runs:read"],
  "workspace": "/projects/Reports",
  "workspaceRoots": ["/projects/Reports"],
  "sandbox": "workspace-write",
  "serverSandbox": "workspace-write",
  "manualRequests": false
}
```

Compare this with the researcher token. Its `workspaceRoots` contains only its research directory and `sandbox` is `read-only`. No OpenAI login or running Ollama process is needed for this check.

## Choose a workspace and sandbox for a run

| Setting | `read-only` | `workspace-write` |
| --- | --- | --- |
| Read ordinary workspace files | Yes | Yes |
| Read installed skill bundles allowed for the turn | Yes, read-only | Yes, read-only |
| Create, change or delete ordinary workspace files | No | Yes, subject to OS and CLI restrictions |
| Select an unrelated directory in the request | No | No |
| Direct network access by sandboxed commands | Disabled | Disabled |

There is no unrestricted mode. These settings govern Codex's local command sandbox. Connected tools, a separately approved action or another local process may have wider access. Steerwick and your apps share one OS account. Only run trusted apps and review project configuration, hooks and tools before authorizing a directory.

| Server maximum | Token setting | New run without `sandbox` | Request for `workspace-write` |
| --- | --- | --- | --- |
| `read-only` | Any | `read-only` | 403 |
| `workspace-write` | Omitted or `read-only` | `read-only` | 403 |
| `workspace-write` | `workspace-write` | `workspace-write` | Allowed |

- Omitting `--workspace` gives an app the primary workspace tree. Extra roots require an explicit grant. A parent grant includes descendants. Avoid overlapping trees if you want separation.
- For a new run, omit `workspace` or use `"."` to select the app root. Use `"drafts"` or an existing absolute path inside the grant for a narrower run. Directories must exist. Shell expansion, parent segments, unavailable folders and symlink escapes are rejected. Use the canonical path returned by `GET /v1/access`.
- A standalone run inherits the effective mode when `sandbox` is omitted. Set `"read-only"` for a review pass even with a writer token. A new **managed conversation** always defaults to read-only. To permit edits, explicitly select `"sandbox":"workspace-write"` at creation and ensure the token and server permit it. The response includes the selected `workspace` and `sandbox`.
- A saved conversation stays with the same client, server primary workspace, physical run directory, provider and applicable login. Omit both fields on continuation. A saved turn may reduce access to read-only. A later continuation cannot raise it again. Start a new thread for a different directory or after reducing access if you need writes again.
- Simultaneous runs can use different settings. Coordinate edits if you grant access to the same files. Steering changes instructions within a turn and cannot change its permissions.

### JSON and multipart examples

The following calls use Ollama. Change the provider to `openai` to use eligible ChatGPT plan allowance. A real run can modify files in the selected directory.

```sh
base=http://127.0.0.1:8787
printf 'Authorization: Bearer %s\n' "$STEERWICK_TOKEN" |
  curl --disable --noproxy '*' -H @- -fsS "$base/v1/runs?waitSeconds=30" \
  -H 'Content-Type: application/json' \
  -d '{"provider":"ollama","workspace":"drafts","sandbox":"workspace-write","prompt":"Create a new outline.md with three headings. Leave an existing file unchanged."}'
```

For an attachment, keep the prompt separate and put settings in the JSON `options` field.

```sh
printf 'Authorization: Bearer %s\n' "$STEERWICK_TOKEN" |
  curl --disable --noproxy '*' -H @- -fsS "$base/v1/runs?waitSeconds=30" \
  -F 'prompt=Compare the attached notes with outline.md. Report missing topics.' \
  -F 'files=@examples/notes/sample.md' \
  -F 'options={"provider":"ollama","workspace":"drafts","sandbox":"read-only"}'
```

HTTP 202 acknowledges a submission. Check the returned status because the run may already have finished. Save the ID and poll `GET /v1/runs/{id}` or stream `GET /v1/runs/{id}/stream`. For HTTP 200, inspect `status` to distinguish completion from failure, cancellation or timeout. Check the actual file before treating an edit as successful.

## Build a client

### Desktop app or script

Install the Python SDK in your app’s virtual environment with `python3 -m pip install /path/to/steerwick/python`. The following example uses the reporter token and folders above. It requests a read-only review. Change `provider` only if you intend to send the selected content to OpenAI.

```python
import os
from steerwick import SteerwickClient

client = SteerwickClient(os.environ["STEERWICK_TOKEN"])
access = client.get_access()
if not {"runs:create", "runs:read"}.issubset(access["scopes"]):
    raise RuntimeError("This app needs permission to start and read runs")

run = client.run({
    "provider": "ollama",
    "workspace": "drafts",
    "sandbox": "read-only",
    "prompt": "Summarize the Markdown drafts and flag missing information.",
    "executionTimeoutSeconds": 180,
})
print(run["status"], run["workspace"], run["sandbox"])
print(run.get("output") or run.get("error"))
```

For a desktop UI, submit on a background thread and retain the run ID. Stream events into the view and keep cancellation separate from closing the window. See [Python streaming](../python/README.md) and the [notes app](../examples/notes/README.md).

### Local web app

Install `steerwick-client` in your Node backend with `npm install /path/to/steerwick/sdk`. Keep the browser on your application's origin. Let your backend authenticate the local user, check the request origin and translate a specific UI action into a bounded task. Keep the API credential and workspace selection on the backend. Do not expose a generic proxy.

```text
Browser → Your local backend → Steerwick on loopback → Codex CLI → Selected provider
```

For example, a **Draft report** button can call this server-side function. It uses the same reporter token, grabs the effective grants before starting, and returns a run ID that your backend can associate with the current user action.

```js
import { SteerwickClient } from 'steerwick-client'

const client = new SteerwickClient({ token: process.env.STEERWICK_TOKEN })

export async function draftReport(actionId) {
  const access = await client.getAccess()
  if (access.sandbox !== 'workspace-write') {
    throw new Error('The reporter needs a writable workspace')
  }

  const run = await client.startRun({
    provider: 'ollama',
    workspace: 'drafts',
    sandbox: 'workspace-write',
    prompt: 'Create a Markdown report from the notes in this directory. Keep existing files intact.',
    executionTimeoutSeconds: 180
  }, {}, { idempotencyKey: actionId })

  return { id: run.id, status: run.status }
}
```

Generate one UUID per intentional button press and reuse it only for retries of that same input. Poll `client.getRun(id)` or forward selected fields from `client.streamEvents(id)`. Escape model output before rendering it. A user can stop watching without cancelling work. To stop execution call `client.cancelRun(id)` with `runs:cancel` and wait for a terminal status.

### Select models and follow up

1. Use `GET /v1/models?provider=ollama` or `GET /v1/models?provider=openai`. Pick a selectable ID and one of its advertised effort labels. Omit `model` and `effort` to use provider defaults. Ollama accepts `contextWindow` in tokens within the model’s advertised maximum.
2. Discover skills and integrations for the credential's default workspace using `GET /v1/skills` and `GET /v1/integrations`. A run resolves requested skills and mentions in its selected directory. Ollama disables connected app mentions and provider-hosted search. Offer `webSearch: "approved"` per turn on either provider only when `features.approvedWeb` is true.
3. For an active turn, use `POST /v1/runs/{id}/steer` with `{"message":"Focus on the next deadline."}`. For a follow-up, use the appropriate continuation route below.
4. A failed network request can still have started work. Use [retry keys and deadlines](../README.md#reliable-starts-and-time-limits) and inspect recent runs after a restart.

### Automatic skill selection

To let Codex choose from installed skills, review the enabled bundles and start Steerwick with `STEERWICK_AUTO_SKILLS=1 npm run up`. Preserve your usual environment settings. If the server is already running, wait for active turns to finish and use `npm run down` first. Check `GET /v1/capabilities` for `features.autoSkills`. A missing flag on an older server means this option is unavailable.

In Chat, leave **Skills** empty and describe the task. The equivalent request to `POST /v1/runs` or `POST /v1/conversations/{id}/messages` can be as simple as

```json
{
  "prompt": "Plan a local app that uses Steerwick to translate text. Explain how to connect and select a model."
}
```

The same rules apply to Python and TypeScript, including multipart requests. Omit the key entirely when you want automatic selection.

| Input at turn start | External skill directories readable by sandboxed commands |
| --- | --- |
| Omitted, automatic mode off (default) | None added |
| Omitted, automatic mode on | All eligible installed bundles in the run workspace's enabled catalog |
| `"skills": ["steerwick-application-builder"]` | Only the named bundle, also supplied as a native Codex skill input |
| `"skills": []` | None added, even in automatic mode |

Codex decides whether to use a skill. Steerwick does not prepend skill bodies, run a separate model to classify the prompt or start scripts on its own. [Codex CLI 0.176.0 and later](https://learn.chatgpt.com/docs/build-skills) normally presents names and paths to the model. A large catalog can be truncated. Choose descriptive names or select a skill explicitly when it is essential. Different models may make different choices.

**Security trade-off.** The sandbox is set before the model chooses. With automatic mode on, every app that starts a turn without `skills` can read every eligible external bundle for that turn. Keep credentials outside bundles. Disabled skills, unsupported paths and bundles with invalid or redirected policy files receive no automatic grant. To require explicit selection of a bundle, set the following in its `agents/openai.yaml` file.

```yaml
policy:
  allow_implicit_invocation: false
```

The setting controls additional filesystem reads. It does not hide files already in the workspace, disable native skill discovery or erase prior thread content. Codex retains its provider-specific tool restrictions. Steering cannot change the active sandbox. Each new turn checks the catalog again.

### Observe skill reads

Listen for `skill.read` in the run or conversation event stream. The event's `skillRead` object contains `name`, `source` (`automatic` or `explicit`), `kind` (`instructions` or `resource`) and `at`. Use the run's `skillReads` array for initial display, reconnects and history. Deduplicate by run ID and skill name. Older records can omit this field.

Steerwick records the first successful Codex command with a structured read action for a known skill's `SKILL.md` or a file under its references, scripts, assets or agents directory. An explicit request or recognized `$name` reference takes precedence over automatic classification. Selection alone does not count. Reads from cached context, unclassified shell commands and tools without structured read actions may be invisible. Skill names and read metadata are retained in activity logs and saved run metadata, including metadata-only conversations. These events exclude command text, file contents and paths.

### Skill files and agent instructions

For explicit selection in Steerwick Chat, use **Skills** before sending the message. For example, choose `steerwick-application-builder` and ask the agent to check the app contract. In a client, look up exact enabled names with `GET /v1/skills`. A run checks them again in the selected workspace. Send this body to `POST /v1/runs` or pass it to Python `client.start_run(body)` or TypeScript `client.startRun(body)`.

```json
{
  "provider": "ollama",
  "model": "gemma4:12b",
  "sandbox": "read-only",
  "skills": ["steerwick-application-builder"],
  "prompt": "Read references/app-contract.md in the selected skill and summarize the connection steps."
}
```

Choose an installed model or use `"provider": "openai"` and omit `model`. For a managed chat, send just `prompt` and `skills` to `POST /v1/conversations/{id}/messages`. The chat already has a provider and workspace. Send the skill again on a follow-up that needs its files. A steer can supply instructions during a run, but cannot expand its filesystem permissions. Previously read content may remain in the Codex thread.

| Resource | How the run uses it |
| --- | --- |
| Installed skill | An explicit selection gives sandboxed commands read access to the directory containing `SKILL.md`, including `references/`, `scripts/`, `assets/` and `agents/openai.yaml`. Scripts still run under the existing sandbox limits. |
| Project skill | A skill inside the selected workspace uses the workspace's existing permissions. |
| Agent instructions | Codex loads applicable global and project [AGENTS.md instructions](https://developers.openai.com/codex/guides/agents-md/) during setup. Put project guidance in the workspace's `AGENTS.md`. Selecting a skill gives no general access to Codex configuration or custom agent definitions. |
| Callable apps and plugins | Use **Apps** or pass `mentions` with IDs from `GET /v1/integrations`. Sign-in, provider support and tool permissions still apply. Ollama disables connected app mentions and provider-hosted search. Offer `webSearch: "approved"` per turn on either provider only when `features.approvedWeb` is true. Local GGUF runs also disable plugins. |

For external files, Steerwick accepts individual bundles directly under `$CODEX_HOME/skills/`, `$CODEX_HOME/skills/.system/`, `~/.agents/skills/` and `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/skills/`. The default Codex home is `~/.codex`. Keep secrets out of these bundles. Any app allowed to start a turn can request an enabled skill by name. Only select trusted skills.

If you see `SKILL_PATH_DENIED`, check that the bundle contains a regular, unlinked `SKILL.md` at a supported physical location. For a skill discovered in a parent project outside the chosen folder, install a copy of the complete bundle under `~/.codex/skills/<name>/` or in the workspace's `.agents/skills/<name>/`. Avoid duplicate enabled names. Keep the workspace narrow. There is no need to grant your home directory, enable writes or allow network access.

### Choose how to continue a chat

For a **managed chat**, call `POST /v1/conversations` with `persist: true` and the provider. Save the chat ID and send prompts to `POST /v1/conversations/{id}/messages`. Keep the returned `runId` for live controls. Steerwick keeps the native thread binding. Use `historyMode: "transcript"` only if the user wants an additional local copy of visible messages. [Work through an example](conversations.md) and [explore the data model](architecture.md#conversations-runs-and-threads).

For a **standalone run**, set `persist: true` on the initial `POST /v1/runs`. Use the latest finished ID in `{"previousRunId":"REPLACE_WITH_RUN_ID","prompt":"Summarize the changes."}`. [Try three turns with OpenAI or Ollama](multi-turn.md). Either approach can retain sensitive content in Codex.

## Test in Swagger

For a conversation, use the [dedicated Swagger walkthrough](conversations.md#swagger-and-rest). The reporter and researcher tokens below authorize standalone runs only.

1. Start the two-app configuration above. Open [Swagger UI](http://127.0.0.1:8787/docs), choose **Authorize** and paste only the reporter’s `token` value. Swagger adds the Bearer prefix.
2. Execute [GET /v1/access](http://127.0.0.1:8787/docs#/Discovery/getAccess). Verify the folder and mode. This starts no worker.
3. Open [POST /v1/runs](http://127.0.0.1:8787/docs#/Runs/startRun). Select **Write a file in an allowed subdirectory**. The sample assumes `drafts` exists. Select a provider by adding `"provider": "ollama"` for local inference or leave the OpenAI default to use your plan. Set `waitSeconds` to 30 and execute once.
4. Inspect `workspace`, `sandbox` and `status`. Poll `GET /v1/runs/{id}` if needed. Check the file on disk after completion.
5. Log out of Swagger authorization and authorize with the researcher token. In a fresh request use `{"prompt":"Check write access","workspace":".","sandbox":"workspace-write"}`. Expect HTTP 403 with `SANDBOX_DENIED` before any model call. Use **Inspect the app workspace without editing** to try an allowed read.
6. To submit a file, choose `multipart/form-data`, add a file, enter a prompt and put `{"workspace":".","sandbox":"read-only","provider":"ollama"}` in `options`. Direct attachments require no upload ID.

## Handle permissions and failures

Manual review requires three separate choices. Start the service with `STEERWICK_MANUAL_REQUESTS=1` alongside your existing workspace settings. Grant a trusted app `requests:read,requests:respond` in addition to its run scopes. Send `"interaction":"manual"` for that run. Unanswered requests expire and are declined. Use the [manual review walkthrough](../README.md#manual-review-and-questions) for decisions and timeout behavior.

An approval may authorize a command or tool beyond the normal sandbox. Never approve automatically. API policy denials happen before a turn starts and cannot be overridden with an approval or steering message.

| Symptom | What to check |
| --- | --- |
| 400 invalid input | Use `read-only` or `workspace-write`. Use a real path or relative subfolder without `..`, `~` or shell variables. |
| 401 | Verify the server version, private state directory, token value and revocation status. |
| 403 `INSUFFICIENT_SCOPE` | Check `token list` against the route grant. Reading `/v1/access` itself needs `discovery:read`. |
| 403 `WORKSPACE_DENIED` | Check that the directory exists inside both grants, resolves inside the allowed tree and has not been replaced with a link. Check the server’s startup environment. |
| 403 `SANDBOX_DENIED` | Check the server maximum, app grant and saved thread mode. A read-only conversation cannot regain write access. |
| 404 on a saved run | Check the original app credential, server primary workspace, persistence and retention. |
| 409 `WORKSPACE_CONFLICT` | Omit `workspace` to resume in the original folder or start a new thread. |
| 409 `CONVERSATION_MANAGED` | Send through the conversation's messages endpoint. For cleanup, delete the whole idle conversation. |
| 409 `CONVERSATION_BUSY` or `STALE_RUN` | Keep the draft, refresh the chat and inspect the active run. [Steer only the intended run](conversations.md#steer-an-active-run). |
| 409 `REVISION_CONFLICT` | Fetch the latest chat, review competing changes and submit the intended edit against the new revision. |
| 429 | For `REQUEST_RATE_LIMITED`, wait for `Retry-After`. Protected routes share 60 requests per one-second window per server, including invalid credentials. Prefer event streams to frequent polling. Other 429 responses can indicate full run slots or exhausted plan usage. |
| Private state permission error | Check ownership and permissions. State folders and sensitive files must be private to the current OS user. Inspect the affected path before making changes. |
| CLI sandbox failure | Run `npm run check:isolation` from an ordinary macOS Terminal. Verify both modes before starting the service there. |

[Architecture](architecture.md) explains which information crosses provider boundaries. [Data and retention](../README.md#data-and-retention) describes the local databases, logs and limits.
