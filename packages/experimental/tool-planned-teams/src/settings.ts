/**
 * The plugin's configuration with every default filled in.
 * @module
 */

import { isAbsolute, normalize } from 'node:path'

import type { Config, RoleConfig } from './index.ts'
import type { HeavyRule } from './places.ts'
import type { PlanLimits } from './plan.ts'

/** The plugin's name, as it stands in front of its log lines and errors. */
export const PLUGIN = 'tool-planned-teams'

/** A model a role is pinned to. */
export interface Route {
  readonly provider: string
  readonly model: string
}

/** One role with its defaults filled in. */
export interface RoleSpec {
  readonly agentPreset: string
  readonly route: Route | undefined
}

/** The most characters of each text; see `limits` of {@link Config}. */
export interface TextLimits extends PlanLimits {
  readonly materialChars: number
  readonly taskChars: number
  readonly accountChars: number
  readonly findingChars: number
  /** Undefined while the user's words are never cut. */
  readonly userChars: number | undefined
}

/** {@link Config} with every default filled in. */
export interface Settings {
  readonly provider: string
  readonly planDir: string
  readonly planner: RoleSpec
  readonly manager: RoleSpec
  readonly worker: RoleSpec
  readonly judge: RoleSpec
  readonly answerer: RoleSpec
  readonly tools: {
    readonly plan: string
    readonly takeOn: string
    readonly divide: string
    readonly hire: string
    readonly handover: string
    readonly account: string
    readonly post: string
  }
  readonly messageTool: string
  readonly teamSize: number
  /** The most teams agents open under one request of the user, and under the first task. */
  readonly teams: { readonly perRequest: number; readonly firstTask: number }
  readonly judgeSeats: number
  readonly missesBeforeHint: number
  readonly missesBeforeWayOut: number | undefined
  readonly idleNudges: number
  readonly commandCheckMs: number
  readonly goalAttempts: number
  readonly replans: number
  readonly needsGate: boolean
  readonly goalsAtWork: number | undefined
  readonly requireWhole: boolean
  /** With `/` separators and no `.` or `..` part. */
  readonly partsDir: string
  readonly joining: { readonly timeoutMs: number; readonly outputChars: number }
  readonly versionsKept: number
  readonly limits: TextLimits
  /** Undefined while no picture is asked for or kept. */
  readonly judgePictures: { readonly keep: number; readonly maxBytes: number } | undefined
  readonly messagesDir: string | undefined
  readonly messagesPollMs: number
  readonly pictures: string | undefined
  readonly withhold: readonly string[]
  readonly startTeams: boolean
  readonly continuePlan: boolean
  readonly stayOpen: boolean
  /** The most teams and requests the manager of a new request is shown, and the most findings an agent starts with. */
  readonly shown: { readonly teams: number; readonly requests: number; readonly posts: number }
  /** Path of the file with what holds for all work, from the run folder. */
  readonly rulesFile: string
  /** Undefined while no command waits for a place. */
  readonly heavy: {
    readonly count: number
    readonly rules: readonly HeavyRule[]
    readonly freeMemoryPercent: number
    readonly pollMs: number
  } | undefined
  readonly slotWaitMs: number
  /** What is done when a model could not be asked: the first pause, and the failures in a row after which it is given up. */
  readonly outage: { readonly pauseMs: number; readonly times: number }
  /** How long nobody is at work while tasks are open before whoever waits is woken. */
  readonly stillMs: number
}

function resolveRole(owner: string, config: RoleConfig): RoleSpec {
  if ((config.provider === undefined) !== (config.model === undefined)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: ${owner} needs provider and model together, or neither`)
  }
  return {
    agentPreset: config.agentPreset,
    route: config.provider === undefined || config.model === undefined
      ? undefined
      : { provider: config.provider, model: config.model },
  }
}

/** A pattern of the configuration as a regular expression. */
function patternOf(owner: string, pattern: string): RegExp {
  try {
    return new RegExp(pattern)
  } catch (error: unknown) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: ${owner} is no regular expression: ${pattern}`, { cause: error })
  }
}

/** A path of the configuration that has to stay inside the run folder, with `/` separators and no `.` or `..` part. */
function insideRun(owner: string, path: string): string {
  const inside = normalize(path).replaceAll('\\', '/').replace(/\/$/, '')
  if (isAbsolute(inside) || inside === '.' || inside === '..' || inside.startsWith('../')) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: ${owner} must lie inside the working directory and be written from there`)
  }
  return inside
}

/**
 * Fill in every default of a configuration and check what the schema cannot.
 * @param config - the configuration as loaded.
 * @returns the configuration every later step reads.
 * @throws TypeError when a role names a provider without a model, `messagesDir` or `pictures` is not absolute,
 * `partsDir` or `rulesFile` is absolute or leaves the working directory, or two tools have the same name.
 */
export function resolve(config: Config): Settings {
  if (config.messagesDir !== undefined && !isAbsolute(config.messagesDir)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: messagesDir must be an absolute path`)
  }
  if (config.pictures !== undefined && !isAbsolute(config.pictures)) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: pictures must be an absolute path`)
  }
  const { heavy } = config
  const tools = {
    plan: config.tools?.plan ?? 'submit_plan',
    takeOn: config.tools?.takeOn ?? 'take_on',
    divide: config.tools?.divide ?? 'divide',
    hire: config.tools?.hire ?? 'hire',
    handover: config.tools?.handover ?? 'handover',
    account: config.tools?.account ?? 'maker_account',
    post: config.tools?.post ?? 'post',
  }
  const names = Object.values(tools)
  const twice = names.find((name, index) => names.indexOf(name) !== index)
  if (twice !== undefined) {
    throw /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: two of its tools are called ${JSON.stringify(twice)}`)
  }
  return {
    provider: config.subagentProvider ?? 'spawn',
    planDir: config.planDir ?? 'plan',
    planner: resolveRole('planner', config.planner),
    manager: resolveRole('manager', config.manager),
    worker: resolveRole('worker', config.worker),
    judge: resolveRole('judge', config.judge),
    answerer: resolveRole('answerer', config.answerer ?? config.judge),
    tools,
    messageTool: config.messageTool ?? 'send_message',
    teamSize: config.teamSize ?? 10,
    teams: { perRequest: config.teams?.perRequest ?? 10, firstTask: config.teams?.firstTask ?? 40 },
    judgeSeats: config.judgeSeats ?? 2,
    missesBeforeHint: config.missesBeforeHint ?? 2,
    missesBeforeWayOut: config.missesBeforeWayOut,
    idleNudges: config.idleNudges ?? 2,
    commandCheckMs: config.commandCheckMs ?? 1_200_000,
    goalAttempts: config.goalAttempts ?? 2,
    replans: config.replans ?? 3,
    needsGate: config.gating?.needs ?? true,
    goalsAtWork: config.goalsAtWork,
    requireWhole: config.requireWhole ?? false,
    partsDir: insideRun('partsDir', config.partsDir ?? 'parts'),
    joining: { timeoutMs: config.joining?.timeoutMs ?? 120_000, outputChars: config.joining?.outputChars ?? 4000 },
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
      userChars: config.limits?.userChars,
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
    stayOpen: config.stayOpen ?? false,
    shown: { teams: config.shown?.teams ?? 40, requests: config.shown?.requests ?? 12, posts: config.shown?.posts ?? 5 },
    rulesFile: insideRun('rulesFile', config.rulesFile ?? 'CONTEXT.md'),
    heavy: heavy === undefined
      ? undefined
      : {
        count: heavy.count,
        rules: heavy.commands.map(({ tool, command }) => ({
          tool: patternOf('heavy.commands[].tool', tool),
          command: command === undefined ? undefined : patternOf('heavy.commands[].command', command),
        })),
        freeMemoryPercent: heavy.freeMemoryPercent ?? 10,
        pollMs: heavy.pollMs ?? 5000,
      },
    slotWaitMs: config.slotWaitMs ?? 5000,
    outage: { pauseMs: config.outage?.pauseMs ?? 30_000, times: config.outage?.times ?? 40 },
    stillMs: config.stillMs ?? 60_000,
  }
}
