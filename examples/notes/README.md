# Steerwick notes example

A terminal example that attaches one or more files directly to a run, shows progress and prints the final summary. It uses the TypeScript SDK from Node. The token stays in the local process.

## Try it with Ollama

From the server project root, install dependencies and start the service. Use the same `PORT` and `STEERWICK_STATE_DIR` environment variables in both terminals if you customized them. Install a local model with tool support in Ollama.

```sh
npm ci --ignore-scripts
npm run check:isolation && npm run up
npm run notes -- --provider ollama --list
npm run notes -- --provider ollama examples/notes/sample.md
```

To select a model, insert `--model MODEL_ID` before the filenames. Choose the exact ID from the list. The sample uses the provider default when you omit this flag. The client reads only the files you name and sends their basenames and contents in a single multipart request. Like any Codex run, it can use enabled tools. Review the sandbox and tool configuration before providing confidential files.

## Try it with OpenAI

The CLI must be signed in to ChatGPT with included usage available. Listing models starts no turn. The second command sends the sample to OpenAI for remote inference and consumes plan usage.

```sh
npm run notes -- --provider openai --list
npm run notes -- --provider openai examples/notes/sample.md
```

## Control a run

- **Progress** goes to stderr. The summary goes to stdout. Use `npm run --silent notes -- --provider ollama examples/notes/sample.md > summary.md` to save the result.
- **Cancel** with Ctrl+C. Once the server returns an ID, the client requests cancellation of that run. If the connection fails, inspect the printed ID before retrying.
- **Manual review** requires an interactive terminal and a server started with `STEERWICK_MANUAL_REQUESTS=1`. Add `--manual` before the filenames. The task asks for a summary without using tools, so you may see no requests. Review the complete details before typing `APPROVE`. Other responses decline that operation. A blank answer declines a question. Unanswered requests expire.
- **Local credentials** default to the owner token. To use a scoped app token, set `STEERWICK_TOKEN` in the local process. Use `discovery:read,runs:create,runs:read,runs:cancel` and add `requests:read,requests:respond` only for trusted manual review. These commands check the service marker in the configured state directory before sending credentials.

If setup fails, run `npm run doctor` to inspect provider readiness. It can check both OpenAI and Ollama without starting inference. Use the Ollama commands above for local-only discovery.
