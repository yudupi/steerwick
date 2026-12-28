import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { CodexClient, EventCursorExpiredError } from 'codex-headless-client'
import { capabilities } from '../src/capabilities.js'
import { readNotes, summarize } from '../examples/notes/index.js'

const id = '5d5e8dcb-582f-41cc-8aa5-a635840b532a'
const token = 'synthetic-client-test'
const rpc = {
  sandbox: 'read-only',
  maxRunSeconds: 600,
  manualRequests: false,
  session: async () => ({ ordinaryUsageAllowed: true, cliVersion: '0.180.0', workspace: '/secret' }),
  models: async () => ({ models: [{ selectable: true }], cliVersion: '0.180.0' }),
}
const fail = async () => {
  throw Object.assign(Error('secret'), { statusCode: 403 })
}

test('capabilities reflect provider readiness without disclosing launch details or starting a turn', async () => {
  const status = await capabilities(rpc)
  assert.equal(status.cliCompatible, true)
  assert.equal(status.providers.openai.ready, true)
  assert.equal(status.maxRunSeconds, 600)
  assert.doesNotMatch(JSON.stringify(status), /secret/)
  const offline = await capabilities({ ...rpc, session: fail })
  assert.equal(offline.providers.ollama.ready, true)
  assert.match(offline.providers.openai.message, /codex login/)
  const unavailable = await capabilities({ ...rpc, session: fail, models: fail, use: fail })
  assert.equal(unavailable.cliCompatible, false)
  assert.equal(unavailable.cliVersion, null)
  assert.doesNotMatch(JSON.stringify(unavailable), /secret/)
  const limited = await capabilities({
    ...rpc,
    session: async () => ({ ordinaryUsageAllowed: false }),
    models: async () => ({ models: [] }),
  })
  assert.equal(limited.providers.openai.ready, false)
  assert.equal(limited.providers.ollama.ready, false)
})

async function fixture(t, handler) {
  const requests = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const call = {
      url,
      method: req.method,
      headers: req.headers,
      body: Buffer.concat(parts).toString('utf8'),
    }
    requests.push(call)
    const { status = 200, headers = {}, body = {} } = await handler(call, requests)
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const port = server.address().port
  return { client: new CodexClient({ baseUrl: 'http://127.0.0.1:' + port, token }), requests, port }
}
function events(...items) {
  return {
    headers: { 'Content-Type': 'text/event-stream' },
    body: items
      .map(([seq, type]) => 'data: ' + JSON.stringify({ seq, type, runId: id }) + '\n\n')
      .join(''),
  }
}

test('SDK recovers a dropped run stream from the last observed event and skips duplicates', async (t) => {
  const { client, requests } = await fixture(t, ({ url }) => {
    if (!url.pathname.endsWith('/stream')) return { body: { id, lastEventId: 1, status: 'running' } }
    return url.searchParams.get('after') === '0'
      ? events([1, 'run.started'])
      : events([1, 'run.started'], [2, 'run.timed_out'])
  })
  const result = await Array.fromAsync(client.streamEvents(id))
  assert.deepEqual(
    result.map((e) => e.type),
    ['run.started', 'run.timed_out'],
  )
  assert.deepEqual(
    requests
      .filter((r) => r.url.pathname.endsWith('/stream'))
      .map((r) => r.url.searchParams.get('after')),
    ['0', '1'],
  )
  assert(requests.every((r) => r.method === 'GET'))
})

test('SDK reports expired cursors explicitly and respects its retry budget', async (t) => {
  const expired = await fixture(t, () => ({
    status: 410,
    body: { error: 'Expired', code: 'CURSOR_EXPIRED' },
  }))
  await assert.rejects(
    expired.client.streamEvents(id, { after: 41 }).next(),
    (error) =>
      error instanceof EventCursorExpiredError &&
      error.status === 410 &&
      error.after === 41 &&
      error.code === 'CURSOR_EXPIRED',
  )
  assert.equal(expired.requests.length, 1)
  const offline = await fixture(t, () => ({
    status: 503,
    headers: { 'Retry-After': '0' },
    body: { error: 'Offline', code: 'PROVIDER_UNAVAILABLE' },
  }))
  await assert.rejects(offline.client.streamEvents(id, { maxRetries: 1 }).next(), {
    code: 'PROVIDER_UNAVAILABLE',
    retryAfterSeconds: 0,
  })
  assert.equal(offline.requests.length, 2)
  await assert.rejects(offline.client.streamEvents(id, { maxRetries: -1 }).next(), RangeError)
  await assert.rejects(offline.client.startRun({ prompt: 'x' }), { status: 503 })
  assert.equal(offline.requests.filter((r) => r.method === 'POST').length, 1)
})

test('SDK attaches idempotency keys to both starts and supports adapter deletion operations', async (t) => {
  const { client, requests } = await fixture(t, () => ({ body: { deleted: true } }))
  await client.startRun({ prompt: 'test' }, {}, { idempotencyKey: 'one' })
  await client.startRunWithFiles(
    { prompt: 'test' },
    [new File(['notes'], 'notes.md')],
    {},
    { idempotencyKey: 'two' },
  )
  assert.deepEqual(
    requests.map((r) => r.headers['idempotency-key']),
    ['one', 'two'],
  )
  assert.match(requests[1].body, /notes.md/)
  await client.deleteRun(id, { deleteLog: true })
  await client.deleteQuotaHistory()
  assert.deepEqual(
    requests.slice(2).map((r) => r.method + ' ' + r.url.pathname + r.url.search),
    ['DELETE /v1/runs/' + id + '?deleteLog=true', 'DELETE /v1/quota/history'],
  )
})

test('notes example uploads selected content and gets an explicit decision before answering', async () => {
  const files = await readNotes(['examples/notes/sample.md'])
  assert.equal(files[0].name, 'sample.md')
  await assert.rejects(readNotes([]))
  const decisions = []
  const client = {
    async startRunWithFiles(body, sent) {
      assert.equal(body.provider, 'ollama')
      assert.equal(body.model, 'fixture')
      assert.equal(body.interaction, 'manual')
      assert.equal(sent, files)
      return { id, model: 'fixture' }
    },
    async *streamEvents() {
      yield { type: 'request.pending', requestId: 'r' }
      yield { type: 'run.completed' }
    },
    async listRequests() {
      return [{ id: 'r' }]
    },
    async respondToRequest(...args) {
      decisions.push(args)
    },
    async getRun() {
      return { status: 'completed', output: 'Done' }
    },
  }
  const result = await summarize(client, {
    provider: 'ollama',
    model: 'fixture',
    files,
    manual: true,
    signal: new AbortController().signal,
    decide: async () => ({ decision: 'decline' }),
    progress: () => {},
  })
  assert.equal(result.output, 'Done')
  assert.deepEqual(decisions, [[id, 'r', { decision: 'decline' }]])
})

test('notes example interrupts the actual turn if cancelled during startup', async () => {
  const controller = new AbortController()
  const cancelled = []
  const client = {
    async startRunWithFiles() {
      controller.abort()
      return { id, model: 'fixture' }
    },
    async cancelRun(value) {
      cancelled.push(value)
    },
  }
  await assert.rejects(
    summarize(client, { provider: 'ollama', signal: controller.signal, progress: () => {} }),
    { name: 'AbortError' },
  )
  assert.deepEqual(cancelled, [id])
})

test('doctor and notes CLI use the local instance marker, display safe diagnostics and avoid implicit starts', async (t) => {
  const state = mkdtempSync(join(tmpdir(), 'codex-helper-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const { port, requests } = await fixture(t, async ({ url }) => {
    if (url.pathname === '/health') return { headers: { 'X-Server-Instance': 'test-instance' } }
    if (url.pathname === '/v1/capabilities')
      return { body: await capabilities({ ...rpc, session: fail }) }
    if (url.pathname === '/v1/models') return { body: { models: [{ id: 'fixture', selectable: true }] } }
    return { status: 400 }
  })
  const marker = join(state, port + '.json')
  writeFileSync(marker, JSON.stringify({ instance: 'test-instance' }))
  mkdirSync(join(state, 'bin'))
  writeFileSync(join(state, 'bin', 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  const env = {
    ...process.env,
    npm_config_global_prefix: state,
    PORT: String(port),
    HEADLESS_STATE_DIR: state,
    CODEX_HEADLESS_TOKEN: token,
  }
  const run = (...args) => promisify(execFile)(process.execPath, args, { env, timeout: 10000 })
  const { stdout, stderr } = await run('scripts/doctor.js')
  assert.match(stdout, /OK +ollama/)
  assert.match(stdout, /codex login/)
  assert(!(stdout + stderr).includes(token))
  assert(!(stdout + stderr).includes(state))
  const list = await run('examples/notes/index.js', '--list', '--provider', 'ollama')
  assert.match(list.stdout, /fixture/)
  assert(requests.every((r) => r.method === 'GET'))
  writeFileSync(marker, JSON.stringify({ instance: 'wrong' }))
  await assert.rejects(run('scripts/doctor.js'), { code: 1 })
  assert.equal(requests.at(-1).url.pathname, '/health')
  assert.equal(requests.at(-1).headers.authorization, undefined)
})
