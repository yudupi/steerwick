import { closeSync, existsSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Problem } from './problem.js'

// Only normalized subscriptionQuota results enter this database. It is separate
// from the CLI's private state and never seeds the live cache after a restart.
class QuotaHistory {
  constructor(logs) {
    this.path = join(logs, 'quota.sqlite')
  }
  database() {
    if (this.db) return this.db
    closeSync(openSync(this.path, 'a', 0o600))
    const db = new DatabaseSync(this.path)
    try {
      db.exec(`
        PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS account_samples (
          account TEXT NOT NULL,
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          snapshot TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS by_account ON account_samples(account,id);
        CREATE TRIGGER IF NOT EXISTS trim_account_samples AFTER INSERT ON account_samples
        BEGIN
          DELETE FROM account_samples WHERE id <= NEW.id - 43200;
        END;
      `)
      this.db = db
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
  // Legacy samples have no owner. Keep them out of account-specific queries.
  clear() {
    try {
      this.database().exec('DELETE FROM account_samples; DROP TABLE IF EXISTS samples;')
      return { deleted: true }
    } catch {
      throw new Problem(503, 'Quota history cannot be cleared.', 'HISTORY_UNAVAILABLE')
    }
  }
  append(quota) {
    if (!this.accountKey) return
    try {
      this.database()
        .prepare('INSERT INTO account_samples(account,snapshot) VALUES (?,?)')
        .run(this.accountKey, JSON.stringify(quota))
    } catch {
      // A local disk failure must not hide a valid remote reading.
      console.error('Could not record Codex quota history.')
    }
  }
  page({ limit = 100, before = Number.MAX_SAFE_INTEGER } = {}) {
    try {
      if (!this.accountKey) return { samples: [], nextBefore: null }
      const rows = this.database()
        .prepare(
          'SELECT id, snapshot FROM account_samples WHERE account = ? AND id < ? ORDER BY id DESC LIMIT ?',
        )
        .all(this.accountKey, before, limit + 1)
      const more = rows.length > limit
      if (more) rows.pop()
      return {
        samples: rows.map((row) => JSON.parse(row.snapshot)),
        nextBefore: more ? rows.at(-1).id : null,
      }
    } catch {
      throw new Problem(503, 'Quota history is unavailable.')
    }
  }
  close() {
    this.db?.close()
  }
}

export class QuotaMonitor {
  listeners = new Set()
  invalidated = false
  closed = false
  constructor(read, logs, intervalMs = 60000) {
    this.read = read
    this.history = new QuotaHistory(logs)
    this.intervalMs = intervalMs
  }

  observeAccount(key) {
    if (!key) return this.forgetAccount()
    if (this.loginKey && this.loginKey !== key) this.forgetAccount()
    this.loginKey = key
  }
  identify({ accountKey, quotaKey = accountKey }) {
    this.observeAccount(accountKey)
    if (!accountKey) return
    if (this.history.accountKey && this.history.accountKey !== quotaKey) {
      this.forgetAccount()
      this.loginKey = accountKey
    }
    this.history.accountKey = quotaKey
    this.verifiedUntil = Date.now() + 60000
  }
  forgetAccount() {
    this.latest = null
    this.loginKey = null
    this.history.accountKey = null
    this.verifiedUntil = 0
    // Existing streams belong to the previous login. Require a fresh connection.
    this.broadcast(null)
    this.listeners.clear()
    this.schedule()
  }
  // A history lookup can require an identity check. Share the remote request
  // with live refreshes, without adding a sample just for paging through data.
  readOnce() {
    this.checking ??= this.read().finally(() => {
      this.checking = null
    })
    return this.checking
  }
  async page(query) {
    if (!existsSync(this.history.path)) return { samples: [], nextBefore: null }
    if (!this.history.accountKey || Date.now() >= this.verifiedUntil) {
      if (this.pending) await this.pending
      else {
        const reading = await this.readOnce()
        if (!reading.accountKey || reading.accountKey !== this.loginKey)
          throw new Problem(403, 'Cannot confirm quota account.', 'ACCOUNT_UNCONFIRMED')
        this.identify(reading)
      }
    }
    return this.history.page(query)
  }

  async get(refresh = false) {
    if (this.closed) throw new Problem(503, 'Quota monitor stopped.')
    if (this.pending) return this.pending
    if (!refresh && this.latest && Date.now() < this.expires) return this.latest
    clearTimeout(this.debounce)
    this.debounce = null
    clearTimeout(this.poll)
    this.pending = this.refresh().finally(() => {
      this.pending = null
      if (this.invalidated) this.invalidate(true)
      else this.schedule()
    })
    return this.pending
  }

  async refresh() {
    try {
      // If Codex invalidates a read in flight, collect a newer snapshot before
      // publishing it. All concurrent callers share the same refresh.
      this.invalidated = false
      let reading = await this.readOnce()
      if (!this.closed && this.invalidated) {
        this.invalidated = false
        reading = await this.readOnce()
      }
      if (this.closed) throw new Problem(503, 'Quota monitor stopped.')
      // Bound request latency if changes keep coming. The timer will retry.
      if (this.invalidated) throw new Problem(503, 'Quota changed during refresh. Retry shortly.')
      const { accountKey, quota } = reading
      if (!accountKey || accountKey !== this.loginKey)
        throw new Problem(403, 'Cannot confirm quota account.', 'ACCOUNT_UNCONFIRMED')
      this.identify(reading)
      this.latest = quota
      const now = Date.now()
      this.expires = now + this.intervalMs
      for (const window of [quota.fiveHour, quota.weekly]) {
        const reset = Date.parse(window?.resetsAt)
        if (reset > now) this.expires = Math.min(this.expires, reset)
      }
      this.history.append(quota)
      this.broadcast({ type: 'quota.snapshot', quota })
      return quota
    } catch (error) {
      this.latest = null
      if (error.statusCode === 403) this.forgetAccount()
      this.broadcast({
        type: 'quota.error',
        status: error.statusCode ?? 503,
        error: 'Quota refresh failed. Retrying while connected.',
      })
      throw error
    }
  }

  // Coalesce bursts of threadless account notifications and turn completions.
  invalidate(finished = false) {
    if (this.closed) return
    this.latest = null
    this.invalidated = true
    if (this.pending || this.debounce || (!finished && !this.listeners.size)) return
    clearTimeout(this.poll)
    this.debounce = setTimeout(() => {
      this.debounce = null
      this.get(true).catch(() => {})
    }, 500)
    this.debounce.unref()
  }

  schedule() {
    clearTimeout(this.poll)
    this.poll = null
    if (this.closed || !this.listeners.size || this.pending) return
    const delay = this.latest ? Math.max(1, this.expires - Date.now()) : this.intervalMs
    this.poll = setTimeout(() => this.get(true).catch(() => {}), delay)
    this.poll.unref()
  }
  subscribe(send) {
    this.listeners.add(send)
    this.schedule()
    return () => {
      this.listeners.delete(send)
      if (!this.listeners.size) this.schedule()
    }
  }
  broadcast(event) {
    for (const send of this.listeners) send(event)
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.debounce)
    clearTimeout(this.poll)
    this.broadcast(null)
    this.listeners.clear()
    this.history.close()
  }
}
