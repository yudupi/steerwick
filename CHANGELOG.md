# Changelog

## 1.8.0 · Steerwick local preview

- Renamed Codex Headless to Steerwick across GitHub, the local CLI, both SDKs, Swagger UI and the monitoring dashboard. Existing credentials, configuration and history remain usable. See [migration instructions](MIGRATION.md) for package imports and paths.

- Added the [Python client](python/README.md) with generated OpenAPI routes and types, standard-library HTTP and streaming, direct file submission and tests against the same HTTP fixture as TypeScript.
- Added the read-only [local dashboard](README.md#local-monitoring-dashboard), quota history chart and a sample preview. The new `monitor:read` permission authorizes aggregate process activity across apps through `GET /v1/monitor`. Existing tokens keep their current permissions.
- Added TypeScript `getMonitor()` and Python wheel verification. The test suite now needs Python 3.9+ in addition to Node. The server itself still runs without Python.
- Upgrading from 1.7.0 requires restarting the service to load the new routes. No state migration is needed for that upgrade.

## 1.7.0 · Local preview

Read [migration and rollback](MIGRATION.md) before upgrading from 1.6.0.

- Moved service credentials, databases and new logs into private state. Added a separate workspace, restricted child environment and verified CLI permission profile selection. Existing default installations can import their owner token once.
- Added revocable app credentials, resource ownership, separate approval permissions and account-specific quota history. A new app credential defaults to quota reads.
- Added per-client retry keys for JSON and multipart starts, execution deadlines, reserved monitoring capacity, machine-readable errors and local structured response validation.
- Added restart recovery for opted-in conversations, interrupted run status, turn token usage, independent retention settings and history deletion. Existing ephemeral runs remain temporary.
- Added provider diagnostics, a terminal notes app, SDK stream recovery, updated Swagger examples, an MIT license, dependency notices, macOS CI and local release verification.

### Upgrade considerations

The workspace no longer defaults to this checkout. The minimum Node version is 22.19. Runs have a one-hour execution limit by default. Unsupported output schemas are rejected before starting a turn. A quota history lookup can check the current account and subscription. Review the new scope requirements before distributing app credentials. A CLI with named permission profiles is required.
