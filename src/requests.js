import { randomUUID } from 'node:crypto'
import { Problem } from './codex.js'

const kinds = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'fileChange'],
  ['item/permissions/requestApproval', 'permissions'],
  ['item/tool/requestUserInput', 'question'],
  ['mcpServer/elicitation/request', 'elicitation'],
])

// Only answer methods with a known protocol. Never fall back to affirmative consent.
function denial(kind) {
  if (kind === 'permissions') return { permissions: {}, scope: 'turn' }
  if (kind === 'question') return { answers: {} }
  if (kind === 'elicitation') return { action: 'decline', content: null, _meta: null }
  if (kind === 'command' || kind === 'fileChange') return { decision: 'decline' }
}
export function decline(method, reply) {
  reply(denial(kinds.get(method)))
}

export class Requests {
  entries = new Map()
  constructor(run, manual, seconds) {
    this.run = run
    this.manual = manual
    this.seconds = seconds
  }
  list() {
    return { requests: [...this.entries.values()].map((e) => e.view) }
  }
  // Newer models also send non-blocking questions in agentMessage items.
  // These have no RPC request id. Reply to the same live turn with turn/steer.
  asyncQuestions(item) {
    const { threadId, turnId } = this.run.info
    const questions = item.questions.map((q, i) => ({
      id: 'q' + (i + 1),
      header: 'Question ' + (i + 1),
      question: q.title,
      isSecret: false,
      isOther: true,
      options: q.options?.map((label) => ({ label, description: '' })) ?? null,
    }))
    this.receive(
      {
        method: 'item/tool/requestUserInput',
        params: { threadId, turnId, itemId: item.id, questions, isBlocking: false },
      },
      () => {},
      null,
      true,
    )
  }
  receive(msg, reply, changes, asynchronous = false) {
    const { method, id: rpcId, params: p } = msg
    const kind = kinds.get(method)
    const r = this.run
    const viewable =
      kind === 'question'
        ? p.questions?.length && p.questions.every((q) => q.isSecret === false)
        : kind === 'command'
          ? p.command && (!p.availableDecisions || p.availableDecisions.includes('accept'))
          : kind === 'fileChange'
            ? changes?.length
            : kind === 'permissions'
              ? p.permissions?.fileSystem || p.permissions?.network
              : false
    if (
      !this.manual ||
      !viewable ||
      r.info.status !== 'running' ||
      p.threadId !== r.info.threadId ||
      p.turnId !== r.info.turnId ||
      this.entries.size >= 12
    ) {
      decline(method, reply)
      if (!r.info.finishedAt) r.record('request.declined', { requestKind: kind ?? 'unsupported' })
      return
    }
    const id = randomUUID()
    const expires = Date.now() + this.seconds * 1000
    const view = {
      id,
      kind,
      asynchronous,
      expiresAt: new Date(expires).toISOString(),
      details: { ...p, ...(changes ? { changes } : {}) },
    }
    const timer = setTimeout(() => this.settle(id, 'expired', denial(kind)), this.seconds * 1000)
    timer.unref()
    this.entries.set(id, { rpcId, view, reply, timer, expires })
    this.changed(view, 'pending')
  }
  changed(view, status) {
    this.run.info.pendingRequests = this.entries.size
    this.run.record('request.' + status, { requestId: view.id, requestKind: view.kind })
  }
  settle(id, status, result) {
    const entry = this.entries.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.entries.delete(id)
    if (result !== undefined) entry.reply(result)
    this.changed(entry.view, status)
  }
  resolved(rpcId) {
    for (const [id, e] of this.entries) if (e.rpcId === rpcId) this.settle(id, 'resolved')
  }
  close() {
    for (const [id, e] of this.entries) this.settle(id, 'declined', denial(e.view.kind))
  }
  async respond(id, { decision, answers }) {
    this.run.checkActive()
    const entry = this.entries.get(id)
    if (!entry || entry.sending) throw new Problem(409, 'Request is no longer pending for this run.')
    const { kind, details } = entry.view
    if (Date.now() >= entry.expires) {
      this.settle(id, 'expired', denial(kind))
      throw new Problem(409, 'Request expired.')
    }
    if (decision === 'decline') this.settle(id, 'declined', denial(kind))
    else if (kind === 'question') {
      const questions = details.questions
      if (decision !== 'answer' || Object.keys(answers ?? {}).length !== questions.length)
        throw new Problem(400, 'Answer all questions by ID, or decline.')
      const pairs = questions.map((q) => {
        const value = answers[q.id]
        if (
          !Object.hasOwn(answers, q.id) ||
          !value?.trim() ||
          (q.options?.length && !q.isOther && !q.options.some((o) => o.label === value))
        )
          throw new Problem(
            400,
            'Use an allowed label or a permitted free-text answer for each question.',
          )
        return [q.id, { answers: [value] }]
      })
      if (entry.view.asynchronous) {
        entry.sending = true
        try {
          await this.run.steer(
            { message: questions.map((q) => q.question + ' ' + answers[q.id]).join('\n') },
            {
              question: true,
              check: () => {
                if (!this.entries.has(id) || Date.now() >= entry.expires)
                  throw new Problem(409, 'Question expired.')
              },
            },
          )
          this.settle(id, 'answered')
        } finally {
          entry.sending = false
        }
      } else this.settle(id, 'answered', { answers: Object.fromEntries(pairs) })
    } else {
      if (decision !== 'approve') throw new Problem(400, 'Use approve or decline for this request.')
      // Never let HTTP input specify a command, broader permissions or a persistent policy.
      const result =
        kind === 'permissions'
          ? {
              permissions: Object.fromEntries(
                Object.entries(details.permissions).filter(
                  ([key, value]) => ['fileSystem', 'network'].includes(key) && value != null,
                ),
              ),
              scope: 'turn',
            }
          : { decision: 'accept' }
      this.settle(id, 'approved', result)
    }
    return this.run.info
  }
}
