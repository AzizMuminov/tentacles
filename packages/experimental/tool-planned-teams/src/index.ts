/**
 * Teams that work from a plan folder, and that open further teams while the work goes on.
 *
 * The agent nobody hired is the planner: it writes a plan folder and calls the plan tool. The plugin checks the
 * folder and, for that first planner, works the plan inside the same call: every plan team gets a manager for its
 * first goal, a goal that a judge found reached starts the next one with a fresh manager, and a fresh planner is
 * called back when goal lists end. The call returns, and ends the planner's turn, when nothing is left to start; with
 * `stayOpen` it goes on until the turn is ended from outside.
 *
 * With `continuePlan` the plan folder holds a plan whose work was stopped part-way. No planner writes a plan and
 * no model is asked: the plan is taken up before the first agent's first step, from the standing its `results/` and
 * `requests/` folders record.
 *
 * Whoever divides a task says what can be seen inside each piece, and the plugin decides from that who gets it: a
 * piece with two or more things inside becomes a team with a manager of its own, any other goes to one worker. A line
 * of the user opens a request with a fresh manager, who says what it is about and divides it in the same way.
 *
 * A hand-over first asks its caller to check its own result against its expected results; only a check without open
 * results goes to a judge. Before the judge looks, the version is put together with the newest accepted versions of
 * all other parts in a folder of its own. Every review is a fresh judge session.
 *
 * Every agent with a task of the plan keeps that task as the goal of its own Session (`ctx.goals`): the goal is
 * complete only when a judge found every expected result reached, and blocked while the agent has stopped with the
 * task open. The plugin keeps every such goal disarmed, so no goal-round driver continues an agent of the plan.
 *
 * One plugin instance holds all state. An agent gets the tools of its role when it is created, in a scope of its
 * own, by the Session id the plugin reserved before starting it.
 * @module
 */

import { statSync } from 'node:fs'

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { ContentBlock, ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'planned-teams': { kind: 'planned-teams' } & ContextFormed
  }
}

// Type-only: the `goals` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-goal'
import type { SessionId } from '@deepseek-ai/dsh-session'
// Type-only: the `shell` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-shell'
import { ROOT_AGENT_NAME } from '@deepseek-ai/dsh-subagent'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
// Type-only: the `workingDirectory` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-working-directory'

import { attachedFiles } from './attached.ts'
import { attendAgents } from './attending.ts'
import { createBoard } from './board.ts'
import type { Board } from './board.ts'
import { createBriefs } from './briefs.ts'
import { createColony, messageOf, rankOf, textOf } from './colony.ts'
import { createCommands } from './commands.ts'
import { PlannedTeamsError } from './error.ts'
import { createFolders } from './folders.ts'
import { createHeavy } from './heavy.ts'
import { bringBack, keptPlan } from './kept.ts'
import { createLines } from './lines.ts'
import type { Lines } from './lines.ts'
import { createLists } from './lists.ts'
import type { Asked } from './lists.ts'
import { watchOutside } from './outside.ts'
import { createPieces } from './pieces.ts'
import type { Pieces } from './pieces.ts'
import { readPlan } from './plan.ts'
import type { Plan, PlanRules } from './plan.ts'
import { createReviews } from './reviews.ts'
import type { Reviews } from './reviews.ts'
import { PLUGIN, resolve } from './settings.ts'
import { createShowing } from './showing.ts'
import { readStanding } from './standing.ts'
import { createStarts } from './starts.ts'
import { createStillness } from './stillness.ts'
import { notContinuableText, planProblemsText, rootUnreadText } from './texts.ts'
import { createTools } from './tools.ts'
import { takeTypedLines } from './typed-lines.ts'

export { PlannedTeamsError } from './error.ts'
export type { PlannedTeamsErrorCode } from './error.ts'

/** Plugin name used by the Loader. */
export const name = PLUGIN

/** Services every instance needs. */
export const inject = ['tools', 'subagents', 'workingDirectory', 'goals', 'shell']

/** How the agents of one role are started. */
export interface RoleConfig {
  /** Preset the role's agents are composed from. */
  agentPreset: string
  /** Model provider for the role's agents; set together with `model`, or leave both out to use those of the agent that starts them. */
  provider?: string
  /** Model for the role's agents; set together with `provider`. */
  model?: string
}

/** Plugin configuration. */
export interface Config {
  /** Subagent provider every agent is started through. Default `spawn`. */
  subagentProvider?: string
  /** Plan folder, relative to the planner's working directory or absolute. Default `plan`. */
  planDir?: string
  /** The planner: the agent nobody hired, and every planner called back when goal lists end. */
  planner: RoleConfig
  /** Managers: one per plan goal, per request, and per piece that is several things. */
  manager: RoleConfig
  /** Workers: one per piece that is not. */
  worker: RoleConfig
  /** Judges; every review starts a fresh one. */
  judge: RoleConfig
  /** Agents that look up the answer to a question nobody at work could be asked. Default: as `judge`. */
  answerer?: RoleConfig | undefined
  /** Names of the tools this plugin registers. */
  tools?: {
    /** Hands the plan folder over. Default `submit_plan`. */
    plan?: string
    /** A manager says what a request is about. Default `take_on`. */
    takeOn?: string
    /** A manager gives out its goal. Default `divide`. */
    divide?: string
    /** A worker gives out a part of its task. Default `hire`. */
    hire?: string
    /** Hands over the result of a task. Default `handover`. */
    handover?: string
    /** A judge reads what the maker says. Default `maker_account`. */
    account?: string
    /** Asks a question, asks for something, or leaves a finding. Default `post`. */
    post?: string
  }
  /** Name of the tool agents write to each other with; a message to the planner through it is refused. Default `send_message`. */
  messageTool?: string
  /**
   * The most pieces of one divider that are at work at a time; further pieces wait and start as others end.
   * Default 10.
   */
  teamSize?: number
  /**
   * The most teams agents open under one request. Once that many are open, a further piece goes to one worker,
   * whatever can be seen inside it, and `PAGE.md` in the plan folder says so.
   */
  teams?: {
    /** Under a request of the user. Default 10. */
    perRequest?: number
    /** Under the first task. Default 40. */
    firstTask?: number
  }
  /** Reviews of one divider's pieces that run at a time. Default 2. */
  judgeSeats?: number
  /**
   * Times judges have sent one task back after which its maker is also told to consider whether it is several pieces of
   * work: a manager gives out what is still open, a worker hands over that it is several. Default 2.
   */
  missesBeforeHint?: number
  /**
   * Judge verdicts in a row that leave the same expected result of a task not reached, after which whoever gave the
   * task is told as well: the divider, who may give the task out again in another way; a planner called back for a
   * plan goal, whose change of the goal gives it to a new manager; the user, on the page, for a request. The maker
   * goes on working either way. Unset: nobody else is told.
   */
  missesBeforeWayOut?: number
  /** Times in a row an agent that ends its turn with its task open is sent back to it. Default 2. */
  idleNudges?: number
  /**
   * Milliseconds after which an agent that has ended its turn while a command it started goes on is asked about the
   * command, and again after as long. Its turn stays open until the command has ended, or until others wait for its
   * place and it has nothing to do but wait for them. Default 1200000.
   */
  commandCheckMs?: number
  /** Managers one plan goal is given before its list counts as stopped. Default 2. */
  goalAttempts?: number
  /** Times a planner is called back in one run. Default 3. */
  replans?: number
  /** What holds a plan goal back from starting. */
  gating?: {
    /**
     * Whether a goal starts only once every goal in its `needs` is reached. False starts it beside them: `needs`
     * then decides which goals start first and whose parts a team's agents are told about, and a plan whose goals
     * need each other in a circle is accepted. Default true.
     */
    needs?: boolean
  }
  /** The most plan goals at work at a time; further goals start as others end. Unset: no bound of its own. */
  goalsAtWork?: number
  /** Whether a plan without `WHOLE.md` is refused. Default false. */
  requireWhole?: boolean
  /**
   * Folder, relative to the planner's working directory, that holds the accepted versions of the parts of a plan
   * with `WHOLE.md`; no team's `part` may be it, hold it or lie in it. Default `parts`.
   */
  partsDir?: string
  /**
   * The joining command of a plan with `WHOLE.md`, run at every hand-over of a part in a folder of its own that
   * holds the new version beside the newest accepted versions of all other parts.
   */
  joining?: {
    /** Milliseconds after which a command that has not ended is stopped and counts as failed. Default 120000. */
    timeoutMs?: number
    /** The most characters shown of what the command printed; the end is kept. Default 4000. */
    outputChars?: number
  }
  /** Accepted versions kept of each part, the one in the whole included; older ones are removed. Default 3. */
  versionsKept?: number
  /** The most characters of each text. */
  limits?: {
    /** `PROJECT.md`. Default 6000. */
    projectChars?: number
    /** One `TEAM.md`, and what `WHOLE.md` says of the whole. Default 3000. */
    teamChars?: number
    /** One goal with its expected results. Default 4000. */
    goalChars?: number
    /** One note. Default 4000. */
    noteChars?: number
    /** What is passed on of a team's own `MATERIAL.md`. Default 6000. */
    materialChars?: number
    /** The task of one piece. Default 6000. */
    taskChars?: number
    /** A hand-over account, and a judge's evidence. Default 4000. */
    accountChars?: number
    /** One finding of a check or a review, and what a judge says one of its pictures shows. Default 1000. */
    findingChars?: number
    /** What the user said after seeing the result, as one agent is given it; the newest entries are kept. Unset: all of it. */
    userChars?: number
  }
  /**
   * The pictures judges take of a result, and other files they make that show it. With `keep` set, every judge
   * may name such files, at most `keep`; they are copied to
   * `results/pictures/<team>/<agent>/<review>-<reached|open>/`, and the next judge of the same agent or team is
   * pointed to them to set the result beside. A judge that names none is asked nothing more. A picture is kept
   * from any path, every other file only from inside the working directory. `maxBytes` is the largest file
   * copied, default 4194304. Without `keep` no file is asked for or kept.
   */
  judgePictures?: {
    /** Most files a judge may name and have kept of one review; unset, no file is asked for or kept. */
    keep?: number
    /** Largest file copied, in bytes. Default 4194304. */
    maxBytes?: number
  }
  /**
   * Absolute folder watched for what comes from outside the run. A `*.json` file with `{ "text", "pictures"? }`
   * holds a line of the user: `/new-team <words>`, `/stop <team, agent or request>`, `/accept <team, agent or
   * request>`, `/answer <number of a post> <text>`, or a request in plain words. `pictures` lists the paths of
   * pictures that belong to it, absolute or from the folder. What was done stands in a text file beside the moved
   * file. A file with `{ "to", "text" }` is a message for the agent with that Session id or name, delivered as a
   * message from the user. It may add `"verdict": true` for words the user said after seeing the result: they are
   * then also kept word for word in `results/USER.md` and given to every later agent of the team named in `"about"`,
   * or of every team for `"about": "whole"`; without `about` they are about the addressed agent's team. Every file
   * moves to `delivered/` or `failed/`. Unset: no folder is watched.
   */
  messagesDir?: string
  /** Milliseconds between two looks into `messagesDir`. Default 2000. */
  messagesPollMs?: number
  /**
   * Absolute folder of the pictures the run was given. Every manager, worker and judge is given the names of the
   * pictures in it when it starts, and a judge is asked to judge each expected result also by how the result looks
   * beside them. Unset: nobody is given pictures.
   */
  pictures?: string
  /**
   * Whether a plan that passed its check is worked on. False ends the planner's turn after the check, with the
   * plan folder as the only result: for reading a plan before any team starts. Default true.
   */
  startTeams?: boolean
  /**
   * Whether the plan folder holds a plan whose work was stopped part-way. True takes that plan up when the first
   * agent is given its task, without a planner and without a model request for that agent: a goal that
   * `results/STATUS.md` records as reached stays reached, and every other goal that is next in its list and waits
   * for nothing gets a fresh manager. A list whose goals were all reached before is not reported to a planner
   * again. A plan folder that fails its check, or has no such record, ends the turn with every problem named.
   * The first agent enters no step, so its turn ends as `blocked` when every goal list has ended. Default false.
   */
  continuePlan?: boolean
  /**
   * Whether the work stays open once every goal list has ended and nothing asked for is left, so that later lines of
   * the user are taken up. The first agent's turn then ends only from outside. Default false.
   */
  stayOpen?: boolean
  /** How much of the running work an agent is shown when it starts. */
  shown?: {
    /** The most teams the manager of a new request is shown; the page has all. Default 40. */
    teams?: number
    /** The most of the latest requests it is shown. Default 12. */
    requests?: number
    /** The most findings about its thing that an agent starts with. Default 5. */
    posts?: number
  }
  /**
   * File in the working directory for what holds for all work from now on: one line for each sentence of the user, or
   * of a goal of the plan, that was said to hold. Agents are given the file as project instructions when the
   * composition's plugin for those is set to read it. Default `CONTEXT.md`.
   */
  rulesFile?: string
  /**
   * Tool calls that need much of the machine: each waits until one of `count` places is free, and none but the first
   * starts while less than `freeMemoryPercent` of the memory is free. The joining command takes a place as well.
   * Unset: nothing waits.
   */
  heavy?: {
    /** How many run at a time. */
    count: number
    /** Which calls. */
    commands: {
      /** Regular expression that finds the tool's name. */
      tool: string
      /** Regular expression that finds the call's `command` argument. Unset: every call of the tool. */
      command?: string
    }[]
    /** Percent of the memory that has to be free. Default 10. */
    freeMemoryPercent?: number
    /** Milliseconds between two looks at the memory while a call waits for it. Default 5000. */
    pollMs?: number
  } | undefined
  /**
   * Names of tools that other plugins offer to every agent and that no agent of this composition is shown: the
   * planner, managers, workers, judges and the copies they make. A tool an agent's own scope registers, such as
   * a browser tool, is not hidden by it. Default: none.
   */
  withhold?: string[]
  /**
   * Milliseconds between two tries to start or wake an agent while the tree is at its live-agent limit. It waits in
   * line until there is a place. Default 5000.
   */
  slotWaitMs?: number
  /**
   * What is done when a model cannot be asked, after the provider's own tries: the agent keeps its task and is asked to
   * go on after a pause, and the page says since when no model has answered.
   */
  outage?: {
    /** Milliseconds until the first try. Each failure in a row doubles the pause, up to ten times as much. Default 30000. */
    pauseMs?: number
    /**
     * How often in a row an agent is asked again; it counts as stopped at the next failure. An agent whose request is
     * refused for what it holds, such as a conversation that is too long, is not asked again. Default 40, which takes
     * about three hours.
     */
    times?: number
  }
  /**
   * Milliseconds for which tasks are open and nobody is at work, after which the agents that wait, the lowest ones
   * first, are told that what they wait for will not come by itself. Default 60000.
   */
  stillMs?: number
}

const count = (): z<number> => z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)
/** Milliseconds a timer can be set to. */
const wait = (): z<number> => z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS)
/** A number that may be nought. */
const many = (): z<number> => z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER)
const role = (): z<RoleConfig> => z.object({
  agentPreset: z.string().min(1).required(),
  provider: z.string().min(1),
  model: z.string().min(1),
})

/** The fewest levels of agents below the first one that a plan needs: managers, and whoever they give work to. */
const LEAST_DEPTH = 2

/** Loader schema of {@link Config}. */
export const Config: z<Config> = z.object({
  subagentProvider: z.string().default('spawn'),
  planDir: z.string().default('plan'),
  planner: role().required(),
  manager: role().required(),
  worker: role().required(),
  judge: role().required(),
  answerer: z.union([role(), z.const(undefined)]),
  tools: z.object({
    plan: z.string().default('submit_plan'),
    takeOn: z.string().default('take_on'),
    divide: z.string().default('divide'),
    hire: z.string().default('hire'),
    handover: z.string().default('handover'),
    account: z.string().default('maker_account'),
    post: z.string().default('post'),
  }),
  messageTool: z.string().default('send_message'),
  teamSize: count().default(10),
  teams: z.object({ perRequest: many().default(10), firstTask: many().default(40) }),
  judgeSeats: count().default(2),
  missesBeforeHint: count().default(2),
  missesBeforeWayOut: count(),
  idleNudges: many().default(2),
  commandCheckMs: wait().default(1_200_000),
  goalAttempts: count().default(2),
  replans: many().default(3),
  gating: z.object({ needs: z.boolean().default(true) }),
  goalsAtWork: count(),
  requireWhole: z.boolean().default(false),
  partsDir: z.string().min(1).default('parts'),
  joining: z.object({
    timeoutMs: z.number().step(1).min(1000).max(MAX_TIMER_DELAY_MS).default(120_000),
    outputChars: count().default(4000),
  }),
  versionsKept: count().default(3),
  limits: z.object({
    projectChars: count().default(6000),
    teamChars: count().default(3000),
    goalChars: count().default(4000),
    noteChars: count().default(4000),
    materialChars: count().default(6000),
    taskChars: count().default(6000),
    accountChars: count().default(4000),
    findingChars: count().default(1000),
    userChars: count(),
  }),
  judgePictures: z.object({ keep: count(), maxBytes: count().default(4194304) }),
  messagesDir: z.string(),
  messagesPollMs: wait().default(2000),
  pictures: z.string(),
  withhold: z.array(String).default([]),
  startTeams: z.boolean().default(true),
  continuePlan: z.boolean().default(false),
  stayOpen: z.boolean().default(false),
  shown: z.object({ teams: count().default(40), requests: count().default(12), posts: many().default(5) }),
  rulesFile: z.string().min(1).default('CONTEXT.md'),
  heavy: z.union([z.object({
    count: count().required(),
    commands: z.array(z.object({ tool: z.string().min(1).required(), command: z.string().min(1) })).required(),
    freeMemoryPercent: z.number().min(0).max(100).default(10),
    pollMs: wait().default(5000),
  }), z.const(undefined)]),
  slotWaitMs: wait().default(5000),
  outage: z.object({ pauseMs: wait().default(30_000), times: many().default(40) }),
  stillMs: wait().default(60_000),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Everything the user wrote in these messages, one message after the other. */
function saidIn(messages: readonly UserMessage[]): readonly ContentBlock[] {
  return messages
    .flatMap(({ source, content }) => source.kind === 'user' ? [content] : [])
    .flatMap((content, index): readonly ContentBlock[] => index === 0 ? content : [{ type: 'text', text: '\n\n' }, ...content])
}

/** The user's words with the pictures that came with them; what cannot be found of those is told to the user. */
function beginning(ctx: Context, content: readonly ContentBlock[]): Asked {
  const text = textOf(content)
  try {
    return { text, pictures: attachedFiles(ctx, content), notices: [] }
  } catch (error: unknown) {
    return {
      text, pictures: [],
      notices: [{ text: `The pictures that came with your first words did not reach the teams: ${messageOf(error)}`, how: 'Send them once more with a new line.' }],
    }
  }
}

/**
 * Install planned teams.
 * @param ctx - host context.
 * @param config - plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolve(config)
  if (settings.pictures !== undefined && !statSync(settings.pictures, { throwIfNoEntry: false })?.isDirectory()) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: pictures names ${settings.pictures}, which is not a folder`)
  }
  const { tools, limits } = settings
  const rules: PlanRules = { needsGate: settings.needsGate, requireWhole: settings.requireWhole, reserved: [settings.partsDir] }
  const life = new AbortController()
  /** Settles once the work on the plan has ended and what is known of it is on disk. */
  let work: Promise<void> = Promise.resolve()
  ctx.effect(() => async () => {
    life.abort(/* plain-error: unload reason of the plugin's own signal; work it cuts short is recorded as text. */ new Error(`${PLUGIN} was unloaded`))
    // A process that was sent a signal exits as soon as everything is unloaded.
    await work
  }, `${PLUGIN}.life`)

  const colony = createColony(ctx, settings, life.signal)
  const heavy = settings.heavy === undefined
    ? undefined
    : createHeavy(colony, settings.heavy, (id) => {
      const judging = reviews.judges.get(id)
      if (judging !== undefined) return rankOf(judging.seat, 'judge')
      const seat = colony.seats.get(id)
      return seat === undefined ? undefined : rankOf(seat, 'woken')
    })
  const showing = createShowing(colony, heavy?.places)
  const briefs = createBriefs(colony, showing)
  const starts = createStarts(colony, briefs)
  const folders = createFolders(colony)
  const commands = createCommands(ctx)
  /** Agents that keep their place for a command while they only wait for others. */
  const keeping = new Map<SessionId, () => void>()
  // These four call each other, and only once `apply` has returned.
  const reviews: Reviews = createReviews(colony, briefs, starts, {
    ownerNeeded: (...given) => lines.ownerNeeded(...given),
    versionIn: (...given) => { lines.versionIn(...given) },
    requestStuck: (...given) => { lines.requestStuck(...given) },
  })
  const lines: Lines = createLines(colony, briefs, starts, folders, showing, {
    board: () => board, reviews: () => reviews, pieces: () => pieces,
  })
  const board: Board = createBoard(colony, starts, lines.needed, showing.page)
  const pieces: Pieces = createPieces(colony, starts, {
    asked: lines.asked, hold: lines.hold, leftOut: lines.leftOut, alone: lines.alone, runsCommand: seat => commands.running(seat.id),
  })
  const shell = heavy?.shell(ctx.shell) ?? ctx.shell
  const look = createStillness(colony, starts, heavy?.places, keeping)
  const lists = createLists(colony, { starts, reviews, folders, lines, showing, shell, look }, rules)
  /** Whether a plan is being taken up or worked on. */
  let isBusy = false
  const direct: typeof lists.direct = (...given) => {
    // Set before anything is waited for: two Sessions of one process can come here at the same moment.
    if (isBusy) throw new PlannedTeamsError('A plan is already being worked on.', 'PLAN_RUNNING')
    isBusy = true
    const done = lists.direct(...given).finally(() => { isBusy = false })
    work = done.then(() => undefined, () => undefined).then(() => colony.records.settled())
    return done
  }

  const requireProvider = (): void => {
    const provider = ctx.subagents.getProvider(settings.provider)
    if (provider === undefined) {
      throw new PlannedTeamsError(`subagent provider "${settings.provider}" is not registered`, 'PLAN_PROVIDER_UNAVAILABLE')
    }
    const unsupported = (feature: string): PlannedTeamsError => new PlannedTeamsError(
      `subagent provider "${settings.provider}" ${feature}`,
      'PLAN_PROVIDER_UNSUPPORTED',
    )
    if (!provider.capabilities.agentPreset) throw unsupported('does not support agent preset selection')
    if (!provider.capabilities.depthLimit) throw unsupported('cannot enforce the delegation depth limit')
    if (!provider.capabilities.outputSchema) throw unsupported('does not support structured output, which judges report through')
    if (provider.inheritsParentContext) throw unsupported('inherits parent context; hired agents and judges start fresh')
    const roles = [settings.planner, settings.manager, settings.worker, settings.judge, settings.answerer]
    if (roles.some(spec => spec.route !== undefined) && !provider.capabilities.agentOptions) throw unsupported('does not support model selection for a child')
    const depth = ctx.subagents.resolveMaxDepth()
    if (depth !== undefined && depth < LEAST_DEPTH) {
      throw new PlannedTeamsError(`the subagent runtime allows ${depth} level of agents below the first one, and managers with their workers are ${LEAST_DEPTH}: raise its \`maxDepth\``, 'PLAN_PROVIDER_UNSUPPORTED')
    }
  }

  /** Check the plan folder for the agent that called the plan tool, and work the plan when that is the first agent. */
  const submit = async (agent: Agent, signal: AbortSignal): Promise<string> => {
    const first = agent.session.header.origin !== 'subagent'
    // A continued plan has no first planner: submitting it there would start every goal list from its first goal.
    /* v8 ignore next 3 -- `attendAgents` gives the tool only to an agent that writes the plan */
    if (first ? settings.continuePlan : !lists.planners.has(agent.id)) {
      throw new PlannedTeamsError(`Only the agent that writes the plan calls ${tools.plan}.`, 'PLAN_NOT_PLANNER')
    }
    const dir = lists.planRoot(agent)
    const reading = await readPlan(dir, limits, rules)
    if (reading.plan === undefined) throw new PlannedTeamsError(planProblemsText(settings.planDir, reading.problems), 'PLAN_INVALID')
    if (!first) {
      lists.resubmitted(agent.id)
      return 'The plan passed its check and is taken over.'
    }
    if (!settings.startTeams) return 'The plan passed its check. No team is started in this set-up: the plan folder is the result.'
    requireProvider()
    // From the log: a conversation that was shortened to a summary does not hold the user's messages any more.
    const events = await agent.session.readEvents()
    const asked = beginning(ctx, saidIn(events.flatMap(event => event.type === 'user/message' ? [event.data] : [])))
    return direct(agent, reading.plan, dir, asked, undefined, signal)
  }

  attendAgents(colony, {
    briefs,
    starts,
    pieces,
    commands,
    keeping,
    giveTools: createTools(colony, { reviews, pieces, lines, board }, submit),
    judges: reviews.judges,
    planners: lists.planners,
  })

  /**
   * The plan of a run that goes on. When it cannot be read, such as after a stop in the middle of a planner's change,
   * the plan as it was before that change takes its place, and the user is told.
   */
  const planToGoOn = async (dir: string, notices: Asked['notices']): Promise<Plan> => {
    const reading = await readPlan(dir, limits, rules)
    if (reading.plan !== undefined) return reading.plan
    const problems = planProblemsText(settings.planDir, reading.problems)
    const kept = keptPlan(dir)
    if (kept === undefined || (await readPlan(kept, limits, rules)).plan === undefined) throw new PlannedTeamsError(problems, 'PLAN_INVALID')
    const aside = await bringBack(dir, kept)
    const before = await readPlan(dir, limits, rules)
    /* v8 ignore next -- the same files passed the check a moment ago */
    if (before.plan === undefined) throw new PlannedTeamsError(problems, 'PLAN_INVALID')
    notices.push({
      text: `The plan could not be read when the work went on, so it is the one from before its last change. What was wrong with it: ${reading.problems.join(' ')}`,
      how: `What was there is in \`${settings.planDir}/${aside}/\`. Nothing has to be done unless that change is to be made after all.`,
    })
    return before.plan
  }

  // With `continuePlan` the first agent's turn is the work on the plan: it enters no step, so no model is asked.
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
    if (!settings.continuePlan || agent.session.header.origin === 'subagent') return next()
    const asked = beginning(ctx, saidIn(messages))
    if (asked.text.trim().length + asked.pictures.length === 0) {
      ctx.logger.warn(`${PLUGIN}: a message to the first agent that is not the user's task was left unanswered: with continuePlan that agent takes no step`)
      return { kind: 'reject' }
    }
    const dir = lists.planRoot(agent)
    const plan = await planToGoOn(dir, asked.notices)
    const stood = await readStanding(dir, plan)
    if (stood.standing === undefined) throw new PlannedTeamsError(notContinuableText(settings.planDir, stood.problems), 'PLAN_NOT_CONTINUABLE')
    requireProvider()
    ctx.logger.info(`${PLUGIN}: ${await direct(agent, plan, dir, asked, stood.standing, signal)}`)
    return { kind: 'reject' }
  })

  // The planner takes no part once the plan is worked on, so a message to it would only start it again.
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name !== settings.messageTool || colony.run === undefined || exec.agent === undefined) return next()
    if (!isRecord(exec.arguments) || exec.arguments['agent'] !== ROOT_AGENT_NAME) return next()
    throw new PlannedTeamsError(rootUnreadText(ROOT_AGENT_NAME, tools), 'PLAN_ROOT_UNREAD')
  })

  takeTypedLines(colony, lines)
  if (settings.messagesDir !== undefined) watchOutside(colony, lines, settings.messagesDir)
}
