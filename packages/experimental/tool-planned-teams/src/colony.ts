/**
 * What the parts of the plugin share: the settings, the places, the plan being worked on, and the ways to write into
 * the plan folder and to reach an agent.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError } from '@deepseek-ai/dsh-subagent'

import { createGoalRecords } from './goals.ts'
import type { GoalRecords } from './goals.ts'
import { createLanes } from './lanes.ts'
import { createOutages } from './outage.ts'
import type { Outages } from './outage.ts'
import { createStartLine } from './places.ts'
import type { Rank, StartLine } from './places.ts'
import { goalKey } from './plan.ts'
import type { Plan } from './plan.ts'
import type { PostBook } from './posts.ts'
import { createRecords } from './records.ts'
import type { Records } from './records.ts'
import type { StoredRequest } from './requests.ts'
import { aboveOf, atWorkFor, hasBegun, heldFor, isAtWork, isOver, recordFile, requestsFor } from './seats.ts'
import type { Before, Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Settings } from './settings.ts'
import type { GoalStuck, ListEnd } from './texts.ts'
import type { Whole } from './whole.ts'

/** The request of the subagent runtime's host-authored message route. */
type PromptRequest = Parameters<Context['subagents']['prompt']>[0]

/** Where the goal list of one plan team stands. */
export interface TeamRun {
  readonly id: string
  /** Index of the goal that is at work or next to start. */
  next: number
  /** The manager at work on that goal. */
  seat: Seat | undefined
  /** Managers that goal has had. */
  attempts: number
  /** Why the last manager of that goal stopped; empty while none has. */
  lastStop: string
  ended: boolean
  /** Why the list ended before its last goal. */
  stopped: string | undefined
  /**
   * Number of the newest request when the user stopped it; undefined for one they did not stop. A planner that is called
   * back does not open its goal list again, and only a newer request carries its thing on.
   */
  closed: number | undefined
}

/**
 * The state of a goal list that nobody is at work on.
 * @param id - id of the team.
 * @param next - index of the goal that comes next.
 * @param ended - whether the list is over.
 * @returns the state.
 */
export function teamRun(id: string, next: number, ended: boolean): TeamRun {
  return { id, next, seat: undefined, attempts: 0, lastStop: '', ended, stopped: undefined, closed: undefined }
}

/**
 * Where a goal list goes on.
 * @param current - the plan being worked on.
 * @param team - the team of the list.
 * @returns index of its first goal that is not reached; the list's length when all are.
 */
export function firstOpen(current: Run, team: Plan['teams'][number]): number {
  const index = team.goals.findIndex(goal => !current.reached.has(goalKey(team.id, goal.number)))
  return index < 0 ? team.goals.length : index
}

/** What a planner is told about one stuck expected result, with the manager it concerns. */
export interface StuckGoal extends GoalStuck {
  readonly seat: Seat
}

/** A wake-up that is not lost when it comes before the wait. */
export class Pulse {
  private pending = false
  private waiter: (() => void) | undefined

  /** Wake the waiter, or the next wait. */
  notify(): void {
    this.pending = true
    this.waiter?.()
    this.waiter = undefined
  }

  /**
   * Wait for the next {@link Pulse.notify}.
   * @returns settles once it has been called since the last wait returned, at once when that has happened already.
   */
  async wait(): Promise<void> {
    if (!this.pending) await new Promise<void>((wake) => { this.waiter = wake })
    this.pending = false
  }
}

/** A plan being worked on. */
export interface Run {
  readonly root: Agent
  /** Absolute path of the plan folder. */
  readonly dir: string
  /** Absolute path of the run folder. */
  readonly folder: string
  /** What the user asked the planner for, word for word. */
  readonly task: string
  plan: Plan
  readonly teams: Map<string, TeamRun>
  /** Keys of the goals judges found reached. */
  readonly reached: Set<string>
  /** Names of the managers started so far for each goal key, over every attempt and call-back of the planner. */
  readonly managers: Map<string, readonly string[]>
  /** Goal lists that ended and no planner has been told about. */
  ends: ListEnd[]
  /** Expected results of goals at work that judges in a row left not reached, and no planner has been told about. */
  stuck: StuckGoal[]
  /** By plan team: the manager a planner's change of its goal ended and what judges had found, for the team's next manager. */
  readonly before: Map<string, Before>
  replans: number
  planning: boolean
  /** Woken when a goal was reached or its manager stopped, when a planner has answered, or a request has moved on. */
  readonly changed: Pulse
  /** The versions of the parts and the whole they make. */
  readonly whole: Whole
  /**
   * Settles when the whole got its first accepted version, the team that makes it handed over a new one or ended its
   * goal list, or the plan changed; a new one takes its place then.
   */
  wholeTurn: PromiseWithResolvers<void>
  /** Aborts when the work on the plan has ended: nobody is started for it any more. */
  readonly over: AbortSignal
  /** What the user has to be told and nothing else on the page says; `how`: what they can do about it. */
  readonly notices: { readonly text: string; readonly how: string }[]
  /** What the user takes as it is, by `workKey`: whatever is there is handed over, and no judge looks at it. */
  readonly asIs: Set<string>
  /** Pictures that came with {@link Run.task}, from the run folder. */
  readonly taskPictures: readonly string[]
  /** Everything asked for since the work began, in the order it came in. */
  readonly requests: StoredRequest[]
  /** What agents asked, need and found out. */
  readonly posts: PostBook
  /** The team and the version of its part that a folder has, for each folder a version was made from; from the run folder. */
  readonly folders: Map<string, { readonly team: string; readonly version: number }>
  /** The folders with work that is not accepted, each with whose work it is, by `workKey`. */
  readonly unfinished: Map<string, string>
  /** What each work folder the program made was copied from; both from the run folder. */
  readonly copies: Map<string, string>
}

/** What somebody in line for a free place is there for: within one goal the lower goes first. */
export type Turn = 'judge' | 'woken' | 'start'

const TURNS: Record<Turn, number> = { judge: 0, woken: 1, start: 2 }

/**
 * A place's rank in the line for free places: what the user has just asked for comes first, then the older goal, and a
 * piece is as old as the user's request it belongs to; within one goal, judging comes before waking an agent and that
 * before starting one, and of the starts the piece that most others use.
 * @param seat - the place.
 * @param turn - what it is in line for.
 * @returns the rank.
 */
export function rankOf(seat: Seat, turn: Turn): Rank {
  const { giver, piece } = seat
  const users = giver === undefined || piece === undefined
    ? 0
    : [...giver.given.pieces.values()].filter(other => other.uses.includes(piece)).length
  return [seat.request !== undefined && seat.team === undefined ? 0 : 1, seat.line, TURNS[turn], turn === 'start' ? -users : 0]
}

/** What every part of the plugin works with. */
export interface Colony {
  readonly ctx: Context
  readonly settings: Settings
  /** Aborts when the plugin is unloaded. */
  readonly life: AbortSignal
  /** Every place, by the Session id of its agent. */
  readonly seats: Map<SessionId, Seat>
  /** Names of the agents the program opened, over every plan of the conversation: the runtime gives each name once. */
  readonly names: Set<string>
  /** The requests to models that fail. */
  readonly outages: Outages
  /** The plan being worked on; undefined while none is. */
  run: Run | undefined
  readonly records: Records
  readonly goals: GoalRecords
  /** The line of those who need a free place among the live agents. */
  readonly line: StartLine
  /**
   * Add a section to the results file of a place.
   * @param seat - the place.
   * @param heading - the section's heading.
   * @param body - its text.
   */
  readonly note: (seat: Seat, heading: string, body: string) => void
  /**
   * Send a text to an agent of the tree as a message from outside every agent. Messages to one agent arrive in the
   * order of the calls. An agent that was put away and finds no free place waits in line for one.
   * @param to - Session id of the agent.
   * @param text - the message.
   * @param rank - its rank in the line.
   * @returns settles once the message is accepted, and rejects when it cannot be.
   */
  send(to: SessionId, text: string, rank: Rank): Promise<void>
  /**
   * Send a text to the agent of a place; a failure is logged and written to the place's results file. Nothing is
   * sent to a place that is over.
   * @param seat - the place.
   * @param text - the message.
   */
  readonly tell: (seat: Seat, text: string) => void
  /**
   * End the turn of whichever instance of a place's agent is live; a failure is logged.
   * @param root - the first agent of the plan the place belongs to.
   * @param seat - the place.
   */
  readonly interrupt: (root: Agent, seat: Seat) => void
  /** Called with a plan once it is being worked on and the words that began the work, in the order they were added. */
  readonly onBegun: ((current: Run, words: string) => void)[]
  /** Called with a place that a message could not reach. */
  readonly onUndelivered: ((seat: Seat) => void)[]
  /** Called with the plan being worked on and a stopped place whose agent a message has just brought back to its task. */
  readonly onBack: ((current: Run, seat: Seat) => void)[]
  /** Called with a place that is accepted, stopped, given back or ended, in the order they were added. */
  readonly onSettled: ((seat: Seat) => void)[]
  /**
   * Tell everybody in {@link Colony.onSettled} that a place is accepted, stopped, given back or ended.
   * @param seat - the place, in its new state.
   */
  settled(seat: Seat): void
  /**
   * Tell whoever gave a piece out, or asked others for something, what came of it, and whether more is to come. A
   * manager is told of accepted pieces together, once none of its pieces is at work any more; everything else it is
   * told at once, with what it has not been told yet.
   * @param giver - the place that gave the piece out or asked.
   * @param text - what came of it.
   * @param accepted - whether it is a piece that is done.
   */
  report(giver: Seat, text: string, accepted: boolean): void
}

/**
 * Whether a start or a message failed because no place is free among the live agents, or its agent is being put away.
 * A start fails with the subagent runtime's own error; a message with an error that has it as its cause.
 */
function isFull(error: unknown): boolean {
  const own = error instanceof Error && !(error instanceof SubagentError) ? error.cause : error
  return own instanceof SubagentError && (own.code === 'ACTIVATION_LIMIT_REACHED' || own.code === 'ACTIVATION_CLOSING')
}

/**
 * The text of an error.
 * @param error - what was thrown.
 * @returns its message, or the value as a string when it is no Error.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The text blocks of a message, joined.
 * @param content - the blocks.
 * @returns the text; blocks of other kinds count as empty.
 */
export function textOf(content: readonly ContentBlock[]): string {
  return content.map(block => block.type === 'text' ? block.text : '').join('')
}

/* jscpd:ignore-start -- tool-hire has the same helper; a shared package waits for a third user. */
/**
 * Resolve with `pending`, or reject with the signal's reason when it aborts first.
 * @param pending - what is waited for.
 * @param signal - ends the wait.
 * @returns what `pending` gives.
 */
export async function orAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = Promise.withResolvers<never>()
  const onAbort = (): void => { cancelled.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    signal.throwIfAborted()
    return await Promise.race([pending, cancelled.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
    // The rejection is unobserved when `pending` settled first.
    cancelled.promise.catch(() => undefined)
  }
}
/* jscpd:ignore-end */

/** What of an agent's task is still with others, as it is told so; undefined for one that has given nothing out. */
function leftWithOthers(giver: Seat): string | undefined {
  const { finished, pieces } = giver.given
  if (atWorkFor(giver).length > 0 || (finished === undefined && pieces.size === 0)) return undefined
  const coming = requestsFor(giver)
  if (coming.length > 0) return `Still to come is what you asked others for: ${coming.join(', ')}. You get a message when it is there.`
  return giver.role === 'manager'
    ? 'With this, nothing you had given out is at work any more. If that is still so, look at the whole as the one who asked will use it, then hand it over, or give out what is missing.'
    : 'With this, nothing you had given out is at work any more.'
}

/** What an agent is told of the pieces it gave out and of what it asked for, with how they stand as a whole. */
function together(giver: Seat, texts: readonly string[]): string {
  const held = heldFor(giver)
  const left = leftWithOthers(giver)
  return [
    ...texts,
    ...held.length === 0 ? [] : [`Not started, because what they wait for is not coming: ${held.map(piece => JSON.stringify(piece.name)).join(', ')}.`],
    ...left === undefined ? [] : [left],
  ].join('\n\n')
}

/**
 * Create what the parts of the plugin share. No plan is being worked on.
 * @param ctx - the plugin's context.
 * @param settings - the resolved configuration.
 * @param life - aborts when the plugin is unloaded.
 * @returns the shared state.
 */
export function createColony(ctx: Context, settings: Settings, life: AbortSignal): Colony {
  const seats = new Map<SessionId, Seat>()
  const records = createRecords((path, error) => { ctx.logger.warn(`${PLUGIN}: could not write ${path}: ${messageOf(error)}`) })
  const line = createStartLine({ isFull, retryMs: settings.slotWaitMs, signal: life })
  /** One lane for each agent, so that its messages arrive in order. */
  const messages = createLanes()

  const note = (seat: Seat, heading: string, body: string): void => {
    if (colony.run === undefined) return
    records.append(join(colony.run.dir, 'results', recordFile(seat)), `## ${heading}\n\n${body}\n\n`)
  }

  const send = (to: SessionId, text: string, rank: Rank): Promise<void> => messages.run(to, async () => {
    const attempt = async (): Promise<void> => {
      await ctx.subagents.prompt({
        requestId: brandString<PromptRequest['requestId']>(randomUUID()),
        childSessionId: to,
        delivery: 'steer',
        content: [{ type: 'text', text }],
      }, life)
    }
    try {
      // A live agent takes a message without a free place, so it does not stand in line behind those who need one.
      await attempt()
    } catch (error: unknown) {
      if (!isFull(error)) throw error
      await line.run(rank, attempt)
    }
  })

  const interrupt = (root: Agent, seat: Seat): void => {
    try {
      ctx.subagents.interrupt(seat.id, { kind: 'ancestor', agent: root })
    } catch (error: unknown) {
      ctx.logger.warn(`${PLUGIN}: ${seat.name} could not be interrupted: ${messageOf(error)}`)
    }
  }

  const tell = (seat: Seat, text: string): void => {
    if (isOver(seat) || !hasBegun(seat)) return
    if (seat.state === 'waiting') {
      seat.unsent.push(text)
      return
    }
    const root = colony.run?.root
    seat.coming += 1
    void send(seat.id, text, rankOf(seat, 'woken')).then(() => {
      seat.coming -= 1
      // Its work ended while the message was on its way, and the message has just brought it back.
      if (root !== undefined && isOver(seat)) interrupt(root, seat)
    }, (error: unknown) => {
      seat.coming -= 1
      ctx.logger.warn(`${PLUGIN}: a message to ${seat.name} was not delivered: ${messageOf(error)}`)
      note(seat, 'Message not delivered', `${messageOf(error)}\n\n${text}`)
      for (const listener of colony.onUndelivered) listener(seat)
    })
  }

  const colony: Colony = {
    ctx,
    settings,
    life,
    seats,
    names: new Set(),
    outages: createOutages(ctx, settings.outage.pauseMs),
    run: undefined,
    records,
    goals: createGoalRecords(ctx, life, () => colony.run?.root, (seat, change, error) => {
      ctx.logger.warn(`${PLUGIN}: the goal of ${seat.name} was not changed (${change.kind}): ${messageOf(error)}`)
      note(seat, 'Goal record not changed', `${change.kind}: ${messageOf(error)}`)
    }),
    line,
    note,
    send,
    tell,
    interrupt,
    onBegun: [],
    onUndelivered: [],
    onBack: [],
    onSettled: [],
    settled(seat) {
      for (const listener of colony.onSettled) listener(seat)
    },
    report(giver, text, accepted) {
      if (accepted && giver.role === 'manager' && atWorkFor(giver).length > 0) {
        giver.given.news.push(text)
        return
      }
      tell(giver, together(giver, [...giver.given.news.splice(0), text]))
    },
  }

  // An agent that ended has given its place back.
  ctx.on('subagent/end', () => { line.poke() })
  return colony
}

/**
 * Wake every hand-over that waits for the whole, to look again.
 * @param current - the plan being worked on.
 */
export function wholeMoved(current: Run): void {
  const turn = current.wholeTurn
  current.wholeTurn = Promise.withResolvers<void>()
  turn.resolve()
}

/**
 * The places the program opened for a team that are at work.
 * @param colony - the shared state.
 * @param team - id of the team.
 * @returns the places, the oldest first.
 */
export function managersOf(colony: Colony, team: string): Seat[] {
  return [...colony.seats.values()].filter(seat => seat.giver === undefined && seat.team === team && isAtWork(seat))
}

/**
 * The agent at work that has the task of another one now.
 * @param colony - the shared state.
 * @param name - name of the agent that had the task.
 * @returns the newest place at work that names it among those before; undefined when nobody at work does.
 */
export function heirOf(colony: Colony, name: string): Seat | undefined {
  return [...colony.seats.values()].findLast(seat => isAtWork(seat) && seat.before.names.includes(name))
}

/**
 * How many levels of agents may still be put below the agent of a place.
 * @param colony - the shared state.
 * @param seat - the place.
 * @returns the number of levels, 0 for an agent that can put nobody to work; Infinity when the runtime sets no limit.
 */
export function levelsBelow(colony: Colony, seat: Seat): number {
  return (colony.ctx.subagents.resolveMaxDepth() ?? Infinity) - aboveOf(seat).length - 1
}

/**
 * Whether one more team may be opened under a request of the user, or under the first task. What agents asked for that
 * no team had counts as one team each.
 * @param colony - the shared state.
 * @param current - the plan being worked on.
 * @param line - number of the request, 0 for the first task.
 * @returns false when the number the settings allow is reached.
 */
export function mayOpenTeam(colony: Colony, current: Run, line: number): boolean {
  const { teams } = colony.settings
  const given = [...colony.seats.values()].filter(seat => seat.role === 'manager' && seat.giver !== undefined && seat.line === line)
  const asked = current.requests.filter(({ request }) => request.from === 'agent' && request.about === undefined && request.line === line)
  return given.length + asked.length < (line === 0 ? teams.firstTask : teams.perRequest)
}
