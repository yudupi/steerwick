# Steerwick architecture

[Quickstart](../README.md#quickstart) · [First app](first-app.md) · [Security](../SECURITY.md) · [Migration](../MIGRATION.md)

Steerwick is a single-user HTTP service for trusted software on one computer. A desktop client, script or local web app backend can use one API for both providers. Each active run has a dedicated Codex app-server process. The HTTP service owns the run lifecycle, local authentication, monitoring and its own records.

## A run from request to response

```mermaid
sequenceDiagram
    participant App as Personal app
    participant SW as Steerwick
    participant CLI as Codex app-server
    participant P as Selected provider
    App->>SW: POST /v1/runs with app token
    SW->>SW: Check scope, inputs and retry key
    SW->>CLI: Initialize worker over stdio
    alt OpenAI
        SW->>CLI: Verify ChatGPT login and allowance
    else Ollama
        SW->>SW: Check installed model and context limit
    end
    SW->>CLI: Start or resume thread and verify permissions
    SW->>CLI: Start turn
    SW-->>App: Run ID (default HTTP 202)
    CLI->>P: Inference
    App->>SW: Subscribe to run stream
    P-->>CLI: Model output
    CLI-->>SW: Events
    SW-->>App: Server-sent events
    opt Active turn
        App->>SW: Steer or cancel
        SW->>CLI: Forward instruction or interrupt
    end
    opt Manual review enabled on server and run
        CLI-->>SW: Approval request or question
        SW-->>App: Pending request event
        App->>SW: Decision or answer
        SW->>CLI: Respond once or decline on timeout
    end
    App->>SW: GET /v1/runs/{id}
    SW-->>App: Status, output and available token usage
```

The diagram shows the default asynchronous response. Events can arrive before the HTTP response and are replayed from a bounded buffer. For short tasks use `waitSeconds`. An HTTP timeout does not establish whether a run started. Use an [idempotency key](../README.md#reliable-starts-and-time-limits) for retries.

## Where data goes

| Boundary | What crosses it |
| --- | --- |
| App to Steerwick | A local bearer token, prompts, options, selected files and control messages over loopback HTTP. |
| Steerwick to Codex CLI | JSON-RPC over stdio. The CLI owns ChatGPT credentials. The app's bearer token stays out of the worker environment. |
| OpenAI inference | Input, attachments and relevant tool context can be processed remotely. The CLI uses its own ChatGPT login. Included usage is checked before starts and steering. A check cannot enforce a spending cap. |
| Ollama inference | Local model requests go to the loopback Ollama service. Selecting Ollama never causes an automatic fallback to OpenAI. Configured tools may have their own network access. |
| Workspace and tools | All clients share the OS account and workspace. The default is read-only. An approved escalation can extend access. Treat tools and inputs as untrusted. |
| Private storage | Credential records, activity logs, account-partitioned quota history and opt-in run metadata live outside the workspace. Codex manages its own thread data. |

## Monitoring and recovery

- **Run events** carry per-run sequence numbers. The SDKs resume interrupted streams from the last sequence. A missing replay window returns HTTP 410. Inspect the current run before continuing.
- **Subscription quota** uses a shared cache, notifications and periodic refresh while subscribers are connected. A detected login change closes old streams. The dashboard can show gaps in history.
- **Activity** is an aggregate of recent in-memory runs across apps. Restarting clears these counters. The historical quota chart reads stored samples independently.
- **Review** requires startup and per-run opt-in, plus separate client permissions to read and answer requests. A terminal state never rolls back a tool's completed effects.

## Find the code

| Component | Implementation |
| --- | --- |
| HTTP endpoints and schemas | [Contract generator](../scripts/spec.js), [OpenAPI](../openapi.json), [HTTP router](../src/http.js) |
| Access and state | [Credentials](../src/access.js), [paths](../src/paths.js), [saved runs](../src/run-history.js) |
| Agent lifecycle | [Run engine](../src/runs.js), [approval handling](../src/requests.js), [retry keys](../src/idempotency.js) |
| Providers | [Global Codex CLI](../src/codex.js), [Ollama catalog](../src/ollama.js) |
| Observability | [Quota](../src/quota.js), [activity](../src/monitor.js), [dashboard](../dashboard/index.html) |
| Clients | [Python](../python/README.md), [TypeScript](../sdk/README.md), [example](../examples/notes/README.md) |

See [retention](../README.md#data-and-retention) and [contributing](../CONTRIBUTING.md) for operating limits and verification.
