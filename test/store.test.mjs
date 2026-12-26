import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { AgentMirrorStore } from '../lib/core/store.js'
import { formatOverview, formatReadResult } from '../lib/core/tools.js'
import { CLAUDE_ID, CODEX_ID, cleanupHome, makeHome } from './helpers.mjs'

test('store indexes both sources, updates active status, tails appended lines and formats tool reads', async () => {
  const fixture = await makeHome()
  const store = new AgentMirrorStore({
    homeDir: fixture.home,
    processDetection: false,
    pollMs: 60000,
    maxSessionsPerAgent: 5,
    lookbackHours: 24,
    initialBytes: 1024 * 1024,
  })
  try {
    await store.refresh()
    let overview = store.overview()
    assert.equal(overview.sessions.length, 2)
    const codex = overview.sessions.find(session => session.agent === 'chatgpt')
    const claude = overview.sessions.find(session => session.agent === 'claude')
    assert.equal(codex.id, CODEX_ID)
    assert.equal(codex.title, '修复 Codex 演示项目')
    assert.equal(codex.status, 'working')
    assert.equal(codex.model, 'gpt-test')
    assert.equal(codex.counts.thought, 2)
    assert.equal(codex.counts.command, 1)
    assert.equal(codex.counts.result, 1)
    assert.equal(claude.id, CLAUDE_ID)
    assert.equal(claude.title, 'Claude 演示任务')
    assert.equal(claude.status, 'working')
    assert.equal(claude.counts.thought, 2)
    assert.equal(claude.counts.command, 2)
    assert.equal(claude.counts.result, 1)
    assert.deepEqual(claude.deliverables.map(file => file.name), ['report.md'])
    assert.equal(overview.apps.find(app => app.id === 'chatgpt').status, 'working')
    assert.equal(overview.apps.find(app => app.id === 'claude').status, 'working')
    assert.equal(overview.apps.find(app => app.id === 'dsh').running, true)
    assert.equal(overview.stats.filesLoaded, 2)

    const statusText = formatOverview(overview)
    assert.match(statusText, /三端状态/)
    assert.match(statusText, /修复 Codex 演示项目/)
    assert.match(statusText, /Claude 演示任务/)

    let claudeRead = await store.read({ agent: 'claude', session: CLAUDE_ID.slice(0, 8), limit: 20, maxChars: 1000 })
    assert.equal(claudeRead.matched, 7)
    assert.equal(claudeRead.session.id, CLAUDE_ID)
    const claudeText = formatReadResult(claudeRead, { agent: 'claude', session: CLAUDE_ID.slice(0, 8) })
    assert.match(claudeText, /思考 · 原文/)
    assert.match(claudeText, /先确认项目结构与测试入口/)
    assert.match(claudeText, /命令 · Bash · 完成/)
    assert.match(claudeText, /\$ npm test/)
    assert.match(claudeText, /输出：\n3 passing/)
    assert.match(claudeText, /交付结果/)
    assert.match(claudeText, /已交付：report\.md/)

    const codexThoughts = await store.read({ agent: 'chatgpt', kinds: 'thought', limit: 10, maxChars: 200 })
    assert.equal(codexThoughts.matched, 2)
    assert.equal(codexThoughts.events[0].reasoningKind, 'summary')
    assert.equal(codexThoughts.events[0].redacted, false)
    assert.equal(codexThoughts.events[1].redacted, true)
    const lastThought = await store.read({ agent: 'chatgpt', kinds: 'thought', limit: 1, maxChars: 200 })
    assert.equal(lastThought.events.length, 1)
    assert.equal(lastThought.truncatedBefore, 1)
    assert.equal(lastThought.events[0].reasoningKind, 'unavailable')

    const search = await store.read({ agent: 'chatgpt', kinds: 'command', search: 'Get-ChildItem', includeOutput: false, maxChars: 300 })
    assert.equal(search.events.length, 1)
    assert.equal(search.events[0].command, 'Get-ChildItem -Force')
    assert.equal('output' in search.events[0], false)
    const searchText = formatReadResult(search, { agent: 'chatgpt', kinds: 'command', search: 'Get-ChildItem' })
    assert.match(searchText, /\$ Get-ChildItem -Force/)
    assert.doesNotMatch(searchText, /输出：/)

    // Append a completed turn in Codex; the next scan sees only the new bytes.
    const stamp = new Date(fixture.now + 1000).toISOString()
    const extraCodex = [
      { timestamp: stamp, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c2', command: ['bash', '-lc', 'echo hi'], aggregated_output: 'hi\n', exit_code: 0, status: 'completed' } } },
      { timestamp: stamp, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a3', phase: 'final_answer', content: [{ type: 'Text', text: '全部完成。' }] } } },
      { timestamp: stamp, type: 'event_msg', payload: { type: 'task_complete' } },
    ]
    await fs.appendFile(fixture.codexFile, extraCodex.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
    await store.refresh()
    overview = store.overview()
    const codex2 = overview.sessions.find(session => session.agent === 'chatgpt')
    assert.equal(codex2.counts.command, 2)
    assert.equal(codex2.counts.result, 2)
    assert.equal(codex2.status, 'ended')
    const codexRead = await store.read({ agent: 'chatgpt', limit: 2, maxChars: 500 })
    assert.equal(codexRead.events.at(-1).kind, 'result')
    assert.match(codexRead.events.at(-1).text, /全部完成/)

    // Claude finishes: its live metadata turns idle and the final message arrives.
    await fs.writeFile(fixture.liveFile, JSON.stringify({ pid: 424242, sessionId: CLAUDE_ID, status: 'idle', name: 'Claude 演示任务' }), 'utf8')
    const partial = JSON.stringify({
      type: 'assistant', sessionId: CLAUDE_ID, uuid: 'extra-final', timestamp: new Date(fixture.now + 2000).toISOString(),
      message: { role: 'assistant', model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text: '分批到达的最终结果' }] },
    })
    const cut = Math.floor(partial.length / 2)
    await fs.appendFile(fixture.claudeFile, partial.slice(0, cut), 'utf8')
    await store.refresh()
    overview = store.overview()
    let claude2 = overview.sessions.find(session => session.agent === 'claude')
    assert.equal(claude2.status, 'idle')
    assert.equal(claude2.counts.result, 1, 'a half-written JSON line must not create an event')
    await fs.appendFile(fixture.claudeFile, partial.slice(cut) + '\n', 'utf8')
    await store.refresh()
    overview = store.overview()
    claude2 = overview.sessions.find(session => session.agent === 'claude')
    assert.equal(claude2.counts.result, 2)
    const claudeRead2 = await store.read({ agent: 'claude', kinds: 'result', limit: 5 })
    assert.equal(claudeRead2.events.at(-1).text, '分批到达的最终结果')
    assert.equal(store.stats.parseErrors, 0)

    const missing = await store.read({ session: 'no-such-session' })
    assert.equal(missing.session, null)
    assert.match(formatReadResult(missing), /未找到匹配的会话/)
  } finally {
    store.stop()
    await cleanupHome(fixture.home)
  }
})
