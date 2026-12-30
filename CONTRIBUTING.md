# Contributing

Keep the default installation useful for one person on one computer. Preserve CLI-managed authentication, explicit providers, loopback binding, non-interactive runs and the read-only default. Use synthetic fixtures. See [security reporting](SECURITY.md) for sensitive issues.

## Submit changes from a fork

1. Fork [Steerwick](https://github.com/yudupi/steerwick) and create a working branch in your fork. Only repository admins can create and update branches in the upstream repository. An admin can push directly to `main` or merge their own pull request without review. CI and CodeQL still run on `main`. Branch deletion and force pushes are blocked for everyone.
2. Run the checks below. Open a pull request from your fork to `yudupi/steerwick:main`. Explain what changed, how you tested it and any effect on permissions, data retention or provider behavior.
3. Wait for CI and approval from [@yudupi](https://github.com/yudupi), the [code owner](.github/CODEOWNERS) for every path. Keep your branch current with `main`. New reviewable commits require fresh approval.

For a security issue, [report it privately](SECURITY.md#reporting) before sharing details or opening a public pull request.

## Build and verify on macOS

Use Node.js 22.19 or newer and npm, plus Python 3.9+ for the SDK tests. Use a separate Python 3.12 virtual environment for packaging. CI runs the following steps on Node 22, 24 and 26. The test suite uses temporary private state, loopback HTTP and simulated providers. It needs no personal Codex login or provider credentials.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run generate
git diff --exit-code -- openapi.json sdk/src/schema.ts sdk/dist python/steerwick/schema.py
npm test
npm run test:python
python -m pip install build==1.6.1 setuptools==84.2.1 wheel==0.48.0 packaging==26.4 pyproject_hooks==1.3.3
python scripts/verify-python.py
npm run verify:release
```

The Node 24 job also runs `npm audit --audit-level=high` and `npm run check:isolation` using an isolated installation of the official Codex CLI 0.180.0. A separate job scans all fetched history on pushes and pull requests. To check locally, use Gitleaks 8.30.1 from the project root.

```sh
gitleaks git --config .gitleaks.toml --log-opts="--all --full-history" --redact=100 --no-banner .
```

Keep reports redacted. If the scan flags a real secret, revoke it and coordinate private cleanup before publishing. The custom rules cover current and legacy app tokens and 64-character hexadecimal owner credentials. The scanner also checks its built-in patterns.

Edit `scripts/spec.js` for contract changes. Update the server, both SDKs, examples and tests together. Include the regenerated contract, types and SDK distribution in the same change. The diff check above assumes generated changes are committed. Document changed defaults in the developer guide.

## Preparing a preview

1. Align versions in the server and both SDK manifests, the lockfile, CLI client metadata and API spec. Check the changelog and developer guide. Review all new dependencies and license terms. Run `node scripts/notices.js --write` when the dependency graph changes and review the generated inventories.
2. Review the source allowlist in `scripts/source-archive.js`. Run the verification steps above. They compare notices, check release files for common private data patterns, build the ZIP in `release/` and test the packed SDK in an isolated consumer. The TypeScript consumer prefers cached dependencies and queries the npm registry for missing packages or version metadata. CI uses a separate empty npm cache for this step to simulate a first install. The Python verifier builds a wheel from a clean package directory, checks the exact file list, installs it without a package index and runs all operations against the same mock workers as the TypeScript client. Review the artifacts manually as well.
3. Extract the ZIP into a clean directory and repeat the clean build. Run `npm pack -w sdk` to keep a local SDK tarball. Neither command publishes a package.
4. In a regular terminal, run `npm run check:isolation` with the installed global CLI. Start an isolated service and run `npm run doctor`. The first command checks actual filesystem enforcement. The second checks provider readiness. Neither starts inference.
5. Live model checks are optional. `npm run smoke` and `npm run check:tools` each start a real OpenAI turn using plan allowance. Obtain explicit consent before using an account. Never put login files or local service state into CI.

Give the workflow read-only repository access. Verify other platforms independently before adding them to the support list.
