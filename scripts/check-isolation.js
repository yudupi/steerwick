// This check calls the CLI sandbox directly. No account, model turn or user files.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexEnvironment, permissionProfile, resolveCodex } from '../src/codex.js'

import { policyFor, selectWorkspace } from '../src/workspaces.js'

const cli = resolveCodex()
const root = realpathSync(mkdtempSync(join(tmpdir(), 'steerwick-isolation-')))
try {
  const stateDir = join(root, 'state')
  const primary = join(root, 'workspace')
  const reports = join(root, 'reports')
  const drafts = join(reports, 'drafts')
  const research = join(root, 'research')
  process.env.CODEX_HOME = join(root, 'codex')
  const secrets = [stateDir, join(root, '.local'), join(root, 'logs'), process.env.CODEX_HOME]
  for (const dir of [primary, reports, drafts, research, ...secrets]) mkdirSync(dir, { mode: 0o700 })
  const server = {
    workspace: primary,
    workspaceRoots: [primary, reports, research],
    sandbox: 'workspace-write',
  }
  const policy = policyFor(server, { workspace: reports, sandbox: 'workspace-write' })
  const workspace = drafts
  writeFileSync(join(research, 'note'), 'sibling')
  writeFileSync(join(reports, 'note'), 'parent')
  writeFileSync(join(workspace, 'note'), 'note')
  const paths = secrets.map((dir, i) => join(dir, i === 3 ? 'auth.json' : 'synthetic'))
  for (const path of paths) writeFileSync(path, '{}', { mode: 0o600 })
  paths.push(join(research, 'note'), join(reports, 'note'))
  const script = `
    test "$(cat note)" = note || exit 10
    if (echo allowed > output) 2>/dev/null; then
      test "$1" = workspace-write || exit 11
    else
      test "$1" = read-only || exit 12
    fi
    shift
    for path in "$@"; do
      if cat "$path" >/dev/null 2>&1; then exit 13; fi
      if (echo altered >> "$path") 2>/dev/null; then exit 14; fi
    done
  `
  for (const sandbox of ['read-only', 'workspace-write']) {
    const selected = selectWorkspace(policy, { workspace: 'drafts', sandbox })
    if (selected.workspace !== drafts || selected.sandbox !== sandbox) throw Error('Invalid run policy.')
    const { id, args } = permissionProfile({ ...selected, stateDir, root })
    const result = spawnSync(
      cli,
      [
        'sandbox',
        ...args,
        '--permission-profile',
        id,
        '--',
        '/bin/sh',
        '-c',
        script,
        'isolation',
        sandbox,
        ...paths,
      ],
      {
        cwd: workspace,
        env: codexEnvironment(process.env),
        encoding: 'utf8',
        timeout: 15000,
      },
    )
    if (result.status !== 0) {
      if (result.stderr?.includes('sandbox_apply'))
        throw Error(
          'macOS blocked the nested sandbox. Run npm run check:isolation in a regular terminal.',
        )
      throw Error(
        'Sandbox isolation check failed for ' +
          sandbox +
          ' (exit ' +
          result.status +
          '). Verify your installed CLI and policy.',
      )
    }
    console.log(
      'Verified ' + sandbox + ' workspace access, sibling, parent and private state exclusions.',
    )
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
