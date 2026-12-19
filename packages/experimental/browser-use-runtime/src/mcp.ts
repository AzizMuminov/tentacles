/** Session-owned MCP browser processes and provider catalog activation. @module */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import type { McpConnectionStatusHandle } from '@deepseek-ai/dsh-mcp-client'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { Scope } from '@deepseek-ai/dsh-scope'
import { BrowserSessionError, SessionResources } from './index.ts'
import type {} from '@deepseek-ai/dsh-browser-use'
import { ToolContextUnavailableError, ToolRegistryUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Browser launch settings shared by the MCP integrations. */
export interface BrowserMcpLaunchConfig {
  /** Launch a new isolated Chromium browser for each live Session. */
  mode: 'launch'
  /** Whether Chromium runs without a visible window; defaults to true. */
  headless: boolean
  /** Chromium executable; omission uses the upstream server's installation discovery. */
  executablePath?: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
  /**
   * Milliseconds without a browser tool call after which the Session's browser is closed; omission keeps it open
   * until the Session ends. A provider without a tool that closes its browser rejects the setting.
   */
  idleCloseMs?: number
}

/** Attachment to an externally owned Chromium browser. */
export interface BrowserMcpAttachConfig {
  /** Exclusively attach one live Session to the configured browser. */
  mode: 'attach'
  /** HTTP(S) debugging URL or WS(S) browser debugging endpoint. */
  endpoint: string
  /** Per-call timeout override in milliseconds; omission uses the MCP client default. */
  toolCallTimeoutMs?: number
}

/** Fixed launch or attachment choice for one MCP browser provider. */
export type BrowserMcpConfig = BrowserMcpLaunchConfig | BrowserMcpAttachConfig

/** Validate the browser mode before the provider reserves browser use. */
export const BrowserMcpConfig: Schema<BrowserMcpAttachConfig | (Omit<BrowserMcpLaunchConfig, 'headless'> & { headless?: boolean }), BrowserMcpConfig> = Schema.union([
  Schema.object({
    mode: Schema.const('launch').required(),
    headless: Schema.boolean().default(true),
    executablePath: Schema.string().pattern(/\S/u),
    toolCallTimeoutMs: Schema.number().min(1),
    idleCloseMs: Schema.number().min(1),
  }),
  Schema.object({
    mode: Schema.const('attach').required(),
    endpoint: Schema.string().pattern(/^https?:\/\/[^\s/]+|^wss?:\/\/[^\s/]+/u).required(),
    toolCallTimeoutMs: Schema.number().min(1),
  }),
])

/**
 * Reject an invalid debugging endpoint before acquiring provider or browser resources.
 * @param config - schema-validated browser selection.
 */
export function validateBrowserMcpConfig(config: BrowserMcpConfig): void {
  if (config.mode !== 'attach') return
  let endpoint: URL
  try {
    endpoint = new URL(config.endpoint)
  } catch (error) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL', { cause: error })
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) || /\s/u.test(config.endpoint)) {
    throw new Error('browser endpoint must be a valid HTTP(S) or WS(S) URL without whitespace')
  }
}

/** Closing of a launched browser that its Session has stopped using, in the provider's own tool names. */
export interface SessionMcpIdleClose {
  /** Milliseconds without a browser tool call after which the Session's browser is closed. */
  afterMs: number
  /** Server tool, without its namespace, that closes the browser and leaves the server able to start another. */
  closeTool: string
  /** Server tool, without its namespace, that opens a page. */
  openTool: string
}

/** Provider-owned connection options for one live Session. */
export interface SessionMcpOptions {
  /** Provider identity and MCP tool namespace. */
  name: string
  /** Whether another live Session must wait for the attached browser to be released. */
  exclusive: boolean
  /** Executable used to start the installed MCP server. */
  command: string
  /** Arguments passed directly without a shell. */
  args: string[]
  /** Explicit overrides merged into the MCP client's scrubbed child environment. */
  env?: Record<string, string>
  /** Per-call timeout override; omission retains the MCP client default. */
  toolCallTimeoutMs?: number
  /**
   * Close a Session's browser once none of its browser tools has run for the given time. The Session's next
   * browser tool call fails once with `BROWSER_IDLE_CLOSED` unless it is the open tool; later calls start a new
   * browser. Omission keeps each browser open until its Session ends.
   */
  idleClose?: SessionMcpIdleClose
}

/** One Session's browser use as the idle close observes it. */
interface IdleState {
  /** The Session's own browser tool calls that have started and not settled. */
  active: number
  /** Count of the Session's own browser tool calls; a close withdraws when it changed after its timer fired. */
  uses: number
  /** Whether an idle close completed and the Session has not run a browser tool since. */
  closed: boolean
  /** The pending close; undefined while a call runs, after a close, and after the Session closed its browser itself. */
  timer: ReturnType<typeof setTimeout> | undefined
  /** The close under way, awaited when the Session or the provider is disposed. */
  closing: Promise<void> | undefined
  /** Aborted when the Session or the provider is disposed. */
  readonly abort: AbortController
}

/** The id of one call handed to `ctx.tools.execute()`. */
type BatchCallId = Parameters<Context['tools']['execute']>[0]['calls'][number]['id']

interface ClientState {
  status: 'ready' | 'blocked'
  mask?: Scope
  /** The Agent's own MCP client, which records the browser tools it registered; absent while blocked. */
  client?: McpConnectionStatusHandle
}

/** One Agent's browser scope and the MCP client mounted in it. */
interface SessionClient {
  readonly scope: Scope
  readonly client: McpConnectionStatusHandle
}

/**
 * List the entries an Agent's root offers; without a selected root it offers none.
 * Under a PTC root these exclude the browser tools, which programs bind instead.
 * @param ctx - context reading the tool registry.
 * @param agent - viewing Agent.
 * @returns the root's entries for the Agent.
 */
function rootEntries(ctx: Context, agent: Agent): readonly ToolDefinition[] {
  try {
    return ctx.tools.getAll(agent)
  } catch (error: unknown) {
    if (error instanceof ToolRegistryUnavailableError) return []
    throw error
  }
}

/**
 * Await one MCP client during each future Agent's creation.
 * A busy attachment leaves that activation without browser tools; its other turns continue.
 * Calls are serialized per Session; unload closes every server before releasing registration.
 * @param ctx - provider context supplying browser use, Agents, tools, prompt assembly, and working directories.
 * @param options - provider identity, attachment exclusivity, and executable configuration.
 * @throws when the working-directory provider is absent, before browser resources are registered.
 */
export function mountSessionMcp(ctx: Context, options: SessionMcpOptions): void {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) throw new Error(`${options.name}: browser MCP requires a working-directory provider`)
  let resources!: SessionResources<SessionClient>
  const clients = new Map<Agent, ClientState>()
  const toolPrefix = `mcp__${options.name}__`
  const resourceTools = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])
  const idles = new Map<Agent, IdleState>()
  /** The provider's own close calls under way, each with the use count its timer observed. */
  const idleCalls = new Map<BatchCallId, { idle: IdleState; seen: number }>()
  let idleCloses = 0
  let stopping = false
  let refreshingMasks = false

  /** Stop one Session's idle closing and await a close under way. */
  const retireIdle = async (agent: Agent): Promise<void> => {
    const idle = idles.get(agent)
    if (idle === undefined) return
    idles.delete(agent)
    clearTimeout(idle.timer)
    idle.abort.abort(new BrowserSessionError(`${options.name}: Session browser is closing`, 'BROWSER_CLOSED'))
    await idle.closing
  }

  /**
   * Call the provider's close tool for the Agent outside a model step, so no Session event records the call.
   * The close runs in the Session's call queue and withdraws when the Agent used its browser after the timer fired.
   */
  const closeIdle = (agent: Agent, idle: IdleState, config: SessionMcpIdleClose): void => {
    idle.timer = undefined
    const id = brandString<BatchCallId>(`${options.name}-idle-close-${String(++idleCloses)}`)
    /* v8 ignore next 3 -- the batch rejects only for an internal pipeline failure or an unloaded root registry */
    const rejected = (error: unknown): void => {
      ctx.logger.warn(`${options.name}: closing the unused browser of Agent ${agent.id} failed: ${String(error)}`)
    }
    idleCalls.set(id, { idle, seen: idle.uses })
    idle.closing = ctx.agents.withInitiator(agent, () => ctx.tools.execute({
      calls: [{ type: 'tool-call', id, name: `${toolPrefix}${config.closeTool}`, arguments: '{}' }],
      agent,
      signal: idle.abort.signal,
    })).then((batch) => {
      const result = batch.results[0]?.result
      if (idle.closed) ctx.logger.info(`${options.name}: closed the browser of Agent ${agent.id} after ${String(config.afterMs)} ms without use`)
      else if (idleCalls.get(id)?.seen === idle.uses && !idle.abort.signal.aborted) {
        ctx.logger.warn(`${options.name}: closing the unused browser of Agent ${agent.id} failed: ${JSON.stringify(result?.content)}`)
      }
    }, rejected).finally(() => {
      idleCalls.delete(id)
      idle.closing = undefined
    })
  }

  const refreshBlockedMasks = (): void => {
    if (stopping || refreshingMasks) return
    refreshingMasks = true
    try {
      for (const [agent, state] of clients) {
        if (state.status !== 'blocked') continue
        const inherited = rootEntries(ctx, agent).filter(tool => tool.name.startsWith(toolPrefix))
        if (inherited.length === 0) continue
        state.mask ??= createScope(ctx, agent)
        state.mask.ctx.tools.restrict({ deny: inherited.map(tool => tool.name) })
      }
    } finally {
      refreshingMasks = false
    }
  }

  ctx.effect(function* () {
    yield ctx.browserUse.register(brandString<BrowserUseProviderName>(options.name))
    resources = new SessionResources(ctx, {
      label: options.name,
      exclusive: options.exclusive,
      async open(agent, signal) {
        const scope = createScope(ctx, agent)
        let cancellation: Promise<void> | undefined
        const cancel = (): void => { cancellation = scope.dispose() }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          signal.throwIfAborted()
          // A descendant Agent runs only the browser tools its own client registered, never this Session's browser.
          scope.ctx.on('tools/execute', async (exec, next) => {
            if (!exec.name.startsWith(toolPrefix) || exec.agent === agent) return next()
            // A call that resolved no definition runs no browser tool; dispatch fails it as an unknown tool.
            if (exec.definition === undefined) return next()
            const caller = exec.agent
            /* v8 ignore next -- a scope-tagged listener receives only calls that name an Agent */
            const own = caller === undefined ? undefined : clients.get(caller)?.client
            if (own?.registers(exec.definition) === true) return next()
            throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
          })
          // A host per Agent mounts the client in the Agent's scope and reports the tools that client registered.
          const host = new McpClient.McpClientHost(scope.ctx.isolate('mcpClientHost'))
          const client = await host.mount(McpClient.Config({
            transport: 'stdio',
            serverName: options.name,
            command: options.command,
            args: options.args,
            // The server and the browser it starts name their Session, as the Session's shell commands do.
            env: { ...options.env, DSH_SESSION_ID: agent.id },
            cwd: await workingDirectory.ensure(agent, signal),
            ...options.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: options.toolCallTimeoutMs },
            failOnStartupError: true,
            reconnect: { enabled: false },
          })).ready
          signal.throwIfAborted()
          return {
            value: { scope, client },
            close() {
              clients.delete(agent)
              return scope.dispose()
            },
          }
        } catch (error) {
          await (cancellation ?? scope.dispose())
          throw error
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
    })
    yield async () => {
      stopping = true
      await Promise.all([...idles.keys()].map(retireIdle))
      await resources.dispose()
      clients.clear()
    }
  }, `${options.name}.sessions`)
  ctx.on('agent/created', async ({ agent, signal }) => {
    const state: ClientState = { status: resources.available(agent) ? 'ready' : 'blocked' }
    agent.ctx.effect(() => async () => {
      clients.delete(agent)
      await retireIdle(agent)
      await state.mask?.dispose()
    }, `${options.name}.activation`)
    if (state.status === 'blocked') {
      clients.set(agent, state)
      refreshBlockedMasks()
      return
    }
    state.client = (await resources.get(agent, signal)).client
    clients.set(agent, state)
  }, { prepend: true })
  ctx.on('tools/change', refreshBlockedMasks)
  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = resourceTools.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && (exec.arguments as { server?: unknown }).server === options.name
    if (!exec.name.startsWith(toolPrefix) && !ownResource) return next()
    const agent = exec.agent
    if (agent === undefined) throw new ToolContextUnavailableError(`${options.name}: browser tools require a calling Agent`)
    if (clients.get(agent)?.status !== 'ready') {
      throw new BrowserSessionError(`${options.name}: browser tool belongs to another Session`, 'BROWSER_FOREIGN_SESSION')
    }
    const config = options.idleClose
    const own = idleCalls.get(exec.callId)
    // Resource reads start no browser, so they neither delay nor schedule a close.
    const tracked = config === undefined || own !== undefined || ownResource || stopping
      ? undefined
      : idles.get(agent) ?? { active: 0, uses: 0, closed: false, timer: undefined, closing: undefined, abort: new AbortController() }
    if (tracked !== undefined) {
      idles.set(agent, tracked)
      clearTimeout(tracked.timer)
      tracked.timer = undefined
      tracked.active += 1
      tracked.uses += 1
    }
    try {
      return await resources.run(agent, exec.signal, async (_scope, combined) => {
        if (own !== undefined && own.seen !== own.idle.uses) {
          throw new BrowserSessionError(`${options.name}: the Session used its browser before the idle close ran`, 'BROWSER_IDLE_CLOSED')
        }
        if (tracked?.closed === true && config !== undefined) {
          tracked.closed = false
          if (exec.name !== `${toolPrefix}${config.openTool}`) {
            throw new BrowserSessionError(
              `${options.name}: the browser was closed after ${String(Math.round(config.afterMs / 1000))} seconds without use, and its page is gone. Open the page again with ${toolPrefix}${config.openTool}.`,
              'BROWSER_IDLE_CLOSED',
            )
          }
        }
        const original = exec.signal
        exec.signal = combined
        try {
          const result = await next()
          if (own !== undefined && !result.isError) own.idle.closed = true
          return result
        } finally {
          exec.signal = original
        }
      })
    } finally {
      if (tracked !== undefined && config !== undefined) {
        tracked.active -= 1
        // After its own close the Session has no browser to close.
        if (tracked.active === 0 && exec.name !== `${toolPrefix}${config.closeTool}` && idles.get(agent) === tracked) {
          tracked.timer = setTimeout(() => { closeIdle(agent, tracked, config) }, config.afterMs)
          tracked.timer.unref()
        }
      }
    }
  })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    if (agent === undefined || clients.get(agent)?.status === 'ready') return assembly
    return { ...assembly, sections: assembly.sections.filter(section => section.name !== `mcp:${options.name}`) }
  })
}
