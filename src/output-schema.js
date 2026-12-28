import Ajv from 'ajv'
import { Problem } from './problem.js'

// No dynamic or remote references, regexes, schema combinators, implicit
// defaults or data coercion. Every compiled node must have an explicit type.
const ajv = new Ajv({ strict: true, ownProperties: true, strictRequired: true })
const keywords = new Map([
  ['object', ['properties', 'required', 'additionalProperties']],
  ['array', ['items', 'minItems', 'maxItems']],
  ['number', ['minimum', 'maximum', 'enum', 'const']],
  ['integer', ['minimum', 'maximum', 'enum', 'const']],
  ['string', ['minLength', 'maxLength', 'enum', 'const']],
  ['boolean', ['enum', 'const']],
  ['null', ['enum', 'const']],
])

function unsupported() {
  throw new Problem(
    400,
    'Unsupported outputSchema. Use the documented JSON Schema subset with an object root.',
    'OUTPUT_SCHEMA_UNSUPPORTED',
  )
}

export function outputValidator(schema) {
  if (schema === undefined) return
  let nodes = 0
  const check = (node, depth) => {
    if (++nodes > 128 || depth > 8 || !node || !keywords.has(node.type)) unsupported()
    const allowed = ['type', 'title', 'description', ...keywords.get(node.type)]
    if (Object.keys(node).some((name) => !allowed.includes(name))) unsupported()
    if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length > 64)) unsupported()
    for (const value of [node.const, ...(node.enum ?? [])])
      if (value !== null && typeof value === 'object') unsupported()
    if (node.type === 'object') {
      if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean')
        unsupported()
      for (const [name, child] of Object.entries(node.properties ?? {})) {
        if (name === '__proto__' || name.length > 128) unsupported()
        check(child, depth + 1)
      }
    } else if (node.type === 'array') check(node.items, depth + 1)
  }
  try {
    if (schema?.type !== 'object' || Buffer.byteLength(JSON.stringify(schema)) > 32768) unsupported()
    check(schema, 1)
    return ajv.compile(schema)
  } catch {
    unsupported()
  } finally {
    // Never accumulate arbitrary new request schemas in Ajv's cache.
    if (schema && typeof schema === 'object') ajv.removeSchema(schema)
  }
}
