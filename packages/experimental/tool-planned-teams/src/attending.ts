/**
 * What happens to an agent of the plan from its creation to its end: it gets the tools of its role, is sent back to a
 * task it left open, keeps its place while a command of its own runs, and gets the words of its task again when its
 * conversation was shortened.
 * @module
 */

// Type-only: the `compaction/end` entry of the Session event map.
import type {} from '@deepseek-ai/dsh-compaction'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'

import type { Briefs } from './briefs.ts'
import type { Colony } from './colony.ts'
import { messageOf, textOf } from './colony.ts'
import type { Commands } from './commands.ts'
import type { Failures } from './outage.ts'
import type { Pieces } from './pieces.ts'
import { isOver, isShare, isWaiting } from './seats.ts'
import type { Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Starts } from './starts.ts'
import { COMMAND_RUNS_TEXT, GO_ON_TEXT, MODEL_BACK_TEXT, nudgeTakeOnText, nudgeText, wordsAgainText } from './texts.ts'
import type { Stopped } from './texts.ts'
import type { ToolRole } from './tools.ts'

/** What {@link attendAgents} goes through. */
export interface AttendingParts {
  readonly briefs: Briefs
  readonly starts: Starts
  readonly pieces: Pieces
  /** The commands agents started that go on. */
  readonly commands: Commands
  /**
   * The agents that only wait for others, were asked about a command of theirs that goes on, and keep their place for
   * it, the longest first. Calling the function ends the turn of the agent, and with it the command.
   */
  readonly keeping: Map<SessionId, () => void>
  /** Registers the tools of a role. */
  readonly giveTools: (scope: Colony['ctx'], role: ToolRole) => void
  /** Judges at work. */
  readonly judges: { has(id: SessionId): boolean }
  /** Planners called back. */
  readonly planners: { has(id: SessionId): boolean }
}

/** A message of the plugin to an agent whose turn is not over. */
function notice(text: string, summary: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'planned-teams', form: 'notice', summary } })
}

/**
 * Follow every agent of the plan.
 * @param colony - the shared state.
 * @param parts - what it goes through.
 */
export function attendAgents(colony: Colony, parts: AttendingParts): void {
  const { ctx, settings, note, outages, tell } = colony
  const { briefs, starts, pieces, commands, keeping, giveTools, judges, planners } = parts
  /** Agents that were asked about a command that has not ended since. */
  const asked = new Set<SessionId>()

  /** Whose tools an agent has. An agent this plugin did not start, such as a copy an agent made of itself, has none. */
  const roleOf = (id: SessionId, first: boolean): ToolRole | undefined => {
    if (first || planners.has(id)) return 'planner'
    return colony.seats.get(id) ?? (judges.has(id) ? 'judge' : undefined)
  }

  ctx.on('agent/created', ({ agent }) => {
    if (settings.withhold.length > 0) agent.ctx.tools.restrict({ deny: [...settings.withhold] })
    const first = agent.session.header.origin !== 'subagent'
    // With a plan to continue, the first agent writes none: it gets nothing from this plugin.
    if (first && settings.continuePlan) return
    const seat = colony.seats.get(agent.id)
    const role = roleOf(agent.id, first)
    if (role === undefined) return
    const scope = createScope(ctx, agent)
    giveTools(scope.ctx, role)
    if (seat !== undefined) {
      seat.agent = agent
      void colony.goals.mark(seat, { kind: 'open' })
    }
    agent.ctx.effect(() => async () => {
      if (seat?.agent === agent) seat.agent = undefined
      await scope.dispose()
    }, `${PLUGIN}.agent`)
  })

  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    const seat = colony.seats.get(agent.id)
    if (seat === undefined) return
    const isOpen = (): boolean => !signal.aborted && seat.state === 'working'
    // An agent that is put away loses the commands it started: its turn stays open until they have ended. It is asked
    // now and then about one that goes on, because a server never ends and nothing else brings the agent back.
    if (isOpen() && commands.running(agent.id)) {
      const left = new AbortController()
      if (asked.has(agent.id) && isWaiting(seat)) keeping.set(agent.id, () => { left.abort() })
      const isTold = await commands.settled(agent.id, AbortSignal.any([signal, left.signal, AbortSignal.timeout(settings.commandCheckMs)]))
      keeping.delete(agent.id)
      if (isTold || left.signal.aborted) return
      if (isOpen() && commands.running(agent.id)) {
        asked.add(agent.id)
        agent.steer(notice(COMMAND_RUNS_TEXT, 'a command goes on'))
        return
      }
    }
    asked.delete(agent.id)
    if (!isOpen() || isWaiting(seat) || seat.nudges >= settings.idleNudges) return
    seat.nudges += 1
    const isLooking = seat.request !== undefined && seat.giver === undefined && seat.team === undefined
    agent.steer(notice(isLooking ? nudgeTakeOnText(settings.tools.takeOn) : nudgeText(settings.tools.handover), 'task still open'))
  })

  /** An agent whose turn is over, with its task open and nothing to come for it, has stopped. */
  const ended = (seat: Seat, why: () => Stopped): void => {
    if (seat.state === 'working' && !isWaiting(seat) && !outages.isPausing(seat.id)) starts.stop(seat, why())
  }

  /** An agent whose model could not be asked keeps its task: it is asked to go on after a pause. */
  const askAgain = (seat: Seat, { times, message }: Failures): void => {
    const current = colony.run
    if (current === undefined) return
    note(seat, 'Its model could not be asked', `${message}\n\nThat is ${times} in a row. It is asked again after a pause.`)
    outages.pause(seat.id, times, current.over).then(() => {
      tell(seat, times === 1 ? MODEL_BACK_TEXT : GO_ON_TEXT)
    }, () => {
      // The work on the plan has ended, or a message brought the agent back before and its model answered.
    })
  }

  ctx.on('agent/status', ({ agent, status }) => {
    const seat = colony.seats.get(agent.id)
    if (seat === undefined) return
    if (status !== 'running') {
      const failures = outages.of(agent.id)
      if (failures !== undefined && seat.state === 'working') {
        // A message came during the pause. The end of the pause brings the agent back.
        if (outages.isPausing(agent.id)) return
        if (failures.canPass && failures.times <= settings.outage.times) askAgain(seat, failures)
        else ended(seat, () => ({ reason: `Its model could not be asked: ${failures.message}` }))
        return
      }
      ended(seat, () => {
        let last = ''
        for (const message of agent.session.deriveMessages()) {
          if (message.role !== 'assistant') continue
          const text = textOf(message.content).trim()
          if (text.length > 0) last = text
        }
        return { wrote: last }
      })
      return
    }
    // A message brought a stopped agent back to its task.
    if (seat.state !== 'stopped') return
    seat.state = 'working'
    seat.nudges = 0
    void colony.goals.mark(seat, { kind: 'resume' })
    const current = colony.run
    /* v8 ignore next -- the end of the work on a plan leaves no place stopped */
    if (current === undefined) return
    for (const listener of colony.onBack) listener(current, seat)
  })
  colony.onUndelivered.push((seat) => { if (seat.agent?.status !== 'running') ended(seat, () => ({ reason: 'A message to it could not be delivered.' })) })

  /** Give an agent whose conversation was shortened the words of its task again, and have its giver look at it. */
  const shortened = async (seat: Seat): Promise<void> => {
    const current = colony.run
    if (current === undefined || isOver(seat)) return
    const { asked, askedPictures, words } = await briefs.shared(current, seat)
    const given = await briefs.pictures()
    seat.agent?.inject(notice(wordsAgainText({
      asked, askedPictures, given, since: words, task: seat.task, pictures: seat.pictures, expected: seat.expected, shares: isShare(seat),
    }), 'the words of the task'))
    // While a judge has its hand-over there is nothing to decide: its giver looks at it when that leaves something open.
    await seat.judged?.promise
    pieces.shortened(seat)
  }

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'compaction/end' || event.data.error !== undefined) return
    const seat = colony.seats.get(session.id)
    if (seat === undefined) return
    // Afterwards: a Session takes no message while it announces one of its events.
    void Promise.resolve().then(() => shortened(seat)).catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: ${seat.name} was not given the words of its task again: ${messageOf(error)}`)
    })
  })
}
