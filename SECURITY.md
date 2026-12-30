# Security and private reporting

Steerwick is a single-user service for trusted software on one computer. Use a current preview and a compatible global Codex CLI. Keep the listener on loopback. Do not expose it through a tunnel, proxy, hosted web app or shared account.

## Before a real run

- Review [workspace and sandbox settings](docs/developer-guide.md#choose-a-workspace-and-sandbox-for-a-run). Keep private service state separate from the workspace and use a dedicated workspace with only the files required.
- Run `npm run check:isolation` in an ordinary macOS Terminal. A successful handshake alone does not verify operating system sandbox enforcement.
- Use one app token per client. Default credentials created with `npm run --silent token create NAME` can only read quota. Keep secrets out of browser bundles, prompts, workspaces, logs and repositories. Revoke a lost token, check active runs and review possible tool activity.
- Treat every attachment and tool response as untrusted input. Read-only mode still allows reading workspace files. Clients share one OS account and CLI configuration. Assign each app a separate workspace tree and avoid overlapping grants. Token scopes limit API actions. Omitted app modes default to read-only even on a write-enabled server. Verify the effective policy via `GET /v1/access` before running tasks. Other local processes, external tools, configured hooks, plugins and approved escalations can have wider access.
- Review the entire requested action, path and command before approving. Keep manual review disabled unless needed. A timeout or cancellation cannot undo side effects.
- Deleting adapter history leaves CLI and provider storage under their respective controls. Back up or remove old state privately as appropriate.

## Dashboard access

Create a dedicated app token with only `monitor:read` and/or `quota:read`. Aggregate activity deliberately spans local clients. It can reveal when other apps are active and their combined token use. Quota readings describe the current subscription. Neither grant permits starting a turn, reading its contents or responding to an approval. Keep the local browser profile and extensions trusted. The dashboard requests data from its own origin using an in-memory bearer token. It cannot prevent a browser or password manager from offering to store a pasted credential.

## Reporting

Use [Report a vulnerability](https://github.com/yudupi/steerwick/security/advisories/new) under **Security** to submit a private report to the maintainer. If unavailable, request a private contact from the maintainer without disclosing the issue in public. Include the affected version, Node and CLI versions, operating system, impact and a minimal reproduction using synthetic data. Never send credentials, personal prompts, private files or a copy of the state directory. Please coordinate disclosure with the maintainer.
