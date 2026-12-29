import { Access, scopes } from '../src/access.js'
import { privateDir, readOwner, resolvePaths, validateRoots } from '../src/paths.js'
import { directory } from '../src/workspaces.js'
import { parseArgs } from 'node:util'

const paths = resolvePaths()
const [command, ...args] = process.argv.slice(2)
if (!command) console.log(readOwner(paths))
else if (command === '--help' || command === 'help') {
  console.log(
    'npm run --silent token -- create NAME [SCOPE,SCOPE] [--workspace /absolute/path] [--sandbox read-only|workspace-write]',
  )
  console.log('npm run --silent token -- list | revoke ID')
  console.log(
    'Default quota:read, server workspace, read-only. Available scopes are ' + scopes.join(', '),
  )
} else {
  const access = new Access(privateDir(paths.stateDir))
  if (command === 'create') {
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        workspace: { type: 'string', multiple: true },
        sandbox: { type: 'string', multiple: true },
      },
    })
    if (
      !positionals.length ||
      positionals.length > 2 ||
      Object.values(values).some((v) => v.length !== 1)
    )
      throw Error('Expected one name, optional scopes and at most one workspace and sandbox.')
    const [name, requested] = positionals
    const workspace = values.workspace && directory(values.workspace[0])
    if (workspace) validateRoots([workspace], directory(paths.stateDir), paths.root)
    console.log(
      JSON.stringify(
        access.create(name, requested?.split(','), { workspace, sandbox: values.sandbox?.[0] }),
      ),
    )
  } else if (command === 'list' && !args.length) console.log(JSON.stringify(access.list(), null, 2))
  else if (command === 'revoke' && args.length === 1) {
    if (!access.revoke(args[0])) throw Error('Unknown client id.')
    console.log('Revoked client ' + args[0])
  } else throw Error('See npm run --silent token -- --help for usage.')
}
