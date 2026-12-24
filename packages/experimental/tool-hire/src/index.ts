/**
 * Model-facing hiring by role, review on request and reviewed hand-in over the subagent seam.
 * The hiring tool starts an agent in one of the deployment's roles, each bound
 * to an agent preset and optionally to a model, and returns its name without
 * waiting for it. The hand-in tool lets a hired agent submit its work: a fresh
 * critic writes down the points a result must have for the goal of the task to be reached and judges each one,
 * reading the task and every later message the agent's hirer sent it from the agent's own conversation; the goal
 * counts as reached when every point is; the critic's fixes return
 * to the same agent, and the agent's hirer receives the hand-in with the critic's
 * verdict when the goal is reached or the agent's review rounds are used up. A hirer also hears at once
 * when a critic reports that the task itself keeps the result from being better,
 * and when no critic verdict could be obtained. The review tool has a critic judge the caller's result as it
 * stands, at any point of its work: its own work where it hired nobody, otherwise its whole result. Only the caller
 * reads that verdict; it uses no review round and ends no goal. Optional rules apply to every agent alike, whatever the
 * size of the tree: a limit on the agents one caller has at work at once, a judgement of the hirer's own whole
 * result after each accepted hand-in with the earlier judgements handed to the next critic, a new set of review
 * rounds when the hirer sends new work, and a count of the tool calls an agent makes itself, shown to that agent
 * and optionally limited. One judgement of a hirer's whole result runs at a time: hand-ins accepted while it runs
 * share the next one. A role may name several models with weights; its hires take them in a fixed repeating order.
 * With goal lists on, every hire carries an ordered list of goals and reaches them one at a time: each goal is
 * worked on by a fresh agent in the hired role, which is given the hirer's task, that one goal and an account of
 * each goal reached before it, and the agent for the next goal starts when a critic finds a goal reached.
 * A critic finds a goal reached in one of two ways: it accepts the hand-in of the goal's agent, or it judges that
 * agent's whole result after an accepted hand-in of an agent hired under it, with no other agent that agent hired
 * still at work. In the second case the goal's agent and every agent hired under it are stopped, except the agent
 * whose hand-in the judgement followed, before the agent for the next goal starts. A judgement made while other
 * hired agents work names them to the critic and to the hirer, and ends no goal.
 * A list stops at a goal that is not found reached, and the hirer's whole result is judged each time a goal of
 * its lists is reached. With partners configured, each agent nobody hired has that many agents started beside it
 * on its first task from the user, with the same task and composition; a prompt context tells each of them who
 * holds the task with it. Every role loads an instance of this plugin of its own. The instance that started a list keeps
 * it, and the instance that reviews a hand-in finds it through the `hire/goal` event. Each instance stops the
 * agents it hired when the `hire/stop` event names the agent that hired them, and names those still at work when
 * the `hire/busy` event does.
 * @module @deepseek-ai/dsh-tool-hire
 */

import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hire-load': { kind: 'hire-load' } & ContextFormed
    'hire-end': { kind: 'hire-end' } & ContextFormed
  }
}

import { ROOT_AGENT_NAME, SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
// Type-only: the `systemPrompt` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-system-prompt'
// Type-only: the `tokenMeter` entry of the Context service map for the optional `ctx.get('tokenMeter')`.
import type {} from '@deepseek-ai/dsh-token-meter'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ObjectJsonSchema, ToolCallView, ToolExecutionResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import { HireError } from './error.ts'
import { storePictures } from './pictures.ts'
import type { JudgePicture, PictureFolder } from './pictures.ts'

export const name = 'tool-hire'
export const inject = ['tools', 'subagents', 'agents', 'systemPrompt']

export { HireError, type HireErrorCode } from './error.ts'

/** One role the calling agent may hire. */
export interface RoleConfig {
  /** Role id the model passes as `role`; unique within `roles`. */
  id: string
  /** What an agent in this role can do, shown to the hiring model. */
  description: string
  /** Agent preset of every agent hired in this role. */
  agentPreset: string
  /** LLM provider route of agents in this role; set together with `model`, or omit both to inherit the hirer's. */
  provider?: string
  /** Model of agents in this role; set together with `provider`. */
  model?: string
  /**
   * Several models for agents in this role, in place of `provider` and `model`. Hires take them in a fixed
   * repeating order in which each model's share of the hires is its weight over the sum of the weights: weights
   * 4 and 1 give the first model four hires in every five.
   */
  models?: RoleModelConfig[]
}

/** One model that agents in a role run on, with its share of that role's hires. */
export interface RoleModelConfig {
  /** LLM provider route. */
  provider: string
  /** Model on that route. */
  model: string
  /** This model's share of the role's hires, relative to the weights of the role's other models. */
  weight: number
}

/** Review policy for handed-in work. */
export interface ReviewConfig {
  /** Agent preset of the critic. */
  agentPreset: string
  /** LLM provider route of the critic; set together with `model`, or omit both to inherit the worker's. */
  provider?: string
  /** Model of the critic; set together with `provider`. */
  model?: string
  /** Reviews one agent may use in total, or per set of rounds when `renewRounds` is on. */
  maxRounds: number
  /**
   * After each accepted hand-in, also judge the hirer's own whole result: a second fresh critic judges whether the
   * result of the hirer's task reaches its goal as it stands, and the hirer reads that verdict in the hand-in
   * message (default false). One such judgement runs at a time for one hirer. Hand-ins accepted while it runs wait
   * for it to end and are then judged together by one critic, whose verdict each of their messages carries.
   * When the verdict is "reached", the hirer holds a goal of a list (`goalLists`) and no other agent it hired is
   * still at work, that goal ends there: the agent that hired the hirer is told, and the hirer and the agents
   * under it are stopped. While another agent it hired is at work, the hirer reads the verdict and the goal stays
   * open.
   */
  judgeTeam?: boolean
  /**
   * Register the hand-in tool (default true). Set false where the plugin serves agents that nobody hired: they
   * have nobody to hand in to and are given the review tool alone.
   */
  handIn?: boolean
  /**
   * Give an agent a new set of review rounds when its hirer has written to it since its last hand-in was closed
   * (default false).
   */
  renewRounds?: boolean
  /**
   * How many times a critic's verdict keeps an agent nobody hired at work when it would end a turn (default 0:
   * never). Such an agent's turn end is where its work ends for its user, and nobody reviews it. With a count,
   * each time the agent would end a turn while no agent it hired is at work, a critic first judges its result as
   * it stands against its task, as the review tool does, from the agent's closing words. On "not reached" the
   * agent reads that judgement in the same turn and goes on working; on "reached", or where no critic gives a
   * verdict, the turn ends. The count starts again when the agent's user writes to it.
   */
  atEnd?: number
  /**
   * Absolute folder in which the pictures critics take of a result, and other files they make that show it, are
   * kept. With it, every critic may name such files, at most `picturesKeep`; they are copied to a folder of their
   * own per review, and the next critic of the same work is pointed to them to set the result beside. A critic
   * that names none is asked nothing more. A relative path a critic names is read from the process's working
   * directory; a picture is kept from any path, every other file only from inside that directory. Unset: no file
   * is asked for or kept.
   */
  picturesDir?: string
  /** Most files kept of one review (default 6). Needs `picturesDir`. */
  picturesKeep?: number
  /** Largest file kept, in bytes (default 4194304). Needs `picturesDir`. */
  picturesMaxBytes?: number
  /**
   * Absolute path of a file holding what the user said after seeing the result. Every critic reads it as it
   * stands when the critic starts, the end of it when it is longer than `maxHandoffChars`. Unset, or while the
   * file does not exist: critics are given no such words.
   */
  userNotes?: string
}

/** Deployment policy for hiring, review and hand-in. At least one of `roles` and `review` is required. */
export interface Config {
  /** Fresh subagent provider used for hired agents and critics (default `spawn`). */
  subagentProvider?: string
  /** Model-facing name of the hiring tool (default `hire`). */
  hireToolName?: string
  /** Roles the calling agent may hire; the hiring tool is registered when at least one is listed. */
  roles?: RoleConfig[]
  /**
   * Give every hire an ordered list of goals and reach them one at a time, each goal with a fresh agent in the
   * hired role (default false). The hiring tool then takes `goals` beside `task`. Needs `roles`. The agent for
   * the next goal starts when a critic finds the goal before it reached, so every hired role must load this
   * plugin with `review`: a list hired into a role without it stays at its first goal. With `review.judgeTeam`,
   * a goal whose agent hired agents itself also ends when the judgement of that agent's whole result finds it
   * reached while no other agent it hired is at work: that agent and the agents under it are then stopped.
   */
  goalLists?: boolean
  /**
   * Names of agents that are started beside an agent nobody hired when its user gives it its first task. Each is
   * given that task word for word and composes as that agent does, so it has the same tools and instructions.
   * Every one of them, that agent included, reads in the runtime context of each request who the others are. Each name is 1 to 32
   * lower-case letters, digits or hyphens, starting with a letter, and none is the root agent's name.
   */
  partners?: string[]
  /**
   * Hide the review and hand-in tools that an outer instance registers from the agents of this instance's scope.
   * For a role whose agents judge and are not judged. Needs a scoped context, and no `review` of its own.
   */
  withholdReview?: boolean
  /** Most hired agents one caller may have at work at once; omit for no limit. */
  maxDirectReports?: number
  /**
   * Most tool calls an agent may make itself after each task or message from whoever gave it its task, and after
   * each review that returns fixes; further calls are refused until it receives work again. The hiring tool, the
   * hand-in tool, the review tool and `ownCallsFree` are not counted. Omit for no limit.
   */
  maxOwnCalls?: number
  /** Show an agent its load after every this many counted tool calls of its own; omit for no such notice. */
  ownCallsNoticeEvery?: number
  /**
   * Tool names not counted as an agent's own work besides the hiring, hand-in and review tools, such as tools that
   * send messages or wait. Needs `maxOwnCalls` or `ownCallsNoticeEvery`.
   */
  ownCallsFree?: string[]
  /** Model-facing name of the hand-in tool (default `hand_in`). */
  handInToolName?: string
  /** Model-facing name of the tool that has a result looked at as it stands (default `review`). */
  reviewToolName?: string
  /** Review policy; the review tool, and the hand-in tool unless `review.handIn` is false, are registered when it is set. */
  review?: ReviewConfig
  /**
   * Maximum characters of each block handed to a critic: the task, the hirer's later messages, the account,
   * and earlier verdicts (default 8192).
   */
  maxHandoffChars?: number
  /** Maximum characters of a hand-in result and of a message to a hirer (default 16384). */
  maxResultChars?: number
  /** Milliseconds between two requests for a live-agent slot while the tree is at its limit (default 5000). */
  slotWaitMs?: number
  /** Longest wait for a live-agent slot before one start fails, in milliseconds (default 120000). */
  maxSlotWaitMs?: number
  /** Copies of the calling agent; the clone tool is registered when it is set. */
  clone?: CloneConfig
}

/** How an agent starts a copy of itself. */
export interface CloneConfig {
  /**
   * Subagent provider that starts a child with its parent's conversation up to the calling message, in the
   * parent's preset and model. A provider that starts fresh agents is refused at the first call.
   */
  subagentProvider: string
  /** Model-facing name of the tool (default `clone`). */
  toolName?: string
}

/** Schemastery configuration for hiring and hand-in. */
export const Config: z<Config> = z.object({
  subagentProvider: z.string().default('spawn'),
  hireToolName: z.string().default('hire'),
  roles: z.array(z.object({
    id: z.string().required(),
    description: z.string().required(),
    agentPreset: z.string().required(),
    provider: z.string().min(1),
    model: z.string().min(1),
    models: z.array(z.object({
      provider: z.string().min(1).required(),
      model: z.string().min(1).required(),
      weight: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).required(),
    })),
  })),
  goalLists: z.boolean().default(false),
  partners: z.array(z.string()),
  withholdReview: z.boolean().default(false),
  maxDirectReports: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  maxOwnCalls: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  ownCallsNoticeEvery: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  ownCallsFree: z.array(z.string()),
  handInToolName: z.string().default('hand_in'),
  reviewToolName: z.string().default('review'),
  // Prevent Schemastery from materializing an omitted review policy as `{}`.
  review: z.object({
    agentPreset: z.string().required(),
    provider: z.string().min(1),
    model: z.string().min(1),
    maxRounds: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).required(),
    judgeTeam: z.boolean().default(false),
    handIn: z.boolean().default(true),
    renewRounds: z.boolean().default(false),
    atEnd: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    picturesDir: z.string(),
    picturesKeep: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(6),
    picturesMaxBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(4_194_304),
    userNotes: z.string(),
  }).default(undefined as never),
  maxHandoffChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(8192),
  maxResultChars: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(16_384),
  slotWaitMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(5000),
  maxSlotWaitMs: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(120_000),
  // Prevent Schemastery from materializing an omitted clone policy as `{}`.
  clone: z.object({
    subagentProvider: z.string().required(),
    toolName: z.string().default('clone'),
  }).default(undefined as never),
})

/** A provider route and model that a start request pins. */
interface Route {
  readonly provider: string
  readonly model: string
}

/** One model of a role with its share of the role's hires. */
interface WeightedRoute extends Route {
  readonly weight: number
}

interface ResolvedRole {
  readonly id: string
  readonly description: string
  readonly agentPreset: string
  /** The models of the role's agents; empty when they inherit the hirer's. */
  readonly routes: readonly WeightedRoute[]
}

interface ResolvedReview {
  readonly agentPreset: string
  readonly route: Route | undefined
  readonly maxRounds: number
  readonly judgeTeam: boolean
  readonly handIn: boolean
  readonly renewRounds: boolean
  readonly atEnd: number
  /** Where critics' pictures are kept, and how many and how large; undefined while none is asked for. */
  readonly pictures: { readonly dir: string; readonly keep: number; readonly maxBytes: number } | undefined
  /** File holding what the user said after seeing the result. */
  readonly userNotes: string | undefined
}

/** The count of an agent's own tool calls: what is not counted, the limit, and how often the agent is shown it. */
interface ResolvedOwnCalls {
  readonly free: ReadonlySet<string>
  readonly max: number | undefined
  readonly noticeEvery: number | undefined
}

interface ResolvedConfig {
  readonly subagentProvider: string
  readonly hireToolName: string
  readonly roles: readonly ResolvedRole[]
  readonly goalLists: boolean
  readonly partners: readonly string[]
  readonly withholdReview: boolean
  readonly maxDirectReports: number | undefined
  /** Undefined when own tool calls are neither limited nor shown. */
  readonly ownCalls: ResolvedOwnCalls | undefined
  readonly handInToolName: string
  readonly reviewToolName: string
  readonly review: ResolvedReview | undefined
  readonly maxHandoffChars: number
  readonly maxResultChars: number
  readonly slotWaitMs: number
  readonly maxSlotWaitMs: number
  readonly clone: { readonly subagentProvider: string; readonly toolName: string } | undefined
}

/** One point of a critic's own list: something a result must have for the goal of the task to be reached. */
interface Point {
  /** The point, stated as something that can be checked on the result. */
  readonly goal: string
  /** What the critic found on it, and how far the result is from it when it is not reached. */
  readonly found: string
  readonly reached: boolean
}

/** A critic's structured verdict on one hand-in. */
interface Verdict {
  /** The critic's own list of what the result must have, each point judged. Never empty. */
  readonly points: readonly Point[]
  /** Whether the result reaches the goal of the task as it stands: every point is reached. */
  readonly reached: boolean
  readonly fixes: readonly string[]
  /** Parts of the task itself that kept the result from being better. */
  readonly blockers: readonly string[]
  readonly evidence: readonly string[]
  /** The pictures the critic took of the result; none when it named none or was not asked for any. */
  readonly pictures: readonly JudgePicture[]
}

/** One earlier review of an agent's work: a round of its hand-ins, or a look it asked for with the review tool. */
interface Past {
  readonly verdict: Verdict
  /** Whether the agent asked for it with the review tool: such a look uses no review round. */
  readonly early: boolean
  /** The folder that review's pictures were kept in; undefined when none was kept. */
  readonly pictures: PictureFolder | undefined
}

/** How many review rounds the reviews in `past` used. */
function roundsOf(past: readonly Past[]): number {
  return past.filter(({ early }) => !early).length
}

interface HandInArgs {
  summary: string
  files: string[]
  evidence: string[]
}

interface ReviewArgs {
  summary: string
  evidence: string[]
}

/** What the review tool returns. */
interface ReviewResult {
  report: string
}

/** One look at an agent's result as it stands. */
interface Looked extends ReviewResult {
  /** Whether the critic found the goal of the agent's task reached; undefined where no critic gave a verdict. */
  readonly reached: boolean | undefined
}

/** How one hand-in ended for the agent that made it. */
type HandInStatus = 'fix' | 'accepted' | 'not-reached' | 'no-rounds-left' | 'unreviewed'

interface HandInResult {
  status: HandInStatus
  /** Reviews this agent has used, including this one when a verdict was obtained. */
  round: number
  /** Whether a message of this hand-in reached the hirer. False when none was due. */
  hirerNotified: boolean
  report: string
}

/**
 * The report format of a critic.
 * @param keep - The most pictures a critic may name; undefined leaves the pictures out of the format.
 * @returns The JSON schema of a verdict.
 */
const verdictSchema = (keep: number | undefined): ObjectJsonSchema => ({
  type: 'object',
  properties: {
    points: {
      type: 'array',
      description: 'Your own list of what a result must have for the goal of the task to be reached, one entry per point, each judged on the result as it stands now. The goal counts as reached when every point is reached. At least one point.',
      items: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'One thing the result must have, stated so that it can be checked on the result itself.' },
          found: { type: 'string', description: 'What you found on this point when you looked. When it is not reached: how far the result is from it, with numbers where they exist.' },
          reached: { type: 'boolean', description: 'Whether the result, as it stands now, has this.' },
        },
        required: ['goal', 'found', 'reached'],
        additionalProperties: false,
      },
    },
    fixes: { type: 'array', items: { type: 'string' }, description: 'At most five changes the worker should make, most important first, one concrete change per entry. Empty when nothing needs to change.' },
    blockers: { type: 'array', items: { type: 'string' }, description: 'Parts of the task itself that keep the result from being better, one per entry: quote the part and say what it prevents. Empty when the task does not stand in the way.' },
    evidence: { type: 'array', items: { type: 'string' }, description: 'Paths of the screenshots and files you judged from.' },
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
  },
  required: ['points', 'fixes', 'blockers', 'evidence'],
  additionalProperties: false,
})

function normalized(value: string): boolean {
  return value.length > 0 && value === value.trim()
}

/** The names the subagent runtime accepts for an agent. */
const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1
}

/** The pinned route of a role or a critic; both parts or neither. */
function resolveRoute(owner: string, provider: string | undefined, model: string | undefined): Route | undefined {
  if (provider === undefined && model === undefined) return undefined
  if (provider === undefined || model === undefined || !normalized(provider) || !normalized(model)) {
    throw new TypeError(`${owner} needs provider and model together, as non-empty normalized strings, or neither`)
  }
  return { provider, model }
}

/** The models of one role's agents: its weighted list, its single pinned model, or none. */
function resolveRoutes(role: RoleConfig): readonly WeightedRoute[] {
  // Schemastery materializes an omitted list as an empty one.
  const models = role.models ?? []
  if (models.length === 0) {
    const route = resolveRoute(`role "${role.id}"`, role.provider, role.model)
    return route === undefined ? [] : [{ ...route, weight: 1 }]
  }
  if (role.provider !== undefined || role.model !== undefined) {
    throw new TypeError(`role "${role.id}" needs models, or provider and model, not both`)
  }
  return models.map(({ provider, model, weight }): WeightedRoute => {
    if (!normalized(provider) || !normalized(model)) {
      throw new TypeError(`every model of role "${role.id}" needs a non-empty normalized provider and model`)
    }
    if (!positiveInteger(weight)) throw new TypeError(`every model of role "${role.id}" needs a positive safe integer weight`)
    return { provider, model, weight }
  })
}

/** Validate the whole configuration even when a caller invokes apply() without Loader normalization. */
function resolveConfig(config: Config): ResolvedConfig {
  const subagentProvider = config.subagentProvider ?? 'spawn'
  const hireToolName = config.hireToolName ?? 'hire'
  const handInToolName = config.handInToolName ?? 'hand_in'
  const reviewToolName = config.reviewToolName ?? 'review'
  const maxHandoffChars = config.maxHandoffChars ?? 8192
  const maxResultChars = config.maxResultChars ?? 16_384
  const slotWaitMs = config.slotWaitMs ?? 5000
  const maxSlotWaitMs = config.maxSlotWaitMs ?? 120_000
  if (!normalized(subagentProvider)) throw new TypeError('subagentProvider must be a non-empty normalized string')
  const clone = config.clone === undefined
    ? undefined
    : { subagentProvider: config.clone.subagentProvider, toolName: config.clone.toolName ?? 'clone' }
  if (clone !== undefined && !normalized(clone.subagentProvider)) {
    throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('clone.subagentProvider must be a non-empty normalized string')
  }
  const toolNames = [hireToolName, handInToolName, reviewToolName, ...clone === undefined ? [] : [clone.toolName]]
  if (!toolNames.every(normalized)) {
    throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('hireToolName, handInToolName, reviewToolName and clone.toolName must be non-empty normalized strings')
  }
  if (new Set(toolNames).size < toolNames.length) {
    throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('hireToolName, handInToolName, reviewToolName and clone.toolName must differ')
  }
  const seen = new Set<string>()
  const roles = (config.roles ?? []).map((role): ResolvedRole => {
    if (!normalized(role.id)) throw new TypeError('every role needs a non-empty normalized id')
    if (seen.has(role.id)) throw new TypeError(`role id "${role.id}" is used twice`)
    seen.add(role.id)
    if (role.description.trim().length === 0) throw new TypeError(`role "${role.id}" needs a description`)
    if (!normalized(role.agentPreset)) throw new TypeError(`role "${role.id}" needs a non-empty normalized agentPreset`)
    return {
      id: role.id,
      description: role.description.trim(),
      agentPreset: role.agentPreset,
      routes: resolveRoutes(role),
    }
  })
  const review = config.review
  if (roles.length === 0 && review === undefined && clone === undefined) throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('configure roles, review, clone, or several of them')
  const goalLists = config.goalLists === true
  if (goalLists && roles.length === 0) throw new TypeError('goalLists needs roles')
  // Schemastery materializes an omitted list as an empty one.
  const partners = config.partners ?? []
  if (partners.some(partner => !AGENT_NAME.test(partner) || partner === ROOT_AGENT_NAME)) {
    throw new TypeError(`every partner needs a name of 1 to 32 lower-case letters, digits or hyphens that starts with a letter and is not "${ROOT_AGENT_NAME}"`)
  }
  if (new Set(partners).size < partners.length) throw new TypeError('every partner needs a name of its own')
  const withholdReview = config.withholdReview === true
  if (withholdReview && config.review !== undefined) throw new TypeError('withholdReview and review cannot both be set')
  const { maxDirectReports } = config
  if (maxDirectReports !== undefined && !positiveInteger(maxDirectReports)) {
    throw new TypeError('maxDirectReports must be a positive safe integer')
  }
  if (review !== undefined) {
    if (!normalized(review.agentPreset)) throw new TypeError('review needs a non-empty normalized agentPreset')
    if (!positiveInteger(review.maxRounds)) throw new TypeError('review.maxRounds must be a positive safe integer')
    if (review.picturesDir !== undefined && !isAbsolute(review.picturesDir)) throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('review.picturesDir must be an absolute path')
    if (review.userNotes !== undefined && !isAbsolute(review.userNotes)) throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('review.userNotes must be an absolute path')
    if (review.picturesKeep !== undefined && !positiveInteger(review.picturesKeep)) {
      throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('review.picturesKeep must be a positive safe integer')
    }
    if (review.picturesMaxBytes !== undefined && !positiveInteger(review.picturesMaxBytes)) {
      throw /* plain-error: plugin load-time config validation matching sibling checks. */ new TypeError('review.picturesMaxBytes must be a positive safe integer')
    }
  }
  const { maxOwnCalls, ownCallsNoticeEvery } = config
  // Schemastery materializes an omitted list as an empty one.
  const ownCallsFree = config.ownCallsFree ?? []
  if (maxOwnCalls !== undefined && !positiveInteger(maxOwnCalls)) throw new TypeError('maxOwnCalls must be a positive safe integer')
  if (ownCallsNoticeEvery !== undefined && !positiveInteger(ownCallsNoticeEvery)) {
    throw new TypeError('ownCallsNoticeEvery must be a positive safe integer')
  }
  const counted = maxOwnCalls !== undefined || ownCallsNoticeEvery !== undefined
  if (ownCallsFree.length > 0 && !counted) throw new TypeError('ownCallsFree needs maxOwnCalls or ownCallsNoticeEvery')
  if (ownCallsFree.some(tool => !normalized(tool))) {
    throw new TypeError('every ownCallsFree entry must be a non-empty normalized tool name')
  }
  if (!positiveInteger(maxHandoffChars)) throw new TypeError('maxHandoffChars must be a positive safe integer')
  if (!positiveInteger(maxResultChars)) throw new TypeError('maxResultChars must be a positive safe integer')
  if (!positiveInteger(slotWaitMs)) throw new TypeError('slotWaitMs must be a positive safe integer')
  if (!positiveInteger(maxSlotWaitMs)) throw new TypeError('maxSlotWaitMs must be a positive safe integer')
  return {
    subagentProvider,
    hireToolName,
    roles,
    goalLists,
    partners,
    withholdReview,
    maxDirectReports,
    ownCalls: counted
      ? { free: new Set([...toolNames, ...ownCallsFree]), max: maxOwnCalls, noticeEvery: ownCallsNoticeEvery }
      : undefined,
    handInToolName,
    reviewToolName,
    review: review === undefined
      ? undefined
      : {
        agentPreset: review.agentPreset,
        route: resolveRoute('review', review.provider, review.model),
        maxRounds: review.maxRounds,
        judgeTeam: review.judgeTeam === true,
        handIn: review.handIn !== false,
        renewRounds: review.renewRounds === true,
        atEnd: review.atEnd ?? 0,
        pictures: review.picturesDir === undefined
          ? undefined
          : { dir: review.picturesDir, keep: review.picturesKeep ?? 6, maxBytes: review.picturesMaxBytes ?? 4_194_304 },
        userNotes: review.userNotes,
      },
    maxHandoffChars,
    maxResultChars,
    slotWaitMs,
    maxSlotWaitMs,
    clone,
  }
}

/** Require a fresh provider with every start-time feature one start uses. */
function requireProvider(ctx: Context, config: ResolvedConfig, needs: { route: boolean; outputSchema: boolean }): void {
  const provider = ctx.subagents.getProvider(config.subagentProvider)
  if (provider === undefined) {
    throw new HireError(`subagent provider "${config.subagentProvider}" is not registered`, 'HIRE_PROVIDER_UNAVAILABLE')
  }
  const unsupported = (feature: string): HireError => new HireError(
    `subagent provider "${config.subagentProvider}" ${feature}`,
    'HIRE_PROVIDER_UNSUPPORTED',
  )
  if (!provider.capabilities.agentPreset) throw unsupported('does not support agent preset selection')
  if (!provider.capabilities.depthLimit) throw unsupported('cannot enforce the delegation depth limit')
  if (provider.inheritsParentContext) throw unsupported('inherits parent context; hired agents and critics start fresh')
  if (needs.route && !provider.capabilities.agentOptions) throw unsupported('does not support model selection for a child')
  if (needs.outputSchema && !provider.capabilities.outputSchema) throw unsupported('does not support structured output')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

/** Decode one point of a critic's list; undefined when it is outside the report format. */
function readPoint(value: unknown): Point | undefined {
  if (!isRecord(value)) return undefined
  const { goal, found, reached } = value
  if (typeof goal !== 'string' || typeof found !== 'string' || typeof reached !== 'boolean') return undefined
  return { goal: goal.trim(), found: found.trim(), reached }
}

/**
 * Decode a critic's verdict across the provider boundary; undefined when it is outside the report format.
 * A verdict without points is outside it: with nothing judged, nothing says whether the goal is reached.
 */
function readVerdict(value: unknown): Verdict | undefined {
  if (!isRecord(value)) return undefined
  const { points, fixes, blockers, evidence, pictures } = value
  if (!Array.isArray(points) || points.length === 0) return undefined
  if (!isStringList(fixes) || !isStringList(blockers) || !isStringList(evidence)) return undefined
  const read: Point[] = []
  for (const entry of points) {
    const point = readPoint(entry)
    if (point === undefined) return undefined
    read.push(point)
  }
  return {
    points: read,
    reached: read.every(point => point.reached),
    fixes,
    blockers,
    evidence,
    // An entry outside the format is left out: the pictures are an addition to the verdict, which stands without them.
    pictures: Array.isArray(pictures)
      ? pictures.flatMap((picture): JudgePicture[] => isRecord(picture) && typeof picture['path'] === 'string'
        && typeof picture['shows'] === 'string' && picture['path'].trim().length > 0
        ? [{ path: picture['path'].trim(), shows: picture['shows'].trim().replaceAll(/\s+/g, ' ') }]
        : [])
      : [],
  }
}

const TRUNCATION_NOTICE = '\n… [truncated]'

/** Bound one text, including its truncation marker. */
function bound(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATION_NOTICE.length) return TRUNCATION_NOTICE.slice(0, maxChars)
  return `${text.slice(0, maxChars - TRUNCATION_NOTICE.length)}${TRUNCATION_NOTICE}`
}

function bullets(items: readonly string[]): string {
  return items.length === 0 ? '(none)' : items.map(item => `- ${item}`).join('\n')
}

/** Whether a goal is reached, in the words every message uses. */
function outcomeOf(reached: boolean): string {
  return reached ? 'reached' : 'not reached'
}

/** The points `who` judged the result by, each with its outcome and what was found, as one paragraph. */
function pointLines(who: string, verdict: Verdict): string {
  const lines = verdict.points.map(point => `- ${point.reached ? 'Reached' : 'Not reached'}: ${point.goal}\n  Found: ${point.found}`)
  return `The points ${who} judged by, and what it found on each:\n${lines.join('\n')}`
}

function thrownText(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/** The messages of the failures thrown together in `value`, or of `value` alone. */
function thrownTexts(value: unknown): string[] {
  return value instanceof AggregateError ? value.errors.flatMap(thrownTexts) : [thrownText(value)]
}

/**
 * Run `steps` one after another, each whatever the steps before it did.
 * @param steps - The steps, in order.
 * @returns Settles when all have run. Rejects with every failure together.
 */
async function inOrder(...steps: readonly (() => void | Promise<void>)[]): Promise<void> {
  const failed: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error: unknown) {
      failed.push(error)
    }
  }
  if (failed.length > 0) throw new AggregateError(failed, 'not every step succeeded')
}

/**
 * Wait for every one of `pending`.
 * @param pending - Operations that are already under way.
 * @returns Settles when all have settled. Rejects with every failure together.
 */
async function allOf(pending: readonly Promise<void>[]): Promise<void> {
  const failed: unknown[] = []
  for (const outcome of await Promise.allSettled(pending)) {
    if (outcome.status === 'rejected') failed.push(outcome.reason)
  }
  if (failed.length > 0) throw new AggregateError(failed, 'not every operation succeeded')
}

/** Joins quoted agent names into a list inside a sentence. */
const NAME_LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' })

/** Agent names as every message quotes them, as one list inside a sentence. */
function quotedNames(names: readonly string[]): string {
  return NAME_LIST.format(names.map(name => JSON.stringify(name)))
}

const LABEL_CHARS = 80

/** Short catalog label for a hired agent: its role and the first line of its task. */
function hireLabel(role: string, task: string): string {
  const lineEnd = task.indexOf('\n')
  const firstLine = lineEnd === -1 ? task : task.slice(0, lineEnd)
  return `${role}: ${firstLine.length <= LABEL_CHARS ? firstLine : `${firstLine.slice(0, LABEL_CHARS - 1)}…`}`
}

/** What a worker's hirer wrote to it, word for word as the worker's conversation holds it. */
interface Brief {
  /** The message the worker was hired with. */
  readonly task: string
  /** Every later message from the hirer, oldest first. */
  readonly later: readonly string[]
}

/** A brief with the Session of the agent that wrote it. */
interface HiredBrief extends Brief {
  readonly hirer: Agent['id']
}

/**
 * Read what the agent that hired `worker` wrote to it from the worker's model-visible conversation.
 * Returns undefined when that conversation holds no message from a delegating parent, as after a
 * compaction that replaced the hiring message.
 */
function readBrief(worker: Agent): HiredBrief | undefined {
  const { header } = worker.session
  // A side conversation also records a parent Session, but that Session never delegated a task to it.
  const hirer = header.origin === 'subagent' ? header.parentSession : undefined
  if (hirer === undefined) return undefined
  const brief = briefFrom(worker, source => source.kind === 'agent-message' && source.senderSessionId === hirer)
  return brief === undefined ? undefined : { ...brief, hirer }
}

/**
 * Read the task a hirer answers for from its model-visible conversation: what the agent that hired it wrote to
 * it, or for an agent nobody hired, what its user wrote to it.
 * Returns undefined when that conversation holds no such message.
 */
function readOwnTask(hirer: Agent): Brief | undefined {
  return hirer.session.header.origin === 'subagent'
    ? readBrief(hirer)
    : briefFrom(hirer, source => source.kind === 'user')
}

type UserSource = Extract<ReturnType<Agent['session']['deriveMessages']>[number], { role: 'user' }>['source']

/** The texts of an agent's user-role messages whose source `from` accepts, oldest first, as task and later messages. */
function briefFrom(agent: Agent, from: (source: UserSource) => boolean): Brief | undefined {
  const texts: string[] = []
  for (const message of agent.session.deriveMessages()) {
    if (message.role !== 'user' || !from(message.source)) continue
    texts.push(message.content.map(block => block.type === 'text' ? block.text : '').join(''))
  }
  const [task, ...later] = texts
  return task === undefined ? undefined : { task, later }
}

/**
 * Whether a user-role message with `source` gives work to the agent of a session with `header`: it comes from
 * the agent that hired it, or from its user when nobody hired it.
 */
function givesWork(header: Agent['session']['header'], source: UserSource): boolean {
  return header.origin === 'subagent'
    ? source.kind === 'agent-message' && source.senderSessionId === header.parentSession
    : source.kind === 'user'
}

/** First words of the worker's account in every message that carries it. */
const ACCOUNT_LEAD = 'The worker\'s account of what it did:'
/** First words of a judgement of a hirer's whole result, up to its outcome. */
const READING_LEAD = 'Your own whole result as it stands now, judged against your own task by a second critic: '
/** The outcome of a judgement of a hirer's whole result when the goal is reached. */
const WHOLE_REACHED = 'it reaches the goal of your task'
/** The outcome of a judgement of a hirer's whole result when the goal is not reached. */
const WHOLE_SHORT = 'it does not reach the goal of your task yet'
/** First words of what a hirer reads after the work of an agent it hired ended with its goal reached, up to that agent's name. */
const FOLLOWS_LEAD = 'This message follows the end of the work of'

/** An agent's name as every message quotes it. */
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"'

/**
 * One message that carries a judgement of the hirer's whole result: the quoted name of the hired agent whose
 * hand-in or ended goal it followed, the judgement up to the worker's account, and the outcome inside it.
 */
const READING = new RegExp(
  `(?:Hand-in from (${QUOTED}), reviewed by a critic\\.|${FOLLOWS_LEAD} (${QUOTED})\\.)[^]*?\\n\\n(${READING_LEAD}(${WHOLE_REACHED}|${WHOLE_SHORT})\\.[^]*?)(?:\\n\\n${ACCOUNT_LEAD}|$)`,
)

/** First words of the message an agent nobody hired reads when a critic's verdict keeps it at work at the end of a turn. */
const AT_END_LEAD = 'Your last reply would have ended your work on your task. Before it did, a critic judged your result as it stands against your task, going by that reply. Your work goes on from what the critic found.'

/** What a judgement of a hirer's whole result followed when it was made as the hirer would have ended its own work. */
const AFTER_END = 'an end of the work'

/** A judgement of a hirer's whole result that the hirer asked for with the review tool, as that tool returned it. */
const ASKED = new RegExp(`^(${READING_LEAD}(${WHOLE_REACHED}|${WHOLE_SHORT})\\.[^]*)$`)

/** One earlier judgement of a hirer's whole result, as that hirer's conversation holds it. */
interface Reading {
  /**
   * The hired agents whose accepted hand-ins the judgement followed, each quoted as its message names it, or
   * {@link AFTER_END} for one made when the hirer would have ended its own work. Undefined for a judgement the
   * hirer asked for itself.
   */
  readonly after: string | undefined
  readonly reached: boolean
  /** The judgement as the hirer read it. */
  readonly text: string
}

/**
 * Read the earlier judgements of a hirer's whole result from its model-visible conversation, oldest first: from the
 * messages of hired agents, from the results of the review tool when the hirer asked for one itself, and from the
 * messages that kept the hirer at work at the end of a turn. One
 * judgement that several messages carry is read once, after all of the work they report. A judgement that a
 * compaction replaced is no longer among them.
 */
function readReadings(hirer: Agent): Reading[] {
  const readings = new Map<string, Reading>()
  for (const message of hirer.session.deriveMessages()) {
    const whole = message.content.map(block => block.type === 'text' ? block.text : '').join('')
    if (message.role === 'tool') {
      const asked = ASKED.exec(whole)
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a match fills the judgement group
      if (asked !== null) readings.set(asked[1]!, { after: undefined, text: asked[1]!, reached: asked[2] === WHOLE_REACHED })
      continue
    }
    if (message.role !== 'user') continue
    if (message.source.kind === 'hire-end') {
      const ended = whole.startsWith(`${AT_END_LEAD}\n\n`) ? ASKED.exec(whole.slice(AT_END_LEAD.length + 2)) : null
      // oxlint-disable-next-line typescript/no-non-null-assertion -- a match fills the judgement group
      if (ended !== null) readings.set(ended[1]!, { after: AFTER_END, text: ended[1]!, reached: ended[2] === WHOLE_REACHED })
      continue
    }
    if (message.source.kind !== 'agent-message') continue
    const match = READING.exec(whole)
    if (match === null) continue
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a match fills one of the two name groups and the judgement
    const [after, text] = [match[1] ?? match[2]!, match[3]!]
    const shared = readings.get(text)?.after
    readings.set(text, { after: shared === undefined ? after : `${shared}, ${after}`, text, reached: match[4] === WHOLE_REACHED })
  }
  return [...readings.values()]
}

/** A series of judgements as one line: each outcome with the hand-in it followed, or that the hirer asked for it. */
function series(readings: readonly Pick<Reading, 'after' | 'reached'>[]): string {
  return readings.map(({ after, reached }) => `${outcomeOf(reached)} (${after === undefined ? 'asked for' : `after ${after}`})`).join(', ')
}

/** The hand-in as the worker gave it, trimmed. */
interface HandIn {
  readonly summary: string
  readonly files: readonly string[]
  readonly evidence: readonly string[]
}

/** One accepted piece of work: what a judgement of the hirer's whole result follows, and what reached a goal of a list. */
interface Accepted {
  /** The hired agent whose work it is. */
  readonly worker: string
  /** The account of the work as critics and later agents read it: the worker's own, or the judgement that ended its goal. */
  readonly text: string
}

/** What one judgement of a hirer's whole result is asked on. */
type Cause =
  | {
    readonly kind: 'accepted'
    /** The accepted work of an agent the hirer hired. */
    readonly work: Accepted
    /** Session of that agent: it is at work only on this hand-in until the judgement ends. */
    readonly from: Agent['id']
  }
  | {
    /** The hirer asked for the judgement itself, with the review tool. */
    readonly kind: 'asked'
    readonly look: Look
  }

/** The worker's own account, as critics and hirers read it. */
function account(hand: HandIn): string {
  return [
    `${ACCOUNT_LEAD}\n${hand.summary}`,
    `Files it changed:\n${bullets(hand.files)}`,
    `Where it says the result can be seen:\n${bullets(hand.evidence)}`,
  ].join('\n\n')
}

/** What an agent says about its result when it asks to have it looked at as it stands. */
interface Look {
  readonly summary: string
  readonly evidence: readonly string[]
  /**
   * True when the agent did not ask for the look: `summary` is the reply its work would have ended with, and
   * `evidence` is empty.
   */
  readonly ended?: boolean
}

/** What `who` says about a result that is looked at, as critics read it. */
function lookAccount(who: string, look: Look): string {
  if (look.ended === true) return `The reply ${who} ended its work with:\n${look.summary}`
  return [
    `What ${who} says about the result as it stands:\n${look.summary}`,
    `Where it says the result can be seen:\n${bullets(look.evidence)}`,
  ].join('\n\n')
}

/** The text of an agent's last reply that has any; a fixed sentence where it has written none. */
function closingWords(agent: Agent): string {
  let last = ''
  for (const message of agent.session.deriveMessages()) {
    if (message.role !== 'assistant') continue
    const text = message.content.map(block => block.type === 'text' ? block.text : '').join('').trim()
    if (text.length > 0) last = text
  }
  return last.length > 0 ? last : 'The agent ended its work without a closing reply.'
}

/** How a critic that has no earlier points to go by arrives at its own. */
const POINTS_NEW = 'Before you open anything of the result, write out in your reply what you will judge it by: your points. A point is one thing a result must have for the goal of the task to be reached, stated so that it can be checked on the result itself. Which points those are is yours to decide. Take them from the task and from what the task says the work is for, and list only what the goal cannot do without. Where the task states an objective that can be checked directly (something that must work, a number to meet, things that must exist), your points are the conditions of that objective. Where the task leaves open what a good result is (a design, a look, a piece of writing, an explanation), divide its goal into separate goals, each naming one thing that can be seen or tried on the result, until a result that has all of them would reach the goal. A task can call for both.'

/**
 * The two steps of every critic's task and the rule that joins them.
 * @param points - How this critic arrives at its points.
 * @param look - How it looks at the result.
 * @returns The steps as one paragraph.
 */
function steps(points: string, look: string): string {
  return [
    'Work in this order.',
    `1. ${points}`,
    `2. ${look} For each point say what you found and whether the result has it. Judge that for the people and the use the task names: a point that holds only in the case most favourable to the result is not reached. Where the result does not have a point, say how far it is from it, with numbers where they exist.`,
    'The goal is reached when every one of your points is reached, and not before.',
  ].join('\n')
}

/** How a critic of an agent's own work that has earlier points to go by arrives at its own. */
const POINTS_KEPT = 'Your points are those of the newest earlier review: judge by the same ones, so that the worker is not sent after something different each round. Change them only where they leave out something the goal cannot do without, or ask for something the task does not.'

/** Keep the end of a text within a bound, marking where the start was left out. */
function boundEnd(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const notice = '… [earlier part left out]\n'
  return maxChars <= notice.length ? text.slice(-maxChars) : `${notice}${text.slice(notice.length - maxChars)}`
}

/** What the user said after seeing the result, as every critic reads it; nothing when the user said nothing. */
function saidSection(config: ResolvedConfig, said: string | undefined): string[] {
  return said === undefined ? [] : [`What the user said after seeing the result, word for word:\n${boundEnd(said, config.maxHandoffChars)}`]
}

/**
 * The pictures an earlier critic kept of the same work, with the request to set the result beside them.
 * @param which - Which earlier review kept them, as it reads after "kept by".
 * @param before - The folder and what each picture in it shows.
 * @returns The paragraph a critic reads; nothing when no earlier critic kept pictures.
 */
function beforeSection(which: string, before: PictureFolder | undefined): string[] {
  if (before === undefined) return []
  return [[
    `Pictures and files of this work from before, kept by ${which} in \`${before.dir}/\`:`,
    ...before.pictures.map(picture => `- ${picture.file}: ${picture.shows}`),
    'Take the same pictures, or make the same files, of the result as it is now and open old and new together, pair by pair. For each point they show something of, say in what you found what differs from before, and whether it is better, the same or worse.',
  ].join('\n')]
}

/** The newest of the earlier reviews of one agent's work that kept pictures. */
function picturesOf(past: readonly Past[]): string[] {
  const newest = past.findLast(({ pictures }) => pictures !== undefined)
  if (newest === undefined) return []
  return beforeSection(`the ${newest === past.at(-1) ? 'review before this one' : 'newest earlier review that kept any'} (goal ${outcomeOf(newest.verdict.reached)})`, newest.pictures)
}

/** The earlier reviews of one agent's work as a critic reads them, oldest first. */
function earlierReviews(config: ResolvedConfig, past: readonly Past[]): string {
  if (past.length === 0) return 'This is the first review of this work.'
  return bound([
    'Earlier reviews of this work, oldest first. Check whether the fixes asked for were made, and judge the result as it stands now, not the effort.',
    ...past.map(({ verdict, early }, index) => {
      const round = roundsOf(past.slice(0, index + 1))
      return [
        `${early ? `A look the worker asked for before review round ${round + 1}` : `Round ${round}`}: goal ${outcomeOf(verdict.reached)}.`,
        pointLines('that critic', verdict),
        `Fixes asked for:\n${bullets(verdict.fixes)}`,
      ].join('\n')
    }),
  ].join('\n\n'), config.maxHandoffChars)
}

/**
 * The complete task for the fresh critic that looks at one agent's own work as it stands, when that agent asks.
 * `said` is what the user said after seeing the result, when the deployment keeps that.
 */
function lookPrompt(
  config: ResolvedConfig,
  worker: string,
  brief: Brief,
  look: Look,
  past: readonly Past[],
  said: string | undefined,
): string {
  return [
    look.ended === true
      ? `You are the critic of work that agent ${JSON.stringify(worker)} has just ended with the reply below. Nobody has judged that work yet. You judge and report. Change no file of the work: fixing is the worker's job. Where you find the goal not reached, your fixes go back to that same worker, which then goes on working.`
      : `You are the critic of work that agent ${JSON.stringify(worker)} is still doing. It asked for this look itself, while the work is under way, so that faults are found before more is built on them. You judge and report. Change no file of the work: fixing is the worker's job, and your fixes go back to that same worker, which goes on working.`,
    `The worker's task, word for word as it received it:\n${bound(brief.task, config.maxHandoffChars)}`,
    ...brief.later.length === 0 ? [] : [bound(`Later messages to the worker from the same sender, newest first. Where one changes the task, the change counts:\n${brief.later.toReversed().join('\n\n')}`, config.maxHandoffChars)],
    ...saidSection(config, said),
    bound(lookAccount('the worker', look), config.maxHandoffChars),
    earlierReviews(config, past),
    ...picturesOf(past),
    steps(
      past.length === 0 ? POINTS_NEW : POINTS_KEPT,
      'Then look at the result itself as it stands now and judge each point from what you see, not from the worker\'s account. A point the work has not come to yet is not reached: say that in what you found.',
    ),
    'Name at most five fixes, most important first: what is wrong in what exists now and would be harder to change later comes before what is only missing. Each fix is one concrete change the worker can make, with numbers where they help. When the task itself is what keeps the result from being better, list that part of the task under blockers, quote it, and say what it prevents.',
    'Your verdict is your whole report. It is passed on to the worker for you: send no message to anyone.',
  ].join('\n\n')
}

/**
 * The complete task for the fresh critic of one hand-in. `said` is what the user said after seeing the result,
 * when the deployment keeps that.
 */
function criticPrompt(
  config: ResolvedConfig,
  review: ResolvedReview,
  worker: string,
  brief: Brief,
  hand: HandIn,
  past: readonly Past[],
  said: string | undefined,
): string {
  const round = roundsOf(past) + 1
  const last = round >= review.maxRounds
  const earlier = earlierReviews(config, past)
  return [
    `You are the critic of work that agent ${JSON.stringify(worker)} has handed in. You judge and report. Change no file of the work: fixing is the worker's job, and your fixes go back to that same worker, which still has everything it did in front of it.`,
    `The worker's task, word for word as it received it from the agent that hired it:\n${bound(brief.task, config.maxHandoffChars)}`,
    ...brief.later.length === 0 ? [] : [bound(`Later messages from that agent to the worker, newest first. Where one changes the task, the change counts:\n${brief.later.toReversed().join('\n\n')}`, config.maxHandoffChars)],
    ...saidSection(config, said),
    bound(account(hand), config.maxHandoffChars),
    `This is review round ${round} of ${review.maxRounds} for this worker.`,
    earlier,
    ...picturesOf(past),
    steps(
      past.length === 0 ? POINTS_NEW : POINTS_KEPT,
      'Then look at the result itself and judge each point from what you see, not from the worker\'s account.',
    ),
    `${last ? 'This is the worker\'s last round: whatever you find, your fixes go to the agent that hired it as what is still wrong.' : 'While a point is not reached, your fixes go back to the worker, which then hands in again.'} Name at most five fixes, most important first: the changes that would bring the points that are not reached to reached. Each fix is one concrete change the worker can make, with numbers where they help. Keep two kinds of shortfall apart. A fix is something the worker can change within its task. When the task itself is what keeps the result from being better, do not hold that against the worker: list that part of the task under blockers, quote it, and say what it prevents. The agent that hired the worker receives the blockers.`,
    'Your verdict is your whole report. It is passed on to the worker and to the agent that hired it for you: send no message to anyone.',
  ].join('\n\n')
}

/**
 * The complete task for the fresh critic that judges a hirer's whole result: after the `accepted` hand-ins, on what
 * the hirer `asked` with the review tool, or both. `busy` names the agents the hirer hired that are still at work.
 * `said` is what the user said after seeing the result, and `before` the pictures the newest earlier judgement of
 * this whole result kept, when the deployment keeps either.
 */
function teamPrompt(
  config: ResolvedConfig,
  hirer: string,
  own: Brief,
  accepted: readonly Accepted[],
  asked: Look | undefined,
  busy: readonly string[],
  earlier: readonly Reading[],
  said: string | undefined,
  before: PictureFolder | undefined,
): string {
  const newest = earlier.at(-1)
  const single = accepted.length === 1
  const workers = quotedNames(accepted.map(({ worker }) => worker))
  const followed = accepted.length === 0
    ? []
    : [
      single
        ? `Work by ${workers}, one of the agents it hired, has just been accepted by a critic of its own. That critic judged this one part against the part's own task; do not repeat that review.`
        : `Work by ${accepted.length} of the agents it hired has just been accepted, each by a critic of its own: ${workers}. Each critic judged one part against that part's own task; do not repeat those reviews.`,
      ...accepted.map(({ worker, text }) => bound(single ? text : `From ${JSON.stringify(worker)}. ${text}`, config.maxHandoffChars)),
    ]
  return [
    `You are the judge of the whole result that agent ${JSON.stringify(hirer)} answers for. That agent has split its task among agents it hired, and you judge what they have produced together, as it stands now. You judge and report. Change no file.`,
    `The task ${JSON.stringify(hirer)} answers for, word for word as it received it:\n${bound(own.task, config.maxHandoffChars)}`,
    ...own.later.length === 0 ? [] : [bound(`Later messages to ${JSON.stringify(hirer)} from the same sender, newest first. Where one changes the task, the change counts:\n${own.later.toReversed().join('\n\n')}`, config.maxHandoffChars)],
    ...saidSection(config, said),
    ...asked === undefined ? [] : [
      asked.ended === true
        ? `${JSON.stringify(hirer)} has just ended its work on the task with the reply below, and nobody has judged the whole result as it now stands. Where you find the goal not reached, it goes on working from your report.`
        : `${JSON.stringify(hirer)} asked for this judgement itself, while the work is under way.`,
      bound(lookAccount(JSON.stringify(hirer), asked), config.maxHandoffChars),
    ],
    ...followed,
    ...busy.length === 0 ? [] : [`Agents it hired that are still at work as you judge, and may still change the result: ${quotedNames(busy)}. Judge the result as it stands now.`],
    ...newest === undefined ? [] : [bound([
      `Earlier judgements of this same whole result, oldest first, each made by a critic like you: ${series(earlier)}.`,
      `The newest of them, as ${JSON.stringify(hirer)} read it:\n${newest.text}`,
      'Look again yourself and do not copy an earlier judgement. Where a point came closer to the goal since then or moved away from it, say so in what you found.',
    ].join('\n\n'), config.maxHandoffChars)],
    ...beforeSection('the newest earlier judgement of this whole result that kept any', before),
    steps(
      newest === undefined
        ? POINTS_NEW
        : 'Your points are those of the newest earlier judgement: judge by the same ones, so that yours can be compared with it. Change them only where they leave out something the goal cannot do without, or ask for something the task does not.',
      'Then look at the whole result itself, where the task says it can be seen, and judge each point against the whole task: not this one part, and not the effort.',
    ),
    `Under fixes, name the largest differences between the whole result and what the task asks for, at most five, largest first: for each one say which part of the result it concerns, what is missing or wrong there, and how far that is from what the task asks, with numbers where they exist. Name the difference, not a way to build: how the work is done is for ${JSON.stringify(hirer)} to decide. Under blockers, list only parts of the task itself that keep the whole result from being better.`,
    `Your verdict is your whole report. It is passed on to ${JSON.stringify(hirer)} for you: send no message to anyone.`,
  ].join('\n\n')
}

/** What a hirer reads in place of a judgement of its own whole result, with the reason there is none. */
function notJudged(why: string): string {
  return `Your own whole result was not judged this time: ${why}`
}

/** What a judgement of a hirer's whole result came to. */
type Whole =
  | {
    readonly kind: 'judged'
    /** The paragraph the hirer reads: the verdict, or why there is none. */
    readonly text: string
    /** Whether the critic found the goal reached; undefined where there is no verdict. */
    readonly reached: boolean | undefined
  }
  | {
    /**
     * The verdict was "reached" and ended the goal the hirer itself was hired for: the hirer and the agents
     * under it are stopped. No message goes to the hirer, because a message would start it again.
     */
    readonly kind: 'ended'
    /** One sentence for each step after the end that failed, for the agent whose hand-in the judgement followed. */
    readonly notes: readonly string[]
  }

function judged(text: string, reached?: boolean): Whole {
  return { kind: 'judged', text, reached }
}

/**
 * The words before the differences a judgement of a hirer's whole result names. With the goal reached, a hirer that
 * has the tool `handIn` is sent to it to pass its result on; a hirer without one reads the differences alone.
 */
function differencesLead(reached: boolean, handIn: string | undefined): string {
  if (!reached) return 'The largest differences between your whole result and your task, largest first. Plan the next work from them:'
  const differs = 'still differs between your whole result and your task, largest first:'
  return handIn === undefined
    ? `What ${differs}`
    : `Your whole result is ready to hand in. Call \`${handIn}\` once no agent you hired is still changing it, and name in it what ${differs}`
}

/**
 * What a hirer reads about its own whole result after an accepted hand-in, or when it asked: the outcome, `notes`
 * on what the judgement follows and on the judgements before it, then the critic's verdict. `handIn` names the tool
 * a hirer passes its result on with, and is absent for a hirer that has no such tool.
 */
function teamJudgement(verdict: Verdict, notes: readonly string[], handIn: string | undefined): string {
  return [
    `${READING_LEAD}${verdict.reached ? WHOLE_REACHED : WHOLE_SHORT}.`,
    ...notes,
    pointLines('that critic', verdict),
    `${differencesLead(verdict.reached, handIn)}\n${bullets(verdict.fixes)}`,
    ...verdict.blockers.length === 0 ? [] : [`That critic says these parts of your own task keep the whole result from being better. They are not yours to change: put them to whoever gave you the task.\n${bullets(verdict.blockers)}`],
    `What that critic judged from:\n${bullets(verdict.evidence)}`,
  ].join('\n\n')
}

/** The goals of one hire and how far they have come. */
interface GoalList {
  readonly hirer: Agent
  readonly role: ResolvedRole
  /** The name the hirer asked for. */
  readonly name: string | undefined
  /** What the work is for, as every goal's agent is given it. */
  readonly task: string
  readonly goals: readonly string[]
  /** The accepted work of every goal reached so far, in the order of the goals. */
  readonly reached: Accepted[]
}

/** The goal of a list that one hired agent works on. */
interface Step {
  readonly list: GoalList
  /** Position of that goal in the list, from 0. */
  readonly index: number
}

/** What the plugin instance that started the agent of a goal gives the instance that reviews work done for it. */
interface GoalWork {
  readonly step: Step
  /**
   * Record the goal as reached and start the fresh agent for the goal after it.
   * @param worker - Name of the agent whose work reached the goal.
   * @param text - The account of that work, as the agents of later goals are given it.
   * @param signal - Cancels the start of the next agent.
   * @returns What the hirer reads about its list, or undefined for a list of one goal.
   */
  reached(worker: string, text: string, signal: AbortSignal): Promise<string | undefined>
  /**
   * Stop the goal's agent, then every agent hired under it by any instance of this plugin. Undefined when the
   * goal's agent cannot be stopped from here: its start ended, and only a message can have started it again.
   * @param keep - Session of the one agent under the goal's agent that is left running. The agents it hired are stopped.
   * @returns Settles when all of them were tried. Rejects with every failure together.
   */
  readonly stop: ((keep: Agent['id']) => Promise<void>) | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Ask the instances of this plugin which goal of a list a hired agent works on. Every role loads an instance
     * of its own, so the instance whose hand-in tool an agent calls is not always the one whose hiring tool
     * started it.
     * @param hirer - The agent that hired with the list.
     * @param worker - Session of the hired agent.
     * @returns The goal, and the ways to record it as reached and to stop its agent, from the instance that started the agent.
     * @mode bail
     */
    'hire/goal'(hirer: Agent, worker: Agent['id']): GoalWork | undefined
    /**
     * Stop the agents that one agent hired, and every agent hired under them. Each instance of this plugin stops
     * the ones it started, an agent before the agents under it. An agent whose start the instance still holds is
     * stopped and released. One whose start ended is running only if a message started it again: its turn is cut
     * off, and it stays able to receive messages.
     * @param parent - Session of the agent whose hired agents are stopped.
     * @param by - A live agent above all of them, on whose authority a turn is cut off.
     * @param keep - Session of the one agent that is left running. The agents it hired are stopped.
     * @mode parallel
     */
    'hire/stop'(parent: Agent['id'], by: Agent, keep: Agent['id']): void | Promise<void>
    /**
     * Ask the instances of this plugin which of the agents one agent hired are still at work. An agent is at work
     * until its start ends: while it runs, and while it waits for agents it hired itself.
     * @param hirer - Session of the agent that hired them.
     * @returns The name of each such agent by its Session, from the instance that started them; undefined from an
     *   instance that started none for that agent.
     * @mode bail
     */
    'hire/busy'(hirer: Agent['id']): ReadonlyMap<Agent['id'], string> | undefined
  }
}

/** How the start of each agent beside one agent stands, by its name: why it failed, or undefined. */
type Beside = Map<string, string | undefined>

/**
 * What an agent reads about the agents that hold the same task from the user as it does.
 * @param others - Names of those agents.
 * @param first - The agent the user gave the task to, when the reader was started beside it; undefined for that agent itself.
 * @param failed - One sentence for each agent that could not be started.
 */
function besideNote(others: readonly string[], first: string | undefined, failed: readonly string[]): string {
  if (others.length === 0) return failed.join('\n')
  return [
    first === undefined
      ? `You do not hold your task alone. Started beside you with the same task from the user, word for word, and with the same tools as you: ${quotedNames(others)}.`
      : `The task in your first message is the user's, word for word: agent ${JSON.stringify(first)} was given it by the user and passed it on unchanged. You do not hold it alone. Holding the same task, with the same tools as you: ${quotedNames(others)}.`,
    'You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.',
    first === undefined
      ? 'The user reads your closing message, and not theirs.'
      : `The user reads the closing message of ${JSON.stringify(first)}, and not yours.`,
    ...failed,
  ].join('\n')
}

/**
 * The account of a goal that ended on a critic's judgement of its agent's whole result, as the agents of later
 * goals and the critics of the result above it read it.
 */
function endedAccount(lead: string, verdict: Verdict): string {
  return [
    `No agent handed this result in. A critic judged the whole result of ${JSON.stringify(lead)} against its task and found the goal reached, and the work ended there with the result as it stood.`,
    pointLines('that critic', verdict),
    `What that critic says still differs between the result and its task, largest first:\n${bullets(verdict.fixes)}`,
    `What that critic judged from:\n${bullets(verdict.evidence)}`,
  ].join('\n\n')
}

/**
 * What a hirer reads when the work of `lead`, an agent it hired with a list, ended on a critic's judgement of that
 * agent's whole result. It is sent in that agent's name before the agent is stopped. With several goals in the list
 * it names the one that ended, so that the hirer does not read the end of one goal as the end of its list.
 */
function goalEndedMessage(config: ResolvedConfig, lead: string, step: Step, verdict: Verdict): string {
  const quoted = JSON.stringify(lead)
  const total = step.list.goals.length
  const [work, goal] = total === 1
    ? [`The work of ${quoted}`, 'the goal']
    : [`The work of ${quoted} on goal ${step.index + 1} of the ${total} you hired for`, 'that goal']
  return bound([
    `${work} has ended: a critic judged its whole result against the task you gave it and found ${goal} reached. The verdict is the critic's and does not come from ${quoted}.`,
    `The result is taken as it stands. ${quoted} and every agent hired under it are being stopped now. Expect no hand-in from it and send it no message: a message would start it again. What follows from this reaches you in a second message once they have stopped.`,
    pointLines('the critic', verdict),
    `What the critic says still differs between the result and the task, largest first:\n${bullets(verdict.fixes)}`,
    ...verdict.blockers.length === 0 ? [] : [`The critic says these parts of the task itself keep the result from being better. The task is yours to change:\n${bullets(verdict.blockers)}`],
    `What the critic judged from:\n${bullets(verdict.evidence)}`,
  ].join('\n\n'), config.maxResultChars)
}

/**
 * What a hirer reads once the agents of an ended goal have stopped: `parts` say what followed, a judgement of the
 * hirer's own whole result last.
 */
function afterEndMessage(config: ResolvedConfig, lead: string, parts: readonly string[]): string {
  return bound([`${FOLLOWS_LEAD} ${JSON.stringify(lead)}.`, ...parts].join('\n\n'), config.maxResultChars)
}

/** The goals a hirer listed, trimmed. */
function readGoals(goals: readonly string[]): string[] {
  const read = goals.map(goal => goal.trim())
  if (read.length === 0 || read.some(goal => goal.length === 0)) {
    throw new ToolArgsError(['goals must hold at least one goal, and no goal may be empty'])
  }
  return read
}

const NAME_CHARS = 32

/** The name asked for the agent of one goal: the hirer's own for the first goal, then that name with the goal's number. */
function goalName(name: string | undefined, index: number): string | undefined {
  if (name === undefined || index === 0) return name
  const suffix = `-${index + 1}`
  return `${name.slice(0, NAME_CHARS - suffix.length)}${suffix}`
}

/**
 * The complete task of the fresh agent for one goal of a list: its goal first, then what the work is for, the
 * goals after it, and the account of each goal reached before it.
 */
function goalPrompt(config: ResolvedConfig, step: Step): string {
  const { list, index } = step
  const total = list.goals.length
  const later = list.goals.slice(index + 1)
  return [
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a step names a goal of its own list
    `Your goal${total === 1 ? '' : `, goal ${index + 1} of the ${total} of this work`}:\n${list.goals[index]!}`,
    ...total === 1 ? [] : [`The work has ${total} goals. They are reached one at a time and in order, each by a fresh agent. Work on your goal and on nothing after it.`],
    `What the work is for and what you must know, from the agent that hired for it:\n${list.task}`,
    ...later.length === 0 ? [] : [`Goals that come after yours and are not your work:\n${bullets(later)}`],
    ...index === 0 ? [] : [bound([
      'Goals reached before yours, each with the account of how it was reached. That and the files are all you have of the work on them:',
      // oxlint-disable-next-line typescript/no-non-null-assertion -- every goal before a step's own has accepted work
      ...list.reached.slice(0, index).map(({ worker, text }, at) => `Goal ${at + 1}, reached by ${JSON.stringify(worker)}: ${list.goals[at]!}\n${text}`),
    ].join('\n\n'), config.maxHandoffChars)],
  ].join('\n\n')
}

/** Where a hand-in stands in its hirer's list of goals: the first words of what the hirer reads about the list. */
function placeInList(step: Step): string {
  const total = step.list.goals.length
  return step.index === total - 1
    ? `This was the last of the ${total} goals you hired for`
    : `This was goal ${step.index + 1} of the ${total} you hired for`
}

/**
 * What a hirer reads about its list when a goal's hand-in reaches it without the goal being found reached.
 * @param step - The goal that was handed in.
 * @param resumable - Whether the same agent can still have this goal reviewed again.
 * @returns The paragraph, or undefined for a list of one goal.
 */
function listWaits(step: Step, resumable: boolean): string | undefined {
  const total = step.list.goals.length
  if (total === 1) return undefined
  if (step.index === total - 1) return `${placeInList(step)}.`
  return `${placeInList(step)}. The goals after it have not been started: ${resumable ? 'the next one starts when a critic finds this goal reached' : 'hire for what is left of the list'}.`
}

/** What a hirer reads when a hand-in is closed: the critic's verdict first, then the worker's own account. */
function closingMessage(
  config: ResolvedConfig,
  review: ResolvedReview,
  worker: string,
  hand: HandIn,
  round: number,
  verdict: Verdict,
  team: string | undefined,
  list: string | undefined,
): string {
  const outcome = verdict.reached
    ? `the work reaches the goal of its task, after ${round} review round${round === 1 ? '' : 's'}.`
    : `the work does not reach the goal of its task, and the worker has used all ${review.maxRounds} of its review rounds.`
  return bound([
    `Hand-in from ${JSON.stringify(worker)}, reviewed by a critic. The verdict is the critic's and does not come from the worker.`,
    `Verdict: ${outcome}`,
    ...list === undefined ? [] : [list],
    pointLines('the critic', verdict),
    `What the critic still sees wrong, most important first:\n${bullets(verdict.fixes)}`,
    ...verdict.blockers.length === 0 ? [] : [`The critic says these parts of the task itself keep the result from being better. No worker can fix this; the task is yours to change:\n${bullets(verdict.blockers)}`],
    `What the critic judged from:\n${bullets(verdict.evidence)}`,
    ...team === undefined ? [] : [team],
    account(hand),
  ].join('\n\n'), config.maxResultChars)
}

/** What a hirer reads at once when a critic reports blockers and the worker keeps working. */
function blockersMessage(config: ResolvedConfig, worker: string, round: number, verdict: Verdict): string {
  return bound([
    `A critic reviewed work by ${JSON.stringify(worker)} (round ${round}, goal not reached yet) and says these parts of the task itself keep the result from being better. No worker can fix this; the task is yours to change:\n${bullets(verdict.blockers)}`,
    'The worker goes on with the critic\'s other fixes. To change its task, write to it with send_message.',
  ].join('\n\n'), config.maxResultChars)
}

/** What a hirer reads when no critic produced a verdict. */
function unreviewedMessage(config: ResolvedConfig, worker: string, hand: HandIn, reasons: string, list: string | undefined): string {
  return bound([
    `Hand-in from ${JSON.stringify(worker)}. It has NOT been reviewed: no critic produced a verdict.\n${reasons}`,
    ...list === undefined ? [] : [list],
    account(hand),
  ].join('\n\n'), config.maxResultChars)
}

interface ChildStart {
  readonly label: string
  readonly signal: AbortSignal
}

/** Wait for `pending`, and reject with the signal's reason as soon as `signal` aborts. */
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

/** The judgement of one hirer's whole result that is under way. */
interface Flight {
  /** The places of what it follows: the one that started it and those that waited then. */
  readonly covers: ReadonlySet<object>
  /** What it came to, the same for all of that work. Rejects when the judgement was cut off. */
  readonly outcome: Promise<Whole>
  /** Settles when the judgement has ended, with or without a verdict, and no judgement is under way. */
  readonly ended: Promise<void>
}

/** The judgements of one hirer's whole result: what waits for one, and the one under way. */
interface Judging {
  /** One place per piece of accepted work, and per request of the hirer itself, that no judgement follows yet. */
  readonly waiting: Map<object, Cause>
  flight: Flight | undefined
}

/** What the clone tool takes. */
interface CloneArgs {
  readonly task: string
  readonly name?: string | undefined
}

/** What the clone tool returns. */
interface Cloned {
  /** The name other agents write to the copy by. */
  readonly name: string
  /** The copy's final reply. */
  readonly reply: string
}

function presentClone(args: CloneArgs): ToolCallView {
  return { card: 'generic', title: 'clone', rawInput: args.task }
}

/**
 * The message a copy starts with. It follows the copied conversation, so it says whose conversation that was
 * and that only the task below is the copy's.
 */
function clonePrompt(task: string): string {
  return [
    'You are a copy of the agent whose conversation stands above. That agent started you with the task below and goes on with its own work, so everything above is yours to draw on, and the work it describes is not yours to do: do the task below and nothing else.',
    'Your tools are the ones given to you, which can be fewer than that agent has. It receives nothing from you but your final reply, and that reply ends your task: give it only when the task is finished, and after every agent you hired or copied for it has reported to you. Say in it what you made, where it is, how you checked it, and what is still open.',
    `Your task:\n${task}`,
  ].join('\n\n')
}

/** What both forms of the hiring tool take. */
interface HireArgs {
  readonly role: string
  readonly name?: string | undefined
  readonly task: string
}

function presentHire(args: HireArgs): ToolCallView {
  return { card: 'generic', title: args.role, rawInput: args.task }
}

/** What the hiring tool returns. */
interface Hired {
  readonly name: string
  readonly role: string
  /** How many goals the hire has, when it has more than one. */
  readonly goals?: number | undefined
  readonly load?: string | undefined
}

/** One model of a role and how far its turn has come. */
interface Turn {
  readonly route: WeightedRoute
  current: number
}

function presentHandIn(args: HandInArgs): ToolCallView {
  return { card: 'generic', title: 'hand-in', rawInput: args.summary }
}

function presentReview(args: ReviewArgs): ToolCallView {
  return { card: 'generic', title: 'review', rawInput: args.summary }
}

function presentResult(): ToolResultView {
  return { card: 'generic' }
}

/**
 * Register the hiring tool, the hand-in tool, or both.
 * @param ctx - context that owns the registrations.
 * @param config - the roles that may be hired and the review policy.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = resolveConfig(config)
  /** The reviews of each agent's own work, oldest first: the rounds of its hand-ins and the looks it asked for. */
  const reviewed = new WeakMap<Agent, Past[]>()
  /** Agents with a review running. */
  const reviewing = new WeakSet<Agent>()
  /** How many later messages from its hirer each agent's conversation held when its last hand-in was closed. */
  const closedAt = new WeakMap<Agent, number>()
  /** One entry per hired agent that each caller still has at work. */
  const atWork = new WeakMap<Agent, Set<object>>()
  /** The judgements of each hirer's whole result. */
  const judging = new WeakMap<Agent, Judging>()
  /** Counted tool calls each agent's session holds since the agent last received work. */
  const ownCalls = new WeakMap<Agent['session'], number>()
  /** The tools this plugin instance registered, by model-facing name. */
  const registered = new Map<string, object>()
  /** Where each role with models stands in their repeating order, by role id. */
  const turns = new Map<string, Turn[]>()
  /** The goal each agent hired with a list works on, by the hiring agent and the hired agent's Session. */
  const lists = new WeakMap<Agent, Map<Agent['id'], Step>>()
  /**
   * The agents this instance hired, by the Session of the hiring agent and then of the hired agent. A hired agent
   * keeps its start until that start ends, and its Session after that, because a message can start it again. A
   * hiring agent's entry goes when its hired agents are stopped.
   */
  const hired = new Map<Agent['id'], Map<Agent['id'], SubagentActivation | undefined>>()
  /**
   * The signal of work that no agent's call cancels: what follows the end of a goal, which the agent whose hand-in
   * ended it no longer cancels, and the start of the agents beside an agent.
   */
  const committed = new AbortController().signal

  /**
   * The model of the next hire in `role`. A smooth weighted round-robin: every model's count rises by its weight,
   * the highest count is hired and falls by the sum of the weights, so each run of hires holds every model's share.
   */
  const nextRoute = (role: ResolvedRole): Route | undefined => {
    const turn = turns.get(role.id) ?? role.routes.map((route): Turn => ({ route, current: 0 }))
    turns.set(role.id, turn)
    let best: Turn | undefined
    let total = 0
    for (const entry of turn) {
      entry.current += entry.route.weight
      total += entry.route.weight
      if (best === undefined || entry.current > best.current) best = entry
    }
    if (best === undefined) return undefined
    best.current -= total
    return { provider: best.route.provider, model: best.route.model }
  }

  /** Whether a tool that `agent` sees is one this plugin instance registered. */
  const serves = (agent: Agent): boolean => [...registered].some(([tool, definition]) => ctx.tools.get(tool, agent) === definition)

  /** What an agent reads about its own load: its own tool calls, the agents at work for it, and its conversation. */
  const loadOf = (agent: Agent, counted: ResolvedOwnCalls): string => {
    const pressure = ctx.get('tokenMeter')?.contextPressure(agent.session)
    const most = (limit: number | undefined): string => limit === undefined ? '' : ` of at most ${limit}`
    return [
      'Your load now.',
      `Tool calls of your own since you last received work: ${ownCalls.get(agent.session) ?? 0}${most(counted.max)}.`,
      ...resolved.roles.length === 0 ? [] : [`Hired agents at work for you: ${atWork.get(agent)?.size ?? 0}${most(resolved.maxDirectReports)}.`],
      ...pressure?.pressureTokens === undefined ? [] : [`Tokens in your conversation: ${pressure.pressureTokens}${most(pressure.contextWindow)}.`],
    ].join(' ')
  }

  const counted = resolved.ownCalls
  if (counted !== undefined) {
    ctx.on('session/event', (session, event) => {
      if (event.type === 'user/message' && givesWork(session.header, event.data.source)) ownCalls.delete(session)
    })
    ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
      const agent = exec.agent
      if (agent === undefined || counted.free.has(exec.name) || !serves(agent)) return next()
      const used = ownCalls.get(agent.session) ?? 0
      if (counted.max !== undefined && used >= counted.max) {
        const handsIn = resolved.review !== undefined && ctx.subagents.namesOf(agent).parent !== undefined
        throw new HireError([
          `You have made ${counted.max} tool calls of your own since you last received work, and ${counted.max} is the most one agent makes itself. This call was not run.`,
          ...resolved.roles.length === 0 ? [] : [`Split what is left into parts and hire an agent for each with ${resolved.hireToolName}, independent parts together in one message.`],
          handsIn
            ? `When nothing is left for you to give out, hand in with ${resolved.handInToolName} and say there what is still open.`
            : 'When nothing is left for you to give out, end your turn and say what is still open.',
        ].join(' '), 'HIRE_OWN_WORK_SPENT')
      }
      ownCalls.set(agent.session, used + 1)
      const result = await next()
      if (counted.noticeEvery === undefined || (used + 1) % counted.noticeEvery !== 0) return result
      const notice = createUserMessage({
        content: [{ type: 'text', text: loadOf(agent, counted) }],
        source: { kind: 'hire-load', form: 'notice', summary: `${used + 1} own tool calls` },
      })
      return { ...result, additionalContexts: [...result.additionalContexts ?? [], notice] }
    })
  }

  /** Start a child, asking again while the tree has no free live-agent slot. */
  const startWhenSlotFree = async (request: ChildStart, start: () => Promise<SubagentActivation>): Promise<SubagentActivation> => {
    for (let waited = 0; ; waited += resolved.slotWaitMs) {
      try {
        return await start()
      } catch (error: unknown) {
        if (!(error instanceof SubagentError) || error.code !== 'ACTIVATION_LIMIT_REACHED') throw error
        if (waited >= resolved.maxSlotWaitMs) {
          throw new HireError(
            `${request.label} could not start: the team is at its limit of live agents and no place became free in ${resolved.maxSlotWaitMs} ms. Nothing was started. Call again when an agent has finished.`,
            'HIRE_TEAM_FULL',
            { cause: error },
          )
        }
        await delay(resolved.slotWaitMs, undefined, { signal: request.signal })
      }
    }
  }

  /**
   * Start one hired agent under `parent`. It holds one of the parent's places from before the start, so that hires
   * made together in one message are counted against each other, until it ends.
   */
  const startHired = async (
    parent: Agent,
    role: ResolvedRole,
    hire: { readonly label: string; readonly name: string | undefined; readonly prompt: string },
    signal: AbortSignal,
  ): Promise<SubagentActivation> => {
    const direct = atWork.get(parent) ?? new Set<object>()
    atWork.set(parent, direct)
    const place = {}
    direct.add(place)
    const release = (): void => { direct.delete(place) }
    const route = nextRoute(role)
    const maxDepth = ctx.subagents.resolveMaxDepth()
    let started: SubagentActivation
    try {
      started = await startWhenSlotFree({ label: `The ${role.id}`, signal }, () => ctx.subagents.startActivation({
        provider: resolved.subagentProvider,
        label: hire.label,
        ...hire.name === undefined ? {} : { name: hire.name },
        delivery: 'parent',
        signal,
        prompt: [{ type: 'text', text: hire.prompt }],
        parent,
        agentPreset: role.agentPreset,
        ...route === undefined ? {} : { agentOptions: route },
        ...maxDepth === undefined ? {} : { maxDepth },
      }))
    } catch (error: unknown) {
      release()
      throw error
    }
    const under = hired.get(parent.id) ?? new Map<Agent['id'], SubagentActivation | undefined>()
    hired.set(parent.id, under)
    under.set(started.childId, started)
    // The runtime reports a failed child to its hirer; here its end frees the place and gives up the start.
    const ended = (): void => {
      release()
      under.set(started.childId, undefined)
    }
    started.result.then(ended, ended)
    return started
  }

  /**
   * Stop one agent this instance hired, then the agents hired under it. `keep` itself is left running.
   * @param child - Session of the hired agent.
   * @param start - Its start, or undefined when that start has ended.
   * @param by - A live agent above it, on whose authority a turn is cut off.
   * @param keep - Session of the agent that is left running.
   * @returns Settles when all of them were tried. Rejects with every failure together.
   */
  const stopHired = (child: Agent['id'], start: SubagentActivation | undefined, by: Agent, keep: Agent['id']): Promise<void> => {
    const below = (): Promise<void> => ctx.parallel('hire/stop', child, by, keep)
    if (child === keep) return below()
    if (start !== undefined) return inOrder(() => start.dispose(), below)
    // Only a message can have this agent running. The stop notice of each agent under it starts a turn of it, so
    // its turn is cut off before they are stopped and again after.
    const cut = (): void => { ctx.subagents.interrupt(child, { kind: 'ancestor', agent: by }) }
    return inOrder(cut, below, cut)
  }

  /** Start the fresh agent for one goal of a list under the list's hirer, and record which goal it works on. */
  const startGoal = async (step: Step, signal: AbortSignal): Promise<SubagentActivation> => {
    const { list, index } = step
    // oxlint-disable-next-line typescript/no-non-null-assertion -- a step names a goal of its own list
    const hire = { label: hireLabel(list.role.id, list.goals[index]!), prompt: goalPrompt(resolved, step) }
    let started: SubagentActivation
    try {
      started = await startHired(list.hirer, list.role, { ...hire, name: goalName(list.name, index) }, signal)
    } catch (error: unknown) {
      // The name of a later goal's agent is this plugin's choice: the runtime picks one when a sibling has it.
      if (index === 0 || !(error instanceof SubagentError) || error.code !== 'DUPLICATE_AGENT_NAME') throw error
      started = await startHired(list.hirer, list.role, { ...hire, name: undefined }, signal)
    }
    const hired = lists.get(list.hirer) ?? new Map<Agent['id'], Step>()
    lists.set(list.hirer, hired)
    hired.set(started.childId, step)
    return started
  }

  /**
   * Record that the goal of `step` is reached and start the fresh agent for the goal after it. A goal counts
   * once: accepted work on it that comes later starts nothing again. Returns what the hirer reads about its list
   * in the message about that work, or undefined for a list of one goal.
   */
  const advance = async (step: Step, worker: string, text: string, signal: AbortSignal): Promise<string | undefined> => {
    const { list, index } = step
    const total = list.goals.length
    if (list.reached.length > index) return total === 1 ? undefined : `${placeInList(step)}.`
    list.reached.push({ worker, text })
    if (total === 1) return undefined
    const place = placeInList(step)
    if (index === total - 1) return `${place}: all of them are reached.`
    try {
      const next = await startGoal({ list, index: index + 1 }, signal)
      return `${place}. Goal ${index + 2} is being worked on now by a fresh agent, ${JSON.stringify(next.name)}.`
    } catch (error: unknown) {
      if (signal.aborted) {
        // The hand-in ends as aborted: the next accepted hand-in of this agent starts the goal after it.
        list.reached.pop()
        throw error
      }
      return `${place}. The agent for goal ${index + 2} could not be started: ${thrownText(error)} What is left of the list from goal ${index + 2} on has not been worked on: hire for it.`
    }
  }

  if (resolved.goalLists) {
    ctx.on('hire/goal', (hirer, worker) => {
      const step = lists.get(hirer)?.get(worker)
      if (step === undefined) return undefined
      const start = hired.get(hirer.id)?.get(worker)
      return {
        step,
        reached: (name, text, signal) => advance(step, name, text, signal),
        stop: start === undefined ? undefined : keep => stopHired(worker, start, hirer, keep),
      }
    })
  }

  if (resolved.roles.length > 0) {
    ctx.on('hire/stop', async (parent, by, keep) => {
      const under = hired.get(parent)
      if (under === undefined) return
      hired.delete(parent)
      await allOf([...under].map(([child, start]) => stopHired(child, start, by, keep)))
    })
    ctx.on('hire/busy', (hirer) => {
      const under = hired.get(hirer)
      if (under === undefined) return undefined
      return new Map([...under].flatMap(([child, start]) => start === undefined ? [] : [[child, start.name] as const]))
    })
    const roles = new Map(resolved.roles.map(role => [role.id, role]))
    /** Hire for `args`: one agent for the task, or the agent for the first of `goals`. */
    const hireFor = async (
      args: HireArgs,
      goals: readonly string[] | undefined,
      exec: { readonly agent?: Agent | undefined; readonly signal: AbortSignal },
    ) => {
      const parent = exec.agent
      if (parent === undefined) {
        throw new ToolContextUnavailableError(`${resolved.hireToolName} requires a calling agent (exec.agent was undefined)`)
      }
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the parameter's enum is validated before execution
      const role = roles.get(args.role)!
      const task = args.task.trim()
      if (task.length === 0) throw new ToolArgsError(['task must be a non-empty string'])
      requireProvider(ctx, resolved, { route: role.routes.length > 0, outputSchema: false })
      const working = atWork.get(parent)?.size ?? 0
      if (resolved.maxDirectReports !== undefined && working >= resolved.maxDirectReports) {
        throw new HireError(
          `You already have ${working} hired agents at work, and ${resolved.maxDirectReports} is the most one agent directs at a time. Nothing was started. Hire again when one of them has finished, or give a group of parts to one agent in a role that hires for itself.`,
          'HIRE_SPAN_FULL',
        )
      }
      const started = goals === undefined
        ? await startHired(parent, role, { label: hireLabel(role.id, task), name: args.name, prompt: task }, exec.signal)
        : await startGoal({ list: { hirer: parent, role, name: args.name, task, goals, reached: [] }, index: 0 }, exec.signal)
      return {
        name: started.name,
        role: role.id,
        ...goals === undefined || goals.length === 1 ? {} : { goals: goals.length },
        ...counted === undefined ? {} : { load: loadOf(parent, counted) },
      }
    }
    const description = (list: string): string => 'Hire an agent in one of the roles below. The agent starts at once and works on its own: this call returns its name without waiting for it. '
      + 'When it finishes, its report reaches you as a message, and you can write to it at any time with send_message. '
      + 'The task you give is everything the agent knows; it sees nothing of your conversation. Hire independent agents together in one message.\n\n'
      + list
      + (counted?.max === undefined ? '' : `You may make ${counted.max} tool calls of your own each time you receive work; hiring, messages and handing in are not counted. Past that your calls are refused, so give out what you cannot finish within them.\n\n`)
      + `Roles:\n${resolved.roles.map(role => `- ${role.id}: ${role.description}`).join('\n')}`
    const who = {
      role: {
        type: 'string',
        required: true,
        enum: resolved.roles.map(role => role.id),
        description: 'The role to hire, from the list above.',
      },
      name: {
        type: 'string',
        description: 'Short name other agents write to this agent by: 1 to 32 lower-case letters, digits or hyphens, starting with a letter, unique among the agents you hired.',
      },
    } as const
    const output = {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', required: true },
          role: { type: 'string', required: true },
          goals: { type: 'integer' },
          load: { type: 'string' },
        },
      },
      render: (_args: HireArgs, value: Hired): ContentBlock[] => [{
        type: 'text',
        text: `hired ${value.role} ${value.name}; it is working now${value.goals === undefined ? '' : ` on goal 1 of ${value.goals}`}${value.load === undefined ? '' : `\n${value.load}`}`,
      }],
    } as const
    const hire = resolved.goalLists
      ? defineTool({
        name: resolved.hireToolName,
        description: description('The work you hire for is a list of goals, reached one at a time and in order. Parts of your work that can be made side by side are not one list: hire for each of them separately. A fresh agent in the role works on each goal: it is given your task, that one goal and an account of how each goal before it was reached, and nothing else of the work on them. '
          + 'The agent for the next goal starts by itself when a critic finds a goal reached, and a message tells you each time. A critic finds that from the hand-in of the goal\'s agent, or, when that agent hired agents itself, from its whole result once none of them is still at work: the goal then ends there, and that agent and the agents under it are stopped. A goal that is not found reached stops the list, and its message says so. Each time a goal is reached, a critic also judges your own whole result as it stands, and the message carries what it found.\n\n'),
        parameters: {
          ...who,
          task: {
            type: 'string',
            required: true,
            description: 'What the work is for, and what every agent that works on it must know: the result it answers for, what exists already, what is fixed, what to read or look at, where it writes and what belongs to others. The agent of each goal is given it whole.',
          },
          goals: {
            type: 'array',
            required: true,
            items: { type: 'string' },
            description: 'The goals of the work, in the order they are to be reached. Each names one result that can be checked when it is reached; one goal is enough when the work is one thing. How to reach a goal is its agent\'s to decide.',
          },
        },
        output,
        isConcurrencySafe: () => true,
        execute: (args, exec) => hireFor(args, readGoals(args.goals), exec),
        presentCall: presentHire,
        presentResult,
      })
      : defineTool({
        name: resolved.hireToolName,
        description: description(''),
        parameters: {
          ...who,
          task: {
            type: 'string',
            required: true,
            description: 'The goal the agent is to reach and what that goal is for, with what the agent must know to reach it: what exists already, what is fixed, where it writes and what belongs to others. How to reach the goal is the agent\'s to decide.',
          },
        },
        output,
        isConcurrencySafe: () => true,
        execute: (args, exec) => hireFor(args, undefined, exec),
        presentCall: presentHire,
        presentResult,
      })
    registered.set(hire.name, hire)
    ctx.tools.register(hire)
  }

  if (resolved.partners.length > 0) {
    /** How the starts beside each agent nobody hired stand, from that agent's first task on. */
    const beside = new WeakMap<Agent['session'], Beside>()
    /** Start one agent beside `first` with the user's task as `first` received it, and record why where it fails. */
    const startBeside = async (first: Agent, partner: string, task: readonly ContentBlock[], starts: Beside): Promise<void> => {
      const maxDepth = ctx.subagents.resolveMaxDepth()
      try {
        await startWhenSlotFree({ label: `The agent ${JSON.stringify(partner)}`, signal: committed }, () => ctx.subagents.startActivation({
          provider: resolved.subagentProvider,
          label: hireLabel(partner, task.map(block => block.type === 'text' ? block.text : '').join('')),
          name: partner,
          delivery: 'parent',
          signal: committed,
          prompt: [...task],
          parent: first,
          ...maxDepth === undefined ? {} : { maxDepth },
        }))
      } catch (error: unknown) {
        const why = thrownText(error)
        starts.set(partner, why)
        ctx.logger.warn(`tool-hire: the agent "${partner}" beside the root could not be started: ${why}`)
      }
    }
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      if (session.header.origin === 'subagent' || beside.has(session)) return
      const first = ctx.agents.get(session.id)
      if (first === undefined || !serves(first)) return
      const starts: Beside = new Map(resolved.partners.map(partner => [partner, undefined]))
      beside.set(session, starts)
      for (const partner of resolved.partners) void startBeside(first, partner, event.data.content, starts)
    })
    ctx.systemPrompt.context({
      name: 'hire:beside',
      order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1,
      required: true,
      interpolate: false,
      text: ({ agent }) => {
        if (agent === undefined) return ''
        const own = beside.get(agent.session)
        const failed = (starts: Beside): string[] => [...starts].flatMap(([partner, why]) => why === undefined
          ? []
          : [`Agent ${JSON.stringify(partner)} was to be started with the same task, and could not be: ${why}`])
        // The runtime names a child of the root agent by the child's own name.
        const startedOf = (starts: Beside): string[] => [...starts].flatMap(([partner, why]) => why === undefined ? [partner] : [])
        if (own !== undefined) return besideNote(startedOf(own), undefined, failed(own))
        const { header } = agent.session
        // An agent nobody hired reads of the others from its first request on, which is assembled before they start.
        if (header.origin !== 'subagent') return serves(agent) ? besideNote(resolved.partners, undefined, []) : ''
        // Sibling names are unique, so the name alone tells one of these agents from an agent the first one hired.
        const first = header.parentSession === undefined ? undefined : ctx.agents.get(header.parentSession)
        const starts = first === undefined ? undefined : beside.get(first.session)
        if (starts === undefined) return ''
        const { self } = ctx.subagents.namesOf(agent)
        const names = startedOf(starts)
        if (!names.includes(self)) return ''
        return besideNote([ROOT_AGENT_NAME, ...names.filter(name => name !== self)], ROOT_AGENT_NAME, [])
      },
    })
  }

  const { clone } = resolved
  if (clone !== undefined) {
    const cloneTool = defineTool({
      name: clone.toolName,
      description: 'Start a copy of yourself and give it one task. The copy begins with your whole conversation up to this message, so it knows everything you have read, been told and decided: its task can be short and can refer to what you already know. '
        + 'It does that task only, on its own, and this call returns its final reply when it has finished. '
        + 'Use it for help with what you are making yourself, where the helper has to know what you know: several calls in one message run side by side, and you go on when all of them have returned. '
        + 'A part that stands on its own is not for a copy: hire for it, if you can. '
        + 'A copy sees nothing you do after this message, and you see nothing of its work but its reply and what it wrote to disk, so give each copy a task that does not need the others\' results and a place of its own to write.',
      parameters: {
        task: {
          type: 'string',
          required: true,
          description: 'The one part of your work this copy is to finish: the result it answers for, where it writes, and what belongs to you or to other copies. What your conversation already holds need not be repeated.',
        },
        name: {
          type: 'string',
          description: 'Short name other agents write to this copy by: 1 to 32 lower-case letters, digits or hyphens, starting with a letter, unique among the agents you started.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            reply: { type: 'string', required: true },
          },
        },
        render: (_args: CloneArgs, value: Cloned): ContentBlock[] => [{ type: 'text', text: `Your copy ${JSON.stringify(value.name)} finished. Its reply:\n\n${value.reply}` }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec): Promise<Cloned> {
        const original = exec.agent
        if (original === undefined) {
          throw new ToolContextUnavailableError(`${clone.toolName} requires a calling agent (exec.agent was undefined)`)
        }
        const task = args.task.trim()
        if (task.length === 0) throw new ToolArgsError(['task must be a non-empty string'])
        const provider = ctx.subagents.getProvider(clone.subagentProvider)
        if (provider === undefined) {
          throw new HireError(`subagent provider "${clone.subagentProvider}" is not registered`, 'HIRE_PROVIDER_UNAVAILABLE')
        }
        if (!provider.inheritsParentContext) {
          throw new HireError(`subagent provider "${clone.subagentProvider}" starts fresh agents; a copy needs one that passes its parent's conversation on`, 'HIRE_PROVIDER_UNSUPPORTED')
        }
        const maxDepth = ctx.subagents.resolveMaxDepth()
        const activation = await startWhenSlotFree({ label: 'Your copy', signal: exec.signal }, () => ctx.subagents.startActivation({
          provider: clone.subagentProvider,
          label: hireLabel('copy', task),
          ...args.name === undefined ? {} : { name: args.name },
          delivery: 'caller',
          signal: exec.signal,
          prompt: [{ type: 'text', text: clonePrompt(task) }],
          parent: original,
          ...maxDepth === undefined ? {} : { maxDepth },
        }))
        // A started copy no longer follows the start signal: the caller's cancellation ends the wait here
        // and the disposal below stops the copy.
        try {
          const result = await orAborted(activation.result, exec.signal)
          const reply = result.output.map(block => block.type === 'text' ? block.text : '').join('').trim()
          if (result.stopReason !== 'completed') {
            throw new HireError(
              `Your copy ${JSON.stringify(activation.name)} ended without finishing its task (${result.stopReason}${result.diagnostic === undefined ? '' : `: ${result.diagnostic}`}). What it wrote to disk is still there; look at it before you give the task out again.${reply.length === 0 ? '' : `\n\nIts last words:\n${bound(reply, resolved.maxResultChars)}`}`,
              'HIRE_CLONE_UNFINISHED',
            )
          }
          return {
            name: activation.name,
            reply: reply.length === 0 ? 'It gave no reply. Look at what it wrote to disk.' : bound(reply, resolved.maxResultChars),
          }
        } finally {
          await activation.dispose()
        }
      },
      presentCall: presentClone,
      presentResult,
    })
    registered.set(cloneTool.name, cloneTool)
    ctx.tools.register(cloneTool)
  }

  if (resolved.withholdReview) ctx.tools.restrict({ deny: [resolved.reviewToolName, resolved.handInToolName] })

  const review = resolved.review
  if (review === undefined) return

  /** Start one fresh critic, wait for it, and release it. Returns its verdict, or the reason it gave none. */
  const runCritic = async (parent: Agent, request: ChildStart, prompt: string): Promise<Verdict | string> => {
    const maxDepth = ctx.subagents.resolveMaxDepth()
    const activation = await startWhenSlotFree(request, () => ctx.subagents.startActivation({
      provider: resolved.subagentProvider,
      label: request.label,
      delivery: 'caller',
      signal: request.signal,
      prompt: [{ type: 'text', text: prompt }],
      parent,
      outputSchema: verdictSchema(review.pictures?.keep),
      agentPreset: review.agentPreset,
      ...review.route === undefined ? {} : { agentOptions: review.route },
      ...maxDepth === undefined ? {} : { maxDepth },
    }))
    // A started critic no longer follows the start signal: the caller's cancellation ends the wait here
    // and the disposal below stops the critic.
    try {
      const result = await orAborted(activation.result, request.signal)
      if (result.stopReason !== 'completed' || result.structured === undefined) {
        return `${request.label} ended without a verdict (${result.stopReason}${result.diagnostic === undefined ? '' : `: ${result.diagnostic}`}).`
      }
      return readVerdict(result.structured) ?? `${request.label} returned a verdict outside the report format.`
    } finally {
      await activation.dispose()
    }
  }

  /** What the user said after seeing the result, as the deployment's file holds it now; undefined when it holds nothing. */
  const userSaid = async (): Promise<string | undefined> => {
    if (review.userNotes === undefined) return undefined
    let text: string
    try {
      text = await readFile(review.userNotes, 'utf8')
    } catch {
      // The file does not exist until the user's words on a result have been written to it.
      return undefined
    }
    const trimmed = text.trim()
    return trimmed.length === 0 ? undefined : trimmed
  }

  /** How many judgements of each hirer's whole result there were, and the newest picture folder of them. */
  const wholeShown = new WeakMap<Agent, { count: number; newest: PictureFolder | undefined }>()
  /** How many critics have given a verdict on each agent's own work; a review's picture folder carries that number. */
  const ownReviews = new WeakMap<Agent, number>()

  /** The picture folder of the next review of `agent`'s own work, under the agent's name. */
  const ownPlace = (agent: Agent, self: string, reached: boolean): string => {
    const count = (ownReviews.get(agent) ?? 0) + 1
    ownReviews.set(agent, count)
    return `${self}/${count}-${reached ? 'reached' : 'open'}`
  }

  /**
   * Keep the pictures a critic named with its verdict in the folder `place` under the deployment's picture
   * folder. A copy that fails is logged and leaves the verdict as it is.
   * @returns the folder and what each kept picture shows; undefined when none was kept.
   */
  const keepPictures = async (place: string, verdict: Verdict): Promise<PictureFolder | undefined> => {
    const keeping = review.pictures
    if (keeping === undefined || verdict.pictures.length === 0) return undefined
    const dir = join(keeping.dir, ...place.split('/').map(part => part.replaceAll(/[^a-z0-9-]/gi, '_')))
    try {
      const { keep, maxBytes } = keeping
      const stored = await storePictures({ from: process.cwd(), to: dir, pictures: verdict.pictures, keep, maxBytes })
      return stored.kept.length === 0 ? undefined : { dir, pictures: stored.kept }
    } catch (error: unknown) {
      ctx.logger.warn(`tool-hire: the pictures of a review could not be kept in ${dir}: ${thrownText(error)}`)
      return undefined
    }
  }

  /**
   * Send one message from `sender` to the agent that `to` yields. Returns undefined when it was accepted, otherwise
   * why it was not.
   */
  const tell = async (sender: Agent, to: () => Agent['id'] | Promise<Agent['id']>, text: string, signal: AbortSignal): Promise<string | undefined> => {
    const content: ContentBlock[] = [{ type: 'text', text }]
    try {
      await ctx.subagents.sendMessage(sender, await to(), content, { signal })
      return undefined
    } catch (error: unknown) {
      if (signal.aborted) throw error
      return thrownText(error)
    }
  }

  /** Send one message from the worker to its hirer. Returns undefined when it was accepted, otherwise why it was not. */
  const tellHirer = (worker: Agent, hirer: string, text: string, signal: AbortSignal): Promise<string | undefined> =>
    tell(worker, () => ctx.subagents.resolveName(worker, hirer, signal), text, signal)

  /** The last lines of a hand-in result: whether the hirer has the message, or how the worker passes it on. */
  const hirerLine = (hirer: string, undelivered: string | undefined, delivered: string): string => undelivered === undefined
    ? delivered
    : `The message to the agent that hired you (${JSON.stringify(hirer)}) could not be delivered: ${undelivered} Send it this result yourself with send_message.`

  /** Run one judgement. Where it fails and `signal` has not cancelled it, the outcome says why there is no verdict. */
  const orNotJudged = async (signal: AbortSignal, judge: () => Promise<Whole>): Promise<Whole> => {
    try {
      return await judge()
    } catch (error: unknown) {
      if (signal.aborted) throw error
      return judged(notJudged(thrownText(error)))
    }
  }

  /** The names of the agents `hirer` hired that are still at work, without those whose Sessions `followed` holds. */
  const atWorkUnder = (hirer: Agent, followed: ReadonlySet<Agent['id']>): string[] =>
    [...ctx.bail('hire/busy', hirer.id) ?? []].flatMap(([child, name]) => followed.has(child) ? [] : [name])

  /**
   * Judge the whole result `lead` answers for, on one `cause`. One judgement runs at a time for one hirer: a cause
   * that comes while one runs waits for it to end, and the first that waited then starts one judgement for all
   * that wait, as a critic of its own `worker`. Returns what that judgement came to.
   */
  const judgeQueued = async (worker: Agent, lead: Agent, hirer: string, cause: Cause, signal: AbortSignal): Promise<Whole> => {
    const state: Judging = judging.get(lead) ?? { waiting: new Map(), flight: undefined }
    judging.set(lead, state)
    const place = {}
    state.waiting.set(place, cause)
    try {
      for (let under = state.flight; under !== undefined; under = state.flight) {
        if (under.covers.has(place)) return await orAborted(under.outcome, signal)
        await orAborted(under.ended, signal)
      }
      // No await between the check above and the assignment below: one waiting cause starts the judgement.
      const outcome = judgeWhole(worker, lead, hirer, [...state.waiting.values()], signal)
      const ended = (): void => { state.flight = undefined }
      state.flight = { covers: new Set(state.waiting.keys()), outcome, ended: outcome.then(ended, ended) }
      state.waiting.clear()
      return await outcome
    } finally {
      state.waiting.delete(place)
    }
  }

  /**
   * End the goal that `lead` was hired for, on a critic's verdict that its whole result reaches that goal. The
   * agent that hired `lead` is told in `lead`'s name. Then `lead` and every agent under it except `worker` are
   * stopped, the goal is recorded, and the agent for the next goal starts. Then the result above is judged in
   * turn, and the agent that hired `lead` reads what followed in a message from `worker`, unless that judgement
   * ended its own goal too. Once the first message is accepted, `signal` cancels none of this.
   * @returns The outcome when the goal ended. Undefined when `lead` holds no goal of a list that is still open, or
   * cannot be stopped by the instance that started it: `lead` then reads the verdict and hands in itself. One
   * sentence for `lead` when the agent that hired it could not be told, which leaves the goal open as well.
   */
  const endGoal = async (
    worker: Agent,
    lead: Agent,
    hirer: string,
    verdict: Verdict,
    signal: AbortSignal,
  ): Promise<Whole | string | undefined> => {
    const { header } = lead.session
    const aboveId = header.origin === 'subagent' ? header.parentSession : undefined
    const above = aboveId === undefined ? undefined : ctx.agents.get(aboveId)
    const work = above === undefined ? undefined : ctx.bail('hire/goal', above, lead.id)
    const aboveName = ctx.subagents.namesOf(lead).parent
    // A goal counts once: its own agent's accepted hand-in has not recorded it yet.
    const open = work !== undefined && work.step.list.reached.length === work.step.index
    if (above === undefined || aboveName === undefined || work?.stop === undefined || !open) return undefined
    const { step, stop } = work
    const untold = await tell(lead, () => above.id, goalEndedMessage(resolved, hirer, step, verdict), signal)
    if (untold !== undefined) {
      return `The agent that hired you could not be told that this critic finds your goal reached, so your work was not ended for you: ${untold}`
    }
    const notes: string[] = []
    try {
      await stop(worker.id)
    } catch (error: unknown) {
      notes.push(`Not every agent under ${JSON.stringify(hirer)} could be stopped: ${thrownTexts(error).join(' ')}`)
    }
    const text = endedAccount(hirer, verdict)
    const list = await work.reached(hirer, text, committed)
    const ended: Cause = { kind: 'accepted', work: { worker: hirer, text }, from: lead.id }
    const upper = await orNotJudged(committed, () => judgeQueued(worker, above, aboveName, ended, committed))
    if (upper.kind === 'ended') return { kind: 'ended', notes: [...notes, ...upper.notes] }
    const parts = [...list === undefined ? [] : [list], ...notes, upper.text]
    const unsent = await tell(worker, () => above.id, afterEndMessage(resolved, hirer, parts), committed)
    return {
      kind: 'ended',
      notes: unsent === undefined ? notes : [...notes, `The agent above it (${JSON.stringify(aboveName)}) could not be told what followed: ${unsent}`],
    }
  }

  /**
   * Run one judgement of the whole result `lead` answers for, on the `causes`, as a critic of `parent`. A verdict
   * of "reached" ends the goal `lead` itself was hired for where `endGoal` does so, when every cause is accepted
   * work and no other agent `lead` hired is still at work: a judgement `lead` asked for itself ends nothing, and
   * agents still at work may change the result. Otherwise the outcome carries the paragraph `lead` reads, in the
   * message about each piece of that work and as the result of its own request: the verdict, or why there is none.
   */
  const judgeWhole = async (
    parent: Agent,
    lead: Agent,
    hirer: string,
    causes: readonly Cause[],
    signal: AbortSignal,
  ): Promise<Whole> => {
    const own = readOwnTask(lead)
    if (own === undefined) return judged(notJudged('your task could not be read from your conversation.'))
    const earlier = readReadings(lead)
    const accepted = causes.flatMap(cause => cause.kind === 'accepted' ? [cause.work] : [])
    const asked = causes.flatMap(cause => cause.kind === 'asked' ? [cause.look] : []).at(0)
    const followed = new Set(causes.flatMap(cause => cause.kind === 'accepted' ? [cause.from] : []))
    const working = atWorkUnder(lead, followed)
    const label = `judgement of the whole result of ${hirer}`
    const shown = wholeShown.get(lead)
    const prompt = teamPrompt(resolved, hirer, own, accepted, asked, working, earlier, await userSaid(), shown?.newest)
    const verdict = await runCritic(parent, { label, signal }, prompt)
    if (typeof verdict === 'string') return judged(notJudged(verdict))
    const count = (shown?.count ?? 0) + 1
    const kept = await keepPictures(`${hirer}/whole-${count}-${verdict.reached ? 'reached' : 'open'}`, verdict)
    wholeShown.set(lead, { count, newest: kept ?? shown?.newest })
    const ends = verdict.reached && asked === undefined && atWorkUnder(lead, followed).length === 0
    const end = ends ? await endGoal(parent, lead, hirer, verdict, signal) : undefined
    if (typeof end === 'object') return end
    const workers = accepted.map(({ worker }) => worker)
    let after: string | undefined
    if (accepted.length > 0) after = workers.map(worker => JSON.stringify(worker)).join(', ')
    else if (asked?.ended === true) after = AFTER_END
    const handsIn = lead.session.header.origin === 'subagent' && ctx.tools.get(resolved.handInToolName, lead) !== undefined
    return judged(teamJudgement(verdict, [
      ...accepted.length < 2 ? [] : [
        `This one judgement follows the work of ${accepted.length} agents you hired, accepted while an earlier judgement of your whole result was still under way: ${quotedNames(workers)}. The message about each carries it.`,
      ],
      ...working.length === 0 ? [] : [
        `Agents you hired were still at work as that critic judged, and may have changed the result since: ${quotedNames(working)}.`,
      ],
      ...earlier.length === 0 ? [] : [
        `Judgements of your whole result so far, oldest first: ${series([...earlier, { after, reached: verdict.reached }])}.`,
      ],
      ...end === undefined ? [] : [end],
    ], handsIn ? resolved.handInToolName : undefined), verdict.reached)
  }

  /**
   * Judge the hirer's own whole result after one accepted hand-in. Returns what the judgement came to; where there
   * is no verdict, the outcome says why.
   */
  const judgeTeam = (worker: Agent, self: string, hirer: string, hand: HandIn, signal: AbortSignal): Promise<Whole> =>
    orNotJudged(signal, async () => {
      const lead = ctx.agents.get(await ctx.subagents.resolveName(worker, hirer, signal))
      if (lead === undefined) return judged(notJudged('your task could not be read from your conversation.'))
      return judgeQueued(worker, lead, hirer, { kind: 'accepted', work: { worker: self, text: account(hand) }, from: worker.id }, signal)
    })

  const handIn = async (worker: Agent, hand: HandIn, signal: AbortSignal): Promise<HandInResult> => {
    const names = ctx.subagents.namesOf(worker)
    const hirer = names.parent
    if (hirer === undefined) {
      throw new HireError(`${resolved.handInToolName} is for hired agents: the root agent has nobody to hand in to`, 'HIRE_NO_HIRER')
    }
    const brief = readBrief(worker)
    if (brief === undefined) {
      throw new HireError(`${resolved.handInToolName} found no task from the agent that hired you in your conversation, so a critic has nothing to judge your work against. Report to that agent (${JSON.stringify(hirer)}) with send_message instead.`, 'HIRE_NO_TASK')
    }
    const closed = closedAt.get(worker)
    if (review.renewRounds && closed !== undefined && brief.later.length > closed) {
      // The hirer wrote after the last hand-in was closed: that is new work, with rounds of its own.
      reviewed.delete(worker)
      closedAt.delete(worker)
    }
    const past = reviewed.get(worker) ?? []
    const used = roundsOf(past)
    if (used >= review.maxRounds) {
      return {
        status: 'no-rounds-left',
        round: used,
        hirerNotified: false,
        report: `You have used all ${review.maxRounds} of your review rounds, so this hand-in was not reviewed and nothing was sent. Tell the agent that hired you (${JSON.stringify(hirer)}) with send_message what changed since your last review, then end your turn.`,
      }
    }
    requireProvider(ctx, resolved, { route: review.route !== undefined, outputSchema: true })
    const lead = ctx.agents.get(brief.hirer)
    const work = lead === undefined ? undefined : ctx.bail('hire/goal', lead, worker.id)
    const step = work?.step
    const round = used + 1
    const prompt = criticPrompt(resolved, review, names.self, brief, hand, past, await userSaid())
    const label = `review of ${names.self}, round ${round}`
    let outcome = await runCritic(worker, { label, signal }, prompt)
    if (typeof outcome === 'string') {
      const second = await runCritic(worker, { label: `${label}, second critic`, signal }, prompt)
      if (typeof second === 'string') {
        const reasons = `${outcome}\n${second}`
        const waits = step === undefined ? undefined : listWaits(step, true)
        const undelivered = await tellHirer(worker, hirer, unreviewedMessage(resolved, names.self, hand, reasons, waits), signal)
        return {
          status: 'unreviewed',
          round: used,
          hirerNotified: undelivered === undefined,
          report: bound([
            `Your work was not reviewed: no critic produced a verdict.\n${reasons}`,
            hirerLine(hirer, undelivered, 'The agent that hired you has received your hand-in, marked as not reviewed. This did not use one of your review rounds. End your turn now with one line; it decides what happens next.'),
          ].join('\n\n'), resolved.maxResultChars),
        }
      }
      outcome = second
    }
    const verdict = outcome
    const pictures = await keepPictures(ownPlace(worker, names.self, verdict.reached), verdict)
    reviewed.set(worker, [...past, { verdict, early: false, pictures }])
    const accepted = verdict.reached
    if (!accepted && round < review.maxRounds) {
      const undelivered = verdict.blockers.length === 0
        ? undefined
        : await tellHirer(worker, hirer, blockersMessage(resolved, names.self, round, verdict), signal)
      return {
        status: 'fix',
        round,
        hirerNotified: verdict.blockers.length > 0 && undelivered === undefined,
        report: bound([
          `Review round ${round} of ${review.maxRounds}: the critic finds that your work does not reach the goal of your task yet.`,
          pointLines('the critic', verdict),
          `Make these changes, most important first, then call ${resolved.handInToolName} again:\n${bullets(verdict.fixes)}`,
          ...verdict.blockers.length === 0 ? [] : [
            `The critic also says these parts of your task keep the result from being better. They are not yours to change: follow your task as it stands unless the agent that hired you changes it.\n${bullets(verdict.blockers)}`,
            hirerLine(hirer, undelivered, 'The agent that hired you has been told.'),
          ],
          `What the critic judged from:\n${bullets(verdict.evidence)}`,
        ].join('\n\n'), resolved.maxResultChars),
      }
    }
    closedAt.set(worker, brief.later.length)
    const list = work === undefined
      ? undefined
      : accepted ? await work.reached(names.self, account(hand), signal) : listWaits(work.step, review.renewRounds)
    const team = accepted && review.judgeTeam ? await judgeTeam(worker, names.self, hirer, hand, signal) : undefined
    const reviewedAs = [
      accepted
        ? `Review round ${round} of ${review.maxRounds}: the critic finds that your work reaches the goal of your task.`
        : `Review round ${round} of ${review.maxRounds}: the critic finds that your work does not reach the goal of your task, and you have no review rounds left.`,
      pointLines('the critic', verdict),
      ...verdict.fixes.length === 0 ? [] : [`What the critic still sees wrong:\n${bullets(verdict.fixes)}`],
    ]
    if (team?.kind === 'ended') {
      return {
        status: 'accepted',
        round,
        hirerNotified: false,
        report: bound([
          ...reviewedAs,
          `A second critic then judged the whole result of the agent that hired you (${JSON.stringify(hirer)}) and found the goal that agent worked on reached. The work on that goal has ended with the result as it stands: that agent and every other agent under it, any you hired included, have been stopped. End your turn now with one line. Do not report or hand in again, and send that agent no message: a message would start it again.`,
          ...team.notes,
        ].join('\n\n'), resolved.maxResultChars),
      }
    }
    const closing = closingMessage(resolved, review, names.self, hand, round, verdict, team?.text, list)
    const undelivered = await tellHirer(worker, hirer, closing, signal)
    return {
      status: accepted ? 'accepted' : 'not-reached',
      round,
      hirerNotified: undelivered === undefined,
      report: bound([
        ...reviewedAs,
        hirerLine(hirer, undelivered, [
          accepted
            ? 'The agent that hired you has received your hand-in with the critic\'s verdict. End your turn now with one line; do not report again.'
            : 'The agent that hired you has received your hand-in with the critic\'s verdict and decides what happens next. End your turn now with one line; do not report again.',
          ...review.renewRounds ? [`If it sends you more work, do that work and call ${resolved.handInToolName} again.`] : [],
        ].join(' ')),
      ].join('\n\n'), resolved.maxResultChars),
    }
  }

  /**
   * Have a critic look at what `caller` answers for, as it stands. For an agent that hired, that is its whole
   * result, judged in turn with the judgements that follow accepted hand-ins. For any other agent it is its own
   * work: the verdict is kept for the critics of its later hand-ins and uses no review round. Nobody else is told.
   */
  const look = async (caller: Agent, asked: Look, signal: AbortSignal): Promise<Looked> => {
    requireProvider(ctx, resolved, { route: review.route !== undefined, outputSchema: true })
    const { self } = ctx.subagents.namesOf(caller)
    if (ctx.bail('hire/busy', caller.id) !== undefined) {
      const whole = await orNotJudged(signal, () => judgeQueued(caller, caller, self, { kind: 'asked', look: asked }, signal))
      /* v8 ignore next -- a judgement its hirer asked for ends no goal, so its outcome is the hirer's paragraph. */
      if (whole.kind === 'ended') return { report: whole.notes.join(' '), reached: true }
      return { report: bound(whole.text, resolved.maxResultChars), reached: whole.reached }
    }
    const brief = readOwnTask(caller)
    if (brief === undefined) {
      throw new HireError(`${resolved.reviewToolName} found no task in your conversation, so a critic has nothing to judge your work against.`, 'HIRE_NO_TASK')
    }
    const past = reviewed.get(caller) ?? []
    const prompt = lookPrompt(resolved, self, brief, asked, past, await userSaid())
    const outcome = await runCritic(caller, { label: `look at the work of ${self}`, signal }, prompt)
    if (typeof outcome === 'string') return { report: `Your work was not looked at: no critic produced a verdict.\n${outcome}`, reached: undefined }
    const pictures = await keepPictures(ownPlace(caller, self, outcome.reached), outcome)
    reviewed.set(caller, [...past, { verdict: outcome, early: true, pictures }])
    const handsIn = review.handIn && ctx.subagents.namesOf(caller).parent !== undefined
    return {
      reached: outcome.reached,
      report: bound([
        `A critic looked at your work as it stands: it ${outcome.reached ? 'reaches the goal of your task' : 'does not reach the goal of your task yet'}.`,
        pointLines('the critic', outcome),
        ...outcome.fixes.length === 0 ? [] : [`${outcome.reached ? 'What the critic still sees wrong' : 'What the critic asks you to change, most important first'}:\n${bullets(outcome.fixes)}`],
        ...outcome.blockers.length === 0 ? [] : [`The critic also says these parts of your task keep the result from being better. They are not yours to change: put them to whoever gave you the task.\n${bullets(outcome.blockers)}`],
        `What the critic judged from:\n${bullets(outcome.evidence)}`,
        handsIn
          ? `Nobody else was told, and none of your review rounds was used. Hand the work in with ${resolved.handInToolName} when it is done.`
          : 'Nobody else was told.',
      ].join('\n\n'), resolved.maxResultChars),
    }
  }

  /** Run one review of `agent`'s work; a second one asked for while it runs is refused. */
  const oneAtATime = async <T>(agent: Agent, run: () => Promise<T>): Promise<T> => {
    if (reviewing.has(agent)) {
      throw new HireError('A review of your work is still running. Wait for its result before you ask for another.', 'HIRE_REVIEW_RUNNING')
    }
    reviewing.add(agent)
    try {
      return await run()
    } finally {
      reviewing.delete(agent)
    }
  }

  const reviewTool = defineTool({
    name: resolved.reviewToolName,
    description: 'Have a critic look at your result as it stands, at any point of your work and as often as you need. '
      + 'The critic writes down, from your task, the points a result must have for your goal to be reached, looks at the result itself, and tells you what it found on each point and what to change. '
      + 'When you hired agents, it judges the whole result you answer for, theirs included. '
      + 'Nothing is closed and nobody else is told: you go on working with what it found. A fault found while little is built on it is the easiest to mend, and agents that build on a part depend on it being sound. '
      + 'The critic is given your task word for word, so you do not repeat it. '
      + 'The call returns when the critic has finished, which can take a few minutes.',
    parameters: {
      summary: {
        type: 'string',
        required: true,
        description: 'What exists so far and what is still open, in a few sentences.',
      },
      evidence: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'Where the critic can see the result: addresses to open, paths of files, and paths of screenshots you took.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    isConcurrencySafe: () => false,
    execute(args, exec) {
      const caller = exec.agent
      if (caller === undefined) {
        throw new ToolContextUnavailableError(`${resolved.reviewToolName} requires a calling agent (exec.agent was undefined)`)
      }
      const summary = args.summary.trim()
      if (summary.length === 0) throw new ToolArgsError(['summary must be a non-empty string'])
      return oneAtATime(caller, async () => ({ report: (await look(caller, { summary, evidence: args.evidence }, exec.signal)).report }))
    },
    presentCall: presentReview,
    presentResult,
  })
  registered.set(reviewTool.name, reviewTool)
  ctx.tools.register(reviewTool)

  if (review.atEnd > 0) {
    /**
     * For each agent nobody hired: how many later messages of its user it held when a judgement last kept it at
     * work, and how many judgements have kept it at work since its user last wrote.
     */
    const kept = new WeakMap<Agent, { readonly asked: number; readonly times: number }>()
    // The turn end of an agent nobody hired is where its work ends for its user, and nobody reviews it before that.
    ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
      if (agent.session.header.origin === 'subagent' || !serves(agent) || reviewing.has(agent)) return
      const own = readOwnTask(agent)
      if (own === undefined || ctx.subagents.capacityOf(agent).running > 0) return
      const asked = own.later.length
      const before = kept.get(agent)
      const times = before?.asked === asked ? before.times : 0
      if (times >= review.atEnd) return
      let looked: Looked
      try {
        looked = await oneAtATime(agent, () => look(agent, { summary: closingWords(agent), evidence: [], ended: true }, signal))
      } catch (error: unknown) {
        if (signal.aborted) throw error
        ctx.logger.warn(`tool-hire: the result of ${ctx.subagents.namesOf(agent).self} was not judged at the end of its turn: ${thrownText(error)}`)
        return
      }
      if (looked.reached === undefined) {
        ctx.logger.warn(`tool-hire: no critic gave a verdict on the result of ${ctx.subagents.namesOf(agent).self} at the end of its turn`)
        return
      }
      if (looked.reached) return
      kept.set(agent, { asked, times: times + 1 })
      agent.steer(createUserMessage({
        content: [{ type: 'text', text: `${AT_END_LEAD}\n\n${looked.report}` }],
        source: { kind: 'hire-end', form: 'notice', summary: 'result judged not reached at the end of a turn' },
      }))
    })
  }
  if (!review.handIn) return

  const handInTool = defineTool({
    name: resolved.handInToolName,
    description: 'Hand in your work for review. A critic writes down, from your task, the points a result must have for your goal to be reached, then looks at your result and judges each point. '
      + 'While a point is not reached you get the critic\'s fixes back: make them and hand in again. Work gets better in these rounds, so a hand-in that comes back is the normal course and not a failure. '
      + `You have ${review.maxRounds} review round${review.maxRounds === 1 ? '' : 's'} in all. `
      + 'The critic is given your task and every later message from the agent that hired you, word for word, so you do not repeat them. '
      + 'When the goal is reached, or after your last round, the agent that hired you receives your hand-in together with the critic\'s verdict, so you do not report to it separately. '
      + 'The call returns when the critic has finished, which can take a few minutes.',
    parameters: {
      summary: {
        type: 'string',
        required: true,
        description: 'What you did and what is still open, in a few sentences.',
      },
      files: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'Paths of the files you created or changed.',
      },
      evidence: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'Where the critic can see the result: addresses to open and paths of screenshots you took.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true },
          round: { type: 'integer', required: true },
          hirerNotified: { type: 'boolean', required: true },
          report: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.report }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const worker = exec.agent
      if (worker === undefined) {
        throw new ToolContextUnavailableError(`${resolved.handInToolName} requires a calling agent (exec.agent was undefined)`)
      }
      const summary = args.summary.trim()
      if (summary.length === 0) throw new ToolArgsError(['summary must be a non-empty string'])
      const result = await oneAtATime(worker, () => handIn(worker, { summary, files: args.files, evidence: args.evidence }, exec.signal))
      // The critic's fixes are new work, as a message from the hirer is.
      if (result.status === 'fix') ownCalls.delete(worker.session)
      return result
    },
    presentCall: presentHandIn,
    presentResult,
  })
  registered.set(handInTool.name, handInTool)
  ctx.tools.register(handInTool)
}
