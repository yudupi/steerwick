import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { globalCodexPath } from '../src/codex.js'

test('the server has no project Codex package or platform binary dependency', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)))
  assert.equal(manifest.dependencies['@openai/codex'], undefined)
  assert.ok(!Object.keys(lock.packages).some((key) => key.includes('node_modules/@openai/codex')))
})

test('new app-server processes use the global launcher after upgrades and ignore npm-local PATH entries', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'codex-global-'))
  const prefix = join(root, 'global npm')
  const bin = join(prefix, 'bin')
  const local = join(root, 'node_modules', '.bin')
  const oldPrefix = process.env.npm_config_global_prefix
  const oldPath = process.env.PATH
  t.after(() => {
    if (oldPrefix === undefined) delete process.env.npm_config_global_prefix
    else process.env.npm_config_global_prefix = oldPrefix
    process.env.PATH = oldPath
    rmSync(root, { recursive: true, force: true })
  })
  mkdirSync(bin, { recursive: true })
  mkdirSync(local, { recursive: true })
  writeFileSync(join(local, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  process.env.PATH = local + ':' + oldPath
  process.env.npm_config_global_prefix = prefix
  const { Codex } = await import('../src/codex.js?test-launch')
  const launcher = join(bin, 'codex')
  assert.throws(() => new Codex(root), { statusCode: 503 })
  assert.throws(() => globalCodexPath('relative/path'), { statusCode: 503 })
  for (const version of ['1.2.3', '1.2.4']) {
    const file = join(root, 'cli-' + version + '.cjs')
    writeFileSync(
      file,
      `#!/usr/bin/env node
if (process.argv[2]!=='app-server'||process.argv[3]!=='--stdio')process.exit(2)
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line)
 if(id==null)return
 const result=method==='initialize'?{userAgent:'codex_headless/${version} test'}:{account:{type:'chatgpt'}}
 console.log(JSON.stringify({id,result}))
})
`,
      { mode: 0o755 },
    )
    symlinkSync(file, launcher)
    const rpc = new Codex(root)
    try {
      await rpc.initialize()
      assert.equal(rpc.cliPath, launcher)
      assert.equal(rpc.version, version)
    } finally {
      rpc.close()
    }
    unlinkSync(launcher)
  }
})
