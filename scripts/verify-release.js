import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { check } from './source-archive.js'
import sdk from '../sdk/package.json' with { type: 'json' }

const temp = mkdtempSync(join(tmpdir(), 'steerwick-consumer-'))
try {
  const [pack] = JSON.parse(
    execFileSync('npm', ['pack', '-w', 'sdk', '--ignore-scripts', '--json', '--pack-destination', temp]),
  )
  const expected = [
    'LICENSE',
    'README.md',
    'THIRD_PARTY_NOTICES.md',
    'package.json',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/schema.js',
    'dist/schema.d.ts',
  ]
  assert.deepEqual(pack.files.map((file) => file.path).sort(), expected.sort())
  writeFileSync(join(temp, 'package.json'), '{"private":true,"type":"module"}')
  // npm ci can cache tarballs without the registry metadata a new consumer
  // needs to resolve the SDK's dependency ranges.
  execFileSync(
    'npm',
    [
      'install',
      '--prefer-offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      join(temp, pack.filename),
    ],
    { cwd: temp, stdio: 'inherit' },
  )
  for (const file of expected) {
    const bytes = readFileSync(join(temp, 'node_modules', sdk.name, file))
    check(file, bytes)
    assert.ok(bytes.equals(readFileSync(join('sdk', file))), 'SDK content mismatch: ' + file)
  }
  writeFileSync(
    join(temp, 'consumer.ts'),
    `
    import { SteerwickClient, type Run, type RunReceipt, type RunResponse, type Start } from 'steerwick-client'
    const client = new SteerwickClient({token: 'fixture'})
    export async function chatExample(): Promise<RunResponse> {
      const chat = await client.createConversation({persist: true, provider: 'ollama', historyMode: 'transcript'})
      const result = await chat.send('Say hello.')
      const reopened = await client.getConversation(chat.id)
      const history = await reopened.messages()
      for (const entry of history.messages) if (entry.contentAvailable) console.log(entry.text)
      return result
    }
    export async function example(input: Start): Promise<Run> {
      const caps = await client.getCapabilities()
      const {workspace, sandbox} = await client.getAccess()
      const occupied: number = (await client.getMonitor()).occupied
      const run: RunResponse = await client.startRun({...input, workspace, sandbox, executionTimeoutSeconds: caps.maxRunSeconds}, {}, {idempotencyKey:'example'})
      if (!('threadId' in run)) {
        const receipt: RunReceipt = run
        throw new Error('The token needs runs:read for ' + receipt.id)
      }
      for await (const event of client.streamEvents(run.id, {maxRetries:1})) console.log(event.seq)
      return client.getRun(run.id)
    }
  `,
  )
  execFileSync(
    process.execPath,
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      'consumer.ts',
    ],
    { cwd: temp, stdio: 'inherit' },
  )
  execFileSync(process.execPath, ['consumer.js'], { cwd: temp, stdio: 'inherit' })
  console.log('Verified packaged SDK files, types and runtime import for ' + pack.filename)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
