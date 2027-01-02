import pkg from '../package.json' with { type: 'json' }

// Probe readiness through the server's existing bounded CLI pool. Never send
// prompts or expose login metadata, paths or raw upstream error messages.
export async function capabilities(runs, policy = { sandbox: runs.sandbox }) {
  let cliVersion = null
  let cliCompatible = false
  function handshake({ cliVersion: version }) {
    cliCompatible = true
    if (typeof version === 'string' && /^\d+\.\d+\.\d+([-+][a-z\d.-]+)?$/i.test(version))
      cliVersion = version
  }
  function unavailable(error, hint) {
    return {
      ready: false,
      message: error.statusCode === 429 ? 'Discovery busy. Try again shortly.' : hint,
    }
  }
  let openai
  try {
    const session = await runs.session(policy)
    handshake(session)
    const allowed = session.ordinaryUsageAllowed
    openai = {
      ready: allowed === true,
      message:
        allowed === true
          ? 'ChatGPT login and included usage confirmed.'
          : allowed === false
            ? 'Included usage unavailable. Check your plan or wait for a reset.'
            : 'Cannot confirm included usage. Check your connection and update Codex.',
    }
  } catch (error) {
    openai = unavailable(
      error,
      error.statusCode === 403
        ? 'Run codex login and choose ChatGPT.'
        : 'Check codex login status, your network and the global Codex installation.',
    )
  }
  let ollama
  try {
    const catalog = await runs.models(false, 'ollama', policy)
    handshake(catalog)
    const ready = catalog.models.some((model) => model.selectable)
    ollama = {
      ready,
      message: ready
        ? 'Local model with tool support found.'
        : 'Install an Ollama model with completion and tool support.',
    }
  } catch (error) {
    ollama = unavailable(error, 'Start Ollama on port 11434 and check ollama list.')
  }
  // Both services can be offline even though the global CLI is healthy.
  if (!cliCompatible) {
    try {
      await runs.use(async (rpc) => handshake({ cliVersion: rpc.version }), {
        ...policy,
        provider: 'ollama',
      })
    } catch {
      // Report an unconfirmed handshake without disclosing the launch error.
    }
  }
  return {
    serverVersion: pkg.version,
    cliVersion,
    cliCompatible,
    sandbox: policy.sandbox,
    manualRequests: runs.manualRequests,
    maxRunSeconds: runs.maxRunSeconds,
    providers: { openai, ollama },
    features: {
      streaming: true,
      approvedWeb: !!runs.web,
      conversationWeb: true,
      runActivity: true,
      autoSkills: runs.autoSkills === true,
      steering: true,
      uploads: true,
      quota: true,
      persistence: true,
      conversations: true,
      transcripts: runs.conversations?.transcripts ?? false,
      idempotency: true,
    },
  }
}
