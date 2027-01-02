import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Codex, permissionProfile } from '../src/codex.js'
import { webPolicy, publicIP, networkRules, searchModes } from '../src/web.js'
import { serve, results, search } from '../src/web-search.js'

test('approved sites are exact and fail closed on wildcard, non-public IP, URL or malformed input', () => {
  assert.equal(webPolicy({}), null)
  for (const entry of [
    '*',
    '*.example.org',
    'example.org:80',
    'https://example.org',
    'x.local',
    'localhost',
    'example.org,',
    '127.1',
    '0x7f000001',
    'a\n.com',
    '[::1]',
    'bad.example/',
  ]) {
    assert.throws(() => webPolicy({ STEERWICK_WEB_ALLOW: entry }), /public/)
  }
  for (const ip of [
    '::1',
    '::',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fc00::1',
    'fd00::1',
    '2001:db8::1',
    '0.0.0.0',
    '127.0.0.2',
    '169.254.169.254',
    '172.16.1.1',
    '10.1.2.3',
    '192.168.1.2',
    '192.0.2.22',
    '100.64.0.1',
    '224.1.2.3',
  ]) {
    assert.equal(publicIP(ip), false, ip)
    assert.throws(() => webPolicy({ STEERWICK_WEB_ALLOW: ip }), /public/)
  }
  const policy = webPolicy({
    STEERWICK_WEB_ALLOW: 'NEWS.Google.com, www.bing.com,1.1.1.1,2606:4700:4700::1111,news.google.com',
    STEERWICK_WEB_BLOCK: 'google.com,1.1.1.1',
  })
  assert.deepEqual(policy.allow, ['www.bing.com', '2606:4700:4700::1111'])
  assert.deepEqual(searchModes(policy), ['web'])
  assert.equal(
    webPolicy({ STEERWICK_WEB_ALLOW: 'news.google.com', STEERWICK_WEB_BLOCK: 'news.google.com' }),
    null,
  )
  assert.equal(networkRules(policy).domains['1.1.1.1'], 'deny')
  assert.deepEqual(networkRules(null), { enabled: false })
})

test('approved profile requires active proxy confirmation even when CLI reports network access', async () => {
  const web = webPolicy({ STEERWICK_WEB_ALLOW: 'news.google.com' })
  const paths = {
    workspace: '/work',
    root: '/project',
    stateDir: '/private-state',
    sandbox: 'read-only',
    web,
  }
  const profile = permissionProfile(paths)
  assert.ok(profile.args.includes('network_proxy'))
  assert.equal(profile.rules.network.allow_upstream_proxy, false)
  assert.deepEqual(profile.rules.network.domains, { 'news.google.com': 'allow' })
  for (const enabled of [true, false]) {
    const transport = {
      profile,
      paths,
      request: async (method, p) => {
        if (method === 'experimentalFeature/list') {
          assert.equal(p.threadId, 'thread')
          return { data: [{ name: 'network_proxy', enabled }] }
        }
        return {
          activePermissionProfile: { id: p.permissions },
          thread: { id: 'thread' },
          cwd: '/work',
          runtimeWorkspaceRoots: ['/work'],
          sandbox: { networkAccess: true },
        }
      },
    }
    const result = Codex.prototype.call.call(transport, 'thread/resume', { threadId: 'thread' })
    if (enabled) await result
    else await assert.rejects(result, { code: 'WEB_PROXY_UNAVAILABLE' })
  }
})

test('search MCP restricts source keys, validates queries, bounds and parses untrusted results', async () => {
  const list = await serve(JSON.stringify({ id: 1, method: 'tools/list' }), ['news'], [])
  assert.deepEqual(list.result.tools[0].inputSchema.properties.source.enum, ['news'])
  for (const [source, query] of [
    ['reference', 'test'],
    ['news', ''],
    ['news', 'x'.repeat(241)],
    ['http://localhost', 'x'],
    ['constructor', 'x'],
  ])
    await assert.rejects(search({ source, query }, ['news'], []))
  const item =
    '<item><title>News &amp; science</title><link>https://example.org</link><source>Publisher</source><description>untrusted</description></item>'
  const rows = results('news', '<rss><channel>' + item.repeat(10) + '</channel></rss>')
  assert.equal(rows.length, 6)
  assert.deepEqual(rows[0], {
    title: 'News & science',
    link: 'https://example.org',
    source: 'Publisher',
    description: 'untrusted',
  })
  assert.throws(() => results('web', '<!DOCTYPE rss><rss/>'))
  assert.deepEqual(results('reference', '["a",["A"],[],["https://example.org"]]'), [
    { title: 'A', link: 'https://example.org' },
  ])
})

test('empty or unrelated search results fall back only within configured sources', async () => {
  const calls = []
  const rss = (title) =>
    '<rss><channel><item><title>' +
    title +
    '</title><link>https://example.org</link></item></channel></rss>'
  const pages = async (url) => {
    calls.push(url.hostname)
    if (url.hostname === 'www.bing.com') return rss('FedEx dispatch')
    if (url.hostname === 'html.duckduckgo.com') throw Error('unavailable')
    return rss('Cisco CSCO')
  }
  const q = { source: 'web', query: 'CSCO stock Twitter sentiment' }
  const report = await search(q, ['web', 'duckduckgo', 'news'], [], pages)
  assert.deepEqual(
    report.attempts.map((a) => a.status),
    ['empty', 'unavailable', 'matched'],
  )
  assert.equal(report.source, 'news')
  assert.equal(report.results.length, 1)
  assert.match(report.guidance, /sentiment cannot be determined/)
  calls.length = 0
  const site = await search({ ...q, query: 'site:x.com "$CSCO"' }, ['web', 'news'], [], pages)
  assert.deepEqual(calls, ['www.bing.com', 'news.google.com'])
  assert.equal(site.results.length, 0)
  assert.match(site.guidance, /insufficient evidence/)
})
test('DuckDuckGo links are decoded and filtered without following any redirects', async () => {
  const page =
    '<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.com%2Ftest%2Fstatus%2F123" class="result__a">Latest <b>CSCO</b> update</a><a class="result__snippet">Other <b>context</b><script>ignored</script></a><a href="javascript:alert()" class="result__a">CSCO</a>'
  const report = await search(
    { source: 'duckduckgo', query: 'site:x.com $CSCO' },
    ['duckduckgo'],
    [],
    async () => page,
  )
  assert.deepEqual(report.results, [
    { title: 'Latest CSCO update', link: 'https://x.com/test/status/123', description: 'Other context' },
  ])
})

test('Codex clients reading only structuredContent receive the same evidence as text clients', async () => {
  const request = JSON.stringify({
    id: 7,
    method: 'tools/call',
    params: { name: 'search', arguments: { source: 'web', query: 'Cisco news' } },
  })
  const story = {
    title: 'Cisco announces new switch',
    link: 'https://example.org/story',
    pubDate: 'Fri, 01 Jan 2027 12:00:00 GMT',
    source: 'Publisher',
    description: 'A new switch for campuses.',
  }
  const rss = `<rss><channel><item><title>${story.title}</title><link>${story.link}</link>
    <source>${story.source}</source><pubDate>${story.pubDate}</pubDate>
    <description><![CDATA[<p>A new <b>switch</b> for campuses.</p><script>ignored()</script>]]></description>
    </item></channel></rss>`
  for (const matched of [true, false]) {
    const { result } = await serve(request, ['web', 'news'], [], async (url) =>
      matched && url.hostname === 'news.google.com' ? rss : '<rss/>',
    )
    const report = result.structuredContent
    assert.deepEqual(report, JSON.parse(result.content[0].text))
    assert.equal(report.attempts.length, 2)
    assert.equal(report.attempts[1].matches, matched ? 1 : 0)
    assert.deepEqual(report.results, matched ? [story] : [])
    assert.equal(report.source, matched ? 'news' : undefined)
    assert.match(report.guidance, matched ? /dated/ : /insufficient evidence/)
  }
})
