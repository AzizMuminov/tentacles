/**
 * The colony at work: hiring, the question before a team starts, starting and waking agents, handing in, judging,
 * changing teams, and calling planners.
 *
 * Only the functions here change how a team stands. Agents reach them through their tools, people and other programs
 * through the outside folder, so two of them never overwrite each other.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { basename, extname, join, resolve as resolvePath } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
// Type-only: the `shell` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-shell'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentInterruptAuthority, SubagentResult } from '@deepseek-ai/dsh-subagent'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import { isFor, REFUSE_CODE, runCheck } from './checks.ts'
import type { Check } from './checks.ts'
import { PlannedTeamsError } from './error.ts'
import {
  CHECKS_FILE, createFiles, JOB_FILE, MEASURE_FILE, OVERVIEW_FILE, readChecks, readRules, readSaid, readTeams, USER_FILE, userText,
} from './files.ts'
import type { Rules, Said } from './files.ts'
import { createLanes } from './lanes.ts'
import { nameFrom, partsMeant, PLANNER } from './names.ts'
import { createOutages } from './outage.ts'
import { byBranch, createPlaces, createTurns } from './places.ts'
import { ANSWER_SCHEMA, OPENING_TEXT, questionText, readAnswer } from './question.ts'
import { PLUGIN } from './settings.ts'
import type { RoleSpec, Settings } from './settings.ts'
import { canGo } from './state.ts'
import type { Answer, CheckFound, TeamState } from './state.ts'
import { above, aboveLines, fromFiles, hirerOf, isHeld, isOver, leftOf, lineOf, needs, newTeam, partLines, toFile } from './teams.ts'
import type { Left, Team } from './teams.ts'
import {
  beforeText, bound, briefText, changedGoalText, changedRulesText, endedText, firstLine, GO_ON_TEXT, handedInText,
  hiredText, lookedText, notYetText, nudgeText, overviewText, plannerCallText, refusedText, reminderText, reopenedText,
  saidText, splitText, stateGoals, stoppedText, takenText, teamsText, waitedForText,
} from './texts.ts'
import type { Call, LeftNames } from './texts.ts'

/** The most characters of what an agent is for, in lists of agents. */
const LABEL_CHARS = 60
/** Planners asked in turn to judge one result before it counts as taken without them. */
const LOOKS_ASKED = 2
/** Times the question what a goal is made of is asked before one agent makes it. */
const QUESTIONS_ASKED = 3
/** The answer for a goal that one agent makes. */
const ONE_THING: Answer = { parts: [], together: '' }

const MEDIA_TYPES: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
}

/**
 * Whether a file is a picture a model can be shown.
 * @param file - its name.
 * @returns true for the endings of the image types the attachment store takes.
 */
export function isPicture(file: string): boolean {
  return Object.hasOwn(MEDIA_TYPES, extname(file).toLowerCase())
}

/** Who changes something: a team through its agent, a planner, or the user from outside. */
export type By = Team | 'planner' | 'user'

/** What is to be changed about a team; what is left out stays as it is. */
export interface Change {
  readonly goal?: string | undefined
  readonly paused?: boolean | undefined
  /** Why the work on it is ended. */
  readonly end?: string | undefined
}

/** A check as a planner asks for it. */
export interface CheckOrder extends Check {
  /** Path of something it has to refuse, from the working directory. */
  readonly refuses: string
}

/** A planner that was called, while it is at work. */
export interface Seat {
  readonly call: Call
  /** Whether what it was called for still waits for it. */
  readonly isOpen: () => boolean
  nudges: number
}

/** What an agent is told that asks to hand in or to wait. */
export interface Reply {
  readonly text: string
  /** Whether it has nothing left to do before the next message, so that its turn ends here. */
  readonly endsTurn: boolean
}

/** The colony of one task. */
export interface Colony {
  /** Whether anybody was hired yet. */
  readonly hasTeams: boolean
  /** The team an agent works for; undefined for every other agent. */
  teamOf(id: SessionId): Team | undefined
  /** The planner an agent is; undefined for every other agent. */
  seatOf(id: SessionId): Seat | undefined
  /** Whether an agent was started to answer the question what a goal is made of. */
  isAsker(id: SessionId): boolean
  /** Hire a team. Settles when it is written down; its start goes on by itself. */
  hire(by: Team | 'planner', goal: string): Promise<string>
  /** Ask again what a team's goal is made of; the answer goes to its agent as a message. */
  split(team: Team): string
  /** Hand a team's result in, or say what is left to do first. */
  handIn(team: Team, account: string): Reply
  /** Take a result that was handed in, or send it back with what is missing. */
  judge(by: Team | 'planner', name: string, found: string, missing: string | undefined): string
  /** Let a team wait for another one. */
  waitFor(team: Team, name: string): Reply
  /** Change another team. */
  change(by: By, name: string, change: Change): string
  /** Try a check on what it has to refuse, and add it. */
  setCheck(order: CheckOrder): Promise<string>
  /** Take a check out. */
  dropCheck(name: string): string
  /**
   * Pass the user's words on to a team, or to a planner. Settles when they have reached it.
   * @param to - name of the team, or `planner`. With the Session id of a team's agent the words go to that agent
   * alone and are not kept as the user's: that is how a program that watches the run writes to it.
   * @param text - the words.
   */
  say(to: string, text: string): Promise<void>
  /** Hire a team for the user, under a team or beside the first ones. */
  hireForUser(goal: string, under: string | undefined): Promise<string>
  /** Take up the work of a stopped run from its files. */
  takeUp(): Promise<void>
  /** Read again what the planners wrote for everybody. */
  refreshRules(): Promise<void>
  /** Settles when a team may go on: at once, or when it is no longer paused. */
  goOn(team: Team, signal: AbortSignal): Promise<void>
  /** What a team's agent is told beside its messages when it enters a step; undefined for nothing. */
  noticeFor(team: Team, step: number): string | undefined
  /** What a team's agent is told that would end its turn with something left to do; undefined when it may. */
  nudgeFor(team: Team): string | undefined
  /** A team's agent began a turn. */
  woke(team: Team): void
  /** A team's agent has nothing more to do for now. */
  rested(team: Team, lastWords: string): void
  /** Settles when no team and no planner has anything left to do and the files say so, or when the signal aborts. */
  whenOver(signal: AbortSignal): Promise<void>
  /** Settles when the files say everything that has changed so far. */
  saved(): Promise<void>
  /** Settles when nothing is on its way any more, and the files say so. */
  written(): Promise<void>
}

/** What a colony is opened with. */
export interface Opening {
  /** The agent nobody hired. */
  readonly root: Agent
  /** What the user asked for, word for word. */
  readonly task: string
  /** Absolute paths of the pictures they gave. */
  readonly pictures: readonly string[]
  /** Absolute path of the working directory. */
  readonly workdir: string
  /** Aborts when the plugin is unloaded. */
  readonly life: AbortSignal
}

/** An agent started for one piece of work and gone after it: a planner, or whoever answers the question. */
interface OneOff {
  readonly role: RoleSpec
  readonly label: string
  readonly content: () => Promise<ContentBlock[]>
  readonly schema?: ObjectJsonSchema
  readonly back: boolean
  readonly order: readonly number[]
  readonly held: () => boolean
  /** Called with its Session id before it starts, so that it is known when it is created. */
  readonly known: (id: SessionId) => void
  /** Whether it is still needed when it ended because its model could not be asked. */
  readonly isOpen: () => boolean
}

type PromptRequest = Parameters<Context['subagents']['prompt']>[0]
type StartRequest = Parameters<Context['subagents']['startActivation']>[0]

const newId = (): SessionId => brandString<SessionId>(randomUUID())
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const nameOf = (by: By): string => typeof by === 'string' ? { planner: 'A planner', user: 'The user' }[by] : `\`${by.name}\``
const namesOf = (teams: readonly Team[]): string[] => teams.map(team => team.name)
const isAnythingLeft = ({ toJudge, atWork, stopped, toHire }: Left): boolean =>
  toJudge.length + atWork.length + stopped.length + toHire.length > 0
/** What a team is called below its hirer. */
const ownName = (team: Team): string => team.name.slice(team.name.lastIndexOf('/') + 1)
/** Whether something is left that only the team itself can do. */
const isDue = ({ toJudge, stopped, toHire }: Left): boolean => toJudge.length + stopped.length + toHire.length > 0
const leftNames = ({ toJudge, atWork, stopped, toHire }: Left): LeftNames =>
  ({ toJudge: namesOf(toJudge), atWork: namesOf(atWork), stopped: namesOf(stopped), toHire })

/** Whether an error says that the tree had no place, or that the agent was just being put away: both pass. */
function isFull(error: unknown): boolean {
  const cause = error instanceof Error && error.cause instanceof SubagentError ? error.cause : error
  return cause instanceof SubagentError && (cause.code === 'ACTIVATION_LIMIT_REACHED' || cause.code === 'ACTIVATION_CLOSING')
}

/**
 * Open the colony of a task.
 * @param ctx - the plugin's context.
 * @param settings - the plugin's settings.
 * @param opening - the task and where it is worked on.
 * @returns the colony, with no team in it.
 */
export function openColony(ctx: Context, settings: Settings, opening: Opening): Colony {
  const { limits } = settings
  const { root, task, pictures, workdir, life } = opening
  const dir = join(workdir, settings.dir)
  const authority: SubagentInterruptAuthority = { kind: 'ancestor', agent: root }
  const maxDepth = ctx.subagents.resolveMaxDepth()
  const deepest = maxDepth ?? Number.POSITIVE_INFINITY

  const warn = (what: string, error: unknown): void => {
    if (!life.aborted) ctx.logger.warn(`${PLUGIN}: ${what}: ${messageOf(error)}`)
  }
  const files = createFiles(dir, (path, error) => { warn(`could not write ${path}`, error) })
  const outages = createOutages(ctx, settings.outage.pauseMs)
  const lanes = createLanes()
  const checkTurns = createTurns(settings.checks.atATime)
  const places = createPlaces({
    isFree: () => {
      const { running, limit } = ctx.subagents.capacityOf(root)
      return running < limit
    },
    isFull,
    atOnce: settings.startsAtOnce,
    waitMs: settings.slotWaitMs,
    signal: life,
  })

  /** Every team in the order of hiring, and those a planner hired. */
  const teams: Team[] = []
  const firsts: Team[] = []
  const byId = new Map<SessionId, Team>()
  const seats = new Map<SessionId, Seat>()
  const askers = new Set<SessionId>()
  /** The start of each team's agent, the question before it included. */
  const starts = new Map<Team, Promise<void>>()
  /** What agents that take over from one that is gone are told about it. */
  const before = new Map<Team, string>()
  /** Teams whose goal is being asked about while they have an agent. */
  const asking = new Set<Team>()
  /** Teams whose agent is in a turn, those that were given their first message, and those a nudge is bringing back. */
  const awake = new Set<Team>()
  const briefed = new Set<Team>()
  const nudged = new Set<Team>()
  /** Messages on their way to each team. */
  const mail = new Map<Team, number>()
  /** Teams whose agent is being started, the question before it included. */
  const starting = new Set<Team>()
  /** Teams a person put on hold: they wait for that person, however long it takes. */
  const heldByUser = new Set<Team>()
  /** The last each team's agent wrote before it rested. */
  const wrote = new Map<Team, string>()
  const checks = new Map<string, Check>()
  /** Checks a planner was told about because they fail themselves. */
  const broken = new Set<string>()
  const said: Said[] = []
  const held = new Set<() => void>()
  const untilOver = new Set<() => void>()
  let rules: Rules = { job: '', measure: '', manager: '', worker: '' }
  /** Planners called and not done yet. */
  let planners = 0
  let isOverviewDue = false

  const save = (team: Team): void => {
    files.team(toFile(team, new Date()))
    if (isOverviewDue) return
    isOverviewDue = true
    files.replace(OVERVIEW_FILE, () => {
      isOverviewDue = false
      return overviewText(teams.toSorted((a, b) => byBranch(a.order, b.order)).map(one => ({
        ...lineOf(one),
        level: one.order.length,
        people: one.role === 'manager'
          ? one.hires.filter(hire => hire.ended === undefined || one.ended !== undefined).length
          : one.id === undefined ? undefined : 'worker',
      })))
    })
  }

  const go = (team: Team, state: TeamState, stateGoal: string): void => {
    if (!canGo(team.state, state)) {
      throw /* plain-error: a fault of this program, which no caller can act on. */ new Error(`${team.name} cannot go from ${team.state} to ${state}`)
    }
    team.state = state
    team.stateGoal = stateGoal
    save(team)
  }

  const find = (name: string): Team => {
    const called = name.trim().replaceAll('`', '')
    const team = teams.findLast(one => one.name === called) ?? teams.findLast(one => one.name.endsWith(`/${called}`))
    if (team === undefined) throw new PlannedTeamsError(`No team is named \`${called}\`. The names are in \`${settings.dir}/${OVERVIEW_FILE}\`.`, 'TEAM_UNKNOWN')
    return team
  }

  const assertOpen = (team: Team): void => {
    if (team.ended !== undefined) throw new PlannedTeamsError(`The work on \`${team.name}\` was ended: ${team.ended}`, 'TEAM_OVER')
    if (team.state === 'done') throw new PlannedTeamsError(`\`${team.name}\` is done: its result was taken.`, 'TEAM_OVER')
    if (team.lies !== undefined) throw new PlannedTeamsError(`\`${team.name}\` has handed in. End your turn: you get a message if something is missing.`, 'TEAM_OVER')
    if (asking.has(team)) throw new PlannedTeamsError('It is being asked what your goal is made of. End your turn: the answer comes as a message.', 'TEAM_OVER')
  }

  const refreshRules = async (): Promise<void> => {
    const read = await readRules(dir)
    const isSame = read.job === rules.job && read.measure === rules.measure
      && read.manager === rules.manager && read.worker === rules.worker
    if (!isSame) rules = read
  }

  const isFinished = (): boolean => firsts.length > 0 && planners === 0 && firsts.every(isOver)

  const checkOver = (): void => {
    if (!isFinished()) return
    for (const go of untilOver) go()
    untilOver.clear()
  }

  const startOptions = (role: RoleSpec): Pick<StartRequest, 'provider' | 'agentPreset' | 'agentOptions' | 'maxDepth'> => ({
    provider: settings.provider,
    agentPreset: role.agentPreset,
    ...role.route === undefined ? {} : { agentOptions: role.route },
    ...maxDepth === undefined ? {} : { maxDepth },
  })

  /** Run an agent for one piece of work; another one takes its place after a pause while its model cannot be asked. */
  const once = async (agent: OneOff): Promise<SubagentResult> => {
    for (let times = 1; ; times += 1) {
      const id = newId()
      agent.known(id)
      const activation = await places.take({
        back: agent.back,
        order: agent.order,
        held: agent.held,
        start: async () => ctx.subagents.startActivation({
          ...startOptions(agent.role),
          label: agent.label,
          childId: id,
          delivery: 'caller',
          signal: life,
          prompt: await agent.content(),
          ...agent.schema === undefined ? {} : { outputSchema: agent.schema },
          parent: root,
        }),
      })
      const result = await activation.result
      const failure = outages.of(id)
      if (failure === undefined || !failure.canPass || times >= settings.outage.times || !agent.isOpen()) return result
      await outages.pause(id, times, life)
    }
  }

  let shown: Promise<ContentBlock[]> | undefined
  /** The user's pictures as a model is shown them, each after its name; none when they cannot be stored. */
  const shownPictures = (): Promise<ContentBlock[]> => {
    shown ??= (async (): Promise<ContentBlock[]> => {
      const store = ctx.get('attachments')
      const files = pictures.slice(0, settings.picturesShown)
      if (store === undefined || files.length === 0) return []
      try {
        const images = await store.saveImages(await Promise.all(files.map(async file => ({
          data: await readFile(file),
          // Only files with these endings are listed as pictures.
          mediaType: MEDIA_TYPES[extname(file).toLowerCase()] ?? 'image/png',
          name: basename(file),
        }))))
        return images.flatMap((attachment, index): ContentBlock[] => [{ type: 'text', text: basename(files[index] ?? '') }, { type: 'image', attachment }])
      } catch (error: unknown) {
        warn('the question goes without the user\'s pictures', error)
        return []
      }
    })()
    return shown
  }

  /** What has been made for a team's goal and beside it, for the question. */
  const existsText = (team: Team): string => {
    const hired = team.hires.filter(hire => hire.ended === undefined).map(hire => `\`${hire.name}\` is on: ${firstLine(hire.goal)}`)
    if (hired.length > 0) return `somebody works on parts of it already.\n${hired.map(line => `- ${line}`).join('\n')}`
    return team.id === undefined ? 'nothing has been made yet.' : 'somebody has begun with it, and thinks that it may be several things.'
  }

  /** Ask what a team's goal is made of, again when the goal was changed meanwhile. */
  const askAbout = async (team: Team): Promise<Answer> => {
    let why = ''
    for (let times = 0; times < QUESTIONS_ASKED;) {
      const { goal } = team
      try {
        const result = await once({
          role: settings.asker,
          label: `question: ${firstLine(goal, LABEL_CHARS)}`,
          content: async () => {
            await refreshRules()
            const images = await shownPictures()
            const text = questionText({
              pictures: images.length > 0,
              above: above(team).map(one => ({ goal: one.goal, parts: (one.answer?.parts ?? []).map(part => part.name) })),
              goal,
              exists: existsText(team),
              measure: bound(rules.measure, limits.jobChars),
            })
            return [{ type: 'text', text: OPENING_TEXT }, { type: 'text', text: task }, ...images, { type: 'text', text }]
          },
          schema: ANSWER_SCHEMA,
          back: false,
          order: team.order,
          held: () => isHeld(team),
          known: (id) => { askers.add(id) },
          isOpen: () => !isOver(team),
        })
        if (isOver(team)) return ONE_THING
        if (team.goal !== goal) continue
        const answer = readAnswer(result.structured)
        if (answer !== undefined) return answer
        why = result.structured === undefined ? result.diagnostic ?? `it ended with ${result.stopReason}` : 'It was called a folder, and fewer than two things in it were named.'
      } catch (error: unknown) {
        if (life.aborted) throw error
        why = messageOf(error)
      }
      times += 1
    }
    files.record(team.name, 'The question what it is made of was not answered', why)
    return ONE_THING
  }

  /** Whether it is asked what a team's goal is made of before it starts: not for a file, which one worker makes. */
  const isToAsk = (team: Team): boolean => {
    if (team.order.length >= deepest) return false
    const [first, ...others] = team.makes
    return others.length > 0 || team.hirer?.answer?.parts.find(part => part.name === first)?.kind !== 'file'
  }

  /** What a team is to reach while the work on its goal goes on. */
  const workGoal = (team: Team): string => {
    if (team.missing !== undefined) return stateGoals.missing(team.missing)
    if (team.role === 'manager') return stateGoals.joining(team.answer?.together ?? '')
    const parts = team.hirer?.answer?.parts.filter(part => team.makes.includes(part.name)) ?? []
    return stateGoals.making(parts.length === 0 ? undefined : parts.map(part => part.finished).join(' '))
  }

  /** End the planning of a team that has somebody for every part. */
  const goToWork = (team: Team): void => {
    if (team.state !== 'planning' || asking.has(team) || leftOf(team).toHire.length > 0) return
    go(team, 'working', workGoal(team))
  }

  /** Count each hire of a team for the parts of its goal that the hire's goal is about. */
  const matchHires = (team: Team): void => {
    for (const hire of team.hires) {
      const makes = partsMeant(hire.goal, team.answer?.parts ?? [], ownName(team))
      if (makes.length > 0) hire.makes = makes
    }
  }

  /** Settle from the answer who makes a team's goal. A manager stays one, also when its goal turns out to be one thing. */
  const takeAnswer = (team: Team, answer: Answer): void => {
    team.answer = answer
    const names = answer.parts.map(part => part.name)
    files.record(team.name, 'What is in it', names.length === 0 ? 'It is a file.' : `${answer.parts.map(part => `- ${part.name} (${part.kind}): ${part.finished}`).join('\n')}\n\n${answer.together}`)
    if (names.length === 0) {
      save(team)
      return
    }
    team.role = 'manager'
    matchHires(team)
    go(team, 'planning', stateGoals.hiring(names))
    goToWork(team)
  }

  const briefOf = (team: Team): string => {
    team.rules = rules
    const beside = (team.hirer?.hires ?? firsts).filter(other => other !== team && other.ended === undefined)
    return briefText(settings, {
      task,
      pictures,
      said: saidText(said, team.name, limits.userChars),
      rules,
      above: aboveLines(team),
      others: teamsText(beside.map(lineOf), limits.teamsListed),
      team: team.name,
      hiredBy: hirerOf(team),
      goal: team.goal,
      role: team.role,
      parts: partLines(team),
      together: team.answer?.together ?? '',
      hires: team.order.length < deepest,
      folder: team.folder,
      before: before.get(team),
    })
  }

  /** Start the agent of a team under the agent of its hirer, which is brought back for that alone if it was put away. */
  const startAgent = async (team: Team): Promise<void> => {
    if (team.hirer !== undefined) await begin(team.hirer, false)
    await mkdir(join(workdir, team.folder), { recursive: true })
    await places.take({
      back: false,
      order: team.order,
      held: () => isHeld(team),
      start: async () => {
        if (isOver(team)) return
        const id = newId()
        const child = { hasStarted: false }
        const start = async (parent: Agent): Promise<void> => {
          const activation = await ctx.subagents.startActivation({
            ...startOptions(settings[team.role]),
            label: `${team.role}: ${firstLine(team.goal, LABEL_CHARS)}`,
            childId: id,
            name: team.name.slice(team.name.lastIndexOf('/') + 1),
            // Its hirer hears of it through this program, not at the end of every turn.
            delivery: 'caller',
            signal: life,
            prompt: [{ type: 'text', text: briefOf(team) }],
            parent,
          })
          child.hasStarted = true
          // The end of a turn is no result here: a team hands in, and messages bring its agent back.
          activation.result.catch(() => undefined)
        }
        // Known before the start: the agent is given its tools when it is created.
        byId.set(id, team)
        team.id = id
        try {
          if (team.hirer?.id === undefined) await start(root)
          else await ctx.subagents.maintain(team.hirer.id, authority, life, start)
        } catch (error: unknown) {
          if (!child.hasStarted) {
            byId.delete(id)
            team.id = undefined
            throw error
          }
          warn(`${team.hirer?.name ?? PLANNER} was not put away in order after ${team.name} started`, error)
        }
      },
    })
  }

  /** Get a team's agent going, after the question what its goal is made of if that is to be asked. */
  const begin = (team: Team, asks: boolean): Promise<void> => {
    const under = starts.get(team)
    if (under !== undefined) return under
    const start = (async (): Promise<void> => {
      if (asks) {
        const answer = await askAbout(team)
        if (isOver(team)) return
        takeAnswer(team, answer)
      }
      await startAgent(team)
    })()
    starts.set(team, start)
    starting.add(team)
    start.catch(() => { starts.delete(team) }).finally(() => { starting.delete(team) })
    return start
  }

  const launch = (team: Team, asks: boolean): void => {
    begin(team, asks).catch((error: unknown) => {
      if (life.aborted || isOver(team)) return
      warn(`${team.name} could not be started`, error)
      stop(team, `It could not be started: ${messageOf(error)}`)
    })
  }

  /** Bring a message to a team's agent; settles when the agent has it, rejects when it cannot be reached. */
  const deliver = async (team: Team, text: string): Promise<void> => {
    mail.set(team, (mail.get(team) ?? 0) + 1)
    try {
      await lanes.run(team.name, async () => {
        await begin(team, false)
        await places.take({
          back: true,
          order: team.order,
          held: () => isHeld(team) && !isOver(team),
          start: async () => {
            if (team.id === undefined || team.ended !== undefined) return
            await ctx.subagents.prompt({
              requestId: brandString<PromptRequest['requestId']>(randomUUID()),
              childSessionId: team.id,
              delivery: 'steer',
              content: [{ type: 'text', text }],
            }, life)
          },
        })
      })
    } finally {
      mail.set(team, (mail.get(team) ?? 1) - 1)
    }
  }

  /** Bring a message to a team's agent. A team that cannot be reached counts as stopped, so that nobody waits for it in vain. */
  const tell = (team: Team, text: string): void => {
    deliver(team, text).catch((error: unknown) => {
      if (life.aborted || isOver(team)) return
      warn(`a message to ${team.name} was not delivered`, error)
      stop(team, `It could not be reached: ${messageOf(error)}`)
    })
  }

  /** Call a fresh planner. `isOpen` says whether what it is called for still waits; `left` is called when it still does after every try. */
  const callPlanner = (call: Call, tries = 1, isOpen: () => boolean = () => true, left: () => void = () => undefined): void => {
    planners += 1
    void (async (): Promise<void> => {
      try {
        for (let times = 0; times < tries && isOpen(); times += 1) {
          await once({
            role: settings.planner,
            label: `planner: ${call.kind}${'team' in call ? ` ${call.team}` : ''}`,
            content: async () => {
              await refreshRules()
              const standing = teams.filter(team => team.ended === undefined).toSorted((a, b) => a.order.length - b.order.length)
              const text = plannerCallText(settings, {
                task,
                pictures,
                said: saidText(said, undefined, limits.userChars),
                rules,
                teams: teamsText(standing.map(lineOf), limits.teamsListed),
                checks: [...checks.values()].map(check => `\`${check.name}\`, for \`${check.teams}\`: \`${check.command}\``),
              }, call)
              return [{ type: 'text', text }]
            },
            back: true,
            order: [],
            held: () => false,
            known: (id) => { seats.set(id, { call, isOpen, nudges: 0 }) },
            isOpen,
          })
          await refreshRules()
        }
      } catch (error: unknown) {
        warn(`a planner called for ${call.kind} could not do it`, error)
      }
      if (!life.aborted && isOpen()) left()
      planners -= 1
      checkOver()
    })()
  }

  /** Tell everybody who waits for a team that it is over. */
  const release = (team: Team): void => {
    for (const other of teams) {
      if (!other.waitsFor.delete(team)) continue
      save(other)
      if (!isOver(other)) tell(other, waitedForText(team.name, team.folder, team.ended))
    }
    checkOver()
  }

  const stop = (team: Team, words: string): void => {
    team.stopped = words.length === 0 ? 'It wrote nothing.' : bound(words, limits.accountChars)
    files.record(team.name, 'Stopped before it handed in', team.stopped)
    save(team)
    if (team.hirer !== undefined) {
      tell(team.hirer, stoppedText(settings, team.name, words.length === 0 ? '' : team.stopped))
      return
    }
    callPlanner(
      { kind: 'stopped', team: team.name, goal: team.goal, words: words.length === 0 ? '' : team.stopped },
      1,
      () => team.stopped !== undefined && !isOver(team),
      () => { end(team, undefined, 'It stopped, and the planner that was called neither wrote to it nor ended it.') },
    )
  }

  /** End the work on a team and on every team below it. `by` is who wanted it; undefined when it follows from something else. */
  const end = (team: Team, by: By | undefined, why: string): void => {
    for (const hire of team.hires) {
      if (!isOver(hire)) end(hire, undefined, `The work on \`${team.name}\` was ended: ${why}`)
    }
    team.ended = why
    team.lies = undefined
    team.stopped = undefined
    team.waitsFor.clear()
    asking.delete(team)
    files.record(team.name, `Ended${by === undefined ? '' : ` by ${nameOf(by)}`}`, why)
    save(team)
    if (team.id !== undefined) {
      try {
        ctx.subagents.interrupt(team.id, authority)
      } catch (error: unknown) {
        warn(`${team.name} could not be interrupted`, error)
      }
    }
    places.look()
    if (by !== undefined && team.hirer !== undefined && by !== team.hirer && !isOver(team.hirer)) {
      tell(team.hirer, endedText(settings, team.name, nameOf(by), why))
    }
    release(team)
  }

  /** Take a team's result for good. */
  const finish = (team: Team): void => {
    team.lies = undefined
    team.taken = undefined
    team.missing = undefined
    go(team, 'done', stateGoals.taken)
    release(team)
  }

  /** Send a result back with what is missing. */
  const refuse = (team: Team, by: string, found: string, missing: string): void => {
    team.lies = undefined
    team.taken = undefined
    team.missing = missing
    team.nudges = 0
    files.record(team.name, `Not taken by ${by}`, `${found}${missing === found ? '' : `\n\nMissing: ${missing}`}`)
    go(team, 'planning', stateGoals.missing(missing))
    tell(team, refusedText(settings, { by, found, missing, role: team.role }))
  }

  /** Have a planner look at a result. */
  const look = (team: Team): void => {
    const number = team.handIns
    team.lies = 'planner'
    go(team, 'judging', stateGoals.looking)
    callPlanner(
      {
        kind: 'look',
        team: team.name,
        goal: team.goal,
        folder: team.folder,
        account: team.result ?? '',
        checks: team.checks.map(check => check.name),
        taken: team.taken === undefined || team.hirer === undefined ? undefined : { by: team.hirer.name, found: team.taken },
        earlier: [...team.looks],
      },
      LOOKS_ASKED,
      () => team.lies === 'planner' && team.handIns === number,
      () => {
        const found = 'The planners that were called said nothing about it, so it counts as taken.'
        files.record(team.name, 'Taken without a look', found)
        finish(team)
        if (team.hirer !== undefined) tell(team.hirer, lookedText(team.name, found, undefined, leftOf(team.hirer).atWork.length === 0))
      },
    )
  }

  /** Run the checks on a result; when they let it through, whoever hired the team gets it. */
  const examine = async (team: Team): Promise<void> => {
    const number = team.handIns
    const results: CheckFound[] = []
    for (const check of [...checks.values()].filter(one => isFor(one.teams, team.name))) {
      const { kind, found } = await checkTurns(() => runCheck(ctx.shell, check, {
        team: team.name,
        result: join(workdir, team.folder),
        workdir,
        timeoutMs: settings.checks.timeoutMs,
        outputChars: settings.checks.outputChars,
        signal: life,
      }))
      // Its work was ended, or its goal changed, while the check ran.
      if (life.aborted || team.lies !== 'checks' || team.handIns !== number) return
      if (kind === 'broken') {
        files.record(team.name, `The check \`${check.name}\` failed itself`, found)
        if (!broken.has(check.name)) callPlanner({ kind: 'broken', team: team.name, check: check.name, command: check.command, found })
        broken.add(check.name)
        continue
      }
      results.push({ name: check.name, passed: kind === 'passed', found })
    }
    team.checks = results
    const refusals = results.filter(check => !check.passed)
    for (const { name } of results.filter(check => check.passed)) team.refusals.delete(name)
    if (refusals.length === 0) {
      if (team.hirer === undefined) {
        look(team)
        return
      }
      team.lies = 'hirer'
      go(team, 'judging', stateGoals.opening(team.hirer.name))
      tell(team.hirer, handedInText(settings, {
        team: team.name,
        goal: team.goal,
        account: team.result ?? '',
        folder: team.folder,
        checks: results.map(check => check.name),
        times: team.handIns,
      }))
      return
    }
    const found = refusals.map(check => `\`${check.name}\`: ${check.found}`).join('\n\n')
    refuse(team, refusals.length === 1 ? 'A check of this job' : 'The checks of this job', found, found)
    for (const { name, found: last } of refusals) {
      const times = (team.refusals.get(name) ?? 0) + 1
      team.refusals.set(name, times)
      if (times % settings.checks.refusalsBeforePlanner === 0) callPlanner({ kind: 'refused', team: team.name, check: name, times, found: last })
    }
  }

  const nudgeFor = (team: Team): string | undefined => {
    if (isOver(team) || team.lies !== undefined || asking.has(team) || isHeld(team)) return undefined
    const left = leftOf(team)
    if (!isDue(left) && left.atWork.length + team.waitsFor.size > 0) return undefined
    if (team.nudges >= settings.idleNudges) return undefined
    team.nudges += 1
    return nudgeText(settings, leftNames(left))
  }

  /** Give an agent that began as a worker the model of the managers, from its next request on. */
  const manageOnRoute = async (team: Team): Promise<void> => {
    const { route } = settings.manager
    if (route === undefined || team.id === undefined) return
    await ctx.subagents.selectModel(team.id, route, authority, life).catch((error: unknown) => { warn(`${team.name} manages with the model of a worker`, error) })
  }

  const hire = async (by: Team | 'planner' | undefined, goal: string): Promise<string> => {
    const hirer = by === 'planner' ? undefined : by
    if (hirer === undefined) {
      await refreshRules()
      if (rules.job.length === 0) throw new PlannedTeamsError(`Write \`${settings.dir}/${JOB_FILE}\` first: everybody you hire is given it.`, 'TEAM_NO_JOB')
      if (rules.measure.length === 0) throw new PlannedTeamsError(`Write \`${settings.dir}/${MEASURE_FILE}\` first: whoever divides the work goes by it.`, 'TEAM_NO_JOB')
    } else {
      assertOpen(hirer)
      if (hirer.order.length >= deepest) throw new PlannedTeamsError('You are at the deepest level of teams and cannot hire. Make it yourself.', 'TEAM_TOO_DEEP')
    }
    const hires = hirer?.hires ?? firsts
    const parts = hirer?.answer?.parts ?? []
    const makes = partsMeant(goal, parts, hirer === undefined ? '' : ownName(hirer))
    const own = nameFrom(makes.length === 1 ? makes[0] ?? goal : goal, new Set(hires.map(ownName)))
    const open = hirer === undefined ? [] : leftOf(hirer).toHire
    const team = newTeam({
      name: hirer === undefined ? own : `${hirer.name}/${own}`,
      order: [...hirer?.order ?? [], hires.length + 1],
      hirer,
      folder: `${hirer?.folder ?? settings.workDir}/${own}`,
      makes,
      goal: bound(goal.trim(), limits.goalChars),
      stateGoal: stateGoals.asked,
    })
    hires.push(team)
    teams.push(team)
    if (hirer?.role === 'worker') {
      // Its file is a folder now, and it manages from here on, with the model of the managers.
      hirer.role = 'manager'
      files.record(hirer.name, 'Became a folder', `It hired for \`${ownName(team)}\`.`)
      void manageOnRoute(hirer)
    }
    files.record(team.name, `Hired by ${hirerOf(team)}`, team.goal)
    save(team)
    if (hirer !== undefined) {
      hirer.nudges = 0
      goToWork(hirer)
    }
    const asks = isToAsk(team)
    launch(team, asks)
    return hiredText(settings, { team: team.name, parts: makes, asked: asks, unknown: makes.length === 0 ? open : [] })
  }

  const changeGoal = (team: Team, by: By, goal: string): void => {
    const old = team.goal
    const wasDone = team.state === 'done'
    team.goal = bound(goal.trim(), limits.goalChars)
    files.record(team.name, `Goal changed by ${nameOf(by)}`, team.goal)
    team.looks.length = 0
    team.refusals.clear()
    team.nudges = 0
    // Before its agent starts nobody has to be told: the question and the first message take the goal as it is then.
    if (team.id === undefined && !wasDone && !before.has(team)) {
      save(team)
      return
    }
    team.lies = undefined
    team.taken = undefined
    team.missing = undefined
    go(team, 'planning', stateGoals.changed)
    if (wasDone) {
      for (const [index, up] of above(team).toReversed().entries()) {
        const isJoined = up.state === 'done' || up.lies !== undefined
        if (isJoined) {
          up.lies = undefined
          up.taken = undefined
          go(up, 'planning', stateGoals.reopened(team.name))
        }
        if ((isJoined || index === 0) && up !== by) tell(up, reopenedText(settings, team.name, nameOf(by)))
      }
    }
    if (by !== 'planner' && by !== 'user') goToWork(by)
    tell(team, changedGoalText(settings, nameOf(by), old, team.goal))
  }

  const setPaused = (team: Team, paused: boolean, byUser: boolean): void => {
    team.paused = paused
    if (paused && byUser) heldByUser.add(team)
    else heldByUser.delete(team)
    save(team)
    if (paused) return
    for (const goOn of held) goOn()
    held.clear()
    places.look()
    // An agent whose turn ended during the pause was not sent back to what is left to do.
    for (const one of teams) {
      if ((one !== team && !above(one).includes(team)) || one.id === undefined || awake.has(one) || (mail.get(one) ?? 0) > 0) continue
      const text = nudgeFor(one)
      if (text !== undefined) tell(one, text)
    }
  }

  /** Whether anybody works, waits for the user, or is about to be woken. */
  const isMoving = (): boolean => planners + asking.size + outages.pausing > 0 || teams.some(team => !isOver(team)
    && (heldByUser.has(team) || team.lies === 'checks'
      || (!isHeld(team) && (awake.has(team) || starting.has(team) || (mail.get(team) ?? 0) > 0))))

  /**
   * Nobody works and nobody is about to be woken, but the work is not over: everybody who rests waits for somebody who
   * rests as well. What an agent put on hold goes on now. If that wakes nobody, whoever left something undone counts as
   * stopped, the deepest first, so that whoever hired it is told.
   */
  const breakStandstill = (): void => {
    for (const team of teams) {
      if (team.paused && !isOver(team)) setPaused(team, false, false)
    }
    if (isMoving()) return
    const resting = teams.filter(team => !isOver(team) && team.lies === undefined && team.stopped === undefined)
    const undone = resting.filter(team => isDue(leftOf(team)))
    const due = undone.length > 0 ? undone : resting
    for (const team of due) {
      if (!due.some(other => above(other).includes(team))) stop(team, wrote.get(team) ?? '')
    }
  }

  files.replace(USER_FILE, userText(task, said))

  return {
    get hasTeams() { return teams.length > 0 },
    teamOf: id => byId.get(id),
    seatOf: id => seats.get(id),
    isAsker: id => askers.has(id),
    refreshRules,
    nudgeFor,
    hire,

    split(team) {
      assertOpen(team)
      if (team.order.length >= deepest) throw new PlannedTeamsError('You are at the deepest level of teams and cannot hire. Make it yourself.', 'TEAM_TOO_DEEP')
      const wasWorker = team.role === 'worker'
      asking.add(team)
      team.nudges = 0
      void (async (): Promise<void> => {
        const answer = await askAbout(team)
        asking.delete(team)
        if (isOver(team)) return
        takeAnswer(team, answer)
        if (wasWorker && team.role === 'manager') await manageOnRoute(team)
        tell(team, splitText(settings, partLines(team), answer.together))
      })().catch((error: unknown) => { warn(`it could not be asked what ${team.name} is made of`, error) })
      return 'It is asked what your goal is made of. The answer comes as a message.'
    },

    handIn(team, account) {
      assertOpen(team)
      const left = leftOf(team)
      if (isAnythingLeft(left)) return { endsTurn: !isDue(left), text: notYetText(settings, leftNames(left)) }
      team.handIns += 1
      team.nudges = 0
      team.result = bound(account.trim(), limits.accountChars)
      team.lies = 'checks'
      team.waitsFor.clear()
      files.record(team.name, `Handed in for the ${team.handIns}. time`, team.result)
      go(team, 'judging', stateGoals.checking)
      examine(team).catch((error: unknown) => {
        if (life.aborted || isOver(team)) return
        warn(`the checks could not run on ${team.name}`, error)
        team.lies = undefined
        stop(team, `The checks could not run on its result: ${messageOf(error)}`)
      })
      return { endsTurn: true, text: 'Handed in. You get a message if something is missing.' }
    },

    judge(by, name, found, missing) {
      const team = find(name)
      if (by !== 'planner' && team.hirer !== by) throw new PlannedTeamsError(`\`${team.name}\` was hired by \`${hirerOf(team)}\`, who judges it.`, 'TEAM_NOT_YOURS')
      if (team.lies !== (by === 'planner' ? 'planner' : 'hirer')) {
        throw new PlannedTeamsError(`There is no result of \`${team.name}\` for you to judge now: it is ${lineOf(team).standing}.`, 'TEAM_NOT_HANDED_IN')
      }
      const saw = bound(found.trim(), limits.foundChars)
      const lacks = missing === undefined || missing.trim().length === 0 ? undefined : bound(missing.trim(), limits.foundChars)
      if (by !== 'planner') by.nudges = 0
      if (lacks !== undefined) {
        refuse(team, nameOf(by), saw, lacks)
        if (by === 'planner') {
          team.looks.push(lacks)
          if (team.hirer !== undefined) tell(team.hirer, lookedText(team.name, saw, lacks, false))
        }
        return `\`${team.name}\` was told. ${by === 'planner' ? 'It is looked at again when it hands in.' : 'You get a message when it hands in again.'}`
      }
      files.record(team.name, `Taken by ${nameOf(by)}`, saw)
      if (by !== 'planner' && team.order.length <= settings.plannerLooks) {
        team.taken = saw
        look(team)
        return takenText(team.name, true, leftNames(leftOf(by)))
      }
      finish(team)
      if (by !== 'planner') return takenText(team.name, false, leftNames(leftOf(by)))
      if (team.hirer !== undefined) {
        tell(team.hirer, lookedText(team.name, saw, undefined, !isAnythingLeft(leftOf(team.hirer))))
      }
      return `\`${team.name}\` is done.`
    },

    waitFor(team, name) {
      assertOpen(team)
      const other = find(name)
      if (isOver(other)) return { endsTurn: false, text: waitedForText(other.name, other.folder, other.ended) }
      if (needs(other, team)) throw new PlannedTeamsError(`\`${other.name}\` cannot be done before you are, so you would both wait. Settle with it by message what each of you goes by.`, 'TEAM_CIRCLE')
      team.waitsFor.add(other)
      save(team)
      return { endsTurn: true, text: `You get a message when \`${other.name}\` is done.` }
    },

    change(by, name, { goal, paused, end: why }) {
      const team = find(name)
      if (typeof by !== 'string' && !above(team).includes(by)) throw new PlannedTeamsError(`\`${team.name}\` does not work for you. Write to it, or to \`${hirerOf(team)}\`.`, 'TEAM_NOT_YOURS')
      if (team.ended !== undefined) throw new PlannedTeamsError(`The work on \`${team.name}\` was ended already.`, 'TEAM_OVER')
      if (typeof by !== 'string') by.nudges = 0
      if (why !== undefined) {
        end(team, by, bound(why.trim(), limits.foundChars))
        return `The work on \`${team.name}\` is ended${team.hires.length === 0 ? '' : ', with everybody it hired'}. What it made is still in \`${team.folder}\`.`
      }
      const changed: string[] = []
      if (goal !== undefined) {
        changeGoal(team, by, goal)
        changed.push(`\`${team.name}\` has its new goal.`)
      }
      if (paused !== undefined) {
        if (paused !== team.paused) setPaused(team, paused, by === 'user')
        changed.push(paused ? `\`${team.name}\` is held, with everybody it hired, until it is let go on.` : `\`${team.name}\` goes on.`)
      }
      return changed.join(' ')
    },

    async setCheck({ refuses, ...check }) {
      const { kind, found } = await checkTurns(() => runCheck(ctx.shell, check, {
        team: 'example',
        result: resolvePath(workdir, refuses),
        workdir,
        timeoutMs: settings.checks.timeoutMs,
        outputChars: settings.checks.outputChars,
        signal: life,
      }))
      if (kind !== 'refused') {
        const what = kind === 'passed' ? `It let \`${refuses}\` through, which it has to refuse.` : 'It failed itself, so it can tell nothing.'
        throw new PlannedTeamsError(`The check was not added. ${what} It refuses with exit code ${REFUSE_CODE}.${found.length === 0 ? '' : `\n\n${found}`}`, 'CHECK_LETS_ALL_PASS')
      }
      checks.set(check.name, check)
      broken.delete(check.name)
      files.replace(CHECKS_FILE, `${JSON.stringify([...checks.values()], undefined, 2)}\n`)
      return `\`${check.name}\` refused \`${refuses}\` as it should, and looks from now on at every result handed in by \`${check.teams}\`. It said: ${found}`
    },

    dropCheck(name) {
      if (!checks.delete(name)) return `There is no check named \`${name}\`.`
      broken.delete(name)
      files.replace(CHECKS_FILE, `${JSON.stringify([...checks.values()], undefined, 2)}\n`)
      return `\`${name}\` is taken out.`
    },

    async say(to, text) {
      const own = byId.get(brandString<SessionId>(to))
      if (own !== undefined) {
        if (!isOver(own)) await deliver(own, text)
        return
      }
      const team = to === PLANNER ? undefined : find(to)
      const now = new Date()
      said.push({ at: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, to: team?.name, text })
      files.replace(USER_FILE, userText(task, said))
      if (team === undefined || isOver(team)) {
        callPlanner({ kind: 'said', text: team === undefined ? text : `About \`${team.name}\`, which is ${lineOf(team).standing}: ${text}` })
        return
      }
      files.record(team.name, 'The user says', text)
      await deliver(team, text)
    },

    hireForUser: (goal, under) => hire(under === undefined ? undefined : find(under), goal),

    async takeUp() {
      const read = await readTeams(dir)
      if (read.length === 0) throw new PlannedTeamsError(`${dir} holds no team, so there is no work to continue.`, 'TEAM_NOTHING_TO_CONTINUE')
      await refreshRules()
      for (const check of await readChecks(dir)) checks.set(check.name, check)
      said.push(...await readSaid(dir))
      teams.push(...fromFiles(read))
      firsts.push(...teams.filter(team => team.hirer === undefined))
      for (const team of teams) {
        if (team.role !== 'manager' || isOver(team)) continue
        matchHires(team)
        goToWork(team)
      }
      // Who put a team on hold is not in its file, so it waits for the user.
      for (const team of teams) if (team.paused) heldByUser.add(team)
      files.replace(USER_FILE, userText(task, said))
      for (const team of teams) {
        if (isOver(team)) continue
        const old = read.find(file => file.team === team.name)
        const wasBegun = old !== undefined && (old.state !== 'planning' || old.answer !== undefined || old.missing !== undefined)
        if (wasBegun) {
          const { state: standing, missing, result } = old
          before.set(team, beforeText(settings, { team: team.name, standing, missing, result }))
        }
        launch(team, !wasBegun && isToAsk(team))
      }
      checkOver()
    },

    async goOn(team, signal) {
      while (isHeld(team) && !isOver(team) && !signal.aborted) {
        await new Promise<void>((goOn) => {
          held.add(goOn)
          signal.addEventListener('abort', () => { goOn() }, { once: true })
        })
      }
    },

    noticeFor(team, step) {
      const isFirst = !briefed.has(team)
      briefed.add(team)
      const old = team.rules
      team.rules = rules
      const notices = [
        ...isFirst || step > 1 || isOver(team)
          ? []
          : [reminderText(settings, {
            team: team.name,
            goal: team.goal,
            state: team.state,
            stateGoal: team.stateGoal,
            role: team.role,
            missing: team.missing,
            parts: partLines(team),
            hires: team.hires.filter(hire => hire.ended === undefined)
              .map(hire => hire.lies === 'hirer' ? { ...lineOf(hire), standing: 'handed in, and waits for you to open and judge it' } : lineOf(hire)),
            waitsFor: namesOf([...team.waitsFor]),
          })],
        ...old === undefined || (old.job === rules.job && old.measure === rules.measure && old[team.role] === rules[team.role])
          ? []
          : [changedRulesText(settings, team.role, old, rules)],
      ]
      return notices.length === 0 ? undefined : notices.join('\n\n')
    },

    woke(team) {
      awake.add(team)
      if (!nudged.delete(team)) team.nudges = 0
      if (team.stopped !== undefined) {
        team.stopped = undefined
        save(team)
      }
      if (team.role === 'worker' && team.lies === undefined && !isOver(team)) goToWork(team)
    },

    rested(team, lastWords) {
      awake.delete(team)
      wrote.set(team, lastWords)
      if (team.id === undefined || isOver(team) || team.lies !== undefined || team.stopped !== undefined) return
      if (asking.has(team) || isHeld(team) || (mail.get(team) ?? 0) > 0) return
      const failure = outages.of(team.id)
      if (failure !== undefined && failure.canPass && failure.times < settings.outage.times) {
        // The pause ends early, with a rejection, when a message brought the agent back and its model answered.
        outages.pause(team.id, failure.times, life).then(() => { tell(team, GO_ON_TEXT) }, () => undefined)
        return
      }
      const text = failure === undefined ? nudgeFor(team) : undefined
      if (text !== undefined) {
        nudged.add(team)
        tell(team, text)
        return
      }
      if (failure === undefined && leftOf(team).atWork.length + team.waitsFor.size > 0) return
      stop(team, failure?.message ?? lastWords)
    },

    async whenOver(signal) {
      let quiet = 0
      // This also keeps the program alive: Node ends one in which nothing is pending, as when every team is on hold.
      const looking = setInterval(() => {
        quiet = isMoving() ? 0 : quiet + 1
        // Twice in a row, because an agent takes a moment to wake after its message has arrived.
        if (quiet < 2) return
        quiet = 0
        breakStandstill()
      }, settings.standstillMs)
      try {
        while (!isFinished() && !signal.aborted) {
          await new Promise<void>((goOn) => {
            untilOver.add(goOn)
            signal.addEventListener('abort', () => { goOn() }, { once: true })
          })
        }
      } finally {
        clearInterval(looking)
      }
      await files.written()
    },

    saved: () => files.written(),

    async written() {
      await lanes.idle()
      await files.written()
    },
  }
}
