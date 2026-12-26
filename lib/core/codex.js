import {
  addEvent,
  addFile,
  attachToolResult,
  clearFallbackEvents,
  makeId,
} from './session.js'
import {
  basenameAny,
  decodeFileUri,
  displayCommandFromValue,
  extractText,
  oneLine,
  safeJsonStringify,
  toEpochMs,
} from './util.js'

/** `rollout-2026-12-25T20-55-25-<uuid>.jsonl` → `<uuid>`. */
export function codexIdFromPath(filePath) {
  const base = basenameAny(filePath).replace(/\.jsonl$/i, '')
  const match = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  return match ? match[1] : base
}

function normalizeStatus(value) {
  switch (String(value || '').toLowerCase()) {
    case 'completed':
    case 'complete':
    case 'success':
    case 'succeeded':
      return 'done'
    case 'failed':
    case 'error':
    case 'declined':
    case 'cancelled':
    case 'canceled':
      return 'error'
    case 'in_progress':
    case 'running':
    case 'pending':
      return 'running'
    default:
      return value ? String(value) : 'done'
  }
}

function summaryText(value) {
  if (!Array.isArray(value)) return typeof value === 'string' ? value.trim() : ''
  return value
    .map(item => typeof item === 'string' ? item : item?.text || item?.summary_text || '')
    .filter(Boolean)
    .join('\n')
    .trim()
}

function durationMs(value) {
  if (!value || typeof value !== 'object') return undefined
  const secs = Number(value.secs ?? value.seconds ?? 0)
  const nanos = Number(value.nanos ?? 0)
  const total = secs * 1000 + nanos / 1_000_000
  return Number.isFinite(total) ? Math.round(total) : undefined
}

function itemTime(session, ts) {
  return ts ?? session.lastEventAt ?? session.mtimeMs ?? Date.now()
}

function addFallback(session, input, options) {
  if (!input.id) return null
  const existed = session.eventIndex.has(input.id)
  const event = addEvent(session, input, options)
  if (!existed && event) session._fallbackIds.push(event.id)
  return event
}

function reduceReasoning(session, item, ts, options, idPrefix = 'item') {
  const summary = summaryText(item.summary_text ?? item.summary ?? item.content)
  const raw = summaryText(item.raw_content ?? item.rawContent ?? item.text)
  const text = raw || summary
  const redacted = text.length === 0
  return addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: 'thought',
    title: redacted ? '思考（未提供可读内容）' : oneLine(summary || text, 110),
    text,
    redacted,
    reasoningKind: raw ? 'raw' : summary ? 'summary' : 'unavailable',
  }, options)
}

function reduceAgentMessage(session, item, ts, options, idPrefix = 'item') {
  const text = extractText(item.content ?? item.text)
  if (!text.trim()) return null
  const phase = item.phase || ''
  const isFinal = phase !== 'commentary' && phase !== 'progress'
  return addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: isFinal ? 'result' : 'message',
    phase: phase || (isFinal ? 'final_answer' : 'commentary'),
    title: isFinal ? '交付结果' : '过程说明',
    text,
  }, options)
}

function reduceUserMessage(session, item, ts, options, idPrefix = 'item') {
  let text = extractText(item.content ?? item.text ?? item.message)
  text = text.replace(/^\s+|\s+$/g, '')
  if (!text) return null
  if (!session.derivedTitle) session.derivedTitle = oneLine(text, 72)
  session.lastPrompt = text
  return addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: 'user',
    title: oneLine(text, 90),
    text,
  }, options)
}

function reduceCommandExecution(session, item, ts, options, idPrefix = 'item') {
  const argv = Array.isArray(item.command) ? item.command : [item.command].filter(Boolean)
  const command = displayCommandFromValue(item.command ?? item.argv ?? '')
  const tool = (basenameAny(argv[0]) || 'command').replace(/\.exe$/i, '')
  const status = normalizeStatus(item.status)
  const exitCode = Number.isFinite(item.exit_code) ? item.exit_code : null
  const event = addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: 'command',
    tool,
    title: oneLine(command, 120) || '运行命令',
    command,
    text: command,
    cwd: decodeFileUri(item.cwd) || session.cwd || '',
    output: item.aggregated_output ?? item.output ?? '',
    status: status === 'done' ? 'done' : status,
    exitCode,
    durationMs: durationMs(item.duration),
    error: status === 'error' || (exitCode !== null && exitCode !== 0),
  }, options)
  if (item.id) session.callIndex.set(String(item.id), event)
  return event
}

function reduceFileChange(session, item, ts, options, idPrefix = 'item') {
  const changes = item.changes && typeof item.changes === 'object' ? item.changes : {}
  const entries = Object.entries(changes).filter(([file]) => typeof file === 'string' && file.length > 0)
  if (entries.length === 0) return null
  const id = makeId('codex', session.id, idPrefix, item.id)
  const files = []
  const diffs = []
  const commandLines = []
  for (const [file, change] of entries) {
    const record = change && typeof change === 'object' ? change : {}
    const action = String(record.type || record.kind || 'modified')
    files.push(file)
    addFile(session, file, action, id)
    const verb = action === 'add' || action === 'create' ? '创建' : action === 'delete' ? '删除' : '更新'
    commandLines.push(`${verb} ${file}`)
    const diff = typeof record.unified_diff === 'string'
      ? record.unified_diff
      : typeof record.diff === 'string'
        ? record.diff
        : ''
    if (diff) diffs.push(diff.startsWith('--- ') || diff.startsWith('diff ') ? diff : `--- ${file}\n${diff}`)
    if (record.move_path) {
      files.push(record.move_path)
      addFile(session, record.move_path, 'move', id)
    }
  }
  const status = normalizeStatus(item.status)
  const output = [item.stdout, item.stderr].filter(Boolean).join('\n').trim()
  const command = commandLines.join('\n')
  const firstNames = files.map(basenameAny).filter(Boolean).slice(0, 3).join('、')
  const event = addEvent(session, {
    id,
    ts: itemTime(session, ts),
    kind: 'command',
    tool: 'apply_patch',
    title: files.length === 1 ? `编辑 ${firstNames}` : `编辑 ${files.length} 个文件（${firstNames}${files.length > 3 ? ' 等' : ''}）`,
    command,
    text: command,
    detail: diffs.join('\n\n'),
    files,
    output,
    status,
    error: status === 'error' || Boolean(item.error),
  }, options)
  if (item.id) session.callIndex.set(String(item.id), event)
  return event
}

function reduceMcpCall(session, item, ts, options, idPrefix = 'item') {
  const server = String(item.server || 'mcp')
  const tool = String(item.tool || 'call')
  const args = item.arguments ?? item.args ?? {}
  const result = item.result ?? item.output
  const resultError = Boolean(result && typeof result === 'object' && result.isError === true)
  const status = normalizeStatus(item.status)
  const output = extractText(result)
  return addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: 'command',
    tool: `${server}.${tool}`,
    title: `${server}.${tool}`,
    command: `${server}.${tool} ${oneLine(safeJsonStringify(args), 260)}`.trim(),
    text: args && Object.keys(args).length > 0 ? safeJsonStringify(args, 2) : '',
    output,
    status,
    error: status === 'error' || resultError,
    durationMs: durationMs(item.duration),
  }, options)
}

function reduceCollabCall(session, item, ts, options, idPrefix = 'item') {
  const tool = String(item.tool || 'call')
  const status = normalizeStatus(item.status)
  return addEvent(session, {
    id: makeId('codex', session.id, idPrefix, item.id),
    ts: itemTime(session, ts),
    kind: 'command',
    tool: 'multi_agent',
    title: `协作代理 · ${tool}`,
    command: `multi_agent.${tool}`,
    text: safeJsonStringify({
      receiver_agent_ids: item.receiver_thread_ids ?? [],
      receiver_agents: item.receiver_agents ?? [],
    }, 2),
    output: safeJsonStringify(item.agents_states ?? {}, 2),
    status,
    error: status === 'error',
  }, options)
}

function reduceItem(session, item, ts, options, idPrefix = 'item') {
  if (!item || typeof item !== 'object') return
  switch (item.type) {
    case 'UserMessage':
      reduceUserMessage(session, item, ts, options, idPrefix)
      break
    case 'Reasoning':
      reduceReasoning(session, item, ts, options, idPrefix)
      break
    case 'AgentMessage':
      reduceAgentMessage(session, item, ts, options, idPrefix)
      break
    case 'CommandExecution':
      reduceCommandExecution(session, item, ts, options, idPrefix)
      break
    case 'FileChange':
      reduceFileChange(session, item, ts, options, idPrefix)
      break
    case 'McpToolCall':
      reduceMcpCall(session, item, ts, options, idPrefix)
      break
    case 'CollabAgentToolCall':
      reduceCollabCall(session, item, ts, options, idPrefix)
      break
    case 'FunctionCallOutput': {
      const tool = [item.namespace, item.name].filter(Boolean).join('.') || 'tool'
      addEvent(session, {
        id: makeId('codex', session.id, idPrefix, item.id),
        ts: itemTime(session, ts),
        kind: 'command',
        tool,
        title: `工具输出 · ${tool}`,
        command: `${tool}`,
        text: '',
        output: extractText(item.output ?? item.result),
        status: 'done',
      }, options)
      break
    }
    case 'SubAgentActivity': {
      const where = item.agent_path || item.agent_thread_id || item.id || ''
      addEvent(session, {
        id: makeId('codex', session.id, idPrefix, item.id),
        ts: itemTime(session, ts),
        kind: 'message',
        title: `子代理 ${item.kind || '活动'}${item.agent_path ? ` · ${item.agent_path}` : ''}`,
        text: [`模型 ${item.model || '未知'}`, `推理档 ${item.reasoning_effort || '未知'}`, where ? `位置 ${where}` : '', item.kind ? `状态 ${item.kind}` : ''].filter(Boolean).join(' · '),
      }, options)
      break
    }
    case 'ContextCompaction':
      addEvent(session, {
        id: makeId('codex', session.id, idPrefix, item.id),
        ts: itemTime(session, ts),
        kind: 'message',
        title: '上下文压缩',
        text: 'Codex 在此处压缩了上下文，随后继续当前任务。',
      }, options)
      break
    case 'ImageView':
      // Viewing an image is usually setup/noise; the file path is kept only
      // when it is itself a produced deliverable, which Codex reports as FileChange.
      break
    case 'Extension': {
      const name = item.name || item.kind || item.id || 'extension'
      addEvent(session, {
        id: makeId('codex', session.id, idPrefix, item.id),
        ts: itemTime(session, ts),
        kind: 'message',
        title: `扩展事件 · ${name}`,
        text: safeJsonStringify(item, 2),
      }, options)
      break
    }
    default: {
      const type = item.type || 'unknown'
      addEvent(session, {
        id: makeId('codex', session.id, idPrefix, item.id || `${type}:${ts ?? ''}`),
        ts: itemTime(session, ts),
        kind: 'message',
        title: `Codex 事件 · ${type}`,
        text: safeJsonStringify(item, 2),
      }, options)
    }
  }
}

function fallbackResponseItem(session, payload, ts, options) {
  const idPrefix = 'fallback'
  if (payload.type === 'reasoning') {
    return addFallback(session, {
      id: makeId('codex', session.id, idPrefix, payload.id || `${ts ?? ''}:reasoning`),
      ts: itemTime(session, ts),
      kind: 'thought',
      ...(() => {
        const summary = summaryText(payload.summary ?? payload.content)
        return {
          title: summary ? oneLine(summary, 110) : '思考（未提供可读内容）',
          text: summary,
          redacted: summary.length === 0,
          reasoningKind: summary ? 'summary' : 'unavailable',
        }
      })(),
    }, options)
  }
  if (payload.type === 'message') {
    const text = extractText(payload.content)
    if (!text.trim()) return null
    if (payload.role === 'user') {
      // Drop the large environment/system injections Codex stores as role=user.
      if (/^(?:<[^>]+>|# AGENTS\.md instructions|<INSTRUCTIONS>)/i.test(text.trim())) return null
      if (!session.derivedTitle) session.derivedTitle = oneLine(text, 72)
      return addFallback(session, {
        id: makeId('codex', session.id, idPrefix, payload.id || `${ts ?? ''}:user`),
        ts: itemTime(session, ts),
        kind: 'user',
        title: oneLine(text, 90),
        text,
      }, options)
    }
    if (payload.role === 'assistant') {
      const isFinal = payload.phase !== 'commentary' && payload.phase !== 'progress'
      return addFallback(session, {
        id: makeId('codex', session.id, idPrefix, payload.id || `${ts ?? ''}:assistant`),
        ts: itemTime(session, ts),
        kind: isFinal ? 'result' : 'message',
        phase: payload.phase || (isFinal ? 'final_answer' : 'commentary'),
        title: isFinal ? '交付结果' : '过程说明',
        text,
      }, options)
    }
    return null
  }
  if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
    const tool = payload.name || 'tool'
    let argsText = payload.arguments ?? payload.input ?? ''
    let command = typeof argsText === 'string' ? argsText : safeJsonStringify(argsText)
    try {
      const parsed = typeof argsText === 'string' ? JSON.parse(argsText) : argsText
      if (parsed && typeof parsed === 'object') {
        const cmd = parsed.cmd ?? parsed.command
        if (typeof cmd === 'string') command = cmd
        if (Array.isArray(cmd)) command = displayCommandFromValue(cmd)
      }
    } catch {
      // custom_tool_call input is JavaScript rather than JSON.
      const match = command.match(/\bcmd\s*:\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/)
      if (match) {
        try {
          command = match[1][0] === '`'
            ? match[1].slice(1, -1)
            : JSON.parse(match[1][0] === "'" ? `"${match[1].slice(1, -1).replace(/"/g, '\\"')}"` : match[1])
        } catch {
          command = match[1].slice(1, -1)
        }
      }
    }
    return addFallback(session, {
      id: makeId('codex', session.id, idPrefix, payload.call_id || payload.id || `${ts ?? ''}:${tool}`),
      ts: itemTime(session, ts),
      kind: 'command',
      callId: payload.call_id || undefined,
      tool,
      title: oneLine(command, 120) || `工具 · ${tool}`,
      command,
      text: command,
      detail: typeof argsText === 'string' && argsText !== command ? argsText : undefined,
      status: 'running',
    }, options)
  }
  if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
    attachToolResult(session, payload.call_id, { output: extractText(payload.output), ts }, options)
    return null
  }
  return null
}

/**
 * Reduce one Codex rollout JSONL record into the shared session projection.
 * Canonical records are `event_msg.item_completed`; three aborted legacy
 * rollouts never emit item events, so those fall back to `response_item`.
 */
export function reduceCodexRecord(session, obj, options = {}) {
  if (!obj || typeof obj !== 'object') return
  const payload = obj.payload && typeof obj.payload === 'object' ? obj.payload : {}
  const ts = toEpochMs(obj.timestamp ?? payload.timestamp ?? payload.started_at ?? payload.completed_at)

  if (obj.type === 'session_meta') {
    if (!session.id && typeof payload.id === 'string' && payload.id) session.id = payload.id
    if (typeof payload.cwd === 'string' && payload.cwd) session.cwd = payload.cwd
    if (typeof payload.model_provider === 'string' && !session.model) {
      session.modelProvider = payload.model_provider
    }
    if (typeof payload.originator === 'string') session.entrypoint = payload.originator
    if (typeof payload.cli_version === 'string') session.cliVersion = payload.cli_version
    if (session.startedAt == null) session.startedAt = toEpochMs(payload.timestamp) ?? ts
    return
  }

  if (obj.type === 'turn_context') {
    if (typeof payload.model === 'string' && payload.model) session.model = payload.model
    if (typeof payload.cwd === 'string' && payload.cwd) session.cwd = payload.cwd
    if (typeof payload.effort === 'string') session.effort = payload.effort
    return
  }

  if (obj.type === 'event_msg') {
    switch (payload.type) {
      case 'task_started':
        session.turnActive = true
        session.aborted = false
        session.lastTurnStartedAt = ts ?? itemTime(session, ts)
        if (session.startedAt == null) session.startedAt = ts
        break
      case 'task_complete':
        session.turnActive = false
        session.lastTurnCompletedAt = ts ?? itemTime(session, ts)
        break
      case 'turn_aborted':
        session.turnActive = false
        session.aborted = true
        session.lastTurnCompletedAt = ts ?? itemTime(session, ts)
        break
      case 'item_completed':
        if (!session.hasItemEvents) {
          session.hasItemEvents = true
          if (session.fallbackActive) clearFallbackEvents(session)
        }
        reduceItem(session, payload.item, ts, options)
        break
      default:
        break
    }
    return
  }

  if (obj.type === 'response_item' && !session.hasItemEvents) {
    session.fallbackActive = true
    fallbackResponseItem(session, payload, ts, options)
  }
}
