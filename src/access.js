import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { privateDir } from './paths.js'

export const scopes = Object.freeze([
  'quota:read',
  'monitor:read',
  'discovery:read',
  'runs:create',
  'runs:read',
  'runs:steer',
  'runs:cancel',
  'runs:delete',
  'uploads:write',
  'requests:read',
  'requests:respond',
])
const clientId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const digest = (token) => createHash('sha256').update(token).digest()

// One owner-only record per app. Re-read on each request so other local
// processes can revoke tokens without restarting the server.
export class Access {
  constructor(stateDir) {
    this.folder = privateDir(join(stateDir, 'clients'))
  }
  create(name, granted = ['quota:read']) {
    if (typeof name !== 'string' || !/^[\w .-]{1,80}$/.test(name) || !name.trim())
      throw Error('Use an app name with up to 80 letters, numbers, spaces, dots, dashes or underscores.')
    if (!Array.isArray(granted) || !granted.length || !granted.every((scope) => scopes.includes(scope)))
      throw Error('Specify comma-separated scopes from ' + scopes.join(', '))
    const id = randomUUID()
    const token = 'ch_' + id + '.' + randomBytes(32).toString('hex')
    const record = { id, name: name.trim(), scopes: [...new Set(granted)] }
    writeFileSync(
      join(this.folder, id + '.json'),
      JSON.stringify({ ...record, digest: digest(token).toString('hex') }) + '\n',
      { mode: 0o600, flag: 'wx' },
    )
    return { ...record, token }
  }
  #read(id) {
    if (!clientId.test(id)) return null
    try {
      const path = join(this.folder, id + '.json')
      const st = lstatSync(path)
      if (
        !st.isFile() ||
        st.nlink !== 1 ||
        st.mode & 0o077 ||
        (process.getuid && st.uid !== process.getuid())
      )
        return null
      const entry = JSON.parse(readFileSync(path, 'utf8'))
      if (
        entry.id !== id ||
        !Array.isArray(entry.scopes) ||
        !entry.scopes.every((s) => scopes.includes(s)) ||
        !/^[a-f0-9]{64}$/.test(entry.digest)
      )
        return null
      return entry
    } catch {
      return null
    }
  }
  authenticate(token) {
    const match = /^ch_([a-f0-9-]{36})\.[a-f0-9]{64}$/.exec(token)
    if (!match) return null
    const entry = this.#read(match[1])
    if (!entry || !timingSafeEqual(digest(token), Buffer.from(entry.digest, 'hex'))) return null
    return { id: entry.id, scopes: entry.scopes }
  }
  isActive(id) {
    return id === 'owner' || !!this.#read(id)
  }
  list() {
    return readdirSync(this.folder)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.#read(f.slice(0, -5)))
      .filter(Boolean)
      .map(({ id, name, scopes }) => ({ id, name, scopes }))
  }
  revoke(id) {
    if (!clientId.test(id)) throw Error('Expected a client id from token list.')
    try {
      unlinkSync(join(this.folder, id + '.json'))
    } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
    return true
  }
}
