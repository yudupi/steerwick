// The emitted contract drives both the HTTP router and the TypeScript client.
import { writeFileSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }
import { scopes as appScopes } from '../src/access.js'
import { sandboxes } from '../src/workspaces.js'

const ref = (name) => ({ $ref: '#/components/schemas/' + name })
const str = { type: 'string' }
const bool = { type: 'boolean' }
const num = { type: 'integer', minimum: 0 }
const time = { ...str, format: 'date-time' }
const array = (items) => ({ type: 'array', items })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
})
const prompt = { ...str, minLength: 1, maxLength: 64000, pattern: '\\S' }
const one = (...values) => ({ ...str, enum: values })
const runStatus = {
  type: 'string',
  enum: ['running', 'cancelling', 'completed', 'cancelled', 'failed', 'timed_out', 'interrupted'],
}
const uuid = { ...str, format: 'uuid' }
const name = { ...str, minLength: 1, maxLength: 180 }
const detail = one('auto', 'low', 'high', 'original')
const names = { ...array(name), uniqueItems: true, maxItems: 16 }
const attachment = {
  oneOf: [
    object(
      {
        uploadId: { ...uuid, description: 'Copy the id returned by POST /v1/uploads before expiresAt.' },
        detail,
      },
      ['uploadId'],
    ),
    object({ name, text: { ...str, minLength: 1, maxLength: 256000 } }),
    object({ name, base64: { ...str, minLength: 1, maxLength: 11184812 }, detail }, ['name', 'base64']),
  ],
}
const inputs = {
  attachments: {
    ...array(attachment),
    maxItems: 10,
    description:
      'Upload IDs, UTF-8 text, or base64 files with extensions. Combined 8 MiB, 256,000 text characters. Image detail is optional.',
  },
  skills: {
    ...names,
    description:
      'Omit at turn start for native selection if GET /v1/capabilities features.autoSkills is true. Supply exact enabled names from GET /v1/skills to limit external skill reads to those bundles, or [] for no extra reads. Steering cannot expand filesystem access.',
  },
  mentions: { ...names, description: 'Installed app and plugin IDs from GET /v1/integrations.' },
}
const interaction = one('none', 'manual')
const sandbox = one(...sandboxes)
const provider = one('openai', 'ollama')
const tokenWindow = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const runWindow = {
  ...tokenWindow,
  description: 'Ollama token budget configured for this run. The runtime may impose a lower limit.',
}
const quotaWindow = (description) => ({
  description,
  anyOf: [ref('QuotaWindow'), { type: 'null' }],
})
const schemas = {
  QuotaWindow: object({
    windowDurationMins: { type: 'integer', enum: [300, 10080] },
    usedPercent: { type: 'number', minimum: 0, description: 'Usage percentage reported by Codex.' },
    remainingPercent: {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description: '100 minus usedPercent, with a minimum of zero.',
    },
    resetsAt: {
      type: ['string', 'null'],
      format: 'date-time',
      description: 'Next reset in UTC, or null if unavailable.',
    },
  }),
  Quota: object({
    provider: one('openai'),
    fetchedAt: time,
    ordinaryUsageAllowed: {
      type: ['boolean', 'null'],
      description: 'Included usage status from Codex. Null means unknown.',
    },
    fiveHour: quotaWindow('Five-hour Codex window, or null if unavailable.'),
    weekly: quotaWindow('Seven-day Codex window, or null if unavailable.'),
  }),
  QuotaHistory: object({
    samples: { ...array(ref('Quota')), description: 'Local readings, newest first.' },
    nextBefore: {
      type: ['integer', 'null'],
      minimum: 1,
      description: 'Pass this value as before for the next page. Null ends pagination.',
    },
  }),
  QuotaEvent: {
    oneOf: [
      object({ type: one('quota.snapshot'), quota: ref('Quota') }),
      object({ type: one('quota.error'), status: num, error: str }),
    ],
  },
  Provider: object({ id: provider, name: str, isDefault: bool }),
  Providers: object({ providers: array(ref('Provider')) }),
  PendingRequest: object({
    id: uuid,
    asynchronous: bool,
    kind: one('command', 'fileChange', 'permissions', 'question'),
    expiresAt: time,
    details: {
      type: 'object',
      additionalProperties: true,
      description:
        'Review all details. Command, cwd, changes, permissions or questions are supplied by Codex.',
      properties: {
        command: { type: ['string', 'null'] },
        cwd: { type: ['string', 'null'] },
        reason: { type: ['string', 'null'] },
        questions: array(
          object(
            {
              id: str,
              question: str,
              header: str,
              isOther: bool,
              isSecret: bool,
              options: { type: ['array', 'null'], items: object({ label: str, description: str }) },
            },
            ['id', 'question', 'isOther', 'isSecret'],
          ),
        ),
        changes: array({ type: 'object', additionalProperties: true }),
        permissions: { type: 'object', additionalProperties: true },
      },
    },
  }),
  Requests: object({ requests: array(ref('PendingRequest')) }),
  Decision: {
    oneOf: [
      object({ decision: one('approve', 'decline') }),
      object({
        decision: one('answer'),
        answers: {
          type: 'object',
          minProperties: 1,
          maxProperties: 16,
          additionalProperties: { ...str, minLength: 1, maxLength: 8000 },
        },
      }),
    ],
  },

  Upload: object({
    id: uuid,
    name: str,
    kind: one('text', 'image', 'audio'),
    size: num,
    expiresAt: time,
  }),
  Deleted: object({ deleted: bool }),
  Skill: object({ name: str, description: str, scope: str, pluginId: { type: ['string', 'null'] } }),
  Skills: object({ skills: array(ref('Skill')) }),
  Integration: object({ type: one('plugin', 'app'), id: str, name: str }),
  Integrations: object({ integrations: array(ref('Integration')) }),
  Usage: object(
    {
      inputTokens: num,
      outputTokens: num,
      totalTokens: num,
      cachedInputTokens: num,
      cacheWriteInputTokens: num,
      reasoningOutputTokens: num,
    },
    ['inputTokens', 'outputTokens', 'totalTokens'],
  ),

  ProviderActivity: object({
    provider,
    active: num,
    pendingRequests: num,
    completed: num,
    failed: num,
    timedOut: num,
    cancelled: num,
    interrupted: num,
    measuredTurns: num,
    totalTokens: num,
  }),
  Monitor: object({
    serverVersion: str,
    sampledAt: time,
    capacity: num,
    occupied: num,
    recentLimit: num,
    providers: array(ref('ProviderActivity')),
  }),
  Access: object({
    owner: bool,
    scopes: array(one(...appScopes)),
    workspace: { ...str, description: 'Default physical directory for new runs with this token.' },
    workspaceRoots: {
      ...array(str),
      description: 'The directory trees this credential may select. An app sees only its own root.',
    },
    sandbox: {
      ...sandbox,
      description:
        'Effective default and maximum for new runs. Write access requires both server and token permission.',
    },
    serverSandbox: sandbox,
    manualRequests: bool,
  }),
  Capabilities: object({
    serverVersion: str,
    cliVersion: { type: ['string', 'null'] },
    cliCompatible: bool,
    sandbox,
    manualRequests: bool,
    maxRunSeconds: num,
    providers: object({
      openai: object({ ready: bool, message: str }),
      ollama: object({ ready: bool, message: str }),
    }),
    features: object({
      streaming: bool,
      runActivity: bool,
      conversationWeb: {
        ...bool,
        description:
          'Conversation preferences accept approvedWeb. Check approvedWeb separately for current availability.',
      },
      approvedWeb: {
        ...bool,
        description: 'This server allows webSearch=approved on individual turns for either provider.',
      },
      autoSkills: {
        ...bool,
        description:
          'When skills is omitted, eligible installed bundles are readable for native Codex selection.',
      },
      steering: bool,
      uploads: bool,
      quota: bool,
      persistence: bool,
      idempotency: bool,
      conversations: bool,
      transcripts: bool,
    }),
  }),
  Health: object({ status: { const: 'ok', type: 'string' } }),
  Session: object({
    cliPath: {
      ...str,
      description: 'Absolute path of the global npm Codex executable used by the server.',
    },
    cliVersion: str,
    manualRequests: bool,
    auth: { const: 'chatgpt', type: 'string' },
    ordinaryUsageAllowed: { type: ['boolean', 'null'] },
    workspace: str,
    sandbox,
  }),
  Effort: object({ id: str, label: str, description: str }),
  Model: object({
    provider,
    selectable: {
      ...bool,
      description:
        'Only selectable models can start a run. Local models must report completion and tools.',
    },
    catalogId: str,
    hidden: bool,
    inputModalities: array(str),
    serviceTiers: array(object({ id: str, name: str, description: str })),
    defaultServiceTier: { type: ['string', 'null'] },
    id: str,
    name: str,
    description: str,
    isDefault: bool,
    defaultEffort: str,
    efforts: array(ref('Effort')),
  }),
  Models: object({ provider, cliVersion: str, models: array(ref('Model')) }),
  Start: object(
    {
      prompt,
      workspace: {
        ...str,
        minLength: 1,
        maxLength: 4096,
        pattern: '\\S',
        description:
          'Existing directory under the app root. Use a relative subdirectory or an allowed absolute path. No ~ expansion or parent traversal. Omit to inherit the app root or the saved thread directory.',
      },
      sandbox: {
        ...sandbox,
        description:
          'Use read-only to inspect files or workspace-write to permit edits inside this directory. Both server and token must allow writes. A continuation may reduce access, never increase it.',
      },
      contextWindow: {
        ...tokenWindow,
        description:
          'Ollama only. Token budget for this request, up to maxContextWindow from GET /v1/models?provider=ollama. Omit to use 65,536 or the smaller model limit, including on continuations.',
      },
      provider: {
        ...provider,
        description:
          'Defaults to openai for new runs. A continuation inherits its original provider and cannot change it.',
      },
      ...inputs,
      interaction: {
        ...interaction,
        description:
          'none by default. manual requires STEERWICK_MANUAL_REQUESTS=1. Your app must handle request.pending.',
      },
      executionTimeoutSeconds: {
        ...num,
        minimum: 1,
        maximum: 86400,
        description:
          'Overall execution deadline for the turn. Defaults to the configured server maximum (normally 3,600 seconds). Check GET /v1/capabilities for maxRunSeconds. Independent of waitSeconds and approval expiry.',
      },
      requestTimeoutSeconds: {
        type: 'integer',
        minimum: 5,
        maximum: 600,
        description: 'Manual mode only. Unanswered requests expire after 120 seconds by default.',
      },
      persist: {
        ...bool,
        description: 'Opt into Codex thread storage for later continuation. Default false.',
      },
      previousRunId: {
        ...uuid,
        description:
          'Use the id of the latest finished standalone saved run. For a run with conversationId, send the next prompt via Conversations instead. Each follow-up returns a new id. OpenAI and Ollama both resume after restart with the same client, workspace, provider and applicable login while the saved thread and run record are available. The model is inherited by default.',
      },
      mode: {
        ...one('default', 'plan'),
        description:
          'Optional native Codex collaboration mode (experimental). Plan mode returns a proposed plan. Enable manual interaction for questions.',
      },
      webSearch: {
        ...one('disabled', 'cached', 'indexed', 'live', 'approved'),
        description:
          'approved enables server-approved domains via the Codex network proxy and configured Steerwick search sources on this turn only. Check capabilities.features.approvedWeb. Omit manual review and app mentions. Other enabled modes use provider-native search (OpenAI only).',
      },
      verbosity: one('low', 'medium', 'high'),
      reasoningSummary: one('auto', 'concise', 'detailed', 'none'),
      serviceTier: {
        ...str,
        minLength: 1,
        maxLength: 80,
        description:
          'default or an id from model.serviceTiers. Faster tiers may consume more allowance.',
      },
      outputSchema: {
        type: 'object',
        properties: { type: one('object') },
        required: ['type'],
        additionalProperties: true,
        description:
          'Bounded JSON Schema for a structured object. Use typed properties, required and boolean additionalProperties. No references, regex or combinators. Results are validated locally.',
      },

      model: {
        ...str,
        minLength: 1,
        maxLength: 160,
        description:
          'Use a selectable id from GET /v1/models?provider=... or omit to use that provider’s default.',
      },
      effort: {
        ...str,
        minLength: 1,
        maxLength: 64,
        description:
          'Case-insensitive effort id or label from the selected model. Light maps to low. Defaults to the model default.',
      },
    },
    ['prompt'],
  ),
  Steering: object({ message: prompt, ...inputs }, ['message']),
  SkillRead: object({
    name,
    source: one('automatic', 'explicit'),
    kind: one('instructions', 'resource'),
    at: time,
  }),
  SearchResult: object({ title: str, link: str, source: str, pubDate: str, description: str }, [
    'title',
    'link',
  ]),
  ActivityCall: object(
    {
      kind: str,
      status: str,
      startedAt: time,
      finishedAt: time,
      durationMs: num,
      name: str,
      arguments: str,
      command: str,
      cwd: str,
      exitCode: { type: 'integer' },
      output: str,
      engine: str,
      sources: array(ref('SearchResult')),
    },
    ['kind', 'status', 'startedAt'],
  ),
  RunActivity: object({
    runId: uuid,
    workspace: str,
    sandbox,
    finished: bool,
    retention: one('memory', 'transcript', 'unavailable'),
    inspectTools: bool,
    truncated: bool,
    calls: array(ref('ActivityCall')),
  }),
  WebTool: object(
    {
      tool: one('steerwick_web.search', 'provider', 'browser', 'curl'),
      status: one('started', 'completed', 'failed'),
      source: one('web', 'duckduckgo', 'news', 'reference'),
      attempts: array(
        object({
          source: one('web', 'duckduckgo', 'news', 'reference'),
          status: one('unavailable', 'empty', 'matched'),
          matches: num,
        }),
      ),
    },
    ['tool', 'status'],
  ),
  Run: object(
    {
      id: { ...str, format: 'uuid' },
      conversationId: { ...uuid, description: 'Present on a run managed by Conversations.' },
      previousRunId: { ...uuid, description: 'Predecessor in a managed chat, when present.' },
      ordinal: { ...tokenWindow, description: 'One-based position of the run in its conversation.' },
      workspace: { ...str, description: 'Effective physical directory used for the run.' },
      sandbox,
      provider,
      contextWindow: runWindow,
      threadId: str,
      turnId: str,
      interaction,
      pendingRequests: num,
      webSearch: {
        ...one('default', 'disabled', 'approved', 'live', 'indexed', 'cached'),
        description:
          'Effective search setting. Only approved enables the Steerwick command proxy. Default delegates hosted search to the provider.',
      },
      webTools: {
        ...array(ref('WebTool')),
        description:
          'Last 32 completed web tool observations. Results, URLs, commands and queries are omitted. Completion alone does not establish evidence.',
      },
      skillReads: {
        ...array(ref('SkillRead')),
        description:
          'First successful structured read per skill this turn. Automatic means no explicit selection was observed. Missing on legacy runs. Reads do not guarantee instruction compliance.',
      },
      plan: str,
      persist: bool,
      serviceTier: str,
      actualModel: str,
      usage: {
        ...ref('Usage'),
        description: 'Cumulative CLI thread totals. Do not sum across continuations.',
      },
      turnUsage: {
        anyOf: [ref('Usage'), { type: 'null' }],
        description: 'Turn delta when a reliable baseline exists.',
      },
      executionTimeoutSeconds: num,
      errorCode: str,
      restored: bool,
      result: { type: 'object', additionalProperties: true },
      model: str,
      effort: str,
      status: runStatus,
      startedAt: time,
      finishedAt: time,
      output: str,
      error: str,
      lastEventId: num,
    },
    [
      'id',
      'workspace',
      'sandbox',
      'threadId',
      'turnId',
      'provider',
      'model',
      'effort',
      'status',
      'startedAt',
      'lastEventId',
    ],
  ),
  RunReceipt: {
    ...object({ id: uuid, provider, status: runStatus, startedAt: time, finishedAt: time }, [
      'id',
      'provider',
      'status',
      'startedAt',
    ]),
    description:
      'Status acknowledgement for a caller without runs:read. Includes finishedAt only after the run ends.',
  },
  RunResponse: {
    oneOf: [ref('Run'), ref('RunReceipt')],
    description:
      'Owners and apps with runs:read receive a Run. Other authorized callers receive a RunReceipt.',
  },
  Runs: object({ runs: array(ref('Run')) }),
  Activity: object(
    {
      seq: num,
      at: time,
      runId: str,
      provider,
      contextWindow: runWindow,
      type: str,
      requestId: uuid,
      requestKind: str,
      itemType: str,
      itemId: str,
      status: str,
      text: { ...str, description: 'Assistant text delta. Omitted from disk logs.' },
      characters: num,
      serviceTier: str,
      attachments: num,
      skills: num,
      webSearch: one('default', 'disabled', 'approved', 'live', 'indexed', 'cached'),
      webTool: ref('WebTool'),
      skillRead: {
        ...ref('SkillRead'),
        description: 'Present on skill.read events. No paths, command text or file contents.',
      },
      model: str,
      effort: str,
      exitCode: { type: 'integer' },
    },
    ['seq', 'at', 'runId', 'type'],
  ),
  Events: object({ events: array(ref('Activity')), nextAfter: num, hasMore: bool }),
  Error: object({ error: str, code: str, retryAfterSeconds: num }, ['error', 'code']),
}

const title = { ...str, minLength: 1, maxLength: 120, pattern: '\\S' }
const revision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const historyMode = one('metadata', 'transcript')
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] })
const cursor = { ...str, minLength: 1, maxLength: 2048 }
const start = schemas.Start.properties
const defaults = {
  inspectTools: {
    ...bool,
    description:
      'Capture bounded tool inputs, commands and outputs for future runs. May contain sensitive data. Off by default. With transcript history, also retain activity on disk. Turning off purges retained details.',
  },
  approvedWeb: {
    ...bool,
    description:
      'Explicitly remember approved sites for this conversation. Off by default. False revokes the preference. A message webSearch overrides it once.',
  },
  title,
  model: start.model,
  effort: start.effort,
  sandbox: {
    ...sandbox,
    description:
      'Defaults to read-only. Choose workspace-write explicitly at creation with both app and server authorization. Later changes can only narrow access.',
  },
  contextWindow: {
    ...tokenWindow,
    description:
      'Ollama only. Reapplied on every turn unless overridden. Defaults to 65,536 tokens or the model limit, whichever is lower.',
  },
  historyMode: {
    ...historyMode,
    description:
      'metadata by default. transcript opts in to local copies of prompts, accepted steering inputs and final answers. Changing to metadata purges saved bodies. Switching back only affects future text.',
  },
}
schemas.CreateConversation = object(
  {
    persist: {
      ...bool,
      const: true,
      description:
        'Explicit consent to native Codex thread persistence. Codex can retain input, attachments and answers even in metadata mode.',
    },
    provider: { ...provider, description: 'Fixed for this chat. Defaults to openai.' },
    workspace: start.workspace,
    ...defaults,
  },
  ['persist'],
)
schemas.UpdateConversation = {
  ...object(
    {
      expectedRevision: revision,
      ...defaults,
      effort: nullable(defaults.effort),
      contextWindow: nullable(defaults.contextWindow),
    },
    ['expectedRevision'],
  ),
  minProperties: 2,
}
schemas.Conversation = object(
  {
    id: uuid,
    title,
    provider,
    model: str,
    effort: str,
    workspace: str,
    sandbox,
    contextWindow: tokenWindow,
    inspectTools: defaults.inspectTools,
    approvedWeb: defaults.approvedWeb,
    historyMode,
    createdAt: time,
    updatedAt: time,
    expiresAt: time,
    revision,
    state: one('empty', 'starting', 'running', 'idle', 'needs_recovery'),
    activeRunId: nullable(uuid),
    latestRunId: nullable(uuid),
    lastCompletedRunId: nullable(uuid),
    latestStatus: nullable(runStatus),
    pendingRequests: num,
    canSend: {
      ...bool,
      description:
        'Indicates whether the chat can accept another prompt. The server rechecks authorization, provider readiness and capacity when sending.',
    },
  },
  [
    'id',
    'title',
    'provider',
    'workspace',
    'sandbox',
    'historyMode',
    'createdAt',
    'updatedAt',
    'expiresAt',
    'revision',
    'state',
    'activeRunId',
    'latestRunId',
    'lastCompletedRunId',
    'latestStatus',
    'pendingRequests',
    'canSend',
  ],
)
schemas.Conversations = object({
  conversations: array(ref('Conversation')),
  nextCursor: nullable(cursor),
})
schemas.ConversationDeletion = object({
  deleted: bool,
  runsDeleted: num,
  logsDeleted: num,
  logFailures: num,
  notice: str,
})
const turnOptions = { ...start }
for (const field of ['provider', 'workspace', 'persist', 'previousRunId']) delete turnOptions[field]
schemas.SendMessage = object(
  {
    ...turnOptions,
    model: { ...start.model, description: 'Override the conversation model for this turn.' },
    effort: { ...start.effort, description: 'Override reasoning effort for this turn.' },
    contextWindow: { ...tokenWindow, description: 'Override the Ollama context window for this turn.' },
    sandbox: { ...sandbox, description: 'May narrow permissions for this and all subsequent turns.' },
    expectedRevision: revision,
  },
  ['prompt'],
)
schemas.ConversationSteering = object({ expectedRunId: uuid, ...schemas.Steering.properties }, [
  'expectedRunId',
  'message',
])
const receipt = { conversationId: uuid, messageId: uuid, runId: uuid }
schemas.MessageResponse = object({ ...receipt, status: runStatus, run: ref('RunResponse') })
schemas.SteerResponse = object(receipt)
schemas.Message = object(
  {
    id: uuid,
    conversationId: uuid,
    runId: uuid,
    seq: num,
    role: one('user', 'assistant'),
    kind: one('prompt', 'steer', 'reply'),
    createdAt: time,
    status: runStatus,
    contentAvailable: bool,
    text: str,
    truncated: bool,
  },
  ['id', 'conversationId', 'runId', 'seq', 'role', 'kind', 'createdAt', 'status', 'contentAvailable'],
)
schemas.Messages = object({
  messages: array(ref('Message')),
  olderCursor: nullable(cursor),
  newerCursor: nullable(cursor),
  hasGaps: bool,
})
const content = (schema) => ({ 'application/json': { schema } })
const response = (name) => ({ description: name, content: content(ref(name)) })
const run = '/v1/runs/{id}'
const conversations = '/v1/conversations'
const chat = conversations + '/{id}'
const paths = {}
const scopes = {
  getMonitor: 'monitor:read',
  getAccess: 'discovery:read',
  getSession: 'discovery:read',
  getCapabilities: 'discovery:read',
  listProviders: 'discovery:read',
  listModels: 'discovery:read',
  listSkills: 'discovery:read',
  listIntegrations: 'discovery:read',
  getQuota: 'quota:read',
  getQuotaHistory: 'quota:read',
  streamQuota: 'quota:read',
  deleteQuotaHistory: 'owner',
  uploadFile: 'uploads:write',
  deleteUpload: 'uploads:write',
  listRuns: 'runs:read',
  getRun: 'runs:read',
  getRunActivity: ['runs:read', 'conversations:read'],
  startRun: 'runs:create',
  steerRun: 'runs:steer',
  cancelRun: 'runs:cancel',
  deleteRun: 'runs:delete',
  listEvents: 'runs:read',
  streamEvents: 'runs:read',
  listRequests: 'requests:read',
  respondToRequest: 'requests:respond',
  createConversation: 'conversations:write',
  listConversations: 'conversations:read',
  getConversation: 'conversations:read',
  updateConversation: 'conversations:write',
  deleteConversation: ['conversations:delete', 'runs:delete'],
  sendMessage: ['conversations:write', 'runs:create'],
  listMessages: ['conversations:read', 'runs:read'],
  steerConversation: ['conversations:read', 'runs:steer'],
  streamConversation: ['conversations:read', 'runs:read'],
}
function endpoint(method, path, operationId, summary, returns, options = {}) {
  const { body, example, examples, description, query = [], code = 200 } = options
  const parameters = path.includes('{id}')
    ? [{ in: 'path', name: 'id', required: true, schema: { ...str, format: 'uuid' } }]
    : []
  if (path.includes('{requestId}'))
    parameters.push({ in: 'path', name: 'requestId', required: true, schema: uuid })
  const querySchemas = {
    provider: { ...(path.startsWith('/v1/quota') ? one('openai') : provider), default: 'openai' },
    waitSeconds: {
      ...num,
      maximum: 120,
      default: 0,
      description:
        'Wait up to this many seconds after start. Returns HTTP 200 for a terminal run within the wait or 202 for a run to poll.',
    },
    deleteLog: { ...bool, default: false, description: 'Also remove this run’s adapter activity log.' },
    includeHidden: { ...bool, default: false },
    refresh: {
      ...bool,
      default: false,
      description: 'Bypass the 60-second cache. Concurrent requests share one in-flight read.',
    },
    limit: { ...num, minimum: 1, maximum: 500, default: 100 },
    before: {
      ...num,
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
      description: 'Exclusive cursor from nextBefore. Omit to start with the newest sample.',
    },
    after: { ...num, default: 0 },
  }
  const isChat = path.startsWith(conversations)
  if (isChat)
    Object.assign(querySchemas, {
      provider,
      limit: { ...num, minimum: 1, maximum: 100, default: 30 },
      cursor: {
        ...cursor,
        description: 'Use nextCursor from the last page with the same provider filter.',
      },
      older: { ...cursor, description: 'Use olderCursor to page backward. Omit newer.' },
      newer: { ...cursor, description: 'Use newerCursor to fetch later messages. Omit older.' },
      expectedRevision: revision,
      deleteLogs: { ...bool, default: false, description: 'Also try to remove linked activity logs.' },
      runId: uuid,
    })
  for (const name of query)
    parameters.push({
      in: 'query',
      name,
      schema: querySchemas[name],
      ...(['expectedRevision', 'runId'].includes(name) && { required: true }),
    })
  const success =
    options.streamResponse ??
    (returns === 'stream'
      ? {
          description:
            'Server-sent events. Each data field is a JSON Activity. Closes when the run ends.',
          content: {
            'text/event-stream': {
              schema: str,
              example:
                'id: 1\ndata: {"seq":1,"type":"run.started","at":"2026-01-01T00:00:00Z","runId":"example"}\n\n',
            },
          },
        }
      : response(returns))
  const op = {
    operationId,
    summary,
    description,
    tags: [isChat ? 'Conversations' : path.startsWith('/v1/runs') ? 'Runs' : 'Discovery'],
    parameters,
    responses: {
      [code]: success,
      default: {
        ...response('Error'),
        headers: {
          'Retry-After': {
            description: 'Minimum delay in seconds when a retry is appropriate.',
            schema: { type: 'integer', minimum: 1 },
          },
        },
        description:
          '400 invalid input, 401 local token required, 403 scope, login or origin rejected, 404 unknown resource, 409 conflict or uncertain start, 410 expired run or cursor, 429 request rate, capacity or allowance, 5xx backend failure. Check code and honor Retry-After when supplied.',
      },
    },
  }
  if (path !== '/health') {
    const scope = scopes[operationId]
    const required = [scope].flat()
    if (!required.length || required.some((grant) => grant !== 'owner' && !appScopes.includes(grant)))
      throw Error('Specify required access for ' + operationId)
    op['x-required-scope'] = scope
    op.description =
      (description ? description + '\n\n' : '') +
      (scope === 'owner'
        ? 'Owner token only.'
        : 'Requires ' +
          required.map((grant) => '`' + grant + '`').join(' and ') +
          '.' +
          (path.startsWith('/v1/runs') || path.startsWith('/v1/uploads')
            ? ' Runs and uploads belong to the calling client.'
            : ''))
  }
  if (returns === 'RunResponse')
    op.description +=
      '\n\nWithout runs:read the response is a RunReceipt containing only id, provider, status, startedAt and optional finishedAt. Waiting or retrying a request does not grant access to results.'
  if (body)
    op.requestBody = {
      required: true,
      content: { 'application/json': { schema: ref(body), ...(examples ? { examples } : { example }) } },
    }
  if (path === '/health') op.security = []
  ;(paths[path] ??= {})[method] = op
}
// Provider-specific fields are optional in the shared Model response.
schemas.Model.properties.contextWindow = {
  ...tokenWindow,
  description: 'Default Ollama token budget, the smaller of 65,536 and maxContextWindow.',
}
schemas.Model.properties.maxContextWindow = {
  ...tokenWindow,
  description:
    'Largest allowed request in tokens. Uses the model metadata or 65,536 when unavailable. Ollama runtime limits can be lower.',
}
schemas.Model.properties.compactTools = {
  ...bool,
  description: 'Local GGUF runs omit plugins, Node REPL, goals and subagents to reduce input size.',
}
endpoint('get', '/v1/monitor', 'getMonitor', 'Read aggregate local run activity', 'Monitor', {
  description:
    'Read-only snapshot across clients in the current server process. Counts cover up to recentLimit retained in-memory runs, excluding deleted and restored records. Occupied slots include startup. Tokens sum only known turnUsage totals on finished turns. Use measuredTurns for coverage. No model or quota reads. Open [the dashboard](/dashboard) with a scoped app token.',
})
endpoint(
  'get',
  '/v1/capabilities',
  'getCapabilities',
  'Check provider readiness and supported features',
  'Capabilities',
  {
    description: 'Check the CLI, local providers and the maximum execution time. Starts no model turns.',
  },
)
endpoint(
  'delete',
  '/v1/quota/history',
  'deleteQuotaHistory',
  'Clear adapter quota history for this installation',
  'Deleted',
  {
    description:
      'Removes all stored quota samples across accounts, including older records. Future reads may add new readings. Does not reset your subscription.',
  },
)
endpoint('delete', run, 'deleteRun', 'Delete a finished run from adapter history', 'Deleted', {
  query: ['deleteLog'],
  description:
    'Only a finished standalone run belonging to this client can be deleted. For a managed chat, use DELETE /v1/conversations/{id}. CLI-managed threads are unaffected.',
})
endpoint(
  'get',
  '/v1/access',
  'getAccess',
  'Inspect your app token and effective workspace permissions',
  'Access',
  {
    description:
      'Returns only this caller’s grants, allowed workspace roots, default workspace, effective sandbox, server limit and manual review setting. Works without a provider login and starts no worker. Use a scoped app token in Authorize.',
  },
)
endpoint('get', '/health', 'health', 'Check HTTP liveness', 'Health')
endpoint(
  'get',
  '/v1/session',
  'getSession',
  'Check ChatGPT login, included usage and app defaults',
  'Session',
)
endpoint('get', '/v1/quota', 'getQuota', 'Read OpenAI Codex subscription quota', 'Quota', {
  query: ['provider', 'refresh'],
  description:
    'The signed-in global CLI reads account/rateLimits/read without starting a turn. Apps share a snapshot for up to 60 seconds. Set refresh=true to request a fresh reading. The server also refreshes after OpenAI runs. Display remainingPercent, fetchedAt and local reset times. A null window means unavailable. Only OpenAI is supported.',
})
const quotaExample = {
  provider: 'openai',
  fetchedAt: '2026-01-01T12:00:00.000Z',
  ordinaryUsageAllowed: true,
  fiveHour: {
    windowDurationMins: 300,
    usedPercent: 35,
    remainingPercent: 65,
    resetsAt: '2026-01-01T15:00:00.000Z',
  },
  weekly: {
    windowDurationMins: 10080,
    usedPercent: 20,
    remainingPercent: 80,
    resetsAt: '2026-01-05T12:00:00.000Z',
  },
}
paths['/v1/quota'].get.responses[200].content['application/json'].example = quotaExample
endpoint(
  'get',
  '/v1/quota/history',
  'getQuotaHistory',
  'Page through recorded OpenAI quota readings',
  'QuotaHistory',
  {
    query: ['provider', 'limit', 'before'],
    description:
      'SQLite readings partitioned by the CLI account. Successful quota refreshes only, including unchanged readings. Retains the latest 43,200 samples across restarts. May verify the CLI login and remote subscription identity before returning history. Start with limit=10 and omit before. Copy nextBefore into before to fetch older entries until nextBefore is null.',
  },
)
paths['/v1/quota/history'].get.responses[200].content['application/json'].example = {
  samples: [quotaExample],
  nextBefore: null,
}
const exampleEvent = { type: 'quota.snapshot', quota: quotaExample }
endpoint(
  'get',
  '/v1/quota/stream',
  'streamQuota',
  'Follow OpenAI quota with server-sent events',
  'QuotaEvent',
  {
    query: ['provider'],
    description:
      'Use the SDK or curl -N with the local bearer header. Swagger UI buffers this open-ended response. Each connection receives a quota.snapshot and subsequent refreshes. One 60-second timer runs while clients are connected. OpenAI run completions and limit changes also trigger reads. Initial failures use HTTP status codes. Temporary quota.error events leave the stream open for retries. Changes of account or loss of authorization can close it. Reconnecting sends the current snapshot. Use history for prior readings.',
    streamResponse: {
      description:
        'Named server-sent events. Each data field is a JSON QuotaEvent. Ignore keepalive comments.',
      content: {
        'text/event-stream': {
          schema: str,
          'x-event-schema': ref('QuotaEvent'),
          example:
            'event: quota.snapshot\ndata: ' +
            JSON.stringify(exampleEvent) +
            '\n\n' +
            'event: quota.error\ndata: {"type":"quota.error","status":502,"error":"Quota refresh failed. Retrying while connected."}\n\n',
        },
      },
    },
  },
)
endpoint('get', '/v1/providers', 'listProviders', 'List supported providers', 'Providers', {
  description:
    'Provider IDs are stable even if a backend is offline. Check GET /v1/models with the desired provider for live availability.',
})
endpoint(
  'get',
  '/v1/models',
  'listModels',
  'List OpenAI or local Ollama models and reasoning levels',
  'Models',
  {
    query: ['provider', 'includeHidden'],
    description:
      'Choose openai (default) for the ChatGPT CLI picker or ollama for installed local tags. Only models with selectable=true can run. includeHidden adds internal OpenAI entries for diagnostics. Ollama must be running on 127.0.0.1:11434. Cloud models are excluded.',
  },
)
endpoint('get', '/v1/skills', 'listSkills', 'Discover enabled skills for this workspace', 'Skills')
endpoint(
  'get',
  '/v1/integrations',
  'listIntegrations',
  'Discover enabled plugins and callable apps',
  'Integrations',
)
endpoint('post', '/v1/uploads', 'uploadFile', 'Upload a file for a run or steering message', 'Upload', {
  code: 201,
  description:
    'One file up to 8 MiB. UTF-8, PDF, DOCX, XLSX, PPTX, PNG, JPEG, WebP, GIF, WAV or MP3. Use the returned id as attachments[0].uploadId before expiresAt (default 15 minutes). Office and PDF inputs supply text only.',
})
paths['/v1/uploads'].post.requestBody = {
  required: true,
  content: { 'multipart/form-data': { schema: object({ file: { type: 'string', format: 'binary' } }) } },
}
endpoint('delete', '/v1/uploads/{id}', 'deleteUpload', 'Remove a cached upload', 'Deleted')
const chatPrompt =
  'My book club is called Juniper. Six people are coming and our total snack budget is $48. Remember these details for this chat.'

endpoint('post', '/v1/runs', 'startRun', 'Start a new Codex turn', 'RunResponse', {
  code: 202,
  query: ['waitSeconds'],
  body: 'Start',
  examples: {
    bounded: {
      summary: 'Time-limited run',
      value: { prompt: 'Write a one-line project summary.', executionTimeoutSeconds: 120 },
    },
    inspectWorkspace: {
      summary: 'Inspect the app workspace without editing',
      value: {
        prompt: 'List the Markdown files here and summarize their topics.',
        sandbox: 'read-only',
        workspace: '.',
      },
    },
    writeWorkspace: {
      summary: 'Write a file in an allowed subdirectory',
      description:
        'Check GET /v1/access first. Create a drafts directory inside the app root or use . for its root. Requires workspace-write at both levels.',
      value: {
        prompt: 'Create a new outline.md with three headings. Leave an existing file unchanged.',
        workspace: 'drafts',
        sandbox: 'workspace-write',
      },
    },
    standard: {
      summary: 'Non-interactive (default)',
      value: {
        prompt: 'Summarize the attached file in one sentence.',
        attachments: [
          { name: 'notes.txt', text: 'The API runs on localhost and supports live steering.' },
        ],
        effort: 'Light',
      },
    },
    upload: {
      summary: 'Use an uploaded file',
      description: 'Replace the sample UUID with the id returned by POST /v1/uploads.',
      value: {
        prompt: 'Summarize the uploaded document in three bullet points.',
        attachments: [{ uploadId: '123e4567-e89b-42d3-a456-426614174000' }],
      },
    },
    simple: {
      summary: 'Prompt only',
      value: { prompt: 'Explain the purpose of this project in two sentences.' },
    },
    model: {
      summary: 'OpenAI — choose a model and effort',
      description: 'Choose a model ID and supported effort from GET /v1/models.',
      value: {
        prompt: 'Review the error handling in this project.',
        provider: 'openai',
        model: 'gpt-6.3-astra',
        effort: 'High',
        webSearch: 'disabled',
      },
    },
    ollama: {
      summary: 'Ollama — use the default local model',
      value: { provider: 'ollama', prompt: 'Reply with the result of 16 + 27. Do not use tools.' },
    },
    localWindow: {
      summary: 'Ollama — override the context window',
      description:
        'Check the chosen model’s maxContextWindow before submitting. A larger budget does not increase the Ollama runner’s configured capacity.',
      value: {
        provider: 'ollama',
        model: 'gemma4:12b',
        effort: 'None',
        contextWindow: 131072,
        prompt: 'Explain when a larger context window helps document analysis.',
      },
    },
    localModel: {
      summary: 'Ollama — select a local model and effort',
      description: 'Replace model and effort with values from GET /v1/models?provider=ollama.',
      value: {
        provider: 'ollama',
        model: 'nemotron-3.5-bolt:e4b',
        effort: 'None',
        prompt: 'Explain how a hash map handles collisions in two sentences.',
      },
    },
    approvedSearch: {
      summary: 'Search approved news sites · either provider',
      description:
        'Requires STEERWICK_WEB_ALLOW including news.google.com. Check capabilities.features.approvedWeb.',
      value: {
        provider: 'ollama',
        webSearch: 'approved',
        prompt: 'Find one current astronomy headline and cite the source.',
      },
    },
    chatOpenAI: {
      summary: 'Chat 1 · Start with OpenAI',
      value: { provider: 'openai', persist: true, prompt: chatPrompt },
    },
    chatOllama: {
      summary: 'Chat 1 · Start with Ollama',
      value: { provider: 'ollama', persist: true, prompt: chatPrompt },
    },
    chatUpdate: {
      summary: 'Chat 2 · Update the headcount',
      description: 'Replace previousRunId with the id from the completed Chat 1 response.',
      value: {
        previousRunId: '11111111-1111-4111-8111-111111111111',
        prompt: 'Two more people are coming. Keep the total budget unchanged.',
      },
    },
    chatRecall: {
      summary: 'Chat 3 · Check what the agent remembers',
      description: 'Use the id from Chat 2. Look for Juniper, eight people and $6 per person.',
      value: {
        previousRunId: '22222222-2222-4222-8222-222222222222',
        prompt: 'What is the club name, final headcount and snack budget per person?',
      },
    },
    plan: {
      summary: 'Plan a change and save the thread',
      value: {
        prompt: 'Plan how to add integration tests for this project.',
        mode: 'plan',
        persist: true,
      },
    },
    structured: {
      summary: 'Return structured JSON',
      value: {
        prompt: 'List three test cases for a file upload endpoint.',
        outputSchema: {
          type: 'object',
          properties: { cases: { type: 'array', items: { type: 'string' } } },
          required: ['cases'],
          additionalProperties: false,
        },
      },
    },
    automaticSkills: {
      summary: 'Let Codex choose a skill',
      description:
        'Enable STEERWICK_AUTO_SKILLS=1 at server startup. Omit skills to allow native selection. The model may choose no skill.',
      value: {
        prompt:
          'Plan a local app that uses Steerwick to translate text. Explain how to connect and select a model.',
      },
    },
    skill: {
      summary: 'Use an enabled skill',
      description: 'Replace the skill name with an enabled name from GET /v1/skills.',
      value: { prompt: 'Review this project and summarize the main risks.', skills: ['review'] },
    },
    approval: {
      summary: 'Manual approval test (decline first)',
      value: {
        prompt:
          "This is an approval-flow test. Request one-time user approval through the shell tool for exactly 'printf APPROVAL_TEST' before running it. Do not run it without explicit approval. If declined, reply DECLINED and stop. Do not attempt any other command.",
        interaction: 'manual',
        requestTimeoutSeconds: 120,
        effort: 'Light',
      },
    },
  },
  description:
    '**Workspace and sandbox**\n\nCheck `GET /v1/access` with the same token. Omit both fields for the app defaults. Set `workspace` to an existing child such as `drafts` and `sandbox` to `read-only` or `workspace-write`. For multipart put both inside `options`. Access outside the grant returns 403. A saved thread keeps its directory and can only reduce permissions. The response includes the effective settings.\n\n' +
    '**Choose a provider**\n\nNew runs default to `openai` (ChatGPT subscription). Choose `ollama` for local inference. Use `GET /v1/models?provider=ollama` for model IDs and efforts. Ollama disables app mentions and hosted search. Both providers accept webSearch="approved" if features.approvedWeb is true. Saved threads stay on their original provider.\n\n' +
    '**Ollama context window**\n\nSet `contextWindow` in tokens for this request only. Omit for the usual 65,536 tokens or the smaller model limit. Values above `maxContextWindow` and OpenAI overrides return HTTP 400. For multipart, include it in `options`.\n\n' +
    '**Multi-turn chat**\n\nChoose one **Chat 1** JSON example (OpenAI or Ollama), then **Chat 2** and **Chat 3**. Set `waitSeconds` to 30. If still running, poll `GET /v1/runs/{id}`. After each completed turn, copy its new `id` into the next example’s `previousRunId`. Leave Idempotency-Key blank or use a different key per turn. Codex saves the thread, which can include messages and files.\n\n' +
    '**Attach files in one request**\n\n' +
    'Choose `multipart/form-data` in the request body dropdown. Enter a prompt, select one or more files under **files**, and click **Execute**. No upload ID is needed. Set `waitSeconds` to 30 to wait up to 30 seconds for a response.\n\n' +
    'Optional **options** accepts the JSON run settings except `prompt`, for example `{"provider":"ollama","model":"gemma4:12b","effort":"None","contextWindow":131072}`. Use the **application/json** examples below as templates.\n\n' +
    '**Reuse an upload with application/json**\n\n' +
    '1. Send one file to `POST /v1/uploads` and copy the response `id`.\n' +
    '2. Choose **Use an uploaded file** in Examples. Replace the sample UUID in `attachments[0].uploadId` with that `id`. Add one object per file.\n' +
    '3. Click **Execute** before `expiresAt` (default 15 minutes after upload).\n\n' +
    'Only previously uploaded files need `uploadId`. Inline text and base64 attachments omit it. For a prompt alone, omit `attachments`.\n\n' +
    'Runs are non-interactive unless you choose manual. For a test, check that GET /v1/access shows manualRequests=true, choose Manual approval test, set waitSeconds to 30, then Execute. Copy the run id to GET /v1/runs/{id}/requests. Check the full command before responding. Choose Decline for the first test. This uses one real Codex turn. Set persist to save a thread for continuation.',
})
paths['/v1/runs'].post.responses[409] = {
  ...response('Error'),
  description:
    'The workspace differs from the saved thread (WORKSPACE_CONFLICT), the turn is no longer resumable or the idempotency key conflicts with an earlier start. For CONVERSATION_MANAGED, send a new prompt with POST /v1/conversations/{id}/messages.',
}
paths['/v1/runs'].post.responses[403] = {
  ...response('Error'),
  description:
    'The credential lacks runs:create, the workspace is unavailable or outside the grant (WORKSPACE_DENIED), or the requested mode exceeds the permitted sandbox (SANDBOX_DENIED). Login and manual review restrictions also apply.',
}
paths['/v1/runs'].post.requestBody.content['multipart/form-data'] = {
  schema: object(
    {
      prompt: { ...prompt, example: 'Summarize each attached document in three bullet points.' },
      files: {
        ...array({ type: 'string', format: 'binary' }),
        minItems: 1,
        maxItems: 10,
        description:
          'Repeat files for multiple attachments. Up to 10 attachments, 8 MiB and 256,000 text characters combined. Same file formats as POST /v1/uploads. Files are used for this run without creating upload IDs.',
      },
      options: {
        ...str,
        example: '{"provider":"openai","effort":"Medium","workspace":".","sandbox":"read-only"}',
        description:
          'JSON object containing optional Start properties except prompt, up to 1 MiB. Existing attachments count toward the combined limits.',
      },
    },
    ['prompt', 'files'],
  ),
}
paths['/v1/runs'].post.parameters.push({
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  schema: { ...str, minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9._:-]+$' },
  description:
    'Optional per-client key for one logical start. Reuse with identical JSON or multipart content for up to 24 hours in this server process. Different input returns 409. After restart check run state before retrying.',
})
paths['/v1/runs'].post.responses[200] = response('RunResponse')
endpoint('get', '/v1/runs', 'listRuns', 'List recent runs, newest first', 'Runs')
endpoint(
  'get',
  run + '/activity',
  'getRunActivity',
  'Inspect returned sources and optional tool details',
  'RunActivity',
  {
    description:
      'Loads the last 64 observed calls within 128 KiB. Approved search results are leads, not citations. Enable inspectTools on the conversation to capture commands and tool output. Only enabled transcript conversations retain details after restart. Treat all returned data as sensitive and untrusted.',
  },
)
endpoint('get', run, 'getRun', 'Check progress and read the final answer', 'Run')
endpoint('get', run + '/requests', 'listRequests', 'Review pending approvals or questions', 'Requests', {
  description:
    'Use the run id as the path parameter. For the approval test, check details.command for printf APPROVAL_TEST, then copy the request ID into the respond endpoint as requestId. If requests is empty, check the run status and poll again while running. Show details only to a trusted reviewer.',
})
endpoint(
  'post',
  run + '/requests/{requestId}/respond',
  'respondToRequest',
  'Approve once, decline or answer a pending request',
  'RunResponse',
  {
    body: 'Decision',
    examples: {
      decline: { summary: 'Decline (safe test)', value: { decision: 'decline' } },
      approve: { summary: 'Approve this reviewed request', value: { decision: 'approve' } },
      answer: {
        summary: 'Answer a question (replace the question ID and label)',
        value: { decision: 'answer', answers: { q1: 'CSV' } },
      },
    },
    description:
      'Use the run ID for id and the pending request ID for requestId. In the test choose Decline, then check GET /v1/runs/{id}/events for request.declined. To answer a question use the actual question IDs. Approvals can allow commands beyond the sandbox. Duplicate, expired and stale replies fail with 409.',
  },
)
endpoint('post', run + '/steer', 'steerRun', 'Add an instruction to the active turn', 'RunResponse', {
  body: 'Steering',
  example: { message: 'Focus on the setup steps and keep the answer under 100 words.' },
  description:
    'Returns when Codex accepts the instruction. Use while status is running. In a managed chat this records the same steering input as the conversation route. Use one route per instruction.',
})
endpoint('post', run + '/cancel', 'cancelRun', 'Request interruption of an active turn', 'RunResponse', {
  code: 202,
})
endpoint(
  'get',
  run + '/events',
  'listEvents',
  'Read a page of activity after a sequence number',
  'Events',
  {
    query: ['after', 'limit'],
    description:
      'Pass nextAfter as after for the next page. Use this endpoint in Swagger for live polling.',
  },
)
endpoint(
  'get',
  run + '/stream',
  'streamEvents',
  'Follow activity live with server-sent events',
  'stream',
  {
    query: ['after'],
    description:
      'Replays events after the cursor, then follows live. Supports Last-Event-ID. Use the SDK or curl -N for incremental display. Swagger buffers the response.',
  },
)
const retryKey = {
  ...paths['/v1/runs'].post.parameters.find((param) => param.name === 'Idempotency-Key'),
  description:
    'Choose a fresh unique key per intent. Retry the identical payload and files with that key for up to 24 hours, including after restart. Changed input returns 409. On an uncertain outcome, inspect the chat before taking further action.',
}
endpoint(
  'post',
  conversations,
  'createConversation',
  'Create a saved chat without starting a turn',
  'Conversation',
  {
    code: 201,
    body: 'CreateConversation',
    description:
      'Save the returned id. POST to its messages resource to start a Codex thread on the first prompt. Both providers support continuation. Choose metadata to avoid storing an extra local copy of the text in Steerwick. Codex still stores the native thread. Use standalone Runs for ephemeral work.',
    examples: {
      metadata: { summary: 'Metadata only', value: { persist: true, historyMode: 'metadata' } },
      openai: {
        summary: 'Expense tracker · OpenAI',
        value: {
          persist: true,
          title: 'Expense tracker',
          provider: 'openai',
          historyMode: 'transcript',
        },
      },
      ollama: {
        summary: 'Expense tracker · Ollama',
        value: {
          persist: true,
          title: 'Expense tracker',
          provider: 'ollama',
          historyMode: 'transcript',
        },
      },
    },
  },
)
paths[conversations].post.parameters.push(retryKey)
endpoint(
  'get',
  conversations,
  'listConversations',
  'List your chats by recent activity',
  'Conversations',
  {
    query: ['provider', 'limit', 'cursor'],
    description:
      'Omit provider for both providers. No prompt previews. Refresh from the first page after changes.',
  },
)
endpoint('get', chat, 'getConversation', 'Reopen a chat and read its current revision', 'Conversation', {
  description:
    'Use activeRunId for live controls. When state is needs_recovery, inspect the last run and avoid replaying actions.',
})
endpoint('patch', chat, 'updateConversation', 'Rename an idle chat or change defaults', 'Conversation', {
  body: 'UpdateConversation',
  description:
    'Copy the latest revision into expectedRevision. Send null to clear effort or contextWindow. Changing historyMode to metadata purges stored display text. The original workspace and provider stay fixed.',
  examples: {
    rememberWeb: {
      summary: 'Remember approved sites for this chat',
      value: { expectedRevision: 1, approvedWeb: true },
    },
    rename: {
      summary: 'Rename the chat',
      value: { expectedRevision: 1, title: 'Offline expense tracker' },
    },
    purge: {
      summary: 'Purge transcript text and stop saving it',
      value: { expectedRevision: 1, historyMode: 'metadata' },
    },
  },
})
endpoint('post', chat + '/messages', 'sendMessage', 'Send a prompt as a new turn', 'MessageResponse', {
  body: 'SendMessage',
  query: ['waitSeconds'],
  code: 202,
  description:
    'Set waitSeconds to 30 to try a sequence. Save runId immediately. Check run.status and read run.output on completion with runs:read. Without that grant run contains only a receipt. Poll GET /v1/runs/{id} after 202. A busy conversation returns 409. Wait or explicitly steer the active run. Send only the new prompt, without previousRunId or thread IDs.\n\n' +
    'Choose multipart/form-data for direct files. Put turn settings in options. Ollama allows disabled or approved search and no app mentions. Use webSearch="approved" for a single turn on either provider when features.approvedWeb is true. contextWindow applies only to Ollama. Do not combine plan mode and outputSchema. Manual review must be enabled for each turn and on the server. Handle requests through the Runs API.',
  examples: {
    design: {
      summary: '1 · Design the app',
      value: { prompt: 'Design an expense tracker. Keep transactions local.' },
    },
    schema: {
      summary: '2 · Generate the schema',
      value: { prompt: 'Generate a SQLite schema for that design.' },
    },
    revision: {
      summary: 'Guard against an outdated view',
      value: { prompt: 'Review my design.', expectedRevision: 1 },
    },
    manual: {
      summary: 'Allow manual review for this turn',
      value: {
        prompt: 'Suggest changes to the database schema.',
        interaction: 'manual',
        requestTimeoutSeconds: 120,
      },
    },
  },
})
const sendMessage = paths[chat + '/messages'].post
sendMessage.parameters.push(retryKey)
sendMessage.responses[200] = response('MessageResponse')
const multipartMessage = structuredClone(
  paths['/v1/runs'].post.requestBody.content['multipart/form-data'],
)
multipartMessage.schema.properties.options = {
  ...str,
  example: '{"sandbox":"read-only"}',
  description:
    'JSON object of optional SendMessage fields except prompt, up to 1 MiB. Existing attachments count toward the combined limits.',
}
sendMessage.requestBody.content['multipart/form-data'] = multipartMessage
endpoint('get', chat + '/messages', 'listMessages', 'Read ordered conversation history', 'Messages', {
  query: ['older', 'newer', 'limit'],
  description:
    'Open the latest page, ordered oldest first. Use one cursor at a time. Check contentAvailable before displaying text. An unavailable body or a retention gap does not reset the native thread.',
})
endpoint(
  'post',
  chat + '/steer',
  'steerConversation',
  'Redirect a specific running turn',
  'SteerResponse',
  {
    body: 'ConversationSteering',
    example: {
      expectedRunId: '11111111-1111-4111-8111-111111111111',
      message: 'Use SQLite for local storage.',
    },
    description:
      'Replace expectedRunId with the active run ID. This uses the same operation as POST /v1/runs/{id}/steer. Pick one route per instruction. A late steer returns 409 instead of targeting a different run. Steering cannot resolve a pending approval.',
  },
)
endpoint('get', chat + '/stream', 'streamConversation', 'Stream events for one linked run', 'stream', {
  query: ['runId', 'after'],
  description:
    'Pin the run ID from the send result. Track the event sequence separately for each run. A 410 means the buffer expired. Refresh the run and messages. Use an SDK or curl -N for live updates as Swagger buffers the stream.',
})
paths[chat + '/stream'].get.parameters.push({
  name: 'Last-Event-ID',
  in: 'header',
  schema: { ...str, pattern: '^[0-9]+$' },
  description: 'Last received event sequence for this run. Takes precedence over after.',
})
endpoint(
  'delete',
  chat,
  'deleteConversation',
  'Delete an idle chat and linked run records',
  'ConversationDeletion',
  {
    query: ['expectedRevision', 'deleteLogs'],
    description:
      'Supply the latest revision. This removes Steerwick history. Codex threads, provider data, file changes and independent copies can remain. Activity logs are retained unless requested. Inspect logFailures afterward.',
  },
)
const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Steerwick',
    version: manifest.version,
    description:
      'Start, monitor and steer agents from your own applications. Steerwick runs on your computer and connects to the Codex CLI with your ChatGPT plan or a local Ollama model. Run `npm run --silent token -- create demo discovery:read,runs:create,runs:read` in a private terminal and paste the token value into **Authorize**. Use `GET /v1/access` to inspect your grants.\n\n' +
      '**Try a saved chat**\n\nRun `npm run --silent token -- create chat discovery:read,conversations:read,conversations:write,runs:create,runs:read,runs:steer`. Authorize with that app token. Open **Conversations**, create a chat, then send the two expense tracker prompts using the same conversation ID. Sending starts real model work. The service manages continuation. Use **Runs** for individual actions, approvals and cancellation with the corresponding grants.\n\n' +
      'Protected endpoints share 60 requests per one-second window per server, including failed authentication. On `REQUEST_RATE_LIMITED` (HTTP 429), wait for `Retry-After` before retrying. A token defaults to read-only. For edits, set STEERWICK_SANDBOX=workspace-write at startup and issue the token with `--workspace /absolute/path --sandbox workspace-write` under an allowed server root. For a quota display use `npm run --silent token create dashboard` and copy only the token field. Visit [the local dashboard](/dashboard) for monitoring. Check GET /v1/capabilities for readiness. Never paste an OpenAI key or a ChatGPT credential. Use GET /v1/providers and GET /v1/models to choose a provider and model. GET /v1/session requires an OpenAI login.',
  },
  servers: [{ url: '/' }],
  security: [{ localToken: [] }],
  paths,
  components: {
    securitySchemes: {
      localToken: {
        type: 'http',
        scheme: 'bearer',
        description:
          'Paste only the app token value. Create one with npm run --silent token -- create demo discovery:read,runs:create,runs:read. Reserve the owner token for administration.',
      },
    },
    schemas,
  },
}
writeFileSync(new URL('../openapi.json', import.meta.url), JSON.stringify(spec, null, 2) + '\n')
