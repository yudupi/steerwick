import { Conversations } from './conversations.js'
import { checkWorkspace, inside, policyFor, selectWorkspace } from './workspaces.js'
import { projectRoot } from './paths.js'
import { recentLimit, runSlots } from './monitor.js'
import { RunHistory } from './run-history.js'
import { Activity } from './activity.js'
import { webGuidance, webObservation, evidenceRules } from './web.js'
import { observeSkills } from './skill-access.js'
import { outputValidator } from './output-schema.js'
import { QuotaMonitor } from './quota.js'
import { Requests, decline } from './requests.js'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import {
  Codex,
  Problem,
  allowance,
  subscriptionQuota,
  catalog,
  requireAllowance,
  select,
  verifyLogin,
} from './codex.js'

import { ollamaModels, localProvider, forRun } from './ollama.js'
import { Uploads, skills, integrations, prepare } from './inputs.js'

const now = () => new Date().toISOString()

const terminal = { completed: 'completed', failed: 'failed', interrupted: 'cancelled' }

const usageKeys = [
  'inputTokens',
  'outputTokens',
  'totalTokens',
  'cachedInputTokens',
  'cacheWriteInputTokens',
  'reasoningOutputTokens',
]

// 'last' is one model request and a turn may perform many of those. Use the
// preceding turn's cumulative counters instead. Missing or reset baselines
// cannot yield a reliable delta.
function usage(total, baseline) {
  const counters = {}
  const delta = {}
  let known = baseline !== null
  for (const key of usageKeys) {
    const value = total[key]
    if (!Number.isSafeInteger(value) || value < 0) continue
    counters[key] = value
    const prior = baseline === undefined ? 0 : baseline?.[key]
    if (prior !== undefined && prior <= value) delta[key] = value - prior
    else if (prior !== undefined) known = false
  }
  if (!usageKeys.slice(0, 3).every((key) => key in counters)) return
  return {
    usage: counters,
    turnUsage: known && usageKeys.slice(0, 3).every((key) => key in delta) ? delta : null,
  }
}

class Run {
  events = []
  listeners = new Set()
  early = []
  changes = new Map()
  constructor(rpc, folder, choice, threadId, context, persist) {
    this.activity = new Activity(!!context.attempt?.chat.inspectTools, choice.webSearch === 'approved')
    this.context = context
    this.rpc = rpc
    this.info = {
      id: context.attempt?.runId ?? randomUUID(),
      ...(context.attempt && {
        conversationId: context.attempt.chat.id,
        ordinal: context.attempt.chat.ordinal + 1,
        ...(context.attempt.chat.latestRunId && { previousRunId: context.attempt.chat.latestRunId }),
      }),
      threadId,
      workspace: context.workspace,
      sandbox: context.sandbox,
      persist,
      executionTimeoutSeconds: context.executionTimeoutSeconds,
      turnUsage: null,
      skillReads: [],
      webTools: [],
      pendingRequests: 0,
      interaction: context.manual ? 'manual' : 'none',
      ...choice,
      startedAt: now(),
      status: 'running',
      lastEventId: 0,
    }
    this.log = join(folder, this.info.id + '.jsonl')
    this.record('run.starting', choice)
    this.requests = new Requests(this, context.manual, context.seconds)
    rpc.onRequest = (msg, reply) => {
      if (!msg.params || msg.params.threadId !== threadId) return decline(msg.method, reply)
      const handle = () => this.requests.receive(msg, reply, this.changes.get(msg.params.itemId))
      if (!this.info.turnId) this.early.push(handle)
      else handle()
    }
    rpc.notify = (method, params) => {
      if (method === 'account/rateLimits/updated' || method === 'account/updated') {
        if (method === 'account/updated') context.quota?.forgetAccount()
        context.quota?.invalidate()
        return
      }
      if (params.threadId !== threadId) return
      // Codex may send turn/started or even turn/completed before the RPC result.
      if (!this.info.turnId) this.early.push(() => this.receive(method, params))
      else this.receive(method, params)
    }
    rpc.onClose = (reason) => this.finish('failed', reason, 'WORKER_EXITED')
  }
  record(type, details = {}) {
    const info = this.info
    const event = { seq: ++info.lastEventId, at: now(), runId: info.id, type, ...details }
    const { text, ...safe } = event
    try {
      appendFileSync(this.log, JSON.stringify(safe) + '\n', { mode: 0o600 })
    } catch {
      if (type === 'run.starting') throw new Problem(500, 'Cannot create activity log.')
      console.error('Activity log unavailable for run ' + info.id)
    }
    if (
      this.context.attempt &&
      (type.startsWith('request.') ||
        type === 'skill.read' ||
        (type === 'item/completed' && details.webTool) ||
        type === 'run.cancelling' ||
        type === 'run.expiring')
    ) {
      try {
        this.context.conversations.progress(info)
      } catch {
        this.checkpointFailed = true
      }
    }
    this.events.push(event)
    if (this.events.length > 4000) this.events.splice(0, 500)
    for (const send of this.listeners) send(event)
  }
  checkCredential() {
    if (this.context.active && !this.context.active()) throw new Problem(401, 'Client token revoked.')
  }
  async start(input, body) {
    this.checkCredential()
    this.context.skillObserver.requested(input, body.prompt)
    const { attempt, conversations } = this.context
    if (attempt) {
      conversations.begin(this.info, this.context.accountKey)
      attempt.dispatched = true
    } else if (this.info.persist) {
      const { history, clientId, accountKey } = this.context
      history.begin(this.info, clientId, accountKey, body.previousRunId)
      this.saved = true
    }
    const { threadId, model, effort } = this.info
    const { turn } = await this.rpc.call('turn/start', {
      threadId,
      model,
      effort,
      input,
      serviceTierForTurn: this.info.serviceTier,
      outputSchema: body.outputSchema,
      summary: body.reasoningSummary,
      ...(body.mode
        ? {
            collaborationMode: {
              mode: body.mode,
              settings: { model, reasoning_effort: effort, developer_instructions: null },
            },
          }
        : {}),
    })
    if (this.info.finishedAt) throw new Problem(503, 'Run closed during startup.')
    if (!turn.id) throw new Problem(502, 'Missing turn ID.')
    this.info.turnId = turn.id
    if (attempt) conversations.accepted(this.info, this.context.clientId, attempt.messageId, body.prompt)
    this.deadline = setTimeout(() => this.expire(), this.info.executionTimeoutSeconds * 1000)
    this.deadline.unref()
    this.record('run.started', {
      attachments: body.attachments?.length ?? 0,
      skills: body.skills?.length ?? 0,
    })
    if (this.saved) this.context.history.save(this.info)
    for (const processEvent of this.early) processEvent()
    this.early = []
    if (terminal[turn.status]) this.receive('turn/completed', { turn })
  }
  receive(method, p) {
    if (method === 'serverRequest/resolved') return this.requests.resolved(p.requestId)
    if (this.info.finishedAt || (p.turnId ?? p.turn?.id) !== this.info.turnId) return
    const item = p.item
    switch (method) {
      case 'turn/started':
      case 'turn/plan/updated':
        this.record(method)
        break
      case 'model/rerouted':
        this.info.actualModel = p.toModel
        this.record(method, { model: p.toModel })
        break
      case 'thread/tokenUsage/updated':
        if (p.tokenUsage?.total)
          Object.assign(this.info, usage(p.tokenUsage.total, this.context.baseline))
        this.record(method)
        break
      case 'item/started':
      case 'item/completed': {
        if (this.context.manual && item.type === 'fileChange') {
          if (method === 'item/started') this.changes.set(item.id, item.changes)
          else this.changes.delete(item.id)
        }
        this.activity.observe(item, method === 'item/completed')
        const data = { itemType: item.type, itemId: item.id }
        const webTool = webObservation(item, method === 'item/completed')
        if (webTool) {
          data.webTool = webTool
          if (method === 'item/completed') {
            this.info.webTools = [...this.info.webTools.slice(-31), webTool]
            if (this.saved) this.context.history.save(this.info)
          }
        }
        if (typeof item.status === 'string') data.status = item.status
        if (Number.isInteger(item.exitCode)) data.exitCode = item.exitCode
        if (item.type === 'plan' && method === 'item/completed') this.info.plan = item.text
        if (item.type === 'agentMessage' && method === 'item/completed') {
          if (this.context.manual && item.questions?.length) this.requests.asyncQuestions(item)
          data.characters = item.text.length
          if (item.phase !== 'commentary' && item.delivery !== 'async' && !item.questions?.length)
            this.info.output = item.text
        }
        this.record(method, data)
        if (method === 'item/completed') {
          for (const read of this.context.skillObserver.reads(item)) {
            const skillRead = { ...read, at: now() }
            this.info.skillReads.push(skillRead)
            this.record('skill.read', { skillRead })
            if (this.saved) this.context.history.save(this.info)
          }
        }
        break
      }
      case 'item/plan/delta':
        this.record('plan.delta', { itemId: p.itemId, text: p.delta, characters: p.delta.length })
        break
      case 'item/agentMessage/delta':
        this.record('message.delta', { itemId: p.itemId, text: p.delta, characters: p.delta.length })
        break
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
        this.activity.delta(p.itemId, p.delta)
        this.record(method, { itemId: p.itemId, characters: p.delta.length })
        break
      case 'error':
        this.record(p.willRetry ? 'turn.retrying' : 'turn.error')
        break
      case 'turn/completed': {
        // An accepted steer can race the final notification. Commit it first.
        if (this.delivering) {
          this.deferredCompletion = p
          return
        }
        this.confirmed = true
        const answer = p.turn.items?.findLast(
          (i) =>
            i.type === 'agentMessage' &&
            i.phase !== 'commentary' &&
            i.delivery !== 'async' &&
            !i.questions?.length,
        )
        if (answer) this.info.output = answer.text
        if (this.info.plan) this.info.output = this.info.plan
        if (this.context.validate && p.turn.status === 'completed' && !this.expired) {
          try {
            const result = JSON.parse(this.info.output)
            if (!this.context.validate(result)) throw Error()
            this.info.result = result
          } catch {
            return this.finish(
              'failed',
              'The model response did not match outputSchema.',
              'OUTPUT_SCHEMA_VALIDATION_FAILED',
            )
          }
        }
        this.finish(terminal[p.turn.status] ?? 'failed', p.turn.error?.message)
      }
    }
  }
  expire() {
    if (this.info.finishedAt) return
    this.expired = true
    const cancelling = this.info.status === 'cancelling'
    this.info.status = 'cancelling'
    this.requests.close()
    this.record('run.expiring')
    clearTimeout(this.cancelTimer)
    this.cancelTimer = setTimeout(() => this.finish('timed_out'), this.context.graceMs)
    if (!cancelling) {
      const { threadId, turnId } = this.info
      this.rpc.call('turn/interrupt', { threadId, turnId }).catch(() => this.finish('timed_out'))
    }
  }
  finish(status, error, errorCode) {
    if (this.info.finishedAt) return
    if (this.expired) {
      status = 'timed_out'
      error = 'Run exceeded its execution deadline.'
      errorCode = 'RUN_TIMEOUT'
    }
    if (status === 'failed') this.info.errorCode = errorCode ?? 'PROVIDER_ERROR'
    else if (errorCode) this.info.errorCode = errorCode
    clearTimeout(this.deadline)
    this.context.validate = null
    this.requests.close()
    this.changes.clear()
    Object.assign(this.info, { status, finishedAt: now() })
    if (error) this.info.error = error
    this.activity.pending.clear()
    const { attempt, conversations, clientId } = this.context
    if (attempt?.dispatched) {
      try {
        conversations.settle(
          this.info,
          clientId,
          !!this.confirmed && !this.checkpointFailed,
          this.activity.snapshot(),
        )
      } catch {
        this.info.status = 'failed'
        this.info.errorCode = 'CHECKPOINT_FAILED'
        // A failed body write must not publish an idle continuation. If the
        // database is writable again, retain an explicitly uncertain outcome.
        try {
          conversations.settle(this.info, clientId, false)
        } catch {
          /* recovery on restart */
        }
        console.error('Could not checkpoint managed run ' + this.info.id)
      }
    }
    this.record('run.' + this.info.status, { status: this.info.status })
    if (this.saved) this.context.history.save(this.info)
    this.listeners.clear()
    clearTimeout(this.cancelTimer)
    const rpc = this.rpc
    this.context.skillObserver = null
    this.rpc = null
    rpc?.close()
    this.context.quota?.invalidate(true)
  }
  async wait(seconds) {
    if (this.info.finishedAt || this.info.pendingRequests || !seconds) return this.info
    return new Promise((resolve) => {
      const ready = () => {
        clearTimeout(timer)
        this.listeners.delete(observe)
        resolve(this.info)
      }
      const observe = () => {
        if (this.info.finishedAt || this.info.pendingRequests) ready()
      }
      const timer = setTimeout(ready, seconds * 1000)
      this.listeners.add(observe)
    })
  }
  checkActive() {
    if (this.info.status !== 'running') throw new Problem(409, 'Run is ' + this.info.status + '.')
  }
  steeringCount = 0
  steer(body, { check, messageId = randomUUID(), question = false } = {}) {
    if (this.steeringCount >= 4)
      return Promise.reject(
        new Problem(429, 'Wait for previous steering input to settle.', 'STEER_CAPACITY_EXCEEDED', 1),
      )
    this.steeringCount++
    // A request answer is delivered through the same native method, but must
    // never be copied into a chat transcript.
    const deliver = () =>
      this.deliver(body, check, messageId, question).finally(() => {
        this.steeringCount--
      })
    const sent = this.steering ? this.steering.then(deliver) : deliver()
    this.steering = sent.then(
      () => {},
      () => {},
    )
    return sent
  }
  async deliver(body, check, messageId, question) {
    this.checkCredential()
    this.checkActive()
    if (this.info.provider === 'ollama' && body.mentions?.length)
      throw new Problem(400, 'Connected app mentions are disabled for Ollama.')
    const { threadId, turnId } = this.info
    const { workspace, uploads, modalities } = this.context
    checkWorkspace(workspace, [workspace])
    const input = await prepare(this.rpc, workspace, uploads, modalities, body)
    this.checkActive()
    if (this.info.provider === 'openai') {
      await verifyLogin(this.rpc)
      this.checkActive()
      if ((this.rpc.accountKey ?? null) !== this.context.accountKey)
        throw new Problem(403, 'Codex account changed.', 'ACCOUNT_CHANGED')
      await requireAllowance(this.rpc)
      this.checkActive()
    }
    checkWorkspace(workspace, [workspace])
    check?.()
    this.checkCredential()
    const { attempt, clientId, conversations } = this.context
    if (attempt && !question) conversations.capacity(clientId)
    this.delivering = true
    try {
      const result = await this.rpc.call('turn/steer', {
        threadId,
        expectedTurnId: turnId,
        input,
      })
      if (result.turnId !== turnId) throw new Problem(409, 'Unexpected turn ID.')
      this.context.skillObserver?.requested(input, body.message)
      if (attempt && !question) {
        try {
          conversations.steered(this.info, clientId, messageId, body.message)
        } catch {
          this.checkpointFailed = true
          throw new Problem(503, 'Steering delivery uncertain. Do not retry.', 'STEER_UNCERTAIN')
        }
      }
      if (!this.info.finishedAt)
        this.record('run.steered', {
          characters: body.message.length,
          attachments: body.attachments?.length ?? 0,
          skills: body.skills?.length ?? 0,
        })
    } finally {
      this.delivering = false
      if (this.deferredCompletion) {
        const complete = this.deferredCompletion
        this.deferredCompletion = null
        this.receive('turn/completed', complete)
      }
    }
    return this.info
  }
  async cancel() {
    this.checkActive()
    const { threadId, turnId } = this.info
    this.info.status = 'cancelling'
    this.requests.close()
    this.record('run.cancelling')
    this.cancelTimer = setTimeout(
      () => this.finish('failed', 'Interrupt timed out. Codex process closed.', 'INTERRUPT_TIMEOUT'),
      15000,
    )
    try {
      await this.rpc.call('turn/interrupt', { threadId, turnId })
    } catch (e) {
      if (!this.info.finishedAt && !this.expired) {
        clearTimeout(this.cancelTimer)
        this.info.status = 'running'
        if (this.context.attempt) this.context.conversations.progress(this.info)
        throw e
      }
    }
    return this.info
  }
  after(cursor) {
    if (cursor < this.events[0].seq - 1)
      throw new Problem(410, 'Event cursor expired. Restart at after=' + (this.events[0].seq - 1))
    if (cursor > this.info.lastEventId) throw new Problem(400, 'Cursor exceeds lastEventId.')
    return this.events.filter((e) => e.seq > cursor)
  }
}

// Recovered entries expose only their saved metadata and cannot receive input.
function archived(entry) {
  const inactive = () => {
    throw new Problem(409, 'Run is no longer active.')
  }
  return {
    info: entry.info,
    context: { accountKey: entry.accountKey },
    requests: { list: () => ({ requests: [] }), respond: inactive },
    steer: inactive,
    cancel: inactive,
    wait: async () => entry.info,
    after() {
      throw new Problem(410, 'Run events expired. Use the saved run metadata.', 'EVENT_CURSOR_EXPIRED')
    },
  }
}

export class Runs {
  resuming = new Set()
  records = new Map()
  clients = new Set()
  pools = { runs: 0, discovery: 0, quota: 0 }
  closed = false
  constructor({
    workspace = process.cwd(),
    workspaceRoots,
    sandbox = 'read-only',
    logs,
    stateDir = logs,
    manualRequests = false,
    web = null,
    autoSkills = false,
    transcripts = true,
    connect = (cwd, provider, model, mode, turnWeb) =>
      new Codex(cwd, provider, model, {
        root: projectRoot,
        stateDir,
        workspace: cwd,
        sandbox: mode,
        web: turnWeb,
      }),
    localModels = ollamaModels,
    quotaIntervalMs,
    uploadSeconds = 900,
    historyDays = 30,
    logDays = 0,
    maxRunSeconds = 3600,
    graceMs = 3000,
  }) {
    workspace = realpathSync.native(workspace)
    this.workspaceRoots = workspaceRoots ?? [workspace]
    Object.assign(this, {
      workspace,
      sandbox,
      logs,
      connect,
      manualRequests,
      web,
      autoSkills,
      localModels,
    })
    mkdirSync(logs, { recursive: true, mode: 0o700 })
    for (const [value, name, min, max] of [
      [maxRunSeconds, 'maxRunSeconds', 1, 86400],
      [historyDays, 'historyDays', 1, 3650],
      [logDays, 'logDays', 0, 3650],
    ]) {
      if (!Number.isSafeInteger(value) || value < min || value > max)
        throw Error('Invalid ' + name + '.')
    }
    this.uploads = new Uploads(uploadSeconds)
    this.maxRunSeconds = maxRunSeconds
    this.graceMs = graceMs
    this.history = new RunHistory({ stateDir, logs, workspace, historyDays, logDays })
    this.conversations = new Conversations(this, transcripts)
    this.prune()
    this.pruneTimer = setInterval(() => this.prune(), 86400000)
    this.pruneTimer.unref()
    this.quota = new QuotaMonitor(
      () =>
        this.use(
          async (rpc) => {
            const quota = await subscriptionQuota(rpc)
            return { accountKey: rpc.accountKey, quotaKey: rpc.quotaKey, quota }
          },
          { quotaRead: true },
        ),
      stateDir,
      quotaIntervalMs,
    )
  }
  prune() {
    try {
      const active = new Set(
        [...this.records.values()].filter((r) => !r.info.finishedAt).map((r) => r.info.id),
      )
      const cutoff = this.history.prune(active)
      this.conversations.prune(cutoff)
      for (const [id, run] of this.records)
        if (Date.parse(run.info.finishedAt) < cutoff) this.records.delete(id)
    } catch {
      console.error('Could not prune run history or logs.')
    }
  }
  policy(client = 'owner') {
    return policyFor(this, client)
  }
  async use(
    operation,
    {
      workspace = this.workspace,
      sandbox = this.sandbox,
      keep = false,
      quotaRead = false,
      experimental = false,
      manual = false,
      provider = 'openai',
      localModel,
      web,
    } = {},
  ) {
    if (this.closed) throw new Problem(503, 'Local server stopped.')
    // Reserve monitoring capacity even when all six execution slots are busy.
    const pool = keep ? 'runs' : quotaRead ? 'quota' : 'discovery'
    if (this.pools[pool] >= { runs: runSlots, quota: 1, discovery: 2 }[pool])
      throw new Problem(
        429,
        'Too many active Codex processes.',
        keep ? 'RUN_CAPACITY_EXCEEDED' : 'DISCOVERY_CAPACITY_EXCEEDED',
        2,
      )
    checkWorkspace(workspace, this.workspaceRoots)
    const rpc = this.connect(workspace, provider, localModel, sandbox, web)
    this.clients.add(rpc)
    this.pools[pool]++
    const release = () => {
      if (this.clients.delete(rpc)) this.pools[pool]--
    }
    let retained = false
    try {
      await rpc.initialize(experimental, manual)
      if (provider === 'openai') this.quota.observeAccount(rpc.accountKey)
      const result = await operation(rpc)
      if (keep && !rpc.closed) {
        retained = true
        const done = rpc.onClose
        rpc.onClose = (reason) => {
          release()
          done(reason)
        }
      }
      return result
    } catch (error) {
      if (error.code === 'CHATGPT_LOGIN_REQUIRED') this.quota.forgetAccount()
      throw error
    } finally {
      if (!retained) {
        release()
        rpc.close()
      }
    }
  }
  session(policy = this.policy()) {
    return this.use(
      async (rpc) => ({
        auth: 'chatgpt',
        manualRequests: this.manualRequests,
        cliPath: rpc.cliPath ?? 'unknown',
        cliVersion: rpc.version ?? 'unknown',
        ordinaryUsageAllowed: await allowance(rpc),
        workspace: policy.workspace,
        sandbox: policy.sandbox,
      }),
      policy,
    )
  }
  models(includeHidden = false, provider = 'openai', policy = this.policy()) {
    return this.use(
      async (rpc) => ({
        provider,
        cliVersion: rpc.version ?? 'unknown',
        models: provider === 'ollama' ? await this.localModels() : await catalog(rpc, includeHidden),
      }),
      { ...policy, provider },
    )
  }
  skills(policy = this.policy()) {
    return this.use(
      async (rpc) => ({
        skills: (await skills(rpc, policy.workspace)).map(({ name, description, scope, pluginId }) => ({
          name,
          description,
          scope,
          pluginId: pluginId ?? null,
        })),
      }),
      policy,
    )
  }
  integrations(policy = this.policy()) {
    return this.use(async (rpc) => ({ integrations: await integrations(rpc, policy.workspace) }), policy)
  }
  async create(body, client = 'owner', attempt) {
    const clientId = client.id ?? client
    const executionTimeoutSeconds = body.executionTimeoutSeconds ?? this.maxRunSeconds
    if (
      !Number.isSafeInteger(executionTimeoutSeconds) ||
      executionTimeoutSeconds < 1 ||
      executionTimeoutSeconds > this.maxRunSeconds
    )
      throw new Problem(400, 'executionTimeoutSeconds must be between 1 and ' + this.maxRunSeconds + '.')
    const validate = outputValidator(body.outputSchema)
    const manual = body.interaction === 'manual'
    if (manual && !this.manualRequests)
      throw new Problem(
        403,
        'Manual review is disabled. Enable STEERWICK_MANUAL_REQUESTS=1 at server startup.',
      )
    if (!manual && body.requestTimeoutSeconds !== undefined)
      throw new Problem(400, 'Timeout requires manual interaction.')
    const approvalPolicy = manual ? 'on-request' : 'never'
    // Never resume an arbitrary local CLI session. Only this service's last saved turn is eligible.
    if (body.mode === 'plan' && body.outputSchema)
      throw new Problem(400, 'Use default mode with outputSchema.')
    const previous = body.previousRunId ? this.get(body.previousRunId, client) : null
    const prior = previous?.info
    if (prior?.conversationId && prior.conversationId !== attempt?.chat.id)
      throw new Problem(409, 'Use the conversation messages endpoint.', 'CONVERSATION_MANAGED')
    const policy = this.policy(client)
    const { workspace, sandbox } = selectWorkspace(policy, body, attempt?.chat ?? prior)
    const provider = body.provider ?? prior?.provider ?? 'openai'
    if (!['openai', 'ollama'].includes(provider)) throw new Problem(400, 'Unknown provider.')
    if (prior && provider !== prior.provider)
      throw new Problem(400, 'A saved thread cannot switch providers.')
    const local = provider === 'ollama'
    if (!local && body.contextWindow !== undefined)
      throw new Problem(400, 'contextWindow is supported only for Ollama runs.')
    const web = body.webSearch === 'approved' ? this.web : null
    if (body.webSearch === 'approved' && !web)
      throw new Problem(403, 'Set STEERWICK_WEB_ALLOW on the server first.', 'WEB_DISABLED')
    if (web && (manual || body.mentions?.length))
      throw new Problem(
        400,
        'Approved web turns require automatic sandbox enforcement. Omit manual review and app mentions.',
      )
    if (local && (body.mentions?.length || (!web && body.webSearch && body.webSearch !== 'disabled')))
      throw new Problem(400, 'Ollama supports disabled or approved web search and no app mentions.')
    if (prior) {
      if (!prior.persist || body.persist === false)
        throw new Problem(400, 'Continuation requires a persisted run.')
      if (
        !prior.finishedAt ||
        this.resuming.has(prior.threadId) ||
        (!attempt && !this.history.isLatest(prior.id, clientId))
      )
        throw new Problem(409, 'Resume only the latest finished run in this thread.')
      this.resuming.add(prior.threadId)
    }
    try {
      const request = { ...body, model: body.model ?? prior?.model }
      const models = local ? await this.localModels() : undefined
      const localChoice = local ? select(models, request) : undefined
      const localModel = local
        ? forRun(
            models.find((m) => m.id === localChoice.model),
            body.contextWindow,
          )
        : undefined
      if (localModel) localChoice.contextWindow = localModel.contextWindow
      return await this.use(
        async (rpc) => {
          const accountKey = local ? null : (rpc.accountKey ?? null)
          if (!local && (previous || body.persist) && !accountKey)
            throw new Problem(403, 'Cannot verify account for persisted run.', 'ACCOUNT_UNCONFIRMED')
          if (previous && previous.context.accountKey !== accountKey)
            throw new Problem(403, 'Saved thread requires the original account.', 'ACCOUNT_CHANGED')
          const available = models ?? (await catalog(rpc))
          const choice = localChoice ?? select(available, request)
          choice.webSearch = body.webSearch ?? (local ? 'disabled' : 'default')
          const modalities = available.find((m) => m.id === choice.model).inputModalities
          const expectedProvider = local ? localProvider : 'openai'
          const context = {
            history: this.history,
            active: client.active,
            attempt,
            conversations: this.conversations,
            accountKey,
            clientId,
            validate,
            executionTimeoutSeconds,
            graceMs: this.graceMs,
            baseline: prior ? (prior.status === 'completed' ? (prior.usage ?? null) : null) : undefined,
            quota: local ? null : this.quota,
            manual,
            seconds: body.requestTimeoutSeconds ?? 120,
            workspace,
            sandbox,
            uploads: this.uploads.forClient(clientId),
            modalities,
          }
          const input = await prepare(rpc, workspace, context.uploads, modalities, body)
          // Permission candidates never become explicit skill items in the prompt.
          const resources =
            this.autoSkills && body.skills === undefined
              ? (await skills(rpc, workspace)).map(({ name, path }) => ({
                  type: 'implicitSkill',
                  name,
                  path,
                }))
              : input.filter((item) => item.type === 'skill')
          context.skillObserver = observeSkills(resources, workspace)
          const persist = !!prior || body.persist === true
          const config = {}
          if (body.webSearch) config.web_search = web ? 'disabled' : body.webSearch
          if (web) input[0].text = webGuidance(web) + '\n\n' + input[0].text
          else if (
            /\b(?:search the web|live search|latest|current news|tweets?|social updates)\b/i.test(
              body.prompt,
            )
          )
            input[0].text =
              evidenceRules +
              (choice.webSearch === 'disabled'
                ? ' Search is disabled for this turn. For live requests explain the limitation and ask the user to enable approved sites. Do not try browser or shell workarounds.'
                : '') +
              '\n\n' +
              input[0].text
          if (body.verbosity) config.model_verbosity = body.verbosity
          checkWorkspace(workspace, policy.roots)
          const t = await rpc.call(
            prior ? 'thread/resume' : 'thread/start',
            {
              model: choice.model,
              modelProvider: expectedProvider,
              cwd: workspace,
              sandbox,
              approvalPolicy,
              ...(manual ? { approvalsReviewer: 'user' } : {}),
              config,
              ...(prior ? { threadId: prior.threadId, excludeTurns: true } : { ephemeral: !persist }),
            },
            resources,
          )
          if (!t.thread?.id || (prior && t.thread.id !== prior.threadId)) {
            if (attempt && prior) attempt.bindingMismatch = true
            throw new Problem(502, 'Unexpected resumed thread.')
          }
          if (
            t.modelProvider !== expectedProvider ||
            t.model !== choice.model ||
            t.approvalPolicy !== approvalPolicy ||
            (manual && t.approvalsReviewer !== 'user') ||
            t.sandbox.type !== (sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite')
          )
            throw new Problem(503, 'Codex did not confirm the requested model, provider or permissions.')
          if (!local) {
            await verifyLogin(rpc)
            await requireAllowance(rpc)
          }
          if (!local && (rpc.accountKey ?? null) !== accountKey)
            throw new Problem(403, 'Codex account changed.', 'ACCOUNT_CHANGED')
          checkWorkspace(workspace, policy.roots)
          const run = new Run(rpc, this.logs, choice, t.thread.id, context, persist)
          await run.start(input, body)
          this.records.set(run.info.id, run)
          for (const [id, record] of this.records) {
            if (this.records.size <= recentLimit) break
            if (record.info.finishedAt) this.records.delete(id)
          }
          return run.info
        },
        {
          workspace,
          sandbox,
          keep: true,
          web,
          experimental: !!body.mode || manual,
          manual,
          provider,
          localModel,
        },
      )
    } finally {
      if (prior) this.resuming.delete(prior.threadId)
    }
  }

  get(id, client = 'owner') {
    const clientId = client.id ?? client
    const run = this.records.get(id)
    if (run?.context.clientId === clientId) {
      if (!run.info.conversationId || this.conversations.read(id, client)) return run
      if (run.info.finishedAt) this.records.delete(id)
    }
    const saved = this.history.read(id, clientId) ?? this.conversations.read(id, client)
    if (saved && this.policy(client).roots.some((root) => inside(root, saved.info.workspace)))
      return archived(saved)
    throw new Problem(404, 'Run not found.')
  }
  getActivity(id, client = 'owner') {
    const run = this.get(id, client)
    const info = run.info
    const base = {
      runId: id,
      workspace: info.workspace,
      sandbox: info.sandbox,
      finished: !!info.finishedAt,
    }
    const unavailable = {
      ...base,
      retention: 'unavailable',
      inspectTools: false,
      truncated: false,
      calls: [],
    }
    if (info.conversationId) {
      const chat = this.conversations.load(info.conversationId, client)
      const stored = this.conversations.readActivity(chat, id)
      if (stored) return { ...base, retention: 'transcript', ...stored }
      if (run.context.attempt?.chat.activityEpoch !== chat.activityEpoch) return unavailable
    }
    if (!run.activity) return unavailable
    return { ...base, retention: 'memory', ...run.activity.snapshot() }
  }
  list(client = 'owner') {
    const clientId = client.id ?? client
    const { roots } = this.policy(client)
    const latest = [...this.records.values()]
      .filter(
        (run) =>
          run.context.clientId === clientId &&
          (!run.info.conversationId || this.conversations.read(run.info.id, client)),
      )
      .map(({ info }) => {
        if (!info.conversationId) return info
        // The cross-provider list remains usable offline. Fetch individual
        // results through an account-checked read.
        const { output, plan, error, result, ...summary } = info
        return summary
      })
      .reverse()
    for (const saved of [...this.history.list(clientId), ...this.conversations.recent(client)])
      if (!this.records.has(saved.id) && roots.some((root) => inside(root, saved.workspace)))
        latest.push(saved)
    return { runs: latest.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 100) }
  }
  delete(id, client = 'owner', deleteLog = false) {
    const clientId = client.id ?? client
    const { info } = this.get(id, client)
    if (info.conversationId)
      throw new Problem(409, 'Delete the conversation instead.', 'CONVERSATION_MANAGED')
    if (!info.finishedAt || this.resuming.has(info.threadId)) throw new Problem(409, 'Run is active.')
    this.history.delete(info.id, clientId, deleteLog)
    this.records.delete(id)
    return { deleted: true }
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.pruneTimer)
    this.quota.close()
    for (const run of this.records.values())
      if (!run.info.finishedAt) run.finish('interrupted', 'Local server stopped.', 'RUN_INTERRUPTED')
    for (const rpc of this.clients) rpc.close('Local server stopped.')
    this.history.close()
  }
}
