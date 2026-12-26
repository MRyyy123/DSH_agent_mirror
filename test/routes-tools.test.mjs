import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import vm from 'node:vm'
import { AgentMirrorStore } from '../lib/core/store.js'
import { createToolDefinitions } from '../lib/core/tools.js'
import { OVERVIEW_PATH, SESSION_PATH, createRoutes, isTrustedReadRequest } from '../lib/routes.js'
import { CLAUDE_ID, cleanupHome, makeHome } from './helpers.mjs'

function fakeRequest(overrides = {}) {
  const headers = overrides.headers || {}
  return {
    socket: { remoteAddress: overrides.remote || '127.0.0.1' },
    headers: { host: '127.0.0.1:59204', ...headers },
    method: overrides.method || 'GET',
  }
}

test('read-route trust check rejects non-loopback, rebound hosts and cross-site origins', () => {
  assert.equal(isTrustedReadRequest(fakeRequest()), true)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: 'localhost:59204' } })), true)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: '[::1]:59204' } })), true)
  assert.equal(isTrustedReadRequest(fakeRequest({ remote: '10.0.0.8' })), false)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: 'evil.example' } })), false)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: '127.0.0.1:59204', origin: 'dsh-app://app' } })), true)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: '127.0.0.1:59204', origin: 'http://127.0.0.1:59204' } })), true)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: '127.0.0.1:59204', origin: 'https://evil.example' } })), false)
  assert.equal(isTrustedReadRequest(fakeRequest({ headers: { host: '127.0.0.1:59204', 'sec-fetch-site': 'cross-site' } })), false)
})

test('HTTP API is read-only, validated and serves live normalized events', async () => {
  const fixture = await makeHome()
  const store = new AgentMirrorStore({ homeDir: fixture.home, processDetection: false, pollMs: 60000, maxSessionsPerAgent: 5 })
  await store.refresh()
  const routes = createRoutes(store)
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url || '/', 'http://localhost').pathname
      const route = routes.find(item => item.path === pathname)
      if (!route) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }
      await route.handler(req, res)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: String(error) }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`

  const rawRequest = (path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })

  try {
    let response = await fetch(`${base}${OVERVIEW_PATH}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control'), /no-store/)
    let overview = await response.json()
    assert.equal(overview.sessions.length, 2)
    assert.equal(overview.apps.length, 3)
    assert.equal('filePath' in overview.sessions[0], false)
    assert.ok(overview.pollMs >= 250)

    response = await fetch(`${base}${SESSION_PATH}?id=${encodeURIComponent(CLAUDE_ID)}&agent=claude&limit=10&maxChars=900`)
    assert.equal(response.status, 200)
    const view = await response.json()
    assert.equal(view.session.id, CLAUDE_ID)
    assert.equal(view.events.length, 7)
    assert.equal(view.events[0].kind, 'user')
    assert.match(view.events.find(event => event.kind === 'thought' && !event.redacted).text, /先确认项目结构/)
    assert.equal(view.events.find(event => event.tool === 'Bash').output, '3 passing')
    assert.equal(view.events.find(event => event.kind === 'result').text, '已交付：report.md，测试 3 项全部通过。')

    response = await fetch(`${base}${SESSION_PATH}?id=${encodeURIComponent(CLAUDE_ID)}&agent=claude&kinds=thought&search=${encodeURIComponent('项目结构')}`)
    assert.equal(response.status, 200)
    const filtered = await response.json()
    assert.equal(filtered.events.length, 1)
    assert.equal(filtered.events[0].reasoningKind, 'full')

    assert.equal((await fetch(`${base}${SESSION_PATH}`)).status, 400)
    assert.equal((await fetch(`${base}${SESSION_PATH}?id=missing`)).status, 404)
    assert.equal((await fetch(`${base}${SESSION_PATH}?id=${CLAUDE_ID}&agent=other`)).status, 400)
    assert.equal((await fetch(`${base}${OVERVIEW_PATH}`, { method: 'POST' })).status, 405)
    assert.equal((await fetch(`${base}${OVERVIEW_PATH}`, { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } })).status, 403)
    const rebound = await rawRequest(OVERVIEW_PATH, { headers: { host: 'evil.example' } })
    assert.equal(rebound.status, 403)
    assert.match(rebound.body, /forbidden/)
    const health = await fetch(`${base}/plugins/dsh-agent-mirror/api/unknown`)
    assert.equal(health.status, 404)
  } finally {
    await new Promise(resolve => server.close(resolve))
    store.stop()
    await cleanupHome(fixture.home)
  }
})

test('model-facing tools return overview and filtered reads', async () => {
  const fixture = await makeHome()
  const store = new AgentMirrorStore({ homeDir: fixture.home, processDetection: false, pollMs: 60000, maxSessionsPerAgent: 5 })
  await store.refresh()
  try {
    const definitions = createToolDefinitions(store, definition => definition)
    assert.deepEqual(definitions.map(tool => tool.name), ['agent_mirror_status', 'agent_mirror_read'])
    const [statusTool, readTool] = definitions
    const status = await statusTool.execute({}, {})
    assert.equal(typeof status.text, 'string')
    assert.match(status.text, /三端状态/)
    assert.match(status.text, /ChatGPT：正在工作/)
    assert.match(status.text, /Claude：正在工作/)
    assert.match(status.text, /修复 Codex 演示项目/)
    const claudeOnly = await statusTool.execute({ agent: 'claude', limit: 1 }, {})
    assert.match(claudeOnly.text, /Claude · 显示 1 \/ 共 1 个/)
    assert.doesNotMatch(claudeOnly.text, /修复 Codex 演示项目/)
    const badAgent = await statusTool.execute({ agent: 'gemini' }, {})
    assert.match(badAgent.text, /只能是 chatgpt 或 claude/)

    const read = await readTool.execute({ agent: 'claude', kinds: 'thought,command,result', limit: 4, maxChars: 600 }, {})
    assert.match(read.text, /Claude（Desktop \/ Code） 会话/)
    assert.match(read.text, /命令 · Write · 完成/)
    assert.match(read.text, /思考 · 正文未落盘/)
    assert.match(read.text, /交付结果/)
    assert.match(read.text, /已交付：report\.md/)
    assert.equal(readTool.output.render({}, read)[0].type, 'text')

    const noOutput = await readTool.execute({ agent: 'claude', kinds: 'command', search: 'npm test', includeOutput: false, maxChars: 500 }, {})
    assert.match(noOutput.text, /\$ npm test/)
    assert.doesNotMatch(noOutput.text, /3 passing/)

    const none = await readTool.execute({ session: 'does-not-exist' }, {})
    assert.match(none.text, /未找到匹配的会话/)
  } finally {
    store.stop()
    await cleanupHome(fixture.home)
  }
})

test('browser bundle registers the conversation tab through the DSH module loader contract', async () => {
  const code = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let registeredModule = null
  const sandbox = { window: { __ModuleLoader__: { load(module) { registeredModule = module } } } }
  vm.runInNewContext(code, sandbox, { filename: 'lib/client.js' })
  assert.equal(registeredModule.id, 'dsh-agent-mirror')
  assert.equal(typeof registeredModule.factory, 'function')
  const reactStub = {
    createElement() { return null },
    useState() {}, useEffect() {}, useMemo() {}, useRef() {}, useCallback() {},
  }
  const clientExports = registeredModule.factory(name => {
    if (name === 'react') return reactStub
    throw new Error(`unexpected client require: ${name}`)
  })
  assert.equal(clientExports.name, 'dsh-agent-mirror-client')
  assert.deepEqual([...clientExports.inject], ['slots'])
  assert.equal(typeof clientExports.apply, 'function')
  assert.equal(typeof clientExports.AgentMirrorPanel, 'function')

  let registration = null
  const context = {
    inject(services, callback) {
      assert.equal(services.length, 1)
      assert.equal(services[0], 'slots')
      callback({
        slots: {
          inject(name, setup) {
            assert.equal(name, 'conversation.view')
            setup()
          },
          register(spec, component) {
            registration = { spec, component }
            return () => {}
          },
        },
      })
    },
  }
  clientExports.apply(context)
  assert.equal(registration.spec.name, 'conversation.view')
  assert.equal(registration.spec.id, 'agent-mirror')
  assert.equal(registration.spec.label(), '外脑观测')
  assert.equal(registration.component, clientExports.AgentMirrorPanel)
})
