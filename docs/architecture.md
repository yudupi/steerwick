# Steerwick architecture · Local AI Agent Platform

[Quickstart](../README.md#quickstart) · [Platform overview](steerwick-platform.svg) · [First app](first-app.md) · [Security](../SECURITY.md) · [Developer guide](developer-guide.md)

Steerwick connects personal applications to the Codex agent runtime. One installation manages API access, workspaces, active turns and monitoring for trusted apps on the same computer. Each active run has its own Codex app-server process.

## Platform boundaries

```mermaid
flowchart TB
  subgraph Machine["Your computer"]
    App["Personal app or local backend"]
    SDK["Python or TypeScript SDK"]
    UI["Swagger UI and dashboard"]
    subgraph SW["Steerwick · Local AI Agent Platform"]
      API["Loopback REST API and event streams"]
      Access["Token scopes and workspace policy"]
      Control["Start, steer, review and cancel"]
      Metrics["Activity and quota monitoring"]
      State[("Private state and logs")]
      API --> Access
      Access --> Control
      Access --> Metrics
      Control --> State
      Metrics --> State
    end
    App --> SDK --> API
    App -->|Direct HTTP| API
    UI --> API
    Control <-->|JSON-RPC| CLI["Codex app-server per run"]
    Metrics -->|Quota refresh| Probe["Codex account reader"]
    CLI -->|Sandboxed file operations| Files["Selected workspace"]
    CLI --> Ollama["Ollama"]
  end
  CLI -->|OpenAI runs| Cloud["OpenAI"]
  Probe -->|Plan limits| Cloud
  style SW fill:#e6f7f4,stroke:#087c70,color:#102e38
  style Control fill:#0b213c,color:#ffffff,stroke:#00867a
```

| Component | Responsibility |
| --- | --- |
| Personal app | Owns the interface, workflow and user decisions. Stores its app credential in trusted local code. |
| Steerwick | Accepts API calls, enforces grants, manages run lifecycles and returns results. Its SDKs provide typed clients for the same HTTP contract. |
| Codex CLI | Manages ChatGPT login, coordinates model and tool calls, and applies the selected sandbox profile. |
| Model provider | Processes the model input. OpenAI inference is remote. Ollama inference runs locally. |

The SDKs execute in the calling app. The platform's HTTP service and Codex workers run on the same computer. A dashboard can request aggregate activity without permission to see individual runs. Subscription readings use a shared cache and can contact OpenAI independently of any model run.

## A run from request to response

```mermaid
sequenceDiagram
    participant App as Personal app
    participant SW as Steerwick
    participant CLI as Codex app-server
    participant P as Selected provider
    App->>SW: POST /v1/runs with app token
    SW->>SW: Check scope, inputs and retry key
    SW->>SW: Resolve app root and permitted run sandbox
    opt Ollama
        SW->>SW: Check installed model and context limit
    end
    SW->>CLI: Initialize worker in the selected workspace
    opt OpenAI
        SW->>CLI: Verify ChatGPT login
    end
    SW->>CLI: Start or resume thread and verify permissions
    opt OpenAI
        SW->>CLI: Confirm account and included usage
    end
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

## How a workspace is selected

The owner selects a primary workspace, additional allowed trees and a maximum mode at startup. A scoped token pins one allowed directory or defaults to the primary tree. Apps have read-only access unless explicitly granted writes. `GET /v1/access` exposes the caller’s effective settings without contacting a provider.

For a run, Steerwick resolves the requested directory against the credential’s root, checks the physical path and selects the permitted mode. It starts a dedicated Codex process there and verifies the named permission profile, working directory, single runtime root, sandbox type and network setting before starting the turn. The process retains those settings for steering. A saved thread can resume only in the same folder with equal or narrower access.

A token's API operations are separate from file permissions. An explicit human approval can authorize broader actions. See the [two-app configuration](developer-guide.md#configure-two-applications).

## Where data goes

| Boundary | What crosses it |
| --- | --- |
| App to Steerwick | A local bearer token, prompts, options, selected files and control messages over loopback HTTP. |
| Steerwick to Codex CLI | JSON-RPC over stdio. The CLI owns ChatGPT credentials. The app's bearer token stays out of the worker environment. |
| OpenAI inference | Input, attachments and relevant tool context can be processed remotely. The CLI uses its own ChatGPT login. Included usage is checked before starts and steering. A check cannot enforce a spending cap. |
| Ollama inference | Local model requests go to the loopback Ollama service. Selecting Ollama never causes an automatic fallback to OpenAI. Configured tools may have their own network access. |
| Workspace and tools | Clients share one OS account. Each worker receives one physical workspace and a read-only or workspace-write profile. An approved escalation can extend access. Treat tools and inputs as untrusted. |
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
| Access and state | [Credentials](../src/access.js), [paths](../src/paths.js), [workspace policy](../src/workspaces.js), [saved runs](../src/run-history.js) |
| Agent lifecycle | [Run engine](../src/runs.js), [approval handling](../src/requests.js), [retry keys](../src/idempotency.js) |
| Providers | [Global Codex CLI](../src/codex.js), [Ollama catalog](../src/ollama.js) |
| Observability | [Quota](../src/quota.js), [activity](../src/monitor.js), [dashboard](../dashboard/index.html) |
| Clients | [Python](../python/README.md), [TypeScript](../sdk/README.md), [example](../examples/notes/README.md) |

See [retention](../README.md#data-and-retention) and [contributing](../CONTRIBUTING.md) for operating limits and verification.
