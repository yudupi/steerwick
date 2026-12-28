import { localClient } from './local-client.js'
import { resolvePaths } from '../src/paths.js'
import { resolveCodex } from '../src/codex.js'
import pkg from '../package.json' with { type: 'json' }

// Keep diagnostics suitable for sharing. Never print environment, paths,
// authorization headers or CLI error output.
async function doctor() {
  console.log('Codex Headless ' + pkg.version + '  ·  Node ' + process.version)
  let port
  try {
    port = resolvePaths().port
  } catch {
    console.error('Configuration invalid. Check PORT and HEADLESS_* settings.')
    return false
  }
  let cliInstalled = true
  try {
    resolveCodex()
  } catch {
    console.error('Cannot locate Codex. Run npm install --global @openai/codex.')
    cliInstalled = false
  }
  let client
  try {
    client = await localClient()
  } catch {
    console.error(
      'Could not verify server and local credential. Check PORT, HEADLESS_STATE_DIR and npm run up.',
    )
    return false
  }
  try {
    const status = await client.getCapabilities(AbortSignal.timeout(30000))
    console.log('Server ' + status.serverVersion + ' on loopback port ' + port)
    if (status.serverVersion !== pkg.version)
      console.log('Version mismatch. Restart from this checkout when runs finish.')
    if (status.cliCompatible)
      console.log('Codex app-server handshake OK  ·  ' + (status.cliVersion ?? 'version unavailable'))
    else console.error('Could not confirm app-server compatibility. Check the global CLI and retry.')
    console.log(
      'Sandbox ' +
        status.sandbox +
        '  ·  Manual review ' +
        (status.manualRequests ? 'enabled' : 'disabled') +
        '  ·  Execution limit ' +
        status.maxRunSeconds +
        's',
    )
    for (const [provider, info] of Object.entries(status.providers))
      console.log((info.ready ? 'OK   ' : 'OFF  ') + provider + '  ' + info.message)
    return cliInstalled && status.cliCompatible && Object.values(status.providers).some((p) => p.ready)
  } catch (error) {
    if (error.status === 401 || error.status === 403)
      console.error('Use a valid local token with discovery:read.')
    else if (error.status === 404)
      console.error('Capabilities endpoint missing. Restart with the updated server.')
    else console.error('Cannot reach capabilities on port ' + port + '. Check PORT and npm run up.')
    return false
  }
}
if (!(await doctor())) process.exitCode = 1
