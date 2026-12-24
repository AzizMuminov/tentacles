/**
 * Configuration of the plugin, and its defaults.
 * @module
 */

import { isAbsolute, normalize } from 'node:path'

import z from '@deepseek-ai/schemastery'

/** Name of the plugin, as the Loader and its messages use it. */
export const PLUGIN = 'tool-planned-teams'

/** How the agents of one role are started. */
export interface RoleConfig {
  /** Preset the role's agents are composed from. */
  agentPreset: string
  /** Model provider for the role's agents; set together with `model`, or leave both out to follow the first agent's. */
  provider?: string
  /** Model for the role's agents; set together with `provider`. */
  model?: string
}

/** Plugin configuration. */
export interface Config {
  /** Subagent provider every agent is started through. Default `spawn`. */
  subagentProvider?: string
  /** Folder of the colony's own files, inside the working directory. Default `colony`. */
  dir?: string
  /** Folder that holds a folder for each team, inside the working directory. Default `work`. */
  workDir?: string
  /** Planners: the agent nobody hired is the first, and a fresh one is started for every later call. */
  planner: RoleConfig
  /** Who answers the question what a goal is made of. Default: as `planner`. */
  asker?: RoleConfig
  /** Managers: agents whose goal several people make. */
  manager: RoleConfig
  /** Workers: agents that make their goal themselves. */
  worker: RoleConfig
  /** Names of the tools this plugin registers. */
  tools?: {
    /** Default `hire`. */
    hire?: string
    /** Default `split`. */
    split?: string
    /** Default `hand_in`. */
    handIn?: string
    /** Default `judge`. */
    judge?: string
    /** Default `wait_for`. */
    waitFor?: string
    /** Default `change_team`. */
    changeTeam?: string
    /** Default `set_check`. */
    setCheck?: string
  }
  /** Name of the tool agents write to each other with; a message to the first agent through it is refused. Default `send_message`. */
  messageTool?: string
  /** Times in a row an agent that ends its turn with something left to do is sent back to it. Default 2. */
  idleNudges?: number
  /** Levels of teams, from the first one down, whose finished result a fresh planner looks at. Default 2. */
  plannerLooks?: number
  /** The checks planners write during a run. */
  checks?: {
    /** Milliseconds after which a check that has not ended is stopped and counts as broken. Default 120000. */
    timeoutMs?: number
    /** The most characters kept of what a check printed; the end is kept. Default 3000. */
    outputChars?: number
    /** Checks that run at a time. Default 1. */
    atATime?: number
    /** Refusals of one team by one check, in a row, after which a planner is called. Default 2. */
    refusalsBeforePlanner?: number
  }
  /** The most characters of each text. */
  limits?: {
    /** A goal. Default 6000. */
    goalChars?: number
    /** What is given on of `JOB.md`, of `TEAM-OR-WORKER.md`, and of the words for a role. Default 8000. */
    jobChars?: number
    /** What a team says about its result. Default 4000. */
    accountChars?: number
    /** What somebody found or misses. Default 3000. */
    foundChars?: number
    /** What the user said later, as one agent is given it; the newest words are kept. Default 6000. */
    userChars?: number
    /** Teams named in one text. Default 80. */
    teamsListed?: number
  }
  /** Absolute folder of the pictures the user gave. Every agent is told their paths. Unset: there are none. */
  pictures?: string
  /** The most of those pictures shown with the question what a goal is made of. Default 6. */
  picturesShown?: number
  /** Absolute folder watched for JSON files with messages and changes from outside the run. Unset: no folder is watched. */
  messagesDir?: string
  /** Milliseconds between two looks into `messagesDir`. Default 2000. */
  messagesPollMs?: number
  /** Names of tools that other plugins offer to every agent and that no agent of this composition is shown. Default: none. */
  withhold?: string[]
  /**
   * Whether the folder holds a colony whose work was stopped part-way. True takes it up from its JSON files when the
   * first agent is given its task, without asking a model for that agent: teams that are done stay done, every other
   * one gets a fresh agent. Default false.
   */
  continueRun?: boolean
  /** Starts that run at the same time. Default 4. */
  startsAtOnce?: number
  /** Milliseconds between two looks for a free place while the tree is at its limit of live agents. Default 2000. */
  slotWaitMs?: number
  /**
   * Milliseconds between two looks whether anybody works or is about to be woken. After two looks in a row without, what
   * an agent put on hold goes on, or whoever left something undone counts as stopped. Default 5000.
   */
  standstillMs?: number
  /** What happens when an agent's model cannot be asked. */
  outage?: {
    /** Milliseconds before the agent is asked again; doubles with every failure in a row, up to ten times as long. Default 30000. */
    pauseMs?: number
    /** Times in a row an agent is asked again before it counts as stopped. Default 12. */
    times?: number
  }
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
  dir: z.string().min(1).default('colony'),
  workDir: z.string().min(1).default('work'),
  planner: role().required(),
  // Without this default, an asker nobody configured is read as one without its preset.
  asker: role().default(undefined as never),
  manager: role().required(),
  worker: role().required(),
  tools: z.object({
    hire: z.string().default('hire'),
    split: z.string().default('split'),
    handIn: z.string().default('hand_in'),
    judge: z.string().default('judge'),
    waitFor: z.string().default('wait_for'),
    changeTeam: z.string().default('change_team'),
    setCheck: z.string().default('set_check'),
  }),
  messageTool: z.string().default('send_message'),
  idleNudges: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(2),
  plannerLooks: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(2),
  checks: z.object({
    timeoutMs: z.number().step(1).min(1000).max(Number.MAX_SAFE_INTEGER).default(120_000),
    outputChars: count().default(3000),
    atATime: count().default(1),
    refusalsBeforePlanner: count().default(2),
  }),
  limits: z.object({
    goalChars: count().default(6000),
    jobChars: count().default(8000),
    accountChars: count().default(4000),
    foundChars: count().default(3000),
    userChars: count().default(6000),
    teamsListed: count().default(80),
  }),
  pictures: z.string(),
  picturesShown: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(6),
  messagesDir: z.string(),
  messagesPollMs: count().default(2000),
  withhold: z.array(String).default([]),
  continueRun: z.boolean().default(false),
  startsAtOnce: count().default(4),
  slotWaitMs: count().default(2000),
  standstillMs: count().default(5000),
  outage: z.object({ pauseMs: count().default(30_000), times: count().default(12) }),
})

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

/** {@link Config} with every default filled in. */
export interface Settings {
  readonly provider: string
  /** With `/` separators and no `.` or `..` part, as is `workDir`. */
  readonly dir: string
  readonly workDir: string
  readonly planner: RoleSpec
  readonly asker: RoleSpec
  readonly manager: RoleSpec
  readonly worker: RoleSpec
  readonly tools: Required<NonNullable<Config['tools']>>
  readonly messageTool: string
  readonly idleNudges: number
  readonly plannerLooks: number
  readonly checks: Required<NonNullable<Config['checks']>>
  readonly limits: Required<NonNullable<Config['limits']>>
  readonly pictures: string | undefined
  readonly picturesShown: number
  readonly messagesDir: string | undefined
  readonly messagesPollMs: number
  readonly withhold: readonly string[]
  readonly continueRun: boolean
  readonly startsAtOnce: number
  readonly slotWaitMs: number
  readonly standstillMs: number
  readonly outage: Required<NonNullable<Config['outage']>>
}

function wrong(what: string): TypeError {
  return /* plain-error: plugin load-time config validation fails loud without a machine code. */ new TypeError(`${PLUGIN}: ${what}`)
}

function resolveRole(owner: string, config: RoleConfig): RoleSpec {
  if ((config.provider === undefined) !== (config.model === undefined)) throw wrong(`${owner} needs provider and model together, or neither`)
  return {
    agentPreset: config.agentPreset,
    route: config.provider === undefined || config.model === undefined ? undefined : { provider: config.provider, model: config.model },
  }
}

function insideFolder(field: string, value: string): string {
  const path = normalize(value).replaceAll('\\', '/').replace(/\/$/, '')
  if (isAbsolute(path) || path === '.' || path === '..' || path.startsWith('../')) throw wrong(`${field} must be a folder inside the working directory, written from there`)
  return path
}

/**
 * Fill in every default of a configuration and check what the schema cannot.
 * @param config - the configuration as loaded.
 * @returns the configuration every later step reads.
 * @throws TypeError when a role names a provider without a model, or a folder is not where it has to be.
 */
export function resolve(config: Config): Settings {
  const dir = insideFolder('dir', config.dir ?? 'colony')
  const workDir = insideFolder('workDir', config.workDir ?? 'work')
  if (dir === workDir || dir.startsWith(`${workDir}/`) || workDir.startsWith(`${dir}/`)) throw wrong('dir and workDir may not hold each other')
  for (const field of ['messagesDir', 'pictures'] as const) {
    const path = config[field]
    if (path !== undefined && !isAbsolute(path)) throw wrong(`${field} must be an absolute path`)
  }
  const planner = resolveRole('planner', config.planner)
  return {
    provider: config.subagentProvider ?? 'spawn',
    dir,
    workDir,
    planner,
    asker: config.asker === undefined ? planner : resolveRole('asker', config.asker),
    manager: resolveRole('manager', config.manager),
    worker: resolveRole('worker', config.worker),
    tools: {
      hire: 'hire', split: 'split', handIn: 'hand_in', judge: 'judge', waitFor: 'wait_for', changeTeam: 'change_team', setCheck: 'set_check',
      ...config.tools,
    },
    messageTool: config.messageTool ?? 'send_message',
    idleNudges: config.idleNudges ?? 2,
    plannerLooks: config.plannerLooks ?? 2,
    checks: { timeoutMs: 120_000, outputChars: 3000, atATime: 1, refusalsBeforePlanner: 2, ...config.checks },
    limits: { goalChars: 6000, jobChars: 8000, accountChars: 4000, foundChars: 3000, userChars: 6000, teamsListed: 80, ...config.limits },
    pictures: config.pictures,
    picturesShown: config.picturesShown ?? 6,
    messagesDir: config.messagesDir,
    messagesPollMs: config.messagesPollMs ?? 2000,
    withhold: config.withhold ?? [],
    continueRun: config.continueRun ?? false,
    startsAtOnce: config.startsAtOnce ?? 4,
    slotWaitMs: config.slotWaitMs ?? 2000,
    standstillMs: config.standstillMs ?? 5000,
    outage: { pauseMs: 30_000, times: 12, ...config.outage },
  }
}
