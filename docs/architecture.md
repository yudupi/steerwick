# Steerwick architecture · Local AI Agent Platform

[Quickstart](../README.md#quickstart) · [Platform overview](steerwick-platform.svg) · [Conversations tutorial](conversations.md) · [Security](../SECURITY.md) · [Developer guide](developer-guide.md)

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
      Chats["Conversations and message history"]
      Control["Start, steer, review and cancel"]
      Metrics["Activity and quota monitoring"]
      State[("Private state and logs")]
      API --> Access
      Access -->|Standalone runs and direct controls| Control
      Access --> Chats --> Control
      Chats --> State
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
| Steerwick | Owns conversation IDs, preferences, optional display history and execution state. Enforces grants and manages run lifecycles for both SDKs and HTTP clients. |
| Codex CLI | Manages ChatGPT login, coordinates model and tool calls, and applies the selected sandbox profile. |
| Model provider | Processes the model input. OpenAI inference is remote. Ollama inference runs locally. |

The SDKs execute in the calling app. The platform's HTTP service and Codex workers run on the same computer. A dashboard can request aggregate activity without permission to see individual runs. Subscription readings use a shared cache and can contact OpenAI independently of any model run.

## Conversations, runs and threads

Consider a chat that starts with “Plan a book club meeting.” During generation the user adds “Budget $48.” After the assistant finishes, the user asks “What's the budget per person if eight attend?” The app has sent three inputs. Two started turns and one changed a turn already in progress.

```mermaid
flowchart TB
  subgraph SW["Steerwick objects owned by one app"]
    C["C1 · Book club conversation"]
    R1["R1 · First run"]
    R2["R2 · Follow-up run"]
    M1["M1 prompt · M2 steer · M3 reply"]
    M2["M4 prompt · M5 reply"]
    C --> R1 --> M1
    C --> R2 --> M2
  end
  subgraph CX["Codex runtime"]
    T["T1 · Saved thread"]
    U1["U1 · First turn, including the steer"]
    U2["U2 · Second turn"]
    T --> U1
    T --> U2
  end
  C -.->|Resumes| T
  R1 -.->|Starts| U1
  R2 -.->|Starts| U2
  style C fill:#0b213c,color:#ffffff,stroke:#00867a
  style T fill:#0b213c,color:#ffffff,stroke:#00867a
```

The labels illustrate identity. Real IDs are opaque. The arrows between Steerwick and Codex represent stored associations. Steerwick launches a new worker for the follow-up and resumes T1 by ID. No worker needs to survive between turns.

| Object | Meaning and lifecycle | What apps use it for |
| --- | --- | --- |
| **Conversation** | A stable Steerwick ID, title, settings, revision and execution state. Initially empty. Bound to at most one native thread. | Reopen a chat, select preferences, start a new turn and read history. |
| **Run** | One execution attempt. A managed run belongs to one conversation. Standalone runs have no managed conversation. | Pin the target of live input, event subscriptions, cancellation and approval decisions. |
| **Thread** | Codex owns the saved context, including tool and model interactions. The first accepted chat prompt establishes the native thread. | Compare `threadId` across full run responses for diagnostics. Steerwick resolves it on continuation. |
| **Turn** | One ordinary successfully started run maps to one Codex turn. A failure during startup can leave no confirmed turn. A turn may involve several model calls and many tools. | Inspect `turnId` when diagnosing runtime behavior. Never use it to initiate work. |
| **Message** | An ordered entry for a user prompt, accepted user steer or final assistant reply. Several entries can share one run ID. Text availability depends on storage settings. | Render chat history by message ID and sequence. An interrupted run can have no assistant reply. |
| **Event** | A notification such as a text delta, item completion, status change or pending request. Sequence numbers restart for each run. | Stream provisional UI updates. Use the pair of run ID and event sequence to reconnect. |
| **Request** | A question or proposed operation requiring a decision in a specific active turn. Each has an ID and deadline. | Read full details and respond through the run's request endpoint. A steer cannot grant approval. |

### One execution engine, two entry points

**Standalone Runs** allow ephemeral work and [explicit continuation](multi-turn.md). The caller manages the latest saved run ID and supplies it as `previousRunId`. **Managed Conversations** own the continuation decision. They submit work to the same run engine and retain a durable reference to the latest attempt. The app sends only the next prompt and any applicable options. Neither interface accepts arbitrary CLI or desktop thread IDs.

1. **Create.** A local metadata write creates C1 without calling the model. Choosing `persist: true` authorizes a saved Codex thread. A separate `historyMode` controls Steerwick's copy of the visible text.
2. **Send.** Check ownership, retry key and revision. Reserve the chat before dispatch. The engine applies the normal provider, workspace, sandbox, model and approval rules. Start a saved thread with `thread/start`, or call `thread/resume` on subsequent turns. Start one new turn with `turn/start`.
3. **Observe and control.** Either steering route targets R1. The conversation route additionally checks `expectedRunId`. The worker sends `turn/steer` with the expected native turn. Both routes attach an accepted user steer to R1. A pending review keeps the run active. The server accepts only a specific response to the request ID for a decision.
4. **Finish.** Checkpoint the outcome, retain a final answer according to policy, release the chat for the next prompt and close the worker. A normal follow-up creates R2 and U2. It never resubmits the display transcript.

The direct run interfaces for status, events, steering, cancellation and review remain available for managed runs. Continuing or deleting one individually could invalidate the chat history. Steerwick rejects those operations with `409 CONVERSATION_MANAGED`. Existing standalone runs remain standalone.

On a full managed run response, `conversationId` identifies the parent chat, `ordinal` counts runs from one and `previousRunId` identifies the predecessor when present. These fields describe execution order. Message `seq` counts history entries across the conversation. Event `seq` counts notifications within one run. A steer advances the message sequence without changing the run ordinal.

### Ownership and recovery

The SQLite database in private state keeps standalone and managed run records separate. This allows existing apps to resume their saved runs after upgrading. The app identity, server workspace, physical chat directory, provider and applicable OpenAI login constrain reuse. Changing a token label cannot transfer ownership. A chat's sandbox may become more restrictive. A different provider, broader sandbox or different folder requires a new conversation.

| Field | Interpretation |
| --- | --- |
| `revision` | Version of the conversation state. Refresh before modifying stale state. An idempotency key identifies a submission separately. |
| `activeRunId` | The current run, when assigned. A chat can be busy during startup before the caller knows the ID. |
| `latestRunId` | Most recent attempt. Failure or cancellation may leave effects on the filesystem and in the native thread. |
| `lastCompletedRunId` | Most recent successful attempt. An older success never becomes a fallback continuation target. |
| `pendingRequests` | Human decisions still pending on the active run. This does not indicate that another turn may begin. |
| `canSend` | Whether chat state permits another send. Account, workspace, model availability, capacity and grants are checked when the request arrives. |

Only one sender may own a chat at a time. A database reservation protects even the first send when there is no prior run to lock. Other conversations can run within the normal server capacity. The process that owns the worker handles its live controls and event replay. Keep an app connected to the same server while a run is active.

Local database updates and native execution cannot be committed together. If a crash leaves dispatch or completion uncertain, the chat can enter `needs_recovery`. Inspect available run metadata and actual side effects. Do not replay a prompt, apply a previous approval or silently switch to a fresh thread. [Recovery and retry examples](conversations.md#recover-a-lost-response) explain how to report this to users.

### Three different histories

1. **Model context** belongs to the saved Codex thread. Available context depends on the model, runtime and any native compaction. Older details can disappear from model context even when the user can scroll back to them.
2. **Message history** belongs to Steerwick. The default stores message metadata. Transcript mode adds display text. Purging that text does not reset Codex context. The transcript cannot repair a lost native thread.
3. **Live execution history** includes deltas and run results held in memory. These can expire even when the transcript and native thread still exist. Separate activity logs contain operational metadata and cannot reconstruct replies.

Use `turnUsage` for the incremental cost in tokens of one turn, including any steering. Some deltas are unknown. Sum only known values and state how many turns were measured. `usage` is cumulative for the native thread. Adding those cumulative values double-counts earlier turns. Neither measure gives remaining context capacity or subscription allowance.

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

For a run, Steerwick resolves the requested directory against the credential’s root, checks the physical path and selects the permitted mode. It starts a dedicated Codex process there and verifies the named permission profile, working directory, single runtime root, sandbox type and network setting before starting the turn. The process retains those settings for steering. A saved thread can resume only in the same folder with equal or narrower filesystem access.

[Approved web access](developer-guide.md#approved-web-access) belongs to the worker for one turn. The CLI launches with a random permission profile and the Codex network proxy. Steerwick checks the active profile and proxy feature before dispatch. Skill resolution uses the same network rules. The worker can also launch a small stdio MCP server for the configured public search services. It validates the source, query and destination address and bounds the HTTPS response. The MCP server sends the same search report in structured and text form so either representation supplies the model with evidence. Steerwick projects tool events onto a fixed set of tool names, engine names, states and counts. The event stream and general metadata stay free of raw search payloads. A separate [inspection endpoint](developer-guide.md#inspect-run-activity) returns bounded search results and, on opted-in conversations, tool details. When both transcript mode and inspection are enabled, the terminal transaction writes a separate activity record linked to the managed run. Model responses and Codex threads can still contain source material.

Every turn starts a fresh worker. When a message omits `webSearch`, the conversation's explicit `approvedWeb: true` preference requests approved access again. A message override wins for that turn. The server rechecks its current policy on every request. A disabled policy rejects approved requests even when previously saved.

For each turn, the worker resolves explicit skill names through Codex `skills/list` in that directory. In [automatic mode](developer-guide.md#automatic-skill-selection), omitting `skills` uses the enabled catalog and filters external bundles by path and invocation policy. Steerwick adds read-only rules for the resulting directories and sends the profile with `thread/start` or `thread/resume`. The workspace remains the only runtime root. Only explicit selections become native skill inputs to `turn/start`. Codex handles implicit selection during its agent loop. A follow-up computes a new profile. A steer keeps the current one.

A token's API operations are separate from file permissions. An explicit human approval can authorize broader actions. See the [two-app configuration](developer-guide.md#configure-two-applications).

## Where data goes

| Boundary | What crosses it |
| --- | --- |
| App to Steerwick | A local bearer token, prompts, options, selected files and control messages over loopback HTTP. |
| Steerwick to Codex CLI | JSON-RPC over stdio. The CLI owns ChatGPT credentials. The app's bearer token stays out of the worker environment. |
| OpenAI inference | Input, attachments and relevant tool context can be processed remotely. The CLI uses its own ChatGPT login. Included usage is checked before starts and steering. A check cannot enforce a spending cap. |
| Ollama inference | Local model requests go to the loopback Ollama service. Selecting Ollama never causes an automatic fallback to OpenAI. Configured tools may have their own network access. |
| Workspace and tools | Clients share one OS account. Each worker receives one physical workspace and a read-only or workspace-write profile. An approved escalation can extend access. Treat tools and inputs as untrusted. |
| Private storage | Credential records, activity logs, account-partitioned quota history, saved runs, conversation metadata, retry records and optional transcript text live outside the workspace. Codex manages its own thread data. |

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
| Managed conversations | [Chat lifecycle, reservations, retry records and message storage](../src/conversations.js) |
| Agent lifecycle | [Run engine](../src/runs.js), [approval handling](../src/requests.js), [retry keys](../src/idempotency.js) |
| Providers | [Global Codex CLI](../src/codex.js), [Ollama catalog](../src/ollama.js) |
| Observability | [Quota](../src/quota.js), [activity](../src/monitor.js), [dashboard](../dashboard/index.html) |
| Clients | [Python](../python/README.md), [TypeScript](../sdk/README.md), [example](../examples/notes/README.md) |

See [retention](../README.md#data-and-retention) and [contributing](../CONTRIBUTING.md) for operating limits and verification.
