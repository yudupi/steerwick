// Explicit opt-in live CLI check. Use a temporary synthetic file only.
import { randomBytes } from 'node:crypto'
import { writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { localClient } from './local-client.js'
import { preparePaths } from '../src/paths.js'
const paths = preparePaths()
const client = await localClient(paths)
const session = await client.getSession()
if (session.workspace !== paths.workspace) throw Error('Match STEERWICK_WORKSPACE to the running server.')
const expected = randomBytes(10).toString('hex')
const name = 'steerwick-test-' + randomBytes(6).toString('hex') + '.txt'
const file = join(paths.workspace, name)
writeFileSync(file, expected, { mode: 0o600, flag: 'wx' })
try {
  const run = await client.startRun({
    prompt:
      'Read ' +
      name +
      ' in the working directory using one read-only command. Respond only with its contents.',
    effort: 'Light',
  })
  const result = await client.wait(run.id, AbortSignal.timeout(90000))
  if (result.status !== 'completed' || result.output?.trim() !== expected)
    throw Error(
      'Could not verify workspace file read. Run npm run check:isolation from a regular terminal.',
    )
  console.log('Verified workspace file read for run ' + run.id)
} finally {
  unlinkSync(file)
}
