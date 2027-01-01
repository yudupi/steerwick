# Building a Steerwick app

Apply these requirements to each AI feature. Use the attached running server's OpenAPI document for exact paths, schemas and scopes. Use version-labelled SDK declarations for method names. If versions differ, prefer the running REST contract. Do not open localhost from the build sandbox or invent provider IDs.

## Connect and sync

1. Before enabling any AI task, show a connection step with a token setup hint, connection status, **Connect & sync**, **Refresh** and **Disconnect**. The user supplies a dedicated scoped token to the trusted backend through its environment or an OS secret manager. In the standalone app, include an Add token step when the backend has no token. Use a masked, transient input on a trusted same-origin local setup page. POST it to that backend, clear the field immediately and keep it only in an isolated server session. Never hardcode a token or store it in browser storage, logs, model inputs or generated HTML. In managed preview use the provided backend environment and a single Connect & sync button. Never ask for a real credential in the frame.
2. The backend checks GET /health and GET /v1/access. Refuse owner credentials and missing scopes. Compute grants from x-required-scope. For basic one-shot tasks use discovery:read, runs:create and runs:read. Show actionable offline, unauthorized, missing-grant and expired-session messages. Enforce Host, Origin, bounded input, request forgery protection and a specific app action per route.
3. Sync providers from GET /v1/providers and readiness from GET /v1/capabilities as appropriate. Model discovery uses GET /v1/models?provider=... . Read the documented response envelopes. Filter selectable models and disable unavailable providers. For strictly local-only use query only Ollama and skip remote discovery.
4. Show a provider selector and a dependent model selector for each AI task. Require explicit choices. Clear stale models and effort when providers change. Ignore stale discovery responses. Offer supported reasoning efforts only. Revalidate server-side before use. Disable submission until connected and synced. Never silently substitute a provider or model.
5. Send a task-specific prompt, provider, model and sandbox "read-only" via POST /v1/runs. Poll GET /v1/runs/{id} with a deadline until terminal. Show progress, errors and the completed output. Avoid resubmitting uncertain starts. Clear credentials and cached choices on disconnect.

## Chat live preview

Keep index.html and up to eight linked sibling .js and .css assets together. Prefer self-contained HTML. Use relative fetch('/route', ...) with JSON and GET or POST. Send no credential to the browser. A managed backend must serve HTML at GET / and return bounded JSON from task routes. Use one of these entry points.

- Python server.py using HTTPServer or ThreadingHTTPServer on 127.0.0.1, serve_forever(), and Content-Length on responses.
- Flask or FastAPI server.py exporting app. Put development server startup behind an if __name__ == "__main__" guard.
- Node server.js using built-in node:http, .listen() and fetch. No npm dependencies in managed mode.
- For other frameworks provide separate launch instructions and a list of exact JSON routes for external preview.

Python can import SteerwickClient from steerwick and read os.environ["STEERWICK_TOKEN"]. Use http.client or the installed Python SDK. Node uses fetch and process.env.STEERWICK_TOKEN. Managed requests target http://127.0.0.1:8787 via Chat's fixed adapter. Only discovery, explicit read-only runs and polling this preview's own runs are available. Limit start fields to prompt, provider, model, optional effort and sandbox. Avoid external resources, filesystem writes, other network requests, package installation and subprocesses. Explain any features that require a standalone backend.

Test missing grants, failed sync, provider changes, stale models, timeouts, duplicate submission prevention and successful rendering with synthetic data. Distinguish fixture results from a live run.
