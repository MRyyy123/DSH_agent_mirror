/**
 * DSH host half of Agent Mirror: a read-only watcher for the local ChatGPT
 * (Codex) and Claude Desktop / Claude Code transcripts, two model tools, and
 * two loopback-only JSON routes for the conversation-page panel.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentMirrorStore } from './core/store.js'
import { createToolDefinitions } from './core/tools.js'
import { createRoutes } from './routes.js'

export const name = 'dsh-agent-mirror'
export const inject = ['tools']

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config = {}) {
  const store = new AgentMirrorStore(config)

  ctx.effect(() => {
    store.start()
    return () => store.stop()
  }, 'dsh-agent-mirror: transcript watcher')

  ctx.effect(() => {
    const definitions = createToolDefinitions(store, defineTool)
    const disposers = definitions.map(definition => ctx.tools.register(definition))
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose?.()
        } catch {
          // The registry may already be tearing down with its parent scope.
        }
      }
    }
  }, 'dsh-agent-mirror: read tools')

  // Headless profiles may have no Web server; the collector and tools still run.
  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() => {
      const disposers = createRoutes(store).map(route => webCtx.webServer.register(route))
      return () => {
        for (const dispose of disposers.reverse()) {
          try {
            dispose?.()
          } catch {
            // Already unregistered during server teardown.
          }
        }
      }
    }, 'dsh-agent-mirror: loopback read routes')
  })
}

export { AgentMirrorStore, createToolDefinitions, createRoutes }
