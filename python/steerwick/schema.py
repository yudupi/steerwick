"""Generated from openapi.json by npm run generate. Do not edit."""
from typing import Any, Literal, TypedDict, Union

VERSION = "1.9.0"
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
    "listRequests": ("GET", "/v1/runs/{id}/requests"),
    "respondToRequest": ("POST", "/v1/runs/{id}/requests/{requestId}/respond"),
    "steerRun": ("POST", "/v1/runs/{id}/steer"),
    "cancelRun": ("POST", "/v1/runs/{id}/cancel"),
    "listEvents": ("GET", "/v1/runs/{id}/events"),
    "streamEvents": ("GET", "/v1/runs/{id}/stream"),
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
    scopes: list[Literal["quota:read", "monitor:read", "discovery:read", "runs:create", "runs:read", "runs:steer", "runs:cancel", "runs:delete", "uploads:write", "requests:read", "requests:respond"]]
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
    steering: bool
    uploads: bool
    quota: bool
    persistence: bool
    idempotency: bool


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
    webSearch: Literal["disabled", "cached", "indexed", "live"]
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
    contextWindow: int
    interaction: Literal["none", "manual"]
    pendingRequests: int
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
