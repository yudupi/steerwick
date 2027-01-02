# Security and private reporting

Steerwick is a single-user service for trusted software on one computer. Use a current preview and a compatible global Codex CLI. Keep the listener on loopback. Do not expose it through a tunnel, proxy, hosted web app or shared account.

## Before a real run

- Leave [approved web access](docs/developer-guide.md#approved-web-access) off unless you trust every app that can submit a turn. An explicit `approvedWeb: true` preference applies the current server allowlist to future messages in that conversation, including after the list changes. Revoke it with `approvedWeb: false`. When enabled, even a read-only turn can send data to allowed hosts. Allowing a host permits more than reading a page. Review uploads, shared hosting and redirects. Treat tool results as untrusted. This policy covers the Codex command proxy and Steerwick search helper. Review third-party MCP servers, hooks, plugins, provider-hosted search and manual approvals separately.

- Treat enabled [skill bundles](docs/developer-guide.md#skill-files-and-agent-instructions) as readable by apps that can start turns. A selected installed bundle is readable in full, including nested files. With `STEERWICK_AUTO_SKILLS=1`, omitting `skills` makes all eligible installed bundles readable before the model decides which ones to use. Leave this off if you require explicit selection. Keep credentials and private data outside bundles. Files read into model context can remain in a saved thread.
- Review [workspace and sandbox settings](docs/developer-guide.md#choose-a-workspace-and-sandbox-for-a-run). Keep private service state separate from the workspace and use a dedicated workspace with only the files required.
- Run `npm run check:isolation` in an ordinary macOS Terminal. A successful handshake alone does not verify operating system sandbox enforcement.
- Use one app token per client. Default credentials created with `npm run --silent token create NAME` can only read quota. Keep secrets out of browser bundles, prompts, workspaces, logs and repositories. Revoke a lost token, check active runs and review possible tool activity.
- Treat every attachment and tool response as untrusted input. Read-only mode still allows reading workspace files. Clients share one OS account and CLI configuration. Assign each app a separate workspace tree and avoid overlapping grants. Token scopes limit API actions. Omitted app modes default to read-only even on a write-enabled server. Verify the effective policy via `GET /v1/access` before running tasks. Other local processes, external tools, configured hooks, plugins and approved escalations can have wider access.
- Review the entire requested action, path and command before approving. Keep manual review disabled unless needed. A timeout or cancellation cannot undo side effects.
- Deleting adapter history leaves CLI and provider storage under their respective controls. Back up or remove old state privately as appropriate.

## Saved conversations

Treat `persist: true` as consent to a saved Codex thread. The CLI can retain prompts, attachments, tool activity and answers. Use an ephemeral standalone run for work that should not create a saved thread. Review provider retention separately.

- **Metadata is still private.** Titles, workspace paths, model choices, timings, run identifiers and message order can be sensitive. Keep titles neutral. Anyone with the app's credential can exercise its grants. An OpenAI chat's title and settings can be available locally even when its original account is unavailable for continuation or transcript access.
- **Transcript storage is optional.** The default `metadata` mode stores no message bodies in Steerwick's history. Recent output and events can still be available in memory. With `historyMode: "transcript"`, Steerwick also stores prompt, accepted steering and final reply text in the private SQLite database. It excludes raw attachments and approval payloads as separate fields. Text itself can quote any of these, including sensitive file contents. Protect the state directory and backups. Owner-only file permissions do not encrypt data or isolate software running as the same OS user.
- **Tool inspection is sensitive.** Approved search results can be read while the run is in memory. `inspectTools: true` captures additional tool data, including commands and output. Together with transcript mode it saves bounded details in a separate private table. Redaction of common credentials is best effort. Sensitive file contents and unfamiliar secrets may remain. Restrict grants, avoid enabling this for sensitive work and treat external links as untrusted. [Review the inspection controls](docs/developer-guide.md#inspect-run-activity).
- **Limit access and retention.** Use the minimum [chat grants](docs/conversations.md#setup), protect the backend and escape untrusted text when rendering it. Set `STEERWICK_TRANSCRIPTS=0` on each server sharing state to prevent new transcript storage. This does not remove old text. To purge existing display text, change that chat's history mode to `metadata`.
- **Delete deliberately.** Use the [conversation cleanup procedure](docs/conversations.md#retention-and-deletion) to remove an idle chat and its linked Steerwick records. Activity logs have separate controls. Temporary retry digests, Codex threads, provider data, backups, external copies and filesystem changes can remain. Never assume secure erasure. Revoking a token blocks future use but does not delete its data or reverse earlier actions.

## Dashboard access

Create a dedicated app token with only `monitor:read` and/or `quota:read`. Aggregate activity deliberately spans local clients. It can reveal when other apps are active and their combined token use. Quota readings describe the current subscription. Neither grant permits starting a turn, reading its contents or responding to an approval. Keep the local browser profile and extensions trusted. The dashboard requests data from its own origin using an in-memory bearer token. It cannot prevent a browser or password manager from offering to store a pasted credential.

## Reporting

Use [Report a vulnerability](https://github.com/yudupi/steerwick/security/advisories/new) under **Security** to submit a private report to the maintainer. If unavailable, request a private contact from the maintainer without disclosing the issue in public. Include the affected version, Node and CLI versions, operating system, impact and a minimal reproduction using synthetic data. Never send credentials, personal prompts, private files or a copy of the state directory. Please coordinate disclosure with the maintainer.

### Cleanup after revocation

Record the app ID before revoking a credential. Once no work is active, the local administrator can run `npm run --silent token -- purge-conversations REVOKED_ID` against the same private state directory. This permanently removes all managed chats for that revoked ID across workspaces, including linked run records and display text. It returns a count only. It leaves standalone runs, independent logs, native Codex history and temporary retry digests alone.
