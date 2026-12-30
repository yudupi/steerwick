#!/usr/bin/env node
import pkg from '../package.json' with { type: 'json' }

const command = process.argv[2]
if (command === '--version' || command === '-v') {
  console.log(pkg.version)
} else if (command === 'up' || command === 'down') {
  process.argv[2] = command === 'up' ? 'start' : 'stop'
  await import('./service.js')
} else if (command === 'doctor') {
  await import('./doctor.js')
} else if (command === 'token') {
  process.argv.splice(2, 1)
  await import('./token.js')
} else if (command === 'paths') {
  const { resolvePaths } = await import('../src/paths.js')
  const { stateDir, workspace, logs, sandbox, extraRoots } = resolvePaths()
  console.log(JSON.stringify({ stateDir, workspace, logs, sandbox, extraRoots }, null, 2))
} else {
  console.log(
    'Steerwick ' +
      pkg.version +
      '\nUsage: steerwick up | down | doctor | paths | token [--help | create NAME [SCOPES] [--workspace PATH] [--sandbox MODE] | list | revoke ID | purge-conversations REVOKED_ID] | --version',
  )
  if (command && !['-h', '--help'].includes(command)) process.exitCode = 1
}
