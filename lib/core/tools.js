import { oneLine } from './util.js'

const STATUS_LABELS = {
  working: '正在工作',
  waiting: '等待中',
  idle: '已启动 · 空闲',
  ended: '已结束',
  archived: '已归档',
  offline: '未检测到进程',
  absent: '未发现数据源',
  done: '完成',
  error: '失败',
  running: '运行中',
  pending: '等待结果',
  denied: '被拒绝',
}

const KIND_LABELS = {
  thought: '思考',
  command: '命令',
  result: '交付结果',
  user: '用户',
  message: '过程',
}

function statusLabel(value) {
  return STATUS_LABELS[value] || value || '未知'
}

export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '时间未知'
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatOverview(overview, options = {}) {
  const lines = []
  const agent = options.agent === 'chatgpt' || options.agent === 'claude' ? options.agent : undefined
  const limit = Number.isFinite(Number(options.limit)) ? Math.max(1, Math.min(40, Math.trunc(Number(options.limit)))) : 12
  const all = agent ? overview.sessions.filter(session => session.agent === agent) : overview.sessions
  const sessions = all.slice(0, limit)
  const appLine = overview.apps.map(app => {
    if (app.id === 'dsh') return `DSH：运行中（本插件宿主）`
    const availability = app.available ? (app.running ? '进程在线' : '有本地记录') : '未发现数据源'
    return `${app.name}：${statusLabel(app.status)}（${availability}；已加载 ${app.sessions} 个会话）`
  }).join(' ｜ ')
  lines.push('【三端状态】')
  lines.push(appLine)
  lines.push('')
  lines.push(`【外脑会话（${agent ? `${agent === 'chatgpt' ? 'ChatGPT' : 'Claude'} · ` : ''}显示 ${sessions.length} / 共 ${all.length} 个）】`)
  if (all.length === 0) {
    lines.push('暂无会话记录。请确认 ChatGPT（Codex）或 Claude Desktop / Claude Code 已在本机运行并产生过对话。')
  }
  for (const session of sessions) {
    const c = session.counts
    const when = session.lastEventAt ?? session.updatedAt
    lines.push(`- ${session.agent === 'chatgpt' ? 'ChatGPT' : 'Claude'} ｜ ${statusLabel(session.status)} ｜ ${session.title}`)
    lines.push(`  session=${session.id} ｜ 模型=${session.model || '未知'} ｜ 思考 ${c.thought}${c.redactedThoughts ? `（不可读 ${c.redactedThoughts}）` : ''} · 命令 ${c.command} · 交付 ${c.result}`)
    lines.push(`  最近活动=${formatTime(when)} ｜ 工作目录=${session.cwd || '未知'}`)
  }
  if (all.length > sessions.length) lines.push(`（还有 ${all.length - sessions.length} 个较早会话未列出；可给 agent_mirror_status 传 limit 或 agent 缩小范围。）`)
  lines.push('')
  lines.push('用法：用 agent_mirror_read 读取某个会话。传 session=<上面的 session 值>；省略 session 时读取最近活跃会话。')
  lines.push('范围说明：思考只显示本机已落盘的原文或官方可见摘要；标记“不可读/未落盘”的条目没有可读取的思维正文。')
  if (overview.error) lines.push(`采集提示：${overview.error}`)
  return lines.join('\n')
}

function reasoningLabel(kind) {
  if (kind === 'full') return '原文'
  if (kind === 'summary') return '官方可见摘要'
  if (kind === 'raw') return '原文'
  return '正文未落盘'
}

function formatEvent(event) {
  const lines = []
  const time = formatTime(event.ts)
  if (event.kind === 'thought') {
    lines.push(`[${time}] 思考 · ${reasoningLabel(event.reasoningKind)}${event.durationMs ? ` · 用时 ${event.durationMs}ms` : ''}`)
    if (event.redacted) {
      lines.push(event.agent === 'chatgpt'
        ? '（此条只有加密推理，未提供可读摘要，无法展示具体内容。）'
        : '（此条只有思考签名/空正文，本地记录没有可读取的思考内容。）')
    } else {
      lines.push(event.text || '（空）')
    }
  } else if (event.kind === 'command') {
    const status = event.status ? ` · ${statusLabel(event.status)}` : ''
    lines.push(`[${time}] 命令 · ${event.tool || 'tool'}${status}`)
    if (event.command) lines.push(`$ ${event.command}`)
    else if (event.title) lines.push(event.title)
    if (event.files?.length) lines.push(`文件：${event.files.join(' ｜ ')}`)
    if (event.error && event.exitCode != null) lines.push(`退出码：${event.exitCode}`)
    if (event.output) {
      lines.push('输出：')
      lines.push(event.output)
    } else if (event.status === 'running') {
      lines.push('输出：仍在等待命令结束（或该版本尚未把结果写入转录）。')
    }
  } else if (event.kind === 'result') {
    lines.push(`[${time}] 交付结果`)
    lines.push(event.text || '（空）')
  } else if (event.kind === 'user') {
    lines.push(`[${time}] 用户`)
    lines.push(event.text || '（空）')
  } else {
    lines.push(`[${time}] ${event.title || '过程'}`)
    if (event.text) lines.push(event.text)
  }
  if (event.truncated) lines.push('〔本段已按 maxChars 截断；可提高 maxChars 或使用 search 定位。〕')
  return lines.join('\n')
}

export function formatReadResult(result, args = {}) {
  const session = result.session
  if (!session) {
    return '未找到匹配的会话。请先调用 agent_mirror_status 获取当前会话，再传 session 参数；也可以用 agent 参数限定 ChatGPT 或 Claude。'
  }
  const lines = []
  lines.push(`【${session.agent === 'chatgpt' ? 'ChatGPT（Codex）' : 'Claude（Desktop / Code）'} 会话】`)
  lines.push(`标题：${session.title}`)
  lines.push(`状态：${statusLabel(session.status)} ｜ ID：${session.id}`)
  lines.push(`模型：${session.model || '未知'}${session.effort ? `（effort=${session.effort}）` : ''} ｜ 工作目录：${session.cwd || '未知'}`)
  const shown = result.events.length
  lines.push(`记录：共 ${result.total} 条，匹配 ${result.matched} 条，显示最后 ${shown} 条${args.kinds ? `；类型=${args.kinds}` : ''}${args.search ? `；关键词="${args.search}"` : ''}。`)
  if (result.truncatedBefore > 0) lines.push(`（更早的 ${result.truncatedBefore} 条匹配记录已省略；可用 limit、sinceMinutes 或 search 缩小范围。）`)
  lines.push('')
  if (shown === 0) lines.push('没有符合筛选条件的事件。')
  for (const event of result.events) {
    lines.push(formatEvent({ ...event, agent: session.agent }))
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}

const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render(_args, value) {
    return [{ type: 'text', text: String(value?.text ?? '') }]
  },
}

/** Build the two model-facing tools; `defineTool` is injected so core logic stays unit-testable. */
export function createToolDefinitions(store, defineTool) {
  const statusTool = defineTool({
    name: 'agent_mirror_status',
    description: '查看本机 ChatGPT（Codex）与 Claude（Claude Desktop / Claude Code）此刻的工作状态，并列出可读取的本地会话。用于用户问“ChatGPT/Claude 在干嘛”“Claude 做到哪了”或需要找到会话 ID 时。只读本机转录，不调用任何云端接口。',
    parameters: {
      agent: { type: 'string', description: '可选：chatgpt 或 claude，只列出该应用的会话。' },
      limit: { type: 'number', description: '可选：列出的会话数量，1-40，默认 12（按活跃状态和最近活动排序）。' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: '查看 ChatGPT / Claude 工作状态', kind: 'other' }),
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const agent = typeof input.agent === 'string' ? input.agent.toLowerCase() : undefined
      if (agent !== undefined && agent !== 'chatgpt' && agent !== 'claude') {
        return { text: 'agent 只能是 chatgpt 或 claude（省略则同时查看两个应用）。' }
      }
      await store.ensureFresh(300)
      return { text: formatOverview(store.overview(), { agent, limit: input.limit }) }
    },
  })

  const readTool = defineTool({
    name: 'agent_mirror_read',
    description: '读取 ChatGPT（Codex）或 Claude（Claude Desktop / Claude Code）已写入本机会话记录的工作过程：思考（原文或可见摘要，不可读时明确标记）、运行过的命令/工具调用与输出、交付结果、用户消息。省略 session 时读取最近活跃会话；可用 kinds 只取 thought/command/result/user/message，用 search 搜索关键词。思考只含本机落盘内容，不解密加密推理。',
    parameters: {
      agent: { type: 'string', description: '可选：chatgpt 或 claude。省略时在两个应用中按最近活跃选择。' },
      session: { type: 'string', description: '可选：agent_mirror_status 返回的会话 ID（支持唯一前缀）。省略或 latest 读取最近活跃会话。' },
      kinds: { type: 'string', description: '可选：逗号分隔的事件类型 thought,command,result,user,message。例如只看思考和命令：thought,command。' },
      limit: { type: 'number', description: '可选：返回最后 N 条匹配事件，1-200，默认 24。' },
      sinceMinutes: { type: 'number', description: '可选：只返回最近多少分钟内的事件；省略表示整个已加载会话。' },
      search: { type: 'string', description: '可选：不区分大小写的关键词，只在当前会话里过滤。' },
      includeOutput: { type: 'boolean', description: '可选：是否包含命令/工具输出，默认 true。设为 false 可只看思考、命令和结果。' },
      maxChars: { type: 'number', description: '可选：每条事件正文/输出最多返回多少字符，200-12000，默认 1800。' },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: args.session ? `读取外脑记录 · ${oneLine(args.session, 50)}` : `读取外脑记录${args.agent ? ` · ${args.agent}` : ''}`,
      kind: 'other',
    }),
    async execute(args) {
      const input = args && typeof args === 'object' ? args : {}
      const result = await store.read({
        agent: typeof input.agent === 'string' ? input.agent.toLowerCase() : undefined,
        session: typeof input.session === 'string' ? input.session : undefined,
        kinds: input.kinds,
        limit: input.limit,
        sinceMinutes: input.sinceMinutes,
        search: input.search,
        includeOutput: input.includeOutput !== false,
        maxChars: input.maxChars,
      })
      return { text: formatReadResult(result, input) }
    },
  })

  return [statusTool, readTool]
}

export { KIND_LABELS, STATUS_LABELS }
