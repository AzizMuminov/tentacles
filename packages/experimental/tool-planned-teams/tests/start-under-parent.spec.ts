/**
 * What this package relies on to start an agent under the agent that gave out its task when that one may have been put
 * away: `ctx.subagents.maintain` around `startActivation`, with the subagent runtime, agent loop and Session storage
 * that a run uses, and a scripted model.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentRuntime, { SubagentError } from '@deepseek-ai/dsh-subagent'
import type { SubagentActivation, SubagentActivationSpec, SubagentPromptRequest } from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TestSessionQuery } from '../../../subagent/subagent/tests/test-session-query.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'

const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A promise the test settles. The clean-up settles it too, so that a failed test leaves nothing waiting on it. */
function gate(): PromiseWithResolvers<void> {
  const held: PromiseWithResolvers<void> = Promise.withResolvers()
  cleanups.push(() => { held.resolve() })
  return held
}

interface Reply {
  readonly chunks: StreamChunk[]
  /** The model answers once this has settled. */
  readonly after?: Promise<void>
}

/** A model with its own replies for each Session: agents at work at the same time cannot take each other's. */
class RepliesBySession extends LlmAdapter {
  private readonly requests: GenerateOptions[] = []
  private readonly replies = new Map<string, Reply[]>()

  script(session: SessionId, ...replies: Reply[]): void {
    this.replies.set(session, [...this.replies.get(session) ?? [], ...replies])
  }

  /** The requests of one Session, the oldest first. */
  of(session: SessionId): GenerateOptions[] {
    return this.requests.filter(request => request.sessionId === session)
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const reply = this.replies.get(options.sessionId ?? '')?.shift()
    if (reply === undefined) throw new Error(`the test has no reply left for ${options.sessionId ?? 'a request without a Session'}`)
    await reply.after
    yield * reply.chunks
  }
}

const { signal } = new AbortController()

function id(value: string): SessionId {
  return brandString<SessionId>(value)
}

function spec(parent: Agent, name: string, childId = id(name)): SubagentActivationSpec {
  return {
    provider: 'spawn', label: name, name, childId, parent, signal, delivery: 'caller',
    prompt: [{ type: 'text', text: `the task of ${name}` }],
  }
}

function messageTo(childSessionId: SessionId, text: string): SubagentPromptRequest {
  return {
    requestId: brandString<SubagentPromptRequest['requestId']>(`request: ${text}`),
    childSessionId,
    delivery: 'steer',
    content: [{ type: 'text', text }],
  }
}

/** What was said to an agent and by it, as its model gets it, without the system prompt and what the loop adds. */
function conversation(request: GenerateOptions): string[] {
  return request.messages
    .filter(message => message.role === 'assistant' || (message.role === 'user' && message.source?.kind !== 'runtime-context'))
    .map(message => message.content.map(block => block.type === 'text' ? block.text : '').join(''))
}

async function setup(maxActiveSubagents = 8) {
  const folder = await mkdtemp(join(tmpdir(), 'planned-teams-start-under-parent-'))
  cleanups.push(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: folder })
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents })
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  const model = new RepliesBySession()
  ctx.llm.registerAdapter(['mock'], model)
  const root = await ctx.agentLoop.create(id('root'), { provider: 'mock', model: 'mock' })

  /** What the runtime announced, in order. */
  const announced: string[] = []
  ctx.on('agent/created', ({ agent, source }) => { announced.push(`created ${agent.id} (${source})`) })
  ctx.on('agent/disposed', ({ agent }) => { announced.push(`disposed ${agent.id}`) })
  ctx.on('subagent/start', (run) => { announced.push(`start ${run.id}`) })
  ctx.on('subagent/end', (run) => { announced.push(`end ${run.id}`) })

  /** Change something with an agent of the tree, live or put away, on the authority of the root. */
  const maintain = <T>(agentId: SessionId, change: (agent: Agent) => T | Promise<T>): Promise<T> =>
    ctx.subagents.maintain(agentId, { kind: 'ancestor', agent: root }, signal, change)

  return {
    ctx,
    root,
    model,
    announced,
    maintain,
    /** The call under test. */
    startUnder: (parentId: SessionId, name: string, childId = id(name)): Promise<SubagentActivation> =>
      maintain(parentId, parent => ctx.subagents.startActivation(spec(parent, name, childId))),
    /** Start an agent of the root that ends its first turn at once, and wait until it has been put away. */
    putAway: async (name: string): Promise<SessionId> => {
      model.script(id(name), { chunks: textResponse(`${name} is done`) })
      const { childId, result } = await ctx.subagents.startActivation(spec(root, name))
      await result
      expect(ctx.agents.get(childId)).toBeUndefined()
      announced.splice(0)
      return childId
    },
    /** Settles when the agent is next put away after work; being brought back for a change does not count. */
    endOf: (agentId: SessionId): Promise<void> => new Promise((resolve) => {
      ctx.on('subagent/end', (run) => { if (run.id === agentId) resolve() })
    }),
  }
}

/** A tree with one place, which `busy` has until `free` is called, and a manager that was put away. */
async function setupFull() {
  const world = await setup(1)
  const manager = await world.putAway('manager')
  const working = gate()
  world.model.script(id('busy'), { chunks: textResponse('busy is done'), after: working.promise })
  const busy = await world.ctx.subagents.startActivation(spec(world.root, 'busy'))
  expect(world.ctx.subagents.capacityOf(world.root)).toEqual({ running: 1, limit: 1 })
  return {
    ...world,
    manager,
    free: async (): Promise<void> => {
      working.resolve()
      await busy.result
    },
  }
}

describe('a start under an agent that may have been put away', () => {
  it('brings the parent back for the start alone, without a turn, and puts it away again', async () => {
    const { ctx, root, model, announced, startUnder, putAway } = await setup()
    const manager = await putAway('manager')
    const working = gate()
    model.script(id('worker'), { chunks: textResponse('worker is done'), after: working.promise })

    const worker = await startUnder(manager, 'worker')

    expect(announced).toEqual(['created manager (resume)', 'created worker (startup)', 'start worker', 'disposed manager'])
    expect(ctx.agents.get(manager)).toBeUndefined()
    expect(ctx.sessions.get(manager)).toBeUndefined()
    expect(ctx.subagents.capacityOf(root).running).toBe(1)
    expect(worker.name).toBe('manager/worker')
    expect(ctx.subagents.namesOf(ctx.agents.get(worker.childId)!)).toEqual({ self: 'manager/worker', parent: 'manager' })

    working.resolve()
    await expect(worker.result).resolves.toEqual({ output: [{ type: 'text', text: 'worker is done' }], stopReason: 'completed' })
    expect(model.of(manager)).toHaveLength(1)
    await expect(ctx.subagents.resolveName(root, 'manager/worker', signal)).resolves.toBe(worker.childId)
  })

  it('uses a parent in the middle of a turn as it is and leaves its turn alone', async () => {
    const { ctx, root, model, announced, startUnder } = await setup()
    const inTool = gate()
    const toolMayEnd = gate()
    ctx.tools.register(defineTool({
      name: 'work',
      description: 'Work.',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {} },
        render: () => [{ type: 'text', text: 'worked' }],
      },
      async execute() {
        inTool.resolve()
        await toolMayEnd.promise
        return {}
      },
    }))
    model.script(id('manager'), { chunks: toolCallResponse('call-1', 'work', {}) }, { chunks: textResponse('manager is done') })
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    const manager = await ctx.subagents.startActivation(spec(root, 'manager'))
    await inTool.promise
    const live = ctx.agents.get(manager.childId)
    announced.splice(0)

    const worker = await startUnder(manager.childId, 'worker')

    expect(worker.name).toBe('manager/worker')
    await expect(worker.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(announced).toEqual(['created worker (startup)', 'start worker', 'disposed worker', 'end worker'])
    expect(ctx.agents.get(manager.childId)).toBe(live)
    expect(live?.status).toBe('running')

    toolMayEnd.resolve()
    await expect(manager.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(model.of(manager.childId)).toHaveLength(2)
  })

  it('starts two agents under one put-away parent at the same time, bringing it back once for each', async () => {
    const { model, announced, startUnder, putAway } = await setup()
    const manager = await putAway('manager')
    model.script(id('one'), { chunks: textResponse('one is done') })
    model.script(id('two'), { chunks: textResponse('two is done') })

    const started = await Promise.all([startUnder(manager, 'one'), startUnder(manager, 'two')])

    expect(started.map(agent => agent.name)).toEqual(['manager/one', 'manager/two'])
    const results = await Promise.all(started.map(agent => agent.result))
    expect(results.map(result => result.output)).toEqual([
      [{ type: 'text', text: 'one is done' }],
      [{ type: 'text', text: 'two is done' }],
    ])
    expect(announced.filter(line => line.includes('manager'))).toEqual([
      'created manager (resume)', 'disposed manager', 'created manager (resume)', 'disposed manager',
    ])
  })

  it('fails while no place is free, though the parent needs none, and starts the same agent once one is', async () => {
    const { ctx, model, maintain, startUnder, manager, free } = await setupFull()
    await expect(maintain(manager, parent => parent.id)).resolves.toBe(manager)

    const refused = startUnder(manager, 'worker')

    await expect(refused).rejects.toBeInstanceOf(SubagentError)
    await expect(refused).rejects.toMatchObject({ code: 'ACTIVATION_LIMIT_REACHED' })
    expect(ctx.agents.get(manager)).toBeUndefined()

    await free()
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    const worker = await startUnder(manager, 'worker')
    expect(worker.name).toBe('manager/worker')
    await expect(worker.result).resolves.toMatchObject({ stopReason: 'completed' })
  })

  it('leaves the parent able to take a message and a turn while the new agent is still at work', async () => {
    const { ctx, model, startUnder, putAway, endOf } = await setup()
    const manager = await putAway('manager')
    const working = gate()
    model.script(id('worker'), { chunks: textResponse('worker is done'), after: working.promise })
    model.script(manager, { chunks: textResponse('manager has read it') })
    const worker = await startUnder(manager, 'worker')
    const atWork = ctx.agents.get(worker.childId)

    const ended = endOf(manager)
    await ctx.subagents.prompt(messageTo(manager, 'How far are you?'), signal)
    await ended

    expect(model.of(manager).map(conversation)).toEqual([
      ['Agent lead sent a message: the task of manager'],
      ['Agent lead sent a message: the task of manager', 'manager is done', 'How far are you?'],
    ])
    expect(ctx.agents.get(worker.childId)).toBe(atWork)
    expect(atWork?.status).toBe('running')
    working.resolve()
    await expect(worker.result).resolves.toMatchObject({ stopReason: 'completed' })
  })

  it('leaves the new agent able to come back with its whole conversation after it was put away', async () => {
    const { ctx, model, startUnder, putAway, endOf } = await setup()
    const manager = await putAway('manager')
    model.script(id('worker'), { chunks: textResponse('worker is done') }, { chunks: textResponse('worker has gone on') })
    const worker = await startUnder(manager, 'worker')
    await worker.result
    expect(ctx.agents.get(worker.childId)).toBeUndefined()

    const ended = endOf(worker.childId)
    await ctx.subagents.prompt(messageTo(worker.childId, 'One thing is missing.'), signal)
    await ended

    expect(model.of(worker.childId).map(conversation)).toEqual([
      ['Agent manager sent a message: the task of worker'],
      ['Agent manager sent a message: the task of worker', 'worker is done', 'One thing is missing.'],
    ])
    expect(ctx.agents.get(manager)).toBeUndefined()
    expect(model.of(manager)).toHaveLength(1)
  })

  it('waits for a parent that is just being put away and then brings it back', async () => {
    const { ctx, root, model, announced, startUnder } = await setup()
    model.script(id('manager'), { chunks: textResponse('manager is done') })
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    const starting = Promise.withResolvers<SubagentActivation>()
    ctx.once('agent/disposed', ({ agent }) => { starting.resolve(startUnder(agent.id, 'worker')) })

    await ctx.subagents.startActivation(spec(root, 'manager'))
    const worker = await starting.promise

    expect(worker.name).toBe('manager/worker')
    await expect(worker.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(announced.filter(line => line.includes('manager'))).toEqual([
      'created manager (startup)', 'start manager', 'disposed manager', 'end manager', 'created manager (resume)', 'disposed manager',
    ])
  })

  it('brings back the direct parent alone when everybody above the new agent was put away', async () => {
    const { model, announced, startUnder, putAway } = await setup()
    const manager = await putAway('manager')
    model.script(id('foreman'), { chunks: textResponse('foreman is done') })
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    const foreman = await startUnder(manager, 'foreman')
    await foreman.result
    announced.splice(0)

    const worker = await startUnder(foreman.childId, 'worker')

    expect(worker.name).toBe('manager/foreman/worker')
    await expect(worker.result).resolves.toMatchObject({ stopReason: 'completed' })
    expect(announced.filter(line => line.startsWith('created'))).toEqual(['created foreman (resume)', 'created worker (startup)'])
  })
})

describe('what a start under a put-away agent has to allow for', () => {
  it('has the activation inside the change, while the call may return only after the new agent has ended', async () => {
    const { ctx, model, maintain, putAway, endOf } = await setup()
    const manager = await putAway('manager')
    const mayAnswer = gate()
    model.script(id('worker'), { chunks: textResponse('worker is done'), after: mayAnswer.promise })
    const order: string[] = []
    const ended = endOf(id('worker')).then(() => { order.push('worker ended') })
    // Storing the parent's log takes longer than the turn of the new agent.
    ctx.on('session/flush', async (session) => { if (session.id === manager) await ended })

    await maintain(manager, async (parent) => {
      const worker = await ctx.subagents.startActivation(spec(parent, 'worker'))
      order.push(`has ${worker.name}`)
      mayAnswer.resolve()
    })
    order.push('returned')

    expect(order).toEqual(['has manager/worker', 'worker ended', 'returned'])
  })

  it('rejects although the new agent is at work when the log of the parent cannot be stored', async () => {
    const { ctx, model, maintain, startUnder, putAway } = await setup()
    const manager = await putAway('manager')
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    ctx.on('session/flush', (session) => { if (session.id === manager) throw new Error('the disk is full') })
    const started: SubagentActivation[] = []

    await expect(maintain(manager, async (parent) => {
      started.push(await ctx.subagents.startActivation(spec(parent, 'worker')))
    })).rejects.toThrow('the disk is full')

    await expect(started[0]!.result).resolves.toMatchObject({ stopReason: 'completed' })
    await expect(startUnder(manager, 'worker-2', id('worker'))).rejects.toMatchObject({ code: 'DUPLICATE_CHILD' })
  })

  it('holds back messages to the parent until the change is over, so the change must not wait for one', async () => {
    const { ctx, model, maintain, putAway, endOf } = await setup()
    const manager = await putAway('manager')
    model.script(id('worker'), { chunks: textResponse('worker is done') })
    model.script(manager, { chunks: textResponse('manager has read it') })
    const order: string[] = []
    const ended = endOf(manager)

    const { accepted } = await maintain(manager, async (parent) => {
      const message = ctx.subagents.prompt(messageTo(manager, 'Hurry.'), signal).then(() => { order.push('message accepted') })
      const worker = await ctx.subagents.startActivation(spec(parent, 'worker'))
      await worker.result
      order.push('worker ended')
      return { accepted: message }
    })
    await accepted
    await ended

    expect(order).toEqual(['worker ended', 'message accepted'])
  })

  it('has the limit only as the cause when a message to a put-away agent finds no place free', async () => {
    const { ctx, model, manager, free, endOf } = await setupFull()

    const refused = ctx.subagents.prompt(messageTo(manager, 'Go on.'), signal)

    await expect(refused).rejects.not.toBeInstanceOf(SubagentError)
    await expect(refused).rejects.toMatchObject({
      code: 'subagent/delivery-unavailable',
      cause: { code: 'ACTIVATION_LIMIT_REACHED' },
    })

    await free()
    model.script(manager, { chunks: textResponse('manager has gone on') })
    const ended = endOf(manager)
    await ctx.subagents.prompt(messageTo(manager, 'Go on.'), signal)
    await ended
    expect(model.of(manager)).toHaveLength(2)
  })
})
