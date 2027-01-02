import createClient from 'openapi-fetch';
import { EventSourceParserStream } from 'eventsource-parser/stream';
export class SteerwickError extends Error {
    status;
    code;
    retryAfterSeconds;
    constructor(status, message, code, retryAfterSeconds) {
        super(message);
        this.status = status;
        this.code = code;
        this.retryAfterSeconds = retryAfterSeconds;
        this.name = 'SteerwickError';
    }
}
export class EventCursorExpiredError extends SteerwickError {
    after;
    constructor(message, after, code) {
        super(410, message, code ?? 'EVENT_CURSOR_EXPIRED');
        this.after = after;
        this.name = 'EventCursorExpiredError';
    }
}
function startHeaders({ idempotencyKey }) {
    if (idempotencyKey === undefined)
        return undefined;
    if (!idempotencyKey.trim())
        throw new Error('An idempotency key cannot be empty.');
    return { 'Idempotency-Key': idempotencyKey };
}
function multipart({ prompt, ...options }, files) {
    if (!files.length)
        throw new Error('Supply at least one file for multipart.');
    const body = { prompt, options: JSON.stringify(options), files: files.map((file) => file.name) };
    return {
        body,
        bodySerializer: () => {
            const data = new FormData();
            data.append('prompt', prompt);
            data.append('options', body.options);
            for (const file of files)
                data.append('files', file, file.name);
            return data;
        },
    };
}
function conversationHeaders({ idempotencyKey = crypto.randomUUID() }) {
    return startHeaders({ idempotencyKey });
}
function unpack(result) {
    if (!result.response.ok || result.data === undefined) {
        const detail = result.error;
        const retry = result.response.headers.get('Retry-After');
        throw new SteerwickError(result.response.status, detail?.error ?? result.response.statusText, detail?.code, detail?.retryAfterSeconds ?? (retry && /^\d+$/.test(retry) ? Number(retry) : undefined));
    }
    return result.data;
}
export class SteerwickClient {
    api;
    constructor({ token, baseUrl = 'http://127.0.0.1:8787' }) {
        const url = new URL(baseUrl);
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname))
            throw new Error('Use the local Steerwick server URL.');
        if (!token?.trim())
            throw new Error('A local server token is required.');
        this.api = createClient({
            baseUrl: url.origin,
            headers: { Authorization: 'Bearer ' + token.trim() },
            redirect: 'error',
        });
    }
    async health() {
        return unpack(await this.api.GET('/health'));
    }
    async getAccess(signal) {
        return unpack(await this.api.GET('/v1/access', { signal }));
    }
    async getMonitor(signal) {
        return unpack(await this.api.GET('/v1/monitor', { signal }));
    }
    async getCapabilities(signal) {
        return unpack(await this.api.GET('/v1/capabilities', { signal }));
    }
    async deleteQuotaHistory() {
        return unpack(await this.api.DELETE('/v1/quota/history'));
    }
    async getSession() {
        return unpack(await this.api.GET('/v1/session'));
    }
    async getQuota(query = {}) {
        return unpack(await this.api.GET('/v1/quota', { params: { query } }));
    }
    async getQuotaHistory(query = {}) {
        return unpack(await this.api.GET('/v1/quota/history', { params: { query } }));
    }
    /** One snapshot on connect, then updates or recoverable refresh errors. */
    async *streamQuota({ signal, ...query } = {}) {
        const stream = unpack(await this.api.GET('/v1/quota/stream', {
            params: { query },
            parseAs: 'stream',
            signal,
        }));
        yield* parseEvents(stream);
    }
    async listProviders() {
        return unpack(await this.api.GET('/v1/providers')).providers;
    }
    async listModels(query = {}) {
        return unpack(await this.api.GET('/v1/models', { params: { query } })).models;
    }
    async listSkills() {
        return unpack(await this.api.GET('/v1/skills')).skills;
    }
    async listIntegrations() {
        return unpack(await this.api.GET('/v1/integrations')).integrations;
    }
    async uploadFile(name, file) {
        return unpack(await this.api.POST('/v1/uploads', {
            body: { file: name },
            bodySerializer: () => {
                const data = new FormData();
                data.append('file', file, name);
                return data;
            },
        }));
    }
    async deleteUpload(id) {
        return unpack(await this.api.DELETE('/v1/uploads/{id}', { params: { path: { id } } }));
    }
    async createConversation(body, options = {}) {
        const info = unpack(await this.api.POST('/v1/conversations', {
            body,
            headers: conversationHeaders(options),
        }));
        return new ConversationHandle(this, info);
    }
    async listConversations(query = {}) {
        return unpack(await this.api.GET('/v1/conversations', { params: { query } }));
    }
    async getConversation(id) {
        const info = unpack(await this.api.GET('/v1/conversations/{id}', { params: { path: { id } } }));
        return new ConversationHandle(this, info);
    }
    async updateConversation(id, body) {
        return unpack(await this.api.PATCH('/v1/conversations/{id}', { params: { path: { id } }, body }));
    }
    async deleteConversation(id, query) {
        return unpack(await this.api.DELETE('/v1/conversations/{id}', { params: { path: { id }, query } }));
    }
    async startMessage(id, body, options = {}) {
        return unpack(await this.api.POST('/v1/conversations/{id}/messages', {
            ...(options.files ? multipart(body, options.files) : { body }),
            params: { path: { id }, query: { waitSeconds: options.waitSeconds } },
            headers: conversationHeaders(options),
        }));
    }
    async listMessages(id, query = {}) {
        return unpack(await this.api.GET('/v1/conversations/{id}/messages', { params: { path: { id }, query } }));
    }
    async steerConversation(id, expectedRunId, message) {
        return unpack(await this.api.POST('/v1/conversations/{id}/steer', {
            params: { path: { id } },
            body: { ...(typeof message === 'string' ? { message } : message), expectedRunId },
        }));
    }
    streamConversation(id, runId, options = {}) {
        return this.watchRun(runId, options, id);
    }
    async listRuns() {
        return unpack(await this.api.GET('/v1/runs')).runs;
    }
    /** Without runs:read, mutations return a receipt even when the turn finishes. */
    async startRun(body, query = {}, options = {}) {
        return unpack(await this.api.POST('/v1/runs', {
            body,
            params: { query },
            headers: startHeaders(options),
        }));
    }
    /** Submit files directly without creating reusable upload IDs. */
    async startRunWithFiles(body, files, query = {}, request = {}) {
        return unpack(await this.api.POST('/v1/runs', {
            ...multipart(body, files),
            params: { query },
            headers: startHeaders(request),
        }));
    }
    async run(body, signal) {
        const started = await this.startRun(body);
        return this.wait(started.id, signal);
    }
    async getRunActivity(id, signal) {
        return unpack(await this.api.GET('/v1/runs/{id}/activity', { params: { path: { id } }, signal }));
    }
    async getRun(id, signal) {
        return unpack(await this.api.GET('/v1/runs/{id}', { params: { path: { id } }, signal }));
    }
    async deleteRun(id, query = {}) {
        return unpack(await this.api.DELETE('/v1/runs/{id}', {
            params: { path: { id }, query },
        }));
    }
    async steerRun(id, message) {
        return unpack(await this.api.POST('/v1/runs/{id}/steer', {
            params: { path: { id } },
            body: typeof message === 'string' ? { message } : message,
        }));
    }
    async listRequests(id) {
        return unpack(await this.api.GET('/v1/runs/{id}/requests', {
            params: { path: { id } },
        })).requests;
    }
    async respondToRequest(id, requestId, body) {
        return unpack(await this.api.POST('/v1/runs/{id}/requests/{requestId}/respond', {
            params: { path: { id, requestId } },
            body,
        }));
    }
    async cancelRun(id) {
        return unpack(await this.api.POST('/v1/runs/{id}/cancel', { params: { path: { id } } }));
    }
    async listEvents(id, query = {}) {
        return unpack(await this.api.GET('/v1/runs/{id}/events', {
            params: { path: { id }, query },
        }));
    }
    /** Resume after a transient disconnect. Only the event GET is retried. */
    streamEvents(id, options = {}) {
        return this.watchRun(id, options);
    }
    async *watchRun(id, { after = 0, signal, maxRetries = 3 }, conversationId) {
        if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 10)
            throw new RangeError('maxRetries must be an integer from 0 to 10.');
        let cursor = after;
        for (let attempt = 0;; attempt++) {
            signal?.throwIfAborted();
            let delay = Math.min(2000, 200 * 2 ** attempt);
            try {
                const stream = unpack(conversationId !== undefined
                    ? await this.api.GET('/v1/conversations/{id}/stream', {
                        params: { path: { id: conversationId }, query: { runId: id, after: cursor } },
                        parseAs: 'stream',
                        signal,
                    })
                    : await this.api.GET('/v1/runs/{id}/stream', {
                        params: { path: { id }, query: { after: cursor } },
                        parseAs: 'stream',
                        signal,
                    }));
                for await (const event of parseEvents(stream)) {
                    if (!Number.isSafeInteger(event.seq) || event.runId !== id)
                        throw new Error('Invalid run event.');
                    if (event.seq <= cursor)
                        continue;
                    if (event.seq !== cursor + 1)
                        throw new Error('Missing run event. Recheck the run state before resuming.');
                    cursor = event.seq;
                    yield event;
                    if (terminalEvents.has(event.type))
                        return;
                }
                // Empty replay is valid when the caller has seen the terminal event.
                const current = await this.getRun(id, signal);
                if (current.finishedAt && current.lastEventId === cursor)
                    return;
                if (attempt >= maxRetries)
                    throw new Error('Event stream closed before the run finished.');
            }
            catch (error) {
                signal?.throwIfAborted();
                if (error instanceof SteerwickError && error.status === 410)
                    throw new EventCursorExpiredError(error.message, cursor, error.code);
                if (attempt >= maxRetries)
                    throw error;
                if (error instanceof SteerwickError) {
                    if (![429, 502, 503, 504].includes(error.status))
                        throw error;
                    if (error.retryAfterSeconds !== undefined) {
                        if (error.retryAfterSeconds > 5)
                            throw error;
                        delay = Math.max(delay, error.retryAfterSeconds * 1000);
                    }
                }
                else if (!(error instanceof TypeError ||
                    (error instanceof DOMException && error.name === 'NetworkError')))
                    throw error;
            }
            await pause(delay, signal);
        }
    }
    /** Aborting the wait only stops observation. To stop Codex use cancelRun. */
    async wait(id, signal) {
        const current = await this.getRun(id, signal);
        if (current.finishedAt || current.pendingRequests)
            return current;
        for await (const event of this.streamEvents(id, {
            after: current.lastEventId,
            signal,
        })) {
            if (event.type === 'request.pending') {
                const snapshot = await this.getRun(id, signal);
                if (snapshot.finishedAt || snapshot.pendingRequests)
                    return snapshot;
            }
            if (terminalEvents.has(event.type))
                break;
        }
        const result = await this.getRun(id, signal);
        if (!result.finishedAt)
            throw new Error('Event stream closed before the run finished.');
        return result;
    }
}
/** A stable chat ID and the last observed settings and revision for optimistic writes. */
export class ConversationHandle {
    client;
    id;
    snapshot;
    constructor(client, info) {
        this.client = client;
        this.snapshot = info;
        this.id = info.id;
    }
    get info() {
        return this.snapshot;
    }
    async refresh() {
        const current = await this.client.getConversation(this.id);
        if (current.info.revision >= this.snapshot.revision)
            this.snapshot = current.info;
        return this.info;
    }
    async update(changes) {
        this.snapshot = await this.client.updateConversation(this.id, {
            ...changes,
            expectedRevision: this.snapshot.revision,
        });
        return this.info;
    }
    delete({ deleteLogs = false } = {}) {
        return this.client.deleteConversation(this.id, {
            expectedRevision: this.snapshot.revision,
            deleteLogs,
        });
    }
    startMessage(input, options = {}) {
        const body = typeof input === 'string' ? { prompt: input } : input;
        return this.client.startMessage(this.id, {
            ...body,
            expectedRevision: body.expectedRevision ?? this.snapshot.revision,
        }, options);
    }
    /** A wait deadline leaves work active. For manual control use startMessage and keep its runId. */
    async send(input, options = {}) {
        const { timeoutMs = 3600000, ...request } = options;
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
            throw new RangeError('Use a positive integer timeoutMs up to 2147483647.');
        const { run, runId } = await this.startMessage(input, request);
        if (!('threadId' in run))
            return run;
        let result = run;
        if (!run.finishedAt && !run.pendingRequests) {
            const signal = AbortSignal.timeout(timeoutMs);
            try {
                result = await this.client.wait(runId, signal);
            }
            catch (error) {
                if (!signal.aborted)
                    throw error;
                result = await this.client.getRun(runId);
            }
        }
        if (result.finishedAt) {
            const current = await this.client.getConversation(this.id).catch((error) => {
                // A submitter may read this run but lack conversation discovery.
                if (error instanceof SteerwickError && error.code === 'INSUFFICIENT_SCOPE')
                    return null;
                throw error;
            });
            if (!current)
                return result;
            if (current.info.latestRunId === runId && current.info.revision > this.snapshot.revision)
                this.snapshot = current.info;
        }
        return result;
    }
    steer(expectedRunId, message) {
        return this.client.steerConversation(this.id, expectedRunId, message);
    }
    stream(runId, options = {}) {
        return this.client.streamConversation(this.id, runId, options);
    }
    messages(query = {}) {
        return this.client.listMessages(this.id, query);
    }
}
async function* parseEvents(stream) {
    if (!stream)
        throw new Error('Missing event stream.');
    const messages = stream.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream());
    for await (const message of messages)
        yield JSON.parse(message.data);
}
const terminalEvents = new Set([
    'run.completed',
    'run.failed',
    'run.cancelled',
    'run.timed_out',
    'run.interrupted',
]);
function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', abort);
            resolve();
        }, ms);
        const abort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        signal?.addEventListener('abort', abort, { once: true });
    });
}
// Backward-compatible names for existing consumers.
export { SteerwickClient as CodexClient, SteerwickError as CodexError };
