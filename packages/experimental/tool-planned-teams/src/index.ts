/**
 * Teams that work from a plan folder.
 *
 * The agent nobody hired is the planner: it writes a plan folder and calls the plan tool. The plugin checks the
 * folder and, for that first planner, runs the plan inside the same call: every plan team gets a manager for its
 * first goal, a goal that a judge found reached starts the next one with a fresh manager, and a fresh planner is
 * called back when goal lists end. The call returns, and ends the planner's turn, when nothing is left to start.
 *
 * With `continuePlan` the plan folder holds a plan whose work was stopped part-way. No planner writes a plan and
 * no model is asked: the plan is taken up before the first agent's first step, from the standing its `results/`
 * folder records.
 *
 * Managers and the agents they hire get the hire and hand-over tools. A hand-over first asks its caller to check
 * its own result against its expected results; only a check without open results goes to a judge. Each hirer's
 * hires share a fixed number of judge places, and every review is a fresh judge session.
 *
 * Every agent with a task of the plan keeps that task as the goal of its own Session (`ctx.goals`): the goal is
 * complete only when a judge found every expected result reached, and blocked while the agent has stopped with the
 * task open. The plugin keeps every such goal disarmed, so no goal-round driver continues an agent of the plan.
 *
 * One plugin instance holds all state. An agent gets the tools of its role when it is created, in a scope of its
 * own, by the Session id the plugin reserved before starting it.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'planned-teams': { kind: 'planned-teams' } & ContextFormed
  }
}

// Type-only: the `goals` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-goal'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal/types'
import { createScope } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ROOT_AGENT_NAME, SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'
// Type-only: the `shell` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-shell'
// Type-only: the `workingDirectory` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-working-directory'

import { PlannedTeamsError } from './error.ts'
import { createLanes } from './lanes.ts'
import { ACCEPTED_FILE, PICTURE_FILE, readAccepted, readPictures, reviewFolder, storePictures } from './pictures.ts'
import type { JudgePicture, PictureFolder } from './pictures.ts'
import { needsReached, startOrder } from './order.ts'
import { clock, firstLine, INDEX_FILE, indexText, readIndex, usedBy, usersOf } from './parts.ts'
import type { PartEntry } from './parts.ts'
import { goalKey, notesFor, readPlan } from './plan.ts'
import type { Plan, PlanGoal, PlanLimits, PlanRules } from './plan.ts'
import { managerName, readStanding, STATUS_FILE, statusText } from './standing.ts'
import type { GoalMark, Standing } from './standing.ts'
import { runStart } from './start-check.ts'
import { openRows, stillOpen, takeVerdict } from './stuck.ts'
import {
  ACCEPTED_ALREADY_TEXT, acceptedText, bound, briefText, GIVEN_ON_TEXT, HANDED_OVER_NO_WHOLE_TEXT, HANDED_OVER_TEXT, hintText,
  hiresAtWorkText, newVersionText, noReviewText, notContinuableText, nudgeText, openVerdictText, partNotKeptText,
  planProblemsText, reached, replanText, reviewText, rootUnreadText, selfCheckOpenText, selfCheckText, startFailedText, stoppedText,
  stuckLines, stuckText, wholePlanText, WITH_JUDGE_TEXT,
} from './texts.ts'
import type { Finding, GoalStuck, ListEnd, Review, StuckResult, Verdict, WholeForBrief, WholeForJudge } from './texts.ts'
import { readOutsideMessage, USER_FILE, userEntry, userNotes, WHOLE } from './user-notes.ts'
import type { OutsideMessage } from './user-notes.ts'
import { accept, CURRENT, putIn, repair, takeOut } from './versions.ts'
import type { Candidate } from './versions.ts'

export { PLANNED_TEAMS_ERROR_CODES, PlannedTeamsError } from './error.ts'
export type { PlannedTeamsErrorCode } from './error.ts'

/** Plugin name used by the Loader. */
export const name = 'tool-planned-teams'

/** Services every instance needs. */
export const inject = ['tools', 'subagents', 'workingDirectory', 'goals', 'shell']

/** How the agents of one role are started. */
export interface RoleConfig {
  /** Preset the role's agents are composed from. */
  agentPreset: string
  /** Model provider for the role's agents; set together with `model`, or leave both out to follow the hirer's. */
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
  /** Managers: one per plan goal, and one per hired team. */
  manager: RoleConfig
  /** Workers a manager or a worker hires. */
  worker: RoleConfig
  /** Judges; every review starts a fresh one. */
  judge: RoleConfig
  /** Names of the tools this plugin registers. */
  tools?: {
    /** Default `submit_plan`. */
    plan?: string
    /** Default `hire`. */
    hire?: string
    /** Default `handover`. */
    handover?: string
  }
  /** Name of the tool agents write to each other with; a message to the planner through it is refused. Default `send_message`. */
  messageTool?: string
  /** The most hired agents one hirer has at work at a time. Default 10. */
  teamSize?: number
  /** Reviews of one hirer's hires that run at a time. Default 2. */
  judgeSeats?: number
  /** Misses of one task after which the advice to hire a team is added. Default 2. */
  missesBeforeHint?: number
  /**
   * Judge verdicts in a row that leave the same expected result of a task not reached, after which whoever gave the
   * task is told as well: the hirer, who may hire in the agent's place through the hire tool's `replaces`, or a
   * planner called back for a plan goal, whose change of the goal gives it to a new manager. The maker goes on
   * working either way. Unset: nobody else is told, and the hire tool has no `replaces`.
   */
  missesBeforeWayOut?: number
  /** Times in a row an agent that ends its turn with its task open is sent back to it. Default 2. */
  idleNudges?: number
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
  /** The start check of a plan whose `WHOLE.md` names a `start` command, run after each plan goal's hand-over was put in the whole. */
  startCheck?: {
    /** Milliseconds after which a start command that has not ended is stopped and counts as failed. Default 120000. */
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
    /** One `TEAM.md`. Default 3000. */
    teamChars?: number
    /** One goal with its expected results. Default 4000. */
    goalChars?: number
    /** One note. Default 4000. */
    noteChars?: number
    /** What is passed on of a team's own `MATERIAL.md`. Default 6000. */
    materialChars?: number
    /** A hired agent's task. Default 6000. */
    taskChars?: number
    /** A hand-over account, and a judge's evidence. Default 4000. */
    accountChars?: number
    /** One finding of a check or a review, and what a judge says one of its pictures shows. Default 1000. */
    findingChars?: number
    /** What the user said after seeing the result, as one judge or hired agent is given it; the newest entries are kept. Default 4000. */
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
   * Absolute folder watched for messages from outside the run. Each `*.json` file holds `{ "to", "text" }`,
   * where `to` is an agent's Session id or name; it is delivered as a message from the user and moved to
   * `delivered/` or `failed/`. A file may add `"verdict": true` for words the user said after seeing the result:
   * they are then also kept word for word in `results/USER.md` and given to every later judge and hired agent of
   * the team named in `"about"`, or of every team for `"about": "whole"`; without `about` they are about the
   * addressed agent's team. Unset: no folder is watched.
   */
  messagesDir?: string
  /** Milliseconds between two looks into `messagesDir`. Default 2000. */
  messagesPollMs?: number
  /**
   * Absolute folder of the pictures the run was given. Every judge is given the names of the pictures in it when it
   * starts, and is asked to judge each expected result also by how the result looks beside them. Unset: judges are
   * given no pictures.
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
   * Names of tools that other plugins offer to every agent and that no agent of this composition is shown: the
   * planner, managers, workers, judges and the copies they make. A tool an agent's own scope registers, such as
   * a browser tool, is not hidden by it. Default: none.
   */
  withhold?: string[]
  /** Milliseconds between two tries to start an agent while the tree is at its live-agent limit. Default 5000. */
  slotWaitMs?: number
  /** Milliseconds after which such a start gives up. Default 120000. */
  maxSlotWaitMs?: number
}

const count = (): z<number> => z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)
const role = (): z<RoleConfig> => z.object({
  agentPreset: z.string().min(1).required(),
  provider: z.string().min(1),
  model: z.string().min(1),
})

/** Loader schema of {@link Config}. */
export const Config: z<Config> = z.object({
  subagentProvider: z.string().default('spawn'),
  planDir: z.string().default('plan'),
  planner: role().required(),
  manager: role().required(),
  worker: role().required(),
  judge: role().required(),
  tools: z.object({
    plan: z.string().default('submit_plan'),
    hire: z.string().default('hire'),
    handover: z.string().default('handover'),
  }),
  messageTool: z.string().default('send_message'),
  teamSize: count().default(10),
  judgeSeats: count().default(2),
  missesBeforeHint: count().default(2),
  missesBeforeWayOut: count(),
  idleNudges: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(2),
  goalAttempts: count().default(2),
  replans: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(3),
  gating: z.object({ needs: z.boolean().default(true) }),
  goalsAtWork: count(),
  requireWhole: z.boolean().default(false),
  partsDir: z.string().min(1).default('parts'),
  startCheck: z.object({
    timeoutMs: z.number().step(1).min(1000).max(Number.MAX_SAFE_INTEGER).default(120_000),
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
    userChars: count().default(4000),
  }),
  judgePictures: z.object({ keep: count(), maxBytes: count().default(4194304) }),
  messagesDir: z.string(),
  messagesPollMs: count().default(2000),
  pictures: z.string(),
  withhold: z.array(String).default([]),
  startTeams: z.boolean().default(true),
  continuePlan: z.boolean().default(false),
  slotWaitMs: count().default(5000),
  maxSlotWaitMs: count().default(120_000),
})

/** The request of the subagent runtime's host-authored message route. */
type PromptRequest = Parameters<Context['subagents']['prompt']>[0]

/** A model a role is pinned to. */
interface Route {
  readonly provider: string
  readonly model: string
}

/** One role with its defaults filled in. */
interface RoleSpec {
  readonly agentPreset: string
  readonly route: Route | undefined
}

/** {@link Config} with every default filled in. */
interface Resolved {
  readonly provider: string
  readonly planDir: string
  readonly planner: RoleSpec
  readonly manager: RoleSpec
  readonly worker: RoleSpec
  readonly judge: RoleSpec
  readonly tools: { readonly plan: string; readonly hire: string; readonly handover: string }
  readonly messageTool: string
  readonly teamSize: number
  readonly judgeSeats: number
  readonly missesBeforeHint: number
  readonly missesBeforeWayOut: number | undefined
  readonly idleNudges: number
  readonly goalAttempts: number
  readonly replans: number
  readonly needsGate: boolean
  readonly goalsAtWork: number | undefined
  readonly requireWhole: boolean
  /** With `/` separators and no `.` or `..` part. */
  readonly partsDir: string
  readonly startCheck: { readonly timeoutMs: number; readonly outputChars: number }
  readonly versionsKept: number
  readonly limits: PlanLimits & {
    readonly materialChars: number
    readonly taskChars: number
    readonly accountChars: number
    readonly findingChars: number
    readonly userChars: number
  }
  /** Undefined while no picture is asked for or kept. */
  readonly judgePictures: { readonly keep: number; readonly maxBytes: number } | undefined
  readonly messagesDir: string | undefined
  readonly messagesPollMs: number
  readonly pictures: string | undefined
  readonly withhold: readonly string[]
  readonly startTeams: boolean
  readonly continuePlan: boolean
  readonly slotWaitMs: number
  readonly maxSlotWaitMs: number
}

function resolveRole(owner: string, config: RoleConfig): RoleSpec {
  if ((config.provider === undefined) !== (config.model === undefined)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${owner} needs provider and model together, or neither`)
  }
  return {
    agentPreset: config.agentPreset,
    route: config.provider === undefined || config.model === undefined
      ? undefined
      : { provider: config.provider, model: config.model },
  }
}

/**
 * Fill in every default of a configuration and check what the schema cannot.
 * @param config - the configuration as loaded.
 * @returns the configuration every later step reads.
 * @throws TypeError when a role names a provider without a model, `messagesDir` or `pictures` is not absolute, or
 * `partsDir` is absolute or leaves the working directory.
 */
export function resolve(config: Config): Resolved {
  const partsDir = normalize(config.partsDir ?? 'parts').replaceAll('\\', '/').replace(/\/$/, '')
  if (isAbsolute(partsDir) || partsDir === '.' || partsDir === '..' || partsDir.startsWith('../')) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${name}: partsDir must be a folder inside the working directory, written from there`)
  }
  if (config.messagesDir !== undefined && !isAbsolute(config.messagesDir)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${name}: messagesDir must be an absolute path`)
  }
  if (config.pictures !== undefined && !isAbsolute(config.pictures)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${name}: pictures must be an absolute path`)
  }
  return {
    provider: config.subagentProvider ?? 'spawn',
    planDir: config.planDir ?? 'plan',
    planner: resolveRole(`${name}: planner`, config.planner),
    manager: resolveRole(`${name}: manager`, config.manager),
    worker: resolveRole(`${name}: worker`, config.worker),
    judge: resolveRole(`${name}: judge`, config.judge),
    tools: {
      plan: config.tools?.plan ?? 'submit_plan',
      hire: config.tools?.hire ?? 'hire',
      handover: config.tools?.handover ?? 'handover',
    },
    messageTool: config.messageTool ?? 'send_message',
    teamSize: config.teamSize ?? 10,
    judgeSeats: config.judgeSeats ?? 2,
    missesBeforeHint: config.missesBeforeHint ?? 2,
    missesBeforeWayOut: config.missesBeforeWayOut,
    idleNudges: config.idleNudges ?? 2,
    goalAttempts: config.goalAttempts ?? 2,
    replans: config.replans ?? 3,
    needsGate: config.gating?.needs ?? true,
    goalsAtWork: config.goalsAtWork,
    requireWhole: config.requireWhole ?? false,
    partsDir,
    startCheck: { timeoutMs: config.startCheck?.timeoutMs ?? 120_000, outputChars: config.startCheck?.outputChars ?? 4000 },
    versionsKept: config.versionsKept ?? 3,
    limits: {
      projectChars: config.limits?.projectChars ?? 6000,
      teamChars: config.limits?.teamChars ?? 3000,
      goalChars: config.limits?.goalChars ?? 4000,
      noteChars: config.limits?.noteChars ?? 4000,
      materialChars: config.limits?.materialChars ?? 6000,
      taskChars: config.limits?.taskChars ?? 6000,
      accountChars: config.limits?.accountChars ?? 4000,
      findingChars: config.limits?.findingChars ?? 1000,
      userChars: config.limits?.userChars ?? 4000,
    },
    judgePictures: config.judgePictures?.keep === undefined
      ? undefined
      : { keep: config.judgePictures.keep, maxBytes: config.judgePictures.maxBytes ?? 4194304 },
    messagesDir: config.messagesDir,
    messagesPollMs: config.messagesPollMs ?? 2000,
    pictures: config.pictures,
    withhold: config.withhold ?? [],
    startTeams: config.startTeams ?? true,
    continuePlan: config.continuePlan ?? false,
    slotWaitMs: config.slotWaitMs ?? 5000,
    maxSlotWaitMs: config.maxSlotWaitMs ?? 120_000,
  }
}

/**
 * The report format of a judge: one entry per expected result, in the order given.
 * @param keep - the most pictures a judge may name; undefined leaves the pictures out of the format.
 */
const verdictSchema = (keep: number | undefined): ObjectJsonSchema => ({
  type: 'object',
  properties: {
    results: {
      type: 'array',
      description: 'One entry for each expected result, in the order they were given to you.',
      items: {
        type: 'object',
        properties: {
          found: { type: 'string', description: 'What you found for this expected result when you checked it yourself. When it is not reached: how far the result is from it.' },
          reached: { type: 'boolean', description: 'Whether the result, as it stands now, shows this.' },
        },
        required: ['found', 'reached'],
        additionalProperties: false,
      },
    },
    fixes: { type: 'array', items: { type: 'string' }, description: 'What the maker should change, most important first, one concrete change per entry. Empty when every expected result is reached.' },
    evidence: { type: 'string', description: 'What you opened, ran or looked at to judge.' },
    /* jscpd:ignore-start -- tool-hire asks its critics for pictures in the same words; a shared package waits for a third user. */
    ...keep === undefined
      ? {}
      : {
        pictures: {
          type: 'array',
          description: `The pictures you took of the result while judging, and other files you made that show it, at most ${keep} in all: for each its path and, in a few words, what it shows and from where. Leave it out when you made none.`,
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, shows: { type: 'string' } },
            required: ['path', 'shows'],
            additionalProperties: false,
          },
        },
      },
    /* jscpd:ignore-end */
  },
  required: ['results', 'fixes', 'evidence'],
  additionalProperties: false,
})

/** The names the subagent runtime accepts for an agent. */
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/
/** The file in a team's plan folder where the team writes what the material its goals came with shows. */
const MATERIAL_FILE = 'MATERIAL.md'
/** Files of the picture folder that a judge is pointed to. */

const LABEL_CHARS = 60

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function textOf(content: readonly ContentBlock[]): string {
  return content.map(block => block.type === 'text' ? block.text : '').join('')
}

/** A task with its numbered expected results, as the results file and the goal record hold it. */
function taskText(task: string, expected: readonly string[]): string {
  return `${task}\n\nExpected results:\n${expected.map((item, index) => `${index + 1}. ${item}`).join('\n')}`
}

function labelOf(kind: string, task: string): string {
  const first = task.trim().split('\n', 1)[0] ?? ''
  return `${kind}: ${first.length <= LABEL_CHARS ? first : `${first.slice(0, LABEL_CHARS - 1)}…`}`
}

/* jscpd:ignore-start -- tool-hire has the same helper; a shared package waits for a third user. */
/** Resolve with `pending`, or reject with the signal's reason when it aborts first. */
async function orAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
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

/**
 * Decode a judge's structured report.
 * @param value - the report as the judge returned it.
 * @param expected - the expected results the judge was given, in their order.
 * @param limits - the most characters kept of each finding and of the evidence.
 * @returns the report, with every picture entry outside the format left out; undefined when the report itself is
 * outside the format.
 */
export function readVerdict(value: unknown, expected: readonly string[], limits: Resolved['limits']): Verdict | undefined {
  if (!isRecord(value)) return undefined
  const { results, fixes, evidence, pictures } = value
  if (!Array.isArray(results) || results.length !== expected.length) return undefined
  if (!Array.isArray(fixes) || !fixes.every(fix => typeof fix === 'string') || typeof evidence !== 'string') return undefined
  const read: Finding[] = []
  for (const [index, result] of results.entries()) {
    if (!isRecord(result) || typeof result['found'] !== 'string' || typeof result['reached'] !== 'boolean') return undefined
    // oxlint-disable-next-line typescript/no-non-null-assertion -- the lengths were compared above
    read.push({ expected: expected[index]!, found: bound(result['found'].trim(), limits.findingChars), reached: result['reached'] })
  }
  return {
    results: read,
    fixes: fixes.map(fix => bound(fix.trim(), limits.findingChars)).filter(fix => fix.length > 0),
    evidence: bound(evidence.trim(), limits.accountChars),
    // An entry outside the format is left out: the pictures are an addition to the report, which stands without them.
    pictures: Array.isArray(pictures)
      ? pictures.flatMap((picture): JudgePicture[] => isRecord(picture) && typeof picture['path'] === 'string'
        && typeof picture['shows'] === 'string' && picture['path'].trim().length > 0
        ? [{ path: picture['path'].trim(), shows: bound(picture['shows'].trim().replaceAll(/\s+/g, ' '), limits.findingChars) }]
        : [])
      : [],
  }
}

/**
 * How a place stands: at work, waiting for a judge, with a judge, accepted, stopped with its task open, or ended
 * because its task was given to someone else.
 */
type SeatState = 'working' | 'queued' | 'judging' | 'accepted' | 'stopped' | 'replaced'

/** How the task of a place the plan started came out. */
type Outcome = { readonly kind: 'accepted' } | { readonly kind: 'stopped'; readonly reason: string }

/** A change of the goal a place keeps in its agent's Session. */
type GoalChange =
  | { readonly kind: 'open' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'complete' }
  | { readonly kind: 'block'; readonly message: string }

/** One hired agent with its task. */
interface Seat {
  /** Session id reserved for the agent before its start. */
  readonly id: SessionId
  readonly role: 'manager' | 'worker'
  /** Model-facing name, known once the agent has started. */
  name: string
  /** Id of the plan team the agent works for. */
  readonly team: string
  /** The agent that hired it; undefined when the plan gave it a goal. */
  readonly hirer: SessionId | undefined
  readonly task: string
  readonly expected: readonly string[]
  state: SeatState
  /** How often the task missed its expected results, by its own check or a judge's. */
  misses: number
  /** How often in a row the agent was sent back to its open task. */
  nudges: number
  /** Whether the agent has been asked for its own check since its last hand-over was decided. */
  asked: boolean
  /** What the agent handed over and is waiting on a judge for. */
  handover: { readonly account: string; readonly check: readonly Finding[] } | undefined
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
  /** The plan goal the place was started for; undefined for a hired agent. */
  readonly planGoal: PlanGoal | undefined
  /** The handle of the agent's start; undefined until it has started. */
  activation: SubagentActivation | undefined
  /** The agent, once it has been created. */
  agent: Agent | undefined
  /** The current revision of the task's goal in the agent's Session; undefined until it is recorded. */
  goal: GoalRef | undefined
  /** Settles once, for a place the plan started. */
  readonly outcome: PromiseWithResolvers<Outcome>
}

/** The judge places of one hirer's hires. */
interface Bench {
  running: number
  readonly waiting: Seat[]
}

/** Where the goal list of one plan team stands. */
interface TeamRun {
  readonly id: string
  /** Index of the goal that is at work or next to start. */
  next: number
  /** The manager at work on that goal. */
  seat: Seat | undefined
  /** Managers that goal has had. */
  attempts: number
  /** Why the last manager of that goal stopped. */
  lastStop: string | undefined
  ended: boolean
  /** Why the list ended before its last goal. */
  stopped: string | undefined
}

/** A plan being worked on. */
interface Run {
  readonly root: Agent
  /** Absolute path of the plan folder. */
  readonly dir: string
  /** What the user asked the planner for, word for word. */
  readonly task: string
  plan: Plan
  readonly teams: Map<string, TeamRun>
  /** Keys of the goals judges found reached. */
  readonly reached: Set<string>
  /** Managers started so far for each goal key, over every attempt and call-back of the planner. */
  readonly managers: Map<string, number>
  /** Goal lists that ended and no planner has been told about. */
  readonly ends: ListEnd[]
  /** Expected results of goals at work that judges in a row left not reached, and no planner has been told about. */
  stuck: StuckGoal[]
  /** By plan team: the manager a planner's change of its goal ended and what judges had found, for the team's next manager. */
  readonly before: Map<string, { readonly name: string; readonly findings: readonly StuckResult[] }>
  replans: number
  planning: boolean
  readonly changed: Pulse
  /** The newest accepted version of each team's part, by team id. */
  readonly parts: Map<string, PartEntry>
  /**
   * Settles when the whole got its first accepted version, the goal list of the team that makes it ended, or the
   * plan changed; a new one takes its place then.
   */
  wholeTurn: PromiseWithResolvers<void>
}

/** A hand-over's copy in the whole, with what its start check printed when the whole has one. */
interface InWhole {
  readonly candidate: Candidate
  readonly forJudge: WholeForJudge
}

/** What a planner is told about one stuck expected result, with the manager it concerns. */
interface StuckGoal extends GoalStuck {
  readonly seat: Seat
}

/** A wake-up that is not lost when it comes before the wait. */
class Pulse {
  private pending = false
  private waiter: (() => void) | undefined

  /** Wake the waiter, or the next wait. */
  notify(): void {
    this.pending = true
    this.waiter?.()
    this.waiter = undefined
  }

  /** @returns once {@link Pulse.notify} has been called since the last wait returned. */
  async wait(): Promise<void> {
    if (!this.pending) await new Promise<void>((wake) => { this.waiter = wake })
    this.pending = false
  }
}

/**
 * Register the plan, hire and hand-over tools and run accepted plans.
 * @param ctx - context carrying tools, subagents and working directories.
 * @param config - the roles, limits and names; see {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolve(config)
  if (resolved.pictures !== undefined && !statSync(resolved.pictures, { throwIfNoEntry: false })?.isDirectory()) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${name}: pictures names ${resolved.pictures}, which is not a folder`)
  }
  const { tools, limits } = resolved
  const rules: PlanRules = { needsGate: resolved.needsGate, requireWhole: resolved.requireWhole, reserved: [resolved.partsDir] }
  const life = new AbortController()
  const seats = new Map<SessionId, Seat>()
  const reserved = new Map<SessionId, 'planner' | 'judge'>()
  const hires = new Map<SessionId, Set<SessionId>>()
  const benches = new Map<string, Bench>()
  let run: Run | undefined
  let writes: Promise<void> = Promise.resolve()

  ctx.effect(() => () => { life.abort(/* plain-error: unload reason of the plugin's own signal; work it cuts short is recorded as text. */ new Error(`${name} was unloaded`)) }, `${name}.life`)

  const requireProvider = (): void => {
    const provider = ctx.subagents.getProvider(resolved.provider)
    if (provider === undefined) {
      throw new PlannedTeamsError(`subagent provider "${resolved.provider}" is not registered`, 'PLAN_PROVIDER_UNAVAILABLE')
    }
    const unsupported = (feature: string): PlannedTeamsError => new PlannedTeamsError(
      `subagent provider "${resolved.provider}" ${feature}`,
      'PLAN_PROVIDER_UNSUPPORTED',
    )
    if (!provider.capabilities.agentPreset) throw unsupported('does not support agent preset selection')
    if (!provider.capabilities.depthLimit) throw unsupported('cannot enforce the delegation depth limit')
    if (!provider.capabilities.outputSchema) throw unsupported('does not support structured output, which judges report through')
    if (provider.inheritsParentContext) throw unsupported('inherits parent context; hired agents and judges start fresh')
    const pinned = [resolved.planner, resolved.manager, resolved.worker, resolved.judge].some(spec => spec.route !== undefined)
    if (pinned && !provider.capabilities.agentOptions) throw unsupported('does not support model selection for a child')
  }

  /** Append to a file under the plan's `results/`, in call order; a failed write is logged and work goes on. */
  const record = (dir: string, file: string, text: string): void => {
    const path = join(dir, 'results', file)
    writes = writes
      .then(async () => {
        await mkdir(dirname(path), { recursive: true })
        await appendFile(path, text)
      })
      .catch((error: unknown) => { ctx.logger.warn(`${name}: could not write ${path}: ${messageOf(error)}`) })
  }

  /** A place's results file, relative to the plan's `results/`. */
  const recordFile = (seat: Seat): string => `${seat.name.split('/').map(part => part.replaceAll(/[^a-z0-9-]/gi, '_')).join('/')}.md`

  const recordSeat = (seat: Seat, heading: string, body: string): void => {
    if (run === undefined) return
    record(run.dir, recordFile(seat), `## ${heading}\n\n${body}\n\n`)
  }

  /**
   * Write a change to the goal in a place's own Session through the place's live agent. The record never continues
   * the agent: a goal that is created, taken up again or resumed is disarmed at once.
   * @throws what the goal service throws, such as for a revision another write has replaced.
   */
  const writeGoal = (seat: Seat, agent: Agent, change: GoalChange): void => {
    const ref = seat.goal
    if (change.kind !== 'open' && ref === undefined) return
    let view: GoalView | undefined
    switch (change.kind) {
      case 'open':
        // An agent brought back from its saved Session keeps the goal it was given at its first start.
        if (ctx.goals.get(agent) === undefined) ctx.goals.create(agent, { objective: taskText(seat.task, seat.expected) })
        view = ctx.goals.disarm(agent)
        break
      case 'resume':
        // oxlint-disable-next-line typescript/no-non-null-assertion -- checked above for every change but open
        ctx.goals.resume(agent, ref!)
        view = ctx.goals.disarm(agent)
        break
      case 'complete':
        // oxlint-disable-next-line typescript/no-non-null-assertion -- checked above for every change but open
        view = ctx.goals.complete(agent, ref!)
        break
      case 'block':
        // oxlint-disable-next-line typescript/no-non-null-assertion -- checked above for every change but open
        view = ctx.goals.block(agent, ref!, { code: 'stopped-with-task-open', message: change.message })
        break
      default:
        assertNever(change)
    }
    /* v8 ignore next -- disarm returns undefined only when no goal is current, and one was just written */
    seat.goal = view === undefined ? undefined : { id: view.id, revision: view.revision }
  }

  /** Log a goal change that failed and write it to the place's results file; the place goes on without it. */
  const goalNotChanged = (seat: Seat, change: GoalChange, error: unknown): void => {
    ctx.logger.warn(`${name}: the goal of ${seat.name} was not changed (${change.kind}): ${messageOf(error)}`)
    recordSeat(seat, 'Goal record not changed', `${change.kind}: ${messageOf(error)}`)
  }

  /** Change the goal of a place whose agent is live, as at its start, its stop, or a message that brings it back. */
  const markGoal = (seat: Seat, change: GoalChange): void => {
    if (seat.agent === undefined) return
    try {
      writeGoal(seat, seat.agent, change)
    } catch (error: unknown) {
      goalNotChanged(seat, change, error)
    }
  }

  /**
   * Change the goal of a place whose agent may have been put away: the subagent runtime then brings it back from
   * its saved Session for this one change only, without a turn, and puts it away again. The tree root, an ancestor
   * of every place, is the authority.
   */
  const changeGoal = async (seat: Seat, root: Agent, change: GoalChange): Promise<void> => {
    if (seat.goal === undefined) return
    try {
      await ctx.subagents.maintain(seat.id, { kind: 'ancestor', agent: root }, life.signal, (agent) => {
        writeGoal(seat, agent, change)
      })
    } catch (error: unknown) {
      goalNotChanged(seat, change, error)
    }
  }

  /** Mark a place's goal complete after a judge found it reached; the agent waited for the judge meanwhile. */
  const completeGoal = async (seat: Seat, root: Agent): Promise<void> => changeGoal(seat, root, { kind: 'complete' })

  /** Deliver a text to an agent of the tree as a message from outside every agent; a failure is logged. */
  const tell = async (to: SessionId, text: string): Promise<void> => {
    await ctx.subagents.prompt({
      requestId: brandString<PromptRequest['requestId']>(randomUUID()),
      childSessionId: to,
      delivery: 'steer',
      content: [{ type: 'text', text }],
    }, life.signal)
  }

  const notify = (to: SessionId, text: string): void => {
    tell(to, text).catch((error: unknown) => {
      ctx.logger.warn(`${name}: a message to ${to} was not delivered: ${messageOf(error)}`)
    })
  }

  const atWork = (hirer: SessionId): Seat[] => [...hires.get(hirer) ?? []]
    .map(id => seats.get(id))
    .filter((seat): seat is Seat => seat !== undefined && (seat.state === 'working' || seat.state === 'queued' || seat.state === 'judging'))

  const hirerName = (seat: Seat): string | undefined => seat.hirer === undefined ? undefined : seats.get(seat.hirer)?.name

  const hintFor = (seat: Seat): string | undefined => seat.misses >= resolved.missesBeforeHint
    ? hintText(seat.misses, tools.hire)
    : undefined

  /* jscpd:ignore-start -- tool-hire waits for a free place the same way; a shared package waits for a third user. */
  /** Start a child, asking again while the tree has no free live-agent slot. */
  const startWhenSlotFree = async (label: string, start: () => Promise<SubagentActivation>): Promise<SubagentActivation> => {
    for (let waited = 0; ; waited += resolved.slotWaitMs) {
      try {
        return await start()
      } catch (error: unknown) {
        if (!(error instanceof SubagentError) || error.code !== 'ACTIVATION_LIMIT_REACHED') throw error
        if (waited >= resolved.maxSlotWaitMs) {
          throw new PlannedTeamsError(
            `${label} could not start: the tree is at its limit of live agents and no place became free in ${resolved.maxSlotWaitMs} ms. Nothing was started. Call again when an agent has finished.`,
            'PLAN_TEAM_FULL',
            { cause: error },
          )
        }
        await delay(resolved.slotWaitMs, undefined, { signal: life.signal })
      }
    }
  }
  /* jscpd:ignore-end */

  /** What a start of one role passes to the subagent runtime besides its prompt and parent. */
  const startOptions = (spec: RoleSpec): { provider: string; agentPreset: string; agentOptions?: Route } => ({
    provider: resolved.provider,
    agentPreset: spec.agentPreset,
    ...spec.route === undefined ? {} : { agentOptions: spec.route },
  })

  /** What a team has written into its material file so far, cut to the limit; undefined while it wrote nothing. */
  const teamMaterial = async (dir: string, team: string): Promise<string | undefined> => {
    let text: string
    try {
      text = await readFile(join(dir, 'teams', team, MATERIAL_FILE), 'utf8')
    } catch {
      // The file does not exist until a manager of the team has written it.
      return undefined
    }
    const trimmed = text.trim()
    return trimmed.length === 0 ? undefined : bound(trimmed, resolved.limits.materialChars)
  }

  /** The run's picture folder with the picture files in it, by name; undefined when the run names no folder. */
  const runPictures = async (): Promise<{ dir: string; files: string[] } | undefined> => {
    const dir = resolved.pictures
    if (dir === undefined) return undefined
    return { dir, files: (await readdir(dir)).filter(file => PICTURE_FILE.test(file)).sort() }
  }

  /** What the user said after seeing the result that concerns a team, cut to the limit; undefined when nothing does. */
  const userSaid = async (dir: string, team: string): Promise<string | undefined> => {
    // An entry on its way to the file is read too.
    await writes
    let text: string
    try {
      text = await readFile(join(dir, 'results', USER_FILE), 'utf8')
    } catch {
      // The file does not exist until the user's words on a result have come in.
      return undefined
    }
    return userNotes(text, team, resolved.limits.userChars)
  }

  /** One kept picture folder as a judge is pointed to it; undefined when it holds no picture. */
  const keptPictures = async (dir: string, folder: string | undefined): Promise<PictureFolder | undefined> => {
    if (folder === undefined) return undefined
    const pictures = await readPictures(join(dir, 'results', folder))
    return pictures.length === 0 ? undefined : { dir: `${resolved.planDir}/results/${folder}`, pictures }
  }

  /** The pictures earlier judges kept of a place's part: of its team's newest accepted result, and of its own last open review. */
  const picturesBefore = async (dir: string, seat: Seat): Promise<Review['before']> => {
    if (resolved.judgePictures === undefined) return undefined
    await writes
    return {
      accepted: await keptPictures(dir, await readAccepted(join(dir, 'results'), seat.team)),
      last: await keptPictures(dir, seat.shown),
    }
  }

  /** What an agent of one team is told about the whole and the parts its team uses; undefined when the plan declares no whole. */
  const wholeFor = async (current: Run, team: string): Promise<WholeForBrief | undefined> => {
    const { whole } = current.plan
    const part = current.plan.teams.find(own => own.id === team)?.part
    if (whole === undefined || part === undefined) return undefined
    await writes
    let listed = ''
    try {
      listed = await readFile(join(ctx.workingDirectory.get(current.root.session), resolved.partsDir, INDEX_FILE), 'utf8')
    } catch (error: unknown) {
      // No part has an accepted version yet: the list is written with the first one.
      if (!isRecord(error) || error['code'] !== 'ENOENT') ctx.logger.warn(`${name}: could not read the list of parts: ${messageOf(error)}`)
    }
    const accepted = readIndex(listed)
    return {
      dir: `${resolved.partsDir}/${whole.owner}/current`,
      open: whole.open,
      part,
      uses: usedBy(current.plan, team).map((used) => {
        const entry = accepted.find(one => one.team === used)
        const goals = current.plan.teams.find(other => other.id === used)?.goals ?? []
        const at = goals[current.teams.get(used)?.next ?? goals.findIndex(goal => !current.reached.has(goalKey(used, goal.number)))]
        return {
          team: used,
          dir: `${resolved.partsDir}/${used}/current`,
          accepted: entry === undefined ? undefined : { version: entry.version, at: entry.accepted, account: entry.account },
          worksOn: at === undefined ? undefined : firstLine(at.text),
        }
      }),
    }
  }

  /** Reserve a place, then start its agent with the project, the notes meant for it, its task and its expected results. */
  const startSeat = async (spec: {
    readonly parent: Agent
    readonly role: Seat['role']
    readonly name: string | undefined
    readonly team: string
    readonly hirer: SessionId | undefined
    readonly goal: PlanGoal | undefined
    /** The agents this work was given to before, and what judges found on the expected results that stayed open. */
    readonly before: { readonly names: readonly string[]; readonly findings: readonly StuckResult[] }
    readonly task: string
    readonly expected: readonly string[]
  }): Promise<Seat> => {
    const current = run
    if (current === undefined) throw new PlannedTeamsError('No plan is being worked on, so nobody can be hired.', 'PLAN_NO_TASK')
    const id = brandString<SessionId>(randomUUID())
    const seat: Seat = {
      id,
      role: spec.role,
      name: spec.name ?? id,
      team: spec.team,
      hirer: spec.hirer,
      task: spec.task,
      expected: spec.expected,
      state: 'working',
      misses: 0,
      nudges: 0,
      asked: false,
      handover: undefined,
      last: undefined,
      reviews: 0,
      shown: undefined,
      open: openRows(spec.expected.length),
      judged: undefined,
      planGoal: spec.goal,
      activation: undefined,
      agent: undefined,
      goal: undefined,
      outcome: Promise.withResolvers<Outcome>(),
    }
    const material = await teamMaterial(current.dir, spec.team)
    const user = await userSaid(current.dir, spec.team)
    const whole = await wholeFor(current, spec.team)
    const earlierKind = spec.goal === undefined ? 'task' : 'goal'
    // The place exists before the start: the agent's creation looks it up to give the agent its tools.
    seats.set(id, seat)
    const label = labelOf(spec.role === 'manager' ? 'team' : 'worker', spec.task)
    try {
      const activation = await startWhenSlotFree(label, () => ctx.subagents.startActivation({
        ...startOptions(spec.role === 'manager' ? resolved.manager : resolved.worker),
        label,
        childId: id,
        ...spec.name === undefined ? {} : { name: spec.name },
        // No finish notice goes to the parent: a hirer hears of a hire through a judge's finding.
        delivery: 'caller',
        signal: life.signal,
        prompt: [{
          type: 'text',
          text: briefText({
            project: current.plan.project,
            team: spec.goal === undefined ? undefined : current.plan.teams.find(team => team.id === spec.team)?.text,
            notes: notesFor(current.plan, spec.role, spec.team),
            material,
            materialFile: spec.goal === undefined
              ? undefined
              : { path: `${resolved.planDir}/teams/${spec.team}/${MATERIAL_FILE}`, maxChars: resolved.limits.materialChars },
            earlier: spec.before.names.length === 0
              ? undefined
              : { kind: earlierKind, ...spec.before, resultsDir: `${resolved.planDir}/results` },
            user,
            whole,
            task: spec.task,
            expected: spec.expected,
          }),
        }],
        parent: spec.parent,
      }))
      seat.name = activation.name
      seat.activation = activation
      // A turn that ends is not a result here: the place follows hand-overs, and its agent is continued by messages.
      activation.result.catch(() => undefined)
    } catch (error: unknown) {
      seats.delete(id)
      throw error
    }
    if (spec.hirer !== undefined) {
      const set = hires.get(spec.hirer) ?? new Set<SessionId>()
      set.add(id)
      hires.set(spec.hirer, set)
    }
    recordSeat(seat, 'Task', taskText(spec.task, spec.expected))
    return seat
  }

  /** Mark a place stopped with its task open and tell whoever waits on it. */
  const stop = (seat: Seat, lastWords: string): void => {
    seat.state = 'stopped'
    recordSeat(seat, 'Stopped without handing over', lastWords.length === 0 ? '(it wrote nothing)' : lastWords)
    markGoal(seat, { kind: 'block', message: lastWords.length === 0 ? 'It stopped without a word.' : bound(lastWords, limits.findingChars) })
    if (seat.hirer === undefined) seat.outcome.resolve({ kind: 'stopped', reason: lastWords.length === 0 ? 'its manager stopped without a word' : `its manager stopped, saying: ${bound(lastWords, limits.findingChars)}` })
    else notify(seat.hirer, stoppedText(seat.name, bound(lastWords, limits.accountChars)))
  }

  /**
   * End the work of a place whose task was given to someone else, with every agent hired under it: the subagent
   * runtime stops one agent without the agents it started. A hand-over of theirs that a judge still has is recorded
   * and told to nobody.
   */
  const endSeat = (seat: Seat, root: Agent, why: string): void => {
    for (const id of hires.get(seat.id) ?? []) {
      const hired = seats.get(id)
      if (hired !== undefined && hired.state !== 'accepted' && hired.state !== 'replaced') endSeat(hired, root, why)
    }
    seat.state = 'replaced'
    for (const bench of benches.values()) {
      const waiting = bench.waiting.indexOf(seat)
      if (waiting >= 0) bench.waiting.splice(waiting, 1)
    }
    seat.judged?.resolve()
    recordSeat(seat, 'Work ended', why)
    try {
      // The turn of whichever instance of the agent is live; the handle below addresses its first start only.
      ctx.subagents.interrupt(seat.id, { kind: 'ancestor', agent: root })
    } catch (error: unknown) {
      ctx.logger.warn(`${name}: ${seat.name} could not be interrupted: ${messageOf(error)}`)
    }
    // The agent may be between turns and put away; its goal is marked before the place is released.
    void changeGoal(seat, root, { kind: 'block', message: why }).finally(() => {
      seat.activation?.dispose().catch((error: unknown) => {
        ctx.logger.warn(`${name}: ${seat.name} was not released: ${messageOf(error)}`)
      })
    })
  }

  /** Tell whoever gave a task that judges in a row left the same expected results of it not reached. */
  const wayOut = (current: Run, seat: Seat, times: number, stuck: readonly StuckResult[]): void => {
    const lines = stuckLines(stuck)
    if (seat.hirer === undefined) {
      const goal = seat.planGoal
      /* v8 ignore next -- a place without a hirer was started for a plan goal */
      if (goal === undefined) return
      for (const result of stuck) {
        current.stuck.push({ seat, team: seat.team, goal: goal.number, times, expected: result.expected, found: result.found.at(-1) ?? '' })
      }
      current.changed.notify()
      return
    }
    const told = JSON.stringify(hirerName(seat) ?? seat.hirer)
    tell(seat.hirer, stuckText({ name: seat.name, times, results: stuck, hireTool: tools.hire, record: `${resolved.planDir}/results/${recordFile(seat)}` })).then(
      () => { recordSeat(seat, `Stuck: told ${told}`, lines) },
      (error: unknown) => { recordSeat(seat, `Stuck: ${told} could not be told`, `${messageOf(error)}\n\n${lines}`) },
    )
  }

  /** One fresh judge's report on a hand-over. */
  const judgeOnce = async (
    current: Run, seat: Seat, handover: NonNullable<Seat['handover']>, whole: WholeForJudge | undefined,
  ): Promise<Verdict> => {
    // Read at each review, so that what the team wrote down and pictures added since are seen.
    const material = await teamMaterial(current.dir, seat.team)
    const pictures = await runPictures()
    const user = await userSaid(current.dir, seat.team)
    const before = await picturesBefore(current.dir, seat)
    const id = brandString<SessionId>(randomUUID())
    reserved.set(id, 'judge')
    const label = labelOf('judge', seat.name)
    const activation = await startWhenSlotFree(label, () => ctx.subagents.startActivation({
      ...startOptions(resolved.judge),
      label,
      childId: id,
      delivery: 'caller',
      signal: life.signal,
      outputSchema: verdictSchema(resolved.judgePictures?.keep),
      prompt: [{
        type: 'text',
        text: reviewText({
          asked: current.task,
          user,
          project: current.plan.project,
          notes: notesFor(current.plan, 'judge', seat.team),
          task: seat.task,
          expected: seat.expected,
          material,
          pictures,
          account: handover.account,
          check: handover.check,
          last: seat.last,
          before,
          whole,
        }),
      }],
      parent: current.root,
    }))
    try {
      const result = await orAborted(activation.result, life.signal)
      const verdict = readVerdict(result.structured, seat.expected, limits)
      if (verdict === undefined) {
        throw /* plain-error: caught by the judging loop and kept as the failure text of the review. */ new Error(result.diagnostic ?? `the judge ended (${result.stopReason}) without a report on every expected result.`)
      }
      return verdict
    } finally {
      reserved.delete(id)
      await activation.dispose()
    }
  }

  /**
   * Keep the pictures a judge named with its verdict, and point the team's {@link ACCEPTED_FILE} to them when the
   * verdict accepts the result. A picture that is left out, or a copy that fails, is noted in the place's record
   * and leaves the verdict as it is.
   * @returns the folder the pictures are in, relative to the plan's `results/`; undefined when none was kept.
   */
  const keepPictures = async (current: Run, seat: Seat, verdict: Verdict): Promise<string | undefined> => {
    const keeping = resolved.judgePictures
    if (keeping === undefined || verdict.pictures.length === 0) return undefined
    const folder = reviewFolder(seat.team, seat.name, seat.reviews, reached(verdict))
    const results = join(current.dir, 'results')
    try {
      const stored = await storePictures({
        from: ctx.workingDirectory.get(current.root.session),
        to: join(results, folder),
        pictures: verdict.pictures,
        ...keeping,
      })
      if (stored.skipped.length > 0) recordSeat(seat, 'Files left out', stored.skipped.map(line => `- ${line}`).join('\n'))
      if (stored.kept.length === 0) return undefined
    } catch (error: unknown) {
      recordSeat(seat, 'Pictures not kept', messageOf(error))
      return undefined
    }
    if (reached(verdict)) {
      const pointer = join(results, 'pictures', seat.team, ACCEPTED_FILE)
      writes = writes
        .then(() => writeFile(pointer, `${folder}\n`))
        .catch((error: unknown) => { ctx.logger.warn(`${name}: could not write ${pointer}: ${messageOf(error)}`) })
    }
    return folder
  }

  /** Absolute path of the folder the versions of the parts are kept in. */
  const partsRoot = (current: Run): string => join(ctx.workingDirectory.get(current.root.session), resolved.partsDir)

  /** Wake every hand-over that waits for the whole's first accepted version, to look again. */
  const wholeMoved = (current: Run): void => {
    const turn = current.wholeTurn
    current.wholeTurn = Promise.withResolvers<void>()
    turn.resolve()
  }

  /**
   * Wait until it is settled whether the whole has an accepted version.
   * @returns true once it has one, or the plan declares no whole; false when the goal list of the team that makes
   * it has ended without one.
   */
  const wholeStands = async (current: Run): Promise<boolean> => {
    while (true) {
      const owner = current.plan.whole?.owner
      if (owner === undefined || current.parts.has(owner)) return true
      if (current.teams.get(owner)?.ended === true) return false
      await orAborted(current.wholeTurn.promise, life.signal)
    }
  }

  /** Replace a file as a whole after the writes before it: a run stopped mid-write leaves the last whole one. */
  const replaceFile = (path: string, text: string): void => {
    writes = writes
      .then(async () => {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(`${path}.tmp`, text)
        await rename(`${path}.tmp`, path)
      })
      .catch((error: unknown) => { ctx.logger.warn(`${name}: could not write ${path}: ${messageOf(error)}`) })
  }

  /** Replace the list of parts as a whole, in plan order, with the teams that use each part now. */
  const writeIndex = (current: Run): void => {
    const path = join(partsRoot(current), INDEX_FILE)
    const order = [...current.plan.teams.map(team => team.id), ...current.parts.keys()]
    const entries = [...new Set(order)].flatMap(team => current.parts.get(team) ?? [])
    const text = indexText(entries.map(entry => ({ ...entry, users: usersOf(current.plan, entry.team) })))
    replaceFile(path, text)
  }

  /** Take a hand-over's copy out of the whole; a failure is logged and written to the place's record. */
  const withdraw = async (current: Run, seat: Seat, candidate: Candidate): Promise<void> => {
    try {
      await takeOut(partsRoot(current), candidate)
    } catch (error: unknown) {
      ctx.logger.warn(`${name}: version ${candidate.version} of ${seat.team} could not be taken out of the whole: ${messageOf(error)}`)
      recordSeat(seat, 'Version not taken out', messageOf(error))
    }
  }

  /** Send a maker whose hand-over no judge was given back to its task, with why. */
  const sendBack = (seat: Seat, heading: string, text: string): void => {
    recordSeat(seat, heading, text)
    // Its task was given to someone else meanwhile: nobody is told.
    if (seat.state === 'replaced') return
    seat.handover = undefined
    seat.asked = false
    seat.state = 'working'
    seat.misses += 1
    notify(seat.id, text)
  }

  /**
   * Keep an accepted hand-over's copy as the newest version of its team's part: mark it, list it, remove the
   * oldest versions, and tell the managers at work whose teams use the part.
   */
  const acceptVersion = async (current: Run, seat: Seat, candidate: Candidate, account: string): Promise<void> => {
    const entry: PartEntry = {
      team: seat.team,
      version: candidate.version,
      accepted: clock(new Date()),
      maker: seat.name,
      users: usersOf(current.plan, seat.team),
      account: firstLine(account),
    }
    const folder = `${resolved.partsDir}/${seat.team}`
    let kept: number[] = []
    try {
      kept = await accept(partsRoot(current), candidate, indexText([entry]), resolved.versionsKept)
    } catch (error: unknown) {
      ctx.logger.warn(`${name}: version ${candidate.version} of ${seat.team} could not be marked as accepted: ${messageOf(error)}`)
      recordSeat(seat, 'Version not marked', messageOf(error))
    }
    current.parts.set(seat.team, entry)
    writeIndex(current)
    recordSeat(seat, `Version ${candidate.version}`, `\`${folder}/${candidate.version}/\`, in the whole since ${entry.accepted}.`)
    const before = candidate.before !== undefined && kept.includes(candidate.before)
      ? { version: candidate.before, dir: `${folder}/${candidate.before}` }
      : undefined
    for (const user of entry.users) {
      const manager = current.teams.get(user)?.seat
      if (manager === undefined || manager.state === 'accepted' || manager.state === 'stopped' || manager.state === 'replaced') continue
      notify(manager.id, newVersionText({ team: seat.team, version: candidate.version, dir: `${folder}/${CURRENT}`, account, before }))
    }
    if (current.plan.whole?.owner === seat.team) wholeMoved(current)
  }

  /**
   * Have a hand-over judged, a second time when the first judge gave no report, and act on what was found. A
   * hand-over that is in the whole stays there as a version when the judge accepts it and is taken out otherwise.
   */
  const decide = async (current: Run, seat: Seat, handover: NonNullable<Seat['handover']>, inWhole: InWhole | undefined): Promise<void> => {
    let verdict: Verdict | undefined
    let failure = ''
    for (let attempt = 0; attempt < 2 && verdict === undefined; attempt += 1) {
      try {
        verdict = await judgeOnce(current, seat, handover, inWhole?.forJudge)
      } catch (error: unknown) {
        failure = messageOf(error)
      }
    }
    const lines = verdict?.results
      .map((result, index) => `${index + 1}. ${result.reached ? 'reached' : 'NOT reached'} — ${result.expected}\n   ${result.found}`)
      .join('\n')
    if (seat.state === 'replaced') {
      // Its task was given to someone else while the judge looked: the finding is kept and nobody is told.
      recordSeat(seat, 'Judged after its work ended', lines ?? failure)
      if (inWhole !== undefined) await withdraw(current, seat, inWhole.candidate)
      return
    }
    seat.handover = undefined
    seat.asked = false
    if (verdict === undefined || lines === undefined) {
      if (inWhole !== undefined) await withdraw(current, seat, inWhole.candidate)
      seat.state = 'working'
      recordSeat(seat, 'Review failed', failure)
      notify(seat.id, noReviewText(failure))
      return
    }
    seat.last = verdict
    seat.reviews += 1
    seat.shown = await keepPictures(current, seat, verdict)
    if (reached(verdict)) {
      seat.state = 'accepted'
      recordSeat(seat, 'Judge: reached', `${lines}\n\nHanded over:\n${handover.account}\n\nEvidence: ${verdict.evidence}`)
      if (inWhole !== undefined) await acceptVersion(current, seat, inWhole.candidate, handover.account)
      await completeGoal(seat, current.root)
      if (seat.hirer === undefined) seat.outcome.resolve({ kind: 'accepted' })
      else {
        const pictures = seat.shown === undefined ? undefined : `${resolved.planDir}/results/${seat.shown}`
        notify(seat.hirer, acceptedText(seat.name, seat.task, handover.account, verdict, pictures))
      }
      return
    }
    if (inWhole !== undefined) await withdraw(current, seat, inWhole.candidate)
    seat.state = 'working'
    seat.misses += 1
    recordSeat(seat, 'Judge: not reached', `${lines}\n\nTo change:\n${verdict.fixes.map(fix => `- ${fix}`).join('\n')}`)
    notify(seat.id, openVerdictText(verdict, hintFor(seat)))
    const stuck = takeVerdict(seat.open, verdict.results, resolved.missesBeforeWayOut)
    if (stuck.length > 0 && resolved.missesBeforeWayOut !== undefined) wayOut(current, seat, resolved.missesBeforeWayOut, stuck)
  }

  /**
   * Put a plan goal's hand-over in the whole as the next version of its team's part, run the whole's start check
   * when the plan names one, and have the hand-over judged there. A copy that fails, or a start check that does,
   * sends the maker back to its task without a judge.
   */
  const reviewInWhole = async (current: Run, seat: Seat, handover: NonNullable<Seat['handover']>): Promise<void> => {
    const whole = current.plan.whole
    const part = current.plan.teams.find(team => team.id === seat.team)?.part
    // A planner's change took the whole or the team out of the plan while the hand-over waited.
    if (whole === undefined || part === undefined) return decide(current, seat, handover, undefined)
    // Read anew after each wait: the place's task can be given to someone else at any time.
    const givenOn = (): boolean => seat.state === 'replaced'
    if (givenOn()) {
      recordSeat(seat, 'Not judged', 'Its task was given to someone else before a judge had its hand-over.')
      return
    }
    const parts = partsRoot(current)
    let candidate: Candidate
    try {
      candidate = await putIn({ from: join(ctx.workingDirectory.get(current.root.session), part), parts, team: seat.team })
    } catch (error: unknown) {
      sendBack(seat, 'Part not copied', partNotKeptText(part, messageOf(error)))
      return
    }
    let check: WholeForJudge['check']
    if (whole.start !== undefined) {
      const started = await runStart(ctx.shell, {
        command: whole.start,
        workdir: join(parts, whole.owner, CURRENT),
        ...resolved.startCheck,
        signal: life.signal,
      })
      if (!started.passed) {
        await withdraw(current, seat, candidate)
        sendBack(seat, 'Start check: failed', startFailedText({ command: whole.start, ...started }, candidate.before))
        return
      }
      check = { output: started.output }
    }
    if (givenOn()) {
      await withdraw(current, seat, candidate)
      recordSeat(seat, 'Not judged', 'Its task was given to someone else before a judge had its hand-over.')
      return
    }
    return decide(current, seat, handover, {
      candidate,
      forJudge: {
        part: `${resolved.partsDir}/${seat.team}/${CURRENT}`,
        dir: `${resolved.partsDir}/${whole.owner}/${CURRENT}`,
        open: whole.open,
        check,
        before: candidate.before === undefined ? undefined : `${resolved.partsDir}/${seat.team}/${candidate.before}`,
      },
    })
  }

  /** One hand-over at a time is in the whole, from its copy to its verdict. */
  const wholeLanes = createLanes()
  const WHOLE_LANE = 'whole'

  /**
   * Decide a hand-over. A plan goal's hand-over of a plan with a whole is judged inside the whole, one at a time,
   * once the whole has an accepted version; every other hand-over is judged on its own.
   */
  const review = async (seat: Seat): Promise<void> => {
    const current = run
    const handover = seat.handover
    /* v8 ignore next -- a place is queued only with a hand-over, while a plan is worked on */
    if (current === undefined || handover === undefined) return
    const whole = seat.planGoal === undefined ? undefined : current.plan.whole
    if (whole === undefined) return decide(current, seat, handover, undefined)
    if (seat.team !== whole.owner && !await wholeStands(current)) {
      const reason = `the whole has no accepted version: the goal list of team ${JSON.stringify(whole.owner)}, which makes it, ended without one`
      seat.handover = undefined
      if (seat.state === 'replaced') return
      seat.state = 'stopped'
      recordSeat(seat, 'Not judged', reason)
      markGoal(seat, { kind: 'block', message: reason })
      seat.outcome.resolve({ kind: 'stopped', reason })
      return
    }
    return wholeLanes.run(WHOLE_LANE, async () => reviewInWhole(current, seat, handover))
  }

  /** Give waiting hand-overs of one bench its free judge places. */
  const pump = (bench: Bench): void => {
    while (bench.running < resolved.judgeSeats) {
      const seat = bench.waiting.shift()
      if (seat === undefined) return
      bench.running += 1
      seat.state = 'judging'
      void review(seat)
        .catch((error: unknown) => { ctx.logger.warn(`${name}: the review of ${seat.name} failed: ${messageOf(error)}`) })
        .finally(() => {
          seat.judged?.resolve()
          seat.judged = undefined
          bench.running -= 1
          pump(bench)
        })
    }
  }

  const enqueue = (seat: Seat): void => {
    // The hires of one hirer share a bench; the managers the plan started share one per plan team.
    const key = seat.hirer ?? `plan:${seat.team}`
    const bench = benches.get(key) ?? { running: 0, waiting: [] }
    benches.set(key, bench)
    seat.state = 'queued'
    seat.judged = Promise.withResolvers<void>()
    bench.waiting.push(seat)
    pump(bench)
  }

  const planRoot = (agent: Agent): string => isAbsolute(resolved.planDir)
    ? resolved.planDir
    : join(ctx.workingDirectory.get(agent.session), resolved.planDir)

  const markOf = (current: Run, goal: PlanGoal): GoalMark => {
    if (current.reached.has(goalKey(goal.team, goal.number))) return { kind: 'reached' }
    const state = current.teams.get(goal.team)
    if (state === undefined || state.next !== goal.number - 1) return { kind: 'not-started' }
    if (state.seat !== undefined) return { kind: 'at-work', manager: state.seat.name }
    return state.ended ? { kind: 'stopped', reason: state.stopped ?? '' } : { kind: 'not-started' }
  }

  /** Replace the status file as a whole. */
  const writeStatus = (current: Run): void => {
    const path = join(current.dir, STATUS_FILE)
    const text = statusText(current.plan, goal => markOf(current, goal))
    replaceFile(path, text)
  }

  const endList = (current: Run, state: TeamRun, goals: number, stopped: string | undefined): void => {
    state.ended = true
    state.stopped = stopped
    current.ends.push({ team: state.id, reached: Math.min(state.next, goals), goals, stopped })
    if (current.plan.whole?.owner === state.id) wholeMoved(current)
  }

  /** Planners called back to the plan that submitted it again and whose call-back has not been taken over yet. */
  const resubmitted = new Set<SessionId>()

  const teamRun = (id: string, next: number, ended: boolean): TeamRun => ({
    id, next, seat: undefined, attempts: 0, lastStop: undefined, ended, stopped: undefined,
  })

  /** Index of the first goal of a team's list that is not reached; the list's length when all are. */
  const firstOpen = (current: Run, team: Plan['teams'][number]): number => {
    const index = team.goals.findIndex(goal => !current.reached.has(goalKey(team.id, goal.number)))
    return index < 0 ? team.goals.length : index
  }

  /**
   * Start a manager for every goal that is next in its list and may start: with the `needs` gate, a goal whose
   * `needs` are all reached; at most `goalsAtWork` goals at work at a time.
   */
  const startReady = async (current: Run): Promise<void> => {
    const open = new Map<PlanGoal, { team: Plan['teams'][number]; state: TeamRun }>()
    for (const team of current.plan.teams) {
      const state = current.teams.get(team.id) ?? teamRun(team.id, firstOpen(current, team), false)
      current.teams.set(team.id, state)
      if (state.seat !== undefined || state.ended) continue
      const goal = team.goals[state.next]
      if (goal === undefined) {
        endList(current, state, team.goals.length, undefined)
        continue
      }
      if (resolved.needsGate && !needsReached(goal, current.reached)) continue
      if (state.attempts >= resolved.goalAttempts) {
        endList(current, state, team.goals.length, `goal ${goalKey(team.id, goal.number)} was not reached: ${state.lastStop ?? 'its manager stopped'}`)
        continue
      }
      open.set(goal, { team, state })
    }
    const atWork = [...current.teams.values()].filter(state => state.seat !== undefined).length
    const free = resolved.goalsAtWork === undefined ? open.size : resolved.goalsAtWork - atWork
    for (const goal of startOrder([...open.keys()], { owner: current.plan.whole?.owner, reached: current.reached, free })) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the order holds goals of `open` only
      const { team, state } = open.get(goal)!
      state.attempts += 1
      // A goal the planner left in place is tried again after its call-back: the count in the name never restarts.
      const key = goalKey(team.id, goal.number)
      const started = (current.managers.get(key) ?? 0) + 1
      current.managers.set(key, started)
      // A manager a planner's change of the goal ended is named too, whatever number its goal had.
      const ended = current.before.get(team.id)
      const earlier = Array.from({ length: started - 1 }, (_, index) => managerName(team.id, goal.number, index + 1))
      try {
        const seat = await startSeat({
          parent: current.root,
          role: 'manager',
          name: managerName(team.id, goal.number, started),
          team: team.id,
          hirer: undefined,
          goal,
          before: {
            names: ended === undefined || earlier.includes(ended.name) ? earlier : [...earlier, ended.name],
            findings: ended?.findings ?? [],
          },
          task: goal.text,
          expected: goal.expected,
        })
        current.before.delete(team.id)
        state.seat = seat
        void seat.outcome.promise.then((outcome) => {
          state.seat = undefined
          if (outcome.kind === 'accepted') {
            current.reached.add(goalKey(team.id, goal.number))
            state.next += 1
            state.attempts = 0
            state.lastStop = undefined
          } else {
            state.lastStop = outcome.reason
          }
          current.changed.notify()
        })
      } catch (error: unknown) {
        endList(current, state, team.goals.length, `the manager for goal ${goalKey(team.id, goal.number)} could not be started: ${messageOf(error)}`)
      }
    }
  }

  /**
   * Call a fresh planner back to the plan, then take over what it changed. A goal the planner was told is stuck
   * and then changed or gave up has its manager ended, and its next manager does not count as another attempt;
   * every other stuck goal keeps its manager, and its count of verdicts in a row starts again.
   */
  const replan = async (current: Run, ends: readonly ListEnd[], stuck: readonly StuckGoal[]): Promise<void> => {
    const changed = new Set<Seat>()
    try {
      await replanOnce(current, ends, stuck, changed)
    } finally {
      for (const { seat } of stuck) {
        if (!changed.has(seat)) seat.open = openRows(seat.expected.length)
      }
    }
  }

  const replanOnce = async (current: Run, ends: readonly ListEnd[], stuck: readonly StuckGoal[], changed: Set<Seat>): Promise<void> => {
    const id = brandString<SessionId>(randomUUID())
    reserved.set(id, 'planner')
    try {
      const activation = await startWhenSlotFree('planner', () => ctx.subagents.startActivation({
        ...startOptions(resolved.planner),
        label: 'planner: goal lists ended',
        childId: id,
        delivery: 'caller',
        signal: life.signal,
        prompt: [{ type: 'text', text: replanText(current.task, resolved.planDir, ends, tools.plan, stuck) }],
        parent: current.root,
      }))
      for (const seat of new Set(stuck.map(one => one.seat))) {
        recordSeat(seat, 'Stuck: told the planner', stuckLines(stillOpen(seat.open, seat.expected)))
      }
      try {
        await orAborted(activation.result, life.signal)
      } finally {
        await activation.dispose()
      }
    } finally {
      reserved.delete(id)
    }
    // A planner that ended without submitting changed nothing: every ended list stays ended.
    if (!resubmitted.delete(id)) return
    const reading = await readPlan(current.dir, limits, rules)
    if (reading.plan === undefined) {
      // The plan as it was before stays in force; the problems are kept for whoever reads the results.
      record(current.dir, 'PLAN-PROBLEMS.md', `${planProblemsText(resolved.planDir, reading.problems)}\n\n`)
      return
    }
    current.plan = reading.plan
    for (const team of reading.plan.teams) {
      const state = current.teams.get(team.id)
      if (state === undefined || !state.ended || state.next >= team.goals.length) continue
      state.ended = false
      state.stopped = undefined
      state.attempts = 0
    }
    wholeMoved(current)
    for (const one of stuck) {
      const { seat } = one
      if (changed.has(seat)) continue
      // A hand-over a judge has is decided first: a goal found reached stays reached.
      await seat.judged?.promise
      const state = current.teams.get(seat.team)
      if (state?.seat !== seat || seat.state === 'accepted' || seat.state === 'replaced') continue
      const goal = reading.plan.teams.find(team => team.id === seat.team)?.goals.find(item => item.number === one.goal)
      const same = goal !== undefined && goal.text === seat.task
        && goal.expected.length === seat.expected.length && goal.expected.every((item, index) => item === seat.expected[index])
      if (same) continue
      changed.add(seat)
      current.before.set(seat.team, { name: seat.name, findings: stillOpen(seat.open, seat.expected) })
      state.attempts = Math.max(0, state.attempts - 1)
      endSeat(seat, current.root, 'The planner changed this goal, and a new manager takes it.')
      seat.outcome.resolve({ kind: 'stopped', reason: 'the planner changed the goal' })
    }
  }

  /** What the user asked for: the first of `messages` that the user wrote. */
  const askedIn = (messages: Iterable<{ readonly role: string; readonly source?: UserMessage['source']; readonly content: readonly ContentBlock[] }>): string => {
    for (const message of messages) {
      if (message.role === 'user' && message.source?.kind === 'user') return textOf(message.content)
    }
    return ''
  }

  /**
   * Work a plan until nothing is left to start; returns what each goal list came to. With a `standing`, the
   * plan is taken up from it.
   */
  const direct = async (
    root: Agent, plan: Plan, dir: string, task: string, standing: Standing | undefined, signal: AbortSignal,
  ): Promise<string> => {
    const current: Run = {
      root, dir, task, plan,
      teams: new Map(),
      reached: new Set(standing?.reached),
      managers: new Map(standing?.managers),
      ends: [],
      stuck: [],
      before: new Map(),
      replans: 0,
      planning: false,
      changed: new Pulse(),
      parts: new Map(),
      wholeTurn: Promise.withResolvers<void>(),
    }
    if (plan.whole !== undefined && standing !== undefined) {
      // A run stopped while a hand-over was in the whole left a copy no judge decided on.
      for (const team of plan.teams) {
        const newest = await repair(partsRoot(current), team.id)
        const entry = newest === undefined ? undefined : readIndex(newest.line).at(0)
        if (entry !== undefined) current.parts.set(team.id, entry)
      }
      writeIndex(current)
    }
    // A list that was reached to its end before this start has been reported already: it ends without a call-back.
    for (const team of plan.teams) {
      if (firstOpen(current, team) < team.goals.length) continue
      current.teams.set(team.id, teamRun(team.id, team.goals.length, true))
    }
    run = current
    try {
      while (true) {
        signal.throwIfAborted()
        await startReady(current)
        writeStatus(current)
        const working = [...current.teams.values()].some(state => state.seat !== undefined)
        // A goal that was reached, or whose manager stopped, since judges left it open is with nobody to be stuck.
        current.stuck = current.stuck.filter(one => current.teams.get(one.team)?.seat === one.seat && one.seat.state !== 'accepted')
        if (!current.planning && current.ends.length + current.stuck.length > 0 && current.replans < resolved.replans) {
          current.planning = true
          current.replans += 1
          void replan(current, current.ends.splice(0), current.stuck.splice(0))
            .catch((error: unknown) => { ctx.logger.warn(`${name}: the planner could not be called back: ${messageOf(error)}`) })
            .finally(() => {
              current.planning = false
              current.changed.notify()
            })
        } else if (!working && !current.planning) {
          // Nothing is at work: a list that is still open waits for a goal nobody will reach.
          const waiting = current.plan.teams.filter(team => current.teams.get(team.id)?.ended === false)
          if (waiting.length === 0) break
          for (const team of waiting) {
            // oxlint-disable-next-line typescript/no-non-null-assertion -- every plan team got its state in startReady
            const state = current.teams.get(team.id)!
            const goal = team.goals[state.next]
            endList(current, state, team.goals.length, `goal ${goal === undefined ? '' : goalKey(team.id, goal.number)} waits for ${goal?.needs.join(', ') ?? 'another goal'}, which was not reached`)
          }
          continue
        }
        await orAborted(current.changed.wait(), signal)
      }
    } finally {
      writeStatus(current)
      run = undefined
    }
    await writes
    const lines = current.plan.teams.map((team) => {
      const state = current.teams.get(team.id)
      const done = team.goals.filter(goal => current.reached.has(goalKey(team.id, goal.number))).length
      return `- ${team.id}: ${done} of ${team.goals.length} goals reached${state?.stopped === undefined ? '' : `; ${state.stopped}`}`
    })
    return `Every goal list has ended.\n${lines.join('\n')}\nWhat was handed over and what the judges found is in \`${resolved.planDir}/results/\`.`
  }

  const callerOf = (exec: { readonly agent?: Agent | undefined }, tool: string): Agent => {
    if (exec.agent === undefined) throw new ToolContextUnavailableError(`${tool} requires a calling Agent`)
    return exec.agent
  }

  const textOutput = {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { text: { type: 'string', required: true } },
    },
    render: (_args: unknown, value: { text: string }): ContentBlock[] => [{ type: 'text', text: value.text }],
  } as const

  const planTool = defineTool({
    name: tools.plan,
    description: [
      `Check the plan folder \`${resolved.planDir}/\` and hand it over to be worked on. Call it when the plan's files are written.`,
      'When the check finds problems it returns each one with its file: mend them and call again. When the check passes, the teams work from the plan and there is nothing more for you to do.',
      wholePlanText(resolved.partsDir),
    ].join('\n\n'),
    parameters: {},
    output: textOutput,
    execute: async (_args, exec) => {
      const agent = callerOf(exec, tools.plan)
      const first = agent.session.header.origin !== 'subagent'
      // A continued plan has no first planner: submitting it there would start every goal list from its first goal.
      if (first ? resolved.continuePlan : reserved.get(agent.id) !== 'planner') {
        throw new PlannedTeamsError(`Only the agent that writes the plan calls ${tools.plan}.`, 'PLAN_NOT_PLANNER')
      }
      const dir = planRoot(agent)
      const reading = await readPlan(dir, limits, rules)
      if (reading.plan === undefined) throw new PlannedTeamsError(planProblemsText(resolved.planDir, reading.problems), 'PLAN_INVALID')
      if (!first) {
        resubmitted.add(agent.id)
        exec.concludeTurn()
        return { text: 'The plan passed its check and is taken over.' }
      }
      if (!resolved.startTeams) {
        exec.concludeTurn()
        return { text: 'The plan passed its check. No team is started in this set-up: the plan folder is the result.' }
      }
      if (run !== undefined) throw new PlannedTeamsError('A plan is already being worked on.', 'PLAN_RUNNING')
      requireProvider()
      const text = await direct(agent, reading.plan, dir, askedIn(agent.session.deriveMessages()), undefined, exec.signal)
      exec.concludeTurn()
      return { text }
    },
    presentCall: () => ({ card: 'generic', title: 'Submit the plan' }),
    presentResult: () => ({ card: 'generic' }),
  })

  /** The agent a hirer hired under a name, by its whole name or the name the hirer gave it; the newest when several fit. */
  const hiredAs = (hirer: SessionId, called: string): Seat | undefined => {
    let found: Seat | undefined
    for (const id of hires.get(hirer) ?? []) {
      const seat = seats.get(id)
      if (seat !== undefined && (seat.name === called || seat.name.split('/').at(-1) === called)) found = seat
    }
    return found
  }

  const hireTool = defineTool({
    name: tools.hire,
    description: [
      'Hire one agent, or a team, for a part of your task.',
      'A worker does the part itself. A team comes with its own manager, who divides the part and hires for it. Hire a team for a part that is itself more than one agent can carry.',
      'The hired agent starts with the project description, the notes meant for it, your `task` and your `expected` results, and with nothing else from your conversation: write the task so that it stands alone, with the paths it needs.',
      `It works on its own. When it hands over, a judge checks its result against \`expected\`; you get a message when the judge has found every expected result reached, or when the agent stops with its task open. You can have ${resolved.teamSize} hired agents at work at a time.`,
    ].join('\n\n'),
    parameters: {
      role: { type: 'string', required: true, enum: ['worker', 'team'], description: '`worker` for one agent that does the task itself, `team` for a manager that hires for it.' },
      name: { type: 'string', description: 'A short name for the hired agent: lower-case letters, digits and hyphens, starting with a letter, at most 32 characters. Other agents address it by this name.' },
      task: { type: 'string', required: true, description: 'What the hired agent is to make or find out, complete in itself.' },
      expected: { type: 'array', required: true, items: { type: 'string' }, description: 'What its result must show to count as done, one checkable statement per entry. The agent and the judge both work from exactly these.' },
      ...resolved.missesBeforeWayOut === undefined
        ? {}
        : { replaces: { type: 'string', description: 'Name of an agent you hired whose task this one takes over, whole or in part. That agent\'s work ends, and the hired agent is given what judges found on it.' } },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string', required: true }, text: { type: 'string', required: true } },
      },
      render: (_args, value): ContentBlock[] => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const hirer = callerOf(exec, tools.hire)
      const own = seats.get(hirer.id)
      if (own === undefined) throw new PlannedTeamsError(`${tools.hire} is for agents that work on a task of the plan.`, 'PLAN_NO_TASK')
      if (own.state === 'replaced') throw new PlannedTeamsError(GIVEN_ON_TEXT, 'PLAN_NO_TASK')
      own.nudges = 0
      const task = args.task.trim()
      const expected = args.expected.map(item => item.trim()).filter(item => item.length > 0)
      if (task.length === 0) throw new ToolArgsError(['task is empty: say what the hired agent is to make'])
      if (task.length > limits.taskChars) {
        throw new ToolArgsError([`task has ${task.length} characters and ${limits.taskChars} is the most: put long material in a file and name its path`])
      }
      if (expected.length === 0) throw new ToolArgsError(['expected is empty: list what the result must show, one checkable statement per entry'])
      if (args.name !== undefined && !AGENT_NAME.test(args.name)) {
        throw new ToolArgsError(['name takes lower-case letters, digits and hyphens, starts with a letter and has at most 32 characters'])
      }
      const replaced = args.replaces === undefined ? undefined : hiredAs(hirer.id, args.replaces)
      if (args.replaces !== undefined && replaced === undefined) {
        throw new ToolArgsError([`replaces names ${JSON.stringify(args.replaces)}, and you hired nobody by that name: nothing was started`])
      }
      // The agent whose task is taken over ends its work, so it does not count as at work.
      const busy = atWork(hirer.id).filter(hired => hired !== replaced)
      if (busy.length >= resolved.teamSize) {
        throw new PlannedTeamsError(
          `You have ${busy.length} hired agents at work, which is the most at a time. Nothing was started. Hire again when one of them is done, or hire a team and let its manager hire further.`,
          'PLAN_SPAN_FULL',
        )
      }
      if (replaced !== undefined) {
        // A hand-over a judge has is decided first.
        await replaced.judged?.promise
        if (replaced.state === 'accepted') {
          return { name: replaced.name, text: `A judge has found every expected result of ${JSON.stringify(replaced.name)} reached meanwhile, so its task is done. Nothing was started.` }
        }
        if (replaced.state !== 'replaced') endSeat(replaced, ctx.subagents.rootOf(hirer), 'Its task was given out again by whoever hired it.')
      }
      const seat = await startSeat({
        parent: hirer,
        role: args.role === 'team' ? 'manager' : 'worker',
        name: args.name,
        team: own.team,
        hirer: hirer.id,
        goal: undefined,
        before: replaced === undefined
          ? { names: [], findings: [] }
          : { names: [replaced.name], findings: stillOpen(replaced.open, replaced.expected) },
        task,
        expected,
      })
      const follows = 'It works on its own from here: you get a message when a judge has found its expected results reached, or when it stops with its task open.'
      if (replaced !== undefined) recordSeat(replaced, `Replaced by ${JSON.stringify(seat.name)}`, taskText(task, expected))
      return {
        name: seat.name,
        text: replaced === undefined
          ? `Hired ${JSON.stringify(seat.name)}. ${follows}`
          : `Hired ${JSON.stringify(seat.name)} in place of ${JSON.stringify(replaced.name)}, whose work has ended. ${follows}`,
      }
    },
    presentCall: args => ({ card: 'generic', title: `Hire ${args.role === 'team' ? 'a team' : 'a worker'}`, rawInput: args.task }),
    presentResult: () => ({ card: 'generic' }),
  })

  const handoverTool = defineTool({
    name: tools.handover,
    description: [
      'Hand over the result of your task.',
      'Your first call returns your expected results for you to check your result against yourself. Call again with `check` to hand over: a check that leaves an expected result open sends you back to work; a check without open results goes to a judge, who checks the result independently. You get a message with what the judge found.',
      'Hand over only when the agents you hired are done.',
    ].join('\n\n'),
    parameters: {
      account: { type: 'string', required: true, description: 'What you made and where it is: paths, how to start or open it, and anything a stranger needs to check it.' },
      check: {
        type: 'array',
        description: 'Your own check, one entry for each expected result in the order they were given. Leave out on the first call.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            found: { type: 'string', required: true, description: 'What you found when you checked this expected result on the result itself.' },
            met: { type: 'boolean', required: true, description: 'Whether the result, as it stands now, meets it.' },
          },
        },
      },
    },
    output: textOutput,
    // oxlint-disable-next-line typescript/require-await -- async keeps a refused hand-over a rejection, as the tool executor expects
    execute: async (args, exec) => {
      const agent = callerOf(exec, tools.handover)
      const seat = seats.get(agent.id)
      if (seat === undefined) throw new PlannedTeamsError(`${tools.handover} is for agents that work on a task of the plan.`, 'PLAN_NO_TASK')
      seat.nudges = 0
      if (seat.state === 'replaced') {
        exec.concludeTurn()
        return { text: GIVEN_ON_TEXT }
      }
      // In each of these three the caller can only wait for a message, and that message starts its next turn.
      if (seat.state === 'accepted') {
        exec.concludeTurn()
        return { text: ACCEPTED_ALREADY_TEXT }
      }
      if (seat.state === 'queued' || seat.state === 'judging') {
        exec.concludeTurn()
        return { text: WITH_JUDGE_TEXT }
      }
      const busy = atWork(agent.id)
      if (busy.length > 0) {
        exec.concludeTurn()
        return { text: hiresAtWorkText(busy.map(hired => hired.name)) }
      }
      if (args.check === undefined || !seat.asked) {
        seat.asked = true
        return { text: selfCheckText(tools.handover, seat.expected, seat.last) }
      }
      if (args.check.length !== seat.expected.length) {
        throw new PlannedTeamsError(
          `\`check\` has ${args.check.length} entries and your task has ${seat.expected.length} expected results: give one entry for each, in their order.`,
          'PLAN_CHECK_MISMATCH',
        )
      }
      const check: Finding[] = seat.expected.map((expected, index) => {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- the lengths were compared above
        const entry = args.check![index]!
        return { expected, found: bound(entry.found.trim(), limits.findingChars), reached: entry.met }
      })
      const account = bound(args.account.trim(), limits.accountChars)
      // The next hand-over starts with a fresh check.
      seat.asked = false
      const open = check.filter(finding => !finding.reached)
      if (open.length > 0) {
        seat.state = 'working'
        seat.misses += 1
        recordSeat(seat, 'Own check: open', open.map(finding => `- ${finding.expected} — ${finding.found}`).join('\n'))
        return { text: selfCheckOpenText(open, check.length, hintFor(seat)) }
      }
      seat.handover = { account, check }
      recordSeat(seat, 'Handed over', account)
      enqueue(seat)
      exec.concludeTurn()
      const owner = seat.planGoal === undefined ? undefined : run?.plan.whole?.owner
      const waits = owner !== undefined && owner !== seat.team && run?.parts.has(owner) === false
      return { text: waits ? HANDED_OVER_NO_WHOLE_TEXT : HANDED_OVER_TEXT }
    },
    presentCall: () => ({ card: 'generic', title: 'Hand over' }),
    presentResult: () => ({ card: 'generic' }),
  })

  ctx.on('agent/created', ({ agent }) => {
    if (resolved.withhold.length > 0) agent.ctx.tools.restrict({ deny: resolved.withhold })
    const first = agent.session.header.origin !== 'subagent'
    // With a plan to continue, the first agent writes none: it gets nothing from this plugin.
    if (first && resolved.continuePlan) return
    const seat = seats.get(agent.id)
    let spec: RoleSpec | undefined
    if (first || reserved.get(agent.id) === 'planner') spec = resolved.planner
    else if (seat !== undefined) spec = seat.role === 'manager' ? resolved.manager : resolved.worker
    else if (reserved.get(agent.id) === 'judge') spec = resolved.judge
    // An agent this plugin did not start, such as a copy an agent made of itself, gets nothing from it.
    if (spec === undefined) return
    const scope = createScope(ctx, agent)
    if (spec === resolved.planner) scope.ctx.tools.register(planTool)
    if (seat !== undefined) {
      scope.ctx.tools.register(hireTool)
      scope.ctx.tools.register(handoverTool)
      seat.agent = agent
      markGoal(seat, { kind: 'open' })
    }
    agent.ctx.effect(() => async () => { await scope.dispose() }, `${name}.agent`)
  })

  // An agent that would end its turn with its task open, and nobody at work for it, is sent back to the task.
  ctx.on('agent/turn-stopping', ({ agent }) => {
    const seat = seats.get(agent.id)
    if (seat === undefined || seat.state !== 'working' || seat.nudges >= resolved.idleNudges) return
    if (atWork(seat.id).length > 0) return
    seat.nudges += 1
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: nudgeText(tools.handover, hirerName(seat)) }],
      source: { kind: 'planned-teams', form: 'notice', summary: 'task still open' },
    }))
  })

  ctx.on('agent/status', ({ agent, status }) => {
    const seat = seats.get(agent.id)
    if (seat === undefined) return
    if (status === 'running') {
      // A message brought a stopped agent back to its task.
      if (seat.state === 'stopped') {
        seat.state = 'working'
        seat.nudges = 0
        markGoal(seat, { kind: 'resume' })
      }
      return
    }
    if (seat.state !== 'working' || atWork(seat.id).length > 0) return
    let lastWords = ''
    for (const message of agent.session.deriveMessages()) {
      if (message.role !== 'assistant') continue
      const text = textOf(message.content).trim()
      if (text.length > 0) lastWords = text
    }
    stop(seat, lastWords)
  })

  // With `continuePlan` the first agent's turn is the work on the plan: it enters no step, so no model is asked.
  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next): Promise<PreStepDecision> => {
    if (!resolved.continuePlan || agent.session.header.origin === 'subagent') return next()
    const task = askedIn(messages)
    if (task.length === 0) {
      ctx.logger.warn(`${name}: a message to the first agent that is not the user's task was left unanswered: with continuePlan that agent takes no step`)
      return { kind: 'reject' }
    }
    const dir = planRoot(agent)
    const reading = await readPlan(dir, limits, rules)
    if (reading.plan === undefined) throw new PlannedTeamsError(planProblemsText(resolved.planDir, reading.problems), 'PLAN_INVALID')
    const stood = await readStanding(dir, reading.plan)
    if (stood.standing === undefined) throw new PlannedTeamsError(notContinuableText(resolved.planDir, stood.problems), 'PLAN_NOT_CONTINUABLE')
    requireProvider()
    ctx.logger.info(`${name}: ${await direct(agent, reading.plan, dir, task, stood.standing, signal)}`)
    return { kind: 'reject' }
  })

  // The planner takes no part once the plan is worked on, so a message to it would only start it again.
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name !== resolved.messageTool || run === undefined || exec.agent === undefined) return next()
    if (!isRecord(exec.arguments) || exec.arguments['agent'] !== ROOT_AGENT_NAME) return next()
    throw new PlannedTeamsError(rootUnreadText(ROOT_AGENT_NAME, tools.handover), 'PLAN_ROOT_UNREAD')
  })

  const messagesDir = resolved.messagesDir
  if (messagesDir === undefined) return

  /** One lane for each recipient: a recipient that is slow to take a message holds only its own later messages. */
  const lanes = createLanes()
  /** Message files taken up and not yet moved aside. One that could not be moved stays here, so it is delivered once. */
  const taken = new Set<string>()

  /** Move a message file aside as delivered, or as failed with `failure` in a file beside it. */
  const moveAside = async (file: string, failure: string | undefined): Promise<void> => {
    const folder = join(messagesDir, failure === undefined ? 'delivered' : 'failed')
    await mkdir(folder, { recursive: true })
    await rename(join(messagesDir, file), join(folder, file))
    if (failure !== undefined) await writeFile(join(folder, `${file}.error.txt`), `${failure}\n`)
  }

  /**
   * Deliver the message of one file to the agent it names, and move the file aside. Words the user said after
   * seeing the result are kept in {@link USER_FILE} once they are delivered; when they cannot be kept, because no
   * plan is worked on or they are about a team the plan does not have, nothing is delivered.
   */
  const deliverTo = async (file: string, message: OutsideMessage): Promise<void> => {
    const { to, text } = message
    const named = [...seats.values()].find(seat => seat.name === to)
    const about = message.about ?? named?.team ?? WHOLE
    const current = run
    let failure: string | undefined
    if (message.verdict && current === undefined) {
      failure = 'no plan is being worked on, so what the user said after seeing the result cannot be kept: nothing was delivered'
    } else if (message.verdict && about !== WHOLE && current?.plan.teams.every(team => team.id !== about) === true) {
      failure = `"about" names ${JSON.stringify(about)}, and the plan has no such team: nothing was delivered`
    } else {
      try {
        await tell(named?.id ?? brandString<SessionId>(to), text)
        if (message.verdict && current !== undefined) record(current.dir, USER_FILE, userEntry(new Date(), about, text))
      } catch (error: unknown) {
        failure = named === undefined
          ? `no agent of this plan is named ${JSON.stringify(to)}, and as a Session id it could not be reached: ${messageOf(error)}`
          : messageOf(error)
      }
    }
    await moveAside(file, failure)
  }

  /**
   * Take up every new message file of the outside folder, oldest name first. Each is delivered in the lane of the
   * agent it names and then moved aside; a file that cannot be read as a message is moved aside at once.
   */
  const deliverOutside = async (): Promise<void> => {
    let files: string[]
    try {
      files = (await readdir(messagesDir)).filter(file => file.endsWith('.json') && !taken.has(file)).sort()
    } catch {
      // The folder does not exist until its first message is written.
      return
    }
    for (const file of files) {
      taken.add(file)
      const release = (): void => { taken.delete(file) }
      const failed = (error: unknown): void => {
        ctx.logger.warn(`${name}: the outside message ${file} could not be moved aside: ${messageOf(error)}`)
      }
      let message: OutsideMessage
      try {
        message = readOutsideMessage(JSON.parse(await readFile(join(messagesDir, file), 'utf8')))
      } catch (error: unknown) {
        await moveAside(file, messageOf(error)).then(release, failed)
        continue
      }
      void lanes.run(message.to, () => deliverTo(file, message)).then(release, failed)
    }
  }

  ctx.effect(() => {
    const watching = (async (): Promise<void> => {
      while (!life.signal.aborted) {
        try {
          await deliverOutside()
        } catch (error: unknown) {
          ctx.logger.warn(`${name}: the outside message folder could not be read: ${messageOf(error)}`)
        }
        try {
          await delay(resolved.messagesPollMs, undefined, { signal: life.signal, ref: false })
        } catch {
          // The wait ends by the abort that ends the watching.
          return
        }
      }
    })()
    return async () => {
      life.abort(/* plain-error: unload reason of the plugin's own signal; work it cuts short is recorded as text. */ new Error(`${name} was unloaded`))
      await watching
      await lanes.idle()
    }
  }, `${name}.messages`)
}
