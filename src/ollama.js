import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Problem } from './problem.js'

// Never accept a provider URL, credential or CLI configuration from an API caller.
const defaultContextWindow = 65536
const origin = 'http://127.0.0.1:11434'
// Keep the original provider ID so saved Ollama threads remain resumable.
export const localProvider = 'headless_ollama'

async function request(path, model) {
  try {
    const response = await fetch(origin + '/api/' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      ...(model
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model }),
          }
        : {}),
    })
    if (!response.ok) throw Error()
    return await response.json()
  } catch {
    throw new Problem(
      503,
      'Cannot read Ollama /api/' +
        path +
        ' at ' +
        origin +
        '. Check that Ollama is running and the model is installed.',
    )
  }
}

function remote(m) {
  return m.remote_host || m.remote_model || /(:cloud|-cloud)(:latest)?$/i.test(m.name ?? '')
}

export async function ollamaModels(read = request) {
  const { models } = await read('tags')
  if (!Array.isArray(models)) throw new Problem(503, 'Invalid Ollama model list.')
  const result = []
  // Query in small batches. /api/show reads metadata without loading weights.
  const tags = models.filter((m) => m.name && !remote(m))
  for (let i = 0; i < tags.length; i += 4) {
    const batch = await Promise.all(
      tags.slice(i, i + 4).map(async (tag) => {
        const id = tag.name
        const meta = await read('show', id)
        if (remote(meta)) return null
        const capabilities = meta.capabilities ?? []
        const selectable = capabilities.includes('completion') && capabilities.includes('tools')
        const info = meta.model_info ?? {}
        const context =
          info[info['general.architecture'] + '.context_length'] ??
          Object.entries(info).find(([name]) => name.endsWith('.context_length'))?.[1]
        // Without a reported limit, never raise the budget above the safe default.
        const maxContextWindow =
          Number.isSafeInteger(context) && context > 0 ? context : defaultContextWindow
        const thinking = capabilities.includes('thinking')
        const graded = meta.details?.family === 'gptoss' || /^(.*\/)?gpt-oss[:\-]/.test(id)
        const levels = graded ? ['low', 'medium', 'high'] : thinking ? ['none', 'high'] : ['none']
        return {
          provider: 'ollama',
          id,
          catalogId: id,
          name: id,
          hidden: false,
          selectable,
          isDefault: false,
          description: selectable
            ? 'Installed Ollama model with tool support.'
            : 'Unavailable for Codex. Requires completion and tool support.',
          compactTools: tag.details?.format === 'gguf',
          contextWindow: Math.min(maxContextWindow, defaultContextWindow),
          maxContextWindow,
          inputModalities: capabilities.includes('vision') ? ['text', 'image'] : ['text'],
          defaultEffort: graded ? 'medium' : thinking ? 'high' : 'none',
          efforts: levels.map((id) => ({
            id,
            label: { none: 'None', low: 'Light', medium: 'Medium', high: 'High' }[id],
            description: id === 'none' ? 'Thinking off' : 'Thinking enabled',
          })),
          serviceTiers: [],
          defaultServiceTier: null,
        }
      }),
    )
    result.push(...batch.filter(Boolean))
  }
  const available = result.filter((m) => m.selectable)
  const preferred = available.find((m) => m.id === 'nemotron-3.5-bolt:e4b') ?? available[0]
  if (preferred) preferred.isDefault = true
  return result
}

// Never modify the discovery record shared by callers.
export function forRun(model, contextWindow = model.contextWindow) {
  if (
    !Number.isSafeInteger(contextWindow) ||
    contextWindow < 1 ||
    contextWindow > model.maxContextWindow
  )
    throw new Problem(
      400,
      'contextWindow for ' +
        model.id +
        ' must be an integer from 1 to ' +
        model.maxContextWindow +
        ' tokens.',
    )
  return { ...model, contextWindow }
}

// A per-process catalog keeps local tags out of the ChatGPT picker and avoids
// Codex's fallback metadata for a newly installed model. No user config edits.
export function localLaunch(model) {
  const args = [
    '--disable',
    'apps',
    '-c',
    'web_search="disabled"',
    '-c',
    'model_provider="' + localProvider + '"',
    '-c',
    'model_providers.' +
      localProvider +
      '={name="Ollama",base_url="' +
      origin +
      '/v1/",wire_api="responses"}',
  ]
  if (!model) return { args }
  // The GGUF runner may default to just 4096 tokens. Keep shell and file tools.
  if (model.compactTools)
    args.push(
      '--disable',
      'multi_agent',
      '--disable',
      'goals',
      '--disable',
      'plugins',
      '-c',
      'mcp_servers.node_repl.enabled=false',
    )
  const entry = {
    slug: model.id,
    display_name: model.id,
    context_window: model.contextWindow,
    input_modalities: model.inputModalities,
    default_reasoning_level: model.defaultEffort,
    supported_reasoning_levels: model.efforts.map(({ id, description }) => ({
      effort: id,
      description,
    })),
    base_instructions: '',
    priority: 0,
    shell_type: 'default',
    visibility: 'list',
    supported_in_api: true,
    support_verbosity: false,
    supports_parallel_tool_calls: false,
    supports_reasoning_summaries: false,
    experimental_supported_tools: [],
    truncation_policy: { limit: 10000, mode: 'bytes' },
  }
  const folder = mkdtempSync(join(tmpdir(), 'steerwick-ollama-'))
  const cleanup = () => rmSync(folder, { recursive: true, force: true })
  try {
    const file = join(folder, 'model.json')
    writeFileSync(file, JSON.stringify({ models: [entry] }), { mode: 0o600 })
    args.push(
      '-c',
      'model_catalog_json=' + JSON.stringify(file),
      '-c',
      'model=' + JSON.stringify(model.id),
      '-c',
      'model_context_window=' + model.contextWindow,
      '-c',
      'model_reasoning_effort="' + model.defaultEffort + '"',
    )
    return { args, cleanup }
  } catch (err) {
    cleanup()
    throw err
  }
}
