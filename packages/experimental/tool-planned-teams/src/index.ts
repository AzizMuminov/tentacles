/**
 * Teams that hire teams.
 *
 * The agent nobody hired is the first planner. It writes what everybody has to know and hires the first team. Before a
 * team starts, a fresh agent is asked what is in it, as in a folder. A file is made by
 * one agent; for a goal of several things a manager hires, and each of those teams begins with the same question.
 *
 * Every team has a JSON file with its goal and its state: planning, working, judging or done. The program alone writes
 * it, everybody can read it, and an agent is told again how its team stands each time it wakes. Whoever hired a team
 * opens its result and takes it or says what is missing. Fresh planners look at the results of the upper levels as well,
 * and add what a result showed to the rules of the job: words for everybody or for a role, and checks that run on every
 * result handed in.
 *
 * The first planner's turn is held open until no team is left at work, so a process that ends with it ends then.
 * @module
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'planned-teams': { kind: 'planned-teams' } & ContextFormed
  }
}
import { createScope } from '@deepseek-ai/dsh-scope'
import { ROOT_AGENT_NAME } from '@deepseek-ai/dsh-subagent'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
// Type-only: the `workingDirectory` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-working-directory'

import { isPicture, openColony } from './colony.ts'
import type { Colony } from './colony.ts'
import { PlannedTeamsError } from './error.ts'
import type { Order } from './outside.ts'
import { watchOutside } from './outside.ts'
import { Config, PLUGIN, resolve } from './settings.ts'
import { hirerOf } from './teams.ts'
import { ASKER_TEXT, everyoneText, firstCallText, MANAGER_TEXT, nobodyHiredText, notJudgedText, plannerText, rootUnreadText } from './texts.ts'
import { createTools } from './tools.ts'

export { Config }

/** Cordis plugin name. */
export const name = PLUGIN

/** Services the plugin works through. */
export const inject = ['tools', 'subagents', 'workingDirectory', 'shell', 'systemPrompt']

const textOf = (content: readonly ContentBlock[]): string => content.map(block => block.type === 'text' ? block.text : '').join('\n').trim()

/** What the user wrote in some messages, without what programs added to them. */
function askedIn(messages: readonly UserMessage[]): string {
  return messages.filter(message => message.source.kind === 'user').map(message => textOf(message.content)).join('\n\n').trim()
}

/** The last text an agent wrote. */
function lastWordsOf(agent: Agent): string {
  let words = ''
  for (const message of agent.session.deriveMessages()) {
    if (message.role === 'assistant') words = textOf(message.content) || words
  }
  return words
}

const notice = (text: string, summary: string): UserMessage => createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: 'planned-teams', form: 'notice', summary },
})

/**
 * Register the colony's tools and follow its agents.
 * @param ctx - context owning every registration.
 * @param config - the plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolve(config)
  const life = new AbortController()
  let colony: Colony | undefined
  let root: Agent | undefined
  /** Absolute paths of the pictures the user gave. */
  let pictures: readonly string[] = []
  let rootNudges = 0

  const isFirst = (agent: Agent): boolean => agent.session.header.origin !== 'subagent'

  const running = (): Colony => {
    if (colony === undefined) throw new PlannedTeamsError('Nothing was asked for yet, so nobody can be hired.', 'TEAM_NONE')
    return colony
  }

  const requireProvider = (): void => {
    const provider = ctx.subagents.getProvider(settings.provider)
    if (provider === undefined) throw new PlannedTeamsError(`subagent provider "${settings.provider}" is not registered`, 'TEAM_PROVIDER_UNAVAILABLE')
    const unsupported = (what: string): PlannedTeamsError => new PlannedTeamsError(`subagent provider "${settings.provider}" ${what}`, 'TEAM_PROVIDER_UNSUPPORTED')
    if (!provider.capabilities.agentPreset) throw unsupported('does not support agent preset selection')
    if (!provider.capabilities.depthLimit) throw unsupported('cannot enforce the delegation depth limit')
    if (!provider.capabilities.outputSchema) throw unsupported('does not support structured output, which the question is answered through')
    if (provider.inheritsParentContext) throw unsupported('inherits parent context; hired agents start fresh')
    const isPinned = [settings.planner, settings.asker, settings.manager, settings.worker].some(role => role.route !== undefined)
    if (isPinned && !provider.capabilities.agentOptions) throw unsupported('does not support model selection for a child')
  }

  /** Open the colony for the first thing the user asks for. */
  const open = async (agent: Agent, task: string): Promise<Colony> => {
    requireProvider()
    const { pictures: folder } = settings
    if (folder !== undefined) pictures = (await readdir(folder)).filter(isPicture).sort().map(file => join(folder, file))
    root = agent
    colony = openColony(ctx, settings, { root: agent, task, pictures, workdir: ctx.workingDirectory.get(agent.session), life: life.signal })
    return colony
  }

  ctx.on('agent/created', ({ agent }) => {
    if (settings.withhold.length > 0) agent.ctx.tools.restrict({ deny: settings.withhold })
    const team = colony?.teamOf(agent.id)
    let persona: () => string
    let tools: ToolDefinition[] = []
    let isAsker = false
    if (isFirst(agent) || colony?.seatOf(agent.id) !== undefined) {
      persona = () => plannerText(settings)
      // The first agent of a continued run takes no step, so it needs no tool.
      if (!isFirst(agent) || !settings.continueRun) tools = createTools(settings, running, 'planner')
    } else if (team !== undefined) {
      team.agent = agent
      persona = () => team.role === 'manager' ? `${everyoneText(settings)}\n\n${MANAGER_TEXT}` : everyoneText(settings)
      tools = createTools(settings, running, team)
    } else if (colony?.isAsker(agent.id) === true) {
      isAsker = true
      persona = () => ASKER_TEXT
      // It answers from what it is given; the tool for its answer is its own and stays.
      agent.ctx.tools.restrict({ allow: [] })
    } else {
      // An agent this plugin did not start, such as a copy an agent made of itself, gets nothing from it.
      return
    }
    const scope = createScope(ctx, agent)
    scope.ctx.systemPrompt.section({
      name: PERSONA_PREFIX_SECTION,
      order: scope.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
      text: persona,
      complete: isAsker,
    })
    if (isAsker) scope.ctx.systemPrompt.suppressRuntimeContext()
    for (const tool of tools) scope.ctx.tools.register(tool)
    agent.ctx.effect(() => async () => { await scope.dispose() }, `${name}.agent`)
  })

  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next): Promise<PreStepDecision> => {
    const team = colony?.teamOf(agent.id)
    if (team !== undefined) {
      await colony?.goOn(team, signal)
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted) return decision
      const text = colony?.noticeFor(team, step)
      return text === undefined ? decision : { ...decision, messages: [...decision.messages, notice(text, `where ${team.name} stands`)] }
    }
    if (!isFirst(agent) || (root !== undefined && agent !== root)) return next()
    const task = askedIn(messages)
    if (colony !== undefined || task.length === 0) return next()
    if (settings.continueRun) {
      // The work goes on from the files: its first planner is long done, so no model is asked for it.
      const taken = await open(agent, task)
      await taken.takeUp()
      await taken.whenOver(signal)
      return { kind: 'reject' }
    }
    await open(agent, task)
    const decision = await next()
    if (decision.kind === 'reject') return decision
    return { ...decision, messages: [...decision.messages, notice(firstCallText(settings, pictures), 'how a colony begins')] }
  })

  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (colony === undefined) return
    const team = colony.teamOf(agent.id)
    if (team !== undefined) {
      const text = colony.nudgeFor(team)
      if (text !== undefined) agent.steer(notice(text, 'something is left to do'))
      return
    }
    const seat = colony.seatOf(agent.id)
    if (seat !== undefined) {
      if (seat.call.kind !== 'look' || !seat.isOpen() || seat.nudges >= settings.idleNudges) return
      seat.nudges += 1
      agent.steer(notice(notJudgedText(settings, seat.call.team), 'a result still waits'))
      return
    }
    if (agent !== root) return
    if (!colony.hasTeams) {
      if (rootNudges >= settings.idleNudges) return
      rootNudges += 1
      agent.steer(notice(nobodyHiredText(settings), 'nobody is hired yet'))
      return
    }
    await colony.refreshRules()
    await colony.whenOver(signal)
  })

  ctx.on('agent/status', ({ agent, status }) => {
    const team = colony?.teamOf(agent.id)
    if (team === undefined) return
    if (status === 'running') colony?.woke(team)
    else colony?.rested(team, lastWordsOf(agent))
  })

  // The first planner reads nothing while the colony works, and a message to it would be lost.
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name !== settings.messageTool || colony === undefined || exec.agent === undefined) return next()
    const { arguments: args } = exec
    if (typeof args !== 'object' || args === null || (args as Record<string, unknown>)['agent'] !== ROOT_AGENT_NAME) return next()
    const team = colony.teamOf(exec.agent.id)
    throw new PlannedTeamsError(rootUnreadText(ROOT_AGENT_NAME, team === undefined ? undefined : hirerOf(team)), 'TEAM_ROOT_UNREAD')
  })

  const carryOut = async (order: Order): Promise<void> => {
    const current = running()
    switch (order.kind) {
      case 'say':
        await current.say(order.to, order.text)
        break
      case 'change':
        current.change('user', order.team, order.change)
        break
      case 'hire':
        await current.hireForUser(order.goal, order.under)
        break
    }
    // Whoever sent it may read the files as soon as it counts as carried out.
    await current.saved()
  }

  ctx.effect(() => {
    const { messagesDir } = settings
    const watching = messagesDir === undefined
      ? Promise.resolve()
      : watchOutside({
        dir: messagesDir,
        pollMs: settings.messagesPollMs,
        signal: life.signal,
        carryOut,
        warn: (what, error) => { ctx.logger.warn(`${name}: ${what}: ${error instanceof Error ? error.message : String(error)}`) },
      })
    return async () => {
      life.abort(/* plain-error: unload reason of the plugin's own signal; nothing reads it. */ new Error(`${name} was unloaded`))
      await watching
      await colony?.written()
    }
  }, `${name}.life`)
}
