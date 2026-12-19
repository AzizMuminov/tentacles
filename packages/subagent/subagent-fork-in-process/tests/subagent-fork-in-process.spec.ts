import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import { mountLocalActivations, startTestActivation as start } from '../../subagent/tests/local-activation.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import * as fork from '../src/index.ts'
import { STRUCTURED_OUTPUT_TOOL } from '@deepseek-ai/dsh-subagent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'

type Script = ConstructorParameters<typeof MockAdapter>[0]

/** A bare `stop` finish that streams no content → the turn ends `completed`
 * with NO `assistant/message` of its own. */
const emptyStop: StreamChunk[] = [{ type: 'finish', reason: { kind: 'stop' } }]

/**
 * Drives the REAL fork backend with a real loop + scripted mock MODEL.
 */
async function setup(script: Script) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  await mountLocalActivations(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(fork, { providerName: 'fork' })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
  const parent = await ctx.agentLoop.create(brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, parent }
}

function text(blocks: readonly { type: string; text?: string }[]): string {
  return blocks.filter(b => b.type === 'text').map(b => b.text).join('')
}

describe('dsh-subagent-fork-in-process', () => {
  it('emits subagent/start only after the seeded child is published', async () => {
    const { ctx, parent } = await setup([textResponse('child answer')])
    let childAtStart: ReturnType<typeof ctx.agents.get>
    ctx.on('subagent/start', (info) => {
      if (info.provider === 'fork') childAtStart = ctx.agents.get(info.id)
    })

    const starting = start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    expect(childAtStart).toBeUndefined()
    const run = await starting
    expect(childAtStart).toBe(ctx.agents.get(run.id))
    expect(childAtStart?.id).toBe(run.id)

    await run.result
    await run.dispose()
  })

  it('forks an UNSEEDED (fresh) child when the parent has no completed turn', async () => {
    const { ctx, parent } = await setup([textResponse('fresh child')])
    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(text(result.output)).toBe('fresh child')
    const child = run.localAgent
    // Only the child's own turn — no seeded parent turns.
    expect(child.session.snapshotEvents().filter(e => e.type === 'turn/end')).toHaveLength(1)
    expect(child.session.header.isSeeded).toBe(false)
    expect(child.session.inheritedEventCount).toBe(0)
    await run.dispose()
  })

  it('seeds every completed parent turn through the last turn/end', async () => {
    const { ctx, parent } = await setup([textResponse('first'), textResponse('second'), textResponse('child')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q1' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q2' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentPrefixLen = parent.session.snapshotEvents().length

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    await run.result
    const child = run.localAgent
    expect(child.session.header.isSeeded).toBe(true)
    expect(child.session.inheritedEventCount).toBe(parentPrefixLen)
    expect(child.session.snapshotEvents().slice(0, parentPrefixLen).at(-1)?.type).toBe('turn/end')
    expect(child.session.snapshotEvents().slice(0, parentPrefixLen).filter(e => e.type === 'turn/end')).toHaveLength(2)
    await run.dispose()
  })

  it('seeds the child with the parent\'s completed-turn prefix (child inherits context)', async () => {
    const { ctx, parent } = await setup([textResponse('parent answer'), textResponse('child answer')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentPrefixLen = parent.session.snapshotEvents().length

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child question' }], parent })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(text(result.output)).toBe('child answer')

    const child = run.localAgent
    // The child's log STARTS with the parent's prefix (seeded), then its own turn.
    expect(child.session.snapshotEvents().length).toBeGreaterThan(parentPrefixLen)
    // The seeded prefix carried the parent's user message.
    const seededUser = child.session.snapshotEvents().slice(0, parentPrefixLen).find(e => e.type === 'user/message')
    expect(seededUser).toBeDefined()
    // Lineage stamped.
    expect(child.session.header.parentSession).toBe(parent.session.header.id)
    // Logical metadata records lineage while Session state retains the exact
    // inherited cut for reload and replay.
    expect(child.session.header.isSeeded).toBe(true)
    expect(child.session.inheritedEventCount).toBe(parentPrefixLen)
    await run.dispose()
  })

  it('produces a balanced seed: forking mid-turn excludes the open turn', async () => {
    // Drive the parent so it has one completed turn, then start a SECOND turn that is still
    // open (a hanging model call), and fork while it's in flight. The seed must stop after the
    // balanced first turn.
    const { ctx, parent } = await setup([textResponse('done'), 'hang', textResponse('child')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q1' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    // Start a second turn that hangs (open turn/start + open step, never ends).
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'q2' }], source: { kind: 'user' } }))
    await new Promise(r => setTimeout(r, 20)) // let the hanging turn open

    // Forking now must NOT throw (the open second turn is excluded from the seed).
    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(text(result.output)).toBe('child')

    const child = run.localAgent
    // The child's seed has exactly the ONE completed parent turn (the open one excluded).
    const seedTurnEnds = child.session.snapshotEvents().filter(e => e.type === 'turn/end')
    // 1 from the seeded parent turn + 1 from the child's own completed turn.
    expect(seedTurnEnds.length).toBe(2)

    parent.cancel({ kind: 'user' })
    await run.dispose()
  })

  it('captures structured output through the shipped plugin (seeded child, driver runtime)', async () => {
    const { ctx, parent } = await setup([
      textResponse('parent turn'),
      toolCallResponse('c1', STRUCTURED_OUTPUT_TOOL, { answer: 9 }),
    ])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'warm up' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const run = await start(ctx, 'fork', {
      prompt: [{ type: 'text', text: 'report structured' }],
      parent,
      outputSchema: { type: 'object', properties: { answer: { type: 'number' } }, required: ['answer'] },
    })
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(result.structured).toEqual({ answer: 9 })
    expect(ctx.tools.get(STRUCTURED_OUTPUT_TOOL)).toBeUndefined()
    await run.dispose()
  })

  it('does NOT return the seeded parent output when the child produces no message of its own', async () => {
    // `readResult` must scan only child-owned events after the seed. The child emits no assistant
    // message, so scanning the whole log would incorrectly return the parent's distinctive text.
    const { ctx, parent } = await setup([textResponse('parent stale'), emptyStop])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child question' }], parent })
    const result = await run.result
    // The child completed its own (empty) turn — completed, but with NO output
    // borrowed from the seeded parent prefix.
    expect(result.stopReason).toBe('completed')
    expect(result.output).toEqual([])
    await run.dispose()
  })

  it('with cut: step, a child started from a tool call inherits the parent\'s open turn up to the in-flight reply', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await mountLocalActivations(ctx)
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(fork, { providerName: 'copy', cut: 'step' })
    const adapter = new MockAdapter([
      toolCallResponse('c1', 'note', { text: 'first step' }),
      toolCallResponse('c2', 'copy_me', { task: 'child task' }),
      // The copy's own turn: it copies itself once more, then answers.
      toolCallResponse('c3', 'copy_me', { task: 'grandchild task' }),
      textResponse('grandchild answer'),
      textResponse('child answer'),
      textResponse('parent answer'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const children: Agent[] = []
    ctx.tools.register(defineTool({
      name: 'note',
      description: 'Record a note.',
      parameters: { text: { type: 'string', required: true } },
      output: { schema: { type: 'object', additionalProperties: false, properties: { said: { type: 'string', required: true } } }, render: (_args, value) => [{ type: 'text', text: value.said }] },
      execute: args => Promise.resolve({ said: `noted ${args.text}` }),
    }))
    ctx.tools.register(defineTool({
      name: 'copy_me',
      description: 'Start a copy of the caller.',
      parameters: { task: { type: 'string', required: true } },
      output: { schema: { type: 'object', additionalProperties: false, properties: { said: { type: 'string', required: true } } }, render: (_args, value) => [{ type: 'text', text: value.said }] },
      async execute(args, exec) {
        const run = await start(ctx, 'copy', { prompt: [{ type: 'text', text: args.task }], parent: exec.agent! })
        children.push(run.localAgent)
        const result = await run.result
        return { said: `copy said: ${text(result.output)}` }
      },
    }))
    const parent = await ctx.agentLoop.create(brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'parent question' }], source: { kind: 'user' } }))
    await parent.whenIdle()

    const said = (index: number) => adapter.requests[index]!.messages.map(message => `${message.role}: ${JSON.stringify(message.content)}`)
    expect(adapter.requests).toHaveLength(6)
    // The copy is sent what the parent had been sent when it wrote the copying message, then its task.
    expect(said(2).slice(0, said(1).length)).toEqual(said(1))
    expect(said(2)[said(1).length]).toBe('user: [{"type":"text","text":"Agent lead sent a message: "},{"type":"text","text":"child task"}]')
    expect(said(2).join('\n')).not.toContain('copy_me')
    expect(adapter.requests[2]!.tools?.map(tool => tool.name)).toEqual(adapter.requests[1]!.tools?.map(tool => tool.name))
    // A copy's copy inherits both tasks.
    expect(said(3).join('\n')).toContain('child task')
    expect(said(3).at(-1)).toContain('grandchild task')
    expect(said(4).at(-1)).toBe('tool: [{"type":"text","text":"copy said: grandchild answer"}]')
    expect(said(5).at(-1)).toBe('tool: [{"type":"text","text":"copy said: child answer"}]')

    const [child] = children
    const events = child!.session.snapshotEvents()
    const cut = child!.session.inheritedEventCount
    expect(child!.session.header.isSeeded).toBe(true)
    // The inherited prefix ends inside the parent's second step; the closers follow the cut.
    expect(events.slice(0, cut).map(event => event.type)).toEqual(parent.session.snapshotEvents().slice(0, cut).map(event => event.type))
    expect(events.slice(cut, cut + 3).map(event => event.type)).toEqual(['session/end-seed', 'step/end', 'turn/end'])
    expect(events[cut + 2]).toMatchObject({ type: 'turn/end', data: { turn: 1, reason: { kind: 'forked' } } })
    expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  })

  it('with cut: step, a parent with no reply in flight passes on its whole log, and nothing before its first turn', async () => {
    const ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await mountLocalActivations(ctx)
    await ctx.plugin(AgentLoop, {})
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(fork, { providerName: 'copy', cut: 'step' })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('fresh copy'), textResponse('parent turn'), textResponse('seeded copy')]))
    const idle = await ctx.agentLoop.create(brandString<SessionId>('idle-parent'), { provider: 'mock', model: 'mock' })
    const parent = await ctx.agentLoop.create(brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })

    const fresh = await start(ctx, 'copy', { prompt: [{ type: 'text', text: 'copy q' }], parent: idle })
    await fresh.result
    expect(fresh.localAgent.session.header.isSeeded).toBe(false)
    expect(fresh.localAgent.session.inheritedEventCount).toBe(0)
    await fresh.dispose()

    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const parentEvents = parent.session.snapshotEvents()
    const seeded = await start(ctx, 'copy', { prompt: [{ type: 'text', text: 'copy q' }], parent })
    await seeded.result
    const events = seeded.localAgent.session.snapshotEvents()
    expect(seeded.localAgent.session.inheritedEventCount).toBe(parentEvents.length)
    expect(events.slice(0, parentEvents.length).map(event => event.type)).toEqual(parentEvents.map(event => event.type))
    expect(events[parentEvents.length - 1]?.type).toBe('turn/end')
    expect(events[parentEvents.length]?.type).toBe('session/end-seed')
    await seeded.dispose()
  })

  it('advertises every start-time capability', async () => {
    const { ctx } = await setup([])
    expect(ctx.subagents.getProvider('fork')!.capabilities).toEqual({
      agentOptions: true,
      agentPreset: false,
      outputSchema: true,
      depthLimit: true,
    })
  })

  it('unregisters the provider when its fiber is disposed (HMR safety)', async () => {
    const ctx = new Context()
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)

    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(AgentRegistry)
    const fiber = await ctx.plugin(fork, { providerName: 'fork' })
    expect(ctx.subagents.getProvider('fork')).toBeDefined()
    await fiber.dispose()
    expect(ctx.subagents.getProvider('fork')).toBeUndefined()
  })

  it('keeps an idle parent\'s events after its last turn out of the seed', async () => {
    const { ctx, parent } = await setup([textResponse('parent turn'), textResponse('child answer')])
    parent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }))
    await parent.whenIdle()
    const lastTurnEnd = parent.session.snapshotEvents().findLast(event => event.type === 'turn/end')!
    parent.session.append('permission/preset', { preset: 'auto' })
    const run = await start(ctx, 'fork', { prompt: [{ type: 'text', text: 'child q' }], parent })
    try {
      await run.result
      expect(run.localAgent.session.inheritedEventCount).toBe(lastTurnEnd.seq + 1)
    } finally {
      await run.dispose()
    }
  })

  it('has the namespace-plugin export shape (no stray default)', () => {
    expect('default' in fork).toBe(false)
    expect(fork.name).toBe('subagent-fork-in-process')
    expect(fork.inject).toEqual(['subagents'])
    const loader = Object.create(Loader.prototype) as Loader
    const unwrapped = loader.unwrapExports(fork) as Record<string, unknown>
    expect(unwrapped).toBe(fork)
    expect(unwrapped.name).toBe('subagent-fork-in-process')
    expect(unwrapped.inject).toEqual(['subagents'])
    expect(typeof unwrapped.apply).toBe('function')
  })
})
