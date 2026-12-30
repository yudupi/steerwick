import { type Client } from 'openapi-fetch';
import type { paths, components, operations } from './schema.js';
export type { paths, components, operations };
type Schema = components['schemas'];
export type Access = Schema['Access'];
export type Sandbox = Access['sandbox'];
export type Monitor = Schema['Monitor'];
export type Capabilities = Schema['Capabilities'];
export type StartOptions = {
    idempotencyKey?: string;
};
export type Quota = Schema['Quota'];
export type QuotaEvent = Schema['QuotaEvent'];
export type QuotaHistory = Schema['QuotaHistory'];
export type QuotaWindow = Schema['QuotaWindow'];
export type Run = Schema['Run'];
export type RunReceipt = Schema['RunReceipt'];
export type RunResponse = Schema['RunResponse'];
export type Start = Schema['Start'];
export type Provider = Schema['Provider'];
export type ProviderId = Provider['id'];
export type Model = Schema['Model'];
export type Steering = Schema['Steering'];
export type Attachment = NonNullable<Start['attachments']>[number];
export type Skill = Schema['Skill'];
export type Integration = Schema['Integration'];
export type Upload = Schema['Upload'];
export type PendingRequest = Schema['PendingRequest'];
export type Decision = Schema['Decision'];
export type Activity = Schema['Activity'];
export declare class SteerwickError extends Error {
    readonly status: number;
    readonly code?: string | undefined;
    readonly retryAfterSeconds?: number | undefined;
    constructor(status: number, message: string, code?: string | undefined, retryAfterSeconds?: number | undefined);
}
export declare class EventCursorExpiredError extends SteerwickError {
    readonly after: number;
    constructor(message: string, after: number, code?: string);
}
export declare class SteerwickClient {
    readonly api: Client<paths>;
    constructor({ token, baseUrl }: {
        token: string;
        baseUrl?: string;
    });
    health(): Promise<{
        status: "ok";
    }>;
    getAccess(signal?: AbortSignal): Promise<Access>;
    getMonitor(signal?: AbortSignal): Promise<Monitor>;
    getCapabilities(signal?: AbortSignal): Promise<Capabilities>;
    deleteQuotaHistory(): Promise<{
        deleted: boolean;
    }>;
    getSession(): Promise<{
        cliPath: string;
        cliVersion: string;
        manualRequests: boolean;
        auth: "chatgpt";
        ordinaryUsageAllowed: boolean | null;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
    }>;
    getQuota(query?: operations['getQuota']['parameters']['query']): Promise<Quota>;
    getQuotaHistory(query?: operations['getQuotaHistory']['parameters']['query']): Promise<QuotaHistory>;
    /** One snapshot on connect, then updates or recoverable refresh errors. */
    streamQuota({ signal, ...query }?: NonNullable<operations['streamQuota']['parameters']['query']> & {
        signal?: AbortSignal;
    }): AsyncGenerator<QuotaEvent>;
    listProviders(): Promise<{
        id: "openai" | "ollama";
        name: string;
        isDefault: boolean;
    }[]>;
    listModels(query?: operations['listModels']['parameters']['query']): Promise<{
        provider: "openai" | "ollama";
        selectable: boolean;
        catalogId: string;
        hidden: boolean;
        inputModalities: string[];
        serviceTiers: {
            id: string;
            name: string;
            description: string;
        }[];
        defaultServiceTier: string | null;
        id: string;
        name: string;
        description: string;
        isDefault: boolean;
        defaultEffort: string;
        efforts: components["schemas"]["Effort"][];
        contextWindow?: number;
        maxContextWindow?: number;
        compactTools?: boolean;
    }[]>;
    listSkills(): Promise<{
        name: string;
        description: string;
        scope: string;
        pluginId: string | null;
    }[]>;
    listIntegrations(): Promise<{
        type: "plugin" | "app";
        id: string;
        name: string;
    }[]>;
    uploadFile(name: string, file: Blob): Promise<{
        id: string;
        name: string;
        kind: "text" | "image" | "audio";
        size: number;
        expiresAt: string;
    }>;
    deleteUpload(id: string): Promise<{
        deleted: boolean;
    }>;
    listRuns(): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    }[]>;
    /** Without runs:read, mutations return a receipt even when the turn finishes. */
    startRun(body: Start, query?: operations['startRun']['parameters']['query'], options?: StartOptions): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    } | {
        id: string;
        provider: "openai" | "ollama";
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
    }>;
    /** Submit files directly without creating reusable upload IDs. */
    startRunWithFiles({ prompt, ...options }: Start, files: readonly File[], query?: operations['startRun']['parameters']['query'], request?: StartOptions): Promise<RunResponse>;
    run(body: Start, signal?: AbortSignal): Promise<Run>;
    getRun(id: string, signal?: AbortSignal): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    }>;
    deleteRun(id: string, query?: operations['deleteRun']['parameters']['query']): Promise<{
        deleted: boolean;
    }>;
    steerRun(id: string, message: string | Steering): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    } | {
        id: string;
        provider: "openai" | "ollama";
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
    }>;
    listRequests(id: string): Promise<{
        id: string;
        asynchronous: boolean;
        kind: "command" | "fileChange" | "permissions" | "question";
        expiresAt: string;
        details: {
            command?: string | null;
            cwd?: string | null;
            reason?: string | null;
            questions?: {
                id: string;
                question: string;
                header?: string;
                isOther: boolean;
                isSecret: boolean;
                options?: {
                    label: string;
                    description: string;
                }[] | null;
            }[];
            changes?: {
                [key: string]: unknown;
            }[];
            permissions?: {
                [key: string]: unknown;
            };
        } & {
            [key: string]: unknown;
        };
    }[]>;
    respondToRequest(id: string, requestId: string, body: Decision): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    } | {
        id: string;
        provider: "openai" | "ollama";
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
    }>;
    cancelRun(id: string): Promise<{
        id: string;
        workspace: string;
        sandbox: "read-only" | "workspace-write";
        provider: "openai" | "ollama";
        contextWindow?: number;
        threadId: string;
        turnId: string;
        interaction?: "none" | "manual";
        pendingRequests?: number;
        plan?: string;
        persist?: boolean;
        serviceTier?: string;
        actualModel?: string;
        usage?: components["schemas"]["Usage"];
        turnUsage?: components["schemas"]["Usage"] | null;
        executionTimeoutSeconds?: number;
        errorCode?: string;
        restored?: boolean;
        result?: {
            [key: string]: unknown;
        };
        model: string;
        effort: string;
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
        output?: string;
        error?: string;
        lastEventId: number;
    } | {
        id: string;
        provider: "openai" | "ollama";
        status: "running" | "cancelling" | "completed" | "cancelled" | "failed" | "timed_out" | "interrupted";
        startedAt: string;
        finishedAt?: string;
    }>;
    listEvents(id: string, query?: operations['listEvents']['parameters']['query']): Promise<{
        events: components["schemas"]["Activity"][];
        nextAfter: number;
        hasMore: boolean;
    }>;
    /** Resume after a transient disconnect. Only the event GET is retried. */
    streamEvents(id: string, { after, signal, maxRetries, }?: {
        after?: number;
        signal?: AbortSignal;
        maxRetries?: number;
    }): AsyncGenerator<Activity>;
    /** Aborting the wait only stops observation. To stop Codex use cancelRun. */
    wait(id: string, signal?: AbortSignal): Promise<Run>;
}
export { SteerwickClient as CodexClient, SteerwickError as CodexError };
