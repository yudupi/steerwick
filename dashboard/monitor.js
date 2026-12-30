const el = (id) => document.getElementById(id)
const time = (value) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const reset = (value) =>
  new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const number = (value) => value.toLocaleString()
const pct = (value) => value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + '%'
let session,
  hours = 6
el('origin').textContent = location.host

function renderActivity(activity) {
  const providers = activity?.providers ?? []
  el('capacity').hidden = !activity
  document.querySelector('.activity').hidden = !activity
  el('providers').replaceChildren()
  el('segments').replaceChildren()
  if (!activity) return
  el('slots').textContent = activity.occupied + ' / ' + activity.capacity
  const pending = providers.reduce((n, p) => n + p.pendingRequests, 0)
  el('pending').textContent = pending ? pending + ' pending review' : 'No pending reviews'
  for (let i = 0; i < activity.capacity; i++) {
    const slot = document.createElement('i')
    if (i < activity.occupied) slot.className = 'busy'
    el('segments').append(slot)
  }
  el('activityTime').textContent =
    'Updated ' + time(activity.sampledAt) + ' · v' + activity.serverVersion
  for (const p of providers) {
    const row = document.createElement('tr')
    for (const value of [
      p.provider === 'openai' ? 'OpenAI' : 'Ollama',
      p.active,
      p.pendingRequests,
      p.completed,
      p.failed,
      p.timedOut,
      p.cancelled + p.interrupted,
      p.measuredTurns ? number(p.totalTokens) + ' (' + p.measuredTurns + ')' : '—',
    ]) {
      const cell = document.createElement('td')
      cell.textContent = String(value)
      row.append(cell)
    }
    el('providers').append(row)
  }
  el('scope').textContent =
    'Up to ' +
    activity.recentLimit +
    ' recent runs across apps in this process. Stopped includes cancellations and interruptions. Tokens count finished turns with known usage (number of measured turns).'
}
function renderQuota(q) {
  for (const [id, window] of [
    ['short', q?.fiveHour],
    ['long', q?.weekly],
  ]) {
    const card = el(id)
    const value = window?.remainingPercent
    card.querySelector('.metric').textContent = value == null ? '—' : pct(value)
    card.querySelector('.value').setAttribute('stroke-dasharray', (value ?? 0) + ' 100')
    card.querySelector('.reset').textContent = window?.resetsAt
      ? 'Resets ' + reset(window.resetsAt)
      : window
        ? 'Reset unavailable'
        : 'No reading'
  }
  el('updated').textContent = q ? 'Quota checked ' + reset(q.fetchedAt) : ''
  el('allowance').textContent =
    q?.ordinaryUsageAllowed == null
      ? 'Included usage unknown'
      : q.ordinaryUsageAllowed
        ? 'Included usage available'
        : 'Included usage unavailable'
}

function draw() {
  const svg = el('chart')
  svg.replaceChildren()
  if (!session || el('panel').hidden) return
  const end = Date.now(),
    start = end - hours * 3600000
  const samples = session.samples.filter((q) => Date.parse(q.fetchedAt) >= start).reverse()
  el('sampleCount').textContent =
    samples.length +
    ' reading' +
    (samples.length === 1 ? '' : 's') +
    (session.capped ? ' · recent history only' : '')
  const w = svg.clientWidth,
    h = svg.clientHeight
  const empty = !samples.some((s) => s.fiveHour || s.weekly)
  el('empty').hidden = !empty
  if (empty) {
    el('empty').textContent = 'No plan readings in this period.'
    return
  }
  function put(tag, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val)
    if (text != null) node.textContent = text
    svg.append(node)
    return node
  }
  const x = (t) => 40 + ((w - 51) * (t - start)) / (end - start),
    y = (v) => 10 + (h - 43) * (1 - v / 100)
  for (const v of [0, 25, 50, 75, 100]) {
    put('line', { x1: 40, x2: w - 10, y1: y(v), y2: y(v), stroke: '#e4ebeb' })
    put('text', { x: 0, y: y(v) + 4 }, v + '%')
  }
  const ticks = w < 560 ? 3 : 6
  for (let i = 0; i <= ticks; i++) {
    const t = start + ((end - start) * i) / ticks
    put(
      'text',
      { x: x(t), y: h - 5, 'text-anchor': i === 0 ? 'start' : i === ticks ? 'end' : 'middle' },
      i === ticks ? 'Now' : time(t),
    )
  }
  for (const [key, color] of [
    ['fiveHour', '#00816c'],
    ['weekly', '#6659d4'],
  ]) {
    let previous,
      d = ''
    for (const q of samples) {
      const value = q[key]?.remainingPercent
      if (value == null) {
        previous = null
        continue
      }
      const t = Date.parse(q.fetchedAt),
        cx = x(t),
        cy = y(value)
      const gap = !previous || t - previous > 150000
      d += (gap ? 'M' : 'L') + cx + ' ' + cy + ' '
      previous = t
      const point = put('circle', { cx, cy, r: gap || samples.length < 30 ? 3 : 1.8, fill: color })
      const title = document.createElementNS(svg.namespaceURI, 'title')
      title.textContent =
        (key === 'weekly' ? 'Weekly' : '5-hour') + ' · ' + pct(value) + ' at ' + time(t)
      point.append(title)
    }
    if (d) put('path', { d, stroke: color, 'stroke-width': 2.5, fill: 'none', 'pointer-events': 'none' })
  }
}
new ResizeObserver(draw).observe(el('plot'))
el('range').onclick = (event) => {
  if (!event.target.dataset.hours) return
  hours = Number(event.target.dataset.hours)
  for (const button of el('range').children)
    button.setAttribute('aria-pressed', String(button === event.target))
  draw()
}
function display(s, redraw = true) {
  if (session !== s) return
  el('welcome').hidden = true
  el('panel').hidden = false
  el('leave').hidden = false
  el('leave').textContent = s.demo ? 'Exit preview' : 'Disconnect'
  el('refresh').hidden = s.demo
  document.querySelector('.grid').classList.toggle('quotaOnly', !s.activity)
  document.querySelector('.grid').classList.toggle('activityOnly', s.quotaDenied === true)
  for (const item of document.querySelectorAll('.quota,.history')) item.hidden = s.quotaDenied === true
  const warnings = [
    s.demo ? 'Sample data only. Connect a local token to see your own usage.' : '',
    s.activityError,
    s.quotaError,
    s.historyError,
  ].filter(Boolean)
  el('notice').hidden = !warnings.length
  el('notice').textContent = warnings.join(' ')
  el('live').className = !warnings.length ? 'live' : ''
  el('live').textContent = s.demo ? 'Preview' : warnings.length ? 'Partial data' : 'Live'
  renderActivity(s.activity)
  renderQuota(s.quota)
  if (redraw) draw()
}

function stop(message = '') {
  session?.controller.abort()
  session = null
  el('panel').hidden = true
  el('welcome').hidden = false
  el('leave').hidden = true
  el('submit').disabled = false
  el('submit').textContent = 'Connect dashboard'
  el('token').value = ''
  el('error').textContent = message
  el('error').hidden = !message
  for (const id of ['notice', 'live', 'scope', 'activityTime', 'slots', 'pending', 'sampleCount'])
    el(id).textContent = ''
  renderQuota(null)
  renderActivity(null)
  draw()
}
el('leave').onclick = () => stop()
window.addEventListener('pagehide', () => stop())

async function request(s, path) {
  const response = await fetch('/v1/' + path, {
    signal: s.controller.signal,
    headers: { Authorization: 'Bearer ' + s.token },
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
  })
  if (!response.ok) {
    if (response.status === 401 && session === s)
      stop('Invalid or revoked token. Connect with a new app token.')
    const detail = await response.json().catch(() => ({}))
    throw Object.assign(new Error('Request failed'), { status: response.status, code: detail.code })
  }
  return response
}

async function activity(s) {
  try {
    s.activity = await (await request(s, 'monitor')).json()
    s.activityError = ''
  } catch (e) {
    if (e.code === 'INSUFFICIENT_SCOPE') {
      s.activity = null
      s.activityDenied = true
      s.activityError = ''
    } else s.activityError = 'Local activity unavailable. Check the server version and connection.'
  }
}

async function history(s, epoch) {
  const items = []
  let cursor
  try {
    do {
      const page = await (
        await request(s, 'quota/history?limit=500' + (cursor ? '&before=' + cursor : ''))
      ).json()
      if (session !== s || epoch !== s.epoch) return
      items.push(...page.samples)
      cursor = page.nextBefore
    } while (
      cursor &&
      items.length < 2500 &&
      Date.parse(items.at(-1)?.fetchedAt) > Date.now() - 86400000
    )
    if (session !== s || epoch !== s.epoch) return
    s.capped = !!cursor && items.length >= 2500
    s.samples = [...new Map([...s.samples, ...items].map((q) => [q.fetchedAt, q])).values()].slice(
      0,
      2500,
    )
    s.historyError = ''
  } catch {
    if (epoch !== s.epoch) return
    s.historyError = 'Could not load saved history.'
  }
  display(s)
}

function snapshot(s, q) {
  s.quota = q
  s.quotaError = ''
  if (q.fetchedAt !== s.samples[0]?.fetchedAt) s.samples.unshift(q)
  if (s.samples.length > 2500) {
    s.samples.pop()
    s.capped = true
  }
}

// Decode complete SSE frames across arbitrary network chunks. Account changes
// end the stream. Discard the previous account's readings before reconnecting.
async function stream(s) {
  const epoch = ++s.epoch
  let response
  try {
    response = await request(s, 'quota/stream')
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = '',
      first = true
    try {
      while (session === s) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += value
        const frames = buffer.split(/\r?\n\r?\n/)
        buffer = frames.pop()
        for (const frame of frames) {
          const data = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5))
            .join('\n')
          if (!data) continue
          const event = JSON.parse(data)
          if (event.type === 'quota.snapshot') {
            snapshot(s, event.quota)
            if (first) {
              first = false
              void history(s, epoch)
            }
          } else s.quotaError = 'Quota refresh failed. Displayed values may be stale.'
          display(s)
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  } catch (e) {
    if (e.code === 'INSUFFICIENT_SCOPE') {
      s.quotaDenied = true
      s.quotaError = ''
    } else
      s.quotaError =
        e.status === 403
          ? 'Check your Codex ChatGPT login.'
          : 'Quota unavailable. Retrying automatically.'
  }
  if (session !== s) return
  ++s.epoch
  s.quota = null
  s.samples = []
  s.historyError = ''
  if (!s.quotaDenied && (!s.quotaError || response?.ok))
    s.quotaError = 'Quota stream closed. Reconnecting.'
  if (s.quotaDenied && s.activityDenied) return stop('This token needs quota:read or monitor:read.')
  display(s)
  if (!s.quotaDenied) later(s, () => stream(s), 15000)
}

function later(s, fn, ms) {
  if (session !== s) return
  const signal = s.controller.signal
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', cancel)
    if (session === s) fn()
  }, ms)
  const cancel = () => clearTimeout(timer)
  signal.addEventListener('abort', cancel, { once: true })
}
async function poll(s) {
  if (session !== s || s.activityDenied) return
  if (!s.refreshing) await activity(s)
  display(s, false)
  later(s, () => poll(s), 5000)
}
el('refresh').onclick = async () => {
  const s = session
  if (!s || s.demo || s.refreshing) return
  s.refreshing = true
  el('refresh').disabled = true
  try {
    if (!s.activityDenied) await activity(s)
    // The forced read is broadcast to all subscribers by the quota monitor.
    if (!s.quotaDenied && session === s) await (await request(s, 'quota?refresh=true')).json()
  } catch {
    s.quotaError = 'Quota refresh failed. Check your connection and CLI login.'
  } finally {
    s.refreshing = false
    el('refresh').disabled = false
    display(s)
  }
}

el('connect').onsubmit = async (event) => {
  event.preventDefault()
  const token = el('token').value.trim()
  if (!/^(?:sw|ch)_[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(token))
    return stop('Use only the token value from the app credential.')
  stop()
  const s = (session = { controller: new AbortController(), token, samples: [], epoch: 0 })
  el('submit').disabled = true
  el('submit').textContent = 'Connecting…'
  await activity(s)
  if (session !== s) return
  if (!s.activity && !s.activityDenied)
    return stop('Could not reach monitoring. Check that this server is running v1.8.0 or later.')
  s.quotaError = 'Connecting to the quota stream…'
  display(s)
  later(s, () => poll(s), 5000)
  void stream(s)
}
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(el('command').textContent)
    el('copy').textContent = 'Copied'
  } catch {
    window.getSelection().selectAllChildren(el('command'))
    el('copy').textContent = 'Selected'
  }
  setTimeout(() => (el('copy').textContent = 'Copy'), 2000)
}
el('demo').onclick = () => {
  stop()
  const now = Date.now(),
    iso = (t) => new Date(t).toISOString()
  const samples = Array.from({ length: 1441 }, (_, i) => ({
    fetchedAt: iso(now - 60000 * i),
    ordinaryUsageAllowed: true,
    fiveHour: {
      remainingPercent: 100 - Math.floor(((8020 - i) % 300) / 5 + 5 * Math.sin(i / 6) ** 2),
      resetsAt: iso(now + 80 * 60000),
    },
    weekly: { remainingPercent: 64 + Math.floor(i / 41), resetsAt: iso(now + 3 * 86400000) },
  }))
  const activity = {
    serverVersion: '1.10.0',
    sampledAt: iso(now),
    occupied: 2,
    capacity: 6,
    recentLimit: 100,
    providers: ['openai', 'ollama'].map((provider, i) => ({
      provider,
      active: 1,
      pendingRequests: 0,
      completed: i ? 14 : 27,
      failed: i ? 0 : 1,
      timedOut: 0,
      cancelled: i ? 1 : 0,
      interrupted: 0,
      measuredTurns: i ? 13 : 27,
      totalTokens: i ? 83215 : 142031,
    })),
  }
  session = { controller: new AbortController(), demo: true, activity, samples, quota: samples[0] }
  display(session)
}
