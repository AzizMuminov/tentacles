/**
 * Places: one agent each with a task of the plan, and everything the program keeps about it.
 * @module
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalRef } from '@deepseek-ai/dsh-goal/types'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'

import { goalKey } from './plan.ts'
import type { PlanGoal } from './plan.ts'
import { stillOpen } from './stuck.ts'
import type { Finding, StuckResult, Verdict } from './texts.ts'

/**
 * How a place stands:
 * - `waiting`: its agent has not started, because something it cannot do without is not there or nothing is free.
 * - `working`: its agent has the task.
 * - `queued`: what it handed over waits for a judge.
 * - `judging`: what it handed over is on its way into the whole or with a judge.
 * - `accepted`: its task is done.
 * - `stopped`: its agent ended its turn with the task open.
 * - `returned`: its agent gave the task back, because it is several pieces of work or cannot be done as asked.
 * - `replaced`: its task was given to someone else or is no longer wanted.
 */
export type SeatState = 'waiting' | 'working' | 'queued' | 'judging' | 'accepted' | 'stopped' | 'returned' | 'replaced'

/** How the task of a place the program opened came out. */
export type Outcome =
  /** `account`: what was handed over; empty for a request that was answered or given on. */
  | { readonly kind: 'accepted'; readonly account: string }
  /** `final`: nobody else is to try the same task again. */
  | { readonly kind: 'stopped'; readonly reason: string; readonly final: boolean }

/** What an agent handed over. */
export interface Handover {
  /** What it says it made. */
  readonly account: string
  /** Where it says the result is and how it is opened, run or read. */
  readonly where: string
  /** Its own finding for each expected result. */
  readonly check: readonly Finding[]
}

/** Who had a task before, and what judges found on the expected results that stayed open. */
export interface Before {
  readonly names: readonly string[]
  readonly findings: readonly StuckResult[]
}

/** What an agent has given out. */
export interface GivenOut {
  /** By the name it gave each piece: the place that has the piece now. */
  readonly pieces: Map<string, Seat>
  /** Its expected results that nobody works on, by number, each with why: they do not count against its result. */
  readonly left: Map<number, string>
  /** Numbers of its expected results that have a place outside its pieces: asked of another team, or holding for all work. */
  readonly elsewhere: Set<number>
  /** What the finished thing has to be, as it last said. */
  finished: string | undefined
  /** What puts its pieces together, as it last said. */
  joins: string | undefined
  /** The one piece that answers its whole task: what that agent hands over counts as its own hand-over. */
  only: Seat | undefined
  /** Every name it has given to an agent; the subagent runtime keeps a name taken for good. */
  readonly names: Set<string>
  /** What it is told about accepted pieces once none is at work any more; a manager hears of them together. */
  readonly news: string[]
}

/** One agent with its task. */
export interface Seat {
  /** Session id reserved for the agent before its start. */
  readonly id: SessionId
  readonly role: 'manager' | 'worker'
  /** Model-facing name: the names of everybody above it and its own, joined with `/`. */
  readonly name: string
  /** Id of the plan team it works for; undefined while the manager of a request has not said what the request is about. */
  team: string | undefined
  /** The place that gave it its task; undefined when the program did. */
  readonly giver: Seat | undefined
  /** The name its giver knows its piece by, whoever has had the piece before; undefined when the program gave the task. */
  readonly piece: string | undefined
  /** The plan goal it was opened for; undefined for every other place. */
  readonly planGoal: PlanGoal | undefined
  /** Number of the request it was opened for; undefined for every other place. */
  readonly request: number | undefined
  /** Number of the user's request the work belongs to: 0 for the first task. */
  readonly line: number
  readonly task: string
  /** Pictures that came with the task and with what it takes along, from the run folder. */
  pictures: readonly string[]
  /** What its result must show; words of the user it takes along are added. */
  expected: readonly string[]
  /** The expected results that came with each request it takes along, by number of the request. */
  readonly along: Map<number, readonly string[]>
  /** Numbers of its giver's expected results that it answers. */
  answers: readonly number[]
  /** What whoever gave the task could already see inside it. */
  inside: readonly string[]
  /** Names of pieces of the same giver and ids of teams whose results it uses. */
  uses: readonly string[]
  /** Names of pieces of the same giver that have to be accepted before it starts. */
  waits: readonly string[]
  before: Before
  /** Folder it works in and hands over a version of, from the run folder; undefined for a place that has no part. */
  folder: string | undefined
  /** The newest accepted version of its part that its folder has; undefined when there was none. */
  base: number | undefined
  readonly given: GivenOut
  state: SeatState
  /** How often the task missed its expected results, by its own check or a judge's. */
  misses: number
  /** How often in a row the agent was sent back to its open task. */
  nudges: number
  /** How often its conversation was shortened to a summary. */
  shortened: number
  /** Whether the agent has been asked for its own check since its last hand-over was decided. */
  asked: boolean
  /** What the agent handed over and is waiting on a judge for. */
  handover: Handover | undefined
  /** What it said it made at its last hand-over that a judge reported on. */
  result: string | undefined
  /** The last judge's report. */
  last: Verdict | undefined
  /** How many judges have reported on the place's hand-overs. */
  reviews: number
  /** The folder the last judge's pictures were kept in, relative to the plan's `results/`; undefined when it kept none. */
  shown: string | undefined
  /** For each expected result, what the judges in a row that left it not reached found. */
  open: string[][]
  /** Settles when the judge that has the place's hand-over has decided; undefined while no judge has one. */
  judged: PromiseWithResolvers<void> | undefined
  /** Whether its start is under way or waits for a free place. */
  starting: boolean
  /** Whether its first message is being put together or has been: what comes up from then on has to be told to it. */
  briefed: boolean
  /** Messages that came between its first message and its start; they are sent once it has started. */
  readonly unsent: string[]
  /** Messages on their way to it: an agent whose turn ends meanwhile has not given up. */
  coming: number
  /** What it asked others for and has not got: each a request or a post, such as `request 7` and `post 12`. */
  readonly awaits: Set<string>
  /** Whether its answer that a request for a team is one agent's work has come back to it once. */
  sentBack: boolean
  /** Whether the user takes what it has as finished: its next hand-over goes in without a judge. */
  asIs: boolean
  /** The place whose task it takes over, until it is settled that a judge has not accepted that place's work. */
  takesOver: Seat | undefined
  /** The handle of the agent's start; undefined until it has started. */
  activation: SubagentActivation | undefined
  /** The agent, once it has been created. */
  agent: Agent | undefined
  /** The current revision of the task's goal in the agent's Session; undefined until it is recorded. */
  goal: GoalRef | undefined
  /**
   * Settles when the work of a place that the program opened has come to an end. A stopped agent that a message brings
   * back to its task has a new one from then on.
   */
  outcome: PromiseWithResolvers<Outcome>
}

/**
 * Whether a place's task is with its agent, waits for its start or is with a judge.
 * @param seat - the place.
 * @returns false once the task is done, was given back or given to someone else, or its agent has stopped.
 */
export function isAtWork(seat: Seat): boolean {
  return seat.state === 'waiting' || seat.state === 'working' || seat.state === 'queued' || seat.state === 'judging'
}

/**
 * Whether an agent has to be told what comes up: one whose first message is still to be put together gets everything
 * as it stands then with that message.
 * @param seat - the place.
 * @returns false for a place that waits for its start.
 */
export function hasBegun(seat: Seat): boolean {
  return seat.state !== 'waiting' || seat.briefed
}

/**
 * Whether nothing more will come of a place: its task is done, was given back or was given to someone else.
 * @param seat - the place.
 * @returns false for a place at work and for a stopped one, which a message brings back to its task.
 */
export function isOver(seat: Seat): boolean {
  return seat.state === 'accepted' || seat.state === 'returned' || seat.state === 'replaced'
}

/**
 * What an agent that gives out its task has said about the finished thing.
 * @param seat - the agent's place.
 * @returns what it has to be, with what puts its pieces together; undefined while the agent has said neither.
 */
export function finishedText(seat: Seat): string | undefined {
  const { finished, joins } = seat.given
  return finished === undefined || joins === undefined ? finished : `${finished}\nThe pieces are put together by: ${joins}`
}

/**
 * The places an agent gave out that are at work. A piece that waits for others counts as long as each of them is done
 * or at work itself; pieces that wait for each other in a circle do not count.
 * @param seat - the agent's place.
 * @returns the places in the order they were given out.
 */
export function atWorkFor(seat: Seat): Seat[] {
  const { pieces } = seat.given
  const going = new Set([...pieces.values()].filter(piece => isAtWork(piece) && (piece.state !== 'waiting' || piece.starting)))
  const comes = (name: string): boolean => {
    const other = pieces.get(name)
    return other !== undefined && (other.state === 'accepted' || going.has(other))
  }
  for (let before = -1; before < going.size;) {
    before = going.size
    for (const piece of pieces.values()) {
      if (piece.state === 'waiting' && piece.waits.every(comes)) going.add(piece)
    }
  }
  return [...pieces.values()].filter(piece => going.has(piece))
}

/**
 * The places an agent gave out that wait for something that will not come: a piece that has stopped, was given back or
 * is gone, or each other.
 * @param seat - the agent's place.
 * @returns the places in the order they were given out.
 */
export function heldFor(seat: Seat): Seat[] {
  const going = new Set(atWorkFor(seat))
  return [...seat.given.pieces.values()].filter(piece => piece.state === 'waiting' && !going.has(piece))
}

/**
 * What others make because an agent asked for it, such as `request 7`; what it only asked is not among them.
 * @param seat - the agent's place.
 * @returns the requests it waits for, in the order it asked.
 */
export function requestsFor(seat: Seat): string[] {
  return [...seat.awaits].filter(one => one.startsWith('request '))
}

/**
 * Whether an agent whose turn ends waits for something that will bring it back.
 * @param seat - the agent's place.
 * @returns true while a message is on its way to it, a piece of it is at work, or something it asked others for is open.
 */
export function isWaiting(seat: Seat): boolean {
  return seat.coming > 0 || seat.awaits.size > 0 || atWorkFor(seat).length > 0
}

/**
 * Who had the task of a place, for whoever takes it over.
 * @param seat - the place whose work ends.
 * @returns its own name after those it took over from, and what judges left open on it.
 */
export function beforeOf(seat: Seat): Before {
  return { names: [...seat.before.names, seat.name], findings: stillOpen(seat.open, seat.expected) }
}

/**
 * The place whose task a hand-over answers: the giver's for the one piece that is its whole task, else the maker's own.
 * @param seat - the maker's place.
 * @returns the place that is done when the hand-over is accepted.
 */
export function answersFor(seat: Seat): Seat {
  return seat.giver?.given.only === seat ? answersFor(seat.giver) : seat
}

/**
 * The place at the top of the givers of a place.
 * @param seat - the place.
 * @returns the place the program opened, which is the only one with a folder and a version of its own.
 */
export function topOf(seat: Seat): Seat {
  return seat.giver === undefined ? seat : topOf(seat.giver)
}

/**
 * What a place the program opened is for, whichever manager has it: the goal of the plan or the request.
 * @param seat - the place.
 * @returns the goal's key, such as `maps/01`, or the request, such as `request 3`; the place's name for a piece.
 */
export function workKey(seat: Seat): string {
  const { planGoal, request, name } = seat
  if (planGoal !== undefined) return goalKey(planGoal.team, planGoal.number)
  return request === undefined ? name : `request ${request}`
}

/**
 * Whether others make other pieces of what a place's expected results ask for.
 * @param seat - the place.
 * @returns true for a piece that answers expected results of its giver and is not the giver's whole task.
 */
export function isShare(seat: Seat): boolean {
  return seat.answers.length > 0 && seat.giver !== undefined && seat.giver.given.only !== seat
}

/**
 * Everybody a place's task is a part of the task of.
 * @param seat - the place.
 * @returns the givers, the widest first; none for a place the program opened.
 */
export function aboveOf(seat: Seat): Seat[] {
  return seat.giver === undefined ? [] : [...aboveOf(seat.giver), seat.giver]
}

/**
 * Everybody who works on what a place's task is a part of, down to its own agent: whoever gave one of them words to take
 * along gave them to the place too.
 * @param seat - the place.
 * @returns the givers, the widest first, and the place itself last.
 */
export function withAbove(seat: Seat): Seat[] {
  return [...aboveOf(seat), seat]
}

/**
 * A task with its numbered expected results, as the results file and the goal record hold it.
 * @param task - the task.
 * @param expected - the expected results.
 * @returns the text.
 */
export function taskText(task: string, expected: readonly string[]): string {
  return `${task}\n\nExpected results:\n${expected.map((item, index) => `${index + 1}. ${item.replaceAll('\n', '\n   ')}`).join('\n')}`
}

/**
 * The results file of a place.
 * @param seat - the place.
 * @returns its path relative to the plan's `results/`.
 */
export function recordFile(seat: Seat): string {
  return `${seat.name.split('/').map(part => part.replaceAll(/[^a-z0-9-]/gi, '_')).join('/')}.md`
}
