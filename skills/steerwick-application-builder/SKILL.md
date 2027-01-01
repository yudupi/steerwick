---
name: steerwick-application-builder
description: Build, extend or troubleshoot single-user local applications that use the Steerwick REST API or Python or TypeScript SDK. Use for desktop tools, scripts, automations, monitoring and conversational interfaces that need scoped grants, provider selection, runs, approvals or persistent context.
---

# Steerwick application builder

Start from the requested workflow in the user's existing project. Choose the smallest surface that supports it. These instructions target Steerwick v1.10.0. Prefer the installed version's `openapi.json` and matching SDK types if they differ. Keep the application separate from Steerwick internals.

## Build an application

For any app that performs AI tasks, read [the app contract](references/app-contract.md) before planning the interface. Include token setup, Connect & sync, a provider selector and a live model selector before enabling AI actions. Use the attached running OpenAPI document and SDK declarations when available. For Chat, choose a compatible preview runtime from the same guide.

## Choose a contract

| User action | Integration |
| --- | --- |
| Summarize a file, generate a report or classify input | Start one read-only `POST /v1/runs`. Save its `id` and fetch the final run. Omit `persist` for an ephemeral task. |
| Continue a standalone thread the app already tracks | Start with `persist: true` after consent. Send `previousRunId` from the latest eligible saved run. |
| Reopen chats, coordinate follow-ups or display managed history | Use `/v1/conversations`. Preserve the conversation ID. Send subsequent prompts through its messages endpoint. Never feed managed IDs into standalone continuation. |
| Show limits or aggregate activity | Use quota or monitoring reads alone. No model turn is necessary. |

For SDK examples, HTTP payloads, streaming, steering and approval handling, read [integration recipes](references/integration.md) as needed.

## Plan credentials and data boundaries

- Use a dedicated app credential from trusted local configuration. Codex manages its own login. Keep ChatGPT credentials, owner tokens and app secrets out of browser bundles, URLs, logs, sample files and model inputs. A new token has a new identity even if its name matches.
- For local web apps put authentication in a loopback backend. Restrict Host and Origin, use session and CSRF protection, and expose only required actions. Do not proxy arbitrary URLs, paths, commands or request headers. Treat model text, attachments and generated artifacts as untrusted. Keep approvals outside generated content.
- Compute the union of `x-required-scope` for every operation including SDK polling, result retrieval and cleanup. An array requires every entry. From a Steerwick checkout, run the bundled offline helper with operation IDs, for example
  ```sh
  python3 skills/steerwick-application-builder/scripts/scopes.py openapi.json getAccess listModels startRun getRun
  ```
  When installed separately resolve `scripts/scopes.py` from this skill's folder and pass the path to the server's spec. The helper prints grants only. For manual setup document `npm run --silent token -- create my-app discovery:read,runs:create,runs:read` with the calculated grants substituted. Creation prints a secret, so keep it in the user's private terminal. Omitting the list grants only `quota:read`.
- Check public `GET /health`, then authenticated `GET /v1/access` if granted. Distinguish offline, invalid token, insufficient permissions and unavailable providers. Reject owner credentials in an app. Show the effective workspace and sandbox. Existing subfolders may narrow the approved root. Agent edits require explicit intent, the server ceiling `STEERWICK_SANDBOX=workspace-write`, a writer token and an allowed directory. Use `sandbox: "read-only"` for inspection, including on writer tokens. A saved thread cannot regain write access after narrowing.
- Choose the provider explicitly. Omission defaults to OpenAI and may send data off the computer. For local-only discovery use `GET /v1/models?provider=ollama` and avoid capabilities, session and subscription calls that can contact OpenAI. Otherwise inspect `/v1/capabilities` and provider readiness. Filter by `selectable`, use the returned model ID and supported efforts, or omit both to use defaults. Never silently reroute data across providers.

## Build and verify

Implement a complete action from input to result before optional tools. Use fixtures first. Cover missing grants, a failed run, an interrupted response, a duplicate submission and any feature-specific edge such as late steering or expired review. For conversations, verify two dependent prompts and reopening with the same app identity. Check that secrets and transcript bodies do not leak into logs or browser storage.

For authorized live tests use synthetic input in a dedicated workspace. Explain which provider was used, what persisted and how to clean up. Never infer permission to issue tokens, change server settings or spend plan allowance from a request for scaffolding alone. Deliver runnable setup, the minimal grants and sandbox, a sample action, test results and any unverified paths.
