# Changelog

## Unreleased

- Add on-demand search results and opt-in tool inspection via `GET /v1/runs/{id}/activity` and the Python and TypeScript SDKs.

- Fix missing search results for Codex clients that consume only the structured MCP response. Include titles, links and available snippets, publishers and dates. Filter unrelated results and fall back to other approved engines, including DuckDuckGo.
- Support explicit conversation-level `approvedWeb` preferences and single-message overrides. Report web mode and redacted tool activity in runs, streams and history.
- Add per-turn [approved web access](docs/developer-guide.md#approved-web-access) for OpenAI and Ollama, including a public search MCP tool and a restricted Codex command proxy.
- Stream observed skill reads as `skill.read` and retain `skillReads` in run history for live and reopened chats.

- Give sandboxed commands read-only access to explicitly selected [installed skill bundles](docs/developer-guide.md#skill-files-and-agent-instructions) for the current run. Each follow-up resolves its own selection.
- Enable native [automatic skill selection](docs/developer-guide.md#automatic-skill-selection) with `STEERWICK_AUTO_SKILLS=1`. Omit `skills` to use it or pass an empty list to skip additional file access.

## 1.10.0 · Managed conversations

- Added [Conversations](docs/conversations.md) for OpenAI and Ollama. Create a named chat, send follow-ups by stable ID, steer the current turn, stream one linked run and reopen history. The [existing Runs API](docs/multi-turn.md) still supports ephemeral tasks and caller-managed continuation.
- Added conversation handles to the Python and TypeScript SDKs, JSON and multipart submissions, OpenAPI schemas, Swagger walkthroughs and an [architecture guide](docs/architecture.md#conversations-runs-and-threads) explaining how each chat maps to Codex.
- Added explicit conversation grants, revision checks, one active attempt per conversation and durable 24-hour retry records for conversation creation and message submission. Standalone run retry keys remain process-local.
- Added metadata-only history by default with separately opted-in transcripts, text purge and retention controls. Codex stores native threads separately. Review [privacy](SECURITY.md#saved-conversations) and [upgrade instructions](docs/developer-guide.md#upgrade-an-existing-installation) before using saved chats.

## 1.9.0 · Per-app workspaces and sandbox permissions

- Rate-limit protected requests before authentication and validate saved log filenames before deletion.
- Configure additional allowed folders with `STEERWICK_WORKSPACE_ROOTS`. Use `--workspace` and `--sandbox` when issuing app tokens. App tokens without a write grant default to read-only even when the server permits edits.
- Set `workspace` and `sandbox` for JSON or multipart runs. Discover effective grants with `GET /v1/access`. Saved threads keep their directory and cannot increase permissions.
- Added `getAccess()` and `get_access()`, updated SDK types and Swagger examples, and added a [developer guide](docs/developer-guide.md).
- Documented [native multi-turn chat](docs/multi-turn.md) for OpenAI and Ollama with matching Swagger, Python and TypeScript examples.
- Restricted responses to run mutations to a status receipt unless the caller can read the run. This includes waiting requests and idempotent retries. Both SDKs expose `RunResponse` and `RunReceipt`.
- Updated curl examples to keep authorization headers out of process arguments and bypass proxies. Added full-history secret scanning, dependency auditing and native macOS isolation checks in CI.

## 1.8.0 · Steerwick local preview

- Added the [Python client](python/README.md) with generated OpenAPI routes and types, standard-library HTTP and streaming, direct file submission and tests against the same HTTP fixture as TypeScript.
- Added the read-only [local dashboard](README.md#local-monitoring-dashboard), quota history chart and a sample preview. The new `monitor:read` permission authorizes aggregate process activity across apps through `GET /v1/monitor`. Existing tokens keep their current permissions.
- Added TypeScript `getMonitor()` and Python wheel verification. The test suite now needs Python 3.9+ in addition to Node. The server itself still runs without Python.

## 1.7.0 · Local preview

- Moved service credentials, databases and new logs into private state. Added a separate workspace, restricted child environment and verified CLI permission profile selection.
- Added revocable app credentials, resource ownership, separate approval permissions and account-specific quota history. A new app credential defaults to quota reads.
- Added per-client retry keys for JSON and multipart starts, execution deadlines, reserved monitoring capacity, machine-readable errors and local structured response validation.
- Added restart recovery for opted-in conversations, interrupted run status, turn token usage, independent retention settings and history deletion. Existing ephemeral runs remain temporary.
- Added provider diagnostics, a terminal notes app, SDK stream recovery, updated Swagger examples, an MIT license, dependency notices, macOS CI and local release verification.
