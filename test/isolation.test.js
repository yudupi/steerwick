import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Access } from '../src/access.js'
import { skillDirectories } from '../src/skill-access.js'
import {
  codexEnvironment,
  Codex,
  permissionProfile,
  subscriptionQuota,
  verifyLogin,
} from '../src/codex.js'
import { preparePaths, resolvePaths, readOwner, ensureOwner } from '../src/paths.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'steerwick-private-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'work'),
    stateDir = join(root, 'state')
  mkdirSync(workspace, { mode: 0o700 })
  return preparePaths(
    resolvePaths({ STEERWICK_STATE_DIR: stateDir, STEERWICK_WORKSPACE: workspace }, root),
  )
}

test('private owner state persists, legacy token migration is one-time, and legacy logs are untouched', (t) => {
  const paths = fixture(t)
  const legacy = join(paths.root, '.local')
  mkdirSync(legacy, { mode: 0o700 })
  writeFileSync(join(legacy, 'token'), 'a'.repeat(64), { mode: 0o600 })
  mkdirSync(join(paths.root, 'logs'))
  writeFileSync(join(paths.root, 'logs', 'legacy'), 'keep')
  assert.equal(paths.legacy, null)
  assert.throws(() => readOwner(paths), /Start/)
  paths.legacy = legacy
  assert.equal(readOwner(paths), 'a'.repeat(64))
  assert.equal(ensureOwner(paths), 'a'.repeat(64))
  assert.equal(readOwner(paths), 'a'.repeat(64))
  assert.equal(statSync(paths.stateDir).mode & 0o777, 0o700)
  assert.equal(statSync(join(paths.stateDir, 'token')).mode & 0o777, 0o600)
  unlinkSync(join(paths.stateDir, 'token'))
  const rotated = ensureOwner(paths)
  assert.notEqual(rotated, 'a'.repeat(64))
  assert.equal(ensureOwner(paths), rotated)
  assert.equal(readFileSync(join(paths.root, 'logs', 'legacy'), 'utf8'), 'keep')
  assert.equal(existsSync(join(paths.logs, 'legacy')), false)
})

test('state cannot overlap workspace, use symlinked token or accept world-readable files', (t) => {
  const paths = fixture(t)
  symlinkSync(paths.stateDir, join(paths.root, 'link'))
  for (const workspace of [paths.root, paths.stateDir, paths.logs, join(paths.root, 'link')]) {
    assert.throws(() => preparePaths({ ...paths, workspace }), /separate/)
  }
  const target = join(paths.root, 'private')
  writeFileSync(target, 'a'.repeat(64), { mode: 0o600 })
  symlinkSync(target, join(paths.stateDir, 'token'))
  assert.throws(() => ensureOwner(paths), /owner-only/)
  unlinkSync(join(paths.stateDir, 'token'))
  ensureOwner(paths)
  chmodSync(join(paths.stateDir, 'token'), 0o644)
  assert.throws(() => readOwner(paths), /owner-only/)
})

test('state options enforce limits and isolated defaults', () => {
  const p = resolvePaths({})
  assert.equal(p.autoSkills, false)
  assert.equal(resolvePaths({ STEERWICK_AUTO_SKILLS: '1' }).autoSkills, true)
  assert.notEqual(p.stateDir, p.workspace)
  assert.notEqual(p.workspace, p.root)
  assert.equal(p.logDays, 0)
  assert.equal(p.uploadSeconds, 900)
  for (const [key, value] of Object.entries({
    PORT: 0,
    STEERWICK_MAX_RUN_SECONDS: 86401,
    STEERWICK_HISTORY_DAYS: 0,
    STEERWICK_LOG_DAYS: -1,
    STEERWICK_UPLOAD_SECONDS: 'abc',
    STEERWICK_SANDBOX: 'off',
  }))
    assert.throws(() => resolvePaths({ [key]: value }))
})

test('app credentials default to quota only, store digests, revoke across processes and reject invalid grants', (t) => {
  const paths = fixture(t)
  const server = new Access(paths.stateDir)
  const cli = (...args) =>
    execFileSync(process.execPath, ['scripts/token.js', ...args], {
      env: { ...process.env, STEERWICK_STATE_DIR: paths.stateDir },
      encoding: 'utf8',
    })
  const { id, token } = JSON.parse(cli('create', 'dashboard'))
  assert.deepEqual(server.authenticate(token), { id, scopes: ['quota:read'] })
  assert.equal(server.isActive(id), true)
  assert.equal(server.authenticate(token + 'x'), null)
  assert.equal(server.authenticate(''), null)
  const raw = readFileSync(join(paths.stateDir, 'clients', id + '.json'), 'utf8')
  assert(!raw.includes(token))
  assert.deepEqual(JSON.parse(cli('list')), [{ id, name: 'dashboard', scopes: ['quota:read'] }])
  cli('revoke', id)
  assert.equal(server.authenticate(token), null)
  assert.equal(server.isActive(id), false)
  assert.throws(() => server.create('client', ['owner']))
  assert.throws(() => server.create('client', []))
  assert.throws(() => server.revoke('owner'))
  assert.throws(() => server.revoke('../paths'))
  const a = server.create('notes', ['runs:read', 'requests:respond'])
  assert.deepEqual(server.authenticate(a.token).scopes, ['runs:read', 'requests:respond'])
})

test('worker allowlist drops synthetic secrets and startup hooks', () => {
  const allowed = { PATH: '/bin', HOME: '/sample', CODEX_HOME: '/sample/.codex' }
  const config = {
    ...allowed,
    OPENAI_API_KEY: 'dummy',
    STEERWICK_TOKEN: 'dummy',
    GITHUB_TOKEN: 'dummy',
    AWS_ACCESS_KEY_ID: 'dummy',
    NODE_OPTIONS: 'dummy',
    BASH_ENV: 'dummy',
    MY_PRIVATE_DATA: 'dummy',
    npm_config_auth: 'dummy',
  }
  assert.deepEqual(codexEnvironment(config), allowed)
})

test('thread creation and resume require confirmed CLI permission profile and single workspace', async (t) => {
  const paths = fixture(t)
  const profile = permissionProfile(paths)
  assert(profile.args.includes('default_permissions=' + JSON.stringify(profile.id)))
  assert(profile.args[1].includes(JSON.stringify(paths.stateDir) + '="deny"'))
  assert(profile.args[1].includes('":workspace_roots"="read"'))
  assert(
    permissionProfile({ ...paths, sandbox: 'workspace-write' }).args[1].includes(
      '":workspace_roots"="write"',
    ),
  )
  const answer = {
    activePermissionProfile: { id: profile.id, extends: null },
    cwd: paths.workspace,
    runtimeWorkspaceRoots: [paths.workspace],
    sandbox: { type: 'readOnly', networkAccess: false },
  }
  const transport = {
    profile,
    request: async (_, params) => {
      assert.equal(params.sandbox, undefined)
      assert.equal(params.permissions, profile.id)
      assert.deepEqual(params.runtimeWorkspaceRoots, [paths.workspace])
      return answer
    },
  }
  for (const method of ['thread/start', 'thread/resume']) {
    assert.equal(await Codex.prototype.call.call(transport, method, { sandbox: 'read-only' }), answer)
    for (const change of [
      { activePermissionProfile: null },
      { runtimeWorkspaceRoots: [paths.workspace, paths.stateDir] },
      { sandbox: { networkAccess: true } },
    ]) {
      await assert.rejects(
        Codex.prototype.call.call(
          { ...transport, request: async () => ({ ...answer, ...change }) },
          method,
        ),
        { statusCode: 503 },
      )
    }
  }
})

test('quota account keys distinguish workspace and backend identity without exposing email', async () => {
  const rpc = {
    call: async () => ({
      account: { type: 'chatgpt', email: 'a@example.invalid', workspaceName: 'One' },
      accountId: 'user-1',
    }),
  }
  await verifyLogin(rpc)
  const key = rpc.accountKey
  assert.match(key, /^[a-f0-9]{64}$/)
  const first = await subscriptionQuota(rpc)
  const quotaKey = rpc.quotaKey
  assert(!JSON.stringify(first).includes('user-1'))
  rpc.call = async () => ({
    account: { type: 'chatgpt', email: 'a@example.invalid', workspaceName: 'Two' },
    accountId: 'user-2',
  })
  await verifyLogin(rpc)
  await subscriptionQuota(rpc)
  assert.notEqual(rpc.accountKey, key)
  assert.notEqual(rpc.quotaKey, quotaKey)
})

test('Steerwick retains the original home, credentials and manual settings on upgrade', (t) => {
  const { root } = fixture(t)
  const fresh = resolvePaths({}, root, root)
  assert.equal(fresh.stateDir, join(root, '.steerwick', 'state'))
  assert.equal(fresh.manualRequests, false)
  const oldHome = join(root, '.codex-headless')
  const stateDir = join(oldHome, 'state')
  const workspace = join(oldHome, 'workspace')
  mkdirSync(workspace, { recursive: true, mode: 0o700 })
  const before = preparePaths(
    resolvePaths({ HEADLESS_STATE_DIR: stateDir, HEADLESS_WORKSPACE: workspace }, root, root),
  )
  const owner = ensureOwner(before)
  const client = new Access(stateDir).create('app')
  const after = preparePaths(resolvePaths({ HEADLESS_MANUAL_REQUESTS: '1' }, root, root))
  assert.equal(after.stateDir, stateDir)
  assert.equal(after.workspace, workspace)
  assert.equal(after.manualRequests, true)
  assert.equal(readOwner(after), owner)
  assert.equal(new Access(after.stateDir).authenticate(client.token).id, client.id)
  assert.equal(existsSync(fresh.stateDir), false)
})

test('legacy configuration aliases remain supported and new values take precedence', () => {
  const old = {
    HEADLESS_WORKSPACE: '/demo',
    HEADLESS_STATE_DIR: '/private/state',
    HEADLESS_UPLOAD_SECONDS: '123',
    HEADLESS_HISTORY_DAYS: '10',
    HEADLESS_LOG_DAYS: '2',
    HEADLESS_MAX_RUN_SECONDS: '240',
    HEADLESS_SANDBOX: 'workspace-write',
    HEADLESS_MANUAL_REQUESTS: '1',
  }
  const current = Object.fromEntries(
    Object.entries(old).map(([k, v]) => [k.replace('HEADLESS_', 'STEERWICK_'), v]),
  )
  assert.deepEqual(resolvePaths(old), resolvePaths(current))
  const paths = resolvePaths({ ...old, STEERWICK_MANUAL_REQUESTS: '0', STEERWICK_SANDBOX: 'read-only' })
  assert.equal(paths.manualRequests, false)
  assert.equal(paths.sandbox, 'read-only')
  assert.throws(() => resolvePaths({ ...old, STEERWICK_STATE_DIR: '' }), /Empty/)
})

test('token CLI stores physical workspace grants, excludes secrets from list and rejects invalid options', (t) => {
  const paths = fixture(t)
  const alias = join(paths.root, 'alias')
  symlinkSync(paths.workspace, alias)
  const cli = (...args) =>
    execFileSync(process.execPath, ['scripts/token.js', ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, STEERWICK_STATE_DIR: paths.stateDir },
    })
  const { token, ...entry } = JSON.parse(
    cli(
      'create',
      'editor',
      'discovery:read,runs:create',
      '--workspace',
      alias,
      '--sandbox',
      'workspace-write',
    ),
  )
  assert.match(token, /^sw_/)
  assert.equal(entry.workspace, paths.workspace)
  assert.equal(entry.sandbox, 'workspace-write')
  assert.deepEqual(JSON.parse(cli('list')), [entry])
  const access = new Access(paths.stateDir)
  assert.equal(access.authenticate(token).workspace, paths.workspace)
  for (const args of [
    ['--workspace', 'relative'],
    ['--workspace', paths.stateDir],
    ['--workspace', paths.root],
    ['--sandbox', 'off'],
    ['--sandbox', 'read-only', '--sandbox', 'workspace-write'],
    ['--invalid'],
  ])
    assert.throws(() => cli('create', 'test', ...args))
  assert.equal(access.list().length, 1)
  cli('revoke', entry.id)
  assert.equal(access.authenticate(token), null)
})

test('additional workspace roots are existing physical directories separate from protected state', (t) => {
  const paths = fixture(t)
  const extra = join(paths.root, 'second')
  mkdirSync(extra)
  const options = (value) =>
    preparePaths(
      resolvePaths(
        {
          STEERWICK_STATE_DIR: paths.stateDir,
          STEERWICK_WORKSPACE: paths.workspace,
          STEERWICK_WORKSPACE_ROOTS: value,
        },
        paths.root,
      ),
    )
  assert.deepEqual(options(extra + ':' + paths.workspace).workspaceRoots, [paths.workspace, extra])
  for (const path of [
    paths.stateDir,
    paths.logs,
    paths.root,
    extra + ':',
    'relative',
    join(extra, 'missing'),
  ])
    assert.throws(() => options(path))
})

test('pre-existing app credentials still validate with their original digest and scopes', (t) => {
  const paths = fixture(t)
  const access = new Access(paths.stateDir)
  const { id, token } = access.create('old', ['runs:create'])
  const original = token.replace(/^sw_/, 'ch_')
  const file = join(paths.stateDir, 'clients', id + '.json')
  const record = JSON.parse(readFileSync(file))
  record.digest = createHash('sha256').update(original).digest('hex')
  writeFileSync(file, JSON.stringify(record))
  assert.deepEqual(access.authenticate(original), { id, scopes: ['runs:create'] })
  assert.equal(access.authenticate(token), null)
})

test('selected Codex bundles are read-only per thread, never workspace roots', async (t) => {
  const paths = fixture(t)
  const codexHome = join(paths.root, 'codex')
  const original = process.env.CODEX_HOME
  process.env.CODEX_HOME = codexHome
  t.after(() => {
    if (original === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = original
  })
  const bundle = (dir) => {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'SKILL.md')
    writeFileSync(path, 'description')
    return { type: 'skill', path }
  }
  const user = join(codexHome, 'skills', 'example')
  const system = join(codexHome, 'skills', '.system', 'example')
  const plugin = join(codexHome, 'plugins', 'cache', 'example', 'plugin', '1.0', 'skills', 'example')
  const selected = [user, system, plugin].map(bundle)
  const personal = join(paths.root, '.agents', 'skills', 'personal')
  const item = bundle(personal)
  assert.deepEqual(
    skillDirectories([item, item], {
      home: paths.root,
      codexHome,
      workspace: paths.workspace,
      privatePaths: [paths.stateDir],
    }),
    [personal],
  )
  const local = bundle(join(paths.workspace, '.agents', 'skills', 'local'))
  const other = bundle(join(codexHome, 'skills', 'other'))
  const implicit = (item) => ({ type: 'implicitSkill', path: item.path })
  const metadata = join(codexHome, 'skills', 'other', 'agents')
  mkdirSync(metadata)
  const yaml = join(metadata, 'openai.yaml')
  for (const content of [
    'policy:\n  allow_implicit_invocation: false',
    'policy: {allow_implicit_invocation: false}',
    'policy: [',
    'policy: {allow_implicit_invocation: "false"}',
    'x'.repeat(65537),
  ]) {
    writeFileSync(yaml, content)
    const automatic = permissionProfile(paths, [implicit(selected[0]), implicit(other)])
    assert.deepEqual(automatic.rules, permissionProfile(paths, [selected[0]]).rules)
  }
  writeFileSync(yaml, 'policy: {allow_implicit_invocation: true}')
  assert.deepEqual(
    permissionProfile(paths, [implicit(other)]).rules,
    permissionProfile(paths, [other]).rules,
  )
  unlinkSync(yaml)
  symlinkSync(selected[0].path, yaml)
  assert.deepEqual(permissionProfile(paths, [implicit(other)]).rules, permissionProfile(paths).rules)
  for (const sandbox of ['read-only', 'workspace-write']) {
    const settings = { ...paths, sandbox }
    const profile = permissionProfile(settings)
    const transport = {
      profile,
      paths: settings,
      request: async (_, params) => {
        assert.deepEqual(params.runtimeWorkspaceRoots, [paths.workspace])
        assert.equal(params.config.web_search, 'disabled')
        assert.notEqual(params.permissions, profile.id)
        const rules = params.config.permissions[params.permissions]
        assert.deepEqual(rules.network, { enabled: false })
        assert.deepEqual(rules.filesystem, {
          ...profile.rules.filesystem,
          [user]: 'read',
          [system]: 'read',
          [plugin]: 'read',
        })
        return {
          activePermissionProfile: { id: params.permissions },
          cwd: paths.workspace,
          runtimeWorkspaceRoots: [paths.workspace],
          sandbox: { networkAccess: false },
        }
      },
    }
    for (const method of ['thread/start', 'thread/resume'])
      await Codex.prototype.call.call(transport, method, { config: { web_search: 'disabled' } }, [
        ...selected,
        local,
      ])
    assert.equal(profile.rules.filesystem[user], undefined)
    assert.deepEqual(
      permissionProfile(settings, [
        { ...other, type: 'mention' },
        { type: 'text', text: '$example' },
      ]).rules,
      profile.rules,
    )
  }

  const outside = bundle(join(paths.root, 'untrusted'))
  const pattern = bundle(join(codexHome, 'skills', 'glob*'))
  const link = join(codexHome, 'skills', 'redirect')
  symlinkSync(join(paths.root, 'untrusted'), link)
  const localLink = join(paths.workspace, 'redirect')
  symlinkSync(join(paths.root, 'untrusted'), localLink)
  for (const path of [
    outside.path,
    pattern.path,
    join(link, 'SKILL.md'),
    join(localLink, 'SKILL.md'),
    join(codexHome, 'auth.json'),
    join(codexHome, 'skills', 'SKILL.md'),
    join(user, 'missing', 'SKILL.md'),
    user + '/../other/SKILL.md',
  ]) {
    assert.throws(() => permissionProfile(paths, [{ type: 'skill', path }]), {
      code: 'SKILL_PATH_DENIED',
    })
    assert.deepEqual(
      permissionProfile(paths, [implicit({ path })]).rules,
      permissionProfile(paths).rules,
    )
  }
  assert.throws(() => permissionProfile({ ...paths, stateDir: join(user, 'private') }, selected), {
    code: 'SKILL_PATH_DENIED',
  })
})
