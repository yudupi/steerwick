import { createHash } from 'node:crypto'
import { Problem } from './problem.js'

// Keep the normalized request out of memory once the turn has been accepted.
// Array order (including file order) matters, JSON object key order does not.
export function fingerprint(value) {
  function ordered(v, depth) {
    if (depth > 64) throw new Problem(400, 'Request nesting exceeds 64 levels.')
    if (v === null || typeof v !== 'object') return v
    if (Array.isArray(v)) return v.map((child) => ordered(child, depth + 1))
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((key) => [key, ordered(v[key], depth + 1)]),
    )
  }
  return createHash('sha256')
    .update(JSON.stringify(ordered(value, 0)))
    .digest('hex')
}

export class Starts {
  entries = new Map()
  constructor(runs) {
    this.runs = runs
  }

  async create(body, client, key) {
    if (key === undefined) return this.runs.create(body, client)
    const id = JSON.stringify([client.id ?? client, key])
    const digest = fingerprint(body)
    const now = Date.now()
    for (const [k, entry] of this.entries) {
      if (entry.expires <= now) this.entries.delete(k)
    }
    const previous = this.entries.get(id)
    if (previous) {
      if (previous.digest !== digest)
        throw new Problem(409, 'This key was already used with different input.', 'IDEMPOTENCY_CONFLICT')
      if (previous.pending) return previous.pending
      if (previous.uncertain)
        throw new Problem(
          409,
          'Earlier start outcome unknown. Check run state before starting again.',
          'START_UNCERTAIN',
        )
      try {
        return this.runs.get(previous.runId, client).info
      } catch (error) {
        if (error.statusCode !== 404) throw error
        throw new Problem(
          410,
          'Original run no longer retained. This key cannot start it again.',
          'RUN_EXPIRED',
        )
      }
    }
    if (this.entries.size >= 4096)
      throw new Problem(
        429,
        'Retry key capacity reached.',
        'IDEMPOTENCY_CAPACITY_EXCEEDED',
        Math.max(
          1,
          Math.ceil((Math.min(...Array.from(this.entries.values(), (e) => e.expires)) - now) / 1000),
        ),
      )
    const entry = { digest, expires: now + 86400000, pending: this.runs.create(body, client) }
    this.entries.set(id, entry)
    try {
      const run = await entry.pending
      entry.runId = run.id
      return run
    } catch (error) {
      // Refused starts may be retried. A transport failure can occur after turn/start.
      if (error.statusCode >= 400 && error.statusCode < 500) this.entries.delete(id)
      else entry.uncertain = true
      throw error
    } finally {
      delete entry.pending
    }
  }
}
