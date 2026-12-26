import {
  addEvent,
  addFile,
  attachToolResult,
  makeId,
} from './session.js'
import {
  basenameAny,
  extractText,
  oneLine,
  safeJsonStringify,
  toEpochMs,
} from './util.js'

function eventTime(session, ts) {
  return ts ?? session.lastEventAt ?? session.mtimeMs ?? Date.now()
}

function cleanPrompt(value) {
  return String(value ?? '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g, '')
    .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/g, '')
    .trim()
}

function claudeResultText(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return extractText(value)
  return value.map(block => {
    if (typeof block === 'string') return block
    if (block?.type === 'text' && typeof block.text === 'string') return block.text
    if (block?.type === 'image') return '[图片内容已省略]'
    return extractText(block)
  }).filter(Boolean).join('\n')
}

function pathOf(input) {
  return String(input.file_path ?? input.path ?? input.notebook_path ?? '')
}

function toolPresentation(name, input, session) {
  const args = input && typeof input === 'object' ? input : {}
  let command = ''
  let title = name
  let detail = ''
  const files = []
  let action = 'modified'

  switch (name) {
    case 'Bash':
      command = String(args.command ?? '')
      title = args.description ? String(args.description) : (oneLine(command, 120) || '运行命令')
      break
    case 'PowerShell':
      command = String(args.command ?? '')
      title = args.description ? String(args.description) : (oneLine(command, 120) || '运行 PowerShell')
      break
    case 'Write': {
      const file = args.file_path ?? args.path ?? ''
      if (file) files.push(String(file))
      command = `Write ${pathOf(args)}`.trim()
      title = `写入 ${basenameAny(pathOf(args)) || '文件'}`
      action = 'created'
      break
    }
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const file = args.file_path ?? args.notebook_path ?? args.path ?? ''
      if (file) files.push(String(file))
      command = `${name} ${pathOf(args)}`.trim()
      title = `${name === 'MultiEdit' ? '批量编辑' : name === 'NotebookEdit' ? '编辑笔记' : '编辑'} ${basenameAny(pathOf(args)) || '文件'}`
      break
    }
    case 'Read': {
      const file = args.file_path ?? args.path ?? ''
      if (file) files.push(String(file))
      const suffix = args.offset != null ? `:${args.offset}${args.limit != null ? `+${args.limit}` : ''}` : ''
      command = `Read ${pathOf(args)}${suffix}`.trim()
      title = `读取 ${basenameAny(pathOf(args)) || '文件'}`
      action = 'read'
      break
    }
    case 'Glob':
      command = `Glob ${args.pattern ?? ''}${args.path ? ` · ${args.path}` : ''}`.trim()
      title = `查找文件 ${args.pattern ?? ''}`.trim()
      break
    case 'Grep':
      command = `Grep ${JSON.stringify(args.pattern ?? '')}${args.path ? ` · ${args.path}` : ''}`.trim()
      title = `搜索 ${oneLine(args.pattern ?? '', 80)}`.trim()
      break
    case 'LS':
      command = `LS ${args.path ?? session.cwd ?? ''}`.trim()
      title = `列出目录 ${args.path ?? session.cwd ?? ''}`.trim()
      break
    case 'WebFetch':
      command = `WebFetch ${args.url ?? ''}`.trim()
      title = `抓取网页 ${args.url ?? ''}`.trim()
      break
    case 'WebSearch':
      command = `WebSearch ${args.query ?? ''}`.trim()
      title = `搜索网页 ${oneLine(args.query ?? '', 90)}`.trim()
      break
    case 'TodoWrite': {
      const todos = Array.isArray(args.todos) ? args.todos : []
      command = `TodoWrite (${todos.length} 项)`
      title = `更新任务清单（${todos.length} 项）`
      detail = todos.map((todo, index) => `${index + 1}. [${todo?.status || '?'}] ${todo?.content || todo?.activeForm || ''}`).join('\n')
      break
    }
    case 'Task':
    case 'Agent':
      command = `${name}${args.subagent_type ? `(${args.subagent_type})` : ''}`
      title = `子代理 · ${oneLine(args.description || args.subagent_type || '任务', 80)}`
      detail = typeof args.prompt === 'string' ? args.prompt : safeJsonStringify(args, 2)
      break
    case 'Skill':
      command = `Skill ${args.skill ?? args.name ?? ''}`.trim()
      title = `加载技能 ${args.skill ?? args.name ?? ''}`.trim()
      break
    case 'AskUserQuestion':
      command = 'AskUserQuestion'
      title = '向用户提问'
      break
    default:
      command = `${name}${Object.keys(args).length > 0 ? ` ${oneLine(safeJsonStringify(args), 240)}` : ''}`
      title = name.startsWith('mcp__') ? `MCP · ${name.replace(/^mcp__/, '').replace(/__/g, '.')}` : name
      break
  }

  if (!detail && name !== 'Bash' && name !== 'PowerShell') {
    detail = Object.keys(args).length > 0 ? safeJsonStringify(args, 2) : ''
  }
  return { command, title, detail, files, action }
}

function reduceToolUse(session, block, ts, options, sidechain) {
  const name = String(block.name || 'tool')
  const input = block.input && typeof block.input === 'object' ? block.input : {}
  const id = makeId('claude', session.id, block.id || block.uuid || `${ts ?? ''}:${name}`)
  const presentation = toolPresentation(name, input, session)
  for (const file of presentation.files) addFile(session, file, presentation.action, id)
  const event = addEvent(session, {
    id,
    ts: eventTime(session, ts),
    kind: 'command',
    tool: name,
    callId: block.id || undefined,
    title: presentation.title || name,
    command: presentation.command,
    text: presentation.command,
    detail: presentation.detail,
    files: presentation.files.length > 0 ? presentation.files : undefined,
    status: 'running',
    sidechain: Boolean(sidechain),
  }, options)
  if (block.id && session.pendingResults.has(block.id)) {
    const pending = session.pendingResults.get(block.id)
    session.pendingResults.delete(block.id)
    attachToolResult(session, block.id, pending, options)
  }
  return event
}

function addPrompt(session, text, ts, options, id, sidechain) {
  const clean = cleanPrompt(text)
  if (!clean) return null
  if (!session.derivedTitle) session.derivedTitle = oneLine(clean, 72)
  session.lastPrompt = clean
  return addEvent(session, {
    id,
    ts: eventTime(session, ts),
    kind: 'user',
    title: oneLine(clean, 90),
    text: clean,
    sidechain: Boolean(sidechain),
  }, options)
}

/**
 * Reduce one Claude Code / Claude Desktop transcript record.
 * Only canonical `user` and `assistant` rows become events; duplicated
 * `api-request-blob` / `call-started` rows are deliberately ignored.
 */
export function reduceClaudeRecord(session, obj, options = {}) {
  if (!obj || typeof obj !== 'object') return
  const ts = toEpochMs(obj.timestamp)
  const msg = obj.message && typeof obj.message === 'object' ? obj.message : null

  if (!session.id && typeof obj.sessionId === 'string') session.id = obj.sessionId
  if (typeof obj.cwd === 'string' && obj.cwd) session.cwd = obj.cwd
  if (typeof obj.gitBranch === 'string' && obj.gitBranch) session.gitBranch = obj.gitBranch
  if (typeof obj.version === 'string') session.cliVersion = obj.version
  if (typeof obj.entrypoint === 'string') session.entrypoint = obj.entrypoint
  if (ts != null && (session.startedAt == null || ts < session.startedAt)) session.startedAt = ts

  if (obj.type === 'custom-title') {
    if (typeof obj.customTitle === 'string' && obj.customTitle.trim()) session.customTitle = obj.customTitle.trim()
    return
  }
  if (obj.type === 'agent-name') {
    if (typeof obj.agentName === 'string' && obj.agentName.trim()) session.agentName = obj.agentName.trim()
    return
  }
  if (obj.type === 'last-prompt') {
    if (typeof obj.lastPrompt === 'string') session.lastPrompt = obj.lastPrompt
    return
  }
  if (obj.type === 'summary') {
    if (typeof obj.summary === 'string' && obj.summary.trim()) {
      addEvent(session, {
        id: makeId('claude', session.id, obj.leafUuid || obj.uuid || `${ts ?? ''}:summary`),
        ts: eventTime(session, ts),
        kind: 'message',
        title: '上下文摘要',
        text: obj.summary.trim(),
      }, options)
    }
    return
  }
  if (obj.type !== 'user' && obj.type !== 'assistant') return
  if (!msg) return

  if (typeof msg.model === 'string' && msg.model) session.model = msg.model
  const sidechain = Boolean(obj.isSidechain)
  const baseId = obj.uuid || msg.id || `${ts ?? ''}:${session.events.length}`

  if (obj.type === 'user') {
    const content = msg.content
    if (typeof content === 'string') {
      if (obj.isMeta) return
      addPrompt(session, content, ts, options, makeId('claude', session.id, baseId, 'user'), sidechain)
      return
    }
    if (!Array.isArray(content)) return
    let pi = 0
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_result') {
        const output = claudeResultText(block.content)
        const attached = attachToolResult(session, block.tool_use_id, {
          output,
          isError: block.is_error === true,
          ts,
        }, options)
        if (!attached && block.tool_use_id) {
          // Keep a normalized record even when the originating tool_use was
          // rotated out of the bounded initial tail.
          const orphanId = makeId('claude', session.id, 'result', block.tool_use_id)
          if (!session.eventIndex.has(orphanId)) {
            addEvent(session, {
              id: orphanId,
              ts: eventTime(session, ts),
              kind: 'command',
              tool: 'tool_result',
              title: '工具输出',
              command: '',
              text: '',
              output,
              status: block.is_error ? 'error' : 'done',
              error: block.is_error === true,
            }, options)
          }
        }
      } else if (block.type === 'text' && !obj.isMeta) {
        addPrompt(session, block.text, ts, options, makeId('claude', session.id, baseId, 'user', pi++), sidechain)
      }
    }
    return
  }

  // Assistant rows.
  const stopReason = typeof msg.stop_reason === 'string' ? msg.stop_reason : ''
  const content = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : []
  for (let blockIndex = 0; blockIndex < content.length; blockIndex += 1) {
    const block = content[blockIndex]
    if (!block || typeof block !== 'object') continue
    if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      const thought = block.type === 'thinking' && typeof block.thinking === 'string' ? block.thinking.trim() : ''
      const redacted = thought.length === 0
      addEvent(session, {
        id: makeId('claude', session.id, baseId, 'thinking', blockIndex),
        ts: eventTime(session, ts),
        kind: 'thought',
        title: redacted ? '思考（正文未落盘）' : oneLine(thought, 110),
        text: thought,
        redacted,
        reasoningKind: redacted ? 'unavailable' : 'full',
        durationMs: Number.isFinite(obj.thinkingDurationMs) ? obj.thinkingDurationMs : undefined,
        sidechain,
      }, options)
    } else if (block.type === 'text') {
      const text = typeof block.text === 'string' ? block.text.trim() : ''
      if (!text) continue
      const isFinal = stopReason === '' || stopReason === 'end_turn' || stopReason === 'stop_sequence' || stopReason === 'max_tokens'
      addEvent(session, {
        id: makeId('claude', session.id, baseId, 'text', blockIndex),
        ts: eventTime(session, ts),
        kind: isFinal ? 'result' : 'message',
        phase: isFinal ? 'final_answer' : 'commentary',
        title: isFinal ? '交付结果' : '过程说明',
        text,
        sidechain,
      }, options)
    } else if (block.type === 'tool_use') {
      reduceToolUse(session, { ...block, uuid: baseId }, ts, options, sidechain)
    }
  }
}
