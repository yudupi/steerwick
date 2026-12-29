import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { zipSync, unzipSync } from 'fflate'
import manifest from '../package.json' with { type: 'json' }
import './notices.js'

// A new file requires an explicit release decision. Never walk the checkout.
const platformDiagram = 'docs/steerwick-platform.png'
const files = [
  '.gitignore',
  '.prettierrc',
  '.github/workflows/ci.yml',
  'package.json',
  'package-lock.json',
  'README.md',
  'LICENSE',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'docs/developer-guide.md',
  'docs/first-app.md',
  'docs/architecture.md',
  platformDiagram,
  'dashboard/index.html',
  'dashboard/steerwick.svg',
  'dashboard/swagger.css',
  'dashboard/monitor.js',
  'dashboard/monitor.css',
  'python/README.md',
  'python/LICENSE',
  'python/pyproject.toml',
  'python/steerwick/__init__.py',
  'python/steerwick/py.typed',
  'python/steerwick/client.py',
  'python/steerwick/schema.py',
  'python/tests/test_client.py',
  'python/tests/api_consumer.py',
  'scripts/verify-python.py',
  'THIRD_PARTY_NOTICES.md',
  'openapi.json',
  ...[
    'access',
    'capabilities',
    'codex',
    'documents',
    'http',
    'idempotency',
    'inputs',
    'monitor',
    'ollama',
    'output-schema',
    'paths',
    'problem',
    'quota',
    'requests',
    'run-history',
    'runs',
    'server',
    'workspaces',
  ].map((name) => 'src/' + name + '.js'),
  ...[
    'check-isolation',
    'check-models',
    'check-tools',
    'doctor',
    'local-client',
    'generate-python',
    'notices',
    'service',
    'steerwick',
    'smoke',
    'source-archive',
    'spec',
    'token',
    'verify-release',
  ].map((name) => 'scripts/' + name + '.js'),
  ...['api', 'global-cli', 'integration', 'isolation', 'run-engine'].map(
    (name) => 'test/' + name + '.test.js',
  ),
  ...['README.md', 'sample.md', 'index.js'].map((name) => 'examples/notes/' + name),
  ...[
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'package.json',
    'tsconfig.json',
    'src/index.ts',
    'src/schema.ts',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/schema.js',
    'dist/schema.d.ts',
  ].map((name) => 'sdk/' + name),
]

export function check(path, bytes) {
  // Only the reviewed diagram may contain binary data. Recheck its metadata before updating this hash.
  if (path === platformDiagram) {
    assert.equal(
      createHash('sha256').update(bytes).digest('base64'),
      '6TfVHjHF42jWGdf47FEbiipYIuKGZpWLcKTcd8Fs4bw=',
      'Review the changed platform diagram before packaging',
    )
    return
  }
  const text = Buffer.from(bytes).toString('utf8')
  const privateData =
    /(?:\/(?:Users|home)\/[^/\s]+\/|(?:sw|ch)_[a-f\d-]{36}\.[a-f\d]{64}|\bsk-[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[a-zA-Z0-9._-]{32,}|\b[a-f0-9]{64}\b|SQLite format [3]|\x00)/
  assert.ok(!privateData.test(text), 'Review possible private content in ' + path)
}
const data = {}
for (const path of files) {
  let current = '.'
  for (const part of path.split('/')) {
    current += '/' + part
    assert.ok(!lstatSync(current).isSymbolicLink(), 'Unexpected link: ' + path)
  }
  assert.ok(lstatSync(path).isFile())
  const bytes = readFileSync(path)
  check(path, bytes)
  data[path] = bytes
}
assert.equal(JSON.parse(data['openapi.json']).info.version, manifest.version)
assert.equal(JSON.parse(data['sdk/package.json']).version, manifest.version)
assert.deepEqual(data.LICENSE, data['sdk/LICENSE'])
assert.deepEqual(data.LICENSE, data['python/LICENSE'])
assert.equal(data['python/pyproject.toml'].toString().match(/^version = "(.*)"$/m)[1], manifest.version)
const zip = zipSync(data, { level: 9, mtime: new Date(2000, 0, 1) })
const extracted = unzipSync(zip)
assert.deepEqual(Object.keys(extracted), files)
for (const path of files) assert.ok(data[path].equals(extracted[path]), path)
mkdirSync('release', { recursive: true })
const path = 'release/steerwick-' + manifest.version + '.zip'
writeFileSync(path, zip)
console.log('Checked ' + files.length + ' source files in ' + path)
