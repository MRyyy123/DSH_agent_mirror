/*
 * Browser half of dsh-agent-mirror. This file is plain React.createElement
 * (no JSX / bundler) and is wrapped into window.__ModuleLoader__.load by
 * scripts/build-client.mjs.
 */
const React = require('react')
const h = React.createElement
const { useState, useEffect, useMemo, useRef, useCallback } = React

const API = '/plugins/dsh-agent-mirror/api'
const OVERVIEW_INTERVAL = 1800
const SESSION_INTERVAL = 1500
const UI_MAX_CHARS = 7000

const AGENT_LABEL = { chatgpt: 'ChatGPT', claude: 'Claude', dsh: 'DSH' }
const STATUS_LABEL = {
  working: '正在工作', waiting: '等待中', idle: '空闲', ended: '已结束', archived: '已归档',
  offline: '进程未运行', absent: '未发现记录', done: '完成', error: '失败', running: '运行中', pending: '等待结果', denied: '已拒绝',
}
const KIND_META = {
  thought: { label: '思考', icon: '思' },
  command: { label: '命令', icon: '令' },
  result: { label: '结果', icon: '果' },
  user: { label: '用户', icon: '你' },
  message: { label: '过程', icon: '过' },
}
const KINDS = [
  { id: 'all', label: '全部' },
  { id: 'thought', label: '思考' },
  { id: 'command', label: '命令' },
  { id: 'result', label: '结果' },
]

function keyOf(session) {
  return `${session.agent}:${session.id}`
}

function statusLabel(status) {
  return STATUS_LABEL[status] || status || '未知'
}

function shortTime(ms) {
  if (!Number.isFinite(ms)) return '--:--'
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function fullTime(ms) {
  if (!Number.isFinite(ms)) return '未知时间'
  const date = new Date(ms)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function relativeTime(ms, now) {
  if (!Number.isFinite(ms)) return '时间未知'
  const delta = Math.max(0, now - ms)
  if (delta < 8000) return '刚刚'
  if (delta < 60000) return `${Math.floor(delta / 1000)} 秒前`
  if (delta < 3600000) return `${Math.floor(delta / 60000)} 分钟前`
  if (delta < 86400000) return `${Math.floor(delta / 3600000)} 小时前`
  return `${Math.floor(delta / 86400000)} 天前`
}

function baseName(filePath) {
  if (!filePath) return ''
  const clean = String(filePath).replace(/\\/g, '/').replace(/\/+$/, '')
  return clean.slice(clean.lastIndexOf('/') + 1) || clean
}

function clip(text, max) {
  const value = String(text || '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

function isLongText(value, threshold = 430) {
  const text = String(value || '')
  return text.length > threshold || text.split('\n').length > 8
}

function usePolling(url, intervalMs, paused) {
  const [state, setState] = useState({ url: null, data: null, error: null, loading: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!url) {
      setState({ url: null, data: null, error: null, loading: false })
      return undefined
    }
    let stopped = false
    let timer = null
    const controller = new AbortController()
    setState(prev => prev.url === url
      ? { ...prev, error: null, loading: prev.data == null }
      : { url, data: null, error: null, loading: true })
    const run = async () => {
      try {
        const response = await fetch(url, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        })
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
        if (stopped) return
        setState(prev => prev.url === url ? { url, data: payload, error: null, loading: false } : prev)
      } catch (error) {
        if (stopped || error?.name === 'AbortError') return
        setState(prev => prev.url === url
          ? { ...prev, error: error?.message || String(error), loading: false }
          : { url, data: null, error: error?.message || String(error), loading: false })
      } finally {
        if (!stopped && !paused) timer = setTimeout(run, intervalMs)
      }
    }
    run()
    return () => {
      stopped = true
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [url, intervalMs, paused, tick])
  const reload = useCallback(() => setTick(value => value + 1), [])
  const current = state.url === url || !url ? state : { data: null, error: null, loading: Boolean(url) }
  return { data: current.data, error: current.error, loading: current.loading, reload }
}

function Spinner({ small }) {
  return h('span', { className: `am-spinner${small ? ' is-small' : ''}`, 'aria-hidden': 'true' })
}

function StatusDot({ status }) {
  return h('i', { className: `am-dot ${status || 'ended'}`, 'aria-hidden': 'true' })
}

function Badge({ tone, children, title }) {
  return h('span', { className: `am-badge ${tone || ''}`, title }, children)
}

function MoreButton({ expanded, onClick, label }) {
  return h('button', { type: 'button', className: 'am-more', onClick, 'aria-expanded': expanded },
    h('span', { className: `am-caret${expanded ? ' is-open' : ''}`, 'aria-hidden': 'true' }, '▸'),
    label || (expanded ? '收起' : '展开全文'),
  )
}

function CodeBlock({ children, className }) {
  return h('pre', { className: `am-code${className ? ` ${className}` : ''}` }, h('code', null, children))
}

function EventCard({ ev, agent, expanded, onToggle }) {
  const meta = KIND_META[ev.kind] || KIND_META.message
  const text = ev.text || ''
  const command = ev.command || ''
  const output = ev.output || ''
  const detail = ev.detail || ''
  const files = Array.isArray(ev.files) ? ev.files : []

  const longText = (ev.kind === 'thought' || ev.kind === 'result' || ev.kind === 'message' || ev.kind === 'user') && isLongText(text)
  const longCommand = ev.kind === 'command' && (command.length > 560 || command.split('\n').length > 10)
  const longOutput = Boolean(output) && (output.length > 300 || output.split('\n').length > 6)
  const hasDetail = Boolean(detail) && detail !== command && detail !== text
  const canExpand = longText || longCommand || longOutput || hasDetail

  const header = []
  if (ev.sidechain) header.push(h(Badge, { key: 'side', tone: 'muted' }, '侧链'))
  if (ev.kind === 'thought') {
    const rk = ev.reasoningKind || 'unavailable'
    header.push(h(Badge, { key: 'rk', tone: rk === 'full' || rk === 'raw' ? 'violet' : rk === 'summary' ? 'blue' : 'amber' },
      rk === 'summary' ? '官方摘要' : rk === 'full' || rk === 'raw' ? '思考原文' : '正文未落盘'))
    if (Number.isFinite(ev.durationMs) && ev.durationMs > 0) header.push(h('span', { key: 'dur', className: 'am-dim' }, `${Math.round(ev.durationMs)} ms`))
  } else if (ev.kind === 'command') {
    if (ev.tool) header.push(h('span', { key: 'tool', className: 'am-tool' }, ev.tool))
    if (ev.status) {
      const st = ev.status === 'done' ? 'done' : ev.status === 'error' ? 'error' : ev.status === 'running' ? 'running' : 'muted'
      header.push(h(Badge, { key: 'st', tone: st }, statusLabel(ev.status)))
    }
    if (ev.exitCode != null && ev.exitCode !== 0) header.push(h('span', { key: 'exit', className: 'am-exit' }, `exit ${ev.exitCode}`))
    if (Number.isFinite(ev.durationMs) && ev.durationMs >= 1000) header.push(h('span', { key: 'dur', className: 'am-dim' }, `${(ev.durationMs / 1000).toFixed(1)}s`))
  } else if (ev.kind === 'result') {
    header.push(h(Badge, { key: 'final', tone: 'green' }, '最终交付'))
  } else if (ev.kind === 'message') {
    if (ev.phase === 'commentary') header.push(h(Badge, { key: 'progress', tone: 'amber' }, '过程说明'))
  }

  const body = []
  if (ev.kind === 'thought') {
    if (ev.redacted) {
      body.push(h('div', { key: 'redacted', className: 'am-redacted' },
        h('span', { className: 'am-redacted-mark', 'aria-hidden': 'true' }, '∅'),
        h('div', null,
          h('strong', null, agent === 'chatgpt' ? '只记录了加密推理' : '思考正文未写入本机记录'),
          h('p', null, agent === 'chatgpt'
            ? 'ChatGPT（Codex）这一条只保存了加密推理和一个不可读的空摘要，因此无法展示具体想法；它的命令和交付结果仍可正常查看。'
            : 'Claude 这一条只留下了思考签名或空正文。可以确认它进行过思考，但具体内容没有写入本地转录，无法读取。'),
        ),
      ))
    } else {
      const shown = expanded || !longText ? text : clip(text, 430)
      body.push(h('div', { key: 'thought', className: 'am-text am-thought-text' }, shown))
      if (ev.truncated && expanded) body.push(h('div', { key: 'trunc', className: 'am-footnote' }, '该条超过面板显示上限，已截断；可在 DSH 中调用 agent_mirror_read 并提高 maxChars 读取更多。'))
    }
  } else if (ev.kind === 'command') {
    const commandText = command || ev.title || ''
    if (commandText) {
      const shownCommand = expanded || !longCommand ? commandText : clip(commandText, 560)
      body.push(h(CodeBlock, { key: 'cmd', className: ev.status === 'error' ? 'is-error' : '' }, shownCommand))
    }
    if (files.length > 0) {
      body.push(h('div', { key: 'files', className: 'am-inline-files' },
        files.slice(0, 8).map((file, index) => h('span', { key: `${file}:${index}`, className: 'am-file-chip', title: file }, baseName(file))),
        files.length > 8 ? h('span', { className: 'am-dim' }, `+${files.length - 8}`) : null,
      ))
    }
    if (output) {
      const shownOutput = expanded || !longOutput ? output : clip(output, 300)
      body.push(h('div', { key: 'out', className: 'am-output-block' },
        h('div', { className: 'am-output-label' }, h('span', null, '输出'), h('span', { className: 'am-dim' }, `${output.length.toLocaleString()} 字符`)),
        h(CodeBlock, { className: 'am-output' }, shownOutput),
      ))
    } else if (ev.status === 'running') {
      body.push(h('div', { key: 'pending', className: 'am-pending' }, h(Spinner, { small: true }), '转录中尚未出现输出…'))
    }
    if (hasDetail && expanded) {
      const isDiff = detail.includes('@@') || detail.startsWith('diff ') || detail.startsWith('--- ')
      body.push(h('div', { key: 'detail', className: 'am-output-block' },
        h('div', { className: 'am-output-label' }, h('span', null, isDiff ? '变更详情' : '调用详情')),
        h(CodeBlock, { className: 'am-output am-detail-code' }, detail),
      ))
    }
  } else {
    const threshold = ev.kind === 'user' ? 360 : 500
    const long = isLongText(text, threshold)
    const shown = expanded || !long ? text : clip(text, threshold)
    body.push(h('div', { key: 'txt', className: `am-text${ev.kind === 'result' ? ' am-result-text' : ''}` }, shown || '（空）'))
    if (ev.kind === 'result' && files.length > 0) {
      body.push(h('div', { key: 'rfiles', className: 'am-inline-files' },
        files.map((file, index) => h('span', { key: `${file}:${index}`, className: 'am-file-chip', title: file }, baseName(file)))))
    }
  }

  return h('article', { className: `am-event am-ev-${ev.kind}${expanded ? ' is-expanded' : ''}${ev.error ? ' has-error' : ''}` },
    h('div', { className: 'am-event-rail' },
      h('span', { className: 'am-event-icon', 'aria-hidden': 'true' }, meta.icon),
    ),
    h('div', { className: 'am-event-main' },
      h('header', { className: 'am-event-head' },
        h('div', { className: 'am-event-heading' },
          h('span', { className: 'am-event-kind' }, meta.label),
          header,
        ),
        h('time', { className: 'am-event-time', title: fullTime(ev.ts) }, shortTime(ev.ts)),
      ),
      body,
      canExpand ? h('div', { className: 'am-event-actions' },
        h(MoreButton, {
          expanded,
          onClick: () => onToggle(ev.id),
          label: expanded ? '收起' : longOutput && !longText && !longCommand && !hasDetail ? '展开输出' : hasDetail && !longText && !longOutput && !longCommand ? '查看详情' : '展开全文',
        }),
      ) : null,
    ),
  )
}

function AppChip({ app, now }) {
  const status = app.status || 'absent'
  return h('div', { className: `am-app am-app-${app.id}` },
    h('span', { className: 'am-app-mark', 'aria-hidden': 'true' }, app.id === 'dsh' ? 'D' : app.id === 'chatgpt' ? 'G' : 'C'),
    h('div', { className: 'am-app-copy' },
      h('div', { className: 'am-app-name' }, app.name),
      h('div', { className: 'am-app-sub' }, app.id === 'dsh' ? '宿主运行中' : statusLabel(status)),
    ),
    h('span', { className: `am-app-light ${app.id === 'dsh' ? 'working' : status}`, title: statusLabel(status) }, h(StatusDot, { status: app.id === 'dsh' ? 'working' : status })),
  )
}

function EmptyState({ overview }) {
  const chat = overview?.apps?.find(app => app.id === 'chatgpt')
  const claude = overview?.apps?.find(app => app.id === 'claude')
  return h('div', { className: 'am-empty' },
    h('div', { className: 'am-empty-art', 'aria-hidden': 'true' },
      h('span', null, '思'), h('span', null, '令'), h('span', null, '果')),
    h('h3', null, '还没有可观测的会话'),
    h('p', null, '在本机打开 ChatGPT（使用 Codex 会话）或 Claude Desktop / Claude Code，发一条消息后，这里会自动出现它们的思考、命令和结果。'),
    h('div', { className: 'am-empty-hints' },
      h('div', null, h('strong', null, 'ChatGPT · Codex：'), chat?.available ? '已发现本地会话目录' : '未发现 ~/.codex/sessions'),
      h('div', null, h('strong', null, 'Claude：'), claude?.available ? '已发现本地会话目录' : '未发现 ~/.claude/projects'),
    ),
  )
}

function AgentMirrorPanel() {
  const [paused, setPaused] = useState(false)
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  const [agentFilter, setAgentFilter] = useState('all')
  const [selectedKey, setSelectedKey] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [windowMinutes, setWindowMinutes] = useState(0)
  const [expanded, setExpanded] = useState(() => new Set())
  const [follow, setFollow] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const feedRef = useRef(null)

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])

  const activePolling = paused || !visible
  const overviewPoll = usePolling(`${API}/overview`, OVERVIEW_INTERVAL, activePolling)
  const overview = overviewPoll.data
  const sessions = Array.isArray(overview?.sessions) ? overview.sessions : []
  const apps = Array.isArray(overview?.apps) ? overview.apps : []

  const filteredSessions = useMemo(() => {
    const filtered = agentFilter === 'all' ? sessions : sessions.filter(session => session.agent === agentFilter)
    return [...filtered].sort((a, b) => {
      const rank = { working: 0, waiting: 1, idle: 2, ended: 3, archived: 4 }
      const delta = (rank[a.status] ?? 9) - (rank[b.status] ?? 9)
      return delta !== 0 ? delta : (b.lastEventAt ?? b.updatedAt ?? 0) - (a.lastEventAt ?? a.updatedAt ?? 0)
    })
  }, [sessions, agentFilter])

  useEffect(() => {
    if (filteredSessions.length === 0) {
      if (selectedKey) setSelectedKey('')
      return
    }
    if (!selectedKey || !filteredSessions.some(session => keyOf(session) === selectedKey)) {
      const preferred = filteredSessions.find(session => session.status === 'working' || session.status === 'waiting') || filteredSessions[0]
      setSelectedKey(keyOf(preferred))
    }
  }, [filteredSessions, selectedKey])

  const selectedSession = useMemo(
    () => sessions.find(session => keyOf(session) === selectedKey) || null,
    [sessions, selectedKey],
  )
  const selectedId = selectedSession?.id || ''
  const selectedAgent = selectedSession?.agent || ''

  const params = useMemo(() => {
    const search = new URLSearchParams()
    if (selectedId) search.set('id', selectedId)
    if (selectedAgent) search.set('agent', selectedAgent)
    search.set('limit', '320')
    search.set('maxChars', String(UI_MAX_CHARS))
    if (windowMinutes > 0) search.set('sinceMinutes', String(windowMinutes))
    return search.toString()
  }, [selectedId, selectedAgent, windowMinutes])
  const sessionUrl = selectedId ? `${API}/session?${params}` : null
  const sessionPoll = usePolling(sessionUrl, SESSION_INTERVAL, activePolling)
  const view = sessionPoll.data && sessionPoll.data.session && selectedSession
    && sessionPoll.data.session.id === selectedId && sessionPoll.data.session.agent === selectedAgent
    ? sessionPoll.data
    : null

  useEffect(() => {
    setExpanded(new Set())
    setFollow(true)
    setQuery('')
    setKindFilter('all')
  }, [selectedKey])

  const viewEvents = view?.events || []
  const lastViewEvent = viewEvents[viewEvents.length - 1]
  const lastEventStamp = lastViewEvent
    ? `${lastViewEvent.id}:${lastViewEvent.status || ''}:${lastViewEvent.output?.length || 0}:${lastViewEvent.text?.length || 0}`
    : ''
  useEffect(() => {
    if (follow && feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight
  }, [lastEventStamp, follow, kindFilter, query, windowMinutes])

  const events = viewEvents
  const filteredEvents = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return events.filter(event => {
      if (kindFilter !== 'all' && event.kind !== kindFilter) return false
      if (!needle) return true
      const haystack = [event.title, event.text, event.command, event.output, event.detail, event.tool].filter(Boolean).join('\n').toLowerCase()
      return haystack.includes(needle)
    })
  }, [events, kindFilter, query])

  const counts = selectedSession?.counts || {}
  const error = overviewPoll.error || sessionPoll.error
  const loading = overviewPoll.loading && !overview
  const hasData = sessions.length > 0

  const toggleExpanded = useCallback(id => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const onFeedScroll = useCallback(() => {
    const node = feedRef.current
    if (!node) return
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight
    if (distance < 72) {
      if (!follow) setFollow(true)
    } else if (distance > 180) {
      if (follow) setFollow(false)
    }
  }, [follow])

  const reloadAll = useCallback(() => {
    overviewPoll.reload()
    sessionPoll.reload()
  }, [overviewPoll.reload, sessionPoll.reload])

  return h('div', { className: 'am-root', 'data-testid': 'agent-mirror-panel' },
    h('style', null, CSS),
    h('header', { className: 'am-head' },
      h('div', { className: 'am-brand' },
        h('div', { className: 'am-logo', 'aria-hidden': 'true' }, h('span', null, '镜')),
        h('div', null,
          h('h2', { className: 'am-title' }, '外脑观测台'),
          h('p', { className: 'am-subtitle' }, '在 DSH 内实时查看 ChatGPT 与 Claude 的思考、运行命令和交付结果'),
        ),
      ),
      h('div', { className: 'am-head-actions' },
        h('span', { className: 'am-updated' }, paused ? '已暂停' : `更新于 ${shortTime(overview?.generatedAt || now)}`),
        h('button', { type: 'button', className: 'am-btn', onClick: () => setPaused(value => !value), title: paused ? '继续自动刷新' : '暂停自动刷新' },
          paused ? '▶ 继续' : 'Ⅱ 暂停'),
        h('button', { type: 'button', className: 'am-btn am-btn-icon', onClick: reloadAll, title: '立即刷新', 'aria-label': '立即刷新' }, '↻'),
      ),
    ),
    h('div', { className: 'am-apps' },
      apps.length > 0
        ? apps.map(app => h(AppChip, { key: app.id, app, now }))
        : ['dsh', 'chatgpt', 'claude'].map(id => h('div', { key: id, className: 'am-app am-app-skeleton' }, h('span', { className: 'am-skeleton am-skeleton-dot' }), h('span', { className: 'am-skeleton am-skeleton-line' }))),
      h('div', { className: 'am-apps-note' }, h('span', { className: 'am-lock', 'aria-hidden': 'true' }, '◉'), '只读本机转录 · 不调用云端接口'),
    ),
    error ? h('div', { className: 'am-banner', role: 'status' },
      h('span', null, `实时读取暂时失败：${error}`),
      h('button', { type: 'button', className: 'am-link-btn', onClick: reloadAll }, '重试'),
    ) : null,
    loading
      ? h('div', { className: 'am-loading' }, h(Spinner), h('span', null, '正在读取本机会话索引…'))
      : h('div', { className: 'am-body' },
        h('aside', { className: 'am-card am-sidebar', 'aria-label': '外脑会话列表' },
          h('div', { className: 'am-side-head' },
            h('div', { className: 'am-side-title-wrap' },
              h('span', { className: 'am-side-title' }, '会话'),
              h('span', { className: 'am-count-pill' }, filteredSessions.length),
            ),
            h('span', { className: 'am-side-caption' }, '按最近活动排序'),
          ),
          h('div', { className: 'am-seg am-seg-agent', role: 'tablist', 'aria-label': '筛选应用' },
            [['all', '全部'], ['chatgpt', 'ChatGPT'], ['claude', 'Claude']].map(([id, label]) => h('button', {
              key: id, type: 'button', role: 'tab', 'aria-selected': agentFilter === id,
              className: `am-seg-btn${agentFilter === id ? ' is-active' : ''}`, onClick: () => setAgentFilter(id),
            }, label)),
          ),
          h('div', { className: 'am-sessions' },
            filteredSessions.length === 0
              ? h('div', { className: 'am-side-empty' }, agentFilter === 'all' ? '还没有会话记录' : `还没有 ${AGENT_LABEL[agentFilter]} 会话`)
              : filteredSessions.map(session => {
                const active = keyOf(session) === selectedKey
                const when = session.lastEventAt ?? session.updatedAt
                return h('button', {
                  key: keyOf(session), type: 'button', className: `am-session${active ? ' is-active' : ''}`,
                  onClick: () => setSelectedKey(keyOf(session)), 'aria-current': active ? 'true' : undefined,
                },
                  h('div', { className: 'am-session-top' },
                    h('span', { className: `am-agent-mark ${session.agent}` }, session.agent === 'chatgpt' ? 'G' : 'C'),
                    h('span', { className: 'am-session-agent' }, AGENT_LABEL[session.agent] || session.agent),
                    h('span', { className: `am-status-text ${session.status || 'ended'}` }, h(StatusDot, { status: session.status }), statusLabel(session.status)),
                    h('time', { className: 'am-session-time', title: fullTime(when) }, relativeTime(when, now)),
                  ),
                  h('div', { className: 'am-session-title' }, session.title || '未命名会话'),
                  h('div', { className: 'am-session-meta' },
                    session.model ? h('span', { className: 'am-session-model' }, clip(session.model, 26)) : null,
                    h('span', null, `思 ${session.counts?.thought ?? 0}`),
                    h('span', null, `令 ${session.counts?.command ?? 0}`),
                    h('span', null, `果 ${session.counts?.result ?? 0}`),
                  ),
                )
              }),
          ),
          h('div', { className: 'am-side-foot' },
            h('span', null, `已索引 ${overview?.stats?.filesDiscovered ?? 0} 个转录 · 加载 ${overview?.stats?.filesLoaded ?? 0} 个`),
          ),
        ),
        h('section', { className: 'am-card am-main', 'aria-label': '会话工作过程' },
          !selectedSession
            ? h(EmptyState, { overview })
            : h(React.Fragment, null,
              h('div', { className: 'am-session-hero' },
                h('div', { className: 'am-hero-top' },
                  h('div', { className: 'am-hero-title-wrap' },
                    h(Badge, { tone: `agent ${selectedSession.agent}` }, AGENT_LABEL[selectedSession.agent] || selectedSession.agent),
                    h('h3', { className: 'am-hero-title' }, selectedSession.title || '未命名会话'),
                    h('span', { className: `am-status-pill ${selectedSession.status || 'ended'}` }, h(StatusDot, { status: selectedSession.status }), statusLabel(selectedSession.status)),
                  ),
                  h('time', { className: 'am-hero-time', title: fullTime(selectedSession.lastEventAt ?? selectedSession.updatedAt) }, relativeTime(selectedSession.lastEventAt ?? selectedSession.updatedAt, now)),
                ),
                h('div', { className: 'am-hero-meta' },
                  selectedSession.model ? h('span', { className: 'am-meta-item' }, h('span', { className: 'am-meta-k' }, '模型'), h('span', { className: 'am-mono' }, selectedSession.model)) : null,
                  selectedSession.cwd ? h('span', { className: 'am-meta-item am-meta-cwd', title: selectedSession.cwd }, h('span', { className: 'am-meta-k' }, '目录'), h('span', { className: 'am-mono' }, selectedSession.cwd)) : null,
                  selectedSession.id ? h('span', { className: 'am-meta-item am-meta-id', title: selectedSession.id }, h('span', { className: 'am-meta-k' }, '会话'), h('span', { className: 'am-mono' }, `${selectedSession.id.slice(0, 8)}…`)) : null,
                ),
                selectedSession.deliverables?.length > 0 ? h('div', { className: 'am-deliverables' },
                  h('span', { className: 'am-deliverables-label' }, '交付物', h('b', null, selectedSession.deliverables.length)),
                  selectedSession.deliverables.slice(0, 6).map((file, index) => h('span', { key: `${file.path}:${index}`, className: 'am-file-chip is-deliverable', title: file.path }, baseName(file.path))),
                  selectedSession.deliverables.length > 6 ? h('span', { className: 'am-dim' }, `+${selectedSession.deliverables.length - 6}`) : null,
                ) : null,
                h('div', { className: 'am-hero-stats' },
                  h('span', { className: 'am-stat thought' }, h('b', null, counts.thought ?? 0), ' 条思考', counts.redactedThoughts ? h('em', null, `（${counts.redactedThoughts} 条不可读）`) : null),
                  h('span', { className: 'am-stat command' }, h('b', null, counts.command ?? 0), ' 条命令'),
                  h('span', { className: 'am-stat result' }, h('b', null, counts.result ?? 0), ' 条结果'),
                  counts.errors ? h('span', { className: 'am-stat error' }, h('b', null, counts.errors), ' 条失败') : null,
                ),
              ),
              h('div', { className: 'am-toolbar' },
                h('div', { className: 'am-seg am-seg-kind', role: 'tablist', 'aria-label': '筛选事件类型' },
                  KINDS.map(kind => h('button', {
                    key: kind.id, type: 'button', role: 'tab', 'aria-selected': kindFilter === kind.id,
                    className: `am-seg-btn${kindFilter === kind.id ? ' is-active' : ''}`, onClick: () => setKindFilter(kind.id),
                  }, kind.label)),
                ),
                h('div', { className: 'am-toolbar-right' },
                  h('label', { className: 'am-search' },
                    h('span', { className: 'am-search-icon', 'aria-hidden': 'true' }, '⌕'),
                    h('input', {
                      type: 'search', value: query, placeholder: '搜索本会话…', 'aria-label': '搜索本会话',
                      onChange: event => setQuery(event.target.value),
                    }),
                    query ? h('button', { type: 'button', className: 'am-search-clear', onClick: () => setQuery(''), 'aria-label': '清空搜索' }, '×') : null,
                  ),
                  h('label', { className: 'am-select-wrap' },
                    h('span', { className: 'am-select-label' }, '范围'),
                    h('select', { value: windowMinutes, onChange: event => setWindowMinutes(Number(event.target.value)), 'aria-label': '时间范围' },
                      h('option', { value: 0 }, '本会话全部'),
                      h('option', { value: 15 }, '最近 15 分钟'),
                      h('option', { value: 60 }, '最近 1 小时'),
                      h('option', { value: 480 }, '最近 8 小时'),
                    ),
                  ),
                ),
              ),
              h('div', { className: 'am-feed-wrap' },
                h('div', {
                  className: 'am-feed', ref: feedRef, onScroll: onFeedScroll,
                  role: 'log', 'aria-live': 'polite', 'aria-label': '工作过程时间线',
                },
                  (!view && sessionPoll.loading)
                    ? h('div', { className: 'am-feed-loading' }, h(Spinner), '正在读取会话事件…')
                    : filteredEvents.length === 0
                      ? h('div', { className: 'am-feed-empty' },
                        h('div', { className: 'am-feed-empty-icon', 'aria-hidden': 'true' }, '⌕'),
                        h('strong', null, events.length === 0 ? '这个时间范围内还没有事件' : '没有符合筛选条件的事件'),
                        h('span', null, events.length === 0 ? '换一个时间范围，或在 ChatGPT / Claude 里继续执行任务后再看。' : '清空搜索词、切换“全部”，或把时间范围改为“本会话全部”。'),
                      )
                      : filteredEvents.map(event => h(EventCard, {
                        key: event.id, ev: event, agent: selectedSession.agent,
                        expanded: expanded.has(event.id), onToggle: toggleExpanded,
                      })),
                  view && view.truncatedBefore > 0
                    ? h('div', { className: 'am-feed-boundary' }, `仅显示当前范围内最后 ${view.events.length} 条；更早的 ${view.truncatedBefore} 条请在 DSH 中用 agent_mirror_read 查看。`)
                    : null,
                ),
                !follow && filteredEvents.length > 0 ? h('button', { type: 'button', className: 'am-jump', onClick: () => {
                  setFollow(true)
                  if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight
                } }, '↓ 回到最新') : null,
              ),
            ),
        ),
      ),
    h('footer', { className: 'am-foot-note' },
      h('span', null, '思考口径：Claude 显示本机落盘的思考原文或“正文未落盘”；ChatGPT 显示 Codex 的官方可见摘要或“加密不可读”。'),
      h('span', null, '命令与结果来自应用自身的本地会话转录，刷新间隔约 1.5–1.8 秒。'),
    ),
  )
}

const CSS = `
.am-root {
  --am-text: var(--dsw-alias-label-primary, #1f2328);
  --am-muted: var(--dsw-alias-label-secondary, #5f6b7a);
  --am-faint: var(--dsw-alias-label-tertiary, #8b93a1);
  --am-border: color-mix(in srgb, var(--am-text) 11%, transparent);
  --am-border-strong: color-mix(in srgb, var(--am-text) 18%, transparent);
  --am-soft: color-mix(in srgb, var(--am-text) 3.5%, transparent);
  --am-softer: color-mix(in srgb, var(--am-text) 2%, transparent);
  --am-hover: color-mix(in srgb, var(--am-text) 6%, transparent);
  --am-violet: #8b5cf6;
  --am-blue: #3b82f6;
  --am-green: #10b981;
  --am-amber: #f59e0b;
  --am-red: #ef4444;
  --am-orange: #e07a5f;
  --am-mono: ui-monospace, "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  width: 100%;
  max-width: 1280px;
  margin: 0 auto;
  padding: 16px 20px 26px;
  box-sizing: border-box;
  color: var(--am-text);
  font-size: 13px;
  line-height: 1.55;
  text-align: left;
}
.am-root *, .am-root *::before, .am-root *::after { box-sizing: border-box; }
.am-root button, .am-root input, .am-root select { font: inherit; color: inherit; }
.am-root button { cursor: pointer; }
.am-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 12px; }
.am-brand { display: flex; align-items: center; gap: 11px; min-width: 0; }
.am-logo { width: 38px; height: 38px; border-radius: 12px; display: grid; place-items: center; flex: 0 0 auto; color: #fff; font-weight: 700; font-size: 18px; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 55%, #ec4899 100%); box-shadow: 0 6px 16px color-mix(in srgb, #8b5cf6 32%, transparent); }
.am-title { margin: 0; font-size: 18px; line-height: 1.3; font-weight: 680; letter-spacing: .01em; }
.am-subtitle { margin: 3px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--am-muted); }
.am-head-actions { display: flex; align-items: center; gap: 7px; flex: 0 0 auto; padding-top: 2px; }
.am-updated { font-size: 11.5px; color: var(--am-faint); margin-right: 3px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.am-btn { height: 30px; padding: 0 11px; border: 1px solid var(--am-border); border-radius: 9px; background: var(--am-soft); color: var(--am-muted); font-size: 12px; font-weight: 500; display: inline-flex; align-items: center; gap: 5px; transition: background .15s, border-color .15s, color .15s; }
.am-btn:hover { background: var(--am-hover); color: var(--am-text); border-color: var(--am-border-strong); }
.am-btn-icon { width: 30px; padding: 0; justify-content: center; font-size: 16px; }
.am-apps { display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px; margin-bottom: 12px; }
.am-app { min-width: 158px; max-width: 220px; flex: 1 1 158px; display: flex; align-items: center; gap: 9px; padding: 8px 11px; border: 1px solid var(--am-border); border-radius: 13px; background: var(--am-softer); position: relative; }
.am-app-mark { width: 27px; height: 27px; border-radius: 9px; display: grid; place-items: center; font-size: 12px; font-weight: 750; color: #fff; flex: 0 0 auto; letter-spacing: .01em; }
.am-app-dsh .am-app-mark { background: linear-gradient(135deg, #4f46e5, #2563eb); }
.am-app-chatgpt .am-app-mark { background: linear-gradient(135deg, #0f9f7f, #10a37f); }
.am-app-claude .am-app-mark { background: linear-gradient(135deg, #d97757, #c15f3c); }
.am-app-copy { min-width: 0; flex: 1; }
.am-app-name { font-size: 12.5px; font-weight: 620; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.am-app-sub { font-size: 11px; color: var(--am-faint); line-height: 1.4; margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.am-app-light { display: inline-flex; align-items: center; flex: 0 0 auto; }
.am-apps-note { align-self: center; margin-left: auto; display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--am-faint); padding: 0 4px; white-space: nowrap; }
.am-lock { font-size: 10px; color: var(--am-green); }
.am-app-skeleton { height: 47px; }
.am-skeleton { display: inline-block; border-radius: 6px; background: linear-gradient(90deg, var(--am-soft) 25%, var(--am-hover) 37%, var(--am-soft) 63%); background-size: 400% 100%; animation: amShimmer 1.6s ease infinite; }
.am-skeleton-dot { width: 27px; height: 27px; border-radius: 9px; }
.am-skeleton-line { height: 12px; flex: 1; }
.am-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #9ca3af; flex: 0 0 auto; }
.am-dot.working { background: var(--am-green); box-shadow: 0 0 0 0 color-mix(in srgb, var(--am-green) 55%, transparent); animation: amPulse 1.8s ease-out infinite; }
.am-dot.waiting { background: var(--am-amber); animation: amPulse 1.8s ease-out infinite; }
.am-dot.idle { background: var(--am-blue); }
.am-dot.ended, .am-dot.archived { background: #9ca3af; }
.am-dot.offline, .am-dot.absent { background: transparent; border: 1.5px solid var(--am-faint); }
.am-dot.running { background: var(--am-blue); animation: amPulse 1.4s ease-out infinite; }
.am-dot.error { background: var(--am-red); }
.am-banner { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 10px; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--am-amber) 35%, transparent); background: color-mix(in srgb, var(--am-amber) 8%, transparent); border-radius: 11px; color: var(--am-text); font-size: 12px; }
.am-link-btn { border: 0; background: transparent; color: var(--am-blue); font-weight: 600; padding: 0; }
.am-loading { min-height: 320px; display: flex; align-items: center; justify-content: center; gap: 9px; color: var(--am-muted); font-size: 13px; }
.am-spinner { width: 17px; height: 17px; display: inline-block; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--am-text) 16%, transparent); border-top-color: var(--am-violet); animation: amSpin .85s linear infinite; flex: 0 0 auto; }
.am-spinner.is-small { width: 11px; height: 11px; border-width: 1.5px; }
.am-body { display: grid; grid-template-columns: minmax(228px, 292px) minmax(0, 1fr); gap: 13px; height: min(790px, calc(100dvh - 245px)); min-height: 540px; }
.am-card { border: 1px solid var(--am-border); border-radius: 16px; background: var(--am-softer); box-shadow: 0 1px 2px rgba(0, 0, 0, .03), 0 10px 28px rgba(0, 0, 0, .035); overflow: hidden; min-height: 0; }
.am-sidebar { display: flex; flex-direction: column; }
.am-side-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 14px 14px 9px; }
.am-side-title-wrap { display: flex; align-items: center; gap: 7px; }
.am-side-title { font-size: 14px; font-weight: 660; letter-spacing: .01em; }
.am-count-pill { min-width: 21px; height: 19px; padding: 0 6px; border-radius: 10px; display: inline-grid; place-items: center; font-size: 11px; font-weight: 600; color: var(--am-muted); background: var(--am-hover); font-variant-numeric: tabular-nums; }
.am-side-caption { font-size: 10.5px; color: var(--am-faint); white-space: nowrap; }
.am-seg { display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 10px; background: var(--am-soft); border: 1px solid var(--am-border); }
.am-seg-agent { margin: 0 13px 9px; display: flex; }
.am-seg-btn { appearance: none; border: 0; background: transparent; border-radius: 7px; padding: 5px 8px; min-height: 26px; font-size: 11.5px; line-height: 1.2; color: var(--am-muted); font-weight: 500; flex: 1 1 0; white-space: nowrap; transition: background .15s, color .15s, box-shadow .15s; }
.am-seg-btn:hover { color: var(--am-text); }
.am-seg-btn.is-active { background: color-mix(in srgb, light-dark(#ffffff, #2b2b2e) 92%, var(--am-text) 4%); color: var(--am-text); font-weight: 630; box-shadow: 0 1px 3px rgba(0, 0, 0, .09), 0 0 0 1px var(--am-border); }
.am-sessions { flex: 1; min-height: 0; overflow-y: auto; padding: 2px 8px 8px; display: flex; flex-direction: column; gap: 3px; scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--am-text) 18%, transparent) transparent; }
.am-session { width: 100%; text-align: left; border: 1px solid transparent; background: transparent; border-radius: 11px; padding: 9px 9px 8px; display: flex; flex-direction: column; gap: 4px; transition: background .13s, border-color .13s; position: relative; }
.am-session:hover { background: var(--am-soft); }
.am-session.is-active { background: color-mix(in srgb, var(--am-violet) 8%, transparent); border-color: color-mix(in srgb, var(--am-violet) 25%, transparent); }
.am-session.is-active::before { content: ""; position: absolute; left: -1px; top: 13px; bottom: 13px; width: 3px; border-radius: 0 3px 3px 0; background: var(--am-violet); }
.am-session-top { display: flex; align-items: center; gap: 5px; min-width: 0; }
.am-agent-mark { width: 17px; height: 17px; display: inline-grid; place-items: center; border-radius: 6px; font-size: 9.5px; font-weight: 750; color: #fff; flex: 0 0 auto; }
.am-agent-mark.chatgpt { background: #10a37f; }
.am-agent-mark.claude { background: #d97757; }
.am-session-agent { font-size: 10.5px; font-weight: 600; color: var(--am-muted); letter-spacing: .02em; }
.am-status-text { display: inline-flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--am-muted); margin-left: 1px; white-space: nowrap; }
.am-status-text.working { color: color-mix(in srgb, var(--am-green) 82%, var(--am-text)); font-weight: 600; }
.am-status-text.waiting { color: color-mix(in srgb, var(--am-amber) 82%, var(--am-text)); font-weight: 600; }
.am-session-time { margin-left: auto; font-size: 10.5px; color: var(--am-faint); white-space: nowrap; font-variant-numeric: tabular-nums; }
.am-session-title { font-size: 12.5px; line-height: 1.45; font-weight: 580; color: var(--am-text); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.am-session:not(.is-active) .am-session-title { font-weight: 500; }
.am-session-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 10.5px; color: var(--am-faint); font-variant-numeric: tabular-nums; }
.am-session-model { max-width: 115px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--am-muted); font-family: var(--am-mono); font-size: 10px; }
.am-side-empty { padding: 30px 12px; text-align: center; color: var(--am-faint); font-size: 12px; }
.am-side-foot { padding: 8px 13px 10px; border-top: 1px solid var(--am-border); font-size: 10.5px; color: var(--am-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 0 0 auto; }
.am-main { display: flex; flex-direction: column; }
.am-session-hero { padding: 14px 16px 12px; border-bottom: 1px solid var(--am-border); flex: 0 0 auto; background: linear-gradient(180deg, color-mix(in srgb, var(--am-violet) 3.5%, transparent), transparent); }
.am-hero-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.am-hero-title-wrap { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 7px; min-width: 0; }
.am-hero-title { margin: 0; font-size: 15px; line-height: 1.5; font-weight: 660; letter-spacing: .005em; overflow-wrap: anywhere; }
.am-hero-time { font-size: 11px; color: var(--am-faint); white-space: nowrap; padding-top: 3px; }
.am-badge { display: inline-flex; align-items: center; gap: 4px; min-height: 20px; padding: 1px 7px; border-radius: 6px; border: 1px solid transparent; font-size: 10.5px; line-height: 1.4; font-weight: 600; white-space: nowrap; letter-spacing: .01em; vertical-align: middle; }
.am-badge.agent.chatgpt { background: color-mix(in srgb, #10a37f 13%, transparent); color: color-mix(in srgb, #0d8a6c 78%, var(--am-text)); border-color: color-mix(in srgb, #10a37f 25%, transparent); }
.am-badge.agent.claude { background: color-mix(in srgb, #d97757 13%, transparent); color: color-mix(in srgb, #c15f3c 82%, var(--am-text)); border-color: color-mix(in srgb, #d97757 25%, transparent); }
.am-badge.violet { background: color-mix(in srgb, var(--am-violet) 11%, transparent); color: color-mix(in srgb, var(--am-violet) 82%, var(--am-text)); border-color: color-mix(in srgb, var(--am-violet) 22%, transparent); }
.am-badge.blue { background: color-mix(in srgb, var(--am-blue) 10%, transparent); color: color-mix(in srgb, var(--am-blue) 79%, var(--am-text)); border-color: color-mix(in srgb, var(--am-blue) 22%, transparent); }
.am-badge.green, .am-badge.done { background: color-mix(in srgb, var(--am-green) 11%, transparent); color: color-mix(in srgb, #0b8f6c 82%, var(--am-text)); border-color: color-mix(in srgb, var(--am-green) 23%, transparent); }
.am-badge.amber { background: color-mix(in srgb, var(--am-amber) 11%, transparent); color: color-mix(in srgb, #b86e02 82%, var(--am-text)); border-color: color-mix(in srgb, var(--am-amber) 24%, transparent); }
.am-badge.error { background: color-mix(in srgb, var(--am-red) 10%, transparent); color: color-mix(in srgb, var(--am-red) 82%, var(--am-text)); border-color: color-mix(in srgb, var(--am-red) 23%, transparent); }
.am-badge.muted { background: var(--am-soft); color: var(--am-muted); border-color: var(--am-border); }
.am-status-pill { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 11px; font-size: 10.5px; font-weight: 600; color: var(--am-muted); background: var(--am-soft); border: 1px solid var(--am-border); white-space: nowrap; }
.am-status-pill.working { color: color-mix(in srgb, #0b8f6c 82%, var(--am-text)); background: color-mix(in srgb, var(--am-green) 9%, transparent); border-color: color-mix(in srgb, var(--am-green) 22%, transparent); }
.am-status-pill.waiting { color: color-mix(in srgb, #b86e02 82%, var(--am-text)); background: color-mix(in srgb, var(--am-amber) 9%, transparent); border-color: color-mix(in srgb, var(--am-amber) 22%, transparent); }
.am-hero-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 7px; font-size: 11px; color: var(--am-muted); }
.am-meta-item { display: inline-flex; align-items: baseline; gap: 5px; min-width: 0; max-width: 100%; }
.am-meta-k { font-size: 10px; color: var(--am-faint); flex: 0 0 auto; }
.am-mono { font-family: var(--am-mono); font-size: 10.8px; color: var(--am-muted); }
.am-meta-cwd .am-mono { max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.am-meta-id .am-mono { font-size: 10.4px; }
.am-deliverables { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 9px; }
.am-deliverables-label { font-size: 10.5px; font-weight: 600; color: var(--am-muted); margin-right: 2px; display: inline-flex; gap: 4px; align-items: center; }
.am-deliverables-label b { display: inline-grid; place-items: center; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 8px; font-size: 10px; background: color-mix(in srgb, var(--am-green) 15%, transparent); color: color-mix(in srgb, #0b8f6c 84%, var(--am-text)); }
.am-file-chip { display: inline-flex; align-items: center; max-width: 210px; padding: 2px 7px; border-radius: 6px; background: var(--am-soft); border: 1px solid var(--am-border); font-family: var(--am-mono); font-size: 10.5px; color: var(--am-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.am-file-chip.is-deliverable { background: color-mix(in srgb, var(--am-green) 8%, transparent); border-color: color-mix(in srgb, var(--am-green) 20%, transparent); color: color-mix(in srgb, #0b8f6c 78%, var(--am-text)); }
.am-hero-stats { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 7px; margin-top: 10px; }
.am-stat { display: inline-flex; align-items: baseline; gap: 3px; padding: 3px 8px; border-radius: 8px; background: var(--am-soft); color: var(--am-muted); font-size: 11px; white-space: nowrap; }
.am-stat b { font-size: 12px; font-weight: 680; color: var(--am-text); font-variant-numeric: tabular-nums; }
.am-stat.thought b { color: color-mix(in srgb, var(--am-violet) 82%, var(--am-text)); }
.am-stat.command b { color: color-mix(in srgb, var(--am-blue) 82%, var(--am-text)); }
.am-stat.result b { color: color-mix(in srgb, #0b8f6c 84%, var(--am-text)); }
.am-stat.error b { color: var(--am-red); }
.am-stat em { font-style: normal; font-size: 10.5px; color: var(--am-amber); }
.am-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 9px; padding: 9px 14px; border-bottom: 1px solid var(--am-border); flex: 0 0 auto; background: var(--am-softer); flex-wrap: wrap; }
.am-seg-kind .am-seg-btn { padding-left: 11px; padding-right: 11px; flex: 0 0 auto; }
.am-toolbar-right { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1 1 260px; justify-content: flex-end; }
.am-search { position: relative; display: flex; align-items: center; flex: 1 1 170px; max-width: 260px; min-width: 120px; height: 29px; border: 1px solid var(--am-border); border-radius: 9px; background: var(--am-softer); transition: border-color .15s; }
.am-search:focus-within { border-color: color-mix(in srgb, var(--am-violet) 50%, var(--am-border)); }
.am-search-icon { position: absolute; left: 8px; font-size: 15px; line-height: 1; color: var(--am-faint); pointer-events: none; top: 3px; }
.am-search input { width: 100%; height: 100%; border: 0; outline: 0; background: transparent; padding: 0 25px 0 25px; font-size: 11.5px; color: var(--am-text); appearance: none; }
.am-search input::placeholder { color: var(--am-faint); }
.am-search input::-webkit-search-cancel-button { display: none; }
.am-search-clear { position: absolute; right: 5px; width: 20px; height: 20px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--am-faint); font-size: 15px; line-height: 1; padding: 0; }
.am-search-clear:hover { background: var(--am-hover); color: var(--am-text); }
.am-select-wrap { display: inline-flex; align-items: center; gap: 5px; height: 29px; border: 1px solid var(--am-border); border-radius: 9px; padding: 0 5px 0 8px; background: var(--am-softer); flex: 0 0 auto; }
.am-select-label { font-size: 10.5px; color: var(--am-faint); }
.am-select-wrap select { border: 0; outline: 0; background: transparent; font-size: 11.5px; color: var(--am-muted); padding: 0 2px 0 0; max-width: 118px; cursor: pointer; }
.am-feed-wrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
.am-feed { flex: 1; min-height: 0; overflow-y: auto; padding: 13px 14px 16px; display: flex; flex-direction: column; gap: 8px; scroll-behavior: smooth; scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--am-text) 18%, transparent) transparent; background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--am-text) 1%, transparent)); }
.am-feed-loading, .am-feed-empty { flex: 1; min-height: 200px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--am-faint); font-size: 12px; text-align: center; padding: 20px; }
.am-feed-loading { flex-direction: row; }
.am-feed-empty strong { color: var(--am-muted); font-size: 13px; font-weight: 600; }
.am-feed-empty-icon { width: 38px; height: 38px; border-radius: 13px; display: grid; place-items: center; background: var(--am-soft); border: 1px solid var(--am-border); color: var(--am-faint); font-size: 21px; margin-bottom: 2px; }
.am-feed-boundary { margin: 2px auto 0; padding: 6px 12px; border-radius: 9px; background: var(--am-soft); color: var(--am-faint); font-size: 10.8px; text-align: center; border: 1px dashed var(--am-border); }
.am-feed::-webkit-scrollbar, .am-sessions::-webkit-scrollbar { width: 8px; height: 8px; }
.am-feed::-webkit-scrollbar-thumb, .am-sessions::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--am-text) 16%, transparent); border-radius: 8px; border: 2px solid transparent; background-clip: content-box; }
.am-feed::-webkit-scrollbar-thumb:hover, .am-sessions::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--am-text) 27%, transparent); background-clip: content-box; border: 2px solid transparent; }
.am-event { display: flex; gap: 10px; padding: 10px 11px 10px 10px; border: 1px solid var(--am-border); border-left: 3px solid var(--am-border-strong); border-radius: 12px; background: var(--am-softer); transition: border-color .15s, background .15s, box-shadow .15s; }
.am-event:hover { border-color: var(--am-border-strong); background: color-mix(in srgb, var(--am-text) 3.8%, transparent); }
.am-event.is-expanded { background: color-mix(in srgb, var(--am-text) 3.6%, transparent); }
.am-ev-thought { border-left-color: color-mix(in srgb, var(--am-violet) 65%, var(--am-border)); background: color-mix(in srgb, var(--am-violet) 3.5%, var(--am-softer)); }
.am-ev-command { border-left-color: color-mix(in srgb, var(--am-blue) 62%, var(--am-border)); background: color-mix(in srgb, var(--am-blue) 3%, var(--am-softer)); }
.am-ev-result { border-left-color: color-mix(in srgb, var(--am-green) 70%, var(--am-border)); background: color-mix(in srgb, var(--am-green) 3.8%, var(--am-softer)); }
.am-ev-message { border-left-color: color-mix(in srgb, var(--am-amber) 56%, var(--am-border)); }
.am-ev-user { border-left-color: color-mix(in srgb, var(--am-text) 26%, var(--am-border)); }
.am-event.has-error { border-color: color-mix(in srgb, var(--am-red) 28%, var(--am-border)); border-left-color: var(--am-red); }
.am-event-rail { flex: 0 0 auto; }
.am-event-icon { width: 24px; height: 24px; border-radius: 8px; display: grid; place-items: center; font-size: 11px; font-weight: 650; line-height: 1; color: var(--am-muted); background: var(--am-soft); border: 1px solid var(--am-border); }
.am-ev-thought .am-event-icon { color: color-mix(in srgb, var(--am-violet) 86%, var(--am-text)); background: color-mix(in srgb, var(--am-violet) 12%, transparent); border-color: color-mix(in srgb, var(--am-violet) 20%, transparent); }
.am-ev-command .am-event-icon { color: color-mix(in srgb, var(--am-blue) 86%, var(--am-text)); background: color-mix(in srgb, var(--am-blue) 11%, transparent); border-color: color-mix(in srgb, var(--am-blue) 20%, transparent); }
.am-ev-result .am-event-icon { color: color-mix(in srgb, #0b8f6c 88%, var(--am-text)); background: color-mix(in srgb, var(--am-green) 13%, transparent); border-color: color-mix(in srgb, var(--am-green) 22%, transparent); }
.am-ev-message .am-event-icon { color: color-mix(in srgb, #b86e02 82%, var(--am-text)); background: color-mix(in srgb, var(--am-amber) 11%, transparent); border-color: color-mix(in srgb, var(--am-amber) 20%, transparent); }
.am-event-main { flex: 1; min-width: 0; }
.am-event-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }
.am-event-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; min-width: 0; }
.am-event-kind { font-size: 12px; font-weight: 660; letter-spacing: .01em; color: var(--am-text); }
.am-ev-thought .am-event-kind { color: color-mix(in srgb, var(--am-violet) 82%, var(--am-text)); }
.am-ev-command .am-event-kind { color: color-mix(in srgb, var(--am-blue) 82%, var(--am-text)); }
.am-ev-result .am-event-kind { color: color-mix(in srgb, #0b8f6c 84%, var(--am-text)); }
.am-ev-message .am-event-kind { color: color-mix(in srgb, #b86e02 82%, var(--am-text)); }
.am-event-time { font-size: 10.5px; color: var(--am-faint); font-variant-numeric: tabular-nums; white-space: nowrap; flex: 0 0 auto; }
.am-tool { display: inline-flex; align-items: center; height: 19px; padding: 0 6px; border-radius: 5px; font-family: var(--am-mono); font-size: 10.3px; color: var(--am-muted); background: var(--am-soft); border: 1px solid var(--am-border); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.am-dim { font-size: 10.5px; color: var(--am-faint); font-weight: 400; }
.am-exit { font-family: var(--am-mono); font-size: 10px; color: var(--am-red); background: color-mix(in srgb, var(--am-red) 8%, transparent); padding: 1px 5px; border-radius: 5px; }
.am-text { margin-top: 3px; font-size: 12.7px; line-height: 1.68; color: var(--am-text); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.am-thought-text { color: color-mix(in srgb, var(--am-text) 90%, var(--am-violet)); font-size: 12.6px; }
.am-result-text { font-size: 13px; line-height: 1.72; }
.am-redacted { display: flex; gap: 9px; align-items: flex-start; margin-top: 5px; padding: 9px 10px; border-radius: 9px; background: color-mix(in srgb, var(--am-amber) 6%, transparent); border: 1px dashed color-mix(in srgb, var(--am-amber) 30%, var(--am-border)); }
.am-redacted-mark { width: 22px; height: 22px; flex: 0 0 auto; display: grid; place-items: center; border-radius: 7px; background: color-mix(in srgb, var(--am-amber) 15%, transparent); color: color-mix(in srgb, #b86e02 84%, var(--am-text)); font-weight: 700; font-size: 15px; margin-top: 1px; }
.am-redacted strong { display: block; font-size: 12px; font-weight: 620; color: var(--am-text); }
.am-redacted p { margin: 2px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--am-muted); }
.am-code { margin: 6px 0 0; padding: 9px 10px; border-radius: 9px; background: color-mix(in srgb, var(--am-text) 5.5%, transparent); border: 1px solid var(--am-border); font-family: var(--am-mono); font-size: 11.2px; line-height: 1.65; color: var(--am-text); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; max-width: 100%; tab-size: 2; }
.am-code.is-error { border-color: color-mix(in srgb, var(--am-red) 28%, var(--am-border)); }
.am-code code { font-family: inherit; background: transparent; padding: 0; }
.am-inline-files { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
.am-output-block { margin-top: 7px; }
.am-output-label { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; font-weight: 600; color: var(--am-muted); margin-bottom: -2px; }
.am-code.am-output { margin-top: 4px; font-size: 10.8px; line-height: 1.6; color: var(--am-muted); background: color-mix(in srgb, var(--am-text) 4%, transparent); max-height: none; }
.am-code.am-detail-code { max-height: 360px; overflow: auto; }
.am-pending { display: inline-flex; align-items: center; gap: 6px; margin-top: 7px; font-size: 11px; color: var(--am-faint); }
.am-event-actions { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.am-more { display: inline-flex; align-items: center; gap: 3px; padding: 2px 5px 2px 1px; border: 0; background: transparent; border-radius: 6px; font-size: 11px; font-weight: 550; color: color-mix(in srgb, var(--am-violet) 74%, var(--am-text)); }
.am-more:hover { background: color-mix(in srgb, var(--am-violet) 8%, transparent); }
.am-caret { display: inline-block; font-size: 10px; line-height: 1; transition: transform .15s; transform-origin: 50% 50%; }
.am-caret.is-open { transform: rotate(90deg); }
.am-footnote { margin-top: 7px; padding: 6px 8px; border-radius: 7px; background: var(--am-soft); font-size: 10.8px; color: var(--am-faint); line-height: 1.55; }
.am-jump { position: absolute; right: 16px; bottom: 12px; height: 28px; padding: 0 11px; border-radius: 14px; border: 1px solid var(--am-border-strong); background: color-mix(in srgb, light-dark(#ffffff, #252528) 90%, var(--am-violet) 5%); color: var(--am-text); font-size: 11px; font-weight: 550; box-shadow: 0 4px 14px rgba(0, 0, 0, .13); }
.am-empty { flex: 1; min-height: 330px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 30px 24px; }
.am-empty-art { display: flex; gap: 7px; margin-bottom: 14px; }
.am-empty-art span { width: 34px; height: 34px; border-radius: 11px; display: grid; place-items: center; font-size: 13px; font-weight: 650; background: var(--am-soft); border: 1px solid var(--am-border); color: var(--am-muted); }
.am-empty-art span:nth-child(1) { color: color-mix(in srgb, var(--am-violet) 82%, var(--am-text)); background: color-mix(in srgb, var(--am-violet) 9%, transparent); }
.am-empty-art span:nth-child(2) { color: color-mix(in srgb, var(--am-blue) 82%, var(--am-text)); background: color-mix(in srgb, var(--am-blue) 9%, transparent); }
.am-empty-art span:nth-child(3) { color: color-mix(in srgb, #0b8f6c 84%, var(--am-text)); background: color-mix(in srgb, var(--am-green) 9%, transparent); }
.am-empty h3 { margin: 0; font-size: 15px; font-weight: 650; }
.am-empty p { margin: 6px 0 0; max-width: 480px; font-size: 12px; line-height: 1.7; color: var(--am-muted); }
.am-empty-hints { margin-top: 14px; display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--am-faint); }
.am-empty-hints strong { color: var(--am-muted); font-weight: 600; }
.am-foot-note { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 18px; margin-top: 10px; padding: 0 2px; font-size: 10.8px; line-height: 1.6; color: var(--am-faint); }
@keyframes amSpin { to { transform: rotate(360deg); } }
@keyframes amPulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, currentColor 42%, transparent); }
  70% { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
@keyframes amShimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }
@media (max-width: 940px) {
  .am-root { padding: 12px 12px 22px; }
  .am-body { grid-template-columns: minmax(0, 1fr); height: auto; min-height: 0; gap: 10px; }
  .am-sidebar { max-height: 255px; }
  .am-sessions { flex-direction: row; overflow-x: auto; overflow-y: hidden; padding: 2px 10px 10px; gap: 6px; }
  .am-session { min-width: 205px; width: 205px; flex: 0 0 auto; }
  .am-session.is-active::before { top: auto; bottom: -1px; left: 14px; right: 14px; width: auto; height: 3px; border-radius: 3px 3px 0 0; }
  .am-side-foot { display: none; }
  .am-main { height: min(72dvh, 720px); min-height: 500px; }
  .am-apps-note { flex-basis: 100%; justify-content: flex-end; margin-left: 0; }
}
@media (max-width: 620px) {
  .am-head { flex-direction: column; gap: 8px; }
  .am-head-actions { width: 100%; justify-content: flex-end; }
  .am-app { min-width: 140px; }
  .am-apps-note { justify-content: flex-start; white-space: normal; }
  .am-title { font-size: 17px; }
  .am-session-hero { padding: 12px 12px 10px; }
  .am-toolbar { padding: 8px 10px; }
  .am-toolbar-right { justify-content: flex-start; }
  .am-search { max-width: none; }
  .am-feed { padding: 10px 9px 14px; }
  .am-event { padding: 9px 8px; gap: 7px; }
  .am-event-icon { width: 22px; height: 22px; font-size: 10px; }
  .am-code { font-size: 10.5px; padding: 8px; }
  .am-foot-note { flex-direction: column; }
}
@media (prefers-reduced-motion: reduce) {
  .am-dot.working, .am-dot.waiting, .am-dot.running, .am-spinner, .am-skeleton { animation: none; }
  .am-feed { scroll-behavior: auto; }
  .am-caret { transition: none; }
}
`

exports.name = 'dsh-agent-mirror-client'
exports.inject = ['slots']
exports.apply = function apply(ctx) {
  ctx.inject(['slots'], scope => {
    scope.slots.inject('conversation.view', () => scope.slots.register({
      name: 'conversation.view',
      id: 'agent-mirror',
      order: 88,
      label: () => '外脑观测',
      inject: () => ({}),
    }, AgentMirrorPanel))
  })
}
exports.AgentMirrorPanel = AgentMirrorPanel
exports._internals = { keyOf, shortTime, relativeTime, clip }
