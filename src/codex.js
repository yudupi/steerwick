import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { execFileSync, spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { Problem } from './problem.js'
import { localLaunch } from './ollama.js'
import { skillDirectories } from './skill-access.js'
import { fileURLToPath } from 'node:url'
import { networkRules, searchModes } from './web.js'
export { Problem }

// Explicit process allowlist. Do not pass arbitrary API keys, npm credentials,
// local app tokens, parent CLI IPC, shell startup hooks or loader overrides.
const childVariables = new Set([
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'PATH',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'CODEX_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SYSTEMROOT',
  'WINDIR',
  'PATHEXT',
])
export function codexEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => childVariables.has(name)))
}

// A unique profile avoids merging a similarly named user profile. Keep the
// single runtime workspace separate from read-only skill resources.
export function permissionProfile({ workspace, stateDir, root, sandbox, web }, input = []) {
  const id = 'steerwick_' + randomBytes(10).toString('hex')
  const codexHome = resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'))
  const paths = [stateDir, join(root, '.local'), join(root, 'logs'), join(codexHome, 'auth.json')]
  const reads = skillDirectories(input, { workspace, privatePaths: paths, codexHome })
  const filesystem = {
    ':minimal': 'read',
    ':workspace_roots': sandbox === 'workspace-write' ? 'write' : 'read',
    ...Object.fromEntries(reads.map((path) => [path, 'read'])),
    ...Object.fromEntries(paths.map((path) => [path, 'deny'])),
  }
  // The launch profile and the per-thread override must enforce the same
  // restrictions. The latter can additionally read selected skill resources.
  const rules = { filesystem, network: networkRules(web) }
  const toml = (value) =>
    typeof value === 'object'
      ? '{' +
        Object.entries(value)
          .map(([key, v]) => JSON.stringify(key) + '=' + toml(v))
          .join(',') +
        '}'
      : JSON.stringify(value)
  const profile = 'permissions.' + id + '=' + toml(rules)
  return {
    id,
    workspace,
    rules,
    args: [
      '-c',
      profile,
      '-c',
      'default_permissions=' + JSON.stringify(id),
      ...(web ? ['--enable', 'network_proxy'] : []),
    ],
  }
}

// npm scripts prepend local node_modules/.bin directories to PATH. Select
// the global npm launcher explicitly, keeping its stable symlink across upgrades.
export function globalCodexPath(prefix) {
  if (!prefix || !isAbsolute(prefix)) throw new Problem(503, 'Expected an absolute global npm prefix.')
  const executable = join(prefix, 'bin', 'codex')
  try {
    accessSync(executable, constants.X_OK)
  } catch {
    throw new Problem(
      503,
      'Global Codex CLI missing or not executable at ' +
        executable +
        '. Install with npm install -g @openai/codex.',
    )
  }
  return executable
}

let npmPrefix = process.env.npm_config_global_prefix
export function resolveCodex() {
  if (!npmPrefix) {
    try {
      npmPrefix = execFileSync('npm', ['prefix', '--global'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      throw new Problem(503, 'Cannot determine the global npm prefix. Check npm on PATH.')
    }
  }
  return globalCodexPath(npmPrefix)
}

// Each active run owns one stdio connection. A crashed child cannot affect another run.
export class Codex {
  pending = new Map()
  serial = 0
  closed = false
  notify = () => {}
  onClose = () => {}
  onRequest = (_, reply) => reply()
  constructor(workspace, provider = 'openai', model, paths) {
    this.paths = paths
    if (paths) this.profile = permissionProfile(paths)
    this.provider = provider
    this.cliPath = resolveCodex()
    const launch =
      provider === 'ollama' ? localLaunch(model) : { args: ['-c', 'model_provider="openai"'] }
    if (paths?.web) {
      const modes = searchModes(paths.web)
      if (modes.length) {
        const script = fileURLToPath(new URL('./web-search.js', import.meta.url))
        const args = [script, JSON.stringify({ modes, block: paths.web.block })]
        launch.args.push(
          '-c',
          'mcp_servers.steerwick_web={command=' +
            JSON.stringify(process.execPath) +
            ',args=' +
            JSON.stringify(args) +
            ',enabled=true,required=true}',
        )
      }
    }
    const child = (this.child = spawn(
      this.cliPath,
      ['app-server', '--stdio', ...launch.args, ...(this.profile?.args ?? [])],
      {
        cwd: workspace,
        env: codexEnvironment(process.env),
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    ))
    if (launch.cleanup) child.once('close', launch.cleanup)
    child.on('error', () => this.close('Cannot launch the global Codex CLI at ' + this.cliPath + '.'))
    child.on('exit', () => this.close('Codex app-server exited unexpectedly.'))
    child.stdin.on('error', () => this.close('Codex input closed.'))
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', () => this.close('Codex output closed.'))
    lines.on('line', (line) => {
      if (this.closed) return
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return this.close('Invalid response from Codex.')
      }
      if (msg.method) {
        if (msg.id != null) {
          this.onRequest(msg, (result) => {
            if (this.closed) return
            const response =
              result === undefined
                ? { error: { code: -32601, message: 'Interactive request unavailable' } }
                : { result }
            child.stdin.write(JSON.stringify({ id: msg.id, ...response }) + '\n')
          })
          return
        }
        if (
          provider === 'openai' &&
          msg.method === 'account/updated' &&
          msg.params?.authMode !== 'chatgpt'
        ) {
          this.notify(msg.method, msg.params ?? {})
          return this.close('ChatGPT authentication changed.')
        }
        this.notify(msg.method, msg.params ?? {})
        return
      }
      const task = this.pending.get(msg.id)
      if (!task) return
      this.pending.delete(msg.id)
      clearTimeout(task.timer)
      if (msg.error)
        task.reject(
          new Problem(
            task.method === 'turn/steer' ? 409 : 502,
            'Codex ' + task.method + ' failed. Check CLI compatibility, sign-in and permissions.',
            task.method === 'turn/steer' ? 'TURN_CONFLICT' : 'PROVIDER_ERROR',
          ),
        )
      else task.resolve(msg.result)
    })
  }
  async call(method, params = {}, resources = []) {
    if (!this.profile || !['thread/start', 'thread/resume'].includes(method))
      return this.request(method, params)
    const { sandbox, ...options } = params
    // Discovery needs the initialized CLI. Give the thread a fresh profile
    // after resolution and verify that Codex actually selected it.
    let profile = this.profile
    if (resources.length) {
      profile = permissionProfile(this.paths, resources)
      options.config = {
        ...options.config,
        ...(this.paths?.web ? { default_permissions: profile.id } : {}),
        permissions: { [profile.id]: profile.rules },
      }
    }
    const { id, workspace } = profile
    const result = await this.request(method, {
      ...options,
      permissions: id,
      runtimeWorkspaceRoots: [workspace],
    })
    if (
      result.activePermissionProfile?.id !== id ||
      result.activePermissionProfile.extends != null ||
      result.cwd !== workspace ||
      result.runtimeWorkspaceRoots?.length !== 1 ||
      result.runtimeWorkspaceRoots[0] !== workspace ||
      result.sandbox?.networkAccess !== !!this.paths?.web
    )
      throw new Problem(
        503,
        'Codex did not confirm the restricted workspace permissions. Check the global CLI and managed policy.',
        'PERMISSION_PROFILE_UNAVAILABLE',
      )
    if (this.paths?.web) {
      const features = await this.request('experimentalFeature/list', {
        threadId: result.thread.id,
        names: ['network_proxy'],
      })
      if (!features.data?.some((f) => f.name === 'network_proxy' && f.enabled === true))
        throw new Problem(503, 'Codex did not confirm the network proxy.', 'WEB_PROXY_UNAVAILABLE')
    }
    return result
  }
  request(method, params = {}) {
    if (this.closed) return Promise.reject(new Problem(503, 'Codex connection closed.'))
    const id = ++this.serial
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close('Codex timed out during ' + method), 45000)
      this.pending.set(id, { resolve, reject, method, timer })
      this.child.stdin.write(JSON.stringify({ method, id, params }) + '\n')
    })
  }
  async initialize(experimental = false, manual = false) {
    const info = await this.call('initialize', {
      ...(experimental || this.profile
        ? { capabilities: { experimentalApi: true, requiredHumanApproval: manual } }
        : {}),
      clientInfo: { name: 'steerwick', version: '1.10.0' },
    })
    this.version = info.userAgent?.split(' ')[0]?.split('/')[1] ?? 'unknown'
    this.child.stdin.write('{"method":"initialized","params":{}}\n')
    if (this.provider === 'openai') await verifyLogin(this)
  }
  close(message = 'Codex connection closed.') {
    if (this.closed) return
    this.closed = true
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer)
      reject(new Problem(503, message))
    }
    this.pending.clear()
    this.child.stdin.end()
    this.child.kill()
    const timer = setTimeout(() => this.child.kill('SIGKILL'), 3000)
    timer.unref()
    this.child.once('close', () => clearTimeout(timer))
    this.onClose(message)
  }
}
export async function verifyLogin(rpc) {
  const { account } = await rpc.call('account/read', { refreshToken: false })
  if (account?.type !== 'chatgpt')
    throw new Problem(
      403,
      'ChatGPT login required. Run codex login with ChatGPT. API-key sessions are refused.',
      'CHATGPT_LOGIN_REQUIRED',
    )
  const identity = account.accountId ?? account.email?.trim().toLowerCase()
  rpc.accountKey = identity
    ? createHash('sha256')
        .update(JSON.stringify([identity, account.workspaceName ?? null]))
        .digest('hex')
    : undefined
}
function usageAllowed(snapshot) {
  const allowed = snapshot.ordinaryUsageAllowed
  return typeof allowed === 'boolean' ? allowed : null
}

export async function allowance(rpc) {
  return usageAllowed(await rpc.call('account/rateLimits/read'))
}

function quotaWindow(bucket, minutes) {
  // Match by duration. Some plans omit a window or use different periods.
  const window = [bucket?.primary, bucket?.secondary].find((w) => w?.windowDurationMins === minutes)
  if (!window || !Number.isFinite(window.usedPercent) || window.usedPercent < 0) return null
  const { usedPercent, resetsAt } = window
  const reset = Number.isSafeInteger(resetsAt) && resetsAt > 0 ? new Date(resetsAt * 1000) : null
  return {
    windowDurationMins: minutes,
    usedPercent,
    remainingPercent: Math.max(0, Number((100 - usedPercent).toFixed(6))),
    resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
  }
}

export async function subscriptionQuota(rpc) {
  // Return only aggregate Codex usage. The upstream response can also contain
  // account identifiers, credit IDs and unrelated metered product limits.
  let snapshot
  try {
    snapshot = await rpc.call('account/rateLimits/read')
  } catch (error) {
    throw new Problem(
      error.statusCode === 503 ? 503 : 502,
      'Could not retrieve the Codex subscription limits.',
      'QUOTA_UNAVAILABLE',
    )
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new Problem(502, 'Invalid Codex subscription limits response.', 'QUOTA_UNAVAILABLE')
  rpc.quotaKey = snapshot.accountId
    ? createHash('sha256')
        .update(JSON.stringify([rpc.accountKey, snapshot.accountId]))
        .digest('hex')
    : rpc.accountKey
  const legacy = snapshot.rateLimits
  const bucket =
    snapshot.rateLimitsByLimitId?.codex ??
    (legacy?.limitId == null || legacy.limitId === 'codex' ? legacy : null)
  return {
    provider: 'openai',
    fetchedAt: new Date().toISOString(),
    ordinaryUsageAllowed: usageAllowed(snapshot),
    fiveHour: quotaWindow(bucket, 300),
    weekly: quotaWindow(bucket, 10080),
  }
}
export async function requireAllowance(rpc) {
  const allowed = await allowance(rpc)
  if (allowed !== true)
    throw new Problem(
      allowed === false ? 429 : 503,
      'Codex did not confirm included usage is available. Run blocked.',
      allowed === false ? 'SUBSCRIPTION_QUOTA_EXHAUSTED' : 'QUOTA_UNAVAILABLE',
    )
}
const labels = new Map([
  ['low', 'Light'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra High'],
])
export async function catalog(rpc, includeHidden = false) {
  const models = []
  let cursor
  do {
    const page = await rpc.call('model/list', { cursor, includeHidden, limit: 100 })
    for (const m of page.data) {
      if (m.hidden && !includeHidden) continue
      models.push({
        provider: 'openai',
        selectable: !m.hidden,
        id: m.model,
        catalogId: m.id ?? m.model,
        hidden: !!m.hidden,
        inputModalities: m.inputModalities ?? ['text', 'image'],
        serviceTiers: m.serviceTiers ?? [],
        defaultServiceTier: m.defaultServiceTier ?? null,
        name: m.displayName,
        description: m.description,
        isDefault: m.isDefault,
        defaultEffort: m.defaultReasoningEffort,
        efforts: m.supportedReasoningEfforts.map(({ reasoningEffort: id, description }) => ({
          id,
          label: labels.get(id) ?? id.charAt(0).toUpperCase() + id.slice(1),
          description,
        })),
      })
    }
    cursor = page.nextCursor
  } while (cursor)
  if (!models.length) throw new Problem(503, 'Codex returned no visible models.')
  return models
}
export function select(models, body) {
  const model =
    body.model === undefined
      ? (models.find((m) => m.isDefault) ?? models[0])
      : models.find((m) => m.id === body.model)
  if (!model)
    throw new Problem(
      400,
      'Unknown or unavailable model for this provider. Check GET /v1/models with the selected provider.',
    )
  if (model.selectable === false) throw new Problem(400, model.description)
  const requested = (body.effort ?? model.defaultEffort).trim().toLowerCase()
  const effort = model.efforts.find((e) => [e.id, e.label].some((v) => v.toLowerCase() === requested))
  if (!effort)
    throw new Problem(
      400,
      'Supported levels for ' + model.id + ' are ' + model.efforts.map((e) => e.label).join(', '),
    )
  const serviceTier = body.serviceTier ?? 'default'
  if (serviceTier !== 'default' && !model.serviceTiers.some((t) => t.id === serviceTier))
    throw new Problem(400, 'Unsupported service tier for ' + model.id)
  return { provider: model.provider, model: model.id, effort: effort.id, serviceTier }
}
