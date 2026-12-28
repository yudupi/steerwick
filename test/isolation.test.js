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
import {
  codexEnvironment,
  Codex,
  permissionProfile,
  subscriptionQuota,
  verifyLogin,
} from '../src/codex.js'
import { preparePaths, resolvePaths, readOwner, ensureOwner } from '../src/paths.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'headless-private-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const workspace = join(root, 'work'),
    stateDir = join(root, 'state')
  mkdirSync(workspace, { mode: 0o700 })
  return preparePaths(
    resolvePaths({ HEADLESS_STATE_DIR: stateDir, HEADLESS_WORKSPACE: workspace }, root),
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
  assert.notEqual(p.stateDir, p.workspace)
  assert.notEqual(p.workspace, p.root)
  assert.equal(p.logDays, 0)
  assert.equal(p.uploadSeconds, 900)
  for (const [key, value] of Object.entries({
    PORT: 0,
    HEADLESS_MAX_RUN_SECONDS: 86401,
    HEADLESS_HISTORY_DAYS: 0,
    HEADLESS_LOG_DAYS: -1,
    HEADLESS_UPLOAD_SECONDS: 'abc',
    HEADLESS_SANDBOX: 'off',
  }))
    assert.throws(() => resolvePaths({ [key]: value }))
})

test('app credentials default to quota only, store digests, revoke across processes and reject invalid grants', (t) => {
  const paths = fixture(t)
  const server = new Access(paths.stateDir)
  const cli = (...args) =>
    execFileSync(process.execPath, ['scripts/token.js', ...args], {
      env: { ...process.env, HEADLESS_STATE_DIR: paths.stateDir },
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
    CODEX_HEADLESS_TOKEN: 'dummy',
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
