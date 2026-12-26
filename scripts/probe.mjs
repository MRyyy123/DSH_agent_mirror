/**
 * Live diagnostic probe. It reads the real local transcripts (read-only) and
 * prints a compact overview plus a few normalized events from one session.
 *
 *   node scripts/probe.mjs [agent] [eventCount]
 */
import { AgentMirrorStore } from '../lib/core/store.js'
import { formatOverview, formatReadResult } from '../lib/core/tools.js'

const agentArg = process.argv[2]
const agent = agentArg === 'chatgpt' || agentArg === 'claude' ? agentArg : undefined
const count = Math.max(1, Math.min(50, Number(process.argv[3]) || 6))
const store = new AgentMirrorStore({ processDetection: true })
await store.refreshProcesses()
await store.refresh()
const overview = store.overview()
console.log(formatOverview(overview))
console.log('\n' + '─'.repeat(72) + '\n')
const result = await store.read({ agent, limit: count, maxChars: 700 })
console.log(formatReadResult(result, { agent }))
store.stop()
