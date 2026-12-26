import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CODEX_ID = '11111111-2222-4333-8444-555555555555'
export const CLAUDE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

export async function makeHome(now = Date.now()) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-mirror-'))
  const codexRoot = path.join(home, '.codex')
  const codexDir = path.join(codexRoot, 'sessions', '2026', '12', '26')
  const claudeRoot = path.join(home, '.claude')
  const claudeDir = path.join(claudeRoot, 'projects', 'D--demo')
  const liveDir = path.join(claudeRoot, 'sessions')
  await fs.mkdir(codexDir, { recursive: true })
  await fs.mkdir(claudeDir, { recursive: true })
  await fs.mkdir(liveDir, { recursive: true })
  const t = offset => new Date(now + offset).toISOString()

  const codexFile = path.join(codexDir, `rollout-2026-12-26T00-00-00-${CODEX_ID}.jsonl`)
  const codexLines = [
    { timestamp: t(-90_000), type: 'session_meta', payload: { id: CODEX_ID, timestamp: t(-90_000), cwd: 'D:\\demo\\codex', originator: 'codex_app', cli_version: 'test' } },
    { timestamp: t(-90_000), type: 'turn_context', payload: { model: 'gpt-test', cwd: 'D:\\demo\\codex', effort: 'high' } },
    { timestamp: t(-89_000), type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: t(-88_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: '请检查 Codex 项目并修复测试' }] } } },
    { timestamp: t(-87_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'r1', summary_text: ['**检查项目结构**'] } } },
    { timestamp: t(-86_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'r2', summary_text: [] } } },
    { timestamp: t(-85_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c1', command: ['pwsh.exe', '-Command', 'Get-ChildItem -Force'], cwd: 'file:///D:/demo/codex', aggregated_output: 'README.md\\ntest.js', exit_code: 0, status: 'completed', duration: { secs: 0, nanos: 300_000_000 } } } },
    { timestamp: t(-84_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', phase: 'commentary', content: [{ type: 'Text', text: '正在检查测试。' }] } } },
    { timestamp: t(-83_000), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a2', phase: 'final_answer', content: [{ type: 'Text', text: 'Codex 修复完成。' }] } } },
  ]
  await fs.writeFile(codexFile, codexLines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
  await fs.writeFile(
    path.join(codexRoot, 'session_index.jsonl'),
    JSON.stringify({ id: CODEX_ID, thread_name: '修复 Codex 演示项目', updated_at: t(-80_000) }) + '\n',
    'utf8',
  )

  const claudeFile = path.join(claudeDir, `${CLAUDE_ID}.jsonl`)
  const claudeLines = [
    { type: 'custom-title', customTitle: 'Claude 演示任务', sessionId: CLAUDE_ID },
    { type: 'user', sessionId: CLAUDE_ID, uuid: 'cu1', timestamp: t(-70_000), cwd: 'D:\\demo\\claude', gitBranch: 'main', version: 'test', entrypoint: 'claude-desktop-3p', message: { role: 'user', content: '帮我写报告并运行测试' } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'cth1', timestamp: t(-69_000), thinkingDurationMs: 1200, message: { role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '先确认项目结构与测试入口，再决定写哪个文件。', signature: 'sig' }] } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'ct1', timestamp: t(-68_000), message: { role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tool-bash', name: 'Bash', input: { command: 'npm test', description: '运行测试' } }] } },
    { type: 'user', sessionId: CLAUDE_ID, uuid: 'cru1', timestamp: t(-67_000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-bash', content: '3 passing', is_error: false }] } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'ct2', timestamp: t(-66_000), message: { role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tool-write', name: 'Write', input: { file_path: 'D:\\demo\\claude\\report.md', content: '# 报告' } }] } },
    { type: 'user', sessionId: CLAUDE_ID, uuid: 'cru2', timestamp: t(-65_000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-write', content: 'File created successfully' }] } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'ct3', timestamp: t(-64_000), message: { role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', content: [{ type: 'text', text: '测试通过，报告已生成。' }] } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'cth2', timestamp: t(-63_000), thinkingDurationMs: 1, message: { role: 'assistant', model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 'sig2' }] } },
    { type: 'assistant', sessionId: CLAUDE_ID, uuid: 'ct4', timestamp: t(-62_000), message: { role: 'assistant', model: 'claude-test', stop_reason: 'end_turn', content: [{ type: 'text', text: '已交付：report.md，测试 3 项全部通过。' }] } },
  ]
  await fs.writeFile(claudeFile, claudeLines.map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
  const liveFile = path.join(liveDir, '424242.json')
  await fs.writeFile(liveFile, JSON.stringify({ pid: 424242, sessionId: CLAUDE_ID, status: 'busy', name: 'Claude 演示任务', entrypoint: 'claude-desktop-3p', updatedAt: now }), 'utf8')

  return { home, codexRoot, claudeRoot, codexFile, claudeFile, liveFile, now, t }
}

export async function cleanupHome(home) {
  await fs.rm(home, { recursive: true, force: true })
}
