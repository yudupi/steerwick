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

const localChat = { provider: 'ollama', persist: true, historyMode: 'transcript' }
for (const provider of ['openai', 'ollama']) {
  test(
    provider + ' managed continuation, usage and retry receipts survive restart without replay',
    async (t) => {
      const { start, connections } = setup(t)
      const config = { ...localChat, provider, ...(provider === 'ollama' && { contextWindow: 32768 }) }
      const first = start()
      const chat = first.conversations.create('owner', config, 'create')
      assert.equal(connections.length, 0)
      const body = { prompt, expectedRevision: 1 }
      const { info: a, messageId } = await first.conversations.send('owner', chat.id, body, 'send1')
      connections.at(-1).usage(12, 4)
      connections.at(-1).complete('first')
      assert.equal(first.history.read(a.id, 'owner'), undefined)
      first.close()
      const second = start()
      const chats = second.conversations
      assert.equal(chats.create('owner', config, 'create').id, chat.id)
      const retry = await chats.send('owner', chat.id, body, 'send1')
      assert.equal(retry.info.id, a.id)
      assert.equal(retry.messageId, messageId)
      assert.equal(retry.info.restored, true)
      assert.equal(retry.info.output, undefined)
      await assert.rejects(chats.send('owner', chat.id, { prompt: 'modified' }, 'send1'), {
        code: 'IDEMPOTENCY_CONFLICT',
      })
      await assert.rejects(chats.send('owner', chat.id, body), { code: 'REVISION_CONFLICT' })
      await assert.rejects(second.create({ prompt, previousRunId: a.id }), {
        code: 'CONVERSATION_MANAGED',
      })
      const { info: b } = await chats.send('owner', chat.id, { prompt: 'second' })
      connections.at(-1).usage(21, 7)
      connections.at(-1).complete('reply 2')
      const { info: c } = await chats.send('owner', chat.id, { prompt: 'third' })
      connections.at(-1).complete('reply 3')
      assert.equal(a.threadId, b.threadId)
      assert.equal(a.threadId, c.threadId)
      assert.equal(new Set([a.turnId, b.turnId, c.turnId]).size, 3)
      assert.equal(c.previousRunId, b.id)
      assert.equal(c.ordinal, 3)
      if (provider === 'ollama') assert.equal(c.contextWindow, 32768)
      assert.equal(b.turnUsage.totalTokens, 12)
      assert.equal(connections.filter((worker) => worker.calls.includes('turn/start')).length, 3)
      assert.deepEqual(
        (await chats.messages('owner', chat.id, {})).messages.map((m) => m.text),
        [prompt, 'first', 'second', 'reply 2', 'third', 'reply 3'],
      )
      const latest = chats.get('owner', chat.id)
      assert.equal(latest.lastCompletedRunId, c.id)
      assert.equal(chats.delete('owner', chat.id, { expectedRevision: latest.revision }).runsDeleted, 3)
      assert.throws(() => chats.create('owner', config, 'create'), { statusCode: 410 })
      await assert.rejects(chats.send('owner', chat.id, body, 'send1'), { statusCode: 410 })
    },
  )
}

test('two servers serialize first and subsequent turns, reject foreign live controls and invalidate deleted results', async (t) => {
  const { start, connections } = setup(t)
  const a = start(),
    b = start(),
    chat = a.conversations.create('owner', localChat)
  for (const key of ['first', 'second']) {
    const pending = a.conversations.send('owner', chat.id, { prompt }, key)
    await assert.rejects(b.conversations.send('owner', chat.id, { prompt }, key), {
      code: 'SUBMISSION_PENDING',
    })
    await assert.rejects(b.conversations.send('owner', chat.id, { prompt }), {
      code: 'CONVERSATION_BUSY',
    })
    const { info } = await pending
    assert.throws(() => b.get(info.id), { code: 'WORKER_UNAVAILABLE' })
    assert.throws(() => b.conversations.delete('owner', chat.id, { expectedRevision: 1 }), {
      code: 'CONVERSATION_BUSY',
    })
    connections.at(-1).complete()
    assert.equal(b.get(info.id).info.status, 'completed')
  }
  assert.equal(connections.length, 2)
  const saved = b.conversations.get('owner', chat.id)
  b.conversations.delete('owner', chat.id, { expectedRevision: saved.revision })
  assert.equal(a.list().runs.length, 0)
  assert.throws(() => a.get(saved.latestRunId), { statusCode: 404 })
})

test('a completion arriving before a steer acknowledgement still records prompt, steering inputs and one final reply in order', async (t) => {
  const { start, connections } = setup(t)
  const runs = start(),
    chats = runs.conversations
  const { id } = chats.create('owner', localChat)
  const { info } = await chats.send('owner', id, { prompt })
  const worker = connections.at(-1)
  let pending = 0,
    count = 0
  worker.call = async (method, params) => {
    assert.equal(method, 'turn/steer')
    assert.equal(params.expectedTurnId, info.turnId)
    assert.equal(++pending, 1)
    await delay(1)
    if (++count === 2) worker.complete()
    pending--
    return { turnId: info.turnId }
  }
  await Promise.all([
    runs.get(info.id).steer({ message: 'first' }),
    chats.steer('owner', id, { expectedRunId: info.id, message: 'second' }),
  ])
  assert.deepEqual(
    (await chats.messages('owner', id, {})).messages.map((m) => m.text),
    [prompt, 'first', 'second', 'private-answer'],
  )
  const next = await chats.send('owner', id, { prompt })
  await assert.rejects(chats.steer('owner', id, { expectedRunId: info.id, message: 'late' }), {
    code: 'STALE_RUN',
  })
  assert.equal(next.info.status, 'running')
  connections.at(-1).complete()
})

test('managed refusal releases the reservation, uncertain dispatch blocks replay even after restart', async (t) => {
  const { start, connections } = setup(t)
  const runs = start({
    connect: () => {
      const worker = new Worker()
      connections.push(worker)
      const call = worker.call.bind(worker)
      worker.call = (method, params) => {
        if (method === 'turn/start') throw Error('lost response')
        return call(method, params)
      }
      return worker
    },
  })
  const chats = runs.conversations
  const { id } = chats.create('owner', localChat)
  await assert.rejects(chats.send('owner', id, { prompt, sandbox: 'workspace-write' }, 'one'), {
    code: 'SANDBOX_DENIED',
  })
  assert.equal(chats.get('owner', id).state, 'empty')
  await assert.rejects(chats.send('owner', id, { prompt }, 'one'), { code: 'START_UNCERTAIN' })
  assert.equal(chats.get('owner', id).state, 'needs_recovery')
  runs.close()
  const again = start().conversations
  for (const key of ['one', 'new'])
    await assert.rejects(again.send('owner', id, { prompt }, key), { code: 'START_UNCERTAIN' })
  assert.equal(connections.length, 1)
  assert.equal((await again.messages('owner', id, {})).messages.length, 0)
})

test('interrupted chat cannot silently continue after shutdown or unrecoverable checkpoint', async (t) => {
  const { start, connections } = setup(t)
  const first = start()
  const chat = first.conversations.create('owner', localChat)
  const { info } = await first.conversations.send('owner', chat.id, { prompt })
  first.close()
  const runs = start(),
    chats = runs.conversations
  assert.equal(runs.get(info.id).info.status, 'interrupted')
  assert.equal(chats.get('owner', chat.id).state, 'needs_recovery')
  const { id } = chats.create('owner', localChat)
  const fault = await chats.send('owner', id, { prompt })
  runs.history.db.exec(
    "CREATE TRIGGER simulated_fault BEFORE INSERT ON chat_bodies BEGIN SELECT RAISE(FAIL,'disk full'); END",
  )
  connections.at(-1).complete()
  assert.equal(runs.pools.runs, 0)
  assert.equal(fault.info.errorCode, 'CHECKPOINT_FAILED')
  assert.equal(chats.get('owner', id).state, 'needs_recovery')
  await assert.rejects(chats.send('owner', id, { prompt }), { code: 'START_UNCERTAIN' })
})

test('metadata history omits text, bounded transcripts expire independently and preserve latest continuation', async (t) => {
  const { start, connections, logs } = setup(t)
  const runs = start(),
    chats = runs.conversations
  const { id } = chats.create('owner', { ...localChat, historyMode: 'metadata' })
  const { info } = await chats.send('owner', id, { prompt }, 'private-key')
  connections.at(-1).complete()
  assert.doesNotMatch(readFileSync(join(logs, 'runs.sqlite'), 'utf8'), /private-(prompt|answer|key)/)
  const { revision } = chats.get('owner', id)
  chats.update('owner', id, { expectedRevision: revision, historyMode: 'transcript' })
  await chats.send('owner', id, { prompt: 'next' })
  connections.at(-1).complete('€'.repeat(100000))
  const page = await chats.messages('owner', id, {})
  assert.equal(page.messages[0].contentAvailable, false)
  assert.equal(page.messages[3].truncated, true)
  assert.equal(page.messages[3].text, '€'.repeat(Math.floor((256 * 1024) / 3)))
  runs.history.db.prepare('UPDATE managed_runs SET finished=1 WHERE id=?').run(info.id)
  runs.prune()
  assert.equal((await chats.messages('owner', id, {})).hasGaps, true)
  assert.throws(() => runs.get(info.id), { statusCode: 404 })
  const last = await chats.send('owner', id, { prompt: 'last' })
  assert.equal(last.info.threadId, info.threadId)
  connections.at(-1).complete()
  runs.history.db.prepare("UPDATE conversations SET expires='2000' WHERE id=?").run(id)
  runs.prune()
  assert.throws(() => chats.get('owner', id), { statusCode: 404 })
  assert.equal(runs.history.db.prepare('SELECT count(*) AS n FROM chat_bodies').get().n, 0)
})

test('revoking a credential before dispatch stops a starting turn and queued steering input', async (t) => {
  const { start, connections } = setup(t)
  let valid = true
  const app = { id: 'sample', active: () => valid }
  const runs = start(),
    chats = runs.conversations
  const { id } = chats.create(app, localChat)
  const startAttempt = chats.send(app, id, { prompt })
  valid = false
  await assert.rejects(startAttempt, { statusCode: 401 })
  assert.ok(!connections[0].calls.includes('turn/start'))
  assert.equal(chats.get(app, id).state, 'empty')
  valid = true
  const { info } = await chats.send(app, id, { prompt })
  const run = runs.get(info.id, app)
  const rpc = connections.at(-1)
  let resume
  rpc.call = async (method) => {
    assert.equal(method, 'turn/steer')
    await new Promise((resolve) => {
      resume = resolve
    })
    return { turnId: info.turnId }
  }
  const first = run.steer({ message: 'first' })
  await delay(1)
  const queued = run.steer({ message: 'second' })
  valid = false
  resume()
  await first
  await assert.rejects(queued, { statusCode: 401 })
  rpc.complete()
  assert.deepEqual(
    (await chats.messages(app, id, {})).messages.map((m) => m.text),
    [prompt, 'first', 'private-answer'],
  )
})

test('cleanup CLI refuses active tokens and removes only the revoked app’s managed records', async (t) => {
  const { start, logs } = setup(t)
  const { Access } = await import('../src/access.js')
  const tokens = new Access(logs)
  const app = tokens.create('test', ['conversations:write'])
  const runs = start(),
    chats = runs.conversations
  const chat = chats.create(app, localChat)
  const other = chats.create('owner', localChat)
  const cleanup = () =>
    execFileSync(process.execPath, ['scripts/token.js', 'purge-conversations', app.id], {
      env: { ...process.env, STEERWICK_STATE_DIR: logs },
      encoding: 'utf8',
      stdio: 'pipe',
    })
  assert.throws(cleanup, /revoked credential/)
  tokens.revoke(app.id)
  assert.deepEqual(JSON.parse(cleanup()), { conversationsDeleted: 1 })
  assert.throws(() => chats.get(app, chat.id), { statusCode: 404 })
  assert.equal(chats.get('owner', other.id).id, other.id)
})

test('shortening the retention period expires old idle chats despite recent renames', (t) => {
  const { start } = setup(t)
  const first = start()
  const { id } = first.conversations.create('owner', localChat)
  first.history.db
    .prepare("UPDATE conversations SET data=json_set(data,'$.createdAt',?) WHERE id=?")
    .run(new Date(Date.now() - 2 * 86400000).toISOString(), id)
  first.conversations.update('owner', id, { title: 'Renamed', expectedRevision: 1 })
  first.close()
  const again = start({ historyDays: 1 })
  assert.throws(() => again.conversations.get('owner', id), { statusCode: 404 })
})

test('dead worker recovery releases a pre-dispatch claim but fences any potentially executed turn', async (t) => {
  const { logs, start, connections } = setup(t)
  const module = new URL('../src/runs.js', import.meta.url).href
  const [early, late] = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import {Runs} from ${JSON.stringify(module)}
    import {randomUUID} from 'node:crypto'
    const logs=process.argv[1]
    const runs=new Runs({logs,workspace:logs})
    const chats=runs.conversations
    const ids=[]
    for(const stage of ['early','late']){
      const {id}=chats.create('owner',{provider:'ollama',persist:true})
      const attempt=chats.tx(()=>chats.claim('owner',id,{prompt:'one'},'key'))
      if(stage==='late') chats.begin({id:attempt.runId,threadId:randomUUID(),conversationId:id,
        sandbox:'read-only',workspace:runs.workspace,provider:'ollama',model:'local',persist:true,
        startedAt:new Date().toISOString(),status:'running'},null)
      ids.push(id)
    }
    console.log(JSON.stringify(ids))
  `,
        logs,
      ],
      { stdio: 'pipe' },
    ),
  )
  const runs = start(),
    chats = runs.conversations
  assert.equal(chats.get('owner', early).state, 'empty')
  assert.equal(chats.get('owner', late).state, 'needs_recovery')
  assert.equal(chats.get('owner', late).latestStatus, 'interrupted')
  await assert.rejects(chats.send('owner', late, { prompt: 'one' }, 'key'), { code: 'START_UNCERTAIN' })
  assert.equal(connections.length, 0)
  const { info } = await chats.send('owner', early, { prompt: 'one' }, 'key')
  connections.at(-1).complete()
  assert.equal(connections.length, 1)
  assert.equal(info.status, 'completed')
})
