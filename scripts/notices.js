import { readFileSync, writeFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'

const read = (path) => readFileSync(path, 'utf8')
const { packages } = JSON.parse(read('package-lock.json'))
const sdk = new Set()
function visit(deps) {
  for (const name of Object.keys(deps ?? {})) {
    const path = 'node_modules/' + name
    if (sdk.has(path)) continue
    sdk.add(path)
    visit(packages[path].dependencies)
  }
}
visit(packages.sdk.dependencies)

function inventory(client) {
  let text = '# Third-party notices\n\n'
  text += 'Runtime dependencies from the npm lockfile, including optional platform packages. '
  text +=
    'Packages are installed separately. Refer to the license and attribution files in each installed package.\n\n'
  text += '| Package | Version | License |\n| --- | --- | --- |\n'
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path.startsWith('node_modules/') || pkg.dev || pkg.link || (client && !sdk.has(path))) continue
    assert.ok(
      ['MIT', 'ISC', 'BSD-3-Clause', 'Apache-2.0'].includes(pkg.license) ||
        (path === 'node_modules/entities' && pkg.license === 'BSD-2-Clause') ||
        (path === 'node_modules/argparse' && pkg.license === 'PSF-2.0'),
      'Review license for ' + path,
    )
    const name = path.split('node_modules/').at(-1)
    text +=
      '| [' +
      name +
      '](https://www.npmjs.com/package/' +
      name +
      '/v/' +
      pkg.version +
      ') | ' +
      pkg.version +
      ' | ' +
      pkg.license +
      ' |\n'
  }
  if (!client) {
    for (const name of ['entities', 'parse5'])
      text += '\n## ' + name + '\n\n' + read('node_modules/' + name + '/LICENSE').trim() + '\n'
    text += '\n## argparse\n\n' + read('node_modules/argparse/LICENSE').trim() + '\n'
    text += '\n## Swagger UI notice\n\n' + read('node_modules/swagger-ui-dist/NOTICE').trim() + '\n'
  }
  for (const path of sdk)
    text += '\n## ' + path.slice(13) + '\n\n' + read(path + '/LICENSE').trim() + '\n'
  return text
}
for (const prefix of ['', 'sdk/']) {
  const file = prefix + 'THIRD_PARTY_NOTICES.md'
  const expected = inventory(Boolean(prefix))
  if (process.argv.includes('--write')) writeFileSync(file, expected)
  else assert.ok(read(file) === expected, 'Review dependency changes and regenerate ' + file)
}
