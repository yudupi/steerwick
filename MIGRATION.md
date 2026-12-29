# Upgrading to Steerwick

## From Codex Headless 1.7 or 1.8

The repository is now [yudupi/steerwick](https://github.com/yudupi/steerwick). The HTTP base URL, all `/v1` routes, authorization headers and token formats are unchanged. No credential rotation, account login or database conversion is needed.

1. Wait for active work to finish. Save any ephemeral results you need before stopping the old server. Process activity totals, event replay, retry keys and uploads are temporary. Quota history, saved run metadata, configured logs and credentials survive a restart.
2. In the original checkout, run `npm run down` using its original settings. For SSH clones, update the remote with `git remote set-url origin git@github.com:yudupi/steerwick.git`. For HTTPS use `https://github.com/yudupi/steerwick.git`. Pull the update and run `npm ci --ignore-scripts` and `npm run generate`.
3. Check `npm run --silent steerwick -- paths` before startup. Keep the original workspace path for continuation. If the local folder name changed, update any launch shortcuts or file-based SDK dependencies.
4. Restart with the same settings and run `npm run doctor`. Use the original app credentials in your clients. Verify the dashboard with a token that already has the appropriate grants.

| Previous setting or import | Steerwick equivalent |
| --- | --- |
| `HEADLESS_*` | `STEERWICK_*` with the same suffix. The new setting takes precedence when both are present. |
| `CODEX_HEADLESS_TOKEN` | `STEERWICK_TOKEN` for local scripts. The old variable is still accepted. |
| TypeScript `codex-headless-client` | Install the new SDK and import `SteerwickClient` from `steerwick-client`. |
| Python `codex_headless` | Install the `steerwick-client` wheel and use `from steerwick import SteerwickClient`. |

Both SDKs export `CodexClient` and `CodexError` aliases under their **new** package names. Previously installed clients can keep using the unchanged REST API. No changes are required to your global CLI configuration.

New installations use `~/.steerwick`. If the old `~/.codex-headless` installation exists and the new home has no state or workspace, Steerwick uses the old home in place. If both are populated, the new home wins. To select the old installation explicitly, set `STEERWICK_STATE_DIR="$HOME/.codex-headless/state"` and `STEERWICK_WORKSPACE="$HOME/.codex-headless/workspace"` for all server and management commands. Do not merge databases or run two services against the same state.

## From 1.6 and earlier

The service now keeps owner credentials, application credentials and new history outside the agent's working directory. The old logs and quota database are left in place. The server still uses the global Codex CLI and its own authentication settings. No change to the CLI's credentials or configuration is required.

### Locations for new installations

| Purpose | Default | Override |
| --- | --- | --- |
| Private service state | `~/.steerwick/state` | `STEERWICK_STATE_DIR` |
| Agent workspace | `~/.steerwick/workspace` | `STEERWICK_WORKSPACE` pointing at an existing directory |
| New run activity and service logs | `<state>/logs` | Changes with the state directory |
| Trusted owner secret | `<state>/token` | Read it privately with `npm run --silent token` |
| Scoped credential records | `<state>/clients/` | One owner-only record per app, containing the token digest |

Use the same environment and OS account for startup, shutdown, diagnostics and token commands. Defaults are shared by checkouts under the same OS account. Keep one running service per state directory. Set separate private state and workspace directories for an independent installation. Keep the state directory out of source control, backup shares and agent workspaces.

### Upgrade procedure

1. Let active runs finish. Back up your existing installation, including `.local/` and `logs/`, into private storage. From its root, run `npm run down`. The updated launcher also recognizes matching pre-upgrade PID files in `.local/` when using default state.
2. Install the updated source in the same checkout. Run `npm ci --ignore-scripts` and `npm run generate`. Keep the CLI at a compatible version. Named permission profile support was tested with Codex CLI 0.180.0.
3. Start with `npm run up` or `STEERWICK_MANUAL_REQUESTS=1 npm run up` for an explicitly enabled review service. Individual runs are still non-interactive by default. To work in another project, set `STEERWICK_WORKSPACE` to that project's absolute path before startup. It must be separate from the service state, legacy private directories and Codex home. The service project root itself is no longer an eligible workspace.
4. On first startup with default state, a valid owner-only `.local/token` from this checkout is copied once into the new state directory. Existing state takes precedence. A first launch with a custom `STEERWICK_STATE_DIR` creates an independent owner token. Update clients that read the old path. The original secret remains sensitive while accepted. Rotate the owner token if the old checkout is no longer private.
5. Try `npm run check:isolation` from a normal terminal. It uses temporary synthetic data and the installed CLI sandbox to check both workspace modes, without starting a model turn. A parent sandbox may prevent the OS sandbox from starting. Resolve errors before trusting a deployment. Check `GET /health`, provider discovery and a quota-only application token before trying live work.

Private directories must be owner-only (typically 0700), credential files owner-only (0600) and regular files. The server rejects linked token files. To rotate the owner secret, stop the service, move `<state>/token` to a private backup and restart. Keep the `initialized` marker to prevent reimporting the old secret. Rotating the owner secret does not revoke individual app credentials.

**Existing data.** Old logs and the previous unpartitioned quota database remain local archives. New history starts separately. Do not copy old SQLite files into the new installation. Old ephemeral runs and their in-memory continuation handles cannot be recovered after restart. Codex-managed history is separate from these files.

## Grant only the necessary access

The owner token remains a trusted credential. For an app that only displays usage, use a scoped credential instead. Run these commands in your private terminal.

```sh
npm run --silent token create dashboard
npm run --silent token create notes discovery:read,runs:create,runs:read,runs:steer,runs:cancel,uploads:write
npm run --silent token list
npm run --silent token revoke REPLACE_WITH_CLIENT_ID
```

Only creation prints a new app secret. Store the returned `token` in a trusted local backend. The default scope is `quota:read`. To add approval handling to an eligible client, explicitly grant `requests:read` and `requests:respond` when creating its credential. Deletion requires `runs:delete`. Protect review credentials as carefully as the files and tools they can authorize. Revoking a credential stops future authorized access. Check active work separately.

## Sandbox and environment

The service requests a unique [Codex permission profile](https://learn.chatgpt.com/docs/permissions) with platform essentials, one runtime workspace and managed shell networking disabled. It requires confirmation for both new and resumed threads. The CLI child inherits a small environment allowlist covering the home directory, executable path, OS identity, shell, locale, certificate locations, temporary directories, XDG paths and `CODEX_HOME`. Arbitrary service variables, shell loader overrides and inherited provider API keys are excluded. Integrations that depended on inherited secrets may need separate configuration.

These restrictions apply to ordinary sandboxed commands. A user-approved escalation, configured hooks, plugins, external MCP servers or software running as the same OS account can have other privileges. Review those independently. Keep application tokens out of shell startup scripts, workspaces, frontend bundles and untrusted processes.

## Rollback

Stop the new server before restoring the previous source, package lock and private backup. Keep the previous `.local/token` protected or replace it and update the clients. Older versions do not understand scoped credentials or the new history. Avoid pointing older releases at the new state files. The earlier service defaults to working in its own checkout, so explicitly select a safe separate workspace before starting it. Recheck account, workspace and permissions before resuming use.
