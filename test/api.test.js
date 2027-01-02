import { Access, scopes } from '../src/access.js'
import { zipSync, strToU8 } from 'fflate'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SwaggerParser from '@apidevtools/swagger-parser'
import Ajv2020 from 'ajv/dist/2020.js'
import contract from '../openapi.json' with { type: 'json' }
import { build } from '../src/http.js'
import { ollamaModels, localLaunch } from '../src/ollama.js'
import { Runs } from '../src/runs.js'
import { codexEnvironment, verifyLogin } from '../src/codex.js'
import { SteerwickClient } from 'steerwick-client'

class FakeCodex {
  calls = []
  closed = false
  account = 'chatgpt'
  accountIdentity = 'fixture-account'
  allowed = true
  notify = () => {}
  onClose = () => {}
  async initialize() {
    if (this.provider === 'openai') await verifyLogin(this)
  }
  close(reason) {
    if (!this.closed) {
      this.closed = true
      this.onClose(reason)
    }
  }
  event(name, data) {
    this.notify(name, { threadId: 'thread', turnId: 'turn', ...data })
  }
  complete(status = 'completed') {
    this.event('turn/completed', { turn: { id: 'turn', status, items: [] } })
  }
  async call(method, params, selected) {
    if (method === 'thread/start' || method === 'thread/resume') this.selected = selected
    this.calls.push({ method, params })
    switch (method) {
      case 'account/read':
        return { account: this.account ? { type: this.account, accountId: this.accountIdentity } : null }
      case 'account/rateLimits/read':
        if (this.readLimits) return this.readLimits()
        return { ordinaryUsageAllowed: this.allowed }
      case 'skills/list':
        return {
          data: [
            {
              skills: [
                {
                  name: 'demo',
                  path: '/fixture/demo/SKILL.md',
                  description: 'demo',
                  scope: 'repo',
                  enabled: true,
                },
                { name: 'off', path: '/off', enabled: false },
              ],
            },
          ],
        }
      case 'app/installed':
        return { apps: [{ id: 'demo-app', runtimeName: 'Demo App', enabled: true, callable: true }] }
      case 'plugin/installed':
        return {
          marketplaces: [
            { plugins: [{ id: 'demo@vendor', name: 'demo', installed: true, enabled: true }] },
          ],
        }
      case 'model/list': {
        const name = params.cursor ? 'second' : 'first'
        return {
          data: [
            {
              model: name,
              hidden: !!this.hideSecond && name === 'second',
              inputModalities: name === 'second' ? ['text', 'image', 'audio'] : ['text', 'image'],
              serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Higher usage' }],
              displayName: name,
              isDefault: name === 'first',
              description: 'Test',
              defaultReasoningEffort: 'medium',
              supportedReasoningEfforts: ['low', 'medium', 'high'].map((reasoningEffort) => ({
                reasoningEffort,
                description: 'Test',
              })),
            },
          ],
          nextCursor: params.cursor ? null : 'more',
        }
      }
      case 'thread/resume':
      case 'thread/start':
        return {
          thread: { id: 'thread' },
          model: params.model,
          modelProvider: this.forceProvider ?? params.modelProvider,
          sandbox: { type: this.mode === 'workspace-write' ? 'workspaceWrite' : 'readOnly' },
          approvalPolicy: params.approvalPolicy,
          approvalsReviewer: params.approvalsReviewer,
        }
      case 'turn/start': {
        this.event('turn/started', { turn: { id: 'turn' } })
        if (this.syntheticApproval && this.provider === 'openai')
          this.approval = request(this, commandMethod, { command: 'echo test' })
        if (this.early) {
          if (params.outputSchema)
            this.event('item/completed', {
              item: { id: 'reply', type: 'agentMessage', text: '{"x":"synthetic"}' },
            })
          this.complete()
        }
        return { turn: { id: 'turn', status: 'inProgress' } }
      }
      case 'turn/steer':
        return { turnId: 'turn' }
      case 'turn/interrupt':
        this.complete('interrupted')
        return {}
      default:
        throw Error('Unexpected method ' + method)
    }
  }
}
async function fixture(t, overrides = {}) {
  const logs = mkdtempSync(join(tmpdir(), 'steerwick-'))
  const connections = []
  const runs = new Runs({
    quotaIntervalMs: overrides.quotaIntervalMs,
    manualRequests: overrides.manualRequests ?? false,
    web: overrides.web,
    autoSkills: overrides.autoSkills ?? false,
    transcripts: overrides.transcripts,
    workspace: overrides.workspace ?? process.cwd(),
    workspaceRoots: overrides.workspaceRoots,
    sandbox: overrides.sandbox ?? 'read-only',
    logs,
    localModels: overrides.localModels,
    connect: (cwd, provider, model, mode, turnWeb) => {
      const rpc = Object.assign(new FakeCodex(), overrides, { provider, model, cwd, mode, turnWeb })
      connections.push(rpc)
      return rpc
    },
  })
  const access = new Access(logs)
  const options = { runs, token: 'local-test-token', access, corsOrigins: overrides.corsOrigins }
  const app = build(options)
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    runs.close()
    await app.close()
    rmSync(logs, { recursive: true, force: true })
  })
  return {
    baseUrl,
    access,
    connections,
    runs,
    logs,
    client: new SteerwickClient({ baseUrl, token: options.token }),
  }
}

test('OpenAPI validates and local Swagger assets are available', async (t) => {
  const { baseUrl, client } = await fixture(t)
  await SwaggerParser.validate('openapi.json')
  const spec = JSON.parse(readFileSync('openapi.json', 'utf8'))
  assert.deepEqual(await (await fetch(baseUrl + '/openapi.json')).json(), spec)
  assert.deepEqual(spec.components.schemas.Access.properties.scopes.items.enum, scopes)
  const examples = spec.paths['/v1/runs'].post.requestBody.content['application/json'].examples
  assert.equal(examples.writeWorkspace.value.sandbox, 'workspace-write')
  assert.equal(examples.inspectWorkspace.value.sandbox, 'read-only')
  assert.equal((await client.health()).status, 'ok')
  for (const path of ['/docs', '/docs/init.js', '/docs/swagger-ui.css', '/docs/swagger-ui-bundle.js']) {
    assert.equal((await fetch(baseUrl + path)).status, 200)
  }
})
test('protected endpoints share a bounded pre-authentication window that resets', async (t) => {
  const { baseUrl, access, connections } = await fixture(t)
  const authenticate = t.mock.method(access, 'authenticate')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (let i = 0; i < 60; i++) {
    const response = await fetch(baseUrl + '/v1/access', {
      headers: { authorization: 'Bearer synthetic-' + i, 'x-forwarded-for': '192.0.2.' + (i + 1) },
    })
    assert.equal(response.status, 401)
    await response.text()
  }
  const headers = { authorization: 'Bearer local-test-token' }
  const limited = await fetch(baseUrl + '/v1/models', { headers: { authorization: 'Bearer synthetic' } })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '1')
  const problem = await limited.json()
  assert.equal(problem.code, 'REQUEST_RATE_LIMITED')
  assert.equal(problem.retryAfterSeconds, 1)
  assert.equal(authenticate.mock.callCount(), 60)
  assert.equal((await fetch(baseUrl + '/v1/access', { headers })).status, 429)
  assert.equal((await fetch(baseUrl + '/health')).status, 200)
  assert.equal(connections.length, 0)
  t.mock.timers.tick(1000)
  assert.equal((await fetch(baseUrl + '/v1/access', { headers })).status, 200)
})

test('local access controls and strict input validation', async (t) => {
  const { baseUrl, client, connections } = await fixture(t)
  assert.equal((await fetch(baseUrl + '/v1/models')).status, 401)
  assert.equal(
    (await fetch(baseUrl + '/v1/models', { headers: { Origin: 'https://example.org' } })).status,
    403,
  )
  for (const body of [
    {},
    { prompt: ' ' },
    { prompt: 5 },
    { prompt: 'x', apiKey: 'forbidden' },
    { prompt: 'x', cwd: '/' },
  ]) {
    await assert.rejects(client.startRun(body), { status: 400 })
  }
  assert.equal(connections.length, 0)
  assert.deepEqual(
    codexEnvironment({
      OPENAI_API_KEY: 'x',
      CODEX_API_KEY: 'x',
      CODEX_ACCESS_TOKEN: 'x',
      OPENAI_BASE_URL: 'x',
      PATH: 'bin',
    }),
    { PATH: 'bin' },
  )
})
for (const [overrides, status] of [
  [{ account: 'apiKey' }, 403],
  [{ account: null }, 403],
  [{ allowed: false }, 429],
  [{ allowed: null }, 503],
]) {
  test('refuses disallowed sessions ' + JSON.stringify(overrides), async (t) => {
    const { client, connections, runs } = await fixture(t, overrides)
    await assert.rejects(client.startRun({ prompt: 'x' }), { status })
    assert.ok(!connections[0].calls.some((c) => c.method === 'turn/start'))
    assert.equal(runs.clients.size, 0)
  })
}
test('live catalog, model/level validation and cancel', async (t) => {
  const { client, connections } = await fixture(t)
  assert.deepEqual(
    (await client.listModels()).map((m) => m.id),
    ['first', 'second'],
  )
  await assert.rejects(client.startRun({ prompt: 'x', model: 'unknown' }), { status: 400 })
  await assert.rejects(client.startRun({ prompt: 'x', effort: 'ultra' }), { status: 400 })
  const run = await client.startRun({ prompt: 'x', model: 'second', effort: 'High' })
  assert.equal(run.effort, 'high')
  assert.equal(run.model, 'second')
  assert.equal((await client.cancelRun(run.id)).status, 'cancelled')
  assert.deepEqual(connections.at(-1).calls.at(-1).params, { threadId: 'thread', turnId: 'turn' })
  await assert.rejects(client.steerRun(run.id, 'late'), { status: 409 })
})
test('steering targets the live turn, activity is replayable, logs exclude text', async (t) => {
  const { client, connections, logs, runs } = await fixture(t)
  const run = await client.startRun({ prompt: 'private-prompt', effort: 'Light' })
  assert.equal(run.effort, 'low')
  const rpc = connections[0]
  await client.steerRun(run.id, 'private-steer')
  assert.equal(rpc.calls.at(-1).params.expectedTurnId, 'turn')
  rpc.event('item/started', { item: { type: 'commandExecution', id: 'cmd', command: 'secret-shell' } })
  rpc.event('item/agentMessage/delta', { itemId: 'reply', delta: 'private-answer' })
  rpc.event('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'private-answer' } })
  const file = join(logs, run.id + '.jsonl')
  assert.match(readFileSync(file, 'utf8'), /commandExecution/)
  const waiting = client.wait(run.id)
  rpc.complete()
  assert.equal((await waiting).output, 'private-answer')
  assert.equal(runs.clients.size, 0)
  const first = await client.listEvents(run.id, { limit: 2 })
  assert.equal(first.hasMore, true)
  const rest = await Array.fromAsync(client.streamEvents(run.id, { after: first.nextAfter }))
  assert.equal(rest.at(-1).type, 'run.completed')
  assert.equal(rest.find((e) => e.type === 'message.delta').text, 'private-answer')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private-|secret-shell/)
  assert.equal((await client.listRuns()).length, 1)
  await assert.rejects(client.listEvents(run.id, { after: 999 }), { status: 400 })
})
test('handles early completion and child failure without leaking capacity', async (t) => {
  const { client, runs, connections } = await fixture(t, { early: true })
  assert.equal((await client.startRun({ prompt: 'x' })).status, 'completed')
  assert.equal(runs.clients.size, 0)
  const next = await fixture(t)
  const run = await next.client.startRun({ prompt: 'x' })
  next.connections[0].close('unexpected exit')
  assert.equal((await next.client.getRun(run.id)).status, 'failed')
  assert.ok(connections[0].closed)
})

test('picker vs full catalog, modality, tier and untrusted path validation', async (t) => {
  const { client, connections } = await fixture(t, { hideSecond: true })
  assert.equal((await client.listModels()).length, 1)
  const full = await client.listModels({ includeHidden: true })
  assert.equal(full[1].hidden, true)
  assert.equal(connections.at(-1).calls.at(-1).params.includeHidden, true)
  for (const opts of [
    { model: 'second' },
    { skills: ['off'] },
    { mentions: ['file:///anything'] },
    { skills: ['../../secret'] },
    { serviceTier: 'invalid' },
    { attachments: [{ path: '/etc/passwd' }] },
    { attachments: [{ name: '../token', text: 'x' }] },
    { attachments: [{ name: 'f.png', base64: 'aGVsbG8=' }] },
    { attachments: [{ name: 'f.mp3', base64: 'SUQz' }] },
  ]) {
    await assert.rejects(client.startRun({ prompt: 'x', ...opts }), { status: 400 })
  }
  assert.ok(!connections.flatMap((r) => r.calls).some((c) => c.method === 'turn/start'))
})

test('automatic skills use enabled catalog paths without adding skill items or changing the prompt', async (t) => {
  const { client, connections } = await fixture(t, { early: true, autoSkills: true, localModels })
  assert.equal((await client.getCapabilities()).features.autoSkills, true)
  for (const provider of ['openai', 'ollama']) {
    const prompt = 'Route this parcel'
    await client.startRun({ prompt, provider })
    const rpc = connections.at(-1)
    assert.deepEqual(rpc.selected, [
      { type: 'implicitSkill', name: 'demo', path: '/fixture/demo/SKILL.md' },
    ])
    assert.deepEqual(rpc.calls.find((c) => c.method === 'skills/list').params.cwds, [rpc.cwd])
    assert.deepEqual(rpc.calls.find((c) => c.method === 'turn/start').params.input, [
      { type: 'text', text: prompt, text_elements: [] },
    ])
    await client.startRun({ prompt, provider, skills: [] })
    assert.deepEqual(connections.at(-1).selected, [])
    assert.ok(!connections.at(-1).calls.some((c) => c.method === 'skills/list'))
    await client.startRun({ prompt, provider, skills: ['demo'] })
    assert.deepEqual(connections.at(-1).selected, [
      { type: 'skill', name: 'demo', path: '/fixture/demo/SKILL.md' },
    ])
  }
})

test('skill reads are evidence-based, scoped, streamed once and restored in managed history', async (t) => {
  const { baseUrl, access, connections, runs, logs } = await fixture(t, {
    localModels,
    autoSkills: true,
  })
  const { token } = access.create('chat', scopes)
  const client = new SteerwickClient({ baseUrl, token })
  const call = chatHttp(baseUrl, token)
  const chat = '/' + (await call('POST', '', 201, { persist: true, provider: 'ollama' })).id
  const { runId } = await call('POST', chat + '/messages', 202, { prompt: 'Route a parcel' })
  const rpc = connections[0]
  const stream = await fetch(baseUrl + '/v1/conversations' + chat + '/stream?runId=' + runId, {
    headers: { authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(5000),
  })
  const path = '/fixture/demo/SKILL.md'
  const item = {
    type: 'commandExecution',
    id: 'one',
    command: 'private-command',
    aggregatedOutput: 'private-output',
    commandActions: [{ type: 'read', path }],
    status: 'completed',
    exitCode: 0,
  }
  rpc.event('item/started', { item })
  for (const change of [
    { exitCode: 1 },
    { status: 'failed' },
    { source: 'userShell' },
    { commandActions: [{ type: 'search', path }] },
    { commandActions: [{ type: 'read', path: '/fixture/demo-other/SKILL.md' }] },
    { commandActions: [], command: 'cat ' + path },
    { type: 'agentMessage', phase: 'commentary', text: 'Using demo' },
  ])
    rpc.event('item/completed', { item: { ...item, ...change } })
  assert.deepEqual((await client.getRun(runId)).skillReads, [])
  rpc.event('item/completed', { item })
  rpc.event('item/completed', {
    item: { ...item, commandActions: [{ type: 'read', path: '/fixture/demo/references/install.md' }] },
  })
  const reads = (await client.getRun(runId)).skillReads
  assert.equal(reads.length, 1)
  assert.deepEqual(reads[0], {
    name: 'demo',
    source: 'automatic',
    kind: 'instructions',
    at: reads[0].at,
  })
  assert.ok(Date.parse(reads[0].at))
  rpc.complete()
  const replay = await stream.text()
  const events = replay
    .split('\n')
    .filter((x) => x.startsWith('data: '))
    .map((x) => JSON.parse(x.slice(6)))
  assert.deepEqual(
    events.filter((e) => e.type === 'skill.read').map((e) => e.skillRead),
    reads,
  )
  runs.records.delete(runId)
  assert.deepEqual((await client.getRun(runId)).skillReads, reads)
  assert.deepEqual((await client.listRuns())[0].skillReads, reads)
  assert.doesNotMatch(
    replay + readFileSync(join(logs, runId + '.jsonl'), 'utf8'),
    /private-command|private-output|fixture\/demo/,
  )
})

test('explicit selection and steering never count as automatic reads', async (t) => {
  const { client, connections } = await fixture(t, { autoSkills: true })
  for (const options of [{ skills: ['demo'] }, { prompt: 'Use $demo.' }, {}]) {
    const run = await client.startRun({ prompt: 'Try it', ...options })
    const rpc = connections.at(-1)
    if (!Object.keys(options).length)
      await client.steerRun(run.id, { message: 'Try this', skills: ['demo'] })
    assert.deepEqual((await client.getRun(run.id)).skillReads, [])
    rpc.event('item/completed', {
      item: {
        id: 'two',
        type: 'commandExecution',
        status: 'completed',
        exitCode: 0,
        cwd: '/fixture/demo',
        commandActions: [{ type: 'read', path: 'references/setup.md' }],
      },
    })
    const [read] = (await client.getRun(run.id)).skillReads
    assert.equal(read.source, 'explicit')
    assert.equal(read.kind, 'resource')
    rpc.complete()
  }
})

test('native skills, app mentions, upload lifecycle and rich steering', async (t) => {
  const { client, connections, logs } = await fixture(t)
  assert.equal((await client.listSkills())[0].path, undefined)
  assert.equal((await client.listIntegrations()).length, 2)
  const upload = await client.uploadFile('notes.md', new Blob(['SECRET_TEXT']))
  assert.equal(upload.kind, 'text')
  const run = await client.startRun({
    prompt: 'read',
    model: 'second',
    skills: ['demo'],
    mentions: ['demo-app', 'demo@vendor'],
    attachments: [{ uploadId: upload.id }],
    serviceTier: 'priority',
    verbosity: 'low',
    webSearch: 'disabled',
    reasoningSummary: 'auto',
  })
  const rpc = connections.at(-1)
  const start = rpc.calls.at(-1).params
  assert.equal(start.serviceTierForTurn, 'priority')
  assert.equal(start.summary, 'auto')
  assert.deepEqual(
    start.input.map((i) => i.type),
    ['text', 'skill', 'mention', 'mention', 'text'],
  )
  assert.equal(start.input[1].path, '/fixture/demo/SKILL.md')
  assert.deepEqual(rpc.selected, [start.input[1]])
  assert.equal(start.input[2].path, 'app://demo-app')
  assert.match(start.input.at(-1).text, /SECRET_TEXT/)
  assert.deepEqual(rpc.calls.find((c) => c.method === 'thread/start').params.config, {
    model_verbosity: 'low',
    web_search: 'disabled',
  })
  await client.steerRun(run.id, {
    message: 'revise',
    skills: ['demo'],
    attachments: [
      { name: 'x.mp3', base64: 'SUQz' },
      { name: 'image.png', detail: 'low', base64: 'iVBORw0KGgo=' },
    ],
  })
  assert.equal(rpc.calls.at(-1).params.expectedTurnId, 'turn')
  assert.equal(rpc.calls.at(-1).params.input.at(-1).detail, 'low')
  assert.equal(rpc.calls.at(-1).params.input.at(-3).type, 'audio')
  await client.deleteUpload(upload.id)
  await assert.rejects(
    client.steerRun(run.id, { message: 'x', attachments: [{ uploadId: upload.id }] }),
    { status: 404 },
  )
  rpc.complete()
  assert.doesNotMatch(
    readFileSync(join(logs, run.id + '.jsonl'), 'utf8'),
    /SECRET_TEXT|fixture|notes.md|image.png|demo-app/,
  )
})

test('parsed structured response, thread usage and latest-run continuation', async (t) => {
  const { client, connections } = await fixture(t)
  const schema = {
    type: 'object',
    properties: { x: { type: 'string' } },
    required: ['x'],
    additionalProperties: false,
  }
  const r = await client.startRun({ prompt: 'x', persist: true, outputSchema: schema })
  const rpc = connections[0]
  assert.deepEqual(rpc.calls.at(-1).params.outputSchema, schema)
  await assert.rejects(client.startRun({ prompt: 'follow', previousRunId: r.id }), { status: 409 })
  rpc.event('item/completed', { item: { id: 'reply', type: 'agentMessage', text: '{"x":"y"}' } })
  rpc.event('thread/tokenUsage/updated', {
    tokenUsage: { total: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } },
  })
  rpc.complete()
  const finished = await client.wait(r.id)
  assert.deepEqual(finished.result, { x: 'y' })
  assert.equal(finished.usage.totalTokens, 3)
  await client.startRun({ prompt: 'follow', previousRunId: r.id })
  assert.equal(
    connections[1].calls.find((c) => c.method === 'thread/resume').params.threadId,
    r.threadId,
  )
  await assert.rejects(client.startRun({ prompt: 'follow', previousRunId: r.id }), { status: 409 })
})
test('multipart file limit, text and invalid documents', async (t) => {
  const { client } = await fixture(t)
  await assert.rejects(client.uploadFile('notes.txt', new Blob(['a'.repeat(256001)])), { status: 413 })
  await assert.rejects(client.uploadFile('notes.txt', new Blob([new Uint8Array(8388609)])), {
    status: 413,
  })
  await assert.rejects(client.uploadFile('broken.docx', new Blob(['bad'])), { status: 400 })
})
test('extracts Office text including shared strings and numeric slide order', async (t) => {
  const { client, runs } = await fixture(t)
  for (const [ext, files, expected] of [
    ['docx', { 'word/document.xml': '<p><t>Word &amp; text</t></p>' }, 'Word & text'],
    [
      'pptx',
      { 'ppt/slides/slide10.xml': '<t>end</t>', 'ppt/slides/slide2.xml': '<t>start</t>' },
      'start\nend',
    ],
    [
      'xlsx',
      {
        'xl/sharedStrings.xml': '<si><t>Total</t></si>',
        'xl/worksheets/sheet1.xml': '<row><c t="s" r="A1"><v>0</v></c><c r="B1"><v>21</v></c></row>',
      },
      'A1=Total\tB1=21',
    ],
  ]) {
    const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))
    const upload = await client.uploadFile('test.' + ext, new Blob([bytes]))
    assert.equal(runs.uploads.get(upload.id).text, expected)
  }
})
test('PDF text is available without invoking shell tools', async (t) => {
  const { client, runs } = await fixture(t)
  let pdf = '%PDF-1.4\n'
  const content = 'BT /F1 12 Tf 10 20 Td (Hello local document) Tj ET'
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 80] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ]
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [i, part] of parts.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += i + 1 + ' 0 obj\n' + part + '\nendobj\n'
  }
  pdf += xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF'
  const upload = await client.uploadFile('hello.pdf', new Blob([pdf]))
  assert.match(runs.uploads.get(upload.id).text, /Hello local document/)
})
test('optional wait and native plan mode', async (t) => {
  const { client, connections } = await fixture(t)
  const request = client.startRun({ prompt: 'plan', mode: 'plan' }, { waitSeconds: 3 })
  const until = Date.now() + 1500
  while (!connections[0]?.calls.some((c) => c.method === 'turn/start') && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 5))
  const rpc = connections[0]
  assert.equal(rpc.calls.at(-1).params.collaborationMode.mode, 'plan')
  rpc.event('item/completed', { item: { type: 'plan', id: 'plan', text: 'Check inputs.' } })
  rpc.complete()
  const result = await request
  assert.equal(result.status, 'completed')
  assert.equal(result.output, 'Check inputs.')
  await assert.rejects(client.startRun({ prompt: 'test' }, { waitSeconds: 121 }), { status: 400 })
})

function request(rpc, method, extra = {}, id = 42) {
  const received = []
  rpc.onRequest(
    { id, method, params: { itemId: 'item', threadId: 'thread', turnId: 'turn', ...extra } },
    (value) => received.push(value),
  )
  return received
}
const commandMethod = 'item/commandExecution/requestApproval'
const questionMethod = 'item/tool/requestUserInput'
const permissionMethod = 'item/permissions/requestApproval'
const manual = { prompt: 'test', interaction: 'manual' }

test('two opt-ins required and default never approves', async (t) => {
  const { client, connections } = await fixture(t)
  await assert.rejects(client.startRun(manual), { status: 403 })
  await client.startRun({ prompt: 'x' })
  const rpc = connections[0]
  assert.equal(rpc.calls.find((c) => c.method === 'thread/start').params.approvalPolicy, 'never')
  assert.deepEqual(request(rpc, commandMethod, { command: 'test' }), [{ decision: 'decline' }])
  const enabled = await fixture(t, { manualRequests: true })
  await enabled.client.startRun({ prompt: 'x' })
  assert.deepEqual(
    request(enabled.connections[0], permissionMethod, { permissions: { network: { enabled: true } } }),
    [{ permissions: {}, scope: 'turn' }],
  )
})
test('manual approvals are single use, scoped and absent from logs', async (t) => {
  const { client, connections, logs } = await fixture(t, { manualRequests: true })
  const run = await client.startRun(manual)
  const rpc = connections[0]
  const start = rpc.calls.find((c) => c.method === 'thread/start').params
  assert.equal(start.approvalPolicy, 'on-request')
  assert.equal(start.approvalsReviewer, 'user')
  const response = request(rpc, commandMethod, { command: 'echo PRIVATE_COMMAND' })
  assert.equal((await client.wait(run.id)).pendingRequests, 1)
  const [q] = await client.listRequests(run.id)
  assert.equal(q.details.command, 'echo PRIVATE_COMMAND')
  await assert.rejects(
    client.respondToRequest(run.id, q.id, { decision: 'approve', command: 'different' }),
    { status: 400 },
  )
  await client.respondToRequest(run.id, q.id, { decision: 'approve' })
  assert.deepEqual(response, [{ decision: 'accept' }])
  await assert.rejects(client.respondToRequest(run.id, q.id, { decision: 'approve' }), { status: 409 })
  const permission = request(rpc, permissionMethod, {
    permissions: { network: { enabled: true }, fileSystem: null },
  })
  const [p] = await client.listRequests(run.id)
  await client.respondToRequest(run.id, p.id, { decision: 'approve' })
  assert.deepEqual(permission, [{ permissions: { network: { enabled: true } }, scope: 'turn' }])
  const changes = [{ path: 'foo', diff: 'PRIVATE_PATCH', kind: { type: 'add' } }]
  rpc.event('item/started', { item: { id: 'item', type: 'fileChange', changes } })
  const file = request(rpc, 'item/fileChange/requestApproval')
  const [f] = await client.listRequests(run.id)
  assert.deepEqual(f.details.changes, changes)
  await client.respondToRequest(run.id, f.id, { decision: 'decline' })
  assert.deepEqual(file, [{ decision: 'decline' }])
  assert.doesNotMatch(
    readFileSync(join(logs, run.id + '.jsonl'), 'utf8'),
    /PRIVATE_COMMAND|PRIVATE_PATCH/,
  )
})
test('both question transports, resolution, unsupported requests and cleanup', async (t) => {
  const { client, connections } = await fixture(t, { manualRequests: true })
  const run = await client.startRun(manual)
  const rpc = connections[0]
  const questions = [
    {
      id: 'format',
      question: 'format?',
      isOther: false,
      isSecret: false,
      options: [{ label: 'CSV', description: 'table' }],
    },
  ]
  const response = request(rpc, questionMethod, { questions })
  const [q] = await client.listRequests(run.id)
  await assert.rejects(client.respondToRequest(run.id, q.id, { decision: 'approve' }), { status: 400 })
  await assert.rejects(
    client.respondToRequest(run.id, q.id, { decision: 'answer', answers: { format: 'other' } }),
    { status: 400 },
  )
  await client.respondToRequest(run.id, q.id, { decision: 'answer', answers: { format: 'CSV' } })
  assert.deepEqual(response, [{ answers: { format: { answers: ['CSV'] } } }])
  rpc.event('item/completed', {
    item: {
      id: 'qa',
      type: 'agentMessage',
      delivery: 'async',
      questions: [{ title: 'format?', options: ['CSV'] }],
      text: 'format?',
    },
  })
  const [a] = await client.listRequests(run.id)
  await client.respondToRequest(run.id, a.id, { decision: 'answer', answers: { q1: 'CSV' } })
  assert.equal(rpc.calls.at(-1).method, 'turn/steer')
  assert.deepEqual(request(rpc, questionMethod, { questions: [{ ...questions[0], isSecret: true }] }), [
    { answers: {} },
  ])
  assert.equal(request(rpc, 'mcpServer/elicitation/request')[0].action, 'decline')
  const stale = request(rpc, commandMethod, { command: 'old' })
  rpc.event('serverRequest/resolved', { requestId: 42 })
  assert.equal((await client.listRequests(run.id)).length, 0)
  assert.equal(stale.length, 0)
  const pending = request(rpc, commandMethod, { command: 'new' })
  await client.cancelRun(run.id)
  assert.deepEqual(pending, [{ decision: 'decline' }])
})
test('unanswered requests automatically decline and stale replies fail', async (t) => {
  const { client, connections } = await fixture(t, { manualRequests: true })
  const run = await client.startRun({ ...manual, requestTimeoutSeconds: 5 })
  const reply = request(connections[0], commandMethod, { command: 'echo test' })
  const [q] = await client.listRequests(run.id)
  await new Promise((resolve) => setTimeout(resolve, 5100))
  assert.deepEqual(reply, [{ decision: 'decline' }])
  assert.equal((await client.getRun(run.id)).pendingRequests, 0)
  await assert.rejects(client.respondToRequest(run.id, q.id, { decision: 'approve' }), { status: 409 })
})

test('SDK sends multiple files and typed options in one run without caching uploads', async (t) => {
  const { client, connections, runs } = await fixture(t, { early: true })
  const run = await client.startRunWithFiles(
    { prompt: 'Compare', model: 'second', effort: 'High', skills: ['demo'] },
    [new File(['alpha'], 'one.txt'), new File(['beta'], 'two.md')],
    { waitSeconds: 1 },
  )
  assert.equal(run.model, 'second')
  assert.equal(run.status, 'completed')
  assert.equal(run.interaction, 'none')
  assert.equal(runs.uploads.files.size, 0)
  const turn = connections.at(-1).calls.find((c) => c.method === 'turn/start').params
  assert.equal(turn.effort, 'high')
  assert.equal(turn.input[1].type, 'skill')
  assert.match(turn.input[2].text, /one.txt.*alpha/)
  assert.match(turn.input[3].text, /two.md.*beta/)
})

test('multipart validates files, limits and Start fields before starting Codex', async (t) => {
  const { baseUrl, connections } = await fixture(t)
  async function send(options, files = ['abc'], prompt = 'go') {
    const data = new FormData()
    for (const content of files) data.append('files', new Blob([content]), 'notes.txt')
    if (prompt) data.append('prompt', prompt)
    if (options !== undefined) data.append('options', options)
    const res = await fetch(baseUrl + '/v1/runs', {
      method: 'POST',
      body: data,
      headers: { authorization: 'Bearer local-test-token' },
    })
    await res.json()
    return res.status
  }
  assert.equal(await send('{'), 400)
  assert.equal(await send('{"extra":true}'), 400)
  assert.equal(await send('{"persist":"true"}'), 400)
  assert.equal(await send(undefined, []), 400)
  assert.equal(await send(undefined, ['x'], ''), 400)
  assert.equal(await send(undefined, ['']), 400)
  assert.equal(await send(undefined, Array(11).fill('x')), 413)
  assert.equal(await send(undefined, [new Uint8Array(8 * 1024 * 1024), 'x']), 413)
  assert.equal(connections.length, 0)
  assert.equal(await send(undefined, Array(10).fill('abc')), 202)
})

const localModels = () =>
  ollamaModels(async (path, id) => {
    if (path === 'tags')
      return {
        models: [
          { name: 'plain:1', details: { format: 'gguf' } },
          { name: 'nemotron-3.5-bolt:e4b' },
          { name: 'code:latest' },
          { name: 'remote:cloud' },
          { name: 'proxy', remote_host: 'https://example.org' },
          { name: 'cloudLink' },
        ],
      }
    if (id === 'cloudLink') return { remote_model: 'remote' }
    const capabilities =
      id === 'plain:1'
        ? ['completion', 'tools']
        : id === 'code:latest'
          ? ['completion']
          : ['completion', 'tools', 'vision', 'thinking']
    return { capabilities, model_info: { 'sample.context_length': 131072 } }
  })

for (const [provider, first] of [
  ['openai', 'chatOpenAI'],
  ['ollama', 'chatOllama'],
]) {
  test(`Swagger chat examples resume one saved ${provider} thread across three runs`, async (t) => {
    const { baseUrl, access, connections } = await fixture(t, { localModels, early: true })
    const { token } = access.create('chat', ['runs:create', 'runs:read'])
    const client = new SteerwickClient({ baseUrl, token })
    const spec = JSON.parse(readFileSync('openapi.json', 'utf8'))
    const examples = spec.paths['/v1/runs'].post.requestBody.content['application/json'].examples
    const ids = new Set()
    let latest
    for (const name of [first, 'chatUpdate', 'chatRecall']) {
      const body = { ...examples[name].value }
      if (latest) body.previousRunId = latest.id
      const run = await client.startRun(body, { waitSeconds: 2 })
      assert.equal(run.status, 'completed')
      assert.equal(run.provider, provider)
      assert.equal(run.persist, true)
      assert.equal(run.threadId, 'thread')
      ids.add(run.id)
      latest = run
    }
    assert.equal(ids.size, 3)
    const threads = connections.flatMap((rpc) =>
      rpc.calls.filter(({ method }) => method === 'thread/start' || method === 'thread/resume'),
    )
    assert.deepEqual(
      threads.map(({ method }) => method),
      ['thread/start', 'thread/resume', 'thread/resume'],
    )
    assert.equal(threads[0].params.ephemeral, false)
    for (const { params } of threads.slice(1)) assert.equal(params.threadId, latest.threadId)
  })
}

test('provider discovery, defaults, selectable local tags and strict selection', async (t) => {
  const { client, baseUrl } = await fixture(t, { localModels })
  assert.deepEqual(
    (await client.listProviders()).map((x) => x.id),
    ['openai', 'ollama'],
  )
  assert.equal((await fetch(baseUrl + '/v1/providers')).status, 401)
  assert.deepEqual(await client.listModels(), await client.listModels({ provider: 'openai' }))
  const models = await client.listModels({ provider: 'ollama' })
  assert.deepEqual(
    models.map((m) => m.id),
    ['plain:1', 'nemotron-3.5-bolt:e4b', 'code:latest'],
  )
  assert.equal(models[1].isDefault, true)
  assert.equal(models[1].contextWindow, 65536)
  assert.equal(models[2].selectable, false)
  assert.deepEqual(
    models[1].efforts.map((e) => e.id),
    ['none', 'high'],
  )
  assert.deepEqual(
    models[0].efforts.map((e) => e.id),
    ['none'],
  )
  await assert.rejects(client.listModels({ provider: 'fake' }), { status: 400 })
  for (const req of [
    { provider: 'fake' },
    { model: 'plain:1' },
    { provider: 'ollama', model: 'code:latest' },
    { provider: 'ollama', model: 'first' },
    { provider: 'ollama', effort: 'Medium' },
    { provider: 'ollama', webSearch: 'live' },
    { provider: 'ollama', mentions: ['demo-app'] },
    { provider: 'ollama', serviceTier: 'priority' },
  ])
    await assert.rejects(client.startRun({ prompt: 'go', ...req }), { status: 400 })
  const r = await client.startRun({ prompt: 'go' })
  assert.equal(r.provider, 'openai')
})

test('Ollama multipart, steering and continuation stay local without ChatGPT', async (t) => {
  const { client, connections } = await fixture(t, { localModels, account: null, allowed: false })
  const r = await client.startRunWithFiles(
    { prompt: 'check', provider: 'ollama', persist: true, effort: 'None' },
    [new File(['local text'], 'note.txt')],
  )
  assert.equal(r.provider, 'ollama')
  assert.equal(r.model, 'nemotron-3.5-bolt:e4b')
  assert.equal(r.effort, 'none')
  assert.equal(
    connections[0].calls.find((c) => c.method === 'thread/start').params.modelProvider,
    'headless_ollama',
  )
  assert.match(
    connections[0].calls.find((c) => c.method === 'turn/start').params.input.at(-1).text,
    /local text/,
  )
  await client.steerRun(r.id, 'shorten')
  await assert.rejects(client.steerRun(r.id, { message: 'x', mentions: ['app'] }), { status: 400 })
  connections[0].complete()
  await assert.rejects(client.startRun({ prompt: 'more', previousRunId: r.id, provider: 'openai' }), {
    status: 400,
  })
  const continued = await client.startRun({ prompt: 'more', previousRunId: r.id })
  assert.equal(continued.provider, 'ollama')
  assert.equal(continued.model, r.model)
  assert.equal((await client.listEvents(r.id)).events[0].provider, 'ollama')
  assert(
    !connections.some((rpc) =>
      rpc.calls.some((c) => c.method.startsWith('account/') || c.method === 'model/list'),
    ),
  )
  await assert.rejects(client.startRun({ prompt: 'go', provider: 'openai' }), { status: 403 })
})

test('wrong provider confirmation blocks the turn, with no fallback', async (t) => {
  const { client, connections } = await fixture(t, { localModels, forceProvider: 'openai' })
  await assert.rejects(client.startRun({ provider: 'ollama', prompt: 'go' }), { status: 503 })
  assert(!connections[0].calls.some((c) => c.method === 'turn/start'))
})
test('local launch pins loopback, caps context and cleans up per-run catalog', async () => {
  const model = (await localModels())[0]
  const { args, cleanup } = localLaunch(model)
  const path = JSON.parse(args.find((a) => a.startsWith('model_catalog_json=')).split('=')[1])
  try {
    assert(args.some((v) => v.includes('http://127.0.0.1:11434/v1/')))
    assert(args.includes('apps') && args.includes('multi_agent'))
    assert.equal(JSON.parse(readFileSync(path)).models[0].slug, model.id)
  } finally {
    cleanup()
  }
  assert.throws(() => readFileSync(path), { code: 'ENOENT' })
})

test('Ollama window is per request across JSON, multipart and logs', async (t) => {
  const catalog = await localModels()
  const { client, connections, logs } = await fixture(t, {
    localModels: async () => catalog,
    early: true,
  })
  const base = { prompt: 'test', provider: 'ollama' }
  const [custom, standard] = await Promise.all([
    client.startRun({ ...base, contextWindow: 131072, persist: true }),
    client.startRun(base),
  ])
  assert.equal(custom.contextWindow, 131072)
  assert.equal(standard.contextWindow, 65536)
  assert.equal((await client.getRun(custom.id)).contextWindow, 131072)
  assert.equal((await client.listEvents(custom.id)).events[0].contextWindow, 131072)
  assert.equal(
    JSON.parse(readFileSync(join(logs, custom.id + '.jsonl'), 'utf8').split('\n')[0]).contextWindow,
    131072,
  )
  const catalogAfter = await client.listModels({ provider: 'ollama' })
  assert.equal(catalogAfter[1].contextWindow, 65536)
  assert.equal(catalogAfter[1].maxContextWindow, 131072)
  const upload = await client.startRunWithFiles({ ...base, contextWindow: 32768 }, [
    new File(['abc'], 'a.txt'),
  ])
  assert.equal(upload.contextWindow, 32768)
  const model = connections.at(-1).model
  assert.equal(model.contextWindow, 32768)
  const { args, cleanup } = localLaunch(model)
  try {
    assert(args.includes('model_context_window=32768'))
    const path = JSON.parse(args.find((a) => a.startsWith('model_catalog_json=')).split('=')[1])
    assert.equal(JSON.parse(readFileSync(path)).models[0].context_window, 32768)
  } finally {
    cleanup()
  }
})

test('Ollama overrides do not persist on a saved thread', async (t) => {
  const { client, connections } = await fixture(t, { localModels })
  const r = await client.startRun({
    prompt: 'start',
    provider: 'ollama',
    persist: true,
    contextWindow: 100000,
  })
  connections[0].complete()
  const next = await client.startRun({ prompt: 'more', previousRunId: r.id })
  assert.equal(next.contextWindow, 65536)
  connections[1].complete()
  const last = await client.startRun({ prompt: 'again', previousRunId: next.id, contextWindow: 90000 })
  assert.equal(last.contextWindow, 90000)
})

test('invalid context windows are rejected before starting a CLI process', async (t) => {
  const { client, connections } = await fixture(t, { localModels })
  for (const contextWindow of [0, -1, 1.5, '32768', null, 131073, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(client.startRun({ prompt: 'x', provider: 'ollama', contextWindow }), {
      status: 400,
    })
  await assert.rejects(
    client.startRunWithFiles({ prompt: 'x', provider: 'ollama', contextWindow: 131073 }, [
      new File(['example'], 'a.txt'),
    ]),
    { status: 400 },
  )
  await assert.rejects(client.startRun({ prompt: 'x', contextWindow: 4096 }), { status: 400 })
  assert.equal(connections.length, 0)
  assert.equal((await client.startRun({ prompt: 'x' })).contextWindow, undefined)
})

test('small and unknown native context limits keep conservative model defaults', async (t) => {
  const catalog = await ollamaModels(async (path, id) =>
    path === 'tags'
      ? { models: [{ name: 'small' }, { name: 'unknown' }] }
      : {
          model_info:
            id === 'small'
              ? {
                  'vision.context_length': 1024,
                  'general.architecture': 'text',
                  'text.context_length': 32768,
                }
              : {},
          capabilities: ['completion', 'tools'],
        },
  )
  assert.deepEqual(
    catalog.map((m) => [m.contextWindow, m.maxContextWindow]),
    [
      [32768, 32768],
      [65536, 65536],
    ],
  )
  const { client } = await fixture(t, { localModels: async () => catalog })
  for (const m of catalog) {
    const base = { prompt: 'x', provider: 'ollama', model: m.id }
    assert.equal((await client.startRun(base)).contextWindow, m.contextWindow)
    await assert.rejects(client.startRun({ ...base, contextWindow: m.maxContextWindow + 1 }), {
      status: 400,
    })
  }
})

test('subscription quota checks auth, shares the cache and redacts unrelated data', async (t) => {
  let used = 42
  const { client, baseUrl, connections, runs } = await fixture(t, {
    readLimits: () => ({
      accountId: 'private-id',
      rateLimitResetCredits: [{ id: 'private-credit' }],
      ordinaryUsageAllowed: false,
      rateLimits: { limitId: 'other', primary: { usedPercent: 10, windowDurationMins: 300 } },
      rateLimitsByLimitId: {
        codex: {
          credits: { balance: 1234 },
          primary: { windowDurationMins: 10080, usedPercent: 100, resetsAt: 1800000000 },
          secondary: { windowDurationMins: 300, usedPercent: used++, resetsAt: 1790000000 },
        },
      },
    }),
  })
  assert.equal((await fetch(baseUrl + '/v1/quota')).status, 401)
  await assert.rejects(client.getQuota({ provider: 'ollama' }), { status: 400 })
  assert.equal(connections.length, 0)
  const q = await client.getQuota()
  assert.deepEqual(q, {
    provider: 'openai',
    fetchedAt: new Date(q.fetchedAt).toISOString(),
    ordinaryUsageAllowed: false,
    fiveHour: {
      windowDurationMins: 300,
      usedPercent: 42,
      remainingPercent: 58,
      resetsAt: new Date(1790000000000).toISOString(),
    },
    weekly: {
      windowDurationMins: 10080,
      usedPercent: 100,
      remainingPercent: 0,
      resetsAt: new Date(1800000000000).toISOString(),
    },
  })
  const second = await client.api.GET('/v1/quota', { params: { query: { provider: 'openai' } } })
  assert.equal(second.response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(second.data, q)
  assert.equal(connections.length, 1)
  assert.deepEqual(await client.getQuotaHistory(), { samples: [q], nextBefore: null })
  assert.equal((await client.getQuota({ refresh: true })).fiveHour.usedPercent, 43)
  assert.equal(connections.length, 2)
  for (const rpc of connections)
    assert.deepEqual(
      rpc.calls.map((x) => x.method),
      ['account/read', 'account/rateLimits/read'],
    )
  assert.equal(runs.clients.size, 0)
  assert.deepEqual(await client.listRuns(), [])
})

test('quota handles older snapshots, unavailable fields, fractional values and other buckets', async (t) => {
  const values = [
    {
      rateLimits: {
        primary: { windowDurationMins: 300, usedPercent: 99.9 },
        secondary: { windowDurationMins: 60, usedPercent: 32 },
      },
    },
    { rateLimits: { limitId: 'other', primary: { windowDurationMins: 300, usedPercent: 2 } } },
    {
      rateLimitsByLimitId: {
        codex: {
          primary: { windowDurationMins: 300, usedPercent: 0, resetsAt: null },
          secondary: { windowDurationMins: 10080, usedPercent: null },
        },
      },
    },
  ]
  const { client } = await fixture(t, { readLimits: () => values.shift() })
  const first = await client.getQuota()
  assert.equal(first.ordinaryUsageAllowed, null)
  assert.equal(first.weekly, null)
  assert.equal(first.fiveHour.remainingPercent, 0.1)
  assert.equal(first.fiveHour.resetsAt, null)
  const unrelated = await client.getQuota({ refresh: true })
  assert.equal(unrelated.fiveHour, null)
  assert.equal(unrelated.weekly, null)
  const last = await client.getQuota({ refresh: true })
  assert.equal(last.fiveHour.remainingPercent, 100)
  assert.equal(last.fiveHour.resetsAt, null)
  assert.equal(last.weekly, null)
})

test('quota refuses API-key sessions and fails safely on upstream errors', async (t) => {
  const { client, connections } = await fixture(t, { account: 'apiKey' })
  await assert.rejects(client.getQuota(), { status: 403 })
  assert.deepEqual(
    connections[0].calls.map((x) => x.method),
    ['account/read'],
  )
  const broken = await fixture(t, {
    readLimits: () => {
      throw Error('sensitive upstream response')
    },
  })
  await assert.rejects(broken.client.getQuota(), {
    status: 502,
    message: 'Could not retrieve the Codex subscription limits.',
  })
  assert.equal(broken.runs.clients.size, 0)
})

function limits(usedPercent) {
  return {
    ordinaryUsageAllowed: true,
    rateLimits: { primary: { usedPercent, windowDurationMins: 300 } },
  }
}

test('quota routes require local auth, support only OpenAI and validate queries', async (t) => {
  const { client, baseUrl, connections } = await fixture(t)
  for (const path of ['/v1/quota/history', '/v1/quota/stream'])
    assert.equal((await fetch(baseUrl + path)).status, 401)
  await assert.rejects(client.streamQuota({ provider: 'ollama' }).next(), { status: 400 })
  for (const query of [
    { provider: 'ollama' },
    { limit: 0 },
    { limit: 501 },
    { before: -1 },
    { before: 0 },
    { before: 1.5 },
    { refresh: true },
  ])
    await assert.rejects(client.getQuotaHistory(query), { status: 400 })
  await assert.rejects(client.getQuota({ refresh: 'yes' }), { status: 400 })
  assert.deepEqual(await client.getQuotaHistory(), { samples: [], nextBefore: null })
  assert.equal(connections.length, 0)
})

test('shared remote reads, expiration without idle polling and persistent history cursors', async (t) => {
  let count = 0
  const { client, baseUrl, logs, runs } = await fixture(t, {
    quotaIntervalMs: 100,
    async readLimits() {
      await delay(40)
      return limits(++count)
    },
  })
  const other = new SteerwickClient({ baseUrl, token: 'local-test-token' })
  const [a, b, c] = await Promise.all([
    client.getQuota(),
    other.getQuota({ refresh: true }),
    client.getQuota({ refresh: true }),
  ])
  assert.deepEqual(a, b)
  assert.deepEqual(b, c)
  await delay(130)
  assert.equal(count, 1)
  const second = await other.getQuota({ refresh: false })
  assert.equal(second.fiveHour.usedPercent, 2)
  const first = await client.getQuotaHistory({ limit: 1 })
  assert.deepEqual(first.samples, [second])
  assert.ok(first.nextBefore)
  const third = await client.getQuota({ refresh: true })
  assert.deepEqual(await client.getQuotaHistory({ before: first.nextBefore }), {
    samples: [a],
    nextBefore: null,
  })
  runs.close()
  const restarted = new Runs({ logs })
  try {
    assert.deepEqual(restarted.quota.history.page().samples, [])
    restarted.quota.identify({ accountKey: runs.quota.history.accountKey })
    assert.deepEqual(restarted.quota.history.page().samples, [third, second, a])
    assert.equal(restarted.quota.latest, undefined)
  } finally {
    restarted.close()
  }
})

test('SSE shares the timer, sends refresh failures safely, retries and stops when disconnected', async (t) => {
  let count = 0
  const { client, runs } = await fixture(t, {
    quotaIntervalMs: 150,
    readLimits() {
      if (++count === 2) throw Error('secret response')
      return limits(count)
    },
  })
  const a = client.streamQuota({ signal: AbortSignal.timeout(5000) })
  const b = client.streamQuota({ provider: 'openai', signal: AbortSignal.timeout(5000) })
  const initial = (await a.next()).value
  assert.equal(initial.type, 'quota.snapshot')
  assert.deepEqual((await b.next()).value, initial)
  const failure = (await a.next()).value
  assert.equal(failure.type, 'quota.error')
  assert.equal(failure.status, 502)
  assert.doesNotMatch(JSON.stringify(failure), /secret/)
  assert.deepEqual((await b.next()).value, failure)
  const recovered = (await b.next()).value
  assert.equal(recovered.quota.fiveHour.usedPercent, 3)
  assert.deepEqual((await a.next()).value, recovered)
  assert.deepEqual((await client.getQuotaHistory()).samples, [recovered.quota, initial.quota])
  await a.return()
  await b.return()
  await delay(250)
  assert.equal(runs.quota.listeners.size, 0)
  assert.equal(runs.quota.poll, null)
  assert.equal(count, 3)
})

test('threadless notifications and run completion refresh SSE, while steering rechecks allowance', async (t) => {
  let count = 0
  const { client, connections } = await fixture(t, { readLimits: () => limits(++count) })
  const stream = client.streamQuota({ signal: AbortSignal.timeout(5000) })
  assert.equal((await stream.next()).value.quota.fiveHour.usedPercent, 1)
  const run = await client.startRun({ prompt: 'hello' })
  const rpc = connections.at(-1)
  assert.equal(count, 2)
  rpc.readLimits = () => ({ ordinaryUsageAllowed: false })
  await assert.rejects(client.steerRun(run.id, 'blocked'), { status: 429 })
  for (let i = 0; i < 5; i++) rpc.notify('account/rateLimits/updated', { accountId: 'secret' })
  assert.equal((await stream.next()).value.quota.fiveHour.usedPercent, 3)
  rpc.complete()
  assert.equal((await stream.next()).value.quota.fiveHour.usedPercent, 4)
  assert.equal((await client.getQuota()).fiveHour.usedPercent, 4)
  assert.equal((await client.getQuotaHistory()).samples.length, 3)
  await stream.return()
})

test('OpenAI completion records a sample without subscribers, Ollama does not', async (t) => {
  const { client, connections } = await fixture(t, { localModels, readLimits: () => limits(10) })
  await client.startRun({ prompt: 'hello', provider: 'ollama' })
  connections[0].complete()
  await delay(600)
  assert.equal(connections.length, 1)
  await client.startRun({ prompt: 'hello' })
  connections[1].complete()
  await delay(600)
  assert.equal(connections.length, 3)
  assert.equal((await client.getQuotaHistory()).samples.length, 1)
})

test('failed initial stream and forced refresh do not serve stale data', async (t) => {
  let ok = true
  const { client } = await fixture(t, { readLimits: () => (ok ? limits(4) : null) })
  const first = await client.getQuota()
  ok = false
  await assert.rejects(client.getQuota({ refresh: true }), { status: 502 })
  await assert.rejects(client.getQuota(), { status: 502 })
  await assert.rejects(client.streamQuota().next(), { status: 502 })
  assert.deepEqual((await client.getQuotaHistory()).samples, [first])
})

test('in-flight invalidation discards the superseded reading for every waiting client', async (t) => {
  const started = Promise.withResolvers()
  const remote = Promise.withResolvers()
  let count = 0
  const { client, runs } = await fixture(t, {
    readLimits() {
      if (++count === 1) {
        started.resolve()
        return remote.promise
      }
      return limits(count)
    },
  })
  const pending = client.getQuota()
  await started.promise
  runs.quota.invalidate(true)
  const joined = runs.quota.get(true)
  remote.resolve(limits(1))
  const quota = await pending
  assert.deepEqual(quota, await joined)
  assert.equal(quota.fiveHour.usedPercent, 2)
  assert.deepEqual((await client.getQuotaHistory()).samples, [quota])
})

test('aborting a pending SDK stream read detaches the subscriber', async (t) => {
  const { client, runs } = await fixture(t)
  const controller = new AbortController()
  const stream = client.streamQuota({ signal: controller.signal })
  await stream.next()
  const next = stream.next()
  controller.abort()
  await assert.rejects(next, { name: 'AbortError' })
  for (let i = 0; i < 50 && runs.quota.listeners.size; i++) await delay(10)
  assert.equal(runs.quota.listeners.size, 0)
  assert.equal(runs.quota.poll, null)
})

test('JSON and multipart retry keys coalesce per client and compare content', async (t) => {
  const { client, connections, baseUrl, access } = await fixture(t, {
    localModels,
    readLimits: async () => {
      await delay(60)
      return limits(10)
    },
  })
  const key = { idempotencyKey: 'logical-start' }
  const body = { prompt: 'notes', effort: 'Light' }
  const [a, b] = await Promise.all([
    client.startRun(body, {}, key),
    client.startRun({ effort: 'Light', prompt: 'notes' }, {}, key),
  ])
  assert.equal(a.id, b.id)
  assert.equal(connections.length, 1)
  await assert.rejects(client.startRun({ ...body, prompt: 'changed' }, {}, key), {
    status: 409,
    code: 'IDEMPOTENCY_CONFLICT',
  })
  await assert.rejects(client.startRun(body, {}, { idempotencyKey: 'bad key' }), {
    status: 400,
    code: 'INVALID_REQUEST',
  })
  const other = new SteerwickClient({ baseUrl, token: access.create('other', ['runs:create']).token })
  assert.notEqual((await other.startRun(body, {}, key)).id, a.id)
  assert.notEqual((await client.startRun(body)).id, a.id)
  const upload = (text) =>
    client.startRunWithFiles(
      { provider: 'ollama', prompt: 'read' },
      [new File([text], 'a.md')],
      {},
      { idempotencyKey: 'upload' },
    )
  const [x, y] = await Promise.all([upload('first'), upload('first')])
  assert.equal(x.id, y.id)
  assert.equal(connections.filter((c) => c.provider === 'ollama').length, 1)
  await assert.rejects(upload('second'), { status: 409, code: 'IDEMPOTENCY_CONFLICT' })
  connections[0].complete()
  assert.equal((await client.startRun(body, {}, key)).status, 'completed')
  assert.deepEqual(await client.deleteRun(a.id, { deleteLog: true }), { deleted: true })
  await assert.rejects(client.startRun(body, {}, key), { status: 410, code: 'RUN_EXPIRED' })
})

test('quota credentials cannot inspect runs or answer requests, revocation closes streams', async (t) => {
  const { client, access, baseUrl, connections } = await fixture(t, { manualRequests: true })
  const r = await client.startRun(manual)
  const replies = request(connections[0], commandMethod, { command: 'echo test' })
  const pending = (await client.listRequests(r.id))[0]
  const app = access.create('dashboard')
  const dashboard = new SteerwickClient({ baseUrl, token: app.token })
  const stream = dashboard.streamQuota({ signal: AbortSignal.timeout(4000) })
  assert.equal((await stream.next()).value.type, 'quota.snapshot')
  for (const denied of [
    () => dashboard.getRun(r.id),
    () => dashboard.listRuns(),
    () => dashboard.startRun({ prompt: 'no' }),
    () => dashboard.listRequests(r.id),
    () => dashboard.respondToRequest(r.id, pending.id, { decision: 'approve' }),
    () => dashboard.deleteQuotaHistory(),
  ]) {
    await assert.rejects(denied(), { status: 403, code: 'INSUFFICIENT_SCOPE' })
  }
  assert.deepEqual(replies, [])
  assert.ok(access.revoke(app.id))
  assert.equal((await stream.next()).done, true)
  await assert.rejects(dashboard.getQuota(), { status: 401 })
})

function assertReceipt(receipt, expected) {
  const keys = ['id', 'provider', 'startedAt', 'status']
  if (expected !== 'running') keys.push('finishedAt')
  assert.deepEqual(Object.keys(receipt).sort(), keys.sort())
  assert.equal(receipt.status, expected)
  assert.equal(receipt.provider, 'openai')
  assert.ok(receipt.id && receipt.startedAt)
}

test('create-only receives just a receipt after waits, multipart starts and replays', async (t) => {
  const { access, baseUrl, connections } = await fixture(t, { early: true })
  const client = new SteerwickClient({ baseUrl, token: access.create('submit', ['runs:create']).token })
  const reader = new SteerwickClient({
    baseUrl,
    token: access.create('read', ['runs:create', 'runs:read']).token,
  })
  const body = {
    prompt: 'structured',
    outputSchema: {
      type: 'object',
      properties: { x: { type: 'string' } },
      required: ['x'],
      additionalProperties: false,
    },
  }
  const key = { idempotencyKey: 'redaction' }
  const receipt = await client.startRun(body, { waitSeconds: 1 }, key)
  assertReceipt(receipt, 'completed')
  assert.deepEqual(await client.startRun(body, {}, key), receipt)
  assert.deepEqual(await client.startRun(body, { waitSeconds: 1 }, key), receipt)
  assert.equal(connections.length, 1)
  await assert.rejects(client.getRun(receipt.id), { status: 403 })
  await assert.rejects(client.listEvents(receipt.id), { status: 403 })
  await assert.rejects(reader.getRun(receipt.id), { status: 404 })
  const direct = await client.startRunWithFiles(body, [new File(['example'], 'test.txt')], {
    waitSeconds: 1,
  })
  assertReceipt(direct, 'completed')
  const full = await reader.startRun(body, { waitSeconds: 1 }, key)
  assert.deepEqual(full.result, { x: 'synthetic' })
  assert.equal(full.output, '{"x":"synthetic"}')
  assert.deepEqual(await reader.startRun(body, {}, key), full)
})

test('a waiting create-only POST stays restricted when completion races with a duplicate', async (t) => {
  const { access, baseUrl, connections } = await fixture(t)
  const client = new SteerwickClient({ baseUrl, token: access.create('queue', ['runs:create']).token })
  const key = { idempotencyKey: 'pending' }
  const body = { prompt: 'wait' }
  const waiting = client.startRun(body, { waitSeconds: 5 }, key)
  const receipt = await client.startRun(body, {}, key)
  assertReceipt(receipt, 'running')
  connections[0].event('item/completed', { item: { type: 'plan', id: 'plan', text: 'private plan' } })
  connections[0].complete()
  const done = await waiting
  assertReceipt(done, 'completed')
  assert.equal(receipt.id, done.id)
  assert.equal(connections.length, 1)
})

test('steer, review and cancel responses also require runs:read for content', async (t) => {
  const { access, baseUrl, connections } = await fixture(t, { manualRequests: true })
  const token = access.create('operator', [
    'runs:create',
    'runs:steer',
    'runs:cancel',
    'requests:read',
    'requests:respond',
  ]).token
  const client = new SteerwickClient({ baseUrl, token })
  const receipt = await client.startRun(manual)
  assertReceipt(receipt, 'running')
  const rpc = connections[0]
  rpc.event('item/completed', { item: { id: 'reply', type: 'agentMessage', text: 'private output' } })
  request(rpc, commandMethod, { command: 'echo example' })
  const [pending] = await client.listRequests(receipt.id)
  assertReceipt(
    await client.respondToRequest(receipt.id, pending.id, { decision: 'decline' }),
    'running',
  )
  assertReceipt(await client.steerRun(receipt.id, 'change focus'), 'running')
  assertReceipt(await client.cancelRun(receipt.id), 'cancelled')
})

test('scoped tokens never cross run, stream, upload or thread boundaries', async (t) => {
  const { access, baseUrl, connections } = await fixture(t, { manualRequests: true })
  const a = access.create(
    'writer',
    scopes.filter((s) => s !== 'requests:respond'),
  )
  const b = access.create('other', scopes)
  const one = new SteerwickClient({ baseUrl, token: a.token }),
    two = new SteerwickClient({ baseUrl, token: b.token })
  const file = await one.uploadFile('a.txt', new Blob(['hello']))
  const useFile = { prompt: 'notes', attachments: [{ uploadId: file.id }] }
  const r = await one.startRun({ ...useFile, persist: true, interaction: 'manual' })
  const replies = request(connections[0], commandMethod, { command: 'echo test' })
  const pending = (await one.listRequests(r.id))[0]
  await assert.rejects(one.respondToRequest(r.id, pending.id, { decision: 'approve' }), { status: 403 })
  assert.deepEqual(await two.listRuns(), [])
  for (const denied of [
    () => two.deleteUpload(file.id),
    () => two.startRun(useFile),
    () => two.getRun(r.id),
    () => two.deleteRun(r.id),
    () => two.cancelRun(r.id),
    () => two.listEvents(r.id),
    () => two.steerRun(r.id, 'change'),
    () => two.streamEvents(r.id).next(),
    () => two.listRequests(r.id),
    () => two.respondToRequest(r.id, pending.id, { decision: 'approve' }),
  ]) {
    await assert.rejects(denied(), { status: 404 })
  }
  assert.deepEqual(replies, [])
  const events = one.streamEvents(r.id, { maxRetries: 0 })
  assert.equal((await events.next()).value.seq, 1)
  access.revoke(a.id)
  await assert.rejects(
    async () => {
      for await (const e of events) assert.notEqual(e.type, 'run.completed')
    },
    { status: 401 },
  )
  connections[0].complete()
  await assert.rejects(two.startRun({ prompt: 'again', previousRunId: r.id }), { status: 404 })
})

test('quota snapshots and saved history are partitioned by observed CLI login', async (t) => {
  const config = { accountIdentity: 'account-A', readLimits: () => limits(11) }
  const { client, runs, connections } = await fixture(t, config)
  const qa = await client.getQuota()
  const stream = client.streamQuota({ signal: AbortSignal.timeout(5000) })
  await stream.next()
  config.accountIdentity = 'account-B'
  config.readLimits = () => limits(39)
  await client.listModels()
  assert.equal((await stream.next()).done, true)
  assert.equal(runs.quota.latest, null)
  assert.deepEqual((await client.getQuotaHistory()).samples, [])
  const qb = await client.getQuota()
  assert.deepEqual((await client.getQuotaHistory()).samples, [qb])
  assert.equal(qb.fiveHour.usedPercent, 39)
  config.accountIdentity = 'account-A'
  await client.listModels()
  assert.deepEqual((await client.getQuotaHistory()).samples, [qa])
  assert.deepEqual(await client.deleteQuotaHistory(), { deleted: true })
  assert.deepEqual((await client.getQuotaHistory()).samples, [])
  assert.equal(connections.filter((c) => c.calls.some((x) => x.method === 'turn/start')).length, 0)
})

test('bounded capacity at the HTTP boundary and retry hints', async (t) => {
  const { client } = await fixture(t, { localModels })
  for (let i = 0; i < 6; i++) await client.startRun({ prompt: 'wait', provider: 'ollama' })
  await assert.rejects(client.startRun({ prompt: 'overflow' }), {
    status: 429,
    code: 'RUN_CAPACITY_EXCEEDED',
    retryAfterSeconds: 2,
  })
  assert.equal((await client.getQuota()).provider, 'openai')
  assert.equal((await client.listModels()).length, 2)
  const schema = { type: 'object', properties: { x: { type: 'string', pattern: 'unsupported' } } }
  await assert.rejects(client.startRun({ prompt: 'invalid', outputSchema: schema }), {
    status: 400,
    code: 'OUTPUT_SCHEMA_UNSUPPORTED',
  })
})

test('backend account changes and missing identity cannot expose a previous quota history', async (t) => {
  const config = { readLimits: () => ({ ...limits(20), accountId: 'first' }) }
  const { client, runs } = await fixture(t, config)
  const first = await client.getQuota()
  config.readLimits = () => ({ ...limits(30), accountId: 'second' })
  runs.quota.verifiedUntil = 0
  assert.deepEqual((await client.getQuotaHistory()).samples, [])
  const second = await client.getQuota()
  assert.notDeepEqual(first, second)
  assert.deepEqual((await client.getQuotaHistory()).samples, [second])
  config.accountIdentity = null
  await client.listModels()
  assert.equal(runs.quota.latest, null)
  await assert.rejects(client.getQuotaHistory(), { status: 403 })
  config.account = 'apiKey'
  await assert.rejects(client.getQuota(), { status: 403 })
  assert.equal(runs.quota.history.accountKey, null)
})

test('an app granted review can approve only its own pending command once', async (t) => {
  const { access, baseUrl, connections, client } = await fixture(t, { manualRequests: true })
  const { token } = access.create('reviewer', ['runs:create', 'requests:read', 'requests:respond'])
  const reviewer = new SteerwickClient({ baseUrl, token })
  const { id } = await reviewer.startRun(manual)
  const responses = request(connections[0], commandMethod, { command: 'echo example' })
  const [pending] = await reviewer.listRequests(id)
  await assert.rejects(client.listRequests(id), { status: 404 })
  await assert.rejects(reviewer.getRun(id), { status: 403 })
  await reviewer.respondToRequest(id, pending.id, { decision: 'approve' })
  await assert.rejects(reviewer.respondToRequest(id, pending.id, { decision: 'approve' }), {
    status: 409,
  })
  assert.deepEqual(responses, [{ decision: 'accept' }])
})

test('ambiguous starts stay blocked per client until key expiry, unkeyed starts are independent', async () => {
  const { Starts } = await import('../src/idempotency.js')
  let calls = 0
  const starts = new Starts({
    async create() {
      if (++calls === 1) throw Object.assign(Error('worker exited'), { statusCode: 503 })
      return { id: String(calls) }
    },
  })
  const input = { prompt: 'demo' }
  await assert.rejects(starts.create(input, 'one', 'key'), { statusCode: 503 })
  await assert.rejects(starts.create(input, 'one', 'key'), { code: 'START_UNCERTAIN' })
  assert.equal((await starts.create(input, 'two', 'key')).id, '2')
  const initial = starts.entries.values().next().value
  assert.ok(initial.expires > Date.now() + 23 * 3600_000)
  initial.expires = Date.now() - 1
  assert.equal((await starts.create(input, 'one', 'key')).id, '3')
  assert.notEqual((await starts.create(input, 'one')).id, (await starts.create(input, 'one')).id)
})

test('Python SDK exercises every operation over the shared HTTP fixture', async (t) => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const { baseUrl, connections, access } = await fixture(t, {
    localModels,
    manualRequests: true,
    syntheticApproval: true,
    readLimits: () => limits(17),
  })
  await promisify(execFile)(process.env.PYTHON ?? 'python3', ['python/tests/api_consumer.py', baseUrl], {
    env: {
      ...process.env,
      STEERWICK_TEST_SUBMIT: access.create('submit', ['runs:create', 'runs:cancel']).token,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONPATH: process.env.STEERWICK_TEST_PYTHONPATH ?? 'python',
    },
    timeout: 20000,
  })
  assert.deepEqual(connections.find((c) => c.approval).approval, [{ decision: 'decline' }])
})

test('dashboard serves local assets and can read only aggregates across app clients', async (t) => {
  const { baseUrl, access, client, connections } = await fixture(t, {
    localModels,
    manualRequests: true,
  })
  for (const route of ['/dashboard', '/dashboard/', '/dashboard/monitor.css', '/dashboard/monitor.js']) {
    const response = await fetch(baseUrl + route)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/)
    assert.doesNotMatch(await response.text(), /local-test-token|localStorage|sessionStorage|innerHTML/)
  }
  const dashboard = new SteerwickClient({
    baseUrl,
    token: access.create('activity', ['monitor:read']).token,
  })
  const quota = new SteerwickClient({ baseUrl, token: access.create('quota').token })
  await assert.rejects(quota.getMonitor(), { status: 403 })
  await assert.rejects(dashboard.getQuota(), { status: 403 })
  await assert.rejects(dashboard.listRuns(), { status: 403 })
  await assert.rejects(dashboard.startRun({ prompt: 'forbidden' }), { status: 403 })
  assert.equal((await dashboard.getMonitor()).occupied, 0)
  assert.equal(connections.length, 0)
  const run = await client.startRun(manual)
  request(connections[0], commandMethod, { command: 'sensitive-command' })
  const report = await dashboard.getMonitor()
  assert.equal(report.occupied, 1)
  assert.equal(report.providers[0].pendingRequests, 1)
  assert.ok(!JSON.stringify(report).includes(run.id))
  assert.doesNotMatch(JSON.stringify(report), /sensitive-command|threadId|turnId|output|model|clientId/)
  connections[0].event('thread/tokenUsage/updated', {
    tokenUsage: { total: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } },
  })
  connections[0].complete()
  const local = await client.startRun({ provider: 'ollama', prompt: 'local' })
  await client.cancelRun(local.id)
  const summary = await dashboard.getMonitor()
  assert.equal(summary.occupied, 0)
  assert.equal(summary.providers[0].completed, 1)
  assert.equal(summary.providers[0].totalTokens, 10)
  assert.equal(summary.providers[0].measuredTurns, 1)
  assert.equal(summary.providers[1].measuredTurns, 0)
  assert.equal(summary.providers[1].cancelled, 1)
  await client.deleteRun(run.id)
  assert.equal((await dashboard.getMonitor()).providers[0].completed, 0)
})

test('Steerwick serves branded local pages, contract and shared icon', async (t) => {
  const { baseUrl } = await fixture(t)
  for (const url of ['/dashboard', '/docs']) {
    const html = await (await fetch(baseUrl + url)).text()
    assert.match(html, /Steerwick/)
    assert.match(html, /steerwick\.svg/)
  }
  const icon = await fetch(baseUrl + '/steerwick.svg')
  assert.match(icon.headers.get('content-type'), /image\/svg\+xml/)
  assert.match(await (await fetch(baseUrl + '/docs/steerwick.css')).text(), /masthead/)
  assert.equal((await (await fetch(baseUrl + '/openapi.json')).json()).info.title, 'Steerwick')
  const sdk = await import('steerwick-client')
  assert.equal(sdk.CodexClient, sdk.SteerwickClient)
  assert.equal(sdk.CodexError, sdk.SteerwickError)
})

async function workspaceFixture(t, sandbox = 'workspace-write') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sw-grants-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const [workspace, writer, reader, drafts, outside] = [
    'default',
    'app',
    'app-other',
    'app/drafts',
    'outside',
  ].map((name) => join(dir, name))
  const workspaceRoots = [workspace, writer, reader]
  for (const name of [...workspaceRoots, drafts, outside]) mkdirSync(name)
  const server = await fixture(t, { workspace, workspaceRoots, sandbox, localModels })
  const issue = (grant, allowed = scopes) =>
    new SteerwickClient({
      baseUrl: server.baseUrl,
      token: server.access.create('example', allowed, grant).token,
    })
  return { ...server, workspace, writer, reader, drafts, outside, issue }
}

test('each credential sees its own workspace, scope and sandbox without a provider login', async (t) => {
  const { client, issue, writer, reader, workspace, connections } = await workspaceFixture(t)
  const a = issue({ workspace: writer, sandbox: 'workspace-write' })
  const b = issue({ workspace: reader })
  const policy = await a.getAccess()
  assert.deepEqual(policy, {
    owner: false,
    scopes,
    workspace: writer,
    workspaceRoots: [writer],
    sandbox: 'workspace-write',
    serverSandbox: 'workspace-write',
    manualRequests: false,
  })
  assert.equal((await client.getAccess()).owner, true)
  assert.deepEqual((await client.getAccess()).workspaceRoots, [workspace, writer, reader])
  assert.equal((await b.getAccess()).sandbox, 'read-only')
  assert.equal((await issue({}).getAccess()).workspace, workspace)
  await assert.rejects(issue({}, ['quota:read']).getAccess(), { status: 403 })
  assert.equal(connections.length, 0)
  assert.equal((await b.getSession()).workspace, reader)
  assert.equal((await b.getCapabilities()).sandbox, 'read-only')
  await b.listSkills()
  await b.listIntegrations()
  await b.listModels()
  for (const rpc of connections) {
    assert.equal(rpc.cwd, reader)
    assert.equal(rpc.mode, 'read-only')
    for (const call of rpc.calls.filter((c) => c.params?.cwds))
      assert.deepEqual(call.params.cwds, [reader])
  }
})

test('deny excess modes, unavailable roots, traversal, prefix matches and symlink escapes before launch', async (t) => {
  const { client, issue, writer, reader, workspace, outside, connections } = await workspaceFixture(t)
  const app = issue({ workspace: writer })
  const prompt = 'check'
  symlinkSync(reader, join(writer, 'escape'))
  writeFileSync(join(writer, 'file'), 'example')
  for (const path of ['escape', reader, workspace, outside, 'absent', 'file', '/']) {
    await assert.rejects(app.startRun({ prompt, workspace: path }), {
      status: 403,
      code: 'WORKSPACE_DENIED',
    })
  }
  for (const body of [
    { workspace: '../app-other' },
    { workspace: '~' },
    { workspace: ' ' },
    { workspace: 'a\0b' },
    { sandbox: 'full-access' },
  ])
    await assert.rejects(app.startRun({ prompt, ...body }), { status: 400 })
  await assert.rejects(issue({ workspace: outside }).getAccess(), { code: 'WORKSPACE_DENIED' })
  await assert.rejects(client.startRun({ prompt, workspace: outside }), { status: 403 })
  await assert.rejects(issue({}).startRun({ prompt, workspace: writer }), { status: 403 })
  await assert.rejects(app.startRun({ prompt, sandbox: 'workspace-write' }), { code: 'SANDBOX_DENIED' })
  await assert.rejects(
    app.startRunWithFiles({ prompt, sandbox: 'workspace-write' }, [new File(['hi'], 'test.txt')]),
    { code: 'SANDBOX_DENIED' },
  )
  renameSync(writer, writer + '-moved')
  symlinkSync(reader, writer)
  await assert.rejects(app.startRun({ prompt }), { status: 403 })
  assert.equal(connections.length, 0)
})

test('server read-only overrides a write grant and unconfigured app tokens default to read-only', async (t) => {
  const { issue, writer, connections } = await workspaceFixture(t, 'read-only')
  const app = issue({ workspace: writer, sandbox: 'workspace-write' })
  assert.equal((await app.getAccess()).sandbox, 'read-only')
  await assert.rejects(app.startRun({ prompt: 'test', sandbox: 'workspace-write' }), { status: 403 })
  assert.equal(connections.length, 0)
  const info = await app.startRun({ prompt: 'test' })
  assert.equal(info.sandbox, 'read-only')
  assert.equal(connections[0].mode, 'read-only')
})

for (const provider of ['openai', 'ollama'])
  test(
    provider + ' binds JSON and multipart workers, saved turns and idempotency to app policy',
    async (t) => {
      const { issue, writer, reader, drafts, connections, runs } = await workspaceFixture(t)
      const app = issue({ workspace: writer, sandbox: 'workspace-write' })
      const other = issue({ workspace: reader })
      const prompt = 'test'
      const body = { provider, prompt, persist: true, workspace: 'drafts', skills: ['demo'] }
      const opts = { idempotencyKey: 'same' }
      const first = await app.startRun(body, {}, opts)
      const worker = connections.at(-1)
      assert.equal(first.workspace, drafts)
      assert.equal(first.sandbox, 'workspace-write')
      assert.deepEqual(worker.selected, [
        { type: 'skill', name: 'demo', path: '/fixture/demo/SKILL.md' },
      ])
      assert.equal(worker.cwd, drafts)
      assert.equal(worker.mode, 'workspace-write')
      assert.equal(worker.calls.find((c) => c.method === 'thread/start').params.cwd, drafts)
      assert.deepEqual(worker.calls.find((c) => c.method === 'skills/list').params.cwds, [drafts])
      assert.equal((await app.startRun(body, {}, opts)).id, first.id)
      await assert.rejects(app.startRun({ ...body, sandbox: 'read-only' }, {}, opts), { status: 409 })
      const second = await other.startRunWithFiles({ prompt, provider, workspace: reader }, [
        new File(['hi'], 'note.txt'),
      ])
      assert.equal(second.workspace, reader)
      assert.equal(second.sandbox, 'read-only')
      assert.equal(connections.at(-1).cwd, reader)
      assert.equal(connections.at(-1).mode, 'read-only')
      await assert.rejects(other.getRun(first.id), { status: 404 })
      worker.complete()
      runs.records.delete(first.id)
      const restored = await app.getRun(first.id)
      assert.equal(restored.workspace, drafts)
      assert.equal(restored.sandbox, 'workspace-write')
      await assert.rejects(app.startRun({ prompt, previousRunId: first.id, workspace: writer }), {
        code: 'WORKSPACE_CONFLICT',
      })
      const next = await app.startRun({ prompt, previousRunId: first.id, sandbox: 'read-only' })
      assert.deepEqual(connections.at(-1).selected, [])
      assert.equal(next.workspace, drafts)
      assert.equal(next.sandbox, 'read-only')
      assert.equal(connections.at(-1).mode, 'read-only')
      assert.equal(connections.at(-1).calls.find((c) => c.method === 'thread/resume').params.cwd, drafts)
      connections.at(-1).complete()
      await assert.rejects(
        app.startRun({ prompt, previousRunId: next.id, sandbox: 'workspace-write' }),
        { code: 'SANDBOX_DENIED' },
      )
      const last = await app.startRun({ prompt, previousRunId: next.id })
      assert.equal(last.sandbox, 'read-only')
      assert.equal(last.workspace, drafts)
    },
  )

// Exercise the public HTTP contract independently of either SDK.
const responseSchemas = new Ajv2020({ strict: false, validateFormats: false })
responseSchemas.addSchema({ components: contract.components }, 'responses')
function chatHttp(baseUrl, token) {
  return async function call(method, path, status, body, key) {
    const headers = { authorization: 'Bearer ' + token }
    if (key) headers['Idempotency-Key'] = key
    if (body && !(body instanceof FormData)) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(body)
    }
    const response = await fetch(baseUrl + '/v1/conversations' + path, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    })
    const result = await response.json()
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(result))
    const route = '/v1/conversations' + path.split('?')[0].replace(/^\/[^/]+/, '/{id}')
    const { responses } = contract.paths[route][method.toLowerCase()]
    const schema = (responses[status] ?? responses.default).content['application/json'].schema
    const valid = responseSchemas.validate('responses' + schema.$ref, result)
    assert.ok(valid, route + ': ' + responseSchemas.errorsText())
    return result
  }
}

for (const provider of ['openai', 'ollama']) {
  test('Conversations Swagger examples start and resume one ' + provider + ' thread', async (t) => {
    const { baseUrl, access, connections } = await fixture(t, { localModels, early: true })
    const { token } = access.create('chat', scopes)
    const call = chatHttp(baseUrl, token)
    const spec = JSON.parse(readFileSync('openapi.json', 'utf8'))
    const examples = (path) =>
      spec.paths['/v1/conversations' + path].post.requestBody.content['application/json'].examples
    const create = examples('')[provider].value
    const { id, state, revision } = await call('POST', '', 201, create, 'create')
    assert.equal(state, 'empty')
    assert.equal(revision, 1)
    assert.equal((await call('POST', '', 201, create, 'create')).id, id)
    assert.equal(connections.length, 0)
    const chat = '/' + id
    const send = chat + '/messages?waitSeconds=2'
    const prompts = examples('/{id}/messages')
    const first = await call('POST', send, 200, prompts.design.value, 'first')
    const second = await call('POST', send, 200, prompts.schema.value, 'second')
    assert.equal(first.run.ordinal, 1)
    assert.equal(second.run.ordinal, 2)
    assert.equal(second.run.previousRunId, first.runId)
    assert.equal(second.run.conversationId, id)
    assert.equal(second.status, 'completed')
    assert.equal(second.run.provider, provider)
    assert.equal(second.run.threadId, first.run.threadId)
    assert.equal((await call('GET', chat, 200)).latestRunId, second.runId)
    const calls = connections.flatMap((rpc) => rpc.calls)
    assert.deepEqual(
      calls.filter((c) => c.method.startsWith('thread/')).map((c) => c.method),
      ['thread/start', 'thread/resume'],
    )
    const lastPrompt = calls.filter((c) => c.method === 'turn/start').at(-1).params.input
    assert.equal(lastPrompt.length, 1)
    assert.equal(lastPrompt[0].text, prompts.schema.value.prompt)
    if (provider === 'ollama') assert.ok(!calls.some((c) => c.method.startsWith('account/')))
  })
}

test('conversation grants are cumulative and sender-only retries cannot disclose output', async (t) => {
  const { baseUrl, access, connections } = await fixture(t, { early: true })
  const app = (...grants) => chatHttp(baseUrl, access.create('test', grants).token)
  const sendOnly = app('conversations:write', 'runs:create')
  const newChat = { persist: true, historyMode: 'transcript' }
  const id = '/' + (await sendOnly('POST', '', 201, newChat)).id
  const messages = id + '/messages'
  const body = {
    prompt: 'protected',
    outputSchema: {
      type: 'object',
      properties: { x: { type: 'string' } },
      required: ['x'],
      additionalProperties: false,
    },
  }
  const result = await sendOnly('POST', messages + '?waitSeconds=2', 200, body, 'one')
  assertReceipt(result.run, 'completed')
  assert.doesNotMatch(JSON.stringify(result), /synthetic|protected|threadId|result|output/)
  assert.deepEqual(await sendOnly('POST', messages + '?waitSeconds=2', 200, body, 'one'), result)
  assert.equal(
    connections.flatMap((rpc) => rpc.calls).filter((c) => c.method === 'turn/start').length,
    1,
  )
  await sendOnly('GET', id, 403)
  for (const grant of ['runs:create', 'conversations:write'])
    await app(grant)('POST', messages, 403, body)
  for (const grant of ['runs:read', 'conversations:read']) {
    await app(grant)('GET', messages, 403)
    await app(grant)('GET', id + '/stream?runId=' + result.runId, 403)
  }
  for (const grant of ['runs:steer', 'conversations:read'])
    await app(grant)('POST', id + '/steer', 403, { expectedRunId: result.runId, message: 'ignore' })
  for (const grant of ['runs:delete', 'conversations:delete'])
    await app(grant)('DELETE', id + '?expectedRevision=1', 403)
  const other = app(...scopes)
  assert.deepEqual((await other('GET', '', 200)).conversations, [])
  for (const path of [id, messages, id + '/stream?runId=' + result.runId]) await other('GET', path, 404)
  await other('POST', messages, 404, body)
  await other('POST', id + '/steer', 404, { expectedRunId: result.runId, message: 'ignore' })
  await other('DELETE', id + '?expectedRevision=1', 404)
})

test('conversation JSON and multipart share strict validation and content-aware retry keys', async (t) => {
  const { baseUrl, access, connections } = await fixture(t, {
    localModels,
    early: true,
    autoSkills: true,
  })
  const { token } = access.create('chat', scopes)
  const call = chatHttp(baseUrl, token)
  for (const invalid of [
    {},
    { persist: false },
    { persist: 'true' },
    { persist: true, title: ' ' },
    { persist: true, threadId: 'external' },
  ])
    await call('POST', '', 400, invalid)
  const chat =
    '/' +
    (
      await call('POST', '', 201, {
        persist: true,
        provider: 'ollama',
        contextWindow: 32768,
        historyMode: 'transcript',
      })
    ).id
  const send = chat + '/messages?waitSeconds=2'
  function parts(options, text = 'secret upload') {
    const form = new FormData()
    form.append('prompt', 'Summarize the attachments')
    form.append('files', new File([text], 'attachment.md'))
    form.append('files', new File(['other upload'], 'second.txt'))
    form.append('options', JSON.stringify(options))
    return form
  }
  for (const field of ['provider', 'persist', 'previousRunId', 'threadId', 'workspace', 'owner']) {
    await call('POST', send, 400, { prompt: 'bad', [field]: 'injected' })
    await call('POST', send, 400, parts({ [field]: 'injected' }))
  }
  assert.equal(connections.length, 0)
  const options = { expectedRevision: 1, contextWindow: 8192, skills: ['demo'] }
  const result = await call('POST', send, 200, parts(options), 'upload')
  assert.equal(result.run.contextWindow, 8192)
  const input = connections[0].calls.find((c) => c.method === 'turn/start').params.input
  assert.equal(input[1].type, 'skill')
  assert.deepEqual(connections[0].selected, [input[1]])
  assert.match(input[2].text, /secret upload/)
  assert.match(input[3].text, /other upload/)
  assert.equal((await call('POST', send, 200, parts(options), 'upload')).runId, result.runId)
  await call('POST', send, 409, parts(options, 'changed'), 'upload')
  assert.equal(connections.length, 1)
  const next = await call('POST', send, 200, { prompt: 'Follow up' })
  assert.equal(next.run.contextWindow, 32768)
  assert.deepEqual(connections.at(-1).selected, [
    { type: 'implicitSkill', name: 'demo', path: '/fixture/demo/SKILL.md' },
  ])
  await call('POST', send, 200, { prompt: 'Skip external skills', skills: [] })
  assert.deepEqual(connections.at(-1).selected, [])
  await call('POST', send, 200, { prompt: 'Use the skill again', skills: ['demo'] })
  assert.deepEqual(connections.at(-1).selected, [input[1]])
  const page = await call('GET', chat + '/messages', 200)
  assert.doesNotMatch(JSON.stringify(page), /secret upload|other upload|attachment\.md/)
})

test('conversation streaming stays pinned, both steering paths share one transcript and approvals stay private', async (t) => {
  const { baseUrl, access, connections } = await fixture(t, { localModels, manualRequests: true })
  const { token } = access.create('chat', scopes)
  const call = chatHttp(baseUrl, token)
  const client = new SteerwickClient({ baseUrl, token })
  const chat =
    '/' +
    (await call('POST', '', 201, { persist: true, provider: 'ollama', historyMode: 'transcript' })).id
  const { runId, messageId } = await call('POST', chat + '/messages', 202, manual)
  const rpc = connections[0]
  const stream = await fetch(
    baseUrl + '/v1/conversations' + chat + '/stream?runId=' + runId + '&after=0',
    {
      headers: { authorization: 'Bearer ' + token, 'Last-Event-ID': '1' },
      signal: AbortSignal.timeout(5000),
    },
  )
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const decision = request(rpc, commandMethod, { command: 'echo private-command' })
  const steer = await call('POST', chat + '/steer', 200, {
    expectedRunId: runId,
    message: 'add indexes',
  })
  assert.equal(steer.runId, runId)
  assert.equal((await call('GET', chat, 200)).pendingRequests, 1)
  assert.deepEqual(decision, [])
  const [pending] = await client.listRequests(runId)
  await client.respondToRequest(runId, pending.id, { decision: 'decline' })
  rpc.event('item/completed', {
    item: {
      id: 'qa',
      type: 'agentMessage',
      delivery: 'async',
      questions: [{ title: 'private-question', options: ['private-answer'] }],
      text: 'private-question',
    },
  })
  const [question] = await client.listRequests(runId)
  await client.respondToRequest(runId, question.id, {
    decision: 'answer',
    answers: { q1: 'private-answer' },
  })
  await client.steerRun(runId, 'local only')
  rpc.event('item/agentMessage/delta', { itemId: 'reply', delta: 'provisional' })
  rpc.event('item/completed', { item: { id: 'reply', type: 'agentMessage', text: 'done' } })
  rpc.complete()
  const events = (await stream.text())
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  assert.equal(events[0].seq, 2)
  assert.equal(events.at(-1).type, 'run.completed')
  assert.ok(events.every((event) => event.runId === runId))
  assert.ok(events.some((event) => event.text === 'provisional'))
  const page = await call('GET', chat + '/messages', 200)
  assert.doesNotMatch(JSON.stringify(page), /provisional|private-/)
  assert.equal(page.messages[0].id, messageId)
  assert.equal(page.messages[1].id, steer.messageId)
  assert.deepEqual(
    page.messages.map((m) => [m.kind, m.text]),
    [
      ['prompt', 'test'],
      ['steer', 'add indexes'],
      ['steer', 'local only'],
      ['reply', 'done'],
    ],
  )
  await assert.rejects(client.startRun({ prompt: 'skip', previousRunId: runId }), {
    status: 409,
    code: 'CONVERSATION_MANAGED',
  })
  await assert.rejects(client.deleteRun(runId), { status: 409 })
  await call('POST', chat + '/messages', 202, { prompt: 'next' })
  const stale = await call('POST', chat + '/steer', 409, { expectedRunId: runId, message: 'late' })
  assert.equal(stale.code, 'STALE_RUN')
  assert.ok(!connections.at(-1).calls.some((c) => c.method === 'turn/steer'))
  connections.at(-1).complete()
})

test('conversation revisions, scoped pages, transcript purge and linked log removal', async (t) => {
  const { baseUrl, access, logs } = await fixture(t, { localModels, early: true })
  const { token } = access.create('chat', scopes)
  const call = chatHttp(baseUrl, token)
  const options = { persist: true, provider: 'ollama', historyMode: 'transcript', contextWindow: 8192 }
  const chat = '/' + (await call('POST', '', 201, options, 'create')).id
  const other = '/' + (await call('POST', '', 201, { persist: true })).id
  const page = await call('GET', '?limit=1', 200)
  assert.ok(page.nextCursor)
  const rest = await call('GET', '?cursor=' + page.nextCursor, 200)
  assert.equal(rest.nextCursor, null)
  assert.notEqual(rest.conversations[0].id, page.conversations[0].id)
  await call('GET', '?provider=ollama&cursor=' + page.nextCursor, 400)
  assert.equal((await call('GET', '?provider=ollama', 200)).conversations.length, 1)
  const messages = chat + '/messages'
  const ids = []
  for (const prompt of ['one', 'two', 'three']) {
    const { runId } = await call('POST', messages + '?waitSeconds=2', 200, { prompt }, prompt)
    ids.push(runId)
  }
  const last = await call('GET', messages + '?limit=2', 200)
  assert.deepEqual(
    last.messages.map((m) => m.text),
    ['two', 'three'],
  )
  const older = await call('GET', messages + '?older=' + last.olderCursor, 200)
  assert.deepEqual(
    older.messages.map((m) => m.text),
    ['one'],
  )
  const newer = await call('GET', messages + '?newer=' + older.newerCursor, 200)
  assert.deepEqual(newer.messages, last.messages)
  await call('GET', messages + '?older=' + last.olderCursor + '&newer=' + older.newerCursor, 400)
  await call('GET', other + '/messages?older=' + last.olderCursor, 400)
  await call('PATCH', chat, 400, { title: 'missing revision' })
  await call('PATCH', chat, 409, { expectedRevision: 1, title: 'stale' })
  await call('POST', messages, 409, { prompt: 'stale', expectedRevision: 1 })
  await call('DELETE', chat, 400)
  await call('DELETE', chat + '?expectedRevision=1', 409)
  const before = await call('GET', chat, 200)
  const after = await call('PATCH', chat, 200, {
    expectedRevision: before.revision,
    historyMode: 'metadata',
    title: 'Renamed',
    contextWindow: null,
  })
  assert.equal(after.title, 'Renamed')
  assert.equal(after.expiresAt, before.expiresAt)
  assert.equal(after.contextWindow, undefined)
  const purge = await call('GET', messages, 200)
  assert.equal(purge.messages.length, 3)
  assert.ok(purge.messages.every((m) => !m.contentAvailable && !('text' in m)))
  const enabled = await call('PATCH', chat, 200, {
    expectedRevision: after.revision,
    historyMode: 'transcript',
  })
  assert.deepEqual((await call('GET', messages, 200)).messages, purge.messages)
  const deleted = await call(
    'DELETE',
    chat + '?expectedRevision=' + enabled.revision + '&deleteLogs=true',
    200,
  )
  assert.equal(deleted.logsDeleted, 3)
  assert.equal(deleted.runsDeleted, 3)
  assert.equal(deleted.logFailures, 0)
  for (const id of ids) assert.throws(() => readFileSync(join(logs, id + '.jsonl')), { code: 'ENOENT' })
  await call('GET', chat, 404)
  await call('POST', '', 410, options, 'create')
  await call('POST', messages, 410, { prompt: 'one' }, 'one')
})

test('conversation transcript policy denies opt-in at creation and update while metadata remains usable', async (t) => {
  const { baseUrl, access } = await fixture(t, { localModels, early: true, transcripts: false })
  const { token } = access.create('chat', scopes)
  const client = new SteerwickClient({ baseUrl, token })
  const features = (await client.getCapabilities()).features
  assert.equal(features.conversations, true)
  assert.equal(features.transcripts, false)
  const call = chatHttp(baseUrl, token)
  const create = { persist: true, provider: 'ollama' }
  await call('POST', '', 403, { ...create, historyMode: 'transcript' })
  const chat = '/' + (await call('POST', '', 201, create)).id
  await call('PATCH', chat, 403, { expectedRevision: 1, historyMode: 'transcript' })
  await call('POST', chat + '/messages?waitSeconds=2', 200, { prompt: 'private-prompt' })
  const page = await call('GET', chat + '/messages', 200)
  assert.equal(page.messages[0].contentAvailable, false)
  assert.doesNotMatch(JSON.stringify(page), /private-prompt/)
})

test('changed OpenAI login blocks managed message and run content but permits local deletion', async (t) => {
  const config = { accountIdentity: 'first-account' }
  const { baseUrl, access, connections } = await fixture(t, config)
  const { token } = access.create('chat', scopes)
  const client = new SteerwickClient({ baseUrl, token })
  const call = chatHttp(baseUrl, token)
  const chat = '/' + (await call('POST', '', 201, { persist: true, historyMode: 'transcript' })).id
  const body = { prompt: 'sensitive prompt' }
  const { runId } = await call('POST', chat + '/messages', 202, body, 'initial')
  const rpc = connections[0]
  rpc.event('item/agentMessage/delta', { itemId: 'reply', delta: 'sensitive answer' })
  rpc.event('item/completed', { item: { id: 'reply', type: 'agentMessage', text: 'sensitive answer' } })
  rpc.complete()
  assert.equal((await client.getRun(runId)).output, 'sensitive answer')
  const { revision } = await call('GET', chat, 200)
  config.accountIdentity = 'changed-account'
  for (const read of [
    () => client.getRun(runId),
    () => client.listEvents(runId),
    () => client.streamEvents(runId, { maxRetries: 0 }).next(),
  ])
    await assert.rejects(read(), { status: 403, code: 'ACCOUNT_CHANGED' })
  assert.doesNotMatch(JSON.stringify(await client.listRuns()), /sensitive/)
  await call('GET', chat + '/messages', 403)
  await call('GET', chat + '/stream?runId=' + runId, 403)
  await call('POST', chat + '/messages', 403, body, 'initial')
  await call('POST', chat + '/messages', 403, { prompt: 'continue' })
  await call('DELETE', chat + '?expectedRevision=' + revision, 200)
  await assert.rejects(client.getRun(runId), { status: 404 })
})

test('opt-in browser CORS permits preflights and scoped API requests only', async (t) => {
  const origin = 'http://localhost:8000'
  for (const corsOrigins of ['*', origin]) {
    const { baseUrl, access } = await fixture(t, { corsOrigins })
    const expected = corsOrigins
    const url = baseUrl + '/v1/access'
    const headers = {
      origin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'Authorization, Content-Type, Idempotency-Key',
    }
    const pre = await fetch(baseUrl + '/v1/runs', { method: 'OPTIONS', headers })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), expected)
    assert.equal(pre.headers.get('access-control-allow-credentials'), null)
    assert.equal(
      (
        await fetch(url, {
          method: 'OPTIONS',
          headers: { ...headers, 'access-control-request-headers': 'x-secret' },
        })
      ).status,
      403,
    )
    assert.equal((await fetch(url, { headers: { origin } })).status, 401)
    assert.equal(
      (await fetch(url, { headers: { origin, authorization: 'Bearer local-test-token' } })).status,
      403,
    )
    const app = access.create('browser', ['discovery:read'])
    const res = await fetch(url, { headers: { origin, authorization: 'Bearer ' + app.token } })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), expected)
    assert.equal((await fetch(baseUrl + '/dashboard', { headers: { origin } })).status, 403)
    assert.equal(
      (await fetch(baseUrl + '/openapi.json', { headers: { origin: 'https://other.invalid' } })).status,
      corsOrigins === '*' ? 200 : 403,
    )
  }
})

test('approved web access is isolated per turn for OpenAI and Ollama', async (t) => {
  const disabled = await fixture(t, { early: true })
  assert.equal((await disabled.client.getCapabilities()).features.approvedWeb, false)
  await assert.rejects(disabled.client.startRun({ prompt: 'x', webSearch: 'approved' }), { status: 403 })
  const web = { allow: ['news.google.com'], block: [] }
  const { client, connections } = await fixture(t, {
    web,
    early: true,
    localModels,
    manualRequests: true,
  })
  assert.equal((await client.getCapabilities()).features.approvedWeb, true)
  for (const provider of ['openai', 'ollama']) {
    const options = { provider, prompt: 'news', webSearch: 'approved' }
    for (const extra of [{ interaction: 'manual' }, { mentions: ['app'] }])
      await assert.rejects(client.startRun({ ...options, ...extra }), { status: 400 })
    await client.startRun(options)
    const rpc = connections.at(-1)
    assert.deepEqual(rpc.turnWeb, web)
    assert.equal(rpc.calls.find((c) => c.method === 'thread/start').params.config.web_search, 'disabled')
    assert.match(rpc.calls.find((c) => c.method === 'turn/start').params.input[0].text, /steerwick_web/)
    await client.startRun({ provider, prompt: 'ordinary' })
    assert.equal(connections.at(-1).turnWeb, null)
  }
})

for (const provider of ['ollama', 'openai'])
  test('remember web per conversation, allow one-turn opt out and revoke: ' + provider, async (t) => {
    const web = { allow: ['news.google.com'], block: [] }
    const { client, connections } = await fixture(t, { web, early: true, localModels })
    const chat = await client.createConversation({ provider, persist: true })
    assert.equal(chat.info.approvedWeb, false)
    const saved = await chat.update({ approvedWeb: true })
    const reopened = await client.getConversation(chat.id)
    assert.equal(reopened.info.approvedWeb, true)
    await assert.rejects(
      client.updateConversation(chat.id, { expectedRevision: saved.revision - 1, approvedWeb: false }),
      { status: 409 },
    )
    const first = await reopened.send('search the web')
    assert.equal(first.webSearch, 'approved')
    assert.ok(connections.some((c) => c.turnWeb === web))
    assert.equal(
      (await reopened.send({ prompt: 'no lookup', webSearch: 'disabled' })).webSearch,
      'disabled',
    )
    assert.equal((await reopened.send('more news')).webSearch, 'approved')
    await reopened.update({ approvedWeb: false })
    assert.equal(
      (await reopened.send('hello')).webSearch,
      provider === 'ollama' ? 'disabled' : 'default',
    )
    assert.equal((await client.createConversation({ provider, persist: true })).info.approvedWeb, false)
  })
test('web consent cannot override server policy, and activity excludes all raw MCP payloads', async (t) => {
  const off = await fixture(t)
  await assert.rejects(off.client.createConversation({ persist: true, approvedWeb: true }), {
    status: 403,
  })
  const { client, connections, logs } = await fixture(t, {
    web: { allow: ['news.google.com'], block: [] },
    localModels,
  })
  const chat = await client.createConversation({ persist: true, provider: 'ollama', approvedWeb: true })
  const { runId } = await chat.startMessage('search the web')
  const rpc = connections.at(-1)
  const attempt = { source: 'news', matches: 2, status: 'matched' }
  const item = {
    id: 'one',
    type: 'mcpToolCall',
    server: 'steerwick_web',
    tool: 'search',
    arguments: { source: 'news', query: 'SECRET_QUERY' },
  }
  rpc.event('item/started', { item })
  rpc.event('item/completed', {
    item: {
      ...item,
      status: 'completed',
      result: {
        content: [{ text: 'SECRET_BODY' }],
        structuredContent: {
          results: [
            {
              title: 'SECRET_TITLE',
              link: 'https://example.org/SECRET_LINK',
              description: 'SECRET_SNIPPET',
            },
          ],
          guidance: 'SECRET_GUIDANCE',
          attempts: [
            { ...attempt, leak: 'SECRET_METADATA' },
            { source: 'SECRET_ENGINE', status: 'empty', matches: 0 },
          ],
        },
      },
    },
  })
  rpc.complete()
  const run = await client.getRun(runId)
  assert.deepEqual(run.webTools, [
    { tool: 'steerwick_web.search', source: 'news', status: 'completed', attempts: [attempt] },
  ])
  const events = (await client.listEvents(runId)).events
  assert.equal(events.find((e) => e.webTool).webTool.status, 'started')
  assert.doesNotMatch(
    JSON.stringify([events, run]) + readFileSync(join(logs, runId + '.jsonl'), 'utf8'),
    /SECRET_/,
  )
})

test('inspection is separate, owner scoped, bounded, retained only with consent and purged on revocation', async (t) => {
  const { client, connections, runs, logs, access, baseUrl } = await fixture(t, {
    localModels,
    web: { allow: ['news.google.com'], block: [] },
  })
  assert.equal((await client.getCapabilities()).features.runActivity, true)
  const chat = await client.createConversation({
    persist: true,
    provider: 'ollama',
    inspectTools: true,
    approvedWeb: true,
    historyMode: 'transcript',
  })
  const { runId } = await chat.startMessage('test')
  const rpc = connections.at(-1)
  const command = {
    id: 'one',
    type: 'commandExecution',
    cwd: logs,
    command: 'echo PRIVATE_COMMAND --token hide_me',
  }
  rpc.event('item/started', { item: command })
  const live = await client.getRunActivity(runId)
  assert.equal(live.retention, 'memory')
  assert.match(live.calls[0].command, /PRIVATE_COMMAND/)
  rpc.event('item/commandExecution/outputDelta', {
    itemId: 'one',
    delta: 'PRIVATE_OUTPUT Bearer test_credential',
  })
  rpc.event('item/completed', { item: { ...command, status: 'completed', exitCode: 0 } })
  rpc.event('item/completed', {
    item: {
      id: 'two',
      type: 'mcpToolCall',
      server: 'demo',
      tool: 'tool',
      arguments: { password: 'secretValue', test: 'PRIVATE_ARG' },
      result: { content: [{ type: 'text', text: 'PRIVATE_RESULT' }] },
    },
  })
  rpc.event('item/completed', {
    item: {
      id: 'three',
      type: 'mcpToolCall',
      server: 'steerwick_web',
      tool: 'search',
      arguments: { query: 'PRIVATE_SEARCH' },
      result: {
        structuredContent: {
          source: 'news',
          results: [
            {
              title: 'PRIVATE_TITLE',
              link: 'https://example.org/path',
              description: 'PRIVATE_SNIPPET',
              source: 'Publisher',
            },
            { title: 'unsafe', link: 'javascript:alert(1)' },
            { title: 'credentials', link: 'https://user:pass@example.com' },
          ],
        },
      },
    },
  })
  rpc.complete()
  const trace = await client.getRunActivity(runId)
  assert.equal(trace.retention, 'transcript')
  assert.equal(trace.calls.length, 3)
  assert.equal(trace.calls[0].exitCode, 0)
  assert.match(trace.calls[0].output, /PRIVATE_OUTPUT/)
  assert.equal(trace.calls[1].name, 'demo.tool')
  assert.match(trace.calls[1].arguments, /PRIVATE_ARG/)
  assert.match(trace.calls[1].output, /PRIVATE_RESULT/)
  assert.equal(trace.calls[2].sources.length, 1)
  assert.equal(trace.calls[2].sources[0].description, 'PRIVATE_SNIPPET')
  assert.doesNotMatch(JSON.stringify(trace), /hide_me|test_credential|secretValue/)
  const general =
    JSON.stringify([
      await client.listRuns(),
      await client.getRun(runId),
      await client.listEvents(runId),
    ]) + readFileSync(join(logs, runId + '.jsonl'), 'utf8')
  assert.doesNotMatch(general, /PRIVATE_/)
  const scoped = new SteerwickClient({
    baseUrl,
    token: access.create('reader', ['runs:read', 'conversations:read']).token,
  })
  await assert.rejects(scoped.getRunActivity(runId), { status: 404 })
  const restricted = new SteerwickClient({
    baseUrl,
    token: access.create('limited', ['runs:read']).token,
  })
  await assert.rejects(restricted.getRunActivity(runId), { status: 403 })
  runs.records.delete(runId)
  assert.deepEqual(await client.getRunActivity(runId), trace)
  await (await client.getConversation(chat.id)).update({ inspectTools: false })
  assert.equal((await client.getRunActivity(runId)).retention, 'unavailable')
  assert.equal(runs.history.db.prepare('SELECT count(*) as n FROM chat_activity').get().n, 0)
})
test('default search evidence is in memory without command capture, including with transcript history', async (t) => {
  const { client, runs, connections } = await fixture(t, {
    localModels,
    web: { allow: ['news.google.com'], block: [] },
  })
  const chat = await client.createConversation({
    persist: true,
    provider: 'ollama',
    historyMode: 'transcript',
    approvedWeb: true,
  })
  const { runId } = await chat.startMessage('search')
  const rpc = connections.at(-1)
  rpc.event('item/completed', {
    item: { id: 'one', type: 'commandExecution', command: 'PRIVATE_COMMAND' },
  })
  rpc.event('item/completed', {
    item: {
      id: 'two',
      type: 'mcpToolCall',
      server: 'steerwick_web',
      tool: 'search',
      arguments: { query: 'PRIVATE_QUERY' },
      result: {
        structuredContent: { source: 'news', results: [{ title: 'News', link: 'https://example.org' }] },
      },
    },
  })
  rpc.complete()
  const data = await client.getRunActivity(runId)
  assert.equal(data.retention, 'memory')
  assert.equal(data.calls.length, 1)
  assert.equal(data.calls[0].sources[0].title, 'News')
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_/)
  runs.records.delete(runId)
  assert.equal((await client.getRunActivity(runId)).retention, 'unavailable')
})

test('inspection evicts oversized data, excludes reasoning, and cannot be restored after switching history off', async (t) => {
  const { client, connections, runs } = await fixture(t, { localModels })
  const chat = await client.createConversation({
    persist: true,
    provider: 'ollama',
    inspectTools: true,
    historyMode: 'transcript',
  })
  const { runId } = await chat.startMessage('test')
  const rpc = connections.at(-1)
  for (let i = 0; i < 70; i++)
    rpc.event('item/completed', {
      item: {
        id: String(i),
        type: 'commandExecution',
        command: 'printf ' + i,
        aggregatedOutput: 'x'.repeat(9000),
      },
    })
  rpc.event('item/completed', { item: { id: 'opaque', type: 'reasoning', text: 'PRIVATE_REASONING' } })
  rpc.complete()
  const result = await client.getRunActivity(runId)
  assert.equal(result.truncated, true)
  assert.equal(result.finished, true)
  assert.equal(result.sandbox, 'read-only')
  assert.ok(Buffer.byteLength(JSON.stringify(result.calls)) <= 128 * 1024)
  assert.match(result.calls.at(-1).output, /truncated/)
  assert.equal(result.calls.at(-1).command, 'printf 69')
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_REASONING/)
  const reopened = await client.getConversation(chat.id)
  await reopened.update({ historyMode: 'metadata' })
  assert.equal((await client.getRunActivity(runId)).retention, 'unavailable')
  await reopened.update({ historyMode: 'transcript' })
  assert.equal((await client.getRunActivity(runId)).retention, 'unavailable')
  assert.equal(runs.history.db.prepare('SELECT count(*) as n FROM chat_activity').get().n, 0)
})
