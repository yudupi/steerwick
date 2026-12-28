import { randomBytes } from 'node:crypto'
import { writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { Codex, resolveCodex } from './codex.js'
import { Runs } from './runs.js'
import { build } from './http.js'
import { preparePaths, ensureOwner } from './paths.js'
import { Access } from './access.js'

const paths = preparePaths()
const { workspace, stateDir, logs, sandbox, port, maxRunSeconds, historyDays, logDays, uploadSeconds } =
  paths
const token = ensureOwner(paths)
const access = new Access(stateDir)
const cliPath = resolveCodex()
const runs = new Runs({
  workspace,
  stateDir,
  logs,
  sandbox,
  maxRunSeconds,
  historyDays,
  logDays,
  uploadSeconds,
  manualRequests: process.env.HEADLESS_MANUAL_REQUESTS === '1',
  connect: (cwd, provider, model) => new Codex(cwd, provider, model, paths),
})
const instance = randomBytes(16).toString('hex')
const app = build({ runs, token, instance, access })
const url = await app.listen({ host: '127.0.0.1', port })
const pidFile = join(stateDir, port + '.json')
const temp = pidFile + '.' + instance
writeFileSync(temp, JSON.stringify({ pid: process.pid, instance }), { mode: 0o600, flag: 'wx' })
renameSync(temp, pidFile)
console.log('Codex Headless  ' + url + '/docs  ' + sandbox + '  ' + workspace + '  CLI ' + cliPath)
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    runs.close()
    await app.close()
  })
