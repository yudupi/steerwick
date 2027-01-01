import { randomBytes } from 'node:crypto'
import { writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { resolveCodex } from './codex.js'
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
  workspaceRoots: paths.workspaceRoots,
  stateDir,
  logs,
  sandbox,
  maxRunSeconds,
  historyDays,
  logDays,
  uploadSeconds,
  manualRequests: paths.manualRequests,
  web: paths.web,
  autoSkills: paths.autoSkills,
  transcripts: paths.transcripts,
})
const instance = randomBytes(16).toString('hex')
const app = build({ runs, token, instance, access, corsOrigins: process.env.STEERWICK_CORS_ORIGINS })
const url = await app.listen({ host: '127.0.0.1', port })
const pidFile = join(stateDir, port + '.json')
const temp = pidFile + '.' + instance
writeFileSync(temp, JSON.stringify({ pid: process.pid, instance }), { mode: 0o600, flag: 'wx' })
renameSync(temp, pidFile)
console.log('Steerwick  ' + url + '/docs  ' + sandbox + '  ' + workspace + '  CLI ' + cliPath)
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    runs.close()
    await app.close()
  })
