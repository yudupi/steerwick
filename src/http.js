import { scopes } from './access.js'
import { monitor } from './monitor.js'
import { Starts } from './idempotency.js'
import { defaultCode } from './problem.js'
import { capabilities } from './capabilities.js'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import { maxBytes } from './inputs.js'
import Fastify from 'fastify'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import swagger from 'swagger-ui-dist'
import spec from '../openapi.json' with { type: 'json' }
import { Problem } from './codex.js'

const docs = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Steerwick · Swagger UI</title><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/steerwick.svg">
<link rel="stylesheet" href="/docs/swagger-ui.css">
<link rel="stylesheet" href="/docs/steerwick.css"></head>
<body><header class="masthead"><nav aria-label="Steerwick">
<strong><img src="/steerwick.svg" width="36" height="36" alt="">Steerwick</strong>
<a href="/openapi.json">OpenAPI JSON</a><a href="/dashboard">Dashboard ↗</a>
</nav></header><div id="swagger-ui"></div>
<script src="/docs/swagger-ui-bundle.js"></script><script src="/docs/init.js"></script></body></html>`

// Normalize before Fastify validates the same Start schema used for JSON.
async function multipartRun(req) {
  const fields = new Map()
  const files = []
  let total = 0
  const limits = { files: 10, fields: 2, parts: 13, fileSize: maxBytes + 1, fieldSize: 1024 * 1024 }
  for await (const part of req.parts({ limits })) {
    const key = part.fieldname
    if (part.type === 'file') {
      if (key !== 'files' || !part.filename) throw new Problem(400, 'Use files with a filename.')
      const bytes = await part.toBuffer()
      total += bytes.length
      if (total > maxBytes) throw new Problem(413, 'Combined files exceed 8 MiB.')
      if (!bytes.length) throw new Problem(400, 'Empty file.')
      files.push({ name: part.filename, base64: bytes.toString('base64') })
    } else {
      if (part.valueTruncated) throw new Problem(413, 'Form field exceeds 1 MiB.')
      if (!['prompt', 'options'].includes(key) || fields.has(key))
        throw new Problem(400, 'Send prompt once and run settings in one options field.')
      fields.set(key, part.value)
    }
  }
  if (!files.length) throw new Problem(400, 'Attach at least one file in files.')
  let options = fields.get('options')
  if (!fields.has('options') || options === '') options = {}
  if (typeof options === 'string') {
    try {
      options = JSON.parse(options)
    } catch {
      throw new Problem(400, 'Expected a JSON object in options.')
    }
  }
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.hasOwn(options, 'prompt')
  )
    throw new Problem(400, 'Use a JSON object for options and a separate prompt field.')
  if (Object.hasOwn(options, 'attachments') && !Array.isArray(options.attachments))
    throw new Problem(400, 'Expected an attachments array.')
  return {
    ...options,
    prompt: fields.get('prompt'),
    attachments: [...(options.attachments ?? []), ...files],
  }
}

function openStream(reply, cleanup) {
  const res = reply.raw
  const active = reply.request.clientActive
  if (active && !active()) throw new Problem(401, 'Client token revoked.')
  reply.hijack()
  res.writeHead(200, {
    ...reply.getHeaders(),
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  })
  res.write(': connected\n\n')
  const write = (text) => {
    if (res.destroyed || res.writableEnded) return
    if (active && !active()) return res.end()
    if (res.writableLength > 1024 * 1024) return res.destroy()
    res.write(text)
  }
  const revoke =
    active &&
    setInterval(() => {
      if (!active()) res.end()
    }, 1000)
  const timer = setInterval(() => write(': keepalive\n\n'), 15000)
  res.once('close', () => {
    clearInterval(timer)
    clearInterval(revoke)
    cleanup()
  })
  return write
}

async function quotaStream(monitor, reply) {
  // Keep initial authentication and upstream failures as ordinary HTTP errors.
  const quota = await monitor.get()
  if (reply.raw.destroyed || monitor.closed) return reply
  const write = openStream(reply, () => unsubscribe())
  const send = (event) => {
    if (!event) return reply.raw.end()
    write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
  }
  const unsubscribe = monitor.subscribe(send)
  send({ type: 'quota.snapshot', quota })
  return reply
}

function stream(run, request, reply) {
  const cursor = Number(request.headers['last-event-id'] ?? request.query.after ?? 0)
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Problem(400, 'Invalid event cursor.')
  const backlog = run.after(cursor)
  const res = reply.raw
  const write = openStream(reply, () => run.listeners.delete(send))
  const send = (event) => {
    write('id: ' + event.seq + '\ndata: ' + JSON.stringify(event) + '\n\n')
    if (event.type.startsWith('run.') && run.info.finishedAt) res.end()
  }
  for (const event of backlog) write('id: ' + event.seq + '\ndata: ' + JSON.stringify(event) + '\n\n')
  if (run.info.finishedAt) res.end()
  else run.listeners.add(send)
  return reply
}

// Apply the grant after the operation settles, including waits and idempotent
// replays. Never delete fields from the shared run or pass a live object as a receipt.
function runResponse(principal, info) {
  if (principal === 'owner' || principal.scopes.includes('runs:read')) return info
  const { id, provider, status, startedAt, finishedAt } = info
  return { id, provider, status, startedAt, finishedAt }
}

export function build({ runs, token, instance, access, corsOrigins = '' }) {
  const origins = corsOrigins
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const wildcard = origins.includes('*')
  if (wildcard && origins.length > 1) throw Error('Use * alone for STEERWICK_CORS_ORIGINS.')
  for (const origin of origins) {
    if (origin === '*') continue
    const url = new URL(origin)
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin)
      throw Error('Expected exact HTTP(S) origins without paths in STEERWICK_CORS_ORIGINS.')
  }
  const app = Fastify({
    // Close idle replacement sockets left by clients cancelling a long-lived stream.
    forceCloseConnections: true,
    bodyLimit: 12 * 1024 * 1024,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  })
  app.addHook('preClose', async () => runs.quota.close())
  app.register(multipart, { limits: { files: 1, fields: 0, parts: 2, fileSize: maxBytes } })
  // One shared bucket bounds work even when callers rotate tokens or forwarded addresses.
  // Use the hook explicitly here so it runs before the token file lookup and body parsing.
  app.register(rateLimit, {
    global: false,
    max: 60,
    timeWindow: 1000,
    keyGenerator: () => 'loopback',
    errorResponseBuilder: (_, { ttl }) =>
      new Problem(
        429,
        'Too many API requests.',
        'REQUEST_RATE_LIMITED',
        Math.max(1, Math.ceil(ttl / 1000)),
      ),
  })
  let checkRate
  app.after(() => {
    checkRate = app.rateLimit()
  })
  if (origins.length) app.options('/*', async (_, reply) => reply.code(403).send())
  const starts = new Starts(runs)
  const chats = runs.conversations
  const expected = Buffer.from('Bearer ' + token)
  app.addHook('onRequest', async (req, reply) => {
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      )
    const host = req.headers.host
    const port = req.socket.localPort
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(host))
      throw new Problem(403, 'Only local access is allowed.')
    const origin = req.headers.origin
    const crossOrigin = origin && origin !== 'http://' + host
    if (crossOrigin) {
      const path = req.url.split('?')[0]
      if (
        !(path.startsWith('/v1/') || path === '/health' || path === '/openapi.json') ||
        !(wildcard || origins.includes(origin))
      )
        throw new Problem(403, 'Browser origin not allowed.')
      reply
        .header('Vary', 'Origin')
        .header('Access-Control-Allow-Origin', wildcard ? '*' : origin)
        .header('Access-Control-Expose-Headers', 'Retry-After, WWW-Authenticate')
      if (req.method === 'OPTIONS') {
        const methods = ['GET', 'POST', 'PATCH', 'DELETE']
        const headers = ['authorization', 'content-type', 'idempotency-key', 'last-event-id', 'accept']
        const requested = (req.headers['access-control-request-headers'] || '')
          .toLowerCase()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
        if (
          !methods.includes(req.headers['access-control-request-method']) ||
          requested.some((h) => !headers.includes(h))
        )
          throw new Problem(403, 'Unsupported CORS preflight.')
        return reply
          .code(204)
          .header('Access-Control-Allow-Methods', methods.join(', '))
          .header('Access-Control-Allow-Headers', headers.join(', '))
          .send()
      }
    }
    const { protected: required, scope } = req.routeOptions.config
    if (required) {
      await checkRate(req, reply)
      const header = req.headers.authorization ?? ''
      const supplied = Buffer.from(header)
      if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) {
        if (crossOrigin) throw new Problem(403, 'Use a scoped app token for cross-origin requests.')
        req.principal = 'owner'
        return
      }
      const client = header.startsWith('Bearer ') && access?.authenticate(header.slice(7))
      if (!client) {
        reply.header('WWW-Authenticate', 'Bearer')
        throw new Problem(401, 'Supply a valid local bearer token.')
      }
      if (![scope].flat().every((s) => s !== 'owner' && client.scopes.includes(s)))
        throw new Problem(403, 'This credential lacks the required scope.', 'INSUFFICIENT_SCOPE')
      req.clientActive = () => {
        try {
          return access.isActive(client.id)
        } catch {
          return false
        }
      }
      req.principal = { ...client, active: req.clientActive }
    }
  })
  // Run IDs are also valid handles for direct controls. Apply the same
  // account check before replaying managed content via either API.
  app.addHook('preHandler', async (req) => {
    if (!req.routeOptions.config.readManaged) return
    const { info } = runs.get(req.params.id, req.principal)
    if (info.conversationId && info.provider === 'openai') {
      await chats.verify(chats.load(info.conversationId, req.principal))
      if (req.clientActive && !req.clientActive()) throw new Problem(401, 'Client token revoked.')
    }
  })
  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode ?? 500
    const error = err instanceof Problem || status < 500 ? err.message : 'Local server error.'
    if (status >= 500) console.error(new Date().toISOString(), req.routeOptions.url, status, err.name)
    const code = err instanceof Problem ? err.code : defaultCode(status)
    const retryAfterSeconds = err instanceof Problem ? err.retryAfterSeconds : undefined
    if (retryAfterSeconds) reply.header('Retry-After', String(retryAfterSeconds))
    reply.code(status).send({ error, code, retryAfterSeconds })
  })
  for (const [name, type] of [
    ['index.html', 'text/html'],
    ['monitor.css', 'text/css'],
    ['monitor.js', 'text/javascript'],
  ]) {
    const asset = readFileSync(new URL('../dashboard/' + name, import.meta.url))
    const serve = (_, reply) =>
      reply
        .header(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        )
        .header('Referrer-Policy', 'no-referrer')
        .type(type + '; charset=utf-8')
        .send(asset)
    if (name === 'index.html') {
      app.get('/dashboard', serve)
      app.get('/dashboard/', serve)
    } else app.get('/dashboard/' + name, serve)
  }
  const logo = readFileSync(new URL('../dashboard/steerwick.svg', import.meta.url))
  const theme = readFileSync(new URL('../dashboard/swagger.css', import.meta.url))
  app.get('/steerwick.svg', (_, reply) => reply.type('image/svg+xml').send(logo))
  app.get('/docs/steerwick.css', (_, reply) => reply.type('text/css').send(theme))
  app.get('/', (_, reply) => reply.redirect('/docs'))
  for (const route of ['/docs', '/docs/'])
    app.get(route, (_, reply) => reply.type('text/html').send(docs))
  app.get('/docs/init.js', (_, reply) =>
    reply
      .type('application/javascript')
      .send(
        'SwaggerUIBundle({url:"/openapi.json",dom_id:"#swagger-ui",deepLinking:true,validatorUrl:null,tryItOutEnabled:true,defaultModelsExpandDepth:0});',
      ),
  )
  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    const data = readFileSync(join(swagger.getAbsoluteFSPath(), file))
    app.get('/docs/' + file, (_, reply) =>
      reply.type(file.endsWith('.js') ? 'application/javascript' : 'text/css').send(data),
    )
  }
  app.get('/openapi.json', () => spec)
  const handlers = {
    health: (_, reply) => {
      if (instance) reply.header('X-Server-Instance', instance)
      return { status: 'ok' }
    },
    getMonitor: () => monitor(runs),
    getAccess: (req) => {
      const { workspace, sandbox, roots } = runs.policy(req.principal)
      const owner = req.principal === 'owner'
      return {
        owner,
        scopes: owner ? scopes : req.principal.scopes,
        workspace,
        workspaceRoots: roots,
        sandbox,
        serverSandbox: runs.sandbox,
        manualRequests: runs.manualRequests,
      }
    },
    getCapabilities: (req) => capabilities(runs, runs.policy(req.principal)),
    deleteQuotaHistory: () => runs.quota.history.clear(),
    deleteRun: (req) => runs.delete(req.params.id, req.principal, req.query.deleteLog),
    getSession: (req) => runs.session(runs.policy(req.principal)),
    getQuota: (req) => runs.quota.get(req.query.refresh),
    getQuotaHistory: (req) => runs.quota.page(req.query),
    streamQuota: (_, reply) => quotaStream(runs.quota, reply),
    listProviders: () => ({
      providers: [
        { id: 'openai', name: 'OpenAI (ChatGPT subscription)', isDefault: true },
        { id: 'ollama', name: 'Ollama (local)', isDefault: false },
      ],
    }),
    listModels: (req) =>
      runs.models(req.query.includeHidden, req.query.provider, runs.policy(req.principal)),
    listSkills: (req) => runs.skills(runs.policy(req.principal)),
    listIntegrations: (req) => runs.integrations(runs.policy(req.principal)),
    uploadFile: async (req) => {
      if (!req.isMultipart()) throw new Problem(415, 'Use multipart/form-data.')
      let file
      for await (const part of req.parts()) {
        if (part.type !== 'file' || part.fieldname !== 'file' || file)
          throw new Problem(400, 'Send one file in the file field.')
        file = { name: part.filename, bytes: await part.toBuffer() }
      }
      if (!file) throw new Problem(400, 'Missing file.')
      return runs.uploads.forClient(req.principal.id ?? req.principal).put(file.name, file.bytes)
    },
    deleteUpload: (req) =>
      runs.uploads.forClient(req.principal.id ?? req.principal).delete(req.params.id),
    createConversation: (req) => chats.create(req.principal, req.body, req.headers['idempotency-key']),
    listConversations: (req) => chats.list(req.principal, req.query),
    getConversation: (req) => chats.get(req.principal, req.params.id),
    updateConversation: (req) => chats.update(req.principal, req.params.id, req.body),
    deleteConversation: (req) => chats.delete(req.principal, req.params.id, req.query),
    listMessages: async (req) => {
      const page = await chats.messages(req.principal, req.params.id, req.query)
      if (req.clientActive && !req.clientActive()) throw new Problem(401, 'Client token revoked.')
      return page
    },
    sendMessage: async (req, reply) => {
      const { info, messageId } = await chats.send(
        req.principal,
        req.params.id,
        req.body,
        req.headers['idempotency-key'],
      )
      const seconds = req.query.waitSeconds
      if (seconds) await runs.get(info.id, req.principal).wait(seconds)
      if (req.clientActive && !req.clientActive()) throw new Problem(401, 'Client token revoked.')
      reply.code(seconds && info.finishedAt ? 200 : 202)
      return {
        conversationId: req.params.id,
        messageId,
        runId: info.id,
        status: info.status,
        run: runResponse(req.principal, info),
      }
    },
    steerConversation: (req) => chats.steer(req.principal, req.params.id, req.body),
    streamConversation: async (req, res) => {
      const chat = chats.load(req.params.id, req.principal)
      await chats.verify(chat)
      const run = runs.get(req.query.runId, req.principal)
      if (run.info.conversationId !== chat.id) throw new Problem(404, 'Run not found.')
      return stream(run, req, res)
    },
    listRuns: (req) => runs.list(req.principal),
    startRun: async (req, reply) => {
      const info = await starts.create(req.body, req.principal, req.headers['idempotency-key'])
      const seconds = req.query.waitSeconds
      if (seconds) await runs.get(info.id, req.principal).wait(seconds)
      reply.code(seconds && info.finishedAt ? 200 : 202)
      return runResponse(req.principal, info)
    },
    listRequests: (req) => runs.get(req.params.id, req.principal).requests.list(),
    respondToRequest: async (req) =>
      runResponse(
        req.principal,
        await runs.get(req.params.id, req.principal).requests.respond(req.params.requestId, req.body),
      ),
    getRunActivity: (req) => runs.getActivity(req.params.id, req.principal),
    getRun: (req) => runs.get(req.params.id, req.principal).info,
    steerRun: async (req) => {
      const info = await runs.get(req.params.id, req.principal).steer(req.body)
      if (req.clientActive && !req.clientActive()) throw new Problem(401, 'Client token revoked.')
      return runResponse(req.principal, info)
    },
    cancelRun: async (req) => {
      const info = await runs.get(req.params.id, req.principal).cancel()
      // Stopping work must still be possible without an available account.
      if (info.conversationId && info.provider === 'openai') {
        const { output, plan, result, error, ...summary } = info
        return runResponse(req.principal, summary)
      }
      return runResponse(req.principal, info)
    },
    listEvents: (req) => {
      const { after = 0, limit = 100 } = req.query
      const events = runs
        .get(req.params.id, req.principal)
        .after(after)
        .slice(0, limit + 1)
      const hasMore = events.length > limit
      if (hasMore) events.pop()
      return { events, nextAfter: events.at(-1)?.seq ?? after, hasMore }
    },
    streamEvents: (req, res) => stream(runs.get(req.params.id, req.principal), req, res),
  }
  // Reuse the contract's paths, security, body schemas, parameters and status codes.
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [verb, op] of Object.entries(methods)) {
      const schema = {}
      if (op.requestBody?.content['application/json']) {
        const name = op.requestBody.content['application/json'].schema.$ref.split('/').pop()
        schema.body = spec.components.schemas[name]
      }
      for (const param of op.parameters) {
        const key = param.in === 'path' ? 'params' : param.in === 'header' ? 'headers' : 'querystring'
        const group = (schema[key] ??= {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: key === 'headers',
        })
        group.properties[key === 'headers' ? param.name.toLowerCase() : param.name] = param.schema
        if (param.required) group.required.push(param.name)
      }
      const handle = handlers[op.operationId]
      if (!handle) throw Error('Missing handler for ' + op.operationId)
      app.route({
        method: verb.toUpperCase(),
        url: path.replace('{id}', ':id').replace('{requestId}', ':requestId'),
        schema,
        config: {
          protected: op.security?.length !== 0,
          scope: op['x-required-scope'],
          readManaged: [
            'getRun',
            'getRunActivity',
            'listEvents',
            'streamEvents',
            'listRequests',
            'respondToRequest',
          ].includes(op.operationId),
        },
        preValidation: async (req) => {
          if (['startRun', 'sendMessage'].includes(op.operationId) && req.isMultipart())
            req.body = await multipartRun(req)
          for (const key of Object.keys(req.query)) {
            if (
              ['includeHidden', 'refresh', 'deleteLog', 'deleteLogs'].includes(key) &&
              ['true', 'false'].includes(req.query[key])
            )
              req.query[key] = req.query[key] === 'true'
            if (typeof req.query[key] === 'string' && /^\d+$/.test(req.query[key]))
              req.query[key] = Number(req.query[key])
          }
        },
        handler: (req, reply) => {
          reply.code(Number(Object.keys(op.responses).find((code) => code.startsWith('2'))))
          return handle(req, reply)
        },
      })
    }
  }
  return app
}
