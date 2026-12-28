// Integration test against the running service. Uses one real Codex turn.
import assert from 'node:assert/strict'
import { localClient } from './local-client.js'
const client = await localClient()
const session = await client.getSession()
assert.equal(session.auth, 'chatgpt')
assert.equal(session.ordinaryUsageAllowed, true)
const models = await client.listModels()
const model = models.find((m) => m.isDefault) ?? models[0]
console.log('ChatGPT session confirmed.', models.length, 'models. Testing', model.id)
const run = await client.startRun({
  model: model.id,
  effort: 'Light',
  prompt:
    'This is a steering test. Reply only ORIGINAL unless a later instruction changes it. Do not use tools.',
})
const signal = AbortSignal.timeout(120000)
const steered = await client.steerRun(
  run.id,
  'Change the final reply to exactly STEERED with no punctuation. Do not use tools.',
)
assert.equal(steered.turnId, run.turnId)
const events = []
for await (const event of client.streamEvents(run.id, { signal })) {
  console.log(event.seq, event.type)
  events.push(event)
}
const result = await client.wait(run.id, signal)
assert.equal(result.status, 'completed', result.error)
assert.equal(result.output?.trim(), 'STEERED')
assert.ok(events.some((event) => event.type === 'run.steered'))
assert.equal(events.at(-1).type, 'run.completed')
assert.deepEqual((await client.listEvents(run.id)).events, events)
console.log('Verified steering, stream, replay and final output.', run.id)
