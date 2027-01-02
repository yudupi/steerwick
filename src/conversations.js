import { createHmac, randomUUID } from 'node:crypto'
import { Problem } from './problem.js'
import { checkWorkspace, inside, selectWorkspace } from './workspaces.js'
import { fingerprint } from './idempotency.js'
import { metadata } from './run-history.js'

const day = 86400000
const MiB = 1024 * 1024
const now = () => new Date().toISOString()
const appId = (client) => client.id ?? client
const conflict = (code, message) => new Problem(409, message, code)
const missing = () => new Problem(404, 'Conversation not found.')
const unavailable = () =>
  new Problem(410, 'Original result expired. Do not retry this submission.', 'RESULT_EXPIRED')
const busy = () => conflict('CONVERSATION_BUSY', 'Wait for the active run or steer it explicitly.')
const uncertain = () =>
  conflict(
    'START_UNCERTAIN',
    'The previous attempt needs recovery. Inspect history before starting a new chat.',
  )
const sameRevision = (chat, expected) => {
  if (expected !== undefined && expected !== chat.revision)
    throw conflict('REVISION_CONFLICT', 'Refresh the conversation before trying again.')
}

function preferences(body, provider, enabled, web) {
  const settings = {}
  for (const field of [
    'title',
    'model',
    'effort',
    'historyMode',
    'contextWindow',
    'approvedWeb',
    'inspectTools',
  ]) {
    if (body[field] !== undefined) settings[field] = body[field]
  }
  if (settings.title !== undefined && !(settings.title = settings.title.trim()))
    throw new Problem(400, 'Choose a nonempty title.')
  if (settings.contextWindow !== undefined && provider !== 'ollama')
    throw new Problem(400, 'contextWindow is only available for Ollama.')
  if (settings.historyMode === 'transcript' && !enabled)
    throw new Problem(403, 'Transcript storage disabled on this server.', 'TRANSCRIPTS_DISABLED')
  if (settings.approvedWeb && !web)
    throw new Problem(403, 'Approved web access is disabled on this server.', 'WEB_DISABLED')
  return settings
}

// Never expose the internal account, thread binding, sequence counters or PID.
function view(chat) {
  const { account, threadId, pid, ordinal, seq, activityEpoch, ...summary } = chat
  return {
    inspectTools: false,
    approvedWeb: false,
    ...summary,
    canSend: chat.state === 'empty' || chat.state === 'idle',
  }
}

// Keep managed turns in their own table in runs.sqlite. A v1.9 writer only
// knows saved_runs and therefore cannot resume, prune or delete these turns.
export class Conversations {
  constructor(runs, transcripts) {
    this.runs = runs
    this.transcripts = transcripts
    const { db, workspace, historyDays } = runs.history
    this.db = db
    this.root = workspace
    this.lifetime = historyDays * day
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS conversation_secret (
        id INTEGER PRIMARY KEY CHECK (id=1), secret BLOB NOT NULL
      );
      INSERT OR IGNORE INTO conversation_secret VALUES(1,randomblob(32));
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, client TEXT NOT NULL, root TEXT NOT NULL, data TEXT NOT NULL,
        updated TEXT NOT NULL, expires TEXT NOT NULL, pid INTEGER, thread TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS chats_by_owner ON conversations(client,root,updated,id);
      CREATE TABLE IF NOT EXISTS managed_runs (
        id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
        info TEXT NOT NULL, finished INTEGER
      );
      CREATE TABLE IF NOT EXISTS chat_activity (
        run TEXT PRIMARY KEY REFERENCES managed_runs ON DELETE CASCADE,
        chat TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE,
        client TEXT NOT NULL, created INTEGER NOT NULL, size INTEGER NOT NULL, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS activity_by_client ON chat_activity(client,created);
      CREATE INDEX IF NOT EXISTS managed_by_chat ON managed_runs(chat,finished);
      CREATE TABLE IF NOT EXISTS chat_messages (
        chat TEXT NOT NULL REFERENCES conversations ON DELETE CASCADE, seq INTEGER NOT NULL,
        id TEXT UNIQUE NOT NULL, run TEXT NOT NULL REFERENCES managed_runs ON DELETE CASCADE,
        kind TEXT NOT NULL, created TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(chat,seq)
      );
      CREATE INDEX IF NOT EXISTS messages_by_run ON chat_messages(run);
      CREATE TABLE IF NOT EXISTS chat_bodies (
        id TEXT PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        client TEXT NOT NULL, chat TEXT NOT NULL, size INTEGER NOT NULL, text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bodies_by_client ON chat_bodies(client,chat,size);
      CREATE TABLE IF NOT EXISTS chat_retries (
        key TEXT PRIMARY KEY, digest TEXT NOT NULL, chat TEXT NOT NULL, run TEXT, expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS retries_by_expiry ON chat_retries(expires);
    `)
    this.secret = db.prepare('SELECT secret FROM conversation_secret').get().secret
    this.tx(() => this.recover())
  }
  tx(action) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  recover() {
    for (const { data, pid } of this.db
      .prepare('SELECT data,pid FROM conversations WHERE pid IS NOT NULL')
      .all()) {
      try {
        process.kill(pid, 0)
        continue
      } catch (err) {
        if (err.code !== 'ESRCH') continue
      }
      this.interrupted(JSON.parse(data))
    }
  }
  interrupted(chat) {
    const row = this.db.prepare('SELECT info FROM managed_runs WHERE id=?').get(chat.activeRunId)
    if (row) {
      const info = JSON.parse(row.info)
      Object.assign(info, { status: 'interrupted', errorCode: 'RUN_INTERRUPTED', finishedAt: now() })
      this.finish(chat, info, false)
    } else {
      // The process died before the transaction that precedes turn/start.
      this.release(chat)
    }
  }
  write(chat) {
    this.db
      .prepare('UPDATE conversations SET data=?,updated=?,expires=?,pid=?,thread=? WHERE id=?')
      .run(JSON.stringify(chat), chat.updatedAt, chat.expiresAt, chat.pid, chat.threadId, chat.id)
  }
  load(id, client) {
    const row = this.db
      .prepare(
        'SELECT data FROM conversations WHERE id=? AND client=? AND root=? AND (pid IS NOT NULL OR expires>?)',
      )
      .get(id, appId(client), this.root, now())
    if (!row) throw missing()
    const chat = JSON.parse(row.data)
    const { roots } = this.runs.policy(client)
    if (!roots.some((root) => inside(root, chat.workspace))) throw missing()
    checkWorkspace(chat.workspace, roots)
    return chat
  }
  digest(value) {
    return createHmac('sha256', this.secret).update(JSON.stringify(value)).digest('base64url')
  }
  // Cursors are scoped to both the caller and the query. Never accept raw
  // SQL offsets or a cursor issued for another conversation.
  cursor(scope, position) {
    const data = Buffer.from(JSON.stringify(position)).toString('base64url')
    return data + '.' + this.digest([scope, data])
  }
  decode(scope, cursor) {
    const [data, mac, ...extra] = cursor.split('.')
    if (extra.length || this.digest([scope, data]) !== mac) throw new Problem(400, 'Invalid cursor.')
    return JSON.parse(Buffer.from(data, 'base64url').toString())
  }
  retry(client, target, key, body) {
    if (!key) return {}
    const hash = this.digest([this.root, appId(client), target, key])
    const digest = this.digest(fingerprint(body))
    const existing = this.db
      .prepare('SELECT * FROM chat_retries WHERE key=? AND expires>?')
      .get(hash, Date.now())
    if (existing && existing.digest !== digest)
      throw conflict('IDEMPOTENCY_CONFLICT', 'Retry key already used with different input.')
    return { hash, digest, existing }
  }
  remember(retry, chat, run = null) {
    if (!retry.hash) return
    this.db.prepare('DELETE FROM chat_retries WHERE expires<=?').run(Date.now())
    if (this.db.prepare('SELECT count(*) AS n FROM chat_retries').get().n >= 50000)
      throw new Problem(429, 'Retry storage full. Try again later.', 'IDEMPOTENCY_CAPACITY_EXCEEDED', 60)
    this.db
      .prepare('INSERT INTO chat_retries VALUES(?,?,?,?,?)')
      .run(retry.hash, retry.digest, chat, run, Date.now() + day)
  }
  create(client, body, key) {
    return this.tx(() => {
      const retry = this.retry(client, 'create', key, body)
      if (retry.existing) {
        try {
          return view(this.load(retry.existing.chat, client))
        } catch (e) {
          if (e.statusCode === 404) throw unavailable()
          throw e
        }
      }
      if (body.persist !== true)
        throw new Problem(400, 'Creating a conversation requires persist: true.')
      if (
        this.db.prepare('SELECT count(*) AS n FROM conversations WHERE client=?').get(appId(client)).n >=
        500
      )
        throw new Problem(429, 'Delete an unused conversation before creating another.', 'CHAT_LIMIT')
      const provider = body.provider ?? 'openai'
      const policy = selectWorkspace(this.runs.policy(client), {
        ...body,
        sandbox: body.sandbox ?? 'read-only',
      })
      const chat = {
        id: randomUUID(),
        title: 'New chat',
        provider,
        ...policy,
        historyMode: 'metadata',
        ...preferences(body, provider, this.transcripts, this.runs.web),
        createdAt: now(),
        updatedAt: now(),
        expiresAt: new Date(Date.now() + this.lifetime).toISOString(),
        revision: 1,
        state: 'empty',
        activeRunId: null,
        latestRunId: null,
        lastCompletedRunId: null,
        latestStatus: null,
        pendingRequests: 0,
        seq: 0,
        ordinal: 0,
        pid: null,
        account: null,
        threadId: null,
      }
      this.db
        .prepare('INSERT INTO conversations(id,client,root,data,updated,expires) VALUES(?,?,?,?,?,?)')
        .run(chat.id, appId(client), this.root, JSON.stringify(chat), chat.updatedAt, chat.expiresAt)
      this.remember(retry, chat.id)
      return view(chat)
    })
  }
  get(client, id) {
    return view(this.load(id, client))
  }
  visible(chat, roots) {
    try {
      checkWorkspace(chat.workspace, roots)
      return true
    } catch (e) {
      if (e.code === 'WORKSPACE_DENIED') return false
      throw e
    }
  }
  list(client, { provider, cursor, limit = 30 }) {
    const scope = ['chat', this.root, appId(client), provider]
    const [date, last] = cursor ? this.decode(scope, cursor) : ['~', '']
    const { roots } = this.runs.policy(client)
    const rows = this.db
      .prepare(
        `SELECT data FROM conversations WHERE client=? AND root=?
        AND (pid IS NOT NULL OR expires>?) AND (updated,id)<(?,?)
        ORDER BY updated DESC,id DESC`,
      )
      .all(appId(client), this.root, now(), date, last)
    const chats = rows
      .map((r) => JSON.parse(r.data))
      .filter((c) => (!provider || provider === c.provider) && this.visible(c, roots))
    const conversations = chats.slice(0, limit).map(view)
    const end = conversations.at(-1)
    return {
      conversations,
      nextCursor: chats.length > limit ? this.cursor(scope, [end.updatedAt, end.id]) : null,
    }
  }
  update(client, id, body) {
    return this.tx(() => {
      const chat = this.load(id, client)
      if (chat.pid) throw busy()
      sameRevision(chat, body.expectedRevision)
      const policy = selectWorkspace(this.runs.policy(client), body, chat)
      if (
        (chat.inspectTools && body.inspectTools === false) ||
        (chat.historyMode === 'transcript' && body.historyMode === 'metadata')
      ) {
        this.db.prepare('DELETE FROM chat_activity WHERE chat=?').run(id)
        chat.activityEpoch = randomUUID()
      }
      Object.assign(chat, policy, preferences(body, chat.provider, this.transcripts, this.runs.web))
      for (const field of ['effort', 'contextWindow']) if (chat[field] === null) delete chat[field]
      if (body.historyMode === 'metadata') {
        this.db.prepare('DELETE FROM chat_bodies WHERE chat=?').run(id)
        this.db.prepare('UPDATE chat_messages SET truncated=0 WHERE chat=?').run(id)
      }
      chat.updatedAt = now()
      chat.revision++
      this.write(chat)
      return view(chat)
    })
  }
  async verify(chat) {
    if (chat.account)
      await this.runs.use(
        async (rpc) => {
          if (!rpc.accountKey || rpc.accountKey !== chat.account)
            throw new Problem(403, 'Original Codex account required.', 'ACCOUNT_CHANGED')
        },
        { workspace: chat.workspace, sandbox: 'read-only' },
      )
  }
  async messages(client, id, { older, newer, limit = 30 }) {
    if (older && newer) throw new Problem(400, 'Choose older or newer.')
    const current = this.load(id, client)
    await this.verify(current)
    const chat = this.load(id, client)
    if (chat.account !== current.account) throw conflict('ACCOUNT_CHANGED', 'Refresh this conversation.')
    const scope = ['messages', appId(client), id]
    const anchor = older || newer ? this.decode(scope, older || newer) : chat.seq + 1
    const { first, last } = this.db
      .prepare('SELECT min(seq) AS first,max(seq) AS last FROM chat_messages WHERE chat=?')
      .get(id)
    const rows = this.db
      .prepare(
        `SELECT m.*,b.text,json_extract(r.info,'$.status') AS status
      FROM chat_messages m JOIN managed_runs r ON r.id=m.run LEFT JOIN chat_bodies b ON b.id=m.id AND m.created>=?
      WHERE m.chat=? AND m.seq ${newer ? '>' : '<'} ? ORDER BY m.seq ${newer ? 'ASC' : 'DESC'} LIMIT ?`,
      )
      .all(new Date(Date.now() - this.lifetime).toISOString(), id, anchor, limit)
    if (!newer) rows.reverse()
    const messages = rows.map((row) => ({
      id: row.id,
      conversationId: id,
      runId: row.run,
      seq: row.seq,
      kind: row.kind,
      role: row.kind === 'reply' ? 'assistant' : 'user',
      createdAt: row.created,
      status: row.status,
      contentAvailable: row.text !== null,
      ...(row.text !== null && { text: row.text }),
      ...(row.truncated && { truncated: true }),
    }))
    return {
      messages,
      olderCursor: rows[0]?.seq > first ? this.cursor(scope, rows[0].seq) : null,
      newerCursor: last ? this.cursor(scope, rows.at(-1)?.seq ?? anchor) : null,
      hasGaps: chat.seq > 0 && first !== 1,
    }
  }

  claim(client, id, body, key) {
    const retry = this.retry(client, id, key, body)
    if (retry.existing) {
      const row = this.db
        .prepare(
          `SELECT r.info,m.id FROM managed_runs r
        LEFT JOIN chat_messages m ON m.run=r.id AND m.kind='prompt' WHERE r.id=? AND r.chat=?`,
        )
        .get(retry.existing.run, id)
      if (!row) {
        const c = this.db.prepare('SELECT pid FROM conversations WHERE id=?').get(id)
        if (c?.pid)
          throw new Problem(409, 'Start pending. Retry with the same key.', 'SUBMISSION_PENDING', 1)
        throw unavailable()
      }
      if (!row.id) {
        if (
          this.db
            .prepare('SELECT 1 FROM managed_runs WHERE id=? AND finished IS NULL')
            .get(retry.existing.run)
        )
          throw new Problem(409, 'Start pending. Retry with the same key.', 'SUBMISSION_PENDING', 1)
        throw uncertain()
      }
      return { replay: retry.existing.run, messageId: row.id }
    }
    const chat = this.load(id, client)
    if (chat.pid) throw busy()
    if (chat.state === 'needs_recovery') throw uncertain()
    sameRevision(chat, body.expectedRevision)
    this.capacity(appId(client))
    chat.state = 'starting'
    chat.pid = process.pid
    chat.activeRunId = randomUUID()
    this.write(chat)
    this.remember(retry, id, chat.activeRunId)
    return { chat, runId: chat.activeRunId, messageId: randomUUID() }
  }
  async send(client, id, body, key) {
    const attempt = this.tx(() => this.claim(client, id, body, key))
    if (attempt.replay) {
      const chat = this.load(id, client)
      await this.verify(chat)
      return { info: this.runs.get(attempt.replay, client).info, messageId: attempt.messageId }
    }
    const { chat, messageId } = attempt
    try {
      const info = await this.runs.create(
        {
          model: chat.model,
          effort: chat.effort,
          contextWindow: chat.contextWindow,
          sandbox: chat.sandbox,
          ...(chat.approvedWeb && { webSearch: 'approved' }),
          ...body,
          workspace: chat.workspace,
          provider: chat.provider,
          persist: true,
          previousRunId: chat.latestRunId ?? undefined,
        },
        client,
        attempt,
      )
      return { info, messageId }
    } catch (err) {
      // Only a pre-dispatch refusal is safe to retry automatically.
      this.tx(() => {
        const row = this.db
          .prepare('SELECT data FROM conversations WHERE id=? AND pid=?')
          .get(id, process.pid)
        if (!row) return
        const current = JSON.parse(row.data)
        if (current.activeRunId === attempt.runId) {
          this.interrupted(current)
          if (attempt.bindingMismatch) {
            current.state = 'needs_recovery'
            current.revision++
            this.write(current)
          }
        }
      })
      if (attempt.dispatched) throw uncertain()
      throw err
    }
  }
  release(chat) {
    this.db.prepare('DELETE FROM chat_retries WHERE run=?').run(chat.activeRunId)
    Object.assign(chat, { pid: null, activeRunId: null, state: chat.latestRunId ? 'idle' : 'empty' })
    this.write(chat)
  }
  active(info) {
    const row = this.db
      .prepare('SELECT data FROM conversations WHERE id=? AND pid=?')
      .get(info.conversationId, process.pid)
    const chat = row && JSON.parse(row.data)
    if (!chat || chat.activeRunId !== info.id) throw conflict('STALE_RUN', 'No longer the active run.')
    return chat
  }
  begin(info, account) {
    this.tx(() => {
      const chat = this.active(info)
      if (chat.threadId && (chat.threadId !== info.threadId || chat.account !== account))
        throw conflict('THREAD_CONFLICT', 'The conversation binding changed.')
      chat.threadId = info.threadId
      chat.account = account
      chat.latestRunId = info.id
      chat.latestStatus = 'running'
      chat.ordinal++
      chat.model ??= info.model
      chat.sandbox = info.sandbox
      this.write(chat)
      this.db
        .prepare('INSERT INTO managed_runs(id,chat,info) VALUES(?,?,?)')
        .run(info.id, chat.id, metadata(info))
    })
  }
  capacity(client) {
    // Reserve one slot for each in-flight answer and starting prompt.
    const { n } = this.db
      .prepare(
        `SELECT count(*) AS n FROM chat_messages m JOIN conversations c ON c.id=m.chat WHERE client=?`,
      )
      .get(client)
    const { active } = this.db
      .prepare('SELECT count(*) AS active FROM conversations WHERE client=? AND pid IS NOT NULL')
      .get(client)
    if (n + 2 * (active + 1) > 50000)
      throw new Problem(429, 'Delete unused chat history before continuing.', 'MESSAGE_LIMIT')
  }
  append(chat, client, run, kind, id, text) {
    const seq = ++chat.seq
    this.db
      .prepare('INSERT INTO chat_messages(chat,seq,id,run,kind,created) VALUES(?,?,?,?,?,?)')
      .run(chat.id, seq, id, run, kind, now())
    if (chat.historyMode !== 'transcript' || !this.transcripts) return
    const { allBytes, chatBytes } = this.db
      .prepare(
        `SELECT coalesce(sum(size),0) AS allBytes,
      coalesce(sum(CASE WHEN chat=? THEN size END),0) AS chatBytes FROM chat_bodies WHERE client=?`,
      )
      .get(chat.id, client)
    const limit = Math.max(0, Math.min(256 * 1024, 8 * MiB - chatBytes, 64 * MiB - allBytes))
    const bytes = Buffer.from(text)
    if (bytes.length > limit) this.db.prepare('UPDATE chat_messages SET truncated=1 WHERE id=?').run(id)
    if (limit) {
      // Stream mode drops an incomplete UTF-8 suffix at the size boundary.
      const content = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, limit), {
        stream: true,
      })
      this.db
        .prepare('INSERT INTO chat_bodies VALUES(?,?,?,?,?)')
        .run(id, client, chat.id, Buffer.byteLength(content), content)
    }
  }
  accepted(info, client, messageId, prompt) {
    this.tx(() => {
      const chat = this.active(info)
      this.append(chat, client, info.id, 'prompt', messageId, prompt)
      chat.state = 'running'
      chat.updatedAt = now()
      chat.revision++
      this.db.prepare('UPDATE managed_runs SET info=? WHERE id=?').run(metadata(info), info.id)
      this.write(chat)
    })
  }
  steered(info, client, messageId, text) {
    this.tx(() => {
      const chat = this.active(info)
      this.append(chat, client, info.id, 'steer', messageId, text)
      chat.updatedAt = now()
      chat.revision++
      this.write(chat)
    })
  }
  progress(info) {
    this.tx(() => {
      const chat = this.active(info)
      chat.pendingRequests = info.pendingRequests
      chat.latestStatus = info.status
      this.db.prepare('UPDATE managed_runs SET info=? WHERE id=?').run(metadata(info), info.id)
      this.write(chat)
    })
  }
  finish(chat, info, confirmed, client) {
    if (info.status === 'completed') {
      if (typeof info.output === 'string')
        this.append(chat, client, info.id, 'reply', randomUUID(), info.output)
      chat.lastCompletedRunId = info.id
    }
    Object.assign(chat, {
      pid: null,
      activeRunId: null,
      pendingRequests: 0,
      latestStatus: info.status,
      state: confirmed ? 'idle' : 'needs_recovery',
      updatedAt: now(),
      expiresAt: new Date(Date.now() + this.lifetime).toISOString(),
    })
    chat.revision++
    this.db
      .prepare('UPDATE managed_runs SET info=?,finished=? WHERE id=?')
      .run(metadata(info), Date.now(), info.id)
    this.write(chat)
  }
  readActivity(chat, id) {
    if (!this.transcripts || !chat.inspectTools || chat.historyMode !== 'transcript') return
    const row = this.db
      .prepare('SELECT body FROM chat_activity WHERE run=? AND chat=? AND created>=?')
      .get(id, chat.id, Date.now() - this.lifetime)
    if (row) return JSON.parse(row.body)
  }
  settle(info, client, confirmed, activity) {
    // Checkpoint before notifying listeners of the terminal event.
    this.tx(() => {
      const chat = this.active(info)
      this.finish(chat, { ...info, lastEventId: info.lastEventId + 1 }, confirmed, client)
      if (
        !this.transcripts ||
        !activity?.inspectTools ||
        !chat.inspectTools ||
        chat.historyMode !== 'transcript'
      )
        return
      const body = JSON.stringify(activity)
      this.db
        .prepare('INSERT INTO chat_activity VALUES (?,?,?,?,?,?)')
        .run(info.id, chat.id, client, Date.now(), Buffer.byteLength(body), body)
      // Bound inspection storage independently of the transcript budget.
      this.db
        .prepare(
          `DELETE FROM chat_activity WHERE run IN
        (SELECT run FROM (SELECT run,sum(size) OVER (ORDER BY created DESC,rowid DESC) AS total
          FROM chat_activity WHERE client=?) WHERE total>?)`,
        )
        .run(client, 16 * MiB)
    })
  }
  async steer(client, id, { expectedRunId, ...body }) {
    const chat = this.load(id, client)
    if (chat.activeRunId !== expectedRunId || chat.state !== 'running')
      throw conflict('STALE_RUN', 'Refresh the chat. The expected run is no longer active.')
    const run = this.runs.get(expectedRunId, client)
    const messageId = randomUUID()
    try {
      await run.steer(body, { messageId })
    } catch (err) {
      if (err.statusCode === 409 && (run.info.status !== 'running' || err.code === 'TURN_CONFLICT'))
        throw conflict('STALE_RUN', 'Refresh the chat. The expected run is no longer active.')
      throw err
    }
    return { conversationId: id, messageId, runId: expectedRunId }
  }
  // Managed cached results must be checked against the shared database so
  // deletion on a different port also invalidates this worker's copy.
  read(id, client) {
    const row = this.db
      .prepare(
        `SELECT r.info,r.finished,c.data FROM managed_runs r JOIN conversations c ON c.id=r.chat
      WHERE r.id=? AND c.client=? AND c.root=? AND (c.pid IS NOT NULL OR c.expires>?)`,
      )
      .get(id, appId(client), this.root, now())
    if (!row) return
    const chat = JSON.parse(row.data)
    if (!this.visible(chat, this.runs.policy(client).roots)) return
    if (!row.finished && !this.runs.records.has(id))
      throw conflict('WORKER_UNAVAILABLE', 'Use the server that owns the active run.')
    return { info: this.runs.history.restore(row.info), accountKey: chat.account }
  }
  recent(client) {
    const { roots } = this.runs.policy(client)
    return this.db
      .prepare(
        `SELECT r.info FROM managed_runs r JOIN conversations c ON c.id=r.chat
      WHERE c.client=? AND c.root=? AND r.finished IS NOT NULL AND (c.pid IS NOT NULL OR c.expires>?)
      ORDER BY r.finished DESC LIMIT 100`,
      )
      .all(appId(client), this.root, now())
      .map((r) => this.runs.history.restore(r.info))
      .filter((info) => this.visible(info, roots))
  }
  delete(client, id, { expectedRevision, deleteLogs = false }) {
    const ids = this.tx(() => {
      const chat = this.load(id, client)
      if (chat.pid) throw busy()
      sameRevision(chat, expectedRevision)
      const ids = this.db.prepare('SELECT id FROM managed_runs WHERE chat=?').all(id)
      this.db.prepare('DELETE FROM conversations WHERE id=?').run(id)
      return ids
    })
    let logsDeleted = 0,
      logFailures = 0
    for (const { id: runId } of ids) {
      this.runs.records.delete(runId)
      if (deleteLogs) {
        try {
          if (this.runs.history.deleteLog(runId)) logsDeleted++
        } catch {
          logFailures++
        }
      }
    }
    return {
      deleted: true,
      runsDeleted: ids.length,
      logsDeleted,
      logFailures,
      notice:
        'Removed Steerwick records only. Codex threads, provider data, workspace changes, independent copies, logs and temporary retry digests may remain.',
    }
  }
  prune(cutoff) {
    this.tx(() => {
      this.recover()
      // Shortening retention also applies to existing chats. Renaming a
      // chat must never extend the clock. Do not lengthen an earlier expiry.
      const idle = this.db
        .prepare(
          `SELECT c.data,r.finished,c.expires FROM conversations c
        LEFT JOIN managed_runs r ON r.id=json_extract(c.data,'$.latestRunId')
        WHERE c.pid IS NULL`,
        )
        .all()
      for (const { data, finished, expires } of idle) {
        const chat = JSON.parse(data)
        const maximum = (finished ?? Date.parse(chat.createdAt)) + this.lifetime
        if (maximum < Date.parse(expires)) {
          chat.expiresAt = new Date(maximum).toISOString()
          this.write(chat)
        }
      }
      this.db.prepare('DELETE FROM chat_activity WHERE created<?').run(cutoff)
      this.db.prepare('DELETE FROM conversations WHERE pid IS NULL AND expires<=?').run(now())
      this.db.prepare('DELETE FROM chat_retries WHERE expires<=?').run(Date.now())
      this.db
        .prepare(
          `DELETE FROM managed_runs WHERE finished<? AND id NOT IN
        (SELECT json_extract(data,'$.latestRunId') FROM conversations WHERE thread IS NOT NULL)`,
        )
        .run(cutoff)
      this.db
        .prepare('DELETE FROM chat_bodies WHERE id IN (SELECT id FROM chat_messages WHERE created<?)')
        .run(new Date(cutoff).toISOString())
    })
  }
}
