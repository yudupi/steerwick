// This check calls the CLI sandbox directly. No account, model turn or user files.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  const skills = join(process.env.CODEX_HOME, 'skills')
  const bundle = join(skills, 'selected')
  const skill = join(bundle, 'SKILL.md')
  const other = join(skills, 'unselected', 'SKILL.md')
  const refs = join(bundle, 'references')
  const agents = join(bundle, 'agents')
  for (const dir of [refs, agents, join(skills, 'unselected')]) mkdirSync(dir, { recursive: true })
  for (const file of [skill, other, join(refs, 'nested.md'), join(agents, 'openai.yaml')])
    writeFileSync(file, '{}')
  const otherAgents = join(skills, 'unselected', 'agents')
  mkdirSync(otherAgents)
  writeFileSync(join(otherAgents, 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false')
  const linked = join(bundle, 'outside')
  symlinkSync(join(research, 'note'), linked)
  paths.push(other, linked)
  const script = `
    test "$(cat note)" = note || exit 10
    if (echo allowed > output) 2>/dev/null; then
      test "$1" = workspace-write || exit 11
    else
      test "$1" = read-only || exit 12
    fi
    bundle="$2"
    shift 2
    for file in SKILL.md references/nested.md agents/openai.yaml; do
      test "$(cat "$bundle/$file")" = '{}' || exit 15
      if (echo altered >> "$bundle/$file") 2>/dev/null; then exit 16; fi
    done
    if (echo altered > "$bundle/new") 2>/dev/null; then exit 17; fi
    for path in "$@"; do
      if cat "$path" >/dev/null 2>&1; then exit 13; fi
      if (echo altered >> "$path") 2>/dev/null; then exit 14; fi
    done
  `
  for (const sandbox of ['read-only', 'workspace-write']) {
    const selected = selectWorkspace(policy, { workspace: 'drafts', sandbox })
    if (selected.workspace !== drafts || selected.sandbox !== sandbox) throw Error('Invalid run policy.')
    const settings = { ...selected, stateDir, root }
    const explicit = permissionProfile(settings, [{ type: 'skill', path: skill }])
    const { id, args, rules } = permissionProfile(settings, [
      { type: 'implicitSkill', path: skill },
      { type: 'implicitSkill', path: other },
    ])
    if (JSON.stringify(rules) !== JSON.stringify(explicit.rules))
      throw Error('Automatic selection failed to exclude the explicit-only bundle.')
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
        bundle,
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
    // These requests must stop at the proxy. No external service is required.
    const approved = permissionProfile({
      ...settings,
      web: { allow: ['example.com'], block: ['www.example.com'] },
    })
    const blocked = spawnSync(
      cli,
      [
        'sandbox',
        ...approved.args,
        '--permission-profile',
        approved.id,
        '--',
        '/bin/sh',
        '-c',
        `case "$http_proxy" in http://127.0.0.1:*) ;; *) exit 1 ;; esac
       for url in http://127.0.0.1:8787/health http://www.example.com http://unlisted.invalid; do
         code=$(/usr/bin/curl -qsS --max-time 3 -o /dev/null -w '%{http_code}' "$url")
         [ "$code" = 403 ] || exit 2
       done`,
      ],
      { cwd: workspace, env: codexEnvironment(process.env), timeout: 15000 },
    )
    if (blocked.status !== 0) throw Error('Codex web proxy isolation failed for ' + sandbox)
    console.log('Verified web proxy denial for loopback, blocked and unlisted hosts.')
    console.log(
      'Verified ' +
        sandbox +
        ' workspace access, read-only selected skill, sibling, link, parent and private state exclusions.',
    )
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
