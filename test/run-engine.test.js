import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Runs } from '../src/runs.js'
import { verifyLogin } from '../src/codex.js'
import { execFileSync } from 'node:child_process'

class Worker {
  closed = false
  calls = []
  onClose = () => {}
  async initialize() {
    if (this.email) await verifyLogin(this)
  }
  close(reason) {
    if (this.closed) return
    this.closed = true
    this.onClose(reason)
  }
  async call(method, p) {
    this.calls.push(method)
    switch (method) {
      case 'account/read':
        return { account: { type: 'chatgpt', email: this.email } }
      case 'account/rateLimits/read':
        return { ordinaryUsageAllowed: true }
      case 'model/list':
        return {
          data: [
            {
              model: 'cloud',
              isDefault: true,
              defaultReasoningEffort: 'low',
              supportedReasoningEfforts: [{ reasoningEffort: 'low' }],
            },
          ],
        }
      case 'thread/start':
      case 'thread/resume':
        this.threadId = p.threadId ?? randomUUID()
        return {
          thread: { id: this.threadId },
          model: p.model,
          modelProvider: p.modelProvider,
          sandbox: { type: 'readOnly' },
          approvalPolicy: p.approvalPolicy,
          approvalsReviewer: p.approvalsReviewer,
        }
      case 'turn/start':
        this.turnId = randomUUID()
        return { turn: { id: this.turnId, status: 'inProgress' } }
      case 'turn/interrupt':
        if (this.stall) return new Promise(() => {})
        this.complete()
        return {}
      default:
        throw Error(method)
    }
  }
  complete(text = 'private-answer') {
    this.notify('turn/completed', {
      threadId: this.threadId,
      turn: { id: this.turnId, status: 'completed', items: [{ type: 'agentMessage', text }] },
    })
  }
  usage(inputTokens, outputTokens) {
    this.notify('thread/tokenUsage/updated', {
      threadId: this.threadId,
      turnId: this.turnId,
      tokenUsage: { total: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } },
    })
  }
  approval() {
    this.onRequest(
      {
        id: 1,
        method: 'item/commandExecution/requestApproval',
        params: { threadId: this.threadId, turnId: this.turnId, command: 'private-command' },
      },
      (reply) => {
        this.reply = reply
      },
    )
  }
}
function setup(t) {
  const logs = mkdtempSync(join(tmpdir(), 'runs-test-'))
  const instances = []
  t.after(() => {
    for (const runs of instances) runs.close()
    rmSync(logs, { recursive: true, force: true })
  })
  const connections = []
  const start = (options = {}) => {
    const runs = new Runs({
      workspace: logs,
      logs,
      sandbox: 'read-only',
      manualRequests: true,
      localModels: async () => [
        {
          id: 'local',
          provider: 'ollama',
          isDefault: true,
          inputModalities: ['text'],
          defaultEffort: 'none',
          efforts: [{ id: 'none', label: 'None' }],
          contextWindow: 65536,
          maxContextWindow: 65536,
        },
      ],
      connect: (_, provider) => {
        const rpc = new Worker()
        if (provider === 'openai') rpc.email = (options.accountKey ?? 'alpha') + '@example.invalid'
        connections.push(rpc)
        return rpc
      },
      ...options,
    })
    instances.push(runs)
    return runs
  }
  return { logs, start, connections }
}
test('history deletion accepts only server-generated UUID log names', (t) => {
  const { start } = setup(t)
  const { history } = start()
  for (const id of ['notes', 'nested/' + randomUUID(), randomUUID() + '.jsonl', '']) {
    assert.throws(() => history.delete(id, 'owner', true), { statusCode: 400 })
  }
})

const prompt = 'private-prompt'
const outputSchema = {
  type: 'object',
  properties: { x: { type: 'string' } },
  required: ['x'],
  additionalProperties: false,
}
for (const provider of ['openai', 'ollama']) {
  test(
    provider +
      ' validates structured output locally, rejects unsupported schemas before worker creation',
    async (t) => {
      const { start, connections } = setup(t)
      const runs = start()
      for (const outputSchema of [
        { type: 'array' },
        { type: 'object', $ref: 'other' },
        { type: 'object', properties: { x: { type: 'string', pattern: 'abc' } } },
        { type: 'object', description: 'x'.repeat(33000) },
        { type: 'object', properties: { x: { type: 'array' } } },
      ])
        await assert.rejects(runs.create({ prompt, provider, outputSchema }), {
          statusCode: 400,
          code: 'OUTPUT_SCHEMA_UNSUPPORTED',
        })
      assert.equal(connections.length, 0)
      for (const text of ['{"x":3}', '{}', '{"x":"ok","extra":true}', '[]', 'invalid']) {
        const run = await runs.create({ prompt, provider, outputSchema })
        connections.at(-1).complete(text)
        assert.equal(run.status, 'failed')
        assert.equal(run.errorCode, 'OUTPUT_SCHEMA_VALIDATION_FAILED')
        assert.equal(run.result, undefined)
      }
      const ok = await runs.create({ prompt, provider, outputSchema })
      connections.at(-1).complete('{"x":"ok"}')
      assert.equal(ok.status, 'completed')
      assert.deepEqual(ok.result, { x: 'ok' })
    },
  )
  test(
    provider + ' keeps only the latest saved turn resumable within owner and workspace after restart',
    async (t) => {
      const { start, connections, logs } = setup(t)
      const first = start()
      const a = await first.create({ prompt, persist: true, provider }, 'notes')
      const worker = connections.at(-1)
      worker.usage(10, 4)
      worker.complete()
      assert.equal(a.turnUsage.totalTokens, 14)
      const ephemeral = await first.create({ prompt, provider }, 'notes')
      connections.at(-1).complete()
      assert.throws(() => first.get(a.id), { statusCode: 404 })
      first.close()
      assert.doesNotMatch(
        readFileSync(join(logs, 'runs.sqlite'), 'utf8'),
        /private-answer|private-prompt/,
      )
      const other = start({ workspace: tmpdir() })
      assert.throws(() => other.get(a.id, 'notes'), { statusCode: 404 })
      other.close()
      if (provider === 'openai') {
        const switched = start({ accountKey: 'beta' })
        await assert.rejects(switched.create({ prompt, previousRunId: a.id }, 'notes'), {
          code: 'ACCOUNT_CHANGED',
        })
        switched.close()
      }
      const second = start()
      const stored = second.get(a.id, 'notes')
      assert.equal(stored.info.restored, true)
      assert.equal(stored.info.output, undefined)
      assert.throws(() => stored.after(0), { statusCode: 410 })
      assert.throws(() => second.get(ephemeral.id, 'notes'), { statusCode: 404 })
      assert.deepEqual(second.list().runs, [])
      assert.deepEqual(second.list('notes').runs, [stored.info])
      await assert.rejects(second.create({ prompt, previousRunId: a.id }, 'other'), { statusCode: 404 })
      await assert.rejects(
        second.create(
          { prompt, previousRunId: a.id, provider: provider === 'ollama' ? 'openai' : 'ollama' },
          'notes',
        ),
        { statusCode: 400 },
      )
      const b = await second.create({ prompt, previousRunId: a.id }, 'notes')
      assert.equal(b.provider, provider)
      assert.equal(b.threadId, a.threadId)
      const next = connections.at(-1)
      next.usage(12, 5)
      next.usage(16, 9)
      next.complete()
      assert.equal(b.usage.totalTokens, 25)
      assert.deepEqual(b.turnUsage, { inputTokens: 6, outputTokens: 5, totalTokens: 11 })
      const c = await second.create({ prompt, previousRunId: b.id }, 'notes')
      connections.at(-1).usage(1, 1)
      connections.at(-1).complete()
      assert.equal(c.turnUsage, null)
      assert.throws(() => second.delete(c.id, 'other'), { statusCode: 404 })
      second.delete(c.id, 'notes', true)
      assert.ok(!existsSync(join(logs, c.id + '.jsonl')))
      await assert.rejects(second.create({ prompt, previousRunId: b.id }, 'notes'), { statusCode: 409 })
      second.delete(a.id, 'notes')
      assert.ok(existsSync(join(logs, a.id + '.jsonl')))
      second.close()
      assert.deepEqual(
        start()
          .list('notes')
          .runs.map((r) => r.id),
        [b.id],
      )
    },
  )
}

test('deadlines interrupt stalled turns, close requests, release capacity and emit one terminal event', async (t) => {
  const { start, connections } = setup(t)
  const runs = start({ maxRunSeconds: 2, graceMs: 25 })
  await assert.rejects(runs.create({ prompt, executionTimeoutSeconds: 3 }), { statusCode: 400 })
  const workers = []
  for (const provider of ['openai', 'ollama']) {
    const info = await runs.create({
      prompt,
      provider,
      interaction: 'manual',
      executionTimeoutSeconds: 1,
    })
    const rpc = connections.at(-1)
    rpc.stall = true
    rpc.approval()
    assert.equal(info.pendingRequests, 1)
    workers.push([rpc, info])
  }
  for (let i = 0; i < 200 && workers.some(([, run]) => !run.finishedAt); i++) await delay(10)
  for (const [rpc, info] of workers) {
    assert.equal(info.pendingRequests, 0)
    assert.deepEqual(rpc.reply, { decision: 'decline' })
    assert.equal(info.status, 'timed_out')
    assert.equal(info.errorCode, 'RUN_TIMEOUT')
    assert.equal(rpc.calls.at(-1), 'turn/interrupt')
    assert.equal(rpc.closed, true)
    rpc.complete()
    assert.deepEqual(
      runs
        .get(info.id)
        .events.filter((e) => /^run\.(timed_out|completed|failed|cancelled)$/.test(e.type))
        .map((e) => e.type),
      ['run.timed_out'],
    )
  }
  assert.equal(runs.pools.runs, 0)
  const simultaneous = await runs.create({ prompt })
  await runs.get(simultaneous.id).cancel()
  assert.equal(simultaneous.status, 'completed')
  assert.equal(runs.pools.runs, 0)
})

test('saturated run slots keep separate discovery and quota capacity', async (t) => {
  const { start } = setup(t)
  const runs = start()
  for (let i = 0; i < 6; i++) await runs.create({ prompt })
  await assert.rejects(runs.create({ prompt }), {
    statusCode: 429,
    code: 'RUN_CAPACITY_EXCEEDED',
    retryAfterSeconds: 2,
  })
  const [models, local, quota] = await Promise.all([
    runs.models(),
    runs.models(false, 'ollama'),
    runs.quota.get(),
  ])
  assert.equal(models.models[0].id, 'cloud')
  assert.equal(local.models[0].id, 'local')
  assert.equal(quota.ordinaryUsageAllowed, true)
  assert.equal(runs.clients.size, 6)
})

test('shutdown preserves interrupted metadata, never restores approval grants or replays a command', async (t) => {
  const { start, connections, logs } = setup(t)
  const runs = start()
  const run = await runs.create({ prompt, persist: true, interaction: 'manual' })
  const rpc = connections.at(-1)
  rpc.approval()
  assert.throws(() => runs.delete(run.id), { statusCode: 409 })
  runs.close()
  assert.deepEqual(rpc.reply, { decision: 'decline' })
  const recovered = start().get(run.id)
  assert.equal(recovered.info.status, 'interrupted')
  assert.deepEqual(recovered.requests.list(), { requests: [] })
  assert.doesNotMatch(readFileSync(join(logs, 'runs.sqlite'), 'utf8'), /private-command/)
  assert.equal(connections.length, 1)
})

test('log retention is independent and disabled by default', async (t) => {
  const { start, connections, logs } = setup(t)
  const runs = start()
  const run = await runs.create({ prompt, persist: true })
  connections.at(-1).complete()
  const file = join(logs, run.id + '.jsonl')
  utimesSync(file, 1, 1)
  runs.close()
  start().close()
  assert.equal(existsSync(file), true)
  const withRetention = start({ logDays: 1 })
  assert.equal(existsSync(file), false)
  assert.equal(withRetention.get(run.id).info.status, 'completed')
})

test('an abandoned run is recovered as interrupted, then ages out without removing logs', async (t) => {
  const { start, logs, connections } = setup(t)
  // The child only journals a start. Its exit leaves a real stale process ID.
  const data = {
    id: randomUUID(),
    threadId: randomUUID(),
    provider: 'ollama',
    model: 'local',
    effort: 'none',
    startedAt: new Date().toISOString(),
    status: 'running',
    persist: true,
    lastEventId: 1,
  }
  const module = new URL('../src/run-history.js', import.meta.url).href
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { RunHistory } from ${JSON.stringify(module)}
    const dir=process.argv[1]
    new RunHistory({stateDir:dir,logs:dir,workspace:dir}).begin(JSON.parse(process.argv[2]),'owner',null)
  `,
      logs,
      JSON.stringify(data),
    ],
    { stdio: 'pipe' },
  )
  const runs = start()
  assert.equal(runs.get(data.id).info.status, 'interrupted')
  assert.equal(connections.length, 0)
  const ok = await runs.create({ prompt, persist: true })
  connections[0].complete()
  runs.history.db.prepare('UPDATE saved_runs SET finished=1 WHERE id=?').run(ok.id)
  runs.close()
  const restarted = start()
  assert.throws(() => restarted.get(ok.id), { statusCode: 404 })
  assert.ok(existsSync(join(logs, ok.id + '.jsonl')))
})

test('concurrent continuations from separate server instances can start only one turn', async (t) => {
  const { start, connections } = setup(t)
  const first = start()
  const info = await first.create({ prompt, persist: true })
  connections[0].complete()
  const second = start()
  const results = await Promise.allSettled(
    [first, second].map((r) => r.create({ prompt, previousRunId: info.id })),
  )
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(results.find((r) => r.status === 'rejected').reason.statusCode, 409)
  assert.equal(connections.filter((r) => r.calls.includes('turn/start')).length, 2)
})

test('saved child workspace is restored after restart and cannot widen to the app root', async (t) => {
  const { start, connections } = setup(t)
  const first = start()
  const workspace = mkdtempSync(join(first.workspace, 'reports-'))
  const drafts = mkdtempSync(join(workspace, 'drafts-'))
  const client = { id: 'reporter', workspace, sandbox: 'workspace-write' }
  const run = await first.create(
    { prompt, persist: true, provider: 'ollama', workspace: drafts, sandbox: 'read-only' },
    client,
  )
  connections.at(-1).complete()
  first.close()
  const second = start({ sandbox: 'workspace-write' })
  assert.equal(second.list(client).runs[0].workspace, drafts)
  await assert.rejects(second.create({ prompt, previousRunId: run.id, workspace: '.' }, client), {
    code: 'WORKSPACE_CONFLICT',
  })
  await assert.rejects(
    second.create({ prompt, previousRunId: run.id, sandbox: 'workspace-write' }, client),
    { code: 'SANDBOX_DENIED' },
  )
  const next = await second.create({ prompt, previousRunId: run.id }, client)
  assert.equal(next.workspace, drafts)
  assert.equal(next.sandbox, 'read-only')
  assert.equal(connections.length, 2)
})
