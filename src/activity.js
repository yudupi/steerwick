// Separate from run metadata, event streams and JSONL. Only retain selected public
// item fields, never whole Codex messages, approval replies or reasoning.
const limit = 128 * 1024
const kinds = new Set([
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'webSearch',
  'imageView',
])
const sensitive =
  /password|passwd|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential|signature/i
function clean(value, max = 8192) {
  if (typeof value !== 'string') return
  const text = value
    .slice(0, max + 512)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/g, '[redacted]')
    .replace(/\b(?:sw_|ch_|sk-|gh[pousr]_|github_pat_|eyJ)[\w.\-]{12,}/g, '[redacted]')
    .replace(/\b(?:basic|bearer)\s+[^\s"',;]+/gi, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(
      /(?:(?:password|passwd|token|secret|credential|api[-_]?key|signature|cookie|authorization)["']?\s*[:=]|--(?:password|token|api-key|secret)\s)[^\n]*/gi,
      '[redacted]',
    )
  return text.slice(0, max) + (value.length > max ? '\n… [truncated]' : '')
}
function show(value) {
  if (value == null) return
  if (typeof value === 'string') return clean(value)
  try {
    return clean(JSON.stringify(value, (key, v) => (sensitive.test(key) ? '[redacted]' : v), 2))
  } catch {
    return '[unavailable]'
  }
}
function sources(report) {
  if (!Array.isArray(report?.results)) return []
  const rows = []
  for (const row of report.results.slice(0, 6)) {
    if (typeof row?.link !== 'string' || row.link.length > 1800 || typeof row.title !== 'string')
      continue
    try {
      const url = new URL(row.link)
      if (
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        [...url.searchParams.keys()].some((k) => sensitive.test(k)) ||
        clean(row.link) !== row.link
      )
        continue
      rows.push({
        title: clean(row.title, 350),
        link: url.href,
        description: clean(row.description, 350),
        source: clean(row.source, 180),
        pubDate: clean(row.pubDate, 100),
      })
    } catch {
      /* Discard malformed result links. */
    }
  }
  return rows
}
export class Activity {
  calls = new Map()
  pending = new Map()
  truncated = false
  constructor(inspect, approved) {
    this.inspect = inspect
    this.approved = approved
  }
  delta(id, text) {
    if (!this.inspect || !this.calls.has(id) || typeof text !== 'string') return
    const old = this.pending.get(id) || ''
    if (old.length < 8193) this.pending.set(id, old + text.slice(0, 8193 - old.length))
  }
  observe(item, done) {
    const search =
      this.approved &&
      item.type === 'mcpToolCall' &&
      item.server === 'steerwick_web' &&
      item.tool === 'search'
    if ((!this.inspect && !search) || !kinds.has(item.type) || typeof item.id !== 'string') return
    const call = this.calls.get(item.id) || { kind: item.type, startedAt: new Date().toISOString() }
    call.status = done ? clean(item.status, 50) || 'completed' : 'started'
    if (done) call.finishedAt = new Date().toISOString()
    if (search) {
      call.name = 'steerwick_web.search'
      if (done) {
        const report = item.result?.structuredContent
        call.sources = sources(report)
        call.engine = clean(report?.source, 60)
        if (this.inspect) call.output = clean(report?.guidance, 900) || show(item.error)
      }
    }
    if (this.inspect) {
      if (item.type === 'commandExecution') {
        call.command = clean(item.command) ?? call.command
        call.cwd = clean(item.cwd, 1024) ?? call.cwd
        if (Number.isInteger(item.exitCode)) call.exitCode = item.exitCode
      }
      if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
        call.name = clean([item.server, item.tool].filter(Boolean).join('.'), 180) || call.name
        call.arguments = show(item.arguments) ?? call.arguments
        if (done && !search) {
          const result = item.result
          call.output = show(
            item.error ??
              result?.structuredContent ??
              result?.content
                ?.filter?.((x) => x?.type === 'text')
                .map((x) => x.text)
                .join('\n') ??
              item.contentItems
                ?.filter?.((x) => x?.type === 'inputText')
                .map((x) => x.text)
                .join('\n'),
          )
        }
      }
      if (item.type === 'webSearch') call.arguments = show(item.action ?? item.query) ?? call.arguments
      if (item.type === 'imageView') call.arguments = clean(item.path, 1024) ?? call.arguments
      if (item.type === 'fileChange') call.arguments = show(item.changes) ?? call.arguments
      if (done && ['commandExecution', 'fileChange'].includes(item.type))
        call.output = clean(item.aggregatedOutput || this.pending.get(item.id) || '')
      if (Number.isSafeInteger(item.durationMs) && item.durationMs >= 0)
        call.durationMs = item.durationMs
    }
    if (done) this.pending.delete(item.id)
    this.calls.set(item.id, call)
    while (this.calls.size > 64 || Buffer.byteLength(JSON.stringify([...this.calls.values()])) > limit) {
      const first = this.calls.keys().next().value
      this.calls.delete(first)
      this.pending.delete(first)
      this.truncated = true
    }
  }
  snapshot() {
    return { inspectTools: this.inspect, truncated: this.truncated, calls: [...this.calls.values()] }
  }
}
