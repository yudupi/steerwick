import { Access, scopes } from '../src/access.js'
import { privateDir, readOwner, resolvePaths } from '../src/paths.js'

const paths = resolvePaths()
const [command, name, requested, ...extra] = process.argv.slice(2)
if (!command) console.log(readOwner(paths))
else {
  const access = new Access(privateDir(paths.stateDir))
  if (command === 'create' && name && !extra.length)
    console.log(JSON.stringify(access.create(name, requested?.split(','))))
  else if (command === 'list' && !name) console.log(JSON.stringify(access.list(), null, 2))
  else if (command === 'revoke' && name && !requested) {
    if (!access.revoke(name)) throw Error('Unknown client id.')
    console.log('Revoked client ' + name)
  } else {
    console.error('npm run --silent token [create NAME [SCOPE,SCOPE] | list | revoke ID]')
    console.error('Default quota:read. Available scopes are ' + scopes.join(', '))
    process.exitCode = 1
  }
}
