"""Generated from openapi.json by npm run generate. Do not edit."""
from typing import Any, Literal, TypedDict, Union

VERSION = "1.10.0"
OPERATIONS = {
    "getMonitor": ("GET", "/v1/monitor"),
    "getCapabilities": ("GET", "/v1/capabilities"),
    "deleteQuotaHistory": ("DELETE", "/v1/quota/history"),
    "getQuotaHistory": ("GET", "/v1/quota/history"),
    "deleteRun": ("DELETE", "/v1/runs/{id}"),
    "getRun": ("GET", "/v1/runs/{id}"),
    "getAccess": ("GET", "/v1/access"),
    "health": ("GET", "/health"),
    "getSession": ("GET", "/v1/session"),
    "getQuota": ("GET", "/v1/quota"),
    "streamQuota": ("GET", "/v1/quota/stream"),
    "listProviders": ("GET", "/v1/providers"),
    "listModels": ("GET", "/v1/models"),
    "listSkills": ("GET", "/v1/skills"),
    "listIntegrations": ("GET", "/v1/integrations"),
    "uploadFile": ("POST", "/v1/uploads"),
    "deleteUpload": ("DELETE", "/v1/uploads/{id}"),
    "startRun": ("POST", "/v1/runs"),
    "listRuns": ("GET", "/v1/runs"),
    "getRunActivity": ("GET", "/v1/runs/{id}/activity"),
    "listRequests": ("GET", "/v1/runs/{id}/requests"),
    "respondToRequest": ("POST", "/v1/runs/{id}/requests/{requestId}/respond"),
    "steerRun": ("POST", "/v1/runs/{id}/steer"),
    "cancelRun": ("POST", "/v1/runs/{id}/cancel"),
    "listEvents": ("GET", "/v1/runs/{id}/events"),
    "streamEvents": ("GET", "/v1/runs/{id}/stream"),
    "createConversation": ("POST", "/v1/conversations"),
    "listConversations": ("GET", "/v1/conversations"),
    "getConversation": ("GET", "/v1/conversations/{id}"),
    "updateConversation": ("PATCH", "/v1/conversations/{id}"),
    "deleteConversation": ("DELETE", "/v1/conversations/{id}"),
    "sendMessage": ("POST", "/v1/conversations/{id}/messages"),
    "listMessages": ("GET", "/v1/conversations/{id}/messages"),
    "steerConversation": ("POST", "/v1/conversations/{id}/steer"),
    "streamConversation": ("GET", "/v1/conversations/{id}/stream"),
}


class QuotaWindow(TypedDict):
    windowDurationMins: Literal[300, 10080]
    usedPercent: float
    remainingPercent: float
    resetsAt: Union[str, None]


class Quota(TypedDict):
    provider: Literal["openai"]
    fetchedAt: str
    ordinaryUsageAllowed: Union[bool, None]
    fiveHour: Union[QuotaWindow, None]
    weekly: Union[QuotaWindow, None]


class QuotaHistory(TypedDict):
    samples: list[Quota]
    nextBefore: Union[int, None]


class QuotaEventVariant1(TypedDict):
    type: Literal["quota.snapshot"]
    quota: Quota


class QuotaEventVariant2(TypedDict):
    type: Literal["quota.error"]
    status: int
    error: str


QuotaEvent = Union[QuotaEventVariant1, QuotaEventVariant2]


class Provider(TypedDict):
    id: Literal["openai", "ollama"]
    name: str
    isDefault: bool


class Providers(TypedDict):
    providers: list[Provider]


class PendingRequest(TypedDict):
    id: str
    asynchronous: bool
    kind: Literal["command", "fileChange", "permissions", "question"]
    expiresAt: str
    details: dict[str, Any]


class Requests(TypedDict):
    requests: list[PendingRequest]


class DecisionVariant1(TypedDict):
    decision: Literal["approve", "decline"]


class DecisionVariant2(TypedDict):
    decision: Literal["answer"]
    answers: dict[str, str]


Decision = Union[DecisionVariant1, DecisionVariant2]


class Upload(TypedDict):
    id: str
    name: str
    kind: Literal["text", "image", "audio"]
    size: int
    expiresAt: str


class Deleted(TypedDict):
    deleted: bool


class Skill(TypedDict):
    name: str
    description: str
    scope: str
    pluginId: Union[str, None]


class Skills(TypedDict):
    skills: list[Skill]


class Integration(TypedDict):
    type: Literal["plugin", "app"]
    id: str
    name: str


class Integrations(TypedDict):
    integrations: list[Integration]


class _UsageRequired(TypedDict):
    inputTokens: int
    outputTokens: int
    totalTokens: int


class Usage(_UsageRequired, total=False):
    cachedInputTokens: int
    cacheWriteInputTokens: int
    reasoningOutputTokens: int


class ProviderActivity(TypedDict):
    provider: Literal["openai", "ollama"]
    active: int
    pendingRequests: int
    completed: int
    failed: int
    timedOut: int
    cancelled: int
    interrupted: int
    measuredTurns: int
    totalTokens: int


class Monitor(TypedDict):
    serverVersion: str
    sampledAt: str
    capacity: int
    occupied: int
    recentLimit: int
    providers: list[ProviderActivity]


class Access(TypedDict):
    owner: bool
    scopes: list[Literal["quota:read", "monitor:read", "discovery:read", "runs:create", "runs:read", "runs:steer", "runs:cancel", "runs:delete", "uploads:write", "requests:read", "requests:respond", "conversations:read", "conversations:write", "conversations:delete"]]
    workspace: str
    workspaceRoots: list[str]
    sandbox: Literal["read-only", "workspace-write"]
    serverSandbox: Literal["read-only", "workspace-write"]
    manualRequests: bool


class CapabilitiesProvidersOpenai(TypedDict):
    ready: bool
    message: str


class CapabilitiesProvidersOllama(TypedDict):
    ready: bool
    message: str


class CapabilitiesProviders(TypedDict):
    openai: CapabilitiesProvidersOpenai
    ollama: CapabilitiesProvidersOllama


class CapabilitiesFeatures(TypedDict):
    streaming: bool
    runActivity: bool
    conversationWeb: bool
    approvedWeb: bool
    autoSkills: bool
    steering: bool
    uploads: bool
    quota: bool
    persistence: bool
    idempotency: bool
    conversations: bool
    transcripts: bool


class Capabilities(TypedDict):
    serverVersion: str
    cliVersion: Union[str, None]
    cliCompatible: bool
    sandbox: Literal["read-only", "workspace-write"]
    manualRequests: bool
    maxRunSeconds: int
    providers: CapabilitiesProviders
    features: CapabilitiesFeatures


class Health(TypedDict):
    status: Literal["ok"]


class Session(TypedDict):
    cliPath: str
    cliVersion: str
    manualRequests: bool
    auth: Literal["chatgpt"]
    ordinaryUsageAllowed: Union[bool, None]
    workspace: str
    sandbox: Literal["read-only", "workspace-write"]


class Effort(TypedDict):
    id: str
    label: str
    description: str


class ModelServiceTiersItem(TypedDict):
    id: str
    name: str
    description: str


class _ModelRequired(TypedDict):
    provider: Literal["openai", "ollama"]
    selectable: bool
    catalogId: str
    hidden: bool
    inputModalities: list[str]
    serviceTiers: list[ModelServiceTiersItem]
    defaultServiceTier: Union[str, None]
    id: str
    name: str
    description: str
    isDefault: bool
    defaultEffort: str
    efforts: list[Effort]


class Model(_ModelRequired, total=False):
    contextWindow: int
    maxContextWindow: int
    compactTools: bool


class Models(TypedDict):
    provider: Literal["openai", "ollama"]
    cliVersion: str
    models: list[Model]


class _StartAttachmentsItemVariant1Required(TypedDict):
    uploadId: str


class StartAttachmentsItemVariant1(_StartAttachmentsItemVariant1Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class StartAttachmentsItemVariant2(TypedDict):
    name: str
    text: str


class _StartAttachmentsItemVariant3Required(TypedDict):
    name: str
    base64: str


class StartAttachmentsItemVariant3(_StartAttachmentsItemVariant3Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class _StartRequired(TypedDict):
    prompt: str


class Start(_StartRequired, total=False):
    workspace: str
    sandbox: Literal["read-only", "workspace-write"]
    contextWindow: int
    provider: Literal["openai", "ollama"]
    attachments: list[Union[StartAttachmentsItemVariant1, StartAttachmentsItemVariant2, StartAttachmentsItemVariant3]]
    skills: list[str]
    mentions: list[str]
    interaction: Literal["none", "manual"]
    executionTimeoutSeconds: int
    requestTimeoutSeconds: int
    persist: bool
    previousRunId: str
    mode: Literal["default", "plan"]
    webSearch: Literal["disabled", "cached", "indexed", "live", "approved"]
    verbosity: Literal["low", "medium", "high"]
    reasoningSummary: Literal["auto", "concise", "detailed", "none"]
    serviceTier: str
    outputSchema: dict[str, Any]
    model: str
    effort: str


class _SteeringAttachmentsItemVariant1Required(TypedDict):
    uploadId: str


class SteeringAttachmentsItemVariant1(_SteeringAttachmentsItemVariant1Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class SteeringAttachmentsItemVariant2(TypedDict):
    name: str
    text: str


class _SteeringAttachmentsItemVariant3Required(TypedDict):
    name: str
    base64: str


class SteeringAttachmentsItemVariant3(_SteeringAttachmentsItemVariant3Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class _SteeringRequired(TypedDict):
    message: str


class Steering(_SteeringRequired, total=False):
    attachments: list[Union[SteeringAttachmentsItemVariant1, SteeringAttachmentsItemVariant2, SteeringAttachmentsItemVariant3]]
    skills: list[str]
    mentions: list[str]


class SkillRead(TypedDict):
    name: str
    source: Literal["automatic", "explicit"]
    kind: Literal["instructions", "resource"]
    at: str


class _SearchResultRequired(TypedDict):
    title: str
    link: str


class SearchResult(_SearchResultRequired, total=False):
    source: str
    pubDate: str
    description: str


class _ActivityCallRequired(TypedDict):
    kind: str
    status: str
    startedAt: str


class ActivityCall(_ActivityCallRequired, total=False):
    finishedAt: str
    durationMs: int
    name: str
    arguments: str
    command: str
    cwd: str
    exitCode: int
    output: str
    engine: str
    sources: list[SearchResult]


class RunActivity(TypedDict):
    runId: str
    workspace: str
    sandbox: Literal["read-only", "workspace-write"]
    finished: bool
    retention: Literal["memory", "transcript", "unavailable"]
    inspectTools: bool
    truncated: bool
    calls: list[ActivityCall]


class WebToolAttemptsItem(TypedDict):
    source: Literal["web", "duckduckgo", "news", "reference"]
    status: Literal["unavailable", "empty", "matched"]
    matches: int


class _WebToolRequired(TypedDict):
    tool: Literal["steerwick_web.search", "provider", "browser", "curl"]
    status: Literal["started", "completed", "failed"]


class WebTool(_WebToolRequired, total=False):
    source: Literal["web", "duckduckgo", "news", "reference"]
    attempts: list[WebToolAttemptsItem]


class _RunRequired(TypedDict):
    id: str
    workspace: str
    sandbox: Literal["read-only", "workspace-write"]
    provider: Literal["openai", "ollama"]
    threadId: str
    turnId: str
    model: str
    effort: str
    status: Literal["running", "cancelling", "completed", "cancelled", "failed", "timed_out", "interrupted"]
    startedAt: str
    lastEventId: int


class Run(_RunRequired, total=False):
    conversationId: str
    previousRunId: str
    ordinal: int
    contextWindow: int
    interaction: Literal["none", "manual"]
    pendingRequests: int
    webSearch: Literal["default", "disabled", "approved", "live", "indexed", "cached"]
    webTools: list[WebTool]
    skillReads: list[SkillRead]
    plan: str
    persist: bool
    serviceTier: str
    actualModel: str
    usage: Usage
    turnUsage: Union[Usage, None]
    executionTimeoutSeconds: int
    errorCode: str
    restored: bool
    result: dict[str, Any]
    finishedAt: str
    output: str
    error: str


class _RunReceiptRequired(TypedDict):
    id: str
    provider: Literal["openai", "ollama"]
    status: Literal["running", "cancelling", "completed", "cancelled", "failed", "timed_out", "interrupted"]
    startedAt: str


class RunReceipt(_RunReceiptRequired, total=False):
    finishedAt: str


RunResponse = Union[Run, RunReceipt]


class Runs(TypedDict):
    runs: list[Run]


class _ActivityRequired(TypedDict):
    seq: int
    at: str
    runId: str
    type: str


class Activity(_ActivityRequired, total=False):
    provider: Literal["openai", "ollama"]
    contextWindow: int
    requestId: str
    requestKind: str
    itemType: str
    itemId: str
    status: str
    text: str
    characters: int
    serviceTier: str
    attachments: int
    skills: int
    webSearch: Literal["default", "disabled", "approved", "live", "indexed", "cached"]
    webTool: WebTool
    skillRead: SkillRead
    model: str
    effort: str
    exitCode: int


class Events(TypedDict):
    events: list[Activity]
    nextAfter: int
    hasMore: bool


class _ErrorRequired(TypedDict):
    error: str
    code: str


class Error(_ErrorRequired, total=False):
    retryAfterSeconds: int


class _CreateConversationRequired(TypedDict):
    persist: Literal[True]


class CreateConversation(_CreateConversationRequired, total=False):
    provider: Literal["openai", "ollama"]
    workspace: str
    inspectTools: bool
    approvedWeb: bool
    title: str
    model: str
    effort: str
    sandbox: Literal["read-only", "workspace-write"]
    contextWindow: int
    historyMode: Literal["metadata", "transcript"]


class _UpdateConversationRequired(TypedDict):
    expectedRevision: int


class UpdateConversation(_UpdateConversationRequired, total=False):
    inspectTools: bool
    approvedWeb: bool
    title: str
    model: str
    effort: Union[str, None]
    sandbox: Literal["read-only", "workspace-write"]
    contextWindow: Union[int, None]
    historyMode: Literal["metadata", "transcript"]


class _ConversationRequired(TypedDict):
    id: str
    title: str
    provider: Literal["openai", "ollama"]
    workspace: str
    sandbox: Literal["read-only", "workspace-write"]
    historyMode: Literal["metadata", "transcript"]
    createdAt: str
    updatedAt: str
    expiresAt: str
    revision: int
    state: Literal["empty", "starting", "running", "idle", "needs_recovery"]
    activeRunId: Union[str, None]
    latestRunId: Union[str, None]
    lastCompletedRunId: Union[str, None]
    latestStatus: Union[Literal["running", "cancelling", "completed", "cancelled", "failed", "timed_out", "interrupted"], None]
    pendingRequests: int
    canSend: bool


class Conversation(_ConversationRequired, total=False):
    model: str
    effort: str
    contextWindow: int
    inspectTools: bool
    approvedWeb: bool


class Conversations(TypedDict):
    conversations: list[Conversation]
    nextCursor: Union[str, None]


class ConversationDeletion(TypedDict):
    deleted: bool
    runsDeleted: int
    logsDeleted: int
    logFailures: int
    notice: str


class _SendMessageAttachmentsItemVariant1Required(TypedDict):
    uploadId: str


class SendMessageAttachmentsItemVariant1(_SendMessageAttachmentsItemVariant1Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class SendMessageAttachmentsItemVariant2(TypedDict):
    name: str
    text: str


class _SendMessageAttachmentsItemVariant3Required(TypedDict):
    name: str
    base64: str


class SendMessageAttachmentsItemVariant3(_SendMessageAttachmentsItemVariant3Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class _SendMessageRequired(TypedDict):
    prompt: str


class SendMessage(_SendMessageRequired, total=False):
    sandbox: Literal["read-only", "workspace-write"]
    contextWindow: int
    attachments: list[Union[SendMessageAttachmentsItemVariant1, SendMessageAttachmentsItemVariant2, SendMessageAttachmentsItemVariant3]]
    skills: list[str]
    mentions: list[str]
    interaction: Literal["none", "manual"]
    executionTimeoutSeconds: int
    requestTimeoutSeconds: int
    mode: Literal["default", "plan"]
    webSearch: Literal["disabled", "cached", "indexed", "live", "approved"]
    verbosity: Literal["low", "medium", "high"]
    reasoningSummary: Literal["auto", "concise", "detailed", "none"]
    serviceTier: str
    outputSchema: dict[str, Any]
    model: str
    effort: str
    expectedRevision: int


class _ConversationSteeringAttachmentsItemVariant1Required(TypedDict):
    uploadId: str


class ConversationSteeringAttachmentsItemVariant1(_ConversationSteeringAttachmentsItemVariant1Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class ConversationSteeringAttachmentsItemVariant2(TypedDict):
    name: str
    text: str


class _ConversationSteeringAttachmentsItemVariant3Required(TypedDict):
    name: str
    base64: str


class ConversationSteeringAttachmentsItemVariant3(_ConversationSteeringAttachmentsItemVariant3Required, total=False):
    detail: Literal["auto", "low", "high", "original"]


class _ConversationSteeringRequired(TypedDict):
    expectedRunId: str
    message: str


class ConversationSteering(_ConversationSteeringRequired, total=False):
    attachments: list[Union[ConversationSteeringAttachmentsItemVariant1, ConversationSteeringAttachmentsItemVariant2, ConversationSteeringAttachmentsItemVariant3]]
    skills: list[str]
    mentions: list[str]


class MessageResponse(TypedDict):
    conversationId: str
    messageId: str
    runId: str
    status: Literal["running", "cancelling", "completed", "cancelled", "failed", "timed_out", "interrupted"]
    run: RunResponse


class SteerResponse(TypedDict):
    conversationId: str
    messageId: str
    runId: str


class _MessageRequired(TypedDict):
    id: str
    conversationId: str
    runId: str
    seq: int
    role: Literal["user", "assistant"]
    kind: Literal["prompt", "steer", "reply"]
    createdAt: str
    status: Literal["running", "cancelling", "completed", "cancelled", "failed", "timed_out", "interrupted"]
    contentAvailable: bool


class Message(_MessageRequired, total=False):
    text: str
    truncated: bool


class Messages(TypedDict):
    messages: list[Message]
    olderCursor: Union[str, None]
    newerCursor: Union[str, None]
    hasGaps: bool


class ConversationChanges(TypedDict, total=False):
    inspectTools: bool
    approvedWeb: bool
    title: str
    model: str
    effort: Union[str, None]
    sandbox: Literal["read-only", "workspace-write"]
    contextWindow: Union[int, None]
    historyMode: Literal["metadata", "transcript"]
