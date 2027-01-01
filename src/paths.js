import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { webPolicy } from './web.js'
import { directory, inside, sandboxes } from './workspaces.js'

export const projectRoot = realpathSync(fileURLToPath(new URL('../', import.meta.url)))

function integer(value, max, name, min = 1) {
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
    throw Error('Use a whole number from ' + min + ' to ' + max + ' for ' + name + '.')
  return Number(value)
}

// Saved conversations are tied to the physical workspace. Reuse existing
// installations in place, without copying private state or rotating tokens.
export function resolvePaths(input = process.env, root = projectRoot, userHome = homedir()) {
  const current = join(userHome, '.steerwick')
  const previous = join(userHome, '.codex-headless')
  const installed = (dir) => existsSync(join(dir, 'state')) || existsSync(join(dir, 'workspace'))
  const home = installed(previous) && !installed(current) ? previous : current
  const env = { ...input }
  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith('HEADLESS_')) env['STEERWICK_' + key.slice(9)] ??= value
  }
  const stateDir = resolve(env.STEERWICK_STATE_DIR ?? join(home, 'state'))
  const workspace = resolve(env.STEERWICK_WORKSPACE ?? join(home, 'workspace'))
  if (env.STEERWICK_STATE_DIR === '' || env.STEERWICK_WORKSPACE === '')
    throw Error('Empty state or workspace path.')
  const sandbox = env.STEERWICK_SANDBOX ?? 'read-only'
  if (!sandboxes.includes(sandbox)) throw Error('Unsupported STEERWICK_SANDBOX.')
  return {
    root,
    stateDir,
    workspace,
    sandbox,
    manualRequests: env.STEERWICK_MANUAL_REQUESTS === '1',
    web: webPolicy(env),
    autoSkills: env.STEERWICK_AUTO_SKILLS === '1',
    transcripts: env.STEERWICK_TRANSCRIPTS !== '0',
    extraRoots: env.STEERWICK_WORKSPACE_ROOTS?.split(delimiter) ?? [],
    customWorkspace: env.STEERWICK_WORKSPACE !== undefined,
    legacy: env.STEERWICK_STATE_DIR === undefined ? join(root, '.local') : null,
    logs: join(stateDir, 'logs'),
    port: integer(env.PORT ?? 8787, 65535, 'PORT'),
    maxRunSeconds: integer(env.STEERWICK_MAX_RUN_SECONDS ?? 3600, 86400, 'STEERWICK_MAX_RUN_SECONDS'),
    uploadSeconds: integer(env.STEERWICK_UPLOAD_SECONDS ?? 900, 86400, 'STEERWICK_UPLOAD_SECONDS'),
    historyDays: integer(env.STEERWICK_HISTORY_DAYS ?? 30, 3650, 'STEERWICK_HISTORY_DAYS'),
    logDays: integer(env.STEERWICK_LOG_DAYS ?? 0, 3650, 'STEERWICK_LOG_DAYS', 0),
  }
}

function privateEntry(path, directory) {
  const entry = lstatSync(path)
  if (
    !(directory ? entry.isDirectory() : entry.isFile() && entry.nlink === 1) ||
    (process.getuid && entry.uid !== process.getuid()) ||
    entry.mode & 0o077
  )
    throw Error('Private state must be owner-only. Check file permissions in the developer guide.')
}

export function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  privateEntry(path, true)
  return realpathSync(path)
}

// Compare physical paths to catch symlinks anywhere in a directory chain.
export function preparePaths(paths = resolvePaths()) {
  const workspace = paths.customWorkspace ? directory(paths.workspace) : privateDir(paths.workspace)
  const workspaceRoots = [...new Set([workspace, ...(paths.extraRoots ?? []).map(directory)])]
  const stateDir = privateDir(paths.stateDir)
  validateRoots(workspaceRoots, stateDir, paths.root)
  return { ...paths, stateDir, workspace, workspaceRoots, logs: privateDir(join(stateDir, 'logs')) }
}

export function validateRoots(roots, stateDir, root) {
  const denied = [
    stateDir,
    join(root, '.local'),
    join(root, 'logs'),
    resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex')),
  ]
  if (
    denied.some((path) => {
      const dir = existsSync(path) ? realpathSync(path) : path
      return roots.some((workspace) => inside(dir, workspace) || inside(workspace, dir))
    })
  )
    throw Error('Choose a workspace separate from private state, legacy logs and Codex credentials.')
}

function readToken(file) {
  privateEntry(dirname(file), true)
  privateEntry(file, false)
  const token = readFileSync(file, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid local token file.')
  return token
}

function legacyFile({ legacy, stateDir }) {
  if (!legacy || existsSync(join(stateDir, 'initialized'))) return
  const file = join(legacy, 'token')
  if (existsSync(file)) return file
}

export function readOwner(paths = resolvePaths()) {
  const file = join(paths.stateDir, 'token')
  const source = existsSync(file) ? file : legacyFile(paths)
  if (!source) throw Error('Start the server with npm run up first.')
  return readToken(source)
}

export function ensureOwner(paths) {
  const file = join(paths.stateDir, 'token')
  if (!existsSync(file)) {
    const source = legacyFile(paths)
    const token = source ? readToken(source) : randomBytes(32).toString('hex')
    writeFileSync(file, token + '\n', { mode: 0o600, flag: 'wx' })
  }
  const token = readToken(file)
  const marker = join(paths.stateDir, 'initialized')
  if (!existsSync(marker)) writeFileSync(marker, '1\n', { mode: 0o600, flag: 'wx' })
  return token
}
