# Build with Steerwick

| Project | What to try |
| --- | --- |
| [Steerwick Chat](https://github.com/yudupi/steerwick-chat) | Run the local web application with the v1.10.0 Python SDK and REST API. Upload a sample CSV, ask a follow-up on the same Codex thread, steer a live run and inspect an artifact. |
| [Notes](notes/README.md) | Start with a small JavaScript client that summarizes a local Markdown document. |

## Steerwick Chat

Chat lives in a [separate repository](https://github.com/yudupi/steerwick-chat#setup). Start Steerwick, give Chat its own scoped app credential and follow the setup instructions there. Chat listens on `http://127.0.0.1:8790` by default. The Steerwick API stays on its own port.

- [Python backend](https://github.com/yudupi/steerwick-chat/blob/main/chat/upstream.py) shows where to use SDK methods, multipart REST requests and event streams.
- [Browser controller](https://github.com/yudupi/steerwick-chat/blob/main/web/app.js) connects managed conversations, individual runs, steering, live review and per-provider usage.
- [Two-turn test](https://github.com/yudupi/steerwick-chat/blob/main/scripts/live_smoke.py) demonstrates attachment handling and context continuation. It makes real model calls only when you run it.

## Start your own application

The [Steerwick application builder skill](../skills/steerwick-application-builder/SKILL.md) covers standalone runs, persistent chats, grant selection, provider discovery and recovery. To use it with Codex, copy the entire `skills/steerwick-application-builder` directory into your project’s `.agents/skills/` directory. In a new session, try this prompt.

> Use $steerwick-application-builder to build a read-only notes summarizer with Ollama, the Python SDK and a scoped app token. Test with synthetic notes before any live model call.

The skill also includes an offline grant calculator. From the Steerwick checkout, run

```sh
python3 skills/steerwick-application-builder/scripts/scopes.py openapi.json getAccess listModels startRun getRun
```

See the [developer guide](../docs/developer-guide.md) and [conversation walkthrough](../docs/conversations.md) for configuration and payloads.
