// Compare the running HTTP service to a fresh CLI catalog without running a turn.
import assert from 'node:assert/strict'
import { localClient } from './local-client.js'
import { Codex } from '../src/codex.js'
const client = await localClient()
const session = await client.getSession()
const rpc = new Codex(session.workspace)
try {
  await rpc.initialize()
  assert.equal(
    rpc.cliPath,
    session.cliPath,
    'Restart the local server to load the current global Codex executable.',
  )
  assert.equal(rpc.version, session.cliVersion)
  console.log('Global CLI', rpc.cliPath)
  for (const includeHidden of [false, true]) {
    const api = await client.listModels({ includeHidden })
    const raw = []
    let cursor
    do {
      const page = await rpc.call('model/list', { cursor, includeHidden, limit: 50 })
      raw.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    assert.deepEqual(
      api.map((m) => [
        m.id,
        m.hidden,
        m.isDefault,
        m.defaultEffort,
        m.efforts.map((e) => e.id),
        m.inputModalities,
        m.serviceTiers.map((t) => t.id),
      ]),
      raw.map((m) => [
        m.model,
        m.hidden,
        m.isDefault,
        m.defaultReasoningEffort,
        m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        m.inputModalities,
        m.serviceTiers.map((t) => t.id),
      ]),
    )
    console.log(
      'CLI ' +
        rpc.version +
        ' matches ' +
        api.length +
        (includeHidden ? ' total' : ' visible') +
        ' models',
    )
    if (!includeHidden) for (const m of api) console.log(m.id, m.efforts.map((e) => e.label).join(', '))
  }
} finally {
  rpc.close()
}
