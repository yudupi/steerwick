# Build your first Steerwick app

[Quickstart](../README.md#quickstart) · [Architecture](architecture.md) · [OpenAPI](../openapi.json) · [Python](../python/README.md) · [TypeScript](../sdk/README.md)

This walkthrough turns a Markdown file into a checklist. Use a private macOS Terminal in the project directory after the [server is running](../README.md#quickstart). It uses curl and Node.js. Keep the bearer token on a trusted backend.

## 1. Give the app its own credential

The following command keeps the secret out of your shell history. It creates one application grant. Reuse it for the whole walkthrough. Turn off shell tracing before you start. The helper passes the token via standard input, skips curl configuration files and bypasses proxies. Use it only for this local server. Keep request bodies in arguments or files so standard input stays available for the header.

```sh
base=http://127.0.0.1:8787
app=$(npm run --silent token create checklist discovery:read,runs:create,runs:read,runs:steer,runs:cancel)
steerwick_field() { node -e 'const obj = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(obj[process.argv[1]])' "$1"; }
app_id=$(printf '%s' "$app" | steerwick_field id)
STEERWICK_TOKEN=$(printf '%s' "$app" | steerwick_field token)
unset app
steerwick_curl() {
  printf 'Authorization: Bearer %s\n' "$STEERWICK_TOKEN" |
    curl --disable --noproxy '*' -H @- "$@"
}
```

The grant can start, inspect, steer and cancel its own runs. It cannot authorize tool escalations, read quota or inspect other apps. The server also requires an explicit startup switch to enable manual approval.

Check the app's effective settings before contacting either provider.

```sh
steerwick_curl -fsS "$base/v1/access"
```

Expect `owner: false` and `sandbox: "read-only"`. See [the developer guide](developer-guide.md#configure-two-applications) to give another app a dedicated writable directory.

## 2. Choose where inference runs

Leave `provider=ollama` for local inference. Change it to `provider=openai` to use your eligible ChatGPT plan through the global Codex CLI. The next step sends the attachment to the chosen provider and can consume plan usage. Discovery starts no turn.

```sh
provider=ollama
steerwick_curl -fsS \
  "$base/v1/models?provider=$provider"
```

Look for a model with `selectable: true`. Omit `model` to let Steerwick select the provider default, or put an exact catalog ID and one of its advertised effort levels into the `options` object below.

## 3. Submit a file and follow the run

```sh
key=$(node -p 'crypto.randomUUID()')
result=$(steerwick_curl -fsS \
  -H "Idempotency-Key: $key" \
  -F 'prompt=Turn the attached notes into a short checklist. Keep dates and owners.' \
  -F 'files=@examples/notes/sample.md' \
  -F "options={\"provider\":\"$provider\"}" \
  "$base/v1/runs")
run_id=$(printf '%s' "$result" | steerwick_field id)
printf 'Run %s\n' "$run_id"
```

Repeat `-F 'files=@…'` for more files. There is no separate upload step. If the HTTP response is lost, reuse the **same** key and unchanged request while the same server is running. A fresh key starts independent work. See [retry limits](../README.md#reliable-starts-and-time-limits).

```sh
steerwick_curl -fsSN \
  "$base/v1/runs/$run_id/stream"
steerwick_curl -fsS \
  "$base/v1/runs/$run_id"
```

The stream replays available events and closes after completion. A successful run has `status: "completed"` and its answer in `output`. Closing the stream leaves work running.

## 4. Guide a longer task

While a turn is active, you can stop watching with Ctrl+C and send another instruction in the same shell. A completed turn can no longer be steered. For follow-ups after completion, include `"persist":true` in the multipart `options` object in step 3. Then use the completed run’s `id` as `previousRunId` in a new run. See [the three-message example for standalone runs](multi-turn.md#swagger-and-rest). For a named chat, stored preferences or optional scrollback, start with the [Conversations API](conversations.md) and its additional app grants.

```sh
steerwick_curl -fsS \
  -H 'Content-Type: application/json' \
  -d '{"message":"Put time-sensitive items first."}' \
  "$base/v1/runs/$run_id/steer"
```

## 5. Clean up

When the walkthrough is complete, revoke its temporary credential. Revocation ends future access. It does not cancel active work or delete stored records.

```sh
npm run --silent token revoke "$app_id"
unset STEERWICK_TOKEN app_id key result run_id
unset -f steerwick_field steerwick_curl
```

For a permanent app, store its own token in secure local storage. See [the notes client](../examples/notes/index.js) for a complete example, or [troubleshooting](../README.md#troubleshooting-on-macos) for installation problems.
