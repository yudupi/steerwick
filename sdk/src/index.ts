import createClient, { type Client } from 'openapi-fetch'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import type { paths, components, operations } from './schema.js'
export type { paths, components, operations }
type Schema = components['schemas']
export type Access = Schema['Access']
export type Sandbox = Access['sandbox']
export type Monitor = Schema['Monitor']
export type Capabilities = Schema['Capabilities']
export type StartOptions = { idempotencyKey?: string }
export type Quota = Schema['Quota']
export type QuotaEvent = Schema['QuotaEvent']
export type QuotaHistory = Schema['QuotaHistory']
export type QuotaWindow = Schema['QuotaWindow']
export type Run = Schema['Run']
export type RunReceipt = Schema['RunReceipt']
export type RunResponse = Schema['RunResponse']
export type Start = Schema['Start']
export type Provider = Schema['Provider']
export type ProviderId = Provider['id']
export type Model = Schema['Model']
export type Steering = Schema['Steering']
export type Attachment = NonNullable<Start['attachments']>[number]
export type Skill = Schema['Skill']
export type Integration = Schema['Integration']
export type Upload = Schema['Upload']
export type PendingRequest = Schema['PendingRequest']
export type Decision = Schema['Decision']
export type Activity = Schema['Activity']

export class SteerwickError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'SteerwickError'
  }
}
export class EventCursorExpiredError extends SteerwickError {
  constructor(
    message: string,
    public readonly after: number,
    code?: string,
  ) {
    super(410, message, code ?? 'EVENT_CURSOR_EXPIRED')
    this.name = 'EventCursorExpiredError'
  }
}

function startHeaders({ idempotencyKey }: StartOptions) {
  if (idempotencyKey === undefined) return undefined
  if (!idempotencyKey.trim()) throw new Error('An idempotency key cannot be empty.')
  return { 'Idempotency-Key': idempotencyKey }
}

function unpack<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (!result.response.ok || result.data === undefined) {
    const detail = result.error as Schema['Error'] | undefined
    const retry = result.response.headers.get('Retry-After')
    throw new SteerwickError(
      result.response.status,
      detail?.error ?? result.response.statusText,
      detail?.code,
      detail?.retryAfterSeconds ?? (retry && /^\d+$/.test(retry) ? Number(retry) : undefined),
    )
  }
  return result.data
}

export class SteerwickClient {
  readonly api: Client<paths>
  constructor({ token, baseUrl = 'http://127.0.0.1:8787' }: { token: string; baseUrl?: string }) {
    const url = new URL(baseUrl)
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname))
      throw new Error('Use the local Steerwick server URL.')
    if (!token?.trim()) throw new Error('A local server token is required.')
    this.api = createClient<paths>({
      baseUrl: url.origin,
      headers: { Authorization: 'Bearer ' + token.trim() },
      redirect: 'error',
    })
  }
  async health() {
    return unpack(await this.api.GET('/health'))
  }
  async getAccess(signal?: AbortSignal): Promise<Access> {
    return unpack(await this.api.GET('/v1/access', { signal }))
  }
  async getMonitor(signal?: AbortSignal): Promise<Monitor> {
    return unpack(await this.api.GET('/v1/monitor', { signal }))
  }
  async getCapabilities(signal?: AbortSignal): Promise<Capabilities> {
    return unpack(await this.api.GET('/v1/capabilities', { signal }))
  }
  async deleteQuotaHistory() {
    return unpack(await this.api.DELETE('/v1/quota/history'))
  }
  async getSession() {
    return unpack(await this.api.GET('/v1/session'))
  }
  async getQuota(query: operations['getQuota']['parameters']['query'] = {}): Promise<Quota> {
    return unpack(await this.api.GET('/v1/quota', { params: { query } }))
  }
  async getQuotaHistory(
    query: operations['getQuotaHistory']['parameters']['query'] = {},
  ): Promise<QuotaHistory> {
    return unpack(await this.api.GET('/v1/quota/history', { params: { query } }))
  }
  /** One snapshot on connect, then updates or recoverable refresh errors. */
  async *streamQuota({
    signal,
    ...query
  }: NonNullable<operations['streamQuota']['parameters']['query']> & {
    signal?: AbortSignal
  } = {}): AsyncGenerator<QuotaEvent> {
    const stream = unpack(
      await this.api.GET('/v1/quota/stream', {
        params: { query },
        parseAs: 'stream',
        signal,
      }),
    )
    yield* parseEvents<QuotaEvent>(stream)
  }
  async listProviders() {
    return unpack(await this.api.GET('/v1/providers')).providers
  }
  async listModels(query: operations['listModels']['parameters']['query'] = {}) {
    return unpack(await this.api.GET('/v1/models', { params: { query } })).models
  }
  async listSkills() {
    return unpack(await this.api.GET('/v1/skills')).skills
  }
  async listIntegrations() {
    return unpack(await this.api.GET('/v1/integrations')).integrations
  }
  async uploadFile(name: string, file: Blob) {
    return unpack(
      await this.api.POST('/v1/uploads', {
        body: { file: name },
        bodySerializer: () => {
          const data = new FormData()
          data.append('file', file, name)
          return data
        },
      }),
    )
  }
  async deleteUpload(id: string) {
    return unpack(await this.api.DELETE('/v1/uploads/{id}', { params: { path: { id } } }))
  }
  async listRuns() {
    return unpack(await this.api.GET('/v1/runs')).runs
  }
  /** Without runs:read, mutations return a receipt even when the turn finishes. */
  async startRun(
    body: Start,
    query: operations['startRun']['parameters']['query'] = {},
    options: StartOptions = {},
  ) {
    return unpack(
      await this.api.POST('/v1/runs', {
        body,
        params: { query },
        headers: startHeaders(options),
      }),
    )
  }
  /** Submit files directly without creating reusable upload IDs. */
  async startRunWithFiles(
    { prompt, ...options }: Start,
    files: readonly File[],
    query: operations['startRun']['parameters']['query'] = {},
    request: StartOptions = {},
  ): Promise<RunResponse> {
    const body = {
      prompt,
      options: JSON.stringify(options),
      files: files.map((file) => file.name),
    }
    return unpack(
      await this.api.POST('/v1/runs', {
        body,
        params: { query },
        headers: startHeaders(request),
        bodySerializer: () => {
          const data = new FormData()
          data.append('prompt', prompt)
          data.append('options', body.options)
          for (const file of files) data.append('files', file, file.name)
          return data
        },
      }),
    )
  }
  async run(body: Start, signal?: AbortSignal): Promise<Run> {
    const started = await this.startRun(body)
    return this.wait(started.id, signal)
  }
  async getRun(id: string, signal?: AbortSignal) {
    return unpack(await this.api.GET('/v1/runs/{id}', { params: { path: { id } }, signal }))
  }
  async deleteRun(id: string, query: operations['deleteRun']['parameters']['query'] = {}) {
    return unpack(
      await this.api.DELETE('/v1/runs/{id}', {
        params: { path: { id }, query },
      }),
    )
  }
  async steerRun(id: string, message: string | Steering) {
    return unpack(
      await this.api.POST('/v1/runs/{id}/steer', {
        params: { path: { id } },
        body: typeof message === 'string' ? { message } : message,
      }),
    )
  }
  async listRequests(id: string) {
    return unpack(
      await this.api.GET('/v1/runs/{id}/requests', {
        params: { path: { id } },
      }),
    ).requests
  }
  async respondToRequest(id: string, requestId: string, body: Decision) {
    return unpack(
      await this.api.POST('/v1/runs/{id}/requests/{requestId}/respond', {
        params: { path: { id, requestId } },
        body,
      }),
    )
  }
  async cancelRun(id: string) {
    return unpack(await this.api.POST('/v1/runs/{id}/cancel', { params: { path: { id } } }))
  }
  async listEvents(id: string, query: operations['listEvents']['parameters']['query'] = {}) {
    return unpack(
      await this.api.GET('/v1/runs/{id}/events', {
        params: { path: { id }, query },
      }),
    )
  }
  /** Resume after a transient disconnect. Only the event GET is retried. */
  async *streamEvents(
    id: string,
    {
      after = 0,
      signal,
      maxRetries = 3,
    }: { after?: number; signal?: AbortSignal; maxRetries?: number } = {},
  ): AsyncGenerator<Activity> {
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10)
      throw new RangeError('maxRetries must be an integer from 0 to 10.')
    let cursor = after
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      let delay = Math.min(2000, 200 * 2 ** attempt)
      try {
        const stream = unpack(
          await this.api.GET('/v1/runs/{id}/stream', {
            params: { path: { id }, query: { after: cursor } },
            parseAs: 'stream',
            signal,
          }),
        )
        for await (const event of parseEvents<Activity>(stream)) {
          if (!Number.isSafeInteger(event.seq) || event.runId !== id)
            throw new Error('Invalid run event.')
          if (event.seq <= cursor) continue
          if (event.seq !== cursor + 1)
            throw new Error('Missing run event. Recheck the run state before resuming.')
          cursor = event.seq
          yield event
          if (terminalEvents.has(event.type)) return
        }
        // Empty replay is valid when the caller has seen the terminal event.
        const current = await this.getRun(id, signal)
        if (current.finishedAt && current.lastEventId === cursor) return
        if (attempt >= maxRetries) throw new Error('Event stream closed before the run finished.')
      } catch (error) {
        signal?.throwIfAborted()
        if (error instanceof SteerwickError && error.status === 410)
          throw new EventCursorExpiredError(error.message, cursor, error.code)
        if (attempt >= maxRetries) throw error
        if (error instanceof SteerwickError) {
          if (![429, 502, 503, 504].includes(error.status)) throw error
          if (error.retryAfterSeconds !== undefined) {
            if (error.retryAfterSeconds > 5) throw error
            delay = Math.max(delay, error.retryAfterSeconds * 1000)
          }
        } else if (!(
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === 'NetworkError')
        ))
          throw error
      }
      await pause(delay, signal)
    }
  }
  /** Aborting the wait only stops observation. To stop Codex use cancelRun. */
  async wait(id: string, signal?: AbortSignal): Promise<Run> {
    const current = await this.getRun(id, signal)
    if (current.finishedAt || current.pendingRequests) return current
    for await (const event of this.streamEvents(id, {
      after: current.lastEventId,
      signal,
    })) {
      if (event.type === 'request.pending') {
        const snapshot = await this.getRun(id, signal)
        if (snapshot.finishedAt || snapshot.pendingRequests) return snapshot
      }
      if (terminalEvents.has(event.type)) break
    }
    const result = await this.getRun(id, signal)
    if (!result.finishedAt) throw new Error('Event stream closed before the run finished.')
    return result
  }
}

async function* parseEvents<T>(stream: Response['body']): AsyncGenerator<T> {
  if (!stream) throw new Error('Missing event stream.')
  const messages = stream.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const message of messages) yield JSON.parse(message.data) as T
}

const terminalEvents = new Set([
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.timed_out',
  'run.interrupted',
])

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

// Backward-compatible names for existing consumers.
export { SteerwickClient as CodexClient, SteerwickError as CodexError }
