import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mountAgentLoopTestDependencies, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ImageBlock, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime, { SubagentError } from '@deepseek-ai/dsh-subagent'
import type {
  SubagentCapabilities,
  SubagentProvider,
  SubagentResult,
  SubagentActivation,
  SubagentStopReason,
} from '@deepseek-ai/dsh-subagent'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as toolHire from '../src/index.ts'
import { storePictures } from '../src/pictures.ts'

const contexts = new Set<Context>()
afterEach(async () => {
  for (const ctx of contexts) await ctx.fiber.dispose()
  contexts.clear()
})

/** One scripted critic: its structured verdict, or how it ends without one. */
interface Step {
  structured?: unknown
  stopReason?: SubagentStopReason
  diagnostic?: string
  /** Never end: only the caller's cancellation and disposal end the wait. */
  running?: boolean
  /** End only once this settles. */
  after?: Promise<undefined>
}

let childCounter = 0

type ActivationSpec = Parameters<Context['subagents']['startActivation']>[0]

/**
 * Provider whose capabilities the plugin reads, and the script behind the test's `startActivation`: it returns
 * the scripted steps in start order and records every start. The subagent runtime itself starts nothing here,
 * because it admits a delegated caller only as a resident of a tree it built.
 */
class ScriptedProvider implements SubagentProvider {
  readonly name = 'fresh'
  readonly capabilities: SubagentCapabilities
  readonly inheritsParentContext: boolean
  readonly requests: ActivationSpec[] = []
  disposed = 0
  private next = 0

  constructor(
    private readonly steps: readonly Step[],
    options: { capabilities?: Partial<SubagentCapabilities>; inheritsParentContext?: boolean } = {},
  ) {
    this.capabilities = { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true, ...options.capabilities }
    this.inheritsParentContext = options.inheritsParentContext ?? false
  }

  start(): Promise<never> {
    return Promise.reject(new Error('these tests start children through the scripted startActivation'))
  }

  /** Stand in for the runtime's `startActivation`. */
  activate(spec: ActivationSpec): Promise<SubagentActivation> {
    this.requests.push(spec)
    const step = this.steps[this.next]
    this.next += 1
    if (step === undefined) return Promise.reject(new Error('the script has no step left'))
    const result = step.running === true
      ? new Promise<SubagentResult>(() => undefined)
      : (step.after ?? Promise.resolve()).then((): SubagentResult => ({
        output: [],
        stopReason: step.stopReason ?? 'completed',
        ...step.structured === undefined ? {} : { structured: step.structured },
        ...step.diagnostic === undefined ? {} : { diagnostic: step.diagnostic },
      }))
    childCounter += 1
    return Promise.resolve({
      childId: brandString<SessionId>(`scripted-hire-child-${childCounter}`),
      name: spec.name ?? `agent-${childCounter}`,
      result,
      dispose: () => {
        this.disposed += 1
        return Promise.resolve()
      },
    })
  }

  /** Text of the task given to the child at `index`. */
  prompt(index: number): string {
    return this.requests[index]!.prompt.map(block => block.type === 'text' ? block.text : '').join('')
  }
}

const WORKER = { id: 'worker', description: '  Builds one piece and hands it in.  ', agentPreset: 'worker', provider: 'openrouter', model: 'qwen/small' }
const MANAGER = { id: 'manager', description: 'Splits work and hires for it.', agentPreset: 'manager' }
const REVIEW = { agentPreset: 'critic', provider: 'openrouter', model: 'minimax/large', maxRounds: 3 }

const BASE: toolHire.Config = { subagentProvider: 'fresh', roles: [WORKER, MANAGER], review: REVIEW }

const LEAD = brandString<SessionId>('session-of-lead')
const TASK = 'Build the roof in game/roof.js. Done when it looks like slate.'

const HAND = {
  summary: '  Built the roof from 40 tiles.  ',
  files: ['game/roof.js'],
  evidence: ['shots/roof.png', 'http://127.0.0.1:8080/?view=roof'],
}

/** One point of a critic's list as the critic reports it. */
interface PointStep {
  goal: string
  found: string
  reached: boolean
}

/** The single point a verdict carries when a test names none. */
function onePoint(reached: boolean): PointStep {
  return { goal: 'The work does what its task asks for.', found: reached ? 'It does.' : 'It does not yet.', reached }
}

/** The paragraph a message carries for `onePoint`, as `who` judged it. */
function onePointLines(who: string, reached: boolean): string {
  return `The points ${who} judged by, and what it found on each:\n- ${reached ? 'Reached' : 'Not reached'}: The work does what its task asks for.\n  Found: ${reached ? 'It does.' : 'It does not yet.'}`
}

/** A verdict with the points a test names. */
function judged(points: PointStep[], fixes: string[] = [], blockers: string[] = [], evidence: string[] = []): Step {
  return { structured: { points, fixes, blockers, evidence } }
}

/** A verdict with one point, reached or not. */
function verdict(reached: boolean, fixes: string[] = [], blockers: string[] = [], evidence: string[] = []): Step {
  return judged([onePoint(reached)], fixes, blockers, evidence)
}

/** How a critic without earlier points arrives at its own, as every first prompt states it. */
const POINTS_NEW = 'Before you open anything of the result, write out in your reply what you will judge it by: your points. A point is one thing a result must have for the goal of the task to be reached, stated so that it can be checked on the result itself. Which points those are is yours to decide. Take them from the task and from what the task says the work is for, and list only what the goal cannot do without. Where the task states an objective that can be checked directly (something that must work, a number to meet, things that must exist), your points are the conditions of that objective. Where the task leaves open what a good result is (a design, a look, a piece of writing, an explanation), divide its goal into separate goals, each naming one thing that can be seen or tried on the result, until a result that has all of them would reach the goal. A task can call for both.'
/** What every critic is told about judging a point, after how it looks at the result. */
const EACH_POINT = 'For each point say what you found and whether the result has it. Judge that for the people and the use the task names: a point that holds only in the case most favourable to the result is not reached. Where the result does not have a point, say how far it is from it, with numbers where they exist.'
/** The rule that joins the points to the verdict. */
const ALL_POINTS = 'The goal is reached when every one of your points is reached, and not before.'

/** Make the next `times` child starts fail as a tree at its live-agent limit; `Infinity` keeps the tree full. */
function fullTree(ctx: Context, provider: ScriptedProvider, times: number) {
  let left = times
  return vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((request) => {
    if (left <= 0) return provider.activate(request)
    left -= 1
    return Promise.reject(new SubagentError('the tree is at its live-agent limit', 'ACTIVATION_LIMIT_REACHED'))
  })
}

/**
 * Record hiring starts without running a child: a hired agent outlives the call that started it.
 * The first `fullFor` starts fail as a tree at its live-agent limit.
 */
function recordHires(ctx: Context, fullFor = 0) {
  let left = fullFor
  return vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((spec) => {
    if (left > 0) {
      left -= 1
      return Promise.reject(new SubagentError('the tree is at its live-agent limit', 'ACTIVATION_LIMIT_REACHED'))
    }
    return Promise.resolve({
      childId: brandString<SessionId>('hired-child'),
      name: spec.name ?? 'agent-1',
      result: new Promise<SubagentResult>(() => undefined),
      dispose: () => Promise.resolve(),
    })
  })
}

/** Make the calling agent a hired member of a tree, and record what it sends its hirer. */
function asHired(ctx: Context, options: { root?: boolean; sendError?: unknown; onSend?: () => void } = {}) {
  const sent: { to: string; text: string }[] = []
  vi.spyOn(ctx.subagents, 'namesOf').mockReturnValue(options.root === true ? { self: 'lead' } : { self: 'lead/roof', parent: 'lead' })
  vi.spyOn(ctx.subagents, 'resolveName').mockImplementation((_caller, name) => Promise.resolve(brandString<SessionId>(`session-of-${name}`)))
  const send = vi.spyOn(ctx.subagents, 'sendMessage').mockImplementation((_sender, target, content) => {
    options.onSend?.()
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- one case rejects with a plain string to cover that report
    if (options.sendError !== undefined) return Promise.reject(options.sendError)
    sent.push({ to: target, text: content.map(block => block.type === 'text' ? block.text : '').join('') })
    return Promise.resolve(brandString<MessageId>('hand-in-message'))
  })
  return { sent, send }
}

/** Record one message from `sender` in the agent's session, as the subagent runtime relays it. */
function receive(agent: Agent, sender: SessionId, senderName: string, content: ContentBlock[]): void {
  agent.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: `Agent ${senderName} sent a message: ` }, ...content],
    source: { kind: 'agent-message', form: 'relay', senderSessionId: sender },
  }), { surfaceOp: 'append' })
}

let agentCounter = 0

/**
 * Mount the plugin and create the calling agent. The caller is a session that `lead` delegated to and that
 * holds `brief` as lead's messages, unless `delegated` is false.
 */
async function setup(steps: readonly Step[] = [], options: {
  base?: toolHire.Config
  config?: Partial<toolHire.Config>
  provider?: ConstructorParameters<typeof ScriptedProvider>[1] | false
  brief?: readonly string[]
  delegated?: false
} = {}) {
  const ctx = new Context()
  contexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  const provider = new ScriptedProvider(steps, options.provider === false ? {} : options.provider)
  if (options.provider !== false) ctx.subagents.registerProvider(provider)
  vi.spyOn(ctx.subagents, 'startActivation').mockImplementation(spec => provider.activate(spec))
  const fiber = await ctx.plugin(toolHire, Object.assign({}, options.base ?? BASE, options.config))
  agentCounter += 1
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>(`hire-caller-${agentCounter}`),
    ...options.delegated === false ? {} : { meta: { parentSession: LEAD, origin: 'subagent' as const } },
  })
  for (const message of options.brief ?? [TASK]) receive(agent, LEAD, 'lead', [{ type: 'text', text: message }])
  return { ctx, provider, agent, fiber }
}

const idleSignal = new AbortController().signal

function execute(
  ctx: Context,
  name: string,
  args: unknown,
  extra: { agent?: Agent; signal?: AbortSignal } = {},
): Promise<ToolExecutionResult> {
  return executeToolFixture(ctx, {
    signal: extra.signal ?? idleSignal,
    callId: brandString<ToolCallId>('hire-call'),
    name,
    arguments: args,
    ...extra.agent === undefined ? {} : { agent: extra.agent },
  })
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

describe('dsh-tool-hire: hiring', () => {
  it('starts an agent in the chosen role with its preset and model, and returns its name without waiting', async () => {
    const { ctx, agent } = await setup()
    const starts = recordHires(ctx)

    const result = await execute(ctx, 'hire', { role: 'worker', name: 'roof', task: '  Build the roof.\nUse slate tiles.  ' }, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the hire to succeed')
    expect(result.value).toEqual({ name: 'roof', role: 'worker' })
    expect(text(result)).toBe('hired worker roof; it is working now')
    expect(starts).toHaveBeenCalledTimes(1)
    expect(starts.mock.calls[0]![0]).toMatchObject({
      provider: 'fresh',
      label: 'worker: Build the roof.',
      name: 'roof',
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'Build the roof.\nUse slate tiles.' }],
      agentPreset: 'worker',
      agentOptions: { provider: 'openrouter', model: 'qwen/small' },
      maxDepth: ctx.subagents.resolveMaxDepth(),
    })
    // Compared by identity: a structural match would walk the whole live Agent.
    expect(starts.mock.calls[0]![0].parent).toBe(agent)
    expect('outputSchema' in starts.mock.calls[0]![0]).toBe(false)
  })

  it('lets a role without a model inherit the hirer\'s, leaves the name to the runtime and shortens a long label', async () => {
    const { ctx, agent } = await setup()
    const starts = recordHires(ctx)
    vi.spyOn(ctx.subagents, 'resolveMaxDepth').mockReturnValue(undefined)
    const long = 'y'.repeat(200)

    const result = await execute(ctx, 'hire', { role: 'manager', task: long }, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the hire to succeed')
    expect(result.value).toEqual({ name: 'agent-1', role: 'manager' })
    const spec = starts.mock.calls[0]![0]
    expect(spec.label).toBe(`manager: ${'y'.repeat(79)}…`)
    expect(spec.agentPreset).toBe('manager')
    expect('name' in spec).toBe(false)
    expect('agentOptions' in spec).toBe(false)
    expect('maxDepth' in spec).toBe(false)
  })

  it('waits for a free live-agent slot before it gives up with a plain message', async () => {
    const waiting = await setup([], { config: { slotWaitMs: 1, maxSlotWaitMs: 1000 } })
    const starts = recordHires(waiting.ctx, 2)
    const hired = await execute(waiting.ctx, 'hire', { role: 'worker', task: 'Build the roof.' }, { agent: waiting.agent })
    expect(hired.isError).toBe(false)
    expect(starts).toHaveBeenCalledTimes(3)

    const full = await setup([], { config: { slotWaitMs: 2, maxSlotWaitMs: 3 } })
    const fullStarts = fullTree(full.ctx, full.provider, Number.POSITIVE_INFINITY)
    const refused = await execute(full.ctx, 'hire', { role: 'worker', task: 'Build the roof.' }, { agent: full.agent })
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_TEAM_FULL' })
    expect(text(refused)).toContain('The worker could not start: the team is at its limit of live agents and no place became free in 3 ms. Nothing was started.')
    expect(fullStarts).toHaveBeenCalledTimes(3)
    expect(full.provider.requests).toHaveLength(0)
  })

  it('stops waiting for a slot when the caller cancels, and does not retry other start failures', async () => {
    const cancelled = await setup([], { config: { slotWaitMs: 600_000, maxSlotWaitMs: 600_000 } })
    const starts = fullTree(cancelled.ctx, cancelled.provider, Number.POSITIVE_INFINITY)
    const controller = new AbortController()
    const pending = execute(cancelled.ctx, 'hire', { role: 'worker', task: 'Build.' }, { agent: cancelled.agent, signal: controller.signal })
    await vi.waitFor(() => { expect(starts).toHaveBeenCalledTimes(1) })
    controller.abort()
    expect((await pending).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect(starts).toHaveBeenCalledTimes(1)

    const coded = await setup()
    const codedStarts = vi.spyOn(coded.ctx.subagents, 'startActivation')
      .mockRejectedValue(new SubagentError('the tree admits no new work', 'DRAINING'))
    expect((await execute(coded.ctx, 'hire', { role: 'worker', task: 'Build.' }, { agent: coded.agent })).error?.info)
      .toEqual({ name: 'SubagentError', code: 'DRAINING' })
    expect(codedStarts).toHaveBeenCalledTimes(1)

    const plain = await setup()
    vi.spyOn(plain.ctx.subagents, 'startActivation').mockRejectedValue(new TypeError('not a subagent failure'))
    expect(text(await execute(plain.ctx, 'hire', { role: 'worker', task: 'Build.' }, { agent: plain.agent }))).toContain('not a subagent failure')
  })

  it('rejects calls without a calling agent, an unknown role or an empty task before anything starts', async () => {
    const { ctx, agent } = await setup()
    const starts = recordHires(ctx)
    expect((await execute(ctx, 'hire', { role: 'worker', task: 'Build.' })).error?.info)
      .toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
    expect((await execute(ctx, 'hire', { role: 'critic', task: 'Judge.' }, { agent })).error?.info)
      .toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect((await execute(ctx, 'hire', { role: 'worker', task: '   ' }, { agent })).error?.info)
      .toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect((await execute(ctx, 'hire', { role: 'worker' }, { agent })).isError).toBe(true)
    expect(starts).not.toHaveBeenCalled()
  })

  it('rejects missing providers and providers without the features a hire uses', async () => {
    const hire = { role: 'worker', task: 'Build.' }
    const missing = await setup([], { provider: false })
    expect((await execute(missing.ctx, 'hire', hire, { agent: missing.agent })).error?.info)
      .toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNAVAILABLE' })
    const defaulted = await setup([], { base: { roles: [WORKER] } })
    expect(text(await execute(defaulted.ctx, 'hire', hire, { agent: defaulted.agent })))
      .toContain('subagent provider "spawn" is not registered')

    const unsupported: NonNullable<Parameters<typeof setup>[1]>[] = [
      { provider: { capabilities: { agentPreset: false } } },
      { provider: { capabilities: { depthLimit: false } } },
      { provider: { inheritsParentContext: true } },
      { provider: { capabilities: { agentOptions: false } } },
    ]
    for (const options of unsupported) {
      const { ctx, provider, agent } = await setup([], options)
      const result = await execute(ctx, 'hire', hire, { agent })
      expect(result.error?.info).toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNSUPPORTED' })
      expect(provider.requests).toHaveLength(0)
    }

    const inherited = await setup([], { provider: { capabilities: { agentOptions: false, outputSchema: false } } })
    recordHires(inherited.ctx)
    expect((await execute(inherited.ctx, 'hire', { role: 'manager', task: 'Plan.' }, { agent: inherited.agent })).isError).toBe(false)
  })

  it('describes every role to the hiring model and unregisters with its plugin', async () => {
    const { ctx, fiber } = await setup([], { config: { hireToolName: 'recruit', handInToolName: 'submit' } })
    const tool = ctx.tools.get('recruit')!
    expect(ctx.tools.get('hire')).toBeUndefined()
    expect(tool.description).toContain('this call returns its name without waiting for it')
    expect(tool.description).toContain('Roles:\n- worker: Builds one piece and hands it in.\n- manager: Splits work and hires for it.')
    expect(tool.presentCall!({ role: 'worker', task: 'Build it.' })).toEqual({ card: 'generic', title: 'worker', rawInput: 'Build it.' })
    expect(tool.presentResult!({ role: 'worker', task: 'Build it.' }, { content: [], isError: false })).toEqual({ card: 'generic' })
    expect(tool.isConcurrencySafe?.({ role: 'worker', task: 'Build it.' })).toBe(true)
    const submit = ctx.tools.get('submit')!
    expect(submit.description).toContain('Hand in your work for review. A critic writes down, from your task, the points a result must have for your goal to be reached, then looks at your result and judges each point. While a point is not reached you get the critic\'s fixes back: make them and hand in again. Work gets better in these rounds, so a hand-in that comes back is the normal course and not a failure. You have 3 review rounds in all.')
    expect(submit.presentCall!(HAND)).toEqual({ card: 'generic', title: 'hand-in', rawInput: HAND.summary })
    expect(submit.isConcurrencySafe?.(HAND)).toBe(false)
    await fiber.dispose()
    expect(ctx.tools.get('recruit')).toBeUndefined()
    expect(ctx.tools.get('submit')).toBeUndefined()
  })

  it('registers only the tools its configuration asks for', async () => {
    const hiring = await setup([], { base: { subagentProvider: 'fresh', roles: [MANAGER] } })
    expect(hiring.ctx.tools.get('hire')).toBeDefined()
    expect(hiring.ctx.tools.get('hand_in')).toBeUndefined()

    const handing = await setup([], { base: { subagentProvider: 'fresh', review: { ...REVIEW, maxRounds: 1 } } })
    expect(handing.ctx.tools.get('hire')).toBeUndefined()
    expect(handing.ctx.tools.get('hand_in')!.description).toContain('You have 1 review round in all.')
  })
})

describe('dsh-tool-hire: hand-in', () => {
  it('returns the critic\'s fixes to the same agent and tells the hirer once the work is accepted', async () => {
    const { ctx, provider, agent } = await setup([
      judged([
        { goal: '  The tiles have the colour of slate.  ', found: '  They are #8a93a0, far lighter than slate.  ', reached: false },
        { goal: 'The ridge is capped.', found: 'It is: one cap along the whole ridge.', reached: true },
      ], ['Darken the tiles to #3a4250.', 'Add a ridge cap.'], [], ['shots/critic-1.png']),
      judged([
        { goal: 'The tiles have the colour of slate.', found: 'They are #3a4250.', reached: true },
        { goal: 'The ridge is capped.', found: 'It is.', reached: true },
      ], ['Stagger every second row.'], [], ['shots/critic-2.png']),
    ])
    const { sent } = asHired(ctx)

    const first = await execute(ctx, 'hand_in', HAND, { agent })

    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected the hand-in to succeed')
    expect(first.value).toMatchObject({ status: 'fix', round: 1, hirerNotified: false })
    expect(text(first)).toBe([
      'Review round 1 of 3: the critic finds that your work does not reach the goal of your task yet.',
      'The points the critic judged by, and what it found on each:\n- Not reached: The tiles have the colour of slate.\n  Found: They are #8a93a0, far lighter than slate.\n- Reached: The ridge is capped.\n  Found: It is: one cap along the whole ridge.',
      'Make these changes, most important first, then call hand_in again:\n- Darken the tiles to #3a4250.\n- Add a ridge cap.',
      'What the critic judged from:\n- shots/critic-1.png',
    ].join('\n\n'))
    expect(sent).toEqual([])
    expect(provider.requests[0]).toMatchObject({
      label: 'review of lead/roof, round 1',
      agentPreset: 'critic',
      agentOptions: { provider: 'openrouter', model: 'minimax/large' },
      maxDepth: ctx.subagents.resolveMaxDepth(),
    })
    expect(provider.requests[0]!.parent).toBe(agent)
    expect(provider.requests[0]!.outputSchema?.required).toEqual(['points', 'fixes', 'blockers', 'evidence'])
    const firstPrompt = provider.prompt(0)
    expect(firstPrompt).toContain('You are the critic of work that agent "lead/roof" has handed in.')
    expect(firstPrompt).toContain(`The worker's task, word for word as it received it from the agent that hired it:\nAgent lead sent a message: ${TASK}\n\nThe worker's account`)
    expect(firstPrompt).toContain('The worker\'s account of what it did:\nBuilt the roof from 40 tiles.')
    expect(firstPrompt).toContain('Files it changed:\n- game/roof.js')
    expect(firstPrompt).toContain('Where it says the result can be seen:\n- shots/roof.png\n- http://127.0.0.1:8080/?view=roof')
    expect(firstPrompt).toContain('This is review round 1 of 3 for this worker.\n\nThis is the first review of this work.')
    expect(firstPrompt).toContain([
      'Work in this order.',
      `1. ${POINTS_NEW}`,
      `2. Then look at the result itself and judge each point from what you see, not from the worker's account. ${EACH_POINT}`,
      ALL_POINTS,
    ].join('\n'))
    expect(firstPrompt).toContain('While a point is not reached, your fixes go back to the worker, which then hands in again. Name at most five fixes, most important first: the changes that would bring the points that are not reached to reached. Each fix is one concrete change the worker can make, with numbers where they help.')
    expect(firstPrompt).toContain('list that part of the task under blockers, quote it, and say what it prevents')
    expect(firstPrompt.endsWith('Your verdict is your whole report. It is passed on to the worker and to the agent that hired it for you: send no message to anyone.')).toBe(true)

    const second = await execute(ctx, 'hand_in', { ...HAND, summary: 'Darkened the tiles and capped the ridge.' }, { agent })

    expect(second.isError).toBe(false)
    if (second.isError) throw new Error('expected the hand-in to succeed')
    expect(second.value).toMatchObject({ status: 'accepted', round: 2, hirerNotified: true })
    expect(text(second)).toBe([
      'Review round 2 of 3: the critic finds that your work reaches the goal of your task.',
      'The points the critic judged by, and what it found on each:\n- Reached: The tiles have the colour of slate.\n  Found: They are #3a4250.\n- Reached: The ridge is capped.\n  Found: It is.',
      'What the critic still sees wrong:\n- Stagger every second row.',
      'The agent that hired you has received your hand-in with the critic\'s verdict. End your turn now with one line; do not report again.',
    ].join('\n\n'))
    expect(provider.prompt(1)).toContain('Earlier reviews of this work, oldest first. Check whether the fixes asked for were made, and judge the result as it stands now, not the effort.\n\nRound 1: goal not reached.\nThe points that critic judged by, and what it found on each:\n- Not reached: The tiles have the colour of slate.\n  Found: They are #8a93a0, far lighter than slate.\n- Reached: The ridge is capped.\n  Found: It is: one cap along the whole ridge.\nFixes asked for:\n- Darken the tiles to #3a4250.\n- Add a ridge cap.')
    expect(provider.prompt(1)).toContain('1. Your points are those of the newest earlier review: judge by the same ones, so that the worker is not sent after something different each round. Change them only where they leave out something the goal cannot do without, or ask for something the task does not.\n2. Then look at the result itself')
    expect(provider.prompt(1)).not.toContain(POINTS_NEW)
    expect(sent).toEqual([{
      to: 'session-of-lead',
      text: [
        'Hand-in from "lead/roof", reviewed by a critic. The verdict is the critic\'s and does not come from the worker.',
        'Verdict: the work reaches the goal of its task, after 2 review rounds.',
        'The points the critic judged by, and what it found on each:\n- Reached: The tiles have the colour of slate.\n  Found: They are #3a4250.\n- Reached: The ridge is capped.\n  Found: It is.',
        'What the critic still sees wrong, most important first:\n- Stagger every second row.',
        'What the critic judged from:\n- shots/critic-2.png',
        'The worker\'s account of what it did:\nDarkened the tiles and capped the ridge.',
        'Files it changed:\n- game/roof.js',
        'Where it says the result can be seen:\n- shots/roof.png\n- http://127.0.0.1:8080/?view=roof',
      ].join('\n\n'),
    }])
    expect(provider.disposed).toBe(2)
  })

  it('closes as not reached after the last round and reviews nothing further', async () => {
    const { ctx, provider, agent } = await setup([verdict(false, ['Rebuild the eaves.']), verdict(false, [])], { config: { review: { ...REVIEW, maxRounds: 2 } } })
    const { sent } = asHired(ctx)

    expect((await execute(ctx, 'hand_in', { ...HAND, files: [], evidence: [] }, { agent })).isError).toBe(false)
    const last = await execute(ctx, 'hand_in', HAND, { agent })

    expect(last.isError).toBe(false)
    if (last.isError) throw new Error('expected the hand-in to succeed')
    expect(last.value).toMatchObject({ status: 'not-reached', round: 2, hirerNotified: true })
    expect(text(last)).toBe([
      'Review round 2 of 2: the critic finds that your work does not reach the goal of your task, and you have no review rounds left.',
      onePointLines('the critic', false),
      'The agent that hired you has received your hand-in with the critic\'s verdict and decides what happens next. End your turn now with one line; do not report again.',
    ].join('\n\n'))
    expect(provider.prompt(0)).toContain('Files it changed:\n(none)')
    expect(provider.prompt(1)).toContain('This is the worker\'s last round: whatever you find, your fixes go to the agent that hired it as what is still wrong.')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain([
      'Verdict: the work does not reach the goal of its task, and the worker has used all 2 of its review rounds.',
      onePointLines('the critic', false),
      'What the critic still sees wrong, most important first:\n(none)',
    ].join('\n\n'))

    const extra = await execute(ctx, 'hand_in', HAND, { agent })

    expect(extra.isError).toBe(false)
    if (extra.isError) throw new Error('expected a result without a review')
    expect(extra.value).toMatchObject({ status: 'no-rounds-left', round: 2, hirerNotified: false })
    expect(text(extra)).toContain('You have used all 2 of your review rounds, so this hand-in was not reviewed and nothing was sent.')
    expect(text(extra)).toContain('Tell the agent that hired you ("lead") with send_message')
    expect(provider.requests).toHaveLength(2)
    expect(sent).toHaveLength(1)
  })

  it('accepts on the first round with one review round in the hirer\'s message', async () => {
    const { ctx, agent } = await setup([verdict(true)])
    const { sent } = asHired(ctx)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    expect(text(result)).toBe([
      'Review round 1 of 3: the critic finds that your work reaches the goal of your task.',
      onePointLines('the critic', true),
      'The agent that hired you has received your hand-in with the critic\'s verdict. End your turn now with one line; do not report again.',
    ].join('\n\n'))
    expect(sent[0]!.text).toContain('Verdict: the work reaches the goal of its task, after 1 review round.')
  })

  it('tells the hirer at once when the critic says the task itself stands in the way', async () => {
    const flat = 'Task "use only flat colours": the roof cannot show slate texture.'
    const { ctx, agent } = await setup([verdict(false, ['Add a ridge cap.'], [flat]), verdict(true, [], [flat])])
    const { sent } = asHired(ctx)

    const first = await execute(ctx, 'hand_in', HAND, { agent })

    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected the hand-in to succeed')
    expect(first.value).toMatchObject({ status: 'fix', round: 1, hirerNotified: true })
    expect(text(first)).toContain(`They are not yours to change: follow your task as it stands unless the agent that hired you changes it.\n- ${flat}\n\nThe agent that hired you has been told.`)
    expect(sent).toEqual([{
      to: 'session-of-lead',
      text: [
        `A critic reviewed work by "lead/roof" (round 1, goal not reached yet) and says these parts of the task itself keep the result from being better. No worker can fix this; the task is yours to change:\n- ${flat}`,
        'The worker goes on with the critic\'s other fixes. To change its task, write to it with send_message.',
      ].join('\n\n'),
    }])

    await execute(ctx, 'hand_in', HAND, { agent })

    expect(sent).toHaveLength(2)
    expect(sent[1]!.text).toContain(`No worker can fix this; the task is yours to change:\n- ${flat}\n\nWhat the critic judged from:`)
  })

  it('replaces a critic that gives no usable verdict once', async () => {
    const { ctx, provider, agent } = await setup([{ stopReason: 'error', diagnostic: 'model unavailable' }, verdict(true)])
    const { sent } = asHired(ctx)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the hand-in to succeed')
    expect(result.value).toMatchObject({ status: 'accepted', round: 1 })
    expect(provider.requests.map(request => request.label)).toEqual(['review of lead/roof, round 1', 'review of lead/roof, round 1, second critic'])
    expect(provider.prompt(1)).toBe(provider.prompt(0))
    expect(sent).toHaveLength(1)
    expect(provider.disposed).toBe(2)
  })

  it('hands the work to the hirer as not reviewed when two critics give no verdict, without using a round', async () => {
    const { ctx, provider, agent } = await setup([{ stopReason: 'error', diagnostic: 'model unavailable' }, { stopReason: 'completed' }, verdict(true)])
    const { sent } = asHired(ctx)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a result without a review')
    expect(result.value).toMatchObject({ status: 'unreviewed', round: 0, hirerNotified: true })
    expect(text(result)).toBe([
      'Your work was not reviewed: no critic produced a verdict.\nreview of lead/roof, round 1 ended without a verdict (error: model unavailable).\nreview of lead/roof, round 1, second critic ended without a verdict (completed).',
      'The agent that hired you has received your hand-in, marked as not reviewed. This did not use one of your review rounds. End your turn now with one line; it decides what happens next.',
    ].join('\n\n'))
    expect(sent[0]!.text).toContain('Hand-in from "lead/roof". It has NOT been reviewed: no critic produced a verdict.\nreview of lead/roof, round 1 ended without a verdict (error: model unavailable).')
    expect(sent[0]!.text).toContain('The worker\'s account of what it did:\nBuilt the roof from 40 tiles.')

    const again = await execute(ctx, 'hand_in', HAND, { agent })
    expect(again.isError).toBe(false)
    if (again.isError) throw new Error('expected the hand-in to succeed')
    expect(again.value).toMatchObject({ status: 'accepted', round: 1 })
    expect(provider.requests.at(-1)!.label).toBe('review of lead/roof, round 1')
  })

  it('treats a verdict outside the report format as no verdict', async () => {
    const outside: unknown[] = [
      ['not an object'],
      { fixes: [], blockers: [], evidence: [] },
      { points: 'none', fixes: [], blockers: [], evidence: [] },
      // A verdict that judged nothing says nothing about the goal.
      { points: [], fixes: [], blockers: [], evidence: [] },
      { points: ['a point'], fixes: [], blockers: [], evidence: [] },
      { points: [{ goal: 7, found: '', reached: true }], fixes: [], blockers: [], evidence: [] },
      { points: [{ goal: '', found: 7, reached: true }], fixes: [], blockers: [], evidence: [] },
      { points: [onePoint(true), { goal: '', found: '', reached: 'yes' }], fixes: [], blockers: [], evidence: [] },
      { points: [onePoint(true)], fixes: 'none', blockers: [], evidence: [] },
      { points: [onePoint(true)], fixes: [], blockers: [1], evidence: [] },
      { points: [onePoint(true)], fixes: [], blockers: [] },
    ]
    for (const structured of outside) {
      const { ctx, agent } = await setup([{ structured }, { structured }])
      asHired(ctx)
      const result = await execute(ctx, 'hand_in', HAND, { agent })
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected a result without a review')
      expect(result.value).toMatchObject({ status: 'unreviewed', round: 0 })
      expect(text(result)).toContain('review of lead/roof, round 1 returned a verdict outside the report format.')
    }
  })

  it('says so in the result when the hirer cannot be reached', async () => {
    const flat = 'Task "flat colours only".'
    const closing = await setup([verdict(true)])
    asHired(closing.ctx, { sendError: new Error('the hirer has left the tree.') })
    const closed = await execute(closing.ctx, 'hand_in', HAND, { agent: closing.agent })
    expect(closed.isError).toBe(false)
    if (closed.isError) throw new Error('expected the hand-in to succeed')
    expect(closed.value).toMatchObject({ status: 'accepted', hirerNotified: false })
    expect(text(closed)).toContain('The message to the agent that hired you ("lead") could not be delivered: the hirer has left the tree. Send it this result yourself with send_message.')

    const fixing = await setup([verdict(false, ['Add a cap.'], [flat])])
    asHired(fixing.ctx, { sendError: 'no route' })
    const fix = await execute(fixing.ctx, 'hand_in', HAND, { agent: fixing.agent })
    expect(fix.isError).toBe(false)
    if (fix.isError) throw new Error('expected the hand-in to succeed')
    expect(fix.value).toMatchObject({ status: 'fix', hirerNotified: false })
    expect(text(fix)).toContain('could not be delivered: no route Send it this result yourself with send_message.')

    const lost = await setup([{ stopReason: 'error' }, { stopReason: 'error' }])
    asHired(lost.ctx, { sendError: new Error('the hirer has left the tree.') })
    const unreviewed = await execute(lost.ctx, 'hand_in', HAND, { agent: lost.agent })
    expect(unreviewed.isError).toBe(false)
    if (unreviewed.isError) throw new Error('expected a result without a review')
    expect(unreviewed.value).toMatchObject({ status: 'unreviewed', hirerNotified: false })
  })

  it('ends as aborted when the caller cancels a running review or the message to the hirer', async () => {
    const running = await setup([{ running: true }, verdict(true)])
    asHired(running.ctx)
    const controller = new AbortController()
    const pending = execute(running.ctx, 'hand_in', HAND, { agent: running.agent, signal: controller.signal })
    await vi.waitFor(() => { expect(running.provider.requests).toHaveLength(1) })

    const overlapping = await execute(running.ctx, 'hand_in', HAND, { agent: running.agent })
    expect(overlapping.error?.info).toEqual({ name: 'HireError', code: 'HIRE_REVIEW_RUNNING' })
    expect(running.provider.requests).toHaveLength(1)

    controller.abort()
    const cancelled = await pending
    expect(cancelled.error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect(running.provider.disposed).toBe(1)
    const after = await execute(running.ctx, 'hand_in', HAND, { agent: running.agent })
    expect(after.isError).toBe(false)
    if (after.isError) throw new Error('expected the hand-in to succeed')
    expect(after.value).toMatchObject({ status: 'accepted', round: 1 })

    const sending = await setup([verdict(true)])
    const sendController = new AbortController()
    asHired(sending.ctx, { sendError: new Error('delivery was cancelled'), onSend: () => { sendController.abort() } })
    const failed = await execute(sending.ctx, 'hand_in', HAND, { agent: sending.agent, signal: sendController.signal })
    expect(failed.isError).toBe(true)
    expect(text(failed)).toContain('delivery was cancelled')
  })

  it('waits for a free live-agent slot for the critic', async () => {
    const { ctx, provider, agent } = await setup([verdict(true)], { config: { slotWaitMs: 1, maxSlotWaitMs: 1000 } })
    asHired(ctx)
    const starts = fullTree(ctx, provider, 2)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    expect(starts).toHaveBeenCalledTimes(3)
    expect(provider.requests).toHaveLength(1)

    const full = await setup([], { config: { slotWaitMs: 2, maxSlotWaitMs: 3 } })
    asHired(full.ctx)
    fullTree(full.ctx, full.provider, Number.POSITIVE_INFINITY)
    const refused = await execute(full.ctx, 'hand_in', HAND, { agent: full.agent })
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_TEAM_FULL' })
    expect(text(refused)).toContain('review of lead/roof, round 1 could not start')
  })

  it('lets a critic without a model inherit the worker\'s and omits the depth cap when there is none', async () => {
    const { ctx, provider, agent } = await setup([verdict(true)], {
      provider: { capabilities: { agentOptions: false } },
      base: { subagentProvider: 'fresh', review: { agentPreset: 'critic', maxRounds: 1 } },
    })
    asHired(ctx)
    vi.spyOn(ctx.subagents, 'resolveMaxDepth').mockReturnValue(undefined)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    expect('agentOptions' in provider.requests[0]!).toBe(false)
    expect('maxDepth' in provider.requests[0]!).toBe(false)
  })

  it('rejects calls from the root, without a calling agent or with empty text before any critic starts', async () => {
    const { ctx, provider, agent } = await setup()
    asHired(ctx)
    expect((await execute(ctx, 'hand_in', HAND)).error?.info)
      .toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
    expect((await execute(ctx, 'hand_in', { ...HAND, summary: '' }, { agent })).error?.info)
      .toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect((await execute(ctx, 'hand_in', { summary: 'Built.' }, { agent })).isError).toBe(true)

    const root = await setup()
    asHired(root.ctx, { root: true })
    const refused = await execute(root.ctx, 'hand_in', HAND, { agent: root.agent })
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_NO_HIRER' })
    expect(text(refused)).toContain('hand_in is for hired agents: the root agent has nobody to hand in to')
    expect(provider.requests).toHaveLength(0)
    expect(root.provider.requests).toHaveLength(0)
  })

  it('hands the critic the task and the hirer\'s later messages as the worker\'s session holds them', async () => {
    const { ctx, provider, agent } = await setup([verdict(true)], { brief: [TASK, 'The roof may be 2 units wider.'] })
    asHired(ctx)
    agent.session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Starting on the roof.' }], source: { provider: 'test', model: 'test' } }),
    }, { surfaceOp: 'append' })
    receive(agent, brandString<SessionId>('session-of-critic'), 'lead/roof/agent-1', [{ type: 'text', text: 'Critic report: the goal is not reached yet.' }])
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'A note from the person at the keyboard.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    receive(agent, LEAD, 'lead', [
      { type: 'image', attachment: { attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('sketch'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
      { type: 'text', text: 'Use slate, not thatch.' },
    ])

    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)

    const prompt = provider.prompt(0)
    expect(prompt).toContain([
      `The worker's task, word for word as it received it from the agent that hired it:\nAgent lead sent a message: ${TASK}`,
      'Later messages from that agent to the worker, newest first. Where one changes the task, the change counts:\nAgent lead sent a message: Use slate, not thatch.',
      'Agent lead sent a message: The roof may be 2 units wider.',
      'The worker\'s account of what it did:',
    ].join('\n\n'))
    expect(prompt).not.toContain('Critic report')
    expect(prompt).not.toContain('person at the keyboard')
    expect(prompt).not.toContain('Starting on the roof')
  })

  it('refuses a hand-in when the session holds no task from a delegating agent', async () => {
    const silent = await setup([verdict(true)], { brief: [] })
    asHired(silent.ctx)
    const refused = await execute(silent.ctx, 'hand_in', HAND, { agent: silent.agent })
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_NO_TASK' })
    expect(text(refused)).toContain('hand_in found no task from the agent that hired you in your conversation, so a critic has nothing to judge your work against. Report to that agent ("lead") with send_message instead.')

    const own = await setup([verdict(true)], { delegated: false })
    asHired(own.ctx)
    expect((await execute(own.ctx, 'hand_in', HAND, { agent: own.agent })).error?.info).toEqual({ name: 'HireError', code: 'HIRE_NO_TASK' })
    expect(silent.provider.requests).toHaveLength(0)
    expect(own.provider.requests).toHaveLength(0)
  })

  it('rejects missing providers and providers without the features a review uses', async () => {
    const missing = await setup([], { provider: false })
    asHired(missing.ctx)
    expect((await execute(missing.ctx, 'hand_in', HAND, { agent: missing.agent })).error?.info)
      .toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNAVAILABLE' })

    const unsupported: NonNullable<Parameters<typeof setup>[1]>[] = [
      { provider: { capabilities: { outputSchema: false } } },
      { provider: { capabilities: { agentOptions: false } } },
      { provider: { capabilities: { agentPreset: false } } },
    ]
    for (const options of unsupported) {
      const { ctx, provider, agent } = await setup([], options)
      asHired(ctx)
      const result = await execute(ctx, 'hand_in', HAND, { agent })
      expect(result.error?.info).toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNSUPPORTED' })
      expect(provider.requests).toHaveLength(0)
    }
  })

  it('bounds what a critic is handed, the result and the message to the hirer', async () => {
    const long = 'x'.repeat(400)
    const { ctx, provider, agent } = await setup([verdict(false, [long]), verdict(true, [long])], {
      config: { maxHandoffChars: 60, maxResultChars: 120 },
      brief: [long, long],
    })
    const { sent } = asHired(ctx)

    const first = await execute(ctx, 'hand_in', { ...HAND, summary: long }, { agent })
    await execute(ctx, 'hand_in', HAND, { agent })

    expect(text(first)).toHaveLength(120)
    expect(text(first).endsWith('… [truncated]')).toBe(true)
    const cut = '\n… [truncated]'
    expect(provider.prompt(0)).toContain(`from the agent that hired it:\nAgent lead sent a message: ${'x'.repeat(60 - 'Agent lead sent a message: '.length - cut.length)}${cut}\n\n`)
    expect(provider.prompt(0)).toContain(`${'Later messages from that agent to the worker, newest first. Where one changes the task, the change counts:\n'.slice(0, 60 - cut.length)}${cut}\n\n`)
    expect(provider.prompt(0)).not.toContain(long)
    expect(provider.prompt(1)).not.toContain(long)
    expect(sent[0]!.text).toHaveLength(120)

    const tiny = await setup([verdict(true)], { config: { maxResultChars: 5 } })
    asHired(tiny.ctx)
    expect(text(await execute(tiny.ctx, 'hand_in', HAND, { agent: tiny.agent }))).toBe('\n… [t')
  })
})

const BOSS = brandString<SessionId>('session-of-director')

/**
 * Make the hirer a live agent that holds its own task: from its user, or from `boss` when it was hired itself.
 */
async function liveLead(ctx: Context, task: readonly string[], boss?: SessionId): Promise<Agent> {
  const { agent: lead } = await ctx.agents.create({
    sessionId: LEAD,
    ...boss === undefined ? {} : { meta: { parentSession: boss, origin: 'subagent' as const } },
  })
  for (const message of task) {
    if (boss !== undefined) {
      receive(lead, boss, 'director', [{ type: 'text', text: message }])
      continue
    }
    lead.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: message }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
  return lead
}

const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

describe('dsh-tool-hire: rules for every hirer', () => {
  it('limits the hired agents one caller has at work and frees a place when one ends or fails to start', async () => {
    const { ctx, agent } = await setup([], { config: { maxDirectReports: 2 } })
    const hired: PromiseWithResolvers<SubagentResult>[] = []
    let failNext = false
    vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((spec) => {
      if (failNext) {
        failNext = false
        return Promise.reject(new TypeError('the start failed'))
      }
      const end = Promise.withResolvers<SubagentResult>()
      hired.push(end)
      return Promise.resolve({
        childId: brandString<SessionId>(`hired-${hired.length}`),
        name: spec.name ?? `agent-${hired.length}`,
        result: end.promise,
        dispose: () => Promise.resolve(),
      })
    })
    const hire = (name: string) => execute(ctx, 'hire', { role: 'worker', name, task: 'Build.' }, { agent })

    // Hired together in one message: the third is counted against the first two.
    const together = await Promise.all([hire('one'), hire('two'), hire('three')])
    expect(together.map(result => result.isError)).toEqual([false, false, true])
    expect(together[2].error?.info).toEqual({ name: 'HireError', code: 'HIRE_SPAN_FULL' })
    expect(text(together[2])).toContain('You already have 2 hired agents at work, and 2 is the most one agent directs at a time. Nothing was started. Hire again when one of them has finished, or give a group of parts to one agent in a role that hires for itself.')
    expect(hired).toHaveLength(2)

    hired[0]!.resolve({ output: [], stopReason: 'completed' })
    await settle()
    expect((await hire('four')).isError).toBe(false)
    expect((await hire('five')).error?.info).toEqual({ name: 'HireError', code: 'HIRE_SPAN_FULL' })

    // A hired agent that ends in a failure frees its place too, and a start that fails never takes one.
    hired[1]!.reject(new Error('the agent failed'))
    await settle()
    failNext = true
    expect(text(await hire('six'))).toContain('the start failed')
    expect((await hire('seven')).isError).toBe(false)
    expect((await hire('eight')).error?.info).toEqual({ name: 'HireError', code: 'HIRE_SPAN_FULL' })
  })

  it('has a second critic judge the hirer\'s whole result after an accepted hand-in and tells the hirer in the same message', async () => {
    const { ctx, provider, agent } = await setup([
      judged([{ goal: 'The slate reads as slate.', found: 'It does.', reached: true }], ['Stagger every second row.'], [], ['shots/critic-1.png']),
      judged([
        { goal: 'The scene is framed as in the picture.', found: 'It is, within a few pixels.', reached: true },
        { goal: 'The light is that of evening.', found: 'It is flat: no long shadows, no warm tone.', reached: false },
      ], ['The yard: add wear to the paving.', 'The sky: add haze.'], ['"one round only" leaves no time for the roof'], ['shots/whole.png']),
    ], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Make the yard scene at game/index.html. Done when it matches the picture.', 'Use the evening light.'])
    const { sent } = asHired(ctx)

    const result = await execute(ctx, 'hand_in', HAND, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the hand-in to succeed')
    expect(result.value).toMatchObject({ status: 'accepted', round: 1, hirerNotified: true })
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]).toMatchObject({
      label: 'judgement of the whole result of lead',
      delivery: 'caller',
      agentPreset: 'critic',
      agentOptions: { provider: 'openrouter', model: 'minimax/large' },
    })
    expect(provider.requests[1]!.parent).toBe(agent)
    const prompt = provider.prompt(1)
    expect(prompt).toContain('You are the judge of the whole result that agent "lead" answers for.')
    expect(prompt).toContain('The task "lead" answers for, word for word as it received it:\nMake the yard scene at game/index.html. Done when it matches the picture.')
    expect(prompt).toContain('Later messages to "lead" from the same sender, newest first. Where one changes the task, the change counts:\nUse the evening light.')
    expect(prompt).toContain('Work by "lead/roof", one of the agents it hired, has just been accepted by a critic of its own.')
    expect(prompt).toContain('The worker\'s account of what it did:\nBuilt the roof from 40 tiles.')
    expect(prompt).toContain([
      'Work in this order.',
      `1. ${POINTS_NEW}`,
      `2. Then look at the whole result itself, where the task says it can be seen, and judge each point against the whole task: not this one part, and not the effort. ${EACH_POINT}`,
      ALL_POINTS,
    ].join('\n'))
    expect(prompt).toContain('Under fixes, name the largest differences between the whole result and what the task asks for, at most five, largest first: for each one say which part of the result it concerns, what is missing or wrong there, and how far that is from what the task asks, with numbers where they exist. Name the difference, not a way to build: how the work is done is for "lead" to decide.')
    expect(prompt.endsWith('Your verdict is your whole report. It is passed on to "lead" for you: send no message to anyone.')).toBe(true)
    expect(sent).toEqual([{
      to: 'session-of-lead',
      text: [
        'Hand-in from "lead/roof", reviewed by a critic. The verdict is the critic\'s and does not come from the worker.',
        'Verdict: the work reaches the goal of its task, after 1 review round.',
        'The points the critic judged by, and what it found on each:\n- Reached: The slate reads as slate.\n  Found: It does.',
        'What the critic still sees wrong, most important first:\n- Stagger every second row.',
        'What the critic judged from:\n- shots/critic-1.png',
        'Your own whole result as it stands now, judged against your own task by a second critic: it does not reach the goal of your task yet.',
        'The points that critic judged by, and what it found on each:\n- Reached: The scene is framed as in the picture.\n  Found: It is, within a few pixels.\n- Not reached: The light is that of evening.\n  Found: It is flat: no long shadows, no warm tone.',
        'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear to the paving.\n- The sky: add haze.',
        'That critic says these parts of your own task keep the whole result from being better. They are not yours to change: put them to whoever gave you the task.\n- "one round only" leaves no time for the roof',
        'What that critic judged from:\n- shots/whole.png',
        'The worker\'s account of what it did:\nBuilt the roof from 40 tiles.',
        'Files it changed:\n- game/roof.js',
        'Where it says the result can be seen:\n- shots/roof.png\n- http://127.0.0.1:8080/?view=roof',
      ].join('\n\n'),
    }])
    expect(provider.disposed).toBe(2)
  })

  it('judges a hired hirer against the task it was hired with', async () => {
    const { ctx, provider, agent } = await setup([verdict(true), verdict(true, ['The east wing: raise the roof.'], [], ['shots/wing.png'])], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Build the east wing.'], BOSS)
    const { sent } = asHired(ctx)

    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)

    const prompt = provider.prompt(1)
    expect(prompt).toContain('The task "lead" answers for, word for word as it received it:\nAgent director sent a message: Build the east wing.\n\nWork by "lead/roof"')
    expect(prompt).not.toContain('Later messages to "lead"')
    expect(sent[0]!.text).toContain([
      'Your own whole result as it stands now, judged against your own task by a second critic: it reaches the goal of your task.',
      onePointLines('that critic', true),
      'Your whole result is ready to hand in. Call `hand_in` once no agent you hired is still changing it, and name in it what still differs between your whole result and your task, largest first:\n- The east wing: raise the roof.',
      'What that critic judged from:\n- shots/wing.png',
      'The worker\'s account of what it did:',
    ].join('\n\n'))
  })

  it('names what still differs, and no next step, to a hirer nobody hired whose goal is reached', async () => {
    const { ctx, agent } = await setup([verdict(true), verdict(true, ['The east wing: raise the roof.'], [], ['shots/wing.png'])], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Build the east wing.'])
    const { sent } = asHired(ctx)

    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)

    expect(sent[0]!.text).toContain([
      'Your own whole result as it stands now, judged against your own task by a second critic: it reaches the goal of your task.',
      onePointLines('that critic', true),
      'What still differs between your whole result and your task, largest first:\n- The east wing: raise the roof.',
      'What that critic judged from:\n- shots/wing.png',
      'The worker\'s account of what it did:',
    ].join('\n\n'))
  })

  it('says why the whole result was not judged and still delivers the hand-in', async () => {
    const config = { review: { ...REVIEW, judgeTeam: true } }
    const handIn = async (prepared: Awaited<ReturnType<typeof setup>>) => {
      const { sent } = asHired(prepared.ctx)
      return { sent, result: await execute(prepared.ctx, 'hand_in', HAND, { agent: prepared.agent }) }
    }

    const noLead = await setup([verdict(true)], { config })
    const unread = await handIn(noLead)
    expect(unread.result.isError).toBe(false)
    expect(unread.sent[0]!.text).toContain('Your own whole result was not judged this time: your task could not be read from your conversation.')
    expect(noLead.provider.requests).toHaveLength(1)

    const silentLead = await setup([verdict(true)], { config })
    await liveLead(silentLead.ctx, [])
    expect((await handIn(silentLead)).sent[0]!.text).toContain('not judged this time: your task could not be read from your conversation.')

    const noVerdict = await setup([verdict(true), { stopReason: 'error', diagnostic: 'model unavailable' }], { config })
    await liveLead(noVerdict.ctx, ['Make the yard scene.'])
    expect((await handIn(noVerdict)).sent[0]!.text).toContain('Your own whole result was not judged this time: judgement of the whole result of lead ended without a verdict (error: model unavailable).')
    expect(noVerdict.provider.requests).toHaveLength(2)

    const unresolved = await setup([verdict(true)], { config })
    await liveLead(unresolved.ctx, ['Make the yard scene.'])
    const { sent } = asHired(unresolved.ctx)
    vi.spyOn(unresolved.ctx.subagents, 'resolveName').mockRejectedValueOnce(new Error('the catalog is unreadable'))
    expect((await execute(unresolved.ctx, 'hand_in', HAND, { agent: unresolved.agent })).isError).toBe(false)
    expect(sent[0]!.text).toContain('Your own whole result was not judged this time: the catalog is unreadable')

    // Work that is not accepted changes nothing the hirer can build on, so its whole result is not judged.
    const belowBar = await setup([verdict(false)], { config: { review: { ...REVIEW, maxRounds: 1, judgeTeam: true } } })
    await liveLead(belowBar.ctx, ['Make the yard scene.'])
    expect((await handIn(belowBar)).sent[0]!.text).not.toContain('Your own whole result')
    expect(belowBar.provider.requests).toHaveLength(1)
  })

  it('ends as aborted when the caller cancels the judgement of the whole result', async () => {
    const { ctx, provider, agent } = await setup([verdict(true), { running: true }], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Make the yard scene.'])
    const { sent } = asHired(ctx)
    const controller = new AbortController()
    const pending = execute(ctx, 'hand_in', HAND, { agent, signal: controller.signal })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(2) })

    controller.abort()

    expect((await pending).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect(provider.disposed).toBe(2)
    expect(sent).toEqual([])
  })

  it('gives an agent a new set of review rounds when its hirer has written since the last hand-in was closed', async () => {
    const { ctx, provider, agent } = await setup([verdict(false, ['Rebuild the eaves.']), verdict(true)], { config: { review: { ...REVIEW, maxRounds: 1, renewRounds: true } } })
    const { sent } = asHired(ctx)

    const first = await execute(ctx, 'hand_in', HAND, { agent })
    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected the hand-in to succeed')
    expect(first.value).toMatchObject({ status: 'not-reached', round: 1 })
    const unchanged = await execute(ctx, 'hand_in', HAND, { agent })
    expect(unchanged.isError).toBe(false)
    if (unchanged.isError) throw new Error('expected a result without a review')
    expect(unchanged.value).toMatchObject({ status: 'no-rounds-left', round: 1 })
    expect(provider.requests).toHaveLength(1)

    receive(agent, LEAD, 'lead', [{ type: 'text', text: 'Rebuild the eaves as the critic said and hand in again.' }])
    const renewed = await execute(ctx, 'hand_in', HAND, { agent })

    expect(renewed.isError).toBe(false)
    if (renewed.isError) throw new Error('expected the hand-in to succeed')
    expect(renewed.value).toMatchObject({ status: 'accepted', round: 1 })
    expect(text(first)).toContain('decides what happens next. End your turn now with one line; do not report again. If it sends you more work, do that work and call hand_in again.')
    expect(text(renewed)).toContain('with the critic\'s verdict. End your turn now with one line; do not report again. If it sends you more work, do that work and call hand_in again.')
    expect(provider.prompt(1)).toContain('This is review round 1 of 1 for this worker.\n\nThis is the first review of this work.')
    expect(provider.prompt(1)).toContain('Rebuild the eaves as the critic said and hand in again.')
    expect(sent).toHaveLength(2)
    expect(sent[1]!.text).toContain('Verdict: the work reaches the goal of its task, after 1 review round.')
  })

})

const WHOLE = 'Your own whole result as it stands now, judged against your own task by a second critic:'

/** An accepted hand-in as its hirer's conversation holds it, with the judgement of the hirer's whole result. */
function earlierHandIn(worker: string, reached: boolean): string {
  return [
    `Hand-in from "${worker}", reviewed by a critic. The verdict is the critic's and does not come from the worker.`,
    'Verdict: the work reaches the goal of its task, after 1 review round.',
    `${WHOLE} ${reached ? 'it reaches the goal of your task' : 'it does not reach the goal of your task yet'}.`,
    onePointLines('that critic', reached),
    `${reached ? 'What still differs between your whole result and your task, largest first:' : 'The largest differences between your whole result and your task, largest first. Plan the next work from them:'}\n- The sky: add haze.`,
    'What that critic judged from:\n- shots/whole.png',
    'The worker\'s account of what it did:\nBuilt it.',
  ].join('\n\n')
}

/** Put one earlier hand-in message from a hired agent into the hirer's conversation. */
function handedIn(lead: Agent, worker: string, message: string): void {
  receive(lead, brandString<SessionId>(`session-of-${worker}`), worker, [{ type: 'text', text: message }])
}

/**
 * Create further agents that `lead` hired, one per name after the first, and name them and `first` for the
 * runtime. Call after `asHired`.
 */
async function hiredTogether(ctx: Context, first: Agent, names: readonly [string, ...string[]]): Promise<Agent[]> {
  const agents = [first]
  for (const _ of names.slice(1)) {
    agentCounter += 1
    const { agent } = await ctx.agents.create({
      sessionId: brandString<SessionId>(`hire-caller-${agentCounter}`),
      meta: { parentSession: LEAD, origin: 'subagent' as const },
    })
    receive(agent, LEAD, 'lead', [{ type: 'text', text: TASK }])
    agents.push(agent)
  }
  vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(agent => ({ self: names[agents.indexOf(agent)]!, parent: 'lead' }))
  return agents
}

/** Register a tool that stands for an agent's own work, and one that stands for a message. */
function ownTools(ctx: Context): void {
  for (const tool of ['build', 'note']) {
    ctx.tools.register(defineContentToolFixture({
      name: tool,
      description: `Stand-in tool ${tool}.`,
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: `${tool} ran` }]),
    }))
  }
}

/** Stand-in for the token meter: reports one fixed conversation size for every session. */
class FixedMeter extends Service {
  constructor(ctx: Context, private readonly pressure: { pressureTokens?: number; contextWindow?: number }) {
    super(ctx, 'tokenMeter')
  }

  contextPressure(): { pressureTokens?: number; contextWindow?: number } {
    return this.pressure
  }
}

describe('dsh-tool-hire: judgements of the whole result over time', () => {
  it('hands the earlier judgements to the next judge and shows the hirer the series', async () => {
    const { ctx, provider, agent } = await setup([verdict(true), verdict(false, ['The yard: add wear.'])], { config: { review: { ...REVIEW, judgeTeam: true } } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    lead.session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: 'Hiring for the yard.' }], source: { provider: 'test', model: 'test' } }),
    }, { surfaceOp: 'append' })
    handedIn(lead, 'lead/flora', earlierHandIn('lead/flora', true))
    receive(lead, brandString<SessionId>('session-of-lead/fence'), 'lead/fence', [
      { type: 'image', attachment: { attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('fence'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
      { type: 'text', text: 'The fence needs the gate file. Who owns it?' },
    ])
    handedIn(lead, 'lead/gate', 'Hand-in from "lead/gate", reviewed by a critic.\n\nYour own whole result was not judged this time: no critic.')
    // A message cut short by its length limit still carries its judgement.
    handedIn(lead, 'lead/look', earlierHandIn('lead/look', false).split('\n\nThe worker\'s account')[0]!)
    const { sent } = asHired(ctx)

    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)

    expect(provider.requests).toHaveLength(2)
    expect(provider.prompt(1)).toContain([
      'Earlier judgements of this same whole result, oldest first, each made by a critic like you: reached (after "lead/flora"), not reached (after "lead/look").',
      `The newest of them, as "lead" read it:\n${WHOLE} it does not reach the goal of your task yet.`,
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The sky: add haze.',
      'What that critic judged from:\n- shots/whole.png',
      'Look again yourself and do not copy an earlier judgement. Where a point came closer to the goal since then or moved away from it, say so in what you found.',
      [
        'Work in this order.',
        '1. Your points are those of the newest earlier judgement: judge by the same ones, so that yours can be compared with it. Change them only where they leave out something the goal cannot do without, or ask for something the task does not.',
        `2. Then look at the whole result itself, where the task says it can be seen, and judge each point against the whole task: not this one part, and not the effort. ${EACH_POINT}`,
        ALL_POINTS,
      ].join('\n'),
    ].join('\n\n'))
    expect(sent[0]!.text).toContain([
      `${WHOLE} it does not reach the goal of your task yet.`,
      'Judgements of your whole result so far, oldest first: reached (after "lead/flora"), not reached (after "lead/look"), not reached (after "lead/roof").',
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear.',
    ].join('\n\n'))
  })

  it('runs one judgement of a whole result at a time and judges the hand-ins accepted meanwhile together', async () => {
    const first = Promise.withResolvers<undefined>()
    const { ctx, provider, agent } = await setup([
      verdict(true),
      { ...verdict(false, ['The yard: add wear.']), after: first.promise },
      verdict(true),
      verdict(true),
      verdict(false, ['The sky: add haze.'], [], ['shots/whole-2.png']),
    ], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Make the yard scene.'])
    const { sent } = asHired(ctx)
    const [roof, fence, gate] = await hiredTogether(ctx, agent, ['lead/roof', 'lead/fence', 'lead/gate'])

    const roofDone = execute(ctx, 'hand_in', HAND, { agent: roof! })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(2) })
    const fenceDone = execute(ctx, 'hand_in', { ...HAND, summary: 'Built the fence.' }, { agent: fence! })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(3) })
    const gateDone = execute(ctx, 'hand_in', { ...HAND, summary: 'Hung the gate.' }, { agent: gate! })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(4) })
    await settle()

    // Two hand-ins are accepted and wait: no second judgement runs beside the first.
    expect(provider.requests.map(request => request.label)).toEqual([
      'review of lead/roof, round 1',
      'judgement of the whole result of lead',
      'review of lead/fence, round 1',
      'review of lead/gate, round 1',
    ])
    expect(sent).toEqual([])

    first.resolve(undefined)
    for (const done of [roofDone, fenceDone, gateDone]) expect((await done).isError).toBe(false)

    expect(provider.requests).toHaveLength(5)
    expect(provider.requests[4]!.label).toBe('judgement of the whole result of lead')
    expect(provider.requests[4]!.parent).toBe(fence)
    expect(provider.prompt(4)).toContain([
      'Work by 2 of the agents it hired has just been accepted, each by a critic of its own: "lead/fence" and "lead/gate". Each critic judged one part against that part\'s own task; do not repeat those reviews.',
      'From "lead/fence". The worker\'s account of what it did:\nBuilt the fence.',
    ].join('\n\n'))
    expect(provider.prompt(4)).toContain('From "lead/gate". The worker\'s account of what it did:\nHung the gate.')
    const shared = [
      `${WHOLE} it does not reach the goal of your task yet.`,
      'This one judgement follows the work of 2 agents you hired, accepted while an earlier judgement of your whole result was still under way: "lead/fence" and "lead/gate". The message about each carries it.',
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The sky: add haze.',
      'What that critic judged from:\n- shots/whole-2.png',
    ].join('\n\n')
    const message = (worker: string): string => sent.find(({ text: body }) => body.startsWith(`Hand-in from "${worker}"`))!.text
    expect(message('lead/roof')).toContain('Plan the next work from them:\n- The yard: add wear.')
    expect(message('lead/roof')).not.toContain('This one judgement follows')
    expect(message('lead/fence')).toContain(shared)
    expect(message('lead/gate')).toContain(shared)
    expect(provider.disposed).toBe(5)
  })

  it('lets a waiting hand-in be cancelled, and goes on to the hand-ins that wait when a judgement is cut off', async () => {
    const { ctx, provider, agent } = await setup([
      verdict(true), { running: true },
      verdict(true), verdict(true), verdict(true),
      { running: true },
    ], { config: { review: { ...REVIEW, judgeTeam: true } } })
    await liveLead(ctx, ['Make the yard scene.'])
    const { sent } = asHired(ctx)
    const [roof, fence, gate, wall] = await hiredTogether(ctx, agent, ['lead/roof', 'lead/fence', 'lead/gate', 'lead/wall'])
    const stop = { roof: new AbortController(), fence: new AbortController(), gate: new AbortController() }

    const roofDone = execute(ctx, 'hand_in', HAND, { agent: roof!, signal: stop.roof.signal })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(2) })
    const fenceDone = execute(ctx, 'hand_in', HAND, { agent: fence!, signal: stop.fence.signal })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(3) })
    await settle()

    // A hand-in that waits for the judgement under way follows its own caller's cancellation.
    stop.fence.abort()
    expect((await fenceDone).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })

    const gateDone = execute(ctx, 'hand_in', HAND, { agent: gate!, signal: stop.gate.signal })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(4) })
    const wallDone = execute(ctx, 'hand_in', HAND, { agent: wall! })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(5) })
    await settle()

    // The judgement under way is cut off with its caller: the first hand-in that waited starts the next one.
    stop.roof.abort()
    expect((await roofDone).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(6) })
    expect(provider.requests[5]!.parent).toBe(gate)
    expect(provider.prompt(5)).toContain('Work by 2 of the agents it hired has just been accepted, each by a critic of its own: "lead/gate" and "lead/wall".')
    expect(provider.prompt(5)).not.toContain('lead/fence')

    // A hand-in that shares a judgement another caller started hears why it gave no verdict.
    stop.gate.abort()
    expect((await gateDone).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect((await wallDone).isError).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain('Hand-in from "lead/wall", reviewed by a critic.')
    expect(sent[0]!.text).toContain('Your own whole result was not judged this time: This operation was aborted')
    expect(provider.disposed).toBe(6)
  })

  it('reads one judgement that several hand-in messages carry once', async () => {
    const { ctx, provider, agent } = await setup([verdict(true), verdict(true)], { config: { review: { ...REVIEW, judgeTeam: true } } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    handedIn(lead, 'lead/flora', earlierHandIn('lead/flora', true))
    handedIn(lead, 'lead/fence', earlierHandIn('lead/fence', false))
    handedIn(lead, 'lead/gate', earlierHandIn('lead/gate', false))
    const { sent } = asHired(ctx)

    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)

    expect(provider.prompt(1)).toContain('each made by a critic like you: reached (after "lead/flora"), not reached (after "lead/fence", "lead/gate").')
    expect(sent[0]!.text).toContain('Judgements of your whole result so far, oldest first: reached (after "lead/flora"), not reached (after "lead/fence", "lead/gate"), reached (after "lead/roof").')
  })

})

describe('dsh-tool-hire: the work one agent does itself', () => {
  const SPENT = 'You have made 2 tool calls of your own since you last received work, and 2 is the most one agent makes itself. This call was not run.'
  const SPLIT = 'Split what is left into parts and hire an agent for each with hire, independent parts together in one message.'

  it('refuses an agent\'s own tool calls past the limit until it receives work again', async () => {
    const { ctx, agent } = await setup([verdict(false, ['Stagger the rows.'])], { config: { maxOwnCalls: 2, ownCallsFree: ['note'] } })
    ownTools(ctx)
    asHired(ctx)
    const build = () => execute(ctx, 'build', {}, { agent })

    expect((await build()).isError).toBe(false)
    expect((await execute(ctx, 'note', {}, { agent })).isError).toBe(false)
    expect((await build()).isError).toBe(false)
    const refused = await build()
    expect(refused.isError).toBe(true)
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_OWN_WORK_SPENT' })
    expect(text(refused)).toContain(`${SPENT} ${SPLIT} When nothing is left for you to give out, hand in with hand_in and say there what is still open.`)
    // Messages and calls outside any agent stay possible.
    expect((await execute(ctx, 'note', {}, { agent })).isError).toBe(false)
    expect((await execute(ctx, 'build', {})).isError).toBe(false)

    // A message from another agent is not new work; one from the hirer is.
    receive(agent, brandString<SessionId>('session-of-peer'), 'lead/wall', [{ type: 'text', text: 'Which tiles do you use?' }])
    expect((await build()).isError).toBe(true)
    receive(agent, LEAD, 'lead', [{ type: 'text', text: 'Also build the chimney.' }])
    expect((await build()).isError).toBe(false)
    expect((await build()).isError).toBe(false)
    expect((await build()).isError).toBe(true)

    // A review that returns fixes is new work too.
    const review = await execute(ctx, 'hand_in', HAND, { agent })
    expect(review.isError).toBe(false)
    if (review.isError) throw new Error('expected the hand-in to succeed')
    expect(review.value).toMatchObject({ status: 'fix' })
    expect((await build()).isError).toBe(false)

    expect(ctx.tools.get('hire')!.description).toContain('You may make 2 tool calls of your own each time you receive work; hiring, messages and handing in are not counted. Past that your calls are refused, so give out what you cannot finish within them.\n\nRoles:')
  })

  it('tells an agent that nobody hired, and one that cannot hire, what is left to it', async () => {
    const root = await setup([], { config: { maxOwnCalls: 2 }, delegated: false, brief: [] })
    ownTools(root.ctx)
    asHired(root.ctx, { root: true })
    const build = () => execute(root.ctx, 'build', {}, { agent: root.agent })
    await build()
    await build()
    expect(text(await build())).toContain(`${SPENT} ${SPLIT} When nothing is left for you to give out, end your turn and say what is still open.`)
    // An agent that was not hired receives work from its user, not from other agents.
    receive(root.agent, LEAD, 'lead', [{ type: 'text', text: 'A message from an agent.' }])
    expect((await build()).isError).toBe(true)
    root.agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Now the garden.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    expect((await build()).isError).toBe(false)

    const handing = await setup([], { base: { subagentProvider: 'fresh', review: REVIEW }, config: { maxOwnCalls: 2 } })
    ownTools(handing.ctx)
    asHired(handing.ctx)
    for (let call = 0; call < 2; call += 1) await execute(handing.ctx, 'build', {}, { agent: handing.agent })
    expect(text(await execute(handing.ctx, 'build', {}, { agent: handing.agent }))).toContain(`${SPENT} When nothing is left for you to give out, hand in with hand_in and say there what is still open.`)

    const hiring = await setup([], { base: { subagentProvider: 'fresh', roles: [WORKER] }, config: { maxOwnCalls: 2 } })
    ownTools(hiring.ctx)
    asHired(hiring.ctx)
    for (let call = 0; call < 2; call += 1) await execute(hiring.ctx, 'build', {}, { agent: hiring.agent })
    expect(text(await execute(hiring.ctx, 'build', {}, { agent: hiring.agent }))).toContain(`${SPENT} ${SPLIT} When nothing is left for you to give out, end your turn and say what is still open.`)
  })

  it('leaves alone an agent that does not see this plugin\'s tools', async () => {
    const { ctx, agent } = await setup([], { config: { maxOwnCalls: 1 } })
    ownTools(ctx)
    agent.ctx.tools.restrict({ deny: ['hire', 'hand_in', 'review'] })

    expect((await execute(ctx, 'build', {}, { agent })).isError).toBe(false)
    expect((await execute(ctx, 'build', {}, { agent })).isError).toBe(false)
  })

  it('shows an agent its own load when it hires and after every few calls of its own', async () => {
    const { ctx, agent } = await setup([], { config: { ownCallsNoticeEvery: 2, maxDirectReports: 3 } })
    ownTools(ctx)
    recordHires(ctx)
    await ctx.plugin(FixedMeter, { pressureTokens: 41_200, contextWindow: 256_000 })
    const build = () => execute(ctx, 'build', {}, { agent })

    expect((await build()).additionalContexts).toBeUndefined()
    const second = await build()
    expect(second.isError).toBe(false)
    expect(second.additionalContexts).toHaveLength(1)
    expect(second.additionalContexts![0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'Your load now. Tool calls of your own since you last received work: 2. Hired agents at work for you: 0 of at most 3. Tokens in your conversation: 41200 of at most 256000.' }],
      source: { kind: 'hire-load', form: 'notice', summary: '2 own tool calls' },
    })
    expect((await build()).additionalContexts).toBeUndefined()

    const hired = await execute(ctx, 'hire', { role: 'worker', name: 'roof', task: 'Build the roof.' }, { agent })
    expect(text(hired)).toBe('hired worker roof; it is working now\nYour load now. Tool calls of your own since you last received work: 3. Hired agents at work for you: 1 of at most 3. Tokens in your conversation: 41200 of at most 256000.')
    if (hired.isError) throw new Error('expected the hire to succeed')
    expect(hired.value).toMatchObject({ name: 'roof', role: 'worker' })

    // A notice is added after contexts that the call already carries.
    const earlier = createUserMessage({ content: [{ type: 'text', text: 'An earlier context.' }], source: { kind: 'user' } })
    ctx.on('tools/execute', async (_exec, next) => ({ ...await next(), additionalContexts: [earlier] }))
    const fourth = await build()
    expect(fourth.additionalContexts).toHaveLength(2)
    expect(fourth.additionalContexts![0]).toEqual(earlier)
    expect(fourth.additionalContexts![1]!.source).toMatchObject({ kind: 'hire-load', summary: '4 own tool calls' })
  })

  it('leaves out of the load what it cannot know: a limit that is not set, hiring it does not offer, a size nobody measured', async () => {
    const limited = await setup([], { base: { subagentProvider: 'fresh', review: REVIEW }, config: { maxOwnCalls: 4, ownCallsNoticeEvery: 1 } })
    ownTools(limited.ctx)
    await limited.ctx.plugin(FixedMeter, { pressureTokens: 900 })
    const first = await execute(limited.ctx, 'build', {}, { agent: limited.agent })
    expect(first.additionalContexts![0]!.content).toEqual([{ type: 'text', text: 'Your load now. Tool calls of your own since you last received work: 1 of at most 4. Tokens in your conversation: 900.' }])

    const unmeasured = await setup([], { config: { ownCallsNoticeEvery: 1 } })
    ownTools(unmeasured.ctx)
    await unmeasured.ctx.plugin(FixedMeter, {})
    recordHires(unmeasured.ctx)
    const hired = await execute(unmeasured.ctx, 'hire', { role: 'worker', name: 'roof', task: 'Build the roof.' }, { agent: unmeasured.agent })
    expect(text(hired)).toBe('hired worker roof; it is working now\nYour load now. Tool calls of your own since you last received work: 0. Hired agents at work for you: 1.')
    const bare = await execute(unmeasured.ctx, 'build', {}, { agent: unmeasured.agent })
    expect(bare.additionalContexts![0]!.content).toEqual([{ type: 'text', text: 'Your load now. Tool calls of your own since you last received work: 1. Hired agents at work for you: 1.' }])
  })
})

describe('dsh-tool-hire: the models of a role', () => {
  it('takes the models of a role in a repeating order that holds the share of each', async () => {
    const mixed = {
      id: 'worker',
      description: 'Builds one piece and hands it in.',
      agentPreset: 'worker',
      models: [
        { provider: 'openrouter', model: 'qwen/small', weight: 4 },
        { provider: 'anthropic', model: 'claude/small', weight: 1 },
      ],
    }
    const { ctx, agent } = await setup([], { base: { subagentProvider: 'fresh', roles: [mixed, MANAGER] } })
    const starts = recordHires(ctx)

    for (let hire = 0; hire < 10; hire += 1) {
      expect((await execute(ctx, 'hire', { role: 'worker', task: 'Build.' }, { agent })).isError).toBe(false)
      // A hire in another role takes no turn of this one.
      if (hire === 2) expect((await execute(ctx, 'hire', { role: 'manager', task: 'Divide.' }, { agent })).isError).toBe(false)
    }

    const workers = starts.mock.calls.map(([spec]) => spec).filter(spec => spec.agentPreset === 'worker')
    expect(workers.map(spec => spec.agentOptions)).toEqual([
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'anthropic', model: 'claude/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'anthropic', model: 'claude/small' },
      { provider: 'openrouter', model: 'qwen/small' },
      { provider: 'openrouter', model: 'qwen/small' },
    ])
  })

  it('needs model selection from the provider for a role with several models', async () => {
    const mixed = { id: 'worker', description: 'Builds.', agentPreset: 'worker', models: [{ provider: 'openrouter', model: 'qwen/small', weight: 1 }] }
    const { ctx, agent, provider } = await setup([], {
      base: { subagentProvider: 'fresh', roles: [mixed] },
      provider: { capabilities: { agentOptions: false } },
    })

    const refused = await execute(ctx, 'hire', { role: 'worker', task: 'Build.' }, { agent })

    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNSUPPORTED' })
    expect(provider.requests).toHaveLength(0)
  })
})

/** One agent that a hire started, with the request that started it. */
interface Hire {
  readonly spec: ActivationSpec
  readonly agent: Agent
  /** Text of the task the agent was started with. */
  readonly task: string
  /** End its start, as the runtime does when it releases the agent. */
  end(): void
}

const HOUSE = 'Build the house in game/. Look at reference/house.png before you start.'
const GOALS = ['The walls stand.', '  The roof is on.  ', 'The door opens.']

/**
 * A live hirer whose hires become live agents. Every start that reports to its parent creates the hired agent,
 * which holds the task it was started with as its hirer's message and is named as the start asked; critics
 * follow the script. `failStart` may make a hire start fail.
 */
async function team(steps: readonly Step[], options: {
  config?: Partial<toolHire.Config>
  failStart?: (spec: ActivationSpec, hires: readonly Hire[]) => Error | undefined
} = {}) {
  const prepared = await setup(steps, { config: { goalLists: true, ...options.config } })
  const { ctx, provider } = prepared
  const lead = await liveLead(ctx, ['Make the yard scene. Done when it matches the picture.'])
  const { sent } = asHired(ctx)
  const hires: Hire[] = []
  const names = new Map<Agent, string>()
  vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(agent => ({ self: `lead/${names.get(agent) ?? 'roof'}`, parent: 'lead' }))
  const starts = vi.spyOn(ctx.subagents, 'startActivation').mockImplementation(async (spec) => {
    if (spec.delivery === 'caller') return provider.activate(spec)
    const failure = options.failStart?.(spec, hires)
    if (failure !== undefined) throw failure
    childCounter += 1
    const childId = brandString<SessionId>(`hired-by-lead-${childCounter}`)
    const { agent } = await ctx.agents.create({ sessionId: childId, meta: { parentSession: LEAD, origin: 'subagent' as const } })
    receive(agent, LEAD, 'lead', spec.prompt)
    const name = spec.name ?? `agent-${hires.length + 1}`
    names.set(agent, name)
    const result = Promise.withResolvers<SubagentResult>()
    const end = (): void => { result.resolve({ output: [], stopReason: 'aborted' }) }
    hires.push({ spec, agent, end, task: spec.prompt.map(block => block.type === 'text' ? block.text : '').join('') })
    return { childId, name, result: result.promise, dispose: () => Promise.resolve() }
  })
  /** Hand in as the hired agent at `index`, with a summary that names it. */
  const handIn = (index: number, signal?: AbortSignal): Promise<ToolExecutionResult> => execute(
    ctx,
    'hand_in',
    { summary: `Did goal ${index + 1}.`, files: [`game/part-${index + 1}.js`], evidence: [`shots/part-${index + 1}.png`] },
    { agent: hires[index]!.agent, ...signal === undefined ? {} : { signal } },
  )
  return { ...prepared, lead, sent, hires, starts, handIn }
}

describe('dsh-tool-hire: goal lists', () => {
  it('describes the list to the hiring model and rejects a list without goals before anything starts', async () => {
    const { ctx, lead, starts } = await team([])
    const tool = ctx.tools.get('hire')!

    expect(tool.description).toContain([
      'Hire independent agents together in one message.',
      'The work you hire for is a list of goals, reached one at a time and in order. Parts of your work that can be made side by side are not one list: hire for each of them separately. A fresh agent in the role works on each goal: it is given your task, that one goal and an account of how each goal before it was reached, and nothing else of the work on them. The agent for the next goal starts by itself when a critic finds a goal reached, and a message tells you each time. A critic finds that from the hand-in of the goal\'s agent, or, when that agent hired agents itself, from its whole result once none of them is still at work: the goal then ends there, and that agent and the agents under it are stopped. A goal that is not found reached stops the list, and its message says so. Each time a goal is reached, a critic also judges your own whole result as it stands, and the message carries what it found.',
      'Roles:\n- worker: Builds one piece and hands it in.',
    ].join('\n\n'))
    expect(tool.parameters).toMatchObject({
      properties: {
        task: { description: 'What the work is for, and what every agent that works on it must know: the result it answers for, what exists already, what is fixed, what to read or look at, where it writes and what belongs to others. The agent of each goal is given it whole.' },
        goals: {
          type: 'array',
          items: { type: 'string' },
          description: 'The goals of the work, in the order they are to be reached. Each names one result that can be checked when it is reached; one goal is enough when the work is one thing. How to reach a goal is its agent\'s to decide.',
        },
      },
    })
    expect(tool.parameters.required).toEqual(expect.arrayContaining(['role', 'task', 'goals']))
    expect(tool.isConcurrencySafe?.({ role: 'worker', task: HOUSE, goals: GOALS })).toBe(true)
    expect(tool.presentCall!({ role: 'worker', task: HOUSE, goals: GOALS })).toEqual({ card: 'generic', title: 'worker', rawInput: HOUSE })

    expect(text(await execute(ctx, 'hire', { role: 'worker', task: HOUSE }, { agent: lead }))).toContain('goals')
    expect(text(await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: [] }, { agent: lead }))).toContain('goals must hold at least one goal, and no goal may be empty')
    expect(text(await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: ['The walls stand.', '  '] }, { agent: lead }))).toContain('goals must hold at least one goal, and no goal may be empty')
    expect(text(await execute(ctx, 'hire', { role: 'worker', task: ' ', goals: GOALS }, { agent: lead }))).toContain('task must be a non-empty string')
    expect(starts).not.toHaveBeenCalled()
  })

  it('has a fresh agent reach each goal in turn and judges the hirer\'s whole result each time one is reached', async () => {
    const { ctx, provider, lead, sent, hires, handIn } = await team(
      [
        verdict(true),
        verdict(false, ['The yard: lay the paving.']),
        verdict(true),
        verdict(false, ['The yard: lay the paving.']),
        verdict(true),
        verdict(true, ['The yard: add wear to the paving.']),
      ],
      { config: { review: { ...REVIEW, judgeTeam: true } } },
    )

    const hired = await execute(ctx, 'hire', { role: 'worker', name: 'house', task: `  ${HOUSE}  `, goals: GOALS }, { agent: lead })

    expect(hired.isError).toBe(false)
    if (hired.isError) throw new Error('expected the hire to succeed')
    expect(hired.value).toEqual({ name: 'house', role: 'worker', goals: 3 })
    expect(text(hired)).toBe('hired worker house; it is working now on goal 1 of 3')
    expect(hires).toHaveLength(1)
    expect(hires[0]!.spec).toMatchObject({
      provider: 'fresh',
      label: 'worker: The walls stand.',
      name: 'house',
      delivery: 'parent',
      agentPreset: 'worker',
      agentOptions: { provider: 'openrouter', model: 'qwen/small' },
    })
    expect(hires[0]!.spec.parent).toBe(lead)
    expect(hires[0]!.task).toBe([
      'Your goal, goal 1 of the 3 of this work:\nThe walls stand.',
      'The work has 3 goals. They are reached one at a time and in order, each by a fresh agent. Work on your goal and on nothing after it.',
      `What the work is for and what you must know, from the agent that hired for it:\n${HOUSE}`,
      'Goals that come after yours and are not your work:\n- The roof is on.\n- The door opens.',
    ].join('\n\n'))

    const first = await handIn(0)

    expect(first.isError).toBe(false)
    expect(text(first)).toContain('The agent that hired you has received your hand-in with the critic\'s verdict. End your turn now with one line; do not report again.')
    // The critic of the hand-in, then the judgement of the hirer's whole result, with the next goal's agent at work.
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]!.label).toBe('judgement of the whole result of lead')
    expect(provider.prompt(1)).toContain('Agents it hired that are still at work as you judge, and may still change the result: "house-2". Judge the result as it stands now.')
    expect(provider.prompt(0)).toContain('The worker\'s task, word for word as it received it from the agent that hired it:\nAgent lead sent a message: Your goal, goal 1 of the 3 of this work:\nThe walls stand.')
    expect(hires).toHaveLength(2)
    expect(hires[1]!.spec).toMatchObject({ label: 'worker: The roof is on.', name: 'house-2', delivery: 'parent', agentPreset: 'worker' })
    expect(hires[1]!.spec.parent).toBe(lead)
    expect(hires[1]!.task).toBe([
      'Your goal, goal 2 of the 3 of this work:\nThe roof is on.',
      'The work has 3 goals. They are reached one at a time and in order, each by a fresh agent. Work on your goal and on nothing after it.',
      `What the work is for and what you must know, from the agent that hired for it:\n${HOUSE}`,
      'Goals that come after yours and are not your work:\n- The door opens.',
      [
        'Goals reached before yours, each with the account of how it was reached. That and the files are all you have of the work on them:',
        'Goal 1, reached by "lead/house": The walls stand.\nThe worker\'s account of what it did:\nDid goal 1.',
        'Files it changed:\n- game/part-1.js',
        'Where it says the result can be seen:\n- shots/part-1.png',
      ].join('\n\n'),
    ].join('\n\n'))
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain([
      'Hand-in from "lead/house", reviewed by a critic. The verdict is the critic\'s and does not come from the worker.',
      'Verdict: the work reaches the goal of its task, after 1 review round.',
      'This was goal 1 of the 3 you hired for. Goal 2 is being worked on now by a fresh agent, "house-2".',
      onePointLines('the critic', true),
    ].join('\n\n'))
    expect(sent[0]!.text).toContain([
      `${WHOLE} it does not reach the goal of your task yet.`,
      'Agents you hired were still at work as that critic judged, and may have changed the result since: "house-2".',
      onePointLines('that critic', false),
    ].join('\n\n'))

    // The runtime releases an agent once its turn has ended: it is no longer at work.
    hires[0]!.end()
    await settle()
    expect((await handIn(1)).isError).toBe(false)

    expect(provider.requests).toHaveLength(4)
    expect(provider.prompt(3)).toContain('may still change the result: "house-3". Judge the result as it stands now.')
    expect(hires).toHaveLength(3)
    expect(hires[2]!.spec).toMatchObject({ label: 'worker: The door opens.', name: 'house-3' })
    expect(hires[2]!.task).toContain('Your goal, goal 3 of the 3 of this work:\nThe door opens.')
    expect(hires[2]!.task).not.toContain('Goals that come after yours')
    expect(hires[2]!.task).toContain('Goal 1, reached by "lead/house": The walls stand.\nThe worker\'s account of what it did:\nDid goal 1.')
    expect(hires[2]!.task).toContain('Goal 2, reached by "lead/house-2": The roof is on.\nThe worker\'s account of what it did:\nDid goal 2.')
    expect(sent[1]!.text).toContain('This was goal 2 of the 3 you hired for. Goal 3 is being worked on now by a fresh agent, "house-3".')

    hires[1]!.end()
    await settle()
    expect((await handIn(2)).isError).toBe(false)

    expect(hires).toHaveLength(3)
    expect(provider.requests).toHaveLength(6)
    expect(provider.requests[5]!.label).toBe('judgement of the whole result of lead')
    expect(provider.prompt(5)).not.toContain('still at work as you judge')
    expect(sent[2]!.text).not.toContain('were still at work')
    expect(sent[2]!.text).toContain([
      'Verdict: the work reaches the goal of its task, after 1 review round.',
      'This was the last of the 3 goals you hired for: all of them are reached.',
      onePointLines('the critic', true),
    ].join('\n\n'))
    expect(sent[2]!.text).toContain('Your own whole result as it stands now, judged against your own task by a second critic: it reaches the goal of your task.')
  })

  it('gives a list of one goal no numbering and lets the runtime name the agents when the hirer names none', async () => {
    const { ctx, provider, lead, sent, hires, handIn } = await team(
      [verdict(true), verdict(true), verdict(true), verdict(true), verdict(false, ['Hang the door.'])],
      { config: { review: { ...REVIEW, maxRounds: 1, judgeTeam: true } } },
    )

    const one = await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: ['The walls stand.'] }, { agent: lead })

    expect(one.isError).toBe(false)
    if (one.isError) throw new Error('expected the hire to succeed')
    expect(one.value).toEqual({ name: 'agent-1', role: 'worker' })
    expect(text(one)).toBe('hired worker agent-1; it is working now')
    expect('name' in hires[0]!.spec).toBe(false)
    expect(hires[0]!.task).toBe(`Your goal:\nThe walls stand.\n\nWhat the work is for and what you must know, from the agent that hired for it:\n${HOUSE}`)
    expect((await handIn(0)).isError).toBe(false)
    expect(hires).toHaveLength(1)
    // The critic of the hand-in, then the judgement of the hirer's whole result.
    expect(provider.requests).toHaveLength(2)
    expect(sent[0]!.text).not.toContain('you hired for')

    // A second list, without a name: the agent of its second goal is named by the runtime too.
    expect((await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: ['The roof is on.', 'The door opens.'] }, { agent: lead })).isError).toBe(false)
    expect((await handIn(1)).isError).toBe(false)
    expect(hires).toHaveLength(3)
    expect('name' in hires[2]!.spec).toBe(false)
    expect(sent[1]!.text).toContain('This was goal 1 of the 2 you hired for. Goal 2 is being worked on now by a fresh agent, "agent-3".')

    // The last goal of a list that is not found reached: nothing comes after it.
    const short = await handIn(2)
    expect(short.isError).toBe(false)
    if (short.isError) throw new Error('expected the hand-in to succeed')
    expect(short.value).toMatchObject({ status: 'not-reached' })
    expect(sent[2]!.text).toContain('Verdict: the work does not reach the goal of its task, and the worker has used all 1 of its review rounds.\n\nThis was the last of the 2 goals you hired for.\n\n')
  })

  it('stops a list at a goal that is not found reached and goes on when that goal is reached after all', async () => {
    const stopped = await team([verdict(false, ['Square the corners.'])], { config: { review: { ...REVIEW, maxRounds: 1 } } })
    expect((await execute(stopped.ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: stopped.lead })).isError).toBe(false)
    expect((await stopped.handIn(0)).isError).toBe(false)
    expect(stopped.hires).toHaveLength(1)
    expect(stopped.sent[0]!.text).toContain('This was goal 1 of the 3 you hired for. The goals after it have not been started: hire for what is left of the list.')

    const { ctx, lead, sent, hires, handIn } = await team(
      [verdict(false, ['Square the corners.']), verdict(true), verdict(true)],
      { config: { review: { ...REVIEW, maxRounds: 1, renewRounds: true } } },
    )
    expect((await execute(ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: lead })).isError).toBe(false)
    expect((await handIn(0)).isError).toBe(false)
    expect(hires).toHaveLength(1)
    expect(sent[0]!.text).toContain('This was goal 1 of the 3 you hired for. The goals after it have not been started: the next one starts when a critic finds this goal reached.')

    receive(hires[0]!.agent, LEAD, 'lead', [{ type: 'text', text: 'Square the corners and hand in again.' }])
    expect((await handIn(0)).isError).toBe(false)
    expect(hires).toHaveLength(2)
    expect(hires[1]!.spec.name).toBe('house-2')
    expect(sent[1]!.text).toContain('This was goal 1 of the 3 you hired for. Goal 2 is being worked on now by a fresh agent, "house-2".')

    // The goal counts once: more work for the same agent starts no second agent for the goal after it.
    receive(hires[0]!.agent, LEAD, 'lead', [{ type: 'text', text: 'Paint the walls too and hand in again.' }])
    expect((await handIn(0)).isError).toBe(false)
    expect(hires).toHaveLength(2)
    expect(sent[2]!.text).toContain('Verdict: the work reaches the goal of its task, after 1 review round.\n\nThis was goal 1 of the 3 you hired for.\n\n')
  })

  it('tells the hirer where its list stands when no critic gives a verdict', async () => {
    const { ctx, lead, sent, hires, handIn } = await team([{ stopReason: 'error' }, { stopReason: 'error' }])
    expect((await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: GOALS }, { agent: lead })).isError).toBe(false)

    const result = await handIn(0)

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a result without a review')
    expect(result.value).toMatchObject({ status: 'unreviewed' })
    expect(hires).toHaveLength(1)
    expect(sent[0]!.text).toContain('\n\nThis was goal 1 of the 3 you hired for. The goals after it have not been started: the next one starts when a critic finds this goal reached.\n\nThe worker\'s account of what it did:\nDid goal 1.')

    // A list of one goal has nothing after it to speak of.
    const single = await team([{ stopReason: 'error' }, { stopReason: 'error' }])
    expect((await execute(single.ctx, 'hire', { role: 'worker', task: HOUSE, goals: ['The walls stand.'] }, { agent: single.lead })).isError).toBe(false)
    expect((await single.handIn(0)).isError).toBe(false)
    expect(single.sent[0]!.text).toContain('It has NOT been reviewed: no critic produced a verdict.')
    expect(single.sent[0]!.text).not.toContain('you hired for')
  })

  it('tells the hirer when the agent for the next goal cannot be started, and names it itself when a sibling has its name', async () => {
    const failing = (failure: Error) => team([verdict(true)], { failStart: (_spec, hires) => hires.length === 1 ? failure : undefined })

    const broken = await failing(new TypeError('the start failed.'))
    expect((await execute(broken.ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: broken.lead })).isError).toBe(false)
    const result = await broken.handIn(0)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the hand-in to succeed')
    expect(result.value).toMatchObject({ status: 'accepted', hirerNotified: true })
    expect(broken.hires).toHaveLength(1)
    expect(broken.sent[0]!.text).toContain('This was goal 1 of the 3 you hired for. The agent for goal 2 could not be started: the start failed. What is left of the list from goal 2 on has not been worked on: hire for it.')

    const closing = await failing(new SubagentError('subagent "lead" is closing', 'ACTIVATION_CLOSING'))
    expect((await execute(closing.ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: closing.lead })).isError).toBe(false)
    expect((await closing.handIn(0)).isError).toBe(false)
    expect(closing.starts).toHaveBeenCalledTimes(3)
    expect(closing.sent[0]!.text).toContain('The agent for goal 2 could not be started: subagent "lead" is closing What is left of the list from goal 2 on has not been worked on: hire for it.')

    const long = 'a'.repeat(32)
    const taken = await team([verdict(true)], {
      failStart: spec => spec.name === `${'a'.repeat(30)}-2` ? new SubagentError('that name is used', 'DUPLICATE_AGENT_NAME') : undefined,
    })
    expect((await execute(taken.ctx, 'hire', { role: 'worker', name: long, task: HOUSE, goals: GOALS }, { agent: taken.lead })).isError).toBe(false)
    expect((await taken.handIn(0)).isError).toBe(false)
    expect(taken.hires).toHaveLength(2)
    expect('name' in taken.hires[1]!.spec).toBe(false)
    expect(taken.sent[0]!.text).toContain('Goal 2 is being worked on now by a fresh agent, "agent-2".')

    // The name of the first goal's agent is the hirer's own choice: a name a sibling has is the hirer's to change.
    const own = await team([], { failStart: () => new SubagentError('agent name "house" is already used by another subagent you created; choose another name', 'DUPLICATE_AGENT_NAME') })
    const refused = await execute(own.ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: own.lead })
    expect(text(refused)).toContain('agent name "house" is already used by another subagent you created; choose another name')
    expect(own.starts).toHaveBeenCalledTimes(1)
  })

  it('ends a hand-in as aborted when the caller cancels the start of the next goal, and starts it at the next accepted hand-in', async () => {
    const controller = new AbortController()
    let cancel = true
    const { ctx, lead, sent, hires, handIn } = await team([verdict(true), verdict(true)], {
      config: { review: { ...REVIEW, renewRounds: true } },
      failStart: (_spec, started) => {
        if (started.length !== 1 || !cancel) return undefined
        cancel = false
        controller.abort(new Error('the turn was cancelled'))
        return new Error('the turn was cancelled')
      },
    })
    expect((await execute(ctx, 'hire', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: lead })).isError).toBe(false)

    const aborted = await handIn(0, controller.signal)

    expect(aborted.isError).toBe(true)
    expect(hires).toHaveLength(1)
    expect(sent).toHaveLength(0)

    receive(hires[0]!.agent, LEAD, 'lead', [{ type: 'text', text: 'Hand in again.' }])
    expect((await handIn(0)).isError).toBe(false)
    expect(hires).toHaveLength(2)
    expect(sent[0]!.text).toContain('This was goal 1 of the 3 you hired for. Goal 2 is being worked on now by a fresh agent, "house-2".')
  })

  it('goes on with a list when the hired agent hands in through another instance of the plugin', async () => {
    const { ctx, lead, sent, hires } = await team([verdict(true)])
    // Every role loads an instance of its own. This one hires with lists and reviews nothing, as a hirer that
    // nobody hired does; the hired agent's hand-in is served by the instance that `team` loaded.
    await ctx.plugin(toolHire, { subagentProvider: 'fresh', roles: [WORKER], goalLists: true, hireToolName: 'hire_at_top' })
    expect(ctx.tools.get('hand_in_at_top')).toBeUndefined()
    expect((await execute(ctx, 'hire_at_top', { role: 'worker', name: 'house', task: HOUSE, goals: GOALS }, { agent: lead })).isError).toBe(false)

    const result = await execute(ctx, 'hand_in', HAND, { agent: hires[0]!.agent })

    expect(result.isError).toBe(false)
    expect(hires).toHaveLength(2)
    expect(hires[1]!.spec).toMatchObject({ label: 'worker: The roof is on.', name: 'house-2' })
    expect(hires[1]!.spec.parent).toBe(lead)
    expect(sent[0]!.text).toContain('This was goal 1 of the 3 you hired for. Goal 2 is being worked on now by a fresh agent, "house-2".')
  })

  it('bounds what the agent of a later goal is handed of the goals before it, and leaves other agents of the hirer alone', async () => {
    const { ctx, agent, lead, sent, hires, handIn } = await team([verdict(true), verdict(true)], { config: { maxHandoffChars: 150 } })
    expect((await execute(ctx, 'hire', { role: 'worker', task: HOUSE, goals: GOALS }, { agent: lead })).isError).toBe(false)
    expect((await handIn(0)).isError).toBe(false)

    const earlier = hires[1]!.task.slice(hires[1]!.task.indexOf('Goals reached before yours'))
    expect(earlier).toHaveLength(150)
    expect(earlier.endsWith('\n… [truncated]')).toBe(true)

    // An agent of the same hirer that no list started hands in as before.
    expect((await execute(ctx, 'hand_in', HAND, { agent })).isError).toBe(false)
    expect(hires).toHaveLength(2)
    expect(sent[1]!.text).not.toContain('you hired for')
  })
})

/** One agent that a hire started in `tree`, with the request that started it. */
interface Member extends Hire {
  /** Its name as the runtime gives it: the names of the agents above it, then its own. */
  readonly name: string
}

/**
 * A live root whose hires, and the hires of those, become live agents under the agent that hired them. Every
 * start that reports to its parent creates the hired agent, which holds the task it was started with as its
 * hirer's message; critics follow the script. Stopping a start ends it, as the runtime does. `log` holds every
 * start, message, stop and cut-off turn in order.
 */
async function tree(steps: readonly Step[], options: {
  failStart?: (spec: ActivationSpec) => Error | undefined
  failStop?: (name: string) => Error | undefined
  failSend?: (from: string) => Error | undefined
} = {}) {
  const prepared = await setup(steps, { config: { goalLists: true, review: { ...REVIEW, judgeTeam: true } } })
  const { ctx, provider } = prepared
  const root = await liveLead(ctx, ['Make the yard scene. Done when it matches the picture.'])
  const names = new Map<Agent, string>([[root, 'lead']])
  const hirers = new Map<Agent, Agent>()
  const members: Member[] = []
  const sent: { from: string; to: string; text: string }[] = []
  const log: string[] = []
  const named = (id: SessionId): string => [...names].find(([agent]) => agent.id === id)![1]
  vi.spyOn(ctx.subagents, 'namesOf').mockImplementation((agent) => {
    const hirer = hirers.get(agent)
    return { self: names.get(agent)!, ...hirer === undefined ? {} : { parent: names.get(hirer)! } }
  })
  vi.spyOn(ctx.subagents, 'resolveName').mockImplementation((_caller, name) => Promise.resolve([...names].find(([, held]) => held === name)![0].id))
  vi.spyOn(ctx.subagents, 'sendMessage').mockImplementation((sender, target, content) => {
    const from = names.get(sender)!
    const failure = options.failSend?.(from)
    if (failure !== undefined) return Promise.reject(failure)
    log.push(`message ${from} > ${named(target)}`)
    sent.push({ from, to: named(target), text: content.map(block => block.type === 'text' ? block.text : '').join('') })
    return Promise.resolve(brandString<MessageId>('tree-message'))
  })
  const cuts = vi.spyOn(ctx.subagents, 'interrupt').mockImplementation((target) => { log.push(`cut ${named(target)}`) })
  vi.spyOn(ctx.subagents, 'startActivation').mockImplementation(async (spec) => {
    if (spec.delivery === 'caller') return provider.activate(spec)
    const failure = options.failStart?.(spec)
    if (failure !== undefined) throw failure
    childCounter += 1
    const childId = brandString<SessionId>(`tree-member-${childCounter}`)
    const { agent } = await ctx.agents.create({ sessionId: childId, meta: { parentSession: spec.parent.id, origin: 'subagent' as const } })
    const above = names.get(spec.parent)!
    receive(agent, spec.parent.id, above, spec.prompt)
    const short = spec.name ?? `agent-${members.length + 1}`
    const name = `${above}/${short}`
    names.set(agent, name)
    hirers.set(agent, spec.parent)
    const result = Promise.withResolvers<SubagentResult>()
    const end = (): void => { result.resolve({ output: [], stopReason: 'aborted' }) }
    members.push({ spec, agent, name, end, task: spec.prompt.map(block => block.type === 'text' ? block.text : '').join('') })
    log.push(`start ${name}`)
    return {
      childId,
      name: short,
      result: result.promise,
      dispose: () => {
        log.push(`stop ${name}`)
        const refusal = options.failStop?.(name)
        if (refusal !== undefined) return Promise.reject(refusal)
        end()
        return Promise.resolve()
      },
    }
  })
  /** Hire one agent with a list of goals as `by`, through the tool `by` sees under `tool`, and return it. */
  const hire = async (by: Agent, name: string, goals: readonly string[], tool = 'hire'): Promise<Member> => {
    const hired = await execute(ctx, tool, { role: 'worker', name, task: HOUSE, goals }, { agent: by })
    if (hired.isError) throw new Error(`expected the hire of ${name} to succeed: ${text(hired)}`)
    return members.at(-1)!
  }
  /** Hand in as `member`, with a summary that names it. */
  const handIn = (member: Member, signal?: AbortSignal): Promise<ToolExecutionResult> => execute(
    ctx,
    'hand_in',
    { summary: `Did the work of ${member.name}.`, files: ['game/part.js'], evidence: ['shots/part.png'] },
    { agent: member.agent, ...signal === undefined ? {} : { signal } },
  )
  return { ...prepared, root, members, sent, log, cuts, hire, handIn }
}

/** What a hired agent reads when the hand-in it made was followed by the end of its hirer's goal. */
function endedReport(hirer: string): string {
  return [
    'Review round 1 of 3: the critic finds that your work reaches the goal of your task.',
    onePointLines('the critic', true),
    `A second critic then judged the whole result of the agent that hired you ("${hirer}") and found the goal that agent worked on reached. The work on that goal has ended with the result as it stands: that agent and every other agent under it, any you hired included, have been stopped. End your turn now with one line. Do not report or hand in again, and send that agent no message: a message would start it again.`,
  ].join('\n\n')
}

/**
 * What a hirer reads first when the work of `lead` ended on a critic's judgement of its whole result. `place` is
 * the goal's number and the length of its list, for a list of more than one goal.
 */
function endedMessage(lead: string, rest: readonly string[], place?: readonly [number, number]): string {
  const [work, goal] = place === undefined
    ? [`The work of "${lead}"`, 'the goal']
    : [`The work of "${lead}" on goal ${place[0]} of the ${place[1]} you hired for`, 'that goal']
  return [
    `${work} has ended: a critic judged its whole result against the task you gave it and found ${goal} reached. The verdict is the critic's and does not come from "${lead}".`,
    `The result is taken as it stands. "${lead}" and every agent hired under it are being stopped now. Expect no hand-in from it and send it no message: a message would start it again. What follows from this reaches you in a second message once they have stopped.`,
    onePointLines('the critic', true),
    ...rest,
  ].join('\n\n')
}

describe('dsh-tool-hire: a goal that ends on the judgement of its agent\'s whole result', () => {
  it('takes the result as it stands, stops the goal\'s agent and the agents under it, and starts the next goal\'s agent', async () => {
    const { provider, root, members, sent, log, cuts, hire, handIn } = await tree([
      verdict(true),
      verdict(true, ['The mortar: thin the joints.'], ['The task fixes the brick size.'], ['shots/walls.png']),
      verdict(false, ['The yard: lay the paving.']),
      verdict(true),
      verdict(true),
      verdict(false, ['The yard: add wear.'], [], ['shots/yard.png']),
      verdict(true),
      verdict(true),
      verdict(true),
      verdict(true),
    ])
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'])
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    await hire(bricks.agent, 'hod', ['The hod is filled.'])
    log.length = 0

    const first = await handIn(bricks)

    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected the hand-in to succeed')
    expect(first.value).toMatchObject({ status: 'accepted', round: 1, hirerNotified: false })
    expect(text(first)).toBe(endedReport('lead/walls'))
    expect(provider.requests.map(request => request.label)).toEqual([
      'review of lead/walls/bricks, round 1',
      'judgement of the whole result of lead/walls',
      'judgement of the whole result of lead',
    ])
    // The hirer is told in the name of the goal's agent before that agent is stopped. The agent whose hand-in
    // the judgement followed is left running, and the agent it hired is stopped. The result above is judged
    // with the next goal's agent at work, as a critic of the agent that was left running.
    expect(log).toEqual([
      'message lead/walls > lead',
      'stop lead/walls',
      'stop lead/walls/bricks/hod',
      'start lead/walls-2',
      'message lead/walls/bricks > lead',
    ])
    expect(cuts).not.toHaveBeenCalled()
    expect(provider.requests[2]!.parent).toBe(bricks.agent)
    expect(provider.prompt(2)).toContain('Agents it hired that are still at work as you judge, and may still change the result: "walls-2". Judge the result as it stands now.')
    expect(sent).toEqual([
      {
        from: 'lead/walls',
        to: 'lead',
        text: endedMessage('lead/walls', [
          'What the critic says still differs between the result and the task, largest first:\n- The mortar: thin the joints.',
          'The critic says these parts of the task itself keep the result from being better. The task is yours to change:\n- The task fixes the brick size.',
          'What the critic judged from:\n- shots/walls.png',
        ], [1, 2]),
      },
      {
        from: 'lead/walls/bricks',
        to: 'lead',
        text: [
          'This message follows the end of the work of "lead/walls".',
          'This was goal 1 of the 2 you hired for. Goal 2 is being worked on now by a fresh agent, "walls-2".',
          `${WHOLE} it does not reach the goal of your task yet.`,
          'Agents you hired were still at work as that critic judged, and may have changed the result since: "walls-2".',
          onePointLines('that critic', false),
          'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: lay the paving.',
          'What that critic judged from:\n(none)',
        ].join('\n\n'),
      },
    ])
    const roof = members.at(-1)!
    expect(roof.spec).toMatchObject({ label: 'worker: The roof is on.', name: 'walls-2', delivery: 'parent' })
    expect(roof.spec.parent).toBe(root)
    expect(roof.task).toBe([
      'Your goal, goal 2 of the 2 of this work:\nThe roof is on.',
      'The work has 2 goals. They are reached one at a time and in order, each by a fresh agent. Work on your goal and on nothing after it.',
      `What the work is for and what you must know, from the agent that hired for it:\n${HOUSE}`,
      'Goals reached before yours, each with the account of how it was reached. That and the files are all you have of the work on them:',
      'Goal 1, reached by "lead/walls": The walls stand.\nNo agent handed this result in. A critic judged the whole result of "lead/walls" against its task and found the goal reached, and the work ended there with the result as it stood.',
      onePointLines('that critic', true),
      'What that critic says still differs between the result and its task, largest first:\n- The mortar: thin the joints.',
      'What that critic judged from:\n- shots/walls.png',
    ].join('\n\n'))

    // The last goal of the list ends the same way: nobody the hirer hired is at work when its result is judged.
    const tiles = await hire(roof.agent, 'tiles', ['The tiles are laid.'])
    log.length = 0

    expect(text(await handIn(tiles))).toBe(endedReport('lead/walls-2'))

    expect(provider.requests.slice(3).map(request => request.label)).toEqual([
      'review of lead/walls-2/tiles, round 1',
      'judgement of the whole result of lead/walls-2',
      'judgement of the whole result of lead',
    ])
    expect(provider.requests[5]!.parent).toBe(tiles.agent)
    expect(provider.prompt(5)).not.toContain('still at work as you judge')
    expect(provider.prompt(5)).toContain('Work by "lead/walls-2", one of the agents it hired, has just been accepted by a critic of its own.')
    expect(provider.prompt(5)).toContain('No agent handed this result in. A critic judged the whole result of "lead/walls-2" against its task and found the goal reached, and the work ended there with the result as it stood.')
    expect(log).toEqual(['message lead/walls-2 > lead', 'stop lead/walls-2', 'message lead/walls-2/tiles > lead'])
    expect(sent[2]).toEqual({
      from: 'lead/walls-2',
      to: 'lead',
      text: endedMessage('lead/walls-2', ['What the critic says still differs between the result and the task, largest first:\n(none)', 'What the critic judged from:\n(none)'], [2, 2]),
    })
    expect(sent[3]).toEqual({
      from: 'lead/walls-2/tiles',
      to: 'lead',
      text: [
        'This message follows the end of the work of "lead/walls-2".',
        'This was the last of the 2 goals you hired for: all of them are reached.',
        `${WHOLE} it does not reach the goal of your task yet.`,
        onePointLines('that critic', false),
        'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear.',
        'What that critic judged from:\n- shots/yard.png',
      ].join('\n\n'),
    })

    // The next judge of the same whole result is handed that judgement as an earlier one.
    receive(root, tiles.agent.id, tiles.name, [{ type: 'text', text: sent[3]!.text }])
    const gate = await hire(root, 'gate', ['The gate hangs.'])

    expect((await handIn(gate)).isError).toBe(false)

    expect(provider.prompt(7)).toContain('each made by a critic like you: not reached (after "lead/walls-2").')
    expect(sent[4]!.text).toContain('Judgements of your whole result so far, oldest first: not reached (after "lead/walls-2"), reached (after "lead/gate").')

    // The one goal of a list counts once: a later accepted hand-in of its agent starts nothing.
    expect((await handIn(gate)).isError).toBe(false)
    expect(sent[5]!.text).toContain('Verdict: the work reaches the goal of its task, after 2 review rounds.')
    expect(sent[5]!.text).not.toContain('you hired for')
    expect(members.at(-1)).toBe(gate)
  })

  it('leaves a goal open while another agent hired for it is at work, and ends it on a later judgement', async () => {
    const { provider, root, sent, log, hire, handIn } = await tree([
      verdict(true),
      verdict(true),
      verdict(true),
      verdict(true),
      verdict(false, ['The yard: add wear.']),
    ])
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'])
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    const mortar = await hire(walls.agent, 'mortar', ['The mortar is mixed.'])
    log.length = 0

    const first = await handIn(bricks)

    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected the hand-in to succeed')
    expect(first.value).toMatchObject({ status: 'accepted', round: 1, hirerNotified: true })
    // The judge and the hirer both read who may still change the result. Nothing is stopped.
    expect(provider.prompt(1)).toContain('Agents it hired that are still at work as you judge, and may still change the result: "mortar". Judge the result as it stands now.')
    expect(log).toEqual(['message lead/walls/bricks > lead/walls'])
    expect(sent[0]!.text).toContain([
      `${WHOLE} it reaches the goal of your task.`,
      'Agents you hired were still at work as that critic judged, and may have changed the result since: "mortar".',
      onePointLines('that critic', true),
      'Your whole result is ready to hand in. Call `hand_in` once no agent you hired is still changing it',
    ].join('\n\n'))

    // The first agent's turn has ended when the second hands in: nobody else is at work, and the goal ends.
    bricks.end()
    await settle()
    log.length = 0

    expect(text(await handIn(mortar))).toBe(endedReport('lead/walls'))

    expect(provider.requests.map(request => request.label)).toEqual([
      'review of lead/walls/bricks, round 1',
      'judgement of the whole result of lead/walls',
      'review of lead/walls/mortar, round 1',
      'judgement of the whole result of lead/walls',
      'judgement of the whole result of lead',
    ])
    expect(provider.prompt(3)).not.toContain('still at work as you judge')
    expect(log).toEqual([
      'message lead/walls > lead',
      'stop lead/walls',
      'cut lead/walls/bricks',
      'cut lead/walls/bricks',
      'start lead/walls-2',
      'message lead/walls/mortar > lead',
    ])
  })

  it('ends the goal above as well when the judgement of that result finds it reached', async () => {
    const { provider, root, sent, log, cuts, hire, handIn } = await tree([
      verdict(true),
      verdict(true),
      verdict(true, ['The house: paint it.'], [], ['shots/house.png']),
      verdict(false, ['The yard: add wear.']),
    ])
    const house = await hire(root, 'house', ['The house stands.'])
    const walls = await hire(house.agent, 'walls', ['The walls stand.'])
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    log.length = 0

    expect(text(await handIn(bricks))).toBe(endedReport('lead/house/walls'))

    expect(provider.requests.map(request => request.label)).toEqual([
      'review of lead/house/walls/bricks, round 1',
      'judgement of the whole result of lead/house/walls',
      'judgement of the whole result of lead/house',
      'judgement of the whole result of lead',
    ])
    expect(provider.requests.map(request => request.parent)).toEqual([bricks.agent, bricks.agent, bricks.agent, bricks.agent])
    // The agent of the lower goal was stopped before: only a message can have it running, so its turn is cut
    // off before and after the agents under it are stopped. The stopped agent above it gets no second message.
    expect(log).toEqual([
      'message lead/house/walls > lead/house',
      'stop lead/house/walls',
      'message lead/house > lead',
      'stop lead/house',
      'cut lead/house/walls',
      'cut lead/house/walls',
      'message lead/house/walls/bricks > lead',
    ])
    expect(cuts).toHaveBeenCalledWith(walls.agent.id, { kind: 'ancestor', agent: root })
    expect(sent[1]!.text).toBe(endedMessage('lead/house', [
      'What the critic says still differs between the result and the task, largest first:\n- The house: paint it.',
      'What the critic judged from:\n- shots/house.png',
    ]))
    // A list of one goal has no place in a list to speak of.
    expect(sent[2]!.text).toBe([
      'This message follows the end of the work of "lead/house".',
      `${WHOLE} it does not reach the goal of your task yet.`,
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear.',
      'What that critic judged from:\n(none)',
    ].join('\n\n'))
  })

  it('stops the agents that another instance of the plugin hired', async () => {
    const { ctx, provider, root, members, log, hire, handIn } = await tree([verdict(true), verdict(true), verdict(false, ['The yard: add wear.'])])
    // Every role loads an instance of its own: the root hires through one, the agents under it through another.
    await ctx.plugin(toolHire, { subagentProvider: 'fresh', roles: [WORKER], goalLists: true, hireToolName: 'hire_at_top' })
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'], 'hire_at_top')
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    await hire(bricks.agent, 'hod', ['The hod is filled.'])
    log.length = 0

    expect(text(await handIn(bricks))).toBe(endedReport('lead/walls'))

    expect(log).toEqual([
      'message lead/walls > lead',
      'stop lead/walls',
      'stop lead/walls/bricks/hod',
      'start lead/walls-2',
      'message lead/walls/bricks > lead',
    ])
    expect(members.at(-1)!.spec.parent).toBe(root)
    // The instance that judges asks the one that hired who is still at work.
    expect(provider.prompt(2)).toContain('may still change the result: "walls-2". Judge the result as it stands now.')
  })

  it('says in the second message and to the agent left running what could not be stopped, started or sent', async () => {
    const failing = await tree([verdict(true), verdict(true), verdict(false, ['The yard: add wear.'])], {
      failStop: name => name === 'lead/walls/bricks/hod' ? new Error('the agent would not stop.') : undefined,
      failStart: spec => spec.name === 'walls-2' ? new TypeError('the start failed.') : undefined,
    })
    const walls = await failing.hire(failing.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const bricks = await failing.hire(walls.agent, 'bricks', ['The bricks are laid.'])
    await failing.hire(bricks.agent, 'hod', ['The hod is filled.'])

    const report = text(await failing.handIn(bricks))

    const unstopped = 'Not every agent under "lead/walls" could be stopped: the agent would not stop.'
    expect(report).toBe(`${endedReport('lead/walls')}\n\n${unstopped}`)
    expect(failing.sent[1]!.text).toBe([
      'This message follows the end of the work of "lead/walls".',
      'This was goal 1 of the 2 you hired for. The agent for goal 2 could not be started: the start failed. What is left of the list from goal 2 on has not been worked on: hire for it.',
      unstopped,
      `${WHOLE} it does not reach the goal of your task yet.`,
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear.',
      'What that critic judged from:\n(none)',
    ].join('\n\n'))

    // The agents under a goal's agent are stopped even when that agent itself is not.
    let messages = 0
    const silent = await tree([verdict(true), verdict(true), verdict(false, ['The yard: add wear.'])], {
      failStop: name => name === 'lead/walls' ? new Error('the first agent would not stop.') : undefined,
      failSend: () => {
        messages += 1
        return messages === 2 ? new Error('the tree is draining.') : undefined
      },
    })
    const stuck = await silent.hire(silent.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const worker = await silent.hire(stuck.agent, 'bricks', ['The bricks are laid.'])
    await silent.hire(worker.agent, 'hod', ['The hod is filled.'])

    expect(text(await silent.handIn(worker))).toBe([
      endedReport('lead/walls'),
      'Not every agent under "lead/walls" could be stopped: the first agent would not stop.',
      'The agent above it ("lead") could not be told what followed: the tree is draining.',
    ].join('\n\n'))
    expect(silent.log).toContain('stop lead/walls/bricks/hod')
    expect(silent.log).toContain('start lead/walls-2')
    expect(silent.sent).toHaveLength(1)
  })

  it('leaves the hand-in to the goal\'s agent where its goal cannot be ended for it', async () => {
    const ready = `${WHOLE} it reaches the goal of your task.\n\n${onePointLines('that critic', true)}\n\nYour whole result is ready to hand in. Call \`hand_in\` once no agent you hired is still changing it, and name in it what `

    // Its start has ended: only a message can have it running, and this plugin cannot stop it.
    const over = await tree([verdict(true), verdict(true)])
    const ended = await over.hire(over.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const late = await over.hire(ended.agent, 'bricks', ['The bricks are laid.'])
    ended.end()
    await settle()
    over.log.length = 0
    expect((await over.handIn(late)).isError).toBe(false)
    expect(over.log).toEqual(['message lead/walls/bricks > lead/walls'])
    expect(over.sent[0]!.text).toContain(ready)

    // Its own hand-in was accepted before: the goal is counted, and the next goal's agent is at work.
    const counted = await tree([verdict(true), verdict(false, ['The yard: add wear.']), verdict(true), verdict(true)])
    const done = await counted.hire(counted.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const after = await counted.hire(done.agent, 'bricks', ['The bricks are laid.'])
    expect((await counted.handIn(done)).isError).toBe(false)
    expect(counted.members.at(-1)!.name).toBe('lead/walls-2')
    counted.log.length = 0
    expect((await counted.handIn(after)).isError).toBe(false)
    expect(counted.log).toEqual(['message lead/walls/bricks > lead/walls'])
    expect(counted.sent[1]!.text).toContain(ready)

    // The agent that hired it could not be told: nothing is stopped, and the goal's agent reads why.
    const untold = await tree([verdict(true), verdict(true)], {
      failSend: from => from === 'lead/walls' ? new Error('the tree is draining.') : undefined,
    })
    const unheard = await untold.hire(untold.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const teller = await untold.hire(unheard.agent, 'bricks', ['The bricks are laid.'])
    untold.log.length = 0
    expect((await untold.handIn(teller)).isError).toBe(false)
    expect(untold.log).toEqual(['message lead/walls/bricks > lead/walls'])
    expect(untold.sent[0]!.text).toContain(`${WHOLE} it reaches the goal of your task.\n\nThe agent that hired you could not be told that this critic finds your goal reached, so your work was not ended for you: the tree is draining.\n\n${onePointLines('that critic', true)}`)

    // The hand-in is cancelled while the agent above is told: the goal stays open and nothing is stopped.
    const controller = new AbortController()
    const cancelled = await tree([verdict(true), verdict(true)], {
      failSend: () => {
        controller.abort(new Error('the turn was cancelled'))
        return new Error('the turn was cancelled')
      },
    })
    const open = await cancelled.hire(cancelled.root, 'walls', ['The walls stand.', 'The roof is on.'])
    const stopper = await cancelled.hire(open.agent, 'bricks', ['The bricks are laid.'])
    cancelled.log.length = 0
    expect((await cancelled.handIn(stopper, controller.signal)).isError).toBe(true)
    expect(cancelled.log).toEqual([])
  })

  it('stops nothing and answers for no goal once its plugin is disposed', async () => {
    const { ctx, fiber, root, log, hire } = await tree([])
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'])
    await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    expect(ctx.bail('hire/goal', root, walls.agent.id)?.step.index).toBe(0)
    log.length = 0

    await fiber.dispose()

    expect(ctx.bail('hire/goal', root, walls.agent.id)).toBeUndefined()
    await ctx.parallel('hire/stop', root.id, root, root.id)
    await ctx.parallel('hire/stop', walls.agent.id, root, root.id)
    expect(log).toEqual([])
  })
})

const LOOK = { summary: '  The frame stands; the tiles are still to come.  ', evidence: ['shots/frame.png'] }

/** Record a tool result in the conversation of `agent`, as the agent loop does: the result of a review it asked for. */
function reviewResult(agent: Agent, report: string): void {
  agent.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: createToolResultMessage({ callId: brandString<ToolCallId>('review-call'), content: [{ type: 'text', text: report }], isError: false }),
  }, { surfaceOp: 'append' })
}

describe('dsh-tool-hire: a review an agent asks for', () => {
  it('has a critic look at the work of an agent that hired nobody, tells nobody and uses no review round', async () => {
    const { ctx, provider, agent } = await setup([
      verdict(false, ['Square the corners.'], ['The task fixes the tile size.'], ['shots/frame.png']),
      verdict(true, ['Wear the ridge.']),
      verdict(true),
    ])
    const { sent } = asHired(ctx)
    const tool = ctx.tools.get('review')!
    expect(tool.description).toContain('Have a critic look at your result as it stands, at any point of your work and as often as you need.')
    expect(tool.description).toContain('Nothing is closed and nobody else is told: you go on working with what it found.')
    expect(tool.parameters.required).toEqual(expect.arrayContaining(['summary', 'evidence']))
    expect(tool.isConcurrencySafe?.(LOOK)).toBe(false)
    expect(tool.presentCall!(LOOK)).toEqual({ card: 'generic', title: 'review', rawInput: LOOK.summary })

    const first = await execute(ctx, 'review', LOOK, { agent })

    expect(first.isError).toBe(false)
    expect(provider.requests).toHaveLength(1)
    expect(provider.requests[0]).toMatchObject({ label: 'look at the work of lead/roof', delivery: 'caller', agentPreset: 'critic' })
    expect(provider.requests[0]!.parent).toBe(agent)
    expect(provider.prompt(0)).toContain([
      'You are the critic of work that agent "lead/roof" is still doing. It asked for this look itself, while the work is under way, so that faults are found before more is built on them. You judge and report. Change no file of the work: fixing is the worker\'s job, and your fixes go back to that same worker, which goes on working.',
      `The worker's task, word for word as it received it:\nAgent lead sent a message: ${TASK}`,
      'What the worker says about the result as it stands:\nThe frame stands; the tiles are still to come.',
      'Where it says the result can be seen:\n- shots/frame.png',
      'This is the first review of this work.',
    ].join('\n\n'))
    expect(provider.prompt(0)).toContain(POINTS_NEW)
    expect(text(first)).toBe([
      'A critic looked at your work as it stands: it does not reach the goal of your task yet.',
      onePointLines('the critic', false),
      'What the critic asks you to change, most important first:\n- Square the corners.',
      'The critic also says these parts of your task keep the result from being better. They are not yours to change: put them to whoever gave you the task.\n- The task fixes the tile size.',
      'What the critic judged from:\n- shots/frame.png',
      'Nobody else was told, and none of your review rounds was used. Hand the work in with hand_in when it is done.',
    ].join('\n\n'))
    expect(sent).toHaveLength(0)

    // The next critic keeps the points of the first, and reads what it asked for and what the hirer wrote since.
    receive(agent, LEAD, 'lead', [{ type: 'text', text: 'Use slate, not thatch.' }])
    const second = await execute(ctx, 'review', LOOK, { agent })

    expect(provider.prompt(0)).not.toContain('Later messages to the worker')
    expect(provider.prompt(1)).toContain([
      `The worker's task, word for word as it received it:\nAgent lead sent a message: ${TASK}`,
      'Later messages to the worker from the same sender, newest first. Where one changes the task, the change counts:\nAgent lead sent a message: Use slate, not thatch.',
      'What the worker says about the result as it stands:',
    ].join('\n\n'))
    expect(provider.prompt(1)).toContain([
      'Earlier reviews of this work, oldest first. Check whether the fixes asked for were made, and judge the result as it stands now, not the effort.',
      `A look the worker asked for before review round 1: goal not reached.\n${onePointLines('that critic', false)}\nFixes asked for:\n- Square the corners.`,
    ].join('\n\n'))
    expect(provider.prompt(1)).not.toContain(POINTS_NEW)
    expect(text(second)).toContain('A critic looked at your work as it stands: it reaches the goal of your task.')
    expect(text(second)).toContain('What the critic still sees wrong:\n- Wear the ridge.')

    // The hand-in after both looks is the first review round, and its critic reads both.
    const handed = await execute(ctx, 'hand_in', HAND, { agent })

    expect(handed.isError).toBe(false)
    if (handed.isError) throw new Error('expected the hand-in to succeed')
    expect(handed.value).toMatchObject({ status: 'accepted', round: 1 })
    expect(provider.requests[2]!.label).toBe('review of lead/roof, round 1')
    expect(provider.prompt(2)).toContain('A look the worker asked for before review round 1: goal not reached.')
    expect(provider.prompt(2)).toContain('A look the worker asked for before review round 1: goal reached.')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain('Verdict: the work reaches the goal of its task, after 1 review round.')
  })

  it('says when no critic produced a verdict, and refuses a look without a caller, a summary or a task, or beside another review', async () => {
    const failed = await setup([{ stopReason: 'error', diagnostic: 'the critic crashed.' }, verdict(true)])
    asHired(failed.ctx)
    const none = await execute(failed.ctx, 'review', LOOK, { agent: failed.agent })
    expect(none.isError).toBe(false)
    expect(text(none)).toContain('Your work was not looked at: no critic produced a verdict.\n')
    // A look without a verdict leaves nothing for the next critic.
    expect((await execute(failed.ctx, 'review', LOOK, { agent: failed.agent })).isError).toBe(false)
    expect(failed.provider.prompt(1)).toContain('This is the first review of this work.')

    expect((await execute(failed.ctx, 'review', LOOK)).error?.info)
      .toEqual({ name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' })
    expect((await execute(failed.ctx, 'review', { ...LOOK, summary: '  ' }, { agent: failed.agent })).error?.info)
      .toEqual({ name: 'ToolArgsError', code: 'INVALID_ARGS' })

    const taskless = await setup([], { brief: [] })
    asHired(taskless.ctx)
    const refused = await execute(taskless.ctx, 'review', LOOK, { agent: taskless.agent })
    expect(refused.error?.info).toEqual({ name: 'HireError', code: 'HIRE_NO_TASK' })
    expect(text(refused)).toContain('review found no task in your conversation, so a critic has nothing to judge your work against.')
    expect(taskless.provider.requests).toHaveLength(0)

    const running = await setup([{ running: true }])
    asHired(running.ctx)
    const controller = new AbortController()
    const pending = execute(running.ctx, 'review', LOOK, { agent: running.agent, signal: controller.signal })
    await vi.waitFor(() => { expect(running.provider.requests).toHaveLength(1) })
    for (const [name, args] of [['review', LOOK], ['hand_in', HAND]] as const) {
      const overlapping = await execute(running.ctx, name, args, { agent: running.agent })
      expect(overlapping.error?.info).toEqual({ name: 'HireError', code: 'HIRE_REVIEW_RUNNING' })
    }
    expect(running.provider.requests).toHaveLength(1)
    controller.abort()
    expect((await pending).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
  })

  it('gives an agent nobody hired the review tool alone where the config leaves the hand-in tool out', async () => {
    const { ctx, provider } = await setup([verdict(true, ['The yard: add wear.'])], { config: { review: { ...REVIEW, handIn: false } } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    expect(ctx.tools.get('hand_in')).toBeUndefined()
    expect(ctx.tools.get('hire')).toBeDefined()

    const looked = await execute(ctx, 'review', LOOK, { agent: lead })

    expect(provider.requests[0]!.label).toBe('look at the work of lead')
    expect(provider.prompt(0)).toContain('The worker\'s task, word for word as it received it:\nMake the yard scene.')
    expect(text(looked)).toBe([
      'A critic looked at your work as it stands: it reaches the goal of your task.',
      onePointLines('the critic', true),
      'What the critic still sees wrong:\n- The yard: add wear.',
      'What the critic judged from:\n(none)',
      'Nobody else was told.',
    ].join('\n\n'))
  })

  it('hides the review and hand-in tools of an outer instance from the agents of a scope that withholds them', async () => {
    const { ctx, agent } = await setup()
    const outer = ctx.tools.get('hire', agent)
    expect(ctx.tools.get('review', agent)).toBeDefined()
    expect(ctx.tools.get('hand_in', agent)).toBeDefined()

    // A role whose agents judge loads an instance of its own, in the agent's scope.
    const inner = await agent.ctx.plugin(toolHire, { subagentProvider: 'fresh', roles: [WORKER], withholdReview: true })

    expect(ctx.tools.get('review', agent)).toBeUndefined()
    expect(ctx.tools.get('hand_in', agent)).toBeUndefined()
    expect(ctx.tools.get('hire', agent)).not.toBe(outer)
    expect(ctx.tools.get('hire', agent)).toBeDefined()
    // Another agent still has the outer instance's tools.
    const { agent: other } = await ctx.agents.create({ sessionId: brandString<SessionId>('judged-worker') })
    expect(ctx.tools.get('review', other)).toBeDefined()

    await inner.dispose()
    expect(ctx.tools.get('review', agent)).toBeDefined()
    expect(ctx.tools.get('hire', agent)).toBe(outer)
    // Outside an agent's scope the setting has nothing to hide from one agent alone.
    await expect(ctx.plugin(toolHire, { subagentProvider: 'fresh', roles: [WORKER], hireToolName: 'hire_outside', withholdReview: true }))
      .rejects.toThrow('tools.restrict() requires a scoped context')
  })

  it('judges the whole result of an agent that hired, in turn with the judgements that follow hand-ins, and ends no goal', async () => {
    const { ctx, provider, root, sent, log, hire } = await tree([
      verdict(true, ['The mortar: thin the joints.'], [], ['shots/walls.png']),
      verdict(true),
      verdict(false, ['The yard: add wear.']),
    ])
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'])
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    log.length = 0

    const first = await execute(ctx, 'review', LOOK, { agent: walls.agent })

    expect(first.isError).toBe(false)
    expect(provider.requests[0]!.label).toBe('judgement of the whole result of lead/walls')
    expect(provider.requests[0]!.parent).toBe(walls.agent)
    expect(provider.prompt(0)).toContain([
      '"lead/walls" asked for this judgement itself, while the work is under way.',
      'What "lead/walls" says about the result as it stands:\nThe frame stands; the tiles are still to come.',
      'Where it says the result can be seen:\n- shots/frame.png',
      'Agents it hired that are still at work as you judge, and may still change the result: "bricks". Judge the result as it stands now.',
    ].join('\n\n'))
    expect(provider.prompt(0)).not.toContain('has just been accepted')
    expect(text(first)).toBe([
      `${WHOLE} it reaches the goal of your task.`,
      'Agents you hired were still at work as that critic judged, and may have changed the result since: "bricks".',
      onePointLines('that critic', true),
      'Your whole result is ready to hand in. Call `hand_in` once no agent you hired is still changing it, and name in it what still differs between your whole result and your task, largest first:\n- The mortar: thin the joints.',
      'What that critic judged from:\n- shots/walls.png',
    ].join('\n\n'))

    // Nobody is at work now and the verdict is "reached": a judgement its agent asked for still ends no goal.
    bricks.end()
    await settle()
    reviewResult(walls.agent, text(first))
    // The result of another tool is no judgement.
    reviewResult(walls.agent, 'shots/walls.png: 1280 by 720.')

    const second = await execute(ctx, 'review', LOOK, { agent: walls.agent })

    expect(provider.prompt(1)).not.toContain('still at work as you judge')
    expect(provider.prompt(1)).toContain('each made by a critic like you: reached (asked for).')
    expect(text(second)).toContain('Judgements of your whole result so far, oldest first: reached (asked for), reached (asked for).')
    expect(log).toEqual([])
    expect(sent).toHaveLength(0)

    // An agent nobody hired reads the differences alone: it has no hand-in.
    const top = await execute(ctx, 'review', LOOK, { agent: root })

    expect(provider.requests[2]!.label).toBe('judgement of the whole result of lead')
    expect(provider.prompt(2)).toContain('may still change the result: "walls". Judge the result as it stands now.')
    expect(text(top)).toBe([
      `${WHOLE} it does not reach the goal of your task yet.`,
      'Agents you hired were still at work as that critic judged, and may have changed the result since: "walls".',
      onePointLines('that critic', false),
      'The largest differences between your whole result and your task, largest first. Plan the next work from them:\n- The yard: add wear.',
      'What that critic judged from:\n(none)',
    ].join('\n\n'))
    expect(log).toEqual([])
  })

  it('joins a judgement its agent asked for with a hand-in accepted meanwhile, and ends no goal on it', async () => {
    const gate = Promise.withResolvers<undefined>()
    const { ctx, provider, root, sent, log, hire, handIn } = await tree([
      verdict(true),
      { ...verdict(false, ['The walls: square the corners.']), after: gate.promise },
      verdict(true),
      verdict(true),
    ])
    const walls = await hire(root, 'walls', ['The walls stand.', 'The roof is on.'])
    const bricks = await hire(walls.agent, 'bricks', ['The bricks are laid.'])
    const mortar = await hire(walls.agent, 'mortar', ['The mortar is mixed.'])
    log.length = 0

    // A judgement that follows a hand-in is under way when its agent asks for one and a second hand-in is accepted.
    const first = handIn(bricks)
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(2) })
    const asked = execute(ctx, 'review', LOOK, { agent: walls.agent })
    const other = handIn(mortar)
    await vi.waitFor(() => { expect(provider.requests).toHaveLength(3) })
    gate.resolve(undefined)

    expect((await first).isError).toBe(false)
    const report = await asked
    expect((await other).isError).toBe(false)

    expect(provider.requests.map(request => request.label)).toEqual([
      'review of lead/walls/bricks, round 1',
      'judgement of the whole result of lead/walls',
      'review of lead/walls/mortar, round 1',
      'judgement of the whole result of lead/walls',
    ])
    expect(provider.prompt(3)).toContain('"lead/walls" asked for this judgement itself, while the work is under way.')
    expect(provider.prompt(3)).toContain('Work by "lead/walls/mortar", one of the agents it hired, has just been accepted by a critic of its own.')
    // The one judgement is the result of the request and part of the message about the hand-in. It finds the
    // goal reached with the first agent still at work, and it was asked for: nothing is stopped.
    expect(text(report)).toContain(`${WHOLE} it reaches the goal of your task.`)
    expect(sent.at(-1)).toMatchObject({ from: 'lead/walls/mortar', to: 'lead/walls' })
    expect(sent.at(-1)!.text).toContain(text(report))
    expect(log).toEqual(['message lead/walls/bricks > lead/walls', 'message lead/walls/mortar > lead/walls'])
  })
})

/** The first words of the message that keeps an agent nobody hired at work at the end of a turn. */
const AT_END = 'Your last reply would have ended your work on your task. Before it did, a critic judged your result as it stands against your task, going by that reply. Your work goes on from what the critic found.'

/** Record a reply of `agent` in its conversation, as the agent loop does. */
function reply(agent: Agent, words: string): void {
  agent.session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ content: [{ type: 'text', text: words }], source: { provider: 'test', model: 'test' } }),
  }, { surfaceOp: 'append' })
}

/** Reach the point where `agent` would end a turn, and return the texts it was sent back to work with. */
async function endTurn(ctx: Context, agent: Agent, signal = idleSignal): Promise<{ text: string; source: unknown }[]> {
  const steered: { text: string; source: unknown }[] = []
  const steer = vi.spyOn(agent, 'steer').mockImplementation((message) => {
    steered.push({ text: message.content.map(block => block.type === 'text' ? block.text : '').join(''), source: message.source })
    agent.session.append('user/message', message, { surfaceOp: 'append' })
  })
  try {
    await agentEvents(ctx, agent).serial('agent/turn-stopping', { turn: 1, signal })
  } finally {
    steer.mockRestore()
  }
  return steered
}

describe('dsh-tool-hire: a judgement where an agent nobody hired would end its turn', () => {
  const AT_END_REVIEW = { ...REVIEW, handIn: false, atEnd: 2 }

  it('judges the result from the closing reply and sends the agent back to work while the goal is not reached', async () => {
    const { ctx, provider } = await setup([verdict(false, ['The yard: add wear.']), verdict(true)], { config: { review: AT_END_REVIEW } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    reply(lead, 'Starting on the yard.')
    reply(lead, '  The yard is done: see yard/index.html.  ')

    const first = await endTurn(ctx, lead)

    expect(provider.requests[0]!.label).toBe('look at the work of lead')
    expect(provider.prompt(0)).toContain('You are the critic of work that agent "lead" has just ended with the reply below. Nobody has judged that work yet.')
    expect(provider.prompt(0)).toContain('The reply the worker ended its work with:\nThe yard is done: see yard/index.html.')
    expect(provider.prompt(0)).not.toContain('asked for this look itself')
    expect(first).toEqual([{
      source: { kind: 'hire-end', form: 'notice', summary: 'result judged not reached at the end of a turn' },
      text: [
        AT_END,
        'A critic looked at your work as it stands: it does not reach the goal of your task yet.',
        onePointLines('the critic', false),
        'What the critic asks you to change, most important first:\n- The yard: add wear.',
        'What the critic judged from:\n(none)',
        'Nobody else was told.',
      ].join('\n\n'),
    }])

    // The second critic finds the goal reached: the turn ends, and the critic had the first verdict to go by.
    expect(await endTurn(ctx, lead)).toEqual([])
    expect(provider.requests).toHaveLength(2)
    expect(provider.prompt(1)).toContain('The yard: add wear.')
  })

  it('keeps an agent at work no more often than configured, and counts again once its user has written', async () => {
    const short = verdict(false, ['The yard: add wear.'])
    const { ctx, provider } = await setup([short, short, short], { config: { review: { ...AT_END_REVIEW, atEnd: 1 } } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    reply(lead, 'The yard is done.')

    expect(await endTurn(ctx, lead)).toHaveLength(1)
    expect(await endTurn(ctx, lead)).toEqual([])
    expect(provider.requests).toHaveLength(1)

    lead.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Make the gate wider too.' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(await endTurn(ctx, lead)).toHaveLength(1)
    expect(provider.requests).toHaveLength(2)
  })

  it('judges the whole result of an agent that hired as ended, and lists that judgement for the next critic', async () => {
    const prepared = await setup([verdict(false, ['The yard: add wear.']), verdict(false, ['The yard: add wear.'])], {
      config: { goalLists: true, review: { ...AT_END_REVIEW, judgeTeam: true } },
    })
    const { ctx, provider } = prepared
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    vi.spyOn(ctx.subagents, 'startActivation').mockImplementation((spec) => {
      if (spec.delivery === 'caller') return provider.activate(spec)
      childCounter += 1
      return Promise.resolve({
        childId: brandString<SessionId>(`at-end-hire-${childCounter}`),
        name: spec.name ?? 'walls',
        result: Promise.resolve<SubagentResult>({ output: [], stopReason: 'completed' }),
        dispose: () => Promise.resolve(),
      })
    })
    const hired = await execute(ctx, 'hire', { role: 'worker', name: 'walls', task: 'Build the walls.', goals: ['The walls stand.'] }, { agent: lead })
    expect(hired.isError).toBe(false)
    await settle()
    reply(lead, 'Everything is built and packed.')

    const first = await endTurn(ctx, lead)

    expect(provider.requests[0]!.label).toBe('judgement of the whole result of lead')
    expect(provider.prompt(0)).toContain([
      '"lead" has just ended its work on the task with the reply below, and nobody has judged the whole result as it now stands. Where you find the goal not reached, it goes on working from your report.',
      'The reply "lead" ended its work with:\nEverything is built and packed.',
    ].join('\n\n'))
    expect(first).toHaveLength(1)
    expect(first[0]!.text.startsWith(`${AT_END}\n\n${WHOLE} it does not reach the goal of your task yet.`)).toBe(true)

    const second = await endTurn(ctx, lead)

    expect(provider.prompt(1)).toContain('Earlier judgements of this same whole result, oldest first, each made by a critic like you: not reached (after an end of the work).')
    expect(second[0]!.text).toContain('Judgements of your whole result so far, oldest first: not reached (after an end of the work), not reached (after an end of the work).')
  })

  it('leaves the turn alone while agents are at work under it, for a hired agent, and where the setting is off', async () => {
    const { ctx, provider, agent } = await setup([verdict(false)], { config: { review: AT_END_REVIEW } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    reply(lead, 'The yard is done.')
    reply(agent, 'The roof is done.')
    const capacity = vi.spyOn(ctx.subagents, 'capacityOf').mockReturnValue({ running: 1, limit: 8 })

    expect(await endTurn(ctx, lead)).toEqual([])
    capacity.mockRestore()
    expect(await endTurn(ctx, agent)).toEqual([])
    expect(provider.requests).toHaveLength(0)

    const off = await setup([verdict(false)], { config: { review: { ...REVIEW, handIn: false } } })
    const other = await liveLead(off.ctx, ['Make the yard scene.'])
    reply(other, 'The yard is done.')
    expect(await endTurn(off.ctx, other)).toEqual([])
    expect(off.provider.requests).toHaveLength(0)
  })

  it('lets the turn end where no critic gives a verdict, and passes a cancellation on', async () => {
    const { ctx, provider } = await setup([{ stopReason: 'completed' }, { running: true }], { config: { review: AT_END_REVIEW } })
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    asHired(ctx, { root: true })
    reply(lead, 'The yard is done.')
    const warned = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)

    expect(await endTurn(ctx, lead)).toEqual([])
    expect(provider.requests).toHaveLength(1)
    expect(warned).toHaveBeenCalledWith('tool-hire: no critic gave a verdict on the result of lead at the end of its turn')

    const cancel = new AbortController()
    const ending = endTurn(ctx, lead, cancel.signal)
    await settle()
    cancel.abort(new Error('the turn was cancelled'))
    await expect(ending).rejects.toThrow()
  })

  it('rejects a count that is not a whole number from 0 up', () => {
    expect(() => new toolHire.Config({ review: { ...REVIEW, atEnd: -1 } })).toThrow()
    expect(() => new toolHire.Config({ review: { ...REVIEW, atEnd: 1.5 } })).toThrow()
    expect(new toolHire.Config({ review: { ...REVIEW, atEnd: 3 } }).review?.atEnd).toBe(3)
  })
})

describe('dsh-tool-hire: agents started beside the first', () => {
  /** What `agent` reads about the agents that hold its task with it: empty for none, undefined once nothing provides it. */
  const noteOf = async (ctx: Context, agent: Agent): Promise<string | undefined> =>
    (await ctx.systemPrompt.assemble({ agent, scope: agent })).contexts.find(context => context.name === 'hire:beside')?.text

  /** Create the agent that the runtime starts beside the first one under `name`, and name it for the runtime. */
  const startedBeside = async (ctx: Context, name: string): Promise<Agent> => {
    agentCounter += 1
    const { agent } = await ctx.agents.create({
      sessionId: brandString<SessionId>(`beside-${agentCounter}`),
      // A start that selects no preset records the preset of the agent it is started beside.
      meta: { parentSession: LEAD, origin: 'subagent' as const, agentPreset: 'manager' },
    })
    const lookup = ctx.subagents.namesOf.bind(ctx.subagents)
    vi.spyOn(ctx.subagents, 'namesOf').mockImplementation(asked => asked === agent ? { self: name, parent: 'lead' } : lookup(asked))
    return agent
  }

  const SAME = 'You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.'

  it('starts each beside an agent nobody hired on its first task, word for word, and tells each of them who holds that task', async () => {
    const { ctx, agent: worker } = await setup([], { config: { partners: ['second', 'third'] } })
    const starts = recordHires(ctx)
    const task: ContentBlock[] = [
      { type: 'text', text: 'Make the yard scene.\nDone when it matches the picture.' },
      { type: 'image', attachment: { attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('yard'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
    ]
    const { agent: lead } = await ctx.agents.create({ sessionId: LEAD })
    const first = [
      'You do not hold your task alone. Started beside you with the same task from the user, word for word, and with the same tools as you: "second" and "third".',
      SAME,
      'The user reads your closing message, and not theirs.',
    ].join('\n')
    // Its first request is put together before the others start, and already names them.
    expect(await noteOf(ctx, lead)).toBe(first)
    expect(starts).not.toHaveBeenCalled()
    lead.session.append('user/message', createUserMessage({ content: task, source: { kind: 'user' } }), { surfaceOp: 'append' })
    await settle()

    expect(starts).toHaveBeenCalledTimes(2)
    const specs = starts.mock.calls.map(([spec]) => spec)
    expect(specs.map(spec => spec.name)).toEqual(['second', 'third'])
    for (const spec of specs) {
      expect(spec).toMatchObject({ provider: 'fresh', label: `${spec.name}: Make the yard scene.`, delivery: 'parent', prompt: task })
      expect(spec.parent).toBe(lead)
      expect('agentPreset' in spec).toBe(false)
      expect('agentOptions' in spec).toBe(false)
    }
    expect(await noteOf(ctx, lead)).toBe(first)
    expect(await noteOf(ctx, await startedBeside(ctx, 'second'))).toBe([
      'The task in your first message is the user\'s, word for word: agent "lead" was given it by the user and passed it on unchanged. You do not hold it alone. Holding the same task, with the same tools as you: "lead" and "third".',
      SAME,
      'The user reads the closing message of "lead", and not yours.',
    ].join('\n'))
    // An agent the first one hired reads nothing of this, and neither does a request without an agent.
    asHired(ctx)
    expect(await noteOf(ctx, worker)).toBe('')
    expect(await noteOf(ctx, await startedBeside(ctx, 'fourth'))).toBe('')
    expect((await ctx.systemPrompt.assemble({})).contexts.find(context => context.name === 'hire:beside')?.text).toBe('')

    // Only the first task starts them.
    lead.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Use the evening light.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    await settle()
    expect(starts).toHaveBeenCalledTimes(2)
  })

  it('tells the first agent which of them could not be started, and why', async () => {
    const { ctx } = await setup([], { config: { partners: ['second', 'third'] } })
    const starts = recordHires(ctx)
    starts.mockImplementationOnce(() => Promise.reject(new SubagentError('the provider refused the start.', 'NO_PROVIDER')))
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    await settle()

    expect(await noteOf(ctx, lead)).toBe([
      'You do not hold your task alone. Started beside you with the same task from the user, word for word, and with the same tools as you: "third".',
      SAME,
      'The user reads your closing message, and not theirs.',
      'Agent "second" was to be started with the same task, and could not be: the provider refused the start.',
    ].join('\n'))
    expect(await noteOf(ctx, await startedBeside(ctx, 'third'))).toContain('Holding the same task, with the same tools as you: "lead".')
    expect(await noteOf(ctx, await startedBeside(ctx, 'second'))).toBe('')

    const alone = await setup([], { config: { partners: ['second'] } })
    const refused = recordHires(alone.ctx).mockImplementation(() => Promise.reject(new Error('the tree is closed.')))
    vi.spyOn(alone.ctx.subagents, 'resolveMaxDepth').mockReturnValue(undefined)
    const only = await liveLead(alone.ctx, ['Make the yard scene.'])
    await settle()
    expect(await noteOf(alone.ctx, only)).toBe('Agent "second" was to be started with the same task, and could not be: the tree is closed.')
    // The depth limit of the tree goes with the start, and none where the tree has none.
    expect(starts.mock.calls[0]![0].maxDepth).toBe(ctx.subagents.resolveMaxDepth())
    expect('maxDepth' in refused.mock.calls[0]![0]).toBe(false)
  })

  it('starts none beside an agent that was hired, one that does not see this plugin\'s tools, or after its plugin is disposed', async () => {
    const { ctx, agent: worker, fiber } = await setup([], { config: { partners: ['second'] } })
    const starts = recordHires(ctx)
    worker.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Go on.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const { agent: bare } = await ctx.agents.create({ sessionId: brandString<SessionId>('bare-root') })
    bare.ctx.tools.restrict({ deny: ['hire', 'hand_in', 'review'] })
    bare.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Make the yard scene.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    await settle()
    expect(starts).not.toHaveBeenCalled()
    expect(await noteOf(ctx, bare)).toBe('')
    // An agent that another one started reads nothing where that one has none beside it, has left, or is not on record.
    const under = async (meta: { origin: 'subagent'; parentSession?: SessionId }): Promise<Agent> => {
      agentCounter += 1
      return (await ctx.agents.create({ sessionId: brandString<SessionId>(`under-${agentCounter}`), meta })).agent
    }
    expect(await noteOf(ctx, await under({ origin: 'subagent', parentSession: bare.id }))).toBe('')
    expect(await noteOf(ctx, worker)).toBe('')
    expect(await noteOf(ctx, await under({ origin: 'subagent' }))).toBe('')

    await fiber.dispose()
    const lead = await liveLead(ctx, ['Make the yard scene.'])
    await settle()
    expect(starts).not.toHaveBeenCalled()
    expect(await noteOf(ctx, lead)).toBeUndefined()
    expect(ctx.tools.get('review')).toBeUndefined()
  })
})

describe('dsh-tool-hire: copies of the calling agent', () => {
  /** An output block that carries no text. */
  const IMAGE: ImageBlock = {
    type: 'image',
    attachment: { attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('att-1'), mediaType: 'image/png', bytes: 1, width: 1, height: 1 },
  }

  /** A provider that passes its parent's conversation on, as the clone tool requires. */
  const COPY: SubagentProvider = {
    name: 'copy',
    capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: true },
    inheritsParentContext: true,
    continuable: true,
  }

  /** Mount the plugin with the clone tool, and answer every start with one copy that ends as `result` says. */
  async function cloning(result: Partial<SubagentResult> | 'running' = {}, config: Partial<toolHire.Config> = {}) {
    const mounted = await setup([], { config: { clone: { subagentProvider: 'copy' }, ...config } })
    mounted.ctx.subagents.registerProvider(COPY)
    let disposed = 0
    const starts = vi.spyOn(mounted.ctx.subagents, 'startActivation').mockImplementation(spec => Promise.resolve({
      childId: brandString<SessionId>('copy-child'),
      name: spec.name ?? 'lead/roof/agent-1',
      result: result === 'running'
        ? new Promise<SubagentResult>(() => undefined)
        : Promise.resolve({ output: [{ type: 'text', text: '  The tiles are in game/tiles.js.  ' }], stopReason: 'completed', ...result }),
      dispose: () => {
        disposed += 1
        return Promise.resolve()
      },
    }))
    return { ...mounted, starts, disposed: () => disposed }
  }

  it('starts a copy with the caller\'s conversation and the task, waits for it, and returns its final reply', async () => {
    const { ctx, agent, starts, disposed } = await cloning()

    const result = await execute(ctx, 'clone', { task: '  Make the tiles.  ', name: 'tiles' }, { agent })

    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected the copy to finish')
    expect(result.value).toEqual({ name: 'tiles', reply: 'The tiles are in game/tiles.js.' })
    expect(text(result)).toBe('Your copy "tiles" finished. Its reply:\n\nThe tiles are in game/tiles.js.')
    expect(starts).toHaveBeenCalledTimes(1)
    const spec = starts.mock.calls[0]![0]
    expect(spec).toMatchObject({
      provider: 'copy',
      label: 'copy: Make the tiles.',
      name: 'tiles',
      delivery: 'caller',
      maxDepth: ctx.subagents.resolveMaxDepth(),
      prompt: [{
        type: 'text',
        text: 'You are a copy of the agent whose conversation stands above. That agent started you with the task below and goes on with its own work, so everything above is yours to draw on, and the work it describes is not yours to do: do the task below and nothing else.\n\n'
          + 'Your tools are the ones given to you, which can be fewer than that agent has. It receives nothing from you but your final reply, and that reply ends your task: give it only when the task is finished, and after every agent you hired or copied for it has reported to you. Say in it what you made, where it is, how you checked it, and what is still open.\n\n'
          + 'Your task:\nMake the tiles.',
      }],
    })
    expect(spec.parent).toBe(agent)
    // A copy joins its original's preset and model.
    expect('agentPreset' in spec).toBe(false)
    expect('agentOptions' in spec).toBe(false)
    expect(disposed()).toBe(1)
  })

  it('leaves the name and the depth to the runtime, and says so when a copy gives no reply', async () => {
    const { ctx, agent, starts } = await cloning({ output: [] })
    vi.spyOn(ctx.subagents, 'resolveMaxDepth').mockReturnValue(undefined)

    const result = await execute(ctx, 'clone', { task: 'Make the tiles.' }, { agent })

    expect(result.isError).toBe(false)
    expect(text(result)).toBe('Your copy "lead/roof/agent-1" finished. Its reply:\n\nIt gave no reply. Look at what it wrote to disk.')
    expect('name' in starts.mock.calls[0]![0]).toBe(false)
    expect('maxDepth' in starts.mock.calls[0]![0]).toBe(false)
  })

  it('reports a copy that ended without finishing, with its last words and the reason', async () => {
    const cut = await cloning({ stopReason: 'aborted', diagnostic: 'stopped by an ancestor' })
    const stopped = await execute(cut.ctx, 'clone', { task: 'Make the tiles.' }, { agent: cut.agent })
    expect(stopped.error?.info).toEqual({ name: 'HireError', code: 'HIRE_CLONE_UNFINISHED' })
    expect(text(stopped)).toContain('Your copy "lead/roof/agent-1" ended without finishing its task (aborted: stopped by an ancestor). What it wrote to disk is still there; look at it before you give the task out again.\n\nIts last words:\nThe tiles are in game/tiles.js.')
    expect(cut.disposed()).toBe(1)

    const silent = await cloning({ stopReason: 'aborted', output: [IMAGE] })
    const quiet = await execute(silent.ctx, 'clone', { task: 'Make the tiles.' }, { agent: silent.agent })
    expect(text(quiet)).toContain('ended without finishing its task (aborted). What it wrote to disk is still there; look at it before you give the task out again.')
    expect(text(quiet)).not.toContain('Its last words')
  })

  it('stops the copy when the caller cancels the wait', async () => {
    const { ctx, agent, starts, disposed } = await cloning('running')
    const controller = new AbortController()
    const pending = execute(ctx, 'clone', { task: 'Make the tiles.' }, { agent, signal: controller.signal })
    await vi.waitFor(() => { expect(starts).toHaveBeenCalledTimes(1) })
    controller.abort()
    expect((await pending).error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect(disposed()).toBe(1)
  })

  it('refuses an empty task, a call without an agent, and a provider that cannot copy', async () => {
    const { ctx, agent, starts } = await cloning()
    expect(text(await execute(ctx, 'clone', { task: '   ' }, { agent }))).toContain('task must be a non-empty string')
    expect(text(await execute(ctx, 'clone', { task: 'Make the tiles.' }))).toContain('clone requires a calling agent')
    expect(starts).not.toHaveBeenCalled()

    const missing = await setup([], { config: { clone: { subagentProvider: 'copy' } } })
    const unregistered = await execute(missing.ctx, 'clone', { task: 'Make the tiles.' }, { agent: missing.agent })
    expect(unregistered.error?.info).toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNAVAILABLE' })
    expect(text(unregistered)).toContain('subagent provider "copy" is not registered')

    const fresh = await setup([], { config: { clone: { subagentProvider: 'fresh' } } })
    const unsupported = await execute(fresh.ctx, 'clone', { task: 'Make the tiles.' }, { agent: fresh.agent })
    expect(unsupported.error?.info).toEqual({ name: 'HireError', code: 'HIRE_PROVIDER_UNSUPPORTED' })
    expect(text(unsupported)).toContain('subagent provider "fresh" starts fresh agents; a copy needs one that passes its parent\'s conversation on')
    expect(fresh.provider.requests).toHaveLength(0)
  })

  it('registers under a configured name, alone when nothing else is configured, and is not counted as own work', async () => {
    const alone = await setup([], { base: { clone: { subagentProvider: 'copy', toolName: 'copy_me' } } })
    const tool = alone.ctx.tools.get('copy_me')!
    expect(tool.presentCall!({ task: 'Make the tiles.' })).toEqual({ card: 'generic', title: 'clone', rawInput: 'Make the tiles.' })
    expect(tool.isConcurrencySafe!({ task: 'Make the tiles.' })).toBe(true)
    expect(alone.ctx.tools.get('clone')).toBeUndefined()
    expect(alone.ctx.tools.get('hire')).toBeUndefined()
    expect(alone.ctx.tools.get('review')).toBeUndefined()
    await alone.fiber.dispose()
    expect(alone.ctx.tools.get('copy_me')).toBeUndefined()

    const counted = await cloning({}, { maxOwnCalls: 1 })
    for (let call = 0; call < 2; call += 1) {
      expect((await execute(counted.ctx, 'clone', { task: 'Make the tiles.' }, { agent: counted.agent })).isError).toBe(false)
    }
  })
})

describe('dsh-tool-hire: configuration', () => {
  it('rejects invalid direct-apply config before touching injected services', () => {
    const apply = (config: Partial<toolHire.Config>) => () => { toolHire.apply(new Context(), Object.assign({}, BASE, config)) }
    expect(apply({ subagentProvider: '' })).toThrow('subagentProvider must be a non-empty normalized string')
    const named = 'hireToolName, handInToolName, reviewToolName and clone.toolName must be non-empty normalized strings'
    expect(apply({ hireToolName: ' ' })).toThrow(named)
    expect(apply({ handInToolName: '' })).toThrow(named)
    expect(apply({ reviewToolName: ' review' })).toThrow(named)
    expect(apply({ handInToolName: 'hire' })).toThrow('hireToolName, handInToolName, reviewToolName and clone.toolName must differ')
    expect(apply({ reviewToolName: 'hand_in' })).toThrow('hireToolName, handInToolName, reviewToolName and clone.toolName must differ')
    const partner = 'every partner needs a name of 1 to 32 lower-case letters, digits or hyphens that starts with a letter and is not "lead"'
    expect(apply({ partners: ['Second'] })).toThrow(partner)
    expect(apply({ partners: ['lead'] })).toThrow(partner)
    expect(apply({ partners: ['second', 'second'] })).toThrow('every partner needs a name of its own')
    expect(apply({ withholdReview: true })).toThrow('withholdReview and review cannot both be set')
    expect(apply({ roles: [{ ...WORKER, id: ' worker' }] })).toThrow('every role needs a non-empty normalized id')
    expect(apply({ roles: [WORKER, WORKER] })).toThrow('role id "worker" is used twice')
    expect(apply({ roles: [{ ...WORKER, description: '  ' }] })).toThrow('role "worker" needs a description')
    expect(apply({ roles: [{ ...WORKER, agentPreset: '' }] })).toThrow('role "worker" needs a non-empty normalized agentPreset')
    expect(apply({ roles: [{ ...MANAGER, provider: 'openrouter' }] })).toThrow('role "manager" needs provider and model together')
    expect(apply({ roles: [{ ...MANAGER, model: 'qwen/small' }] })).toThrow('role "manager" needs provider and model together')
    expect(apply({ roles: [{ ...WORKER, provider: ' ' }] })).toThrow('role "worker" needs provider and model together')
    expect(apply({ roles: [{ ...WORKER, model: '' }] })).toThrow('role "worker" needs provider and model together')
    const model = { provider: 'openrouter', model: 'qwen/small', weight: 4 }
    expect(apply({ roles: [{ ...WORKER, models: [model] }] })).toThrow('role "worker" needs models, or provider and model, not both')
    expect(apply({ roles: [{ ...MANAGER, models: [{ ...model, provider: ' ' }] }] })).toThrow('every model of role "manager" needs a non-empty normalized provider and model')
    expect(apply({ roles: [{ ...MANAGER, models: [{ ...model, model: '' }] }] })).toThrow('every model of role "manager" needs a non-empty normalized provider and model')
    expect(apply({ roles: [{ ...MANAGER, models: [{ ...model, weight: 0.5 }] }] })).toThrow('every model of role "manager" needs a positive safe integer weight')
    expect(apply({ goalLists: true, roles: [] })).toThrow('goalLists needs roles')
    expect(apply({ clone: { subagentProvider: ' copy' } })).toThrow('clone.subagentProvider must be a non-empty normalized string')
    expect(apply({ clone: { subagentProvider: 'copy', toolName: '' } })).toThrow('hireToolName, handInToolName, reviewToolName and clone.toolName must be non-empty normalized strings')
    expect(apply({ clone: { subagentProvider: 'copy', toolName: 'hire' } })).toThrow('hireToolName, handInToolName, reviewToolName and clone.toolName must differ')
    expect(() => { toolHire.apply(new Context(), {}) }).toThrow('configure roles, review, clone, or several of them')
    expect(() => { toolHire.apply(new Context(), { roles: [] }) }).toThrow('configure roles, review, clone, or several of them')
    expect(apply({ review: { ...REVIEW, agentPreset: ' critic' } })).toThrow('review needs a non-empty normalized agentPreset')
    expect(apply({ review: { ...REVIEW, maxRounds: 0 } })).toThrow('review.maxRounds must be a positive safe integer')
    expect(apply({ review: { agentPreset: REVIEW.agentPreset, provider: REVIEW.provider, maxRounds: REVIEW.maxRounds } })).toThrow('review needs provider and model together')
    expect(apply({ maxDirectReports: 0 })).toThrow('maxDirectReports must be a positive safe integer')
    expect(apply({ maxOwnCalls: 0 })).toThrow('maxOwnCalls must be a positive safe integer')
    expect(apply({ ownCallsNoticeEvery: 1.5 })).toThrow('ownCallsNoticeEvery must be a positive safe integer')
    expect(apply({ ownCallsFree: ['send_message'] })).toThrow('ownCallsFree needs maxOwnCalls or ownCallsNoticeEvery')
    expect(apply({ maxOwnCalls: 3, ownCallsFree: [' send_message'] })).toThrow('every ownCallsFree entry must be a non-empty normalized tool name')
    expect(apply({ maxHandoffChars: 1.5 })).toThrow('maxHandoffChars must be a positive safe integer')
    expect(apply({ maxResultChars: 0 })).toThrow('maxResultChars must be a positive safe integer')
    expect(apply({ slotWaitMs: 0 })).toThrow('slotWaitMs must be a positive safe integer')
    expect(apply({ maxSlotWaitMs: 0.5 })).toThrow('maxSlotWaitMs must be a positive safe integer')
  })

  it('has the namespace-plugin export form and schema defaults', () => {
    expect('default' in toolHire).toBe(false)
    expect(toolHire.name).toBe('tool-hire')
    expect(toolHire.inject).toEqual(['tools', 'subagents', 'agents', 'systemPrompt'])
    const loader = Object.create(Loader.prototype) as Loader
    expect(loader.unwrapExports(toolHire)).toBe(toolHire)
    const hiringOnly = new toolHire.Config({ roles: [MANAGER] })
    expect(hiringOnly).toMatchObject({
      subagentProvider: 'spawn',
      hireToolName: 'hire',
      handInToolName: 'hand_in',
      reviewToolName: 'review',
      maxHandoffChars: 8192,
      maxResultChars: 16_384,
      slotWaitMs: 5000,
      maxSlotWaitMs: 120_000,
    })
    expect(hiringOnly.review).toBeUndefined()
    expect(hiringOnly.goalLists).toBe(false)
    expect(new toolHire.Config({ roles: [{ ...MANAGER, models: [{ provider: 'openrouter', model: 'qwen/small', weight: 4 }] }] }).roles![0]!.models).toEqual([
      { provider: 'openrouter', model: 'qwen/small', weight: 4 },
    ])
    expect(hiringOnly.maxDirectReports).toBeUndefined()
    expect(hiringOnly.maxOwnCalls).toBeUndefined()
    expect(hiringOnly.ownCallsNoticeEvery).toBeUndefined()
    expect(hiringOnly.partners).toEqual([])
    expect(hiringOnly.withholdReview).toBe(false)
    expect(new toolHire.Config({ review: REVIEW }).review)
      .toEqual({ ...REVIEW, judgeTeam: false, renewRounds: false, handIn: true, atEnd: 0, picturesKeep: 6, picturesMaxBytes: 4_194_304 })
    // @ts-expect-error -- the missing maxRounds is the rejected case
    expect(() => new toolHire.Config({ review: { agentPreset: 'critic' } })).toThrow()
    expect(new toolHire.HireError('x', 'HIRE_TEAM_FULL').name).toBe('HireError')
  })
})

describe('dsh-tool-hire: critics\' pictures and the user\'s words', () => {
  const folders: string[] = []
  afterEach(async () => {
    for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
  })

  /** A folder holding the picture a scripted critic names, with the path of that picture. */
  async function shots(): Promise<{ root: string; shot: string }> {
    const root = await mkdtemp(join(tmpdir(), 'tool-hire-pictures-'))
    folders.push(root)
    const shot = join(root, 'roof-street.png')
    await writeFile(shot, 'png')
    return { root, shot }
  }

  /** A verdict that names pictures beside its one point. */
  function shown(reached: boolean, pictures: unknown): Step {
    return { structured: { points: [onePoint(reached)], fixes: reached ? [] : ['Add a ridge cap.'], blockers: [], evidence: [], pictures } }
  }

  it('asks a critic for pictures only where a picture folder is set', async () => {
    const { root } = await shots()
    const plain = await setup([verdict(true)])
    asHired(plain.ctx)
    await execute(plain.ctx, 'hand_in', HAND, { agent: plain.agent })
    expect(plain.provider.requests[0]!.outputSchema?.properties).not.toHaveProperty('pictures')
    expect(plain.provider.prompt(0)).not.toContain('What the user said')

    const kept = await setup([verdict(true)], { config: { review: { ...REVIEW, picturesDir: join(root, 'kept'), picturesKeep: 4 } } })
    asHired(kept.ctx)
    await execute(kept.ctx, 'hand_in', HAND, { agent: kept.agent })
    expect(kept.provider.requests[0]!.outputSchema?.properties?.['pictures']).toMatchObject({
      type: 'array',
      description: 'The pictures you took of the result while judging, and other files you made that show it, at most 4 in all: for each its path and, in a few words, what it shows and from where. Leave it out when you made none.',
    })
  })

  it('keeps the pictures of a review and points the next critic of the same work to them', async () => {
    const { root, shot } = await shots()
    const picturesDir = join(root, 'kept')
    const { ctx, provider, agent } = await setup([
      shown(false, [{ path: shot, shows: 'the roof\n from the street' }, { path: join(root, 'gone.png'), shows: 'nothing' }, 'not an entry']),
      verdict(true),
    ], { config: { review: { ...REVIEW, picturesDir } } })
    asHired(ctx)

    await execute(ctx, 'hand_in', HAND, { agent })

    const folder = join(picturesDir, 'lead', 'roof', '1-open')
    expect((await readdir(folder)).sort()).toEqual(['PICTURES.md', 'roof-street.png'])
    expect(await readFile(join(folder, 'PICTURES.md'), 'utf8')).toBe(`- roof-street.png: the roof from the street\nLeft out: ${join(root, 'gone.png')}: no such file\n`)
    expect(provider.prompt(0)).not.toContain('of this work from before')

    await execute(ctx, 'hand_in', HAND, { agent })

    expect(provider.prompt(1)).toContain([
      `Pictures and files of this work from before, kept by the review before this one (goal not reached) in \`${folder}/\`:`,
      '- roof-street.png: the roof from the street',
      'Take the same pictures, or make the same files, of the result as it is now and open old and new together, pair by pair. For each point they show something of, say in what you found what differs from before, and whether it is better, the same or worse.',
    ].join('\n'))
    expect(await readdir(join(picturesDir, 'lead', 'roof'))).toEqual(['1-open'])
  })

  it('leaves the verdict as it is, and the next critic unasked, when a critic names no file or none that can be kept', async () => {
    const { root } = await shots()
    const picturesDir = join(root, 'kept')
    const { ctx, provider, agent } = await setup(
      [verdict(false), shown(false, [{ path: join(root, 'gone.csv'), shows: 'the table' }]), verdict(true)],
      { config: { review: { ...REVIEW, picturesDir } } },
    )
    asHired(ctx)

    for (const round of [1, 2]) {
      const handed = await execute(ctx, 'hand_in', HAND, { agent })
      expect(handed.isError).toBe(false)
      if (handed.isError) throw new Error('expected the hand-in to succeed')
      expect(handed.value).toMatchObject({ status: 'fix', round })
    }
    await expect(readdir(picturesDir)).rejects.toThrow()

    await execute(ctx, 'hand_in', HAND, { agent })
    expect(provider.prompt(1)).not.toContain('of this work from before')
    expect(provider.prompt(2)).not.toContain('of this work from before')
  })

  it('keeps a file that is no picture from inside the working folder only', async () => {
    const { root, shot } = await shots()
    const outside = await mkdtemp(join(tmpdir(), 'tool-hire-outside-'))
    folders.push(outside)
    await writeFile(join(root, 'residuals.csv'), 'x,y\n')
    await writeFile(join(outside, 'secret.txt'), 'secret')
    await writeFile(join(outside, 'plot.png'), 'png')

    const stored = await storePictures({
      from: root,
      to: join(root, 'kept'),
      pictures: [
        { path: 'residuals.csv', shows: 'the residuals of the fit' },
        { path: join(outside, 'secret.txt'), shows: 'a file elsewhere' },
        { path: join(outside, 'plot.png'), shows: 'the fit, plotted' },
        { path: shot, shows: 'the roof' },
      ],
      keep: 6,
      maxBytes: 100,
    })

    expect(stored.kept).toEqual([
      { file: 'residuals.csv', shows: 'the residuals of the fit' },
      { file: 'plot.png', shows: 'the fit, plotted' },
      { file: 'roof-street.png', shows: 'the roof' },
    ])
    expect(stored.skipped).toEqual([`${join(outside, 'secret.txt')}: a file that is not a picture is kept only from inside the working folder`])
    expect((await readdir(join(root, 'kept'))).sort()).toEqual(['PICTURES.md', 'plot.png', 'residuals.csv', 'roof-street.png'])
  })

  it('gives every critic what the user said after seeing the result, the end of it when it is long', async () => {
    const { root, shot } = await shots()
    const userNotes = join(root, 'USER.md')
    const { ctx, provider, agent } = await setup(
      [verdict(true), shown(true, [{ path: shot, shows: 'the whole house' }]), verdict(true), verdict(true), verdict(false)],
      { config: { review: { ...REVIEW, judgeTeam: true, userNotes, picturesDir: join(root, 'kept') }, maxHandoffChars: 200 } },
    )
    await liveLead(ctx, ['Build the east wing.'], BOSS)
    asHired(ctx)

    await execute(ctx, 'hand_in', HAND, { agent })
    expect(provider.prompt(0)).not.toContain('What the user said')

    await writeFile(userNotes, '- 14:20, about "whole": The roofs are too flat.\n')
    await execute(ctx, 'hand_in', HAND, { agent })

    const said = 'What the user said after seeing the result, word for word:\n- 14:20, about "whole": The roofs are too flat.'
    expect(provider.prompt(2)).toContain(said)
    expect(provider.prompt(3)).toContain(said)
    expect(provider.prompt(3)).toContain(`Pictures and files of this work from before, kept by the newest earlier judgement of this whole result that kept any in \`${join(root, 'kept', 'lead', 'whole-1-reached')}/\`:\n- roof-street.png: the whole house\nTake the same pictures, or make the same files,`)

    await writeFile(userNotes, `${'old words. '.repeat(40)}The newest words.`)
    await execute(ctx, 'review', LOOK, { agent })
    expect(provider.prompt(4)).toContain('What the user said after seeing the result, word for word:\n… [earlier part left out]\n')
    expect(provider.prompt(4)).toContain('old words. The newest words.\n\n')
  })

  it('refuses a picture folder or a notes file that is not an absolute path', async () => {
    await expect(setup([], { config: { review: { ...REVIEW, picturesDir: 'pictures' } } })).rejects.toThrow('review.picturesDir must be an absolute path')
    await expect(setup([], { config: { review: { ...REVIEW, userNotes: 'USER.md' } } })).rejects.toThrow('review.userNotes must be an absolute path')
    expect(() => new toolHire.Config({ review: { ...REVIEW, picturesKeep: 0 } })).toThrow()
    expect(() => new toolHire.Config({ review: { ...REVIEW, picturesMaxBytes: 1.5 } })).toThrow()
  })
})
