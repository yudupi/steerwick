// Generate Python routes and TypedDict models from the same contract as the TS SDK.
import spec from '../openapi.json' with { type: 'json' }
import { writeFileSync } from 'node:fs'
const lines = [
  '"""Generated from openapi.json by npm run generate. Do not edit."""',
  'from typing import Any, Literal, TypedDict, Union',
  '',
  'VERSION = ' + JSON.stringify(spec.info.version),
  'OPERATIONS = {',
]
for (const [route, methods] of Object.entries(spec.paths)) {
  for (const [verb, operation] of Object.entries(methods))
    lines.push('    "' + operation.operationId + '": ("' + verb.toUpperCase() + '", "' + route + '"),')
}
lines.push('}')
const defined = new Set()
const schemas = spec.components.schemas
function type(schema, name) {
  if (schema.$ref) {
    const target = schema.$ref.split('/').at(-1)
    define(target)
    return target
  }
  const variants =
    schema.oneOf ??
    schema.anyOf ??
    (Array.isArray(schema.type) ? schema.type.map((type) => ({ type })) : null)
  if (variants)
    return 'Union[' + variants.map((item, i) => type(item, name + 'Variant' + (i + 1))).join(', ') + ']'
  if (schema.enum || schema.const !== undefined) {
    const values = (schema.enum ?? [schema.const]).map((v) =>
      v === true ? 'True' : v === false ? 'False' : v === null ? 'None' : JSON.stringify(v),
    )
    return 'Literal[' + values.join(', ') + ']'
  }
  if (schema.type === 'array') return 'list[' + type(schema.items, name + 'Item') + ']'
  if (schema.type === 'object') {
    if (!schema.properties || schema.additionalProperties === true)
      return (
        'dict[str, ' +
        (schema.additionalProperties?.type ? type(schema.additionalProperties, name + 'Value') : 'Any') +
        ']'
      )
    const fields = Object.entries(schema.properties).map(([key, value]) => ({
      key,
      annotation: type(value, name + key[0].toUpperCase() + key.slice(1)),
      required: schema.required?.includes(key),
    }))
    const required = fields.filter((f) => f.required)
    const optional = fields.filter((f) => !f.required)
    function emit(className, parents, fields) {
      lines.push('', '', 'class ' + className + '(' + parents + '):')
      for (const f of fields) lines.push('    ' + f.key + ': ' + f.annotation)
    }
    const base = required.length && optional.length ? '_' + name + 'Required' : name
    if (required.length) emit(base, 'TypedDict', required)
    if (optional.length) emit(name, (required.length ? base : 'TypedDict') + ', total=False', optional)
    return name
  }
  const value = { string: 'str', number: 'float', integer: 'int', boolean: 'bool', null: 'None' }[
    schema.type
  ]
  if (!value) throw Error('Unhandled Python schema ' + name)
  return value
}
function define(name) {
  if (defined.has(name)) return
  defined.add(name)
  const annotation = type(schemas[name], name)
  if (annotation !== name) lines.push('', '', name + ' = ' + annotation)
}
Object.keys(schemas).forEach(define)
// The handle supplies the revision. Keep the other PATCH fields in sync with the contract.
const { expectedRevision, ...changes } = schemas.UpdateConversation.properties
type({ type: 'object', properties: changes }, 'ConversationChanges')
writeFileSync('python/steerwick/schema.py', lines.join('\n') + '\n')
