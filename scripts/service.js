import { spawn } from 'node:child_process'
import { openSync, closeSync, readFileSync, constants } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { resolvePaths, preparePaths } from '../src/paths.js'
import { join } from 'node:path'

const paths = resolvePaths()
const { root, port, stateDir, legacy } = paths
const url = 'http://127.0.0.1:' + port
async function active() {
  for (const dir of [stateDir, legacy].filter(Boolean))
    try {
      const info = JSON.parse(readFileSync(join(dir, port + '.json'), 'utf8'))
      if (!/^[a-f0-9]{32}$/.test(info.instance)) continue
      const health = await fetch(url + '/health', {
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      })
      if (
        health.ok &&
        health.headers.get('x-server-instance') === info.instance &&
        Number.isSafeInteger(info.pid) &&
        info.pid > 1
      )
        return info.pid
    } catch {}
}
const pid = await active()
if (process.argv[2] === 'stop') {
  if (!pid) console.log('No matching local server at ' + url)
  else {
    process.kill(pid, 'SIGTERM')
    for (let i = 0; i < 50 && (await active()); i++) await delay(100)
    if (await active()) throw Error('Server is still stopping.')
    console.log('Stopped ' + url)
  }
} else if (pid) console.log('Already running at ' + url + '/docs')
else {
  const { logs } = preparePaths(paths)
  const fd = openSync(
    join(logs, 'server.log'),
    constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  )
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  child.unref()
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    await delay(100)
    if ((await active()) === child.pid) {
      console.log('Running at ' + url + '/docs (PID ' + child.pid + ')')
      process.exit(0)
    }
  }
  throw Error('Could not start the local server. Check ' + join(logs, 'server.log'))
}
