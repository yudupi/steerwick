import { realpathSync, closeSync, mkdirSync, openSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Problem } from './problem.js'

const day = 86400000
const activityFile = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jsonl$/

// Never persist prompts, answers, tool payloads, approval details or upstream errors.
export function metadata(run) {
  const fields = [
    'id',
    'conversationId',
    'previousRunId',
    'ordinal',
    'actualModel',
    'contextWindow',
    'threadId',
    'workspace',
    'sandbox',
    'turnId',
    'provider',
    'model',
    'effort',
    'persist',
    'status',
    'startedAt',
    'finishedAt',
    'lastEventId',
    'executionTimeoutSeconds',
    'usage',
    'turnUsage',
    'skillReads',
    'webSearch',
    'webTools',
    'errorCode',
  ]
  return JSON.stringify(Object.fromEntries(fields.map((key) => [key, run[key]])))
}

export class RunHistory {
  constructor({ stateDir, logs, workspace, historyDays, logDays }) {
    this.workspace = realpathSync.native(workspace)
    this.logs = logs
    this.historyDays = historyDays
    this.logDays = logDays
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const path = join(stateDir, 'runs.sqlite')
    closeSync(openSync(path, 'a', 0o600))
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS saved_runs (
        id TEXT PRIMARY KEY, client TEXT NOT NULL, workspace TEXT NOT NULL,
        account TEXT, info TEXT NOT NULL, latest INTEGER NOT NULL, pid INTEGER,
        finished INTEGER
      );
      CREATE INDEX IF NOT EXISTS by_owner ON saved_runs(client, workspace);
      CREATE INDEX IF NOT EXISTS by_finish ON saved_runs(finished);
    `)
    this.recover()
  }

  // Other locally running ports can share the database. Never take ownership of
  // a live worker or send commands when recovering abandoned runs.
  recover() {
    for (const { id, info, pid } of this.db
      .prepare('SELECT id, info, pid FROM saved_runs WHERE pid IS NOT NULL')
      .all()) {
      try {
        process.kill(pid, 0)
        continue
      } catch (error) {
        if (error.code !== 'ESRCH') continue
      }
      const recovered = JSON.parse(info)
      Object.assign(recovered, {
        status: 'interrupted',
        errorCode: 'RUN_INTERRUPTED',
        finishedAt: new Date().toISOString(),
      })
      this.db
        .prepare('UPDATE saved_runs SET info=?, pid=NULL, finished=? WHERE id=? AND pid=?')
        .run(metadata(recovered), Date.now(), id, pid)
    }
  }

  read(id, client) {
    const row = this.db
      .prepare(
        'SELECT info, account FROM saved_runs WHERE id=? AND client=? AND workspace=? AND pid IS NULL',
      )
      .get(id, client, this.workspace)
    if (row) return { accountKey: row.account, info: this.restore(row.info) }
  }

  restore(data) {
    // The SQL workspace column scopes records to the server that created them.
    // Older records have no per-turn mode. Resume those conservatively.
    return {
      turnId: '',
      workspace: this.workspace,
      sandbox: 'read-only',
      ...JSON.parse(data),
      restored: true,
      pendingRequests: 0,
    }
  }

  list(client) {
    return this.db
      .prepare(
        'SELECT info FROM saved_runs WHERE client=? AND workspace=? AND pid IS NULL ORDER BY rowid DESC LIMIT 100',
      )
      .all(client, this.workspace)
      .map((row) => this.restore(row.info))
  }

  isLatest(id, client) {
    return !!this.db
      .prepare(
        'SELECT 1 FROM saved_runs WHERE id=? AND client=? AND workspace=? AND latest=1 AND pid IS NULL',
      )
      .get(id, client, this.workspace)
  }

  // Claim the previous turn before sending turn/start. Even another process must
  // not start a concurrent continuation. Deleting the new run never reopens the old one.
  begin(info, client, accountKey, previousId) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (previousId) {
        const changed = this.db
          .prepare(
            'UPDATE saved_runs SET latest=0 WHERE id=? AND client=? AND workspace=? AND latest=1 AND pid IS NULL',
          )
          .run(previousId, client, this.workspace)
        if (!changed.changes) throw new Problem(409, 'Only the latest saved turn can be resumed.')
      }
      this.db
        .prepare(
          'INSERT INTO saved_runs(id, client, workspace, account, info, latest, pid) VALUES(?,?,?,?,?,1,?)',
        )
        .run(info.id, client, this.workspace, accountKey, metadata({ ...info, turnId: '' }), process.pid)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  save(info) {
    try {
      this.db
        .prepare('UPDATE saved_runs SET info=?, pid=?, finished=? WHERE id=?')
        .run(
          metadata(info),
          info.finishedAt ? null : process.pid,
          info.finishedAt ? Date.parse(info.finishedAt) : null,
          info.id,
        )
    } catch {
      // A disk fault must never prevent settling a turn and freeing the worker.
      console.error('Cannot checkpoint saved run ' + info.id)
    }
  }

  deleteLog(id) {
    const name = id + '.jsonl'
    if (typeof id !== 'string' || !activityFile.test(name)) throw new Problem(400, 'Invalid run ID.')
    try {
      rmSync(join(this.logs, name))
      return true
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      return false
    }
  }

  delete(id, client, deleteLog) {
    const name = id + '.jsonl'
    if (typeof id !== 'string' || !activityFile.test(name)) throw new Problem(400, 'Invalid run ID.')
    if (deleteLog) this.deleteLog(id)
    this.db
      .prepare('DELETE FROM saved_runs WHERE id=? AND client=? AND workspace=? AND pid IS NULL')
      .run(id, client, this.workspace)
  }

  prune(active) {
    const cutoff = Date.now() - this.historyDays * day
    this.db.prepare('DELETE FROM saved_runs WHERE finished < ?').run(cutoff)
    if (this.logDays) {
      const logCutoff = Date.now() - this.logDays * day
      for (const name of readdirSync(this.logs)) {
        if (!activityFile.test(name) || active.has(name.slice(0, -6))) continue
        const path = join(this.logs, name)
        const stat = statSync(path, { throwIfNoEntry: false })
        if (stat?.isFile() && stat.mtimeMs < logCutoff) rmSync(path, { force: true })
      }
    }
    return cutoff
  }

  close() {
    this.db.close()
  }
}
