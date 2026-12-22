/**
 * How agents get to work and stop: opening a place, starting its agent under the agent that gave out the task,
 * starting waiting pieces as places become free, and ending the work of a place.
 * @module
 */

import { randomUUID } from 'node:crypto'

import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import type { Briefs } from './briefs.ts'
import { messageOf, orAborted, rankOf } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { firstLine } from './parts.ts'
import type { Rank } from './places.ts'
import type { PlanGoal } from './plan.ts'
import { atWorkFor, isOver, taskText } from './seats.ts'
import type { Before, Outcome, Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { RoleSpec, Route } from './settings.ts'
import { openRows } from './stuck.ts'
import { bound, briefText, notStartedText, stoppedText } from './texts.ts'
import type { Stopped } from './texts.ts'

/** The most characters of an agent's label in lists of agents. */
const LABEL_CHARS = 60

/** The most characters the subagent runtime takes for an agent's own name. */
const NAME_CHARS = 32

/** What a place is opened with. */
export interface Opening {
  readonly role: Seat['role']
  /** The place that gives the task out; undefined when the program does. */
  readonly giver: Seat | undefined
  /** The agent's own name; for a piece the name its giver knows the piece by, to which a number is added when it was used before. */
  readonly called: string
  readonly team: string | undefined
  readonly planGoal?: PlanGoal | undefined
  readonly request?: number | undefined
  /** Number of the user's request the work belongs to: 0 for the first task. */
  readonly line: number
  readonly task: string
  readonly expected: readonly string[]
  readonly pictures?: readonly string[] | undefined
  readonly answers?: readonly number[] | undefined
  readonly inside?: readonly string[] | undefined
  readonly uses?: readonly string[] | undefined
  readonly waits?: readonly string[] | undefined
  readonly before?: Before | undefined
  readonly takesOver?: Seat | undefined
  readonly folder?: string | undefined
  readonly base?: number | undefined
}

/** An agent that is started for one answer and put away after it: a judge, a planner. */
export interface OneOff {
  /**
   * Called with the Session id of the agent before it starts; what it returns is called once that agent is gone. When
   * its model could not be asked, a fresh agent with an id of its own takes its place.
   */
  readonly known: (id: SessionId) => () => void
  readonly role: RoleSpec
  /** What it is called in lists of agents. */
  readonly label: string
  readonly prompt: string
  readonly schema: ObjectJsonSchema | undefined
  readonly rank: Rank
}

/** Starts and ends the work of agents. */
export interface Starts {
  /**
   * Open a place. Its agent does not start yet.
   * @param opening - the task and where it comes from.
   * @returns the place, in state `waiting`.
   */
  open(opening: Opening): Seat
  /**
   * Start the agent of a place that waits, once a place among the live agents is free.
   * @param current - the plan being worked on.
   * @param seat - the place.
   * @returns settles when the agent has started, or when the work of the place was ended first; rejects when the agent
   * could not be started.
   */
  start(current: Run, seat: Seat): Promise<void>
  /**
   * Put a place the program opened to work. When that fails, the place counts as stopped with its task open.
   * @param seat - the place, in state `waiting`.
   * @param work - gives it what it needs and starts its agent.
   */
  launch(seat: Seat, work: () => Promise<void>): void
  /**
   * Start the waiting pieces of a giver that nothing holds back any more, up to the most it has at work at a time. One
   * that cannot be started counts as stopped, and the giver is told.
   * @param current - the plan being worked on.
   * @param giver - the place that gave them out.
   */
  advance(current: Run, giver: Seat): void
  /**
   * Start an agent for one answer and wait for it. When its model could not be asked, another one is started after a
   * pause, up to `outage.times` in a row.
   * @param current - the plan being worked on.
   * @param agent - what the agent is started with.
   * @param started - called when the first one has started.
   * @returns the answer; the agent has been put away then. Rejects when the work on the plan ends first.
   */
  once(current: Run, agent: OneOff, started?: () => void): Promise<SubagentResult>
  /**
   * Mark a place stopped with its task open and tell whoever waits on it.
   * @param seat - the place.
   * @param why - why it stopped.
   */
  stop(seat: Seat, why: Stopped): void
  /**
   * End the managers that stopped with a task somebody else has now: a message to one would bring it back to the task.
   * @param current - the plan being worked on.
   * @param had - the managers that had the task before.
   * @param next - the place of the one that has it now.
   */
  succeed(current: Run, had: readonly Seat[], next: Seat): void
  /**
   * End the work of a place and of every agent that works for it. A hand-over of theirs that a judge still has is
   * recorded and told to nobody.
   * @param current - the plan being worked on.
   * @param seat - the place.
   * @param why - the reason, as it is recorded.
   */
  end(current: Run, seat: Seat, why: string): void
}

function labelOf(kind: string, task: string): string {
  const first = firstLine(task)
  return `${kind}: ${first.length <= LABEL_CHARS ? first : `${first.slice(0, LABEL_CHARS - 1)}…`}`
}

/**
 * A name nobody the same agent gave a task to has had: the wanted one, or the wanted one with a number behind it.
 * @param taken - the names that were given.
 * @param wanted - the name to start from.
 * @returns the name, at most 32 characters long.
 */
export function freeName(taken: ReadonlySet<string>, wanted: string): string {
  if (!taken.has(wanted)) return wanted
  for (let count = 2; ; count += 1) {
    const ending = `-${count}`
    const name = `${wanted.slice(0, NAME_CHARS - ending.length)}${ending}`
    if (!taken.has(name)) return name
  }
}

/** Why an agent stopped: as its record says it, and as the words after `its manager stopped`. */
function stopWords(why: Stopped): { readonly record: string; readonly short: string } {
  if ('reason' in why) return { record: why.reason, short: `: ${why.reason}` }
  if (why.wrote.length === 0) return { record: '(it wrote nothing)', short: ' without a word' }
  return { record: why.wrote, short: `, saying: ${why.wrote}` }
}

/**
 * Create the starts and ends of agents.
 * @param colony - the shared state.
 * @param briefs - gathers what a first message is built from.
 * @returns the functions.
 */
export function createStarts(colony: Colony, briefs: Briefs): Starts {
  const { ctx, settings, life, line, note } = colony
  const { limits } = settings

  /** What a start of one role passes to the subagent runtime besides its prompt and parent. */
  const roleOptions = (spec: RoleSpec): { provider: string; agentPreset: string; agentOptions?: Route } => ({
    provider: settings.provider,
    agentPreset: spec.agentPreset,
    ...spec.route === undefined ? {} : { agentOptions: spec.route },
  })

  /** The runtime holds to its limit on depth only for starts that name it. */
  const depthLimit = (): { readonly maxDepth?: number } => {
    const maxDepth = ctx.subagents.resolveMaxDepth()
    return maxDepth === undefined ? {} : { maxDepth }
  }

  /** Fail as the subagent runtime does when no place is free, before anything is read or an agent is brought back for it. */
  const needFreePlace = (root: Agent): void => {
    const { running, limit } = ctx.subagents.capacityOf(root)
    if (running >= limit) throw new SubagentError('no place is free among the live agents', 'ACTIVATION_LIMIT_REACHED')
  }

  const release = (seat: Seat): void => {
    seat.activation?.dispose().catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: ${seat.name} was not released: ${messageOf(error)}`)
    })
  }

  const open = (opening: Opening): Seat => {
    const { giver, called, before, folder } = opening
    const own = freeName(giver === undefined ? colony.names : giver.given.names, called)
    const seat: Seat = {
      id: brandString<SessionId>(randomUUID()),
      role: opening.role,
      name: giver === undefined ? own : `${giver.name}/${own}`,
      team: opening.team,
      giver,
      piece: giver === undefined ? undefined : called,
      planGoal: opening.planGoal,
      request: opening.request,
      line: opening.line,
      task: opening.task,
      pictures: opening.pictures ?? [],
      expected: opening.expected,
      answers: opening.answers ?? [],
      inside: opening.inside ?? [],
      uses: opening.uses ?? [],
      waits: opening.waits ?? [],
      before: before ?? { names: [], findings: [] },
      folder,
      base: opening.base,
      along: new Map(),
      given: {
        pieces: new Map(), left: new Map(), elsewhere: new Set(),
        finished: undefined, joins: undefined, only: undefined, names: new Set(), news: [],
      },
      state: 'waiting',
      misses: 0,
      nudges: 0,
      shortened: 0,
      asked: false,
      handover: undefined,
      result: undefined,
      last: undefined,
      reviews: 0,
      shown: undefined,
      open: openRows(opening.expected.length),
      judged: undefined,
      starting: false,
      briefed: false,
      unsent: [],
      coming: 0,
      awaits: new Set(),
      sentBack: false,
      asIs: false,
      takesOver: opening.takesOver,
      activation: undefined,
      agent: undefined,
      goal: undefined,
      outcome: Promise.withResolvers<Outcome>(),
    }
    // The place exists before the start: the agent's creation looks it up to give the agent its tools.
    colony.seats.set(seat.id, seat)
    if (giver === undefined) colony.names.add(own)
    else {
      giver.given.names.add(own)
      giver.given.pieces.set(called, seat)
    }
    note(seat, 'Task', taskText(seat.task, seat.expected))
    return seat
  }

  const start = async (current: Run, seat: Seat): Promise<void> => {
    const { root } = current
    const { giver } = seat
    const spec = seat.role === 'manager' ? settings.manager : settings.worker
    const begin = async (parent: Agent, text: string): Promise<void> => {
      const activation = await ctx.subagents.startActivation({
        ...roleOptions(spec),
        ...depthLimit(),
        label: labelOf(seat.role === 'manager' ? 'team' : 'worker', seat.task),
        childId: seat.id,
        name: seat.name.slice(seat.name.lastIndexOf('/') + 1),
        // No finish notice goes to the parent: a giver hears of a piece through a judge's finding.
        delivery: 'caller',
        signal: life,
        prompt: [{ type: 'text', text }],
        parent,
      })
      // Set before anything else is waited for: the agent's first turn can end while its parent is put away again.
      seat.activation = activation
      // A turn that ends is not a result here: the place follows hand-overs, and its agent is continued by messages.
      activation.result.catch(() => undefined)
      if (seat.state === 'waiting') seat.state = 'working'
      for (const message of seat.unsent.splice(0)) colony.tell(seat, message)
    }
    seat.starting = true
    try {
      await line.run(rankOf(seat, 'start'), async () => {
        if (seat.state !== 'waiting') return
        needFreePlace(root)
        seat.briefed = true
        const brief = await briefs.brief(current, seat)
        // The version the message names is the one the manager goes on from.
        if (giver === undefined) seat.base = brief.whole?.newest?.version
        const text = briefText(brief, settings.partsDir)
        if (giver === undefined) {
          await begin(root, text)
          return
        }
        try {
          // The giver may have been put away: it is brought back for this start alone, and takes no turn for it.
          await ctx.subagents.maintain(giver.id, { kind: 'ancestor', agent: root }, life, parent => begin(parent, text))
        } catch (error: unknown) {
          // The giver's log could not be stored after the start; the agent it started runs all the same.
          if (seat.activation === undefined) throw error
          ctx.logger.warn(`${PLUGIN}: ${giver.name} was not put away in order after ${seat.name} started: ${messageOf(error)}`)
        }
      })
    } finally {
      seat.starting = false
    }
    // Its work was ended while the start was under way.
    if (seat.state === 'replaced') release(seat)
  }

  const advance = (current: Run, giver: Seat): void => {
    const { pieces } = giver.given
    let running = atWorkFor(giver).filter(piece => piece.state !== 'waiting' || piece.starting).length
    for (const piece of pieces.values()) {
      if (running >= settings.teamSize) return
      if (piece.state !== 'waiting' || piece.starting || piece.takesOver !== undefined) continue
      if (piece.waits.some(name => pieces.get(name)?.state !== 'accepted')) continue
      running += 1
      start(current, piece).catch((error: unknown) => {
        if (piece.state !== 'waiting') return
        piece.state = 'stopped'
        note(piece, 'Not started', messageOf(error))
        colony.report(giver, notStartedText(piece.name, messageOf(error), giver.role === 'manager' ? settings.tools.divide : settings.tools.hire), false)
        colony.settled(piece)
      })
    }
  }

  // A piece that ends, in whatever way, leaves its place to the next one that waits.
  colony.onSettled.push(({ giver }) => {
    if (colony.run !== undefined && giver !== undefined && !isOver(giver)) advance(colony.run, giver)
  })

  /** Start an agent for one answer, and wait until its turn is over. */
  const ask = async (current: Run, agent: OneOff, id: SessionId, started: () => void): Promise<SubagentResult> => {
    const { root, over } = current
    const forget = agent.known(id)
    try {
      const activation = await line.run(agent.rank, async () => {
        over.throwIfAborted()
        needFreePlace(root)
        return ctx.subagents.startActivation({
          ...roleOptions(agent.role),
          ...depthLimit(),
          label: agent.label,
          childId: id,
          delivery: 'caller',
          signal: over,
          ...agent.schema === undefined ? {} : { outputSchema: agent.schema },
          prompt: [{ type: 'text', text: agent.prompt }],
          parent: root,
        })
      })
      started()
      try {
        return await orAborted(activation.result, over)
      } finally {
        await activation.dispose()
      }
    } finally {
      forget()
    }
  }

  const end = (current: Run, seat: Seat, why: string): void => {
    const endOne = (one: Seat): void => {
      const started = one.activation !== undefined
      // Before its pieces end: none of those that wait is started in their place.
      one.state = 'replaced'
      for (const piece of one.given.pieces.values()) {
        if (!isOver(piece)) endOne(piece)
      }
      one.judged?.resolve()
      note(one, 'Work ended', why)
      colony.settled(one)
      if (!started) return
      // The handle below addresses the agent's first start only.
      colony.interrupt(current.root, one)
      // The agent may be between turns and put away; its goal is marked before the place is released.
      void colony.goals.mark(one, { kind: 'block', message: why }).finally(() => { release(one) })
    }
    endOne(seat)
  }

  return {
    open,
    start,
    advance,
    end,
    succeed(current, had, next) {
      for (const seat of had) {
        if (seat.state === 'stopped') end(current, seat, `${next.name} has its task now.`)
      }
    },
    launch(seat, work) {
      work().catch((error: unknown) => {
        ctx.logger.warn(`${PLUGIN}: nobody was started for ${seat.name}: ${messageOf(error)}`)
        if (seat.state !== 'waiting') return
        seat.state = 'stopped'
        note(seat, 'Not started', messageOf(error))
        seat.outcome.resolve({ kind: 'stopped', reason: `nobody could be started for it: ${messageOf(error)}`, final: false })
        colony.settled(seat)
      })
    },
    async once(current, agent, started) {
      for (let failed = 1; ; failed += 1) {
        const id = brandString<SessionId>(randomUUID())
        const result = await ask(current, agent, id, () => { if (failed === 1) started?.() })
        if (result.stopReason !== 'error' || colony.outages.of(id)?.canPass !== true || failed > settings.outage.times) return result
        await colony.outages.pause(id, failed, current.over)
      }
    },
    stop(seat, why) {
      seat.state = 'stopped'
      // What it asked for does not bring it back any more: somebody else may have its task by then.
      seat.awaits.clear()
      const { record, short } = stopWords(why)
      note(seat, 'Stopped without handing over', record)
      const reason = bound(`its manager stopped${short}`, limits.findingChars)
      void colony.goals.mark(seat, { kind: 'block', message: bound(record, limits.findingChars) })
      if (seat.giver === undefined) seat.outcome.resolve({ kind: 'stopped', reason, final: false })
      else {
        const { accountChars } = limits
        const told = 'reason' in why ? why : { wrote: bound(why.wrote, accountChars) }
        colony.report(seat.giver, stoppedText(seat.name, told, seat.giver.role === 'manager' ? settings.tools.divide : settings.tools.hire), false)
      }
      colony.settled(seat)
    },
  }
}
