import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SteerwickClient } from 'steerwick-client'
import { readOwner, resolvePaths } from '../src/paths.js'

// Check the instance marker before sending a credential to a loopback port.
// This catches port conflicts and stale configurations, not hostile local users.
export async function localClient(paths = resolvePaths()) {
  const baseUrl = 'http://127.0.0.1:' + paths.port
  const health = await fetch(baseUrl + '/health', {
    signal: AbortSignal.timeout(3000),
    redirect: 'error',
  })
  const instance = health.headers.get('x-server-instance')
  await health.body?.cancel()
  const marker = JSON.parse(readFileSync(join(paths.stateDir, paths.port + '.json'), 'utf8'))
  if (!health.ok || !instance || marker.instance !== instance) throw Error('Unrecognized server.')
  return new SteerwickClient({
    token: process.env.STEERWICK_TOKEN ?? process.env.CODEX_HEADLESS_TOKEN ?? readOwner(paths),
    baseUrl,
  })
}
