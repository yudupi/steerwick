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
  })
  assert.throws(() => results('web', '<!DOCTYPE rss><rss/>'))
  assert.deepEqual(results('reference', '["a",["A"],[],["https://example.org"]]'), [
    { title: 'A', link: 'https://example.org' },
  ])
})
