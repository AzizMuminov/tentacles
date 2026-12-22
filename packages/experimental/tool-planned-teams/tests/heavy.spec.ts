import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHeavy } from '../src/heavy.ts'
import type { Rank } from '../src/places.ts'
import { colony, gate, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Colony } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const RULES = [{ tool: /^(render|background)$/, command: undefined }]

/** A run with a heavy tool `render` that ends when the test says so. */
async function studio(): Promise<{ readonly run: Colony; readonly started: string[]; readonly end: (picture: string) => void }> {
  const run = await colony()
  const started: string[] = []
  const ends = new Map<string, () => void>()
  run.ctx.tools.register(defineTool({
    name: 'render',
    description: 'Render a picture.',
    parameters: { picture: { type: 'string', description: 'Its name.', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute: async ({ picture }) => {
      started.push(picture)
      await new Promise<void>((resolve) => { ends.set(picture, resolve) })
      return picture
    },
    isConcurrencySafe: () => true,
  }))
  return {
    run,
    started,
    end: (picture) => {
      const end = ends.get(picture)
      if (end === undefined) throw new Error(`${picture} is not being rendered`)
      end()
    },
  }
}

let calls = 0

/** Let an agent call a tool. */
async function use(run: Colony, agent: Agent, name: string, args: object, signal = new AbortController().signal): Promise<boolean> {
  calls += 1
  const batch = await run.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`call-${calls}`), name, arguments: JSON.stringify(args) }], signal, agent,
  })
  return batch.results[0]?.result.isError !== true
}

const life = new AbortController().signal

/** An agent below the first one that is at work until the run is taken down. */
async function drawer(run: Colony): Promise<Agent> {
  const made = Promise.withResolvers<Agent>()
  run.ctx.on('agent/created', ({ agent }) => { made.resolve(agent) })
  run.cast.play('drawer', async function* () { yield* workUntilOpen(gate()) })
  await run.ctx.subagents.startActivation({
    provider: 'spawn', parent: run.root, childId: brandString<SessionId>('drawer'), name: 'drawer', label: 'drawer', delivery: 'caller',
    signal: life, prompt: [{ type: 'text', text: 'Draw the maps.' }],
  })
  return made.promise
}

/** Long enough for a call to start that is not held back. */
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30))

describe('a heavy command', { timeout: TIME }, () => {
  it('waits for a place', async () => {
    const { run, started, end } = await studio()
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    const first = use(run, run.root, 'render', { picture: 'one' })
    await until(() => started.includes('one'), 'the first picture is rendered')
    const second = use(run, run.root, 'render', { picture: 'two' })
    expect(await use(run, run.root, 'look', {})).toBe(true)
    await pause()
    expect(started).toEqual(['one'])
    expect({ taken: places.taken, waiting: places.waiting }).toEqual({ taken: 1, waiting: 1 })
    end('one')
    expect(await first).toBe(true)
    await until(() => started.includes('two'), 'the second picture is rendered')
    end('two')
    expect(await second).toBe(true)
    expect(places.taken).toBe(0)
  })

  it('leaves the line when its call is ended', async () => {
    const { run, started, end } = await studio()
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    const first = use(run, run.root, 'render', { picture: 'one' })
    await until(() => started.includes('one'), 'the first picture is rendered')
    const ended = new AbortController()
    const second = use(run, run.root, 'render', { picture: 'two' }, ended.signal)
    await until(() => places.waiting === 1, 'the second waits')
    ended.abort()
    expect(await second).toBe(false)
    expect(places.waiting).toBe(0)
    end('one')
    await first
    expect(started).toEqual(['one'])
  })

  it('goes before those whose agent stands behind in the line', async () => {
    const { run, started, end } = await studio()
    let rank: Rank | undefined = [1, 0]
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }, () => rank)
    const all = [use(run, run.root, 'render', { picture: 'one' })]
    await until(() => started.includes('one'), 'the first picture is rendered')
    for (const [picture, place] of [['last', undefined], ['third', [1, 5]], ['second', [1, 2]]] as const) {
      const { waiting } = places
      rank = place
      all.push(use(run, run.root, 'render', { picture }))
      await until(() => places.waiting > waiting, `${picture} waits`)
    }
    for (const picture of ['one', 'second', 'third', 'last']) {
      await until(() => started.includes(picture), `${picture} is rendered`)
      end(picture)
    }
    await Promise.all(all)
    expect(started).toEqual(['one', 'second', 'third', 'last'])
  })

  it('that goes on in the background keeps its place until it has ended', async () => {
    const { run, started, end } = await studio()
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    expect(await use(run, await drawer(run), 'background', { job: 'film' })).toBe(true)
    expect(places.taken).toBe(1)
    const picture = use(run, run.root, 'render', { picture: 'one' })
    await pause()
    expect(started).toEqual([])
    run.endJob('film')
    await until(() => started.includes('one'), 'the picture is rendered')
    end('one')
    await picture
    expect(places.taken).toBe(0)
  })

  it('that the first agent leaves running keeps no place, because nobody could end it while the plan is worked on', async () => {
    const { run, started, end } = await studio()
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    expect(await use(run, run.root, 'background', { job: 'film' })).toBe(true)
    expect(places.taken).toBe(0)
    const picture = use(run, run.root, 'render', { picture: 'one' })
    await until(() => started.includes('one'), 'the picture is rendered beside it')
    expect(places.taken).toBe(1)
    end('one')
    await picture
  })

  it('that goes on in the background keeps no place when its call has none, or when no call started it', async () => {
    const { run, started, end } = await studio()
    const rules = [{ tool: /^(render|preview)$/, command: undefined }]
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    run.ctx.tools.register(defineTool({
      name: 'preview',
      description: 'Show the page.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      execute: async () => {
        const { id: owner, session } = run.root
        session.append('job/registered', { jobId: brandString<JobId>('server'), owner, kind: 'shell', label: 'server', startedAt: 0 })
        return 'done'
      },
    }))
    // What a listener of a Session throws is only logged.
    const warn = vi.spyOn(run.ctx.logger, 'warn')
    expect(await use(run, run.root, 'background', { job: 'film' })).toBe(true)
    expect(await use(run, run.root, 'preview', {})).toBe(true)
    expect(warn).not.toHaveBeenCalled()
    expect(places.taken).toBe(0)
    const picture = use(run, run.root, 'render', { picture: 'one' })
    await until(() => started.includes('one'), 'the picture is rendered beside both')
    end('one')
    await picture
  })

  it('that a program runs inside a heavy call uses the place of that call', async () => {
    const { run } = await studio()
    const rules = [{ tool: /^program$/, command: undefined }, ...RULES]
    const { places } = createHeavy({ ctx: run.ctx, life }, { count: 1, rules, freeMemoryPercent: 10, pollMs: 5 }, () => undefined)
    const agent = await drawer(run)
    const inner = brandString<ToolCallId>('inner')
    const jobId = brandString<JobId>('film')
    run.ctx.tools.register(defineTool({
      name: 'program',
      description: 'Run a program.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      execute: async (_args, exec) => {
        const { rootCallId, signal } = exec
        const token = Symbol('inner') as ToolExecutionToken
        // As the registry dispatches what a program calls.
        const execution = { callId: inner, rootCallId, token, name: 'render', arguments: {}, signal, agent }
        await run.ctx.waterfall(scopeTarget(run.ctx.tools, agent), 'tools/execute', execution, () => {
          const toolCall = { callId: inner, rootCallId }
          agent.session.append('job/registered', { jobId, owner: agent.id, kind: 'shell', label: 'film', startedAt: 0, toolCall })
          return Promise.resolve({ isError: false as const, value: '', content: [] })
        })
        return 'done'
      },
    }))
    expect(await use(run, agent, 'program', {})).toBe(true)
    // The job the inner call started belongs to the program's call, which holds the place.
    expect(places.taken).toBe(1)
    agent.session.append('job/settled', {
      jobId, owner: agent.id, kind: 'shell', label: 'film', startedAt: 0, finishedAt: 1,
      status: 'completed', cause: 'producer', producerReported: true,
    })
    expect(places.taken).toBe(0)
  })

  it('does not start while memory is short, unless no other runs', async () => {
    const { run, started, end } = await studio()
    let free: number | undefined = 5
    const spec = { count: 2, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }
    createHeavy({ ctx: run.ctx, life }, spec, () => undefined, () => Promise.resolve(free))
    const all = [use(run, run.root, 'render', { picture: 'one' }), use(run, run.root, 'render', { picture: 'two' })]
    await until(() => started.length === 1, 'one picture is rendered')
    await pause()
    expect(started).toHaveLength(1)
    free = undefined
    await until(() => started.length === 2, 'the other one too')
    end('one')
    end('two')
    await Promise.all(all)
  })

  it('runs beside another one while this computer has as much memory free as is set', async () => {
    const { run, started, end } = await studio()
    createHeavy({ ctx: run.ctx, life }, { count: 2, rules: RULES, freeMemoryPercent: 0, pollMs: 5 }, () => undefined)
    const all = [use(run, run.root, 'render', { picture: 'one' }), use(run, run.root, 'render', { picture: 'two' })]
    await until(() => started.length === 2, 'both pictures are rendered')
    end('one')
    end('two')
    await Promise.all(all)
  })

  it('runs alone when the system does not say how much memory is free', async () => {
    const { run, started, end } = await studio()
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    const spec = { count: 2, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }
    createHeavy({ ctx: run.ctx, life }, spec, () => undefined, () => Promise.reject(new Error('no answer')))
    const all = [use(run, run.root, 'render', { picture: 'one' }), use(run, run.root, 'render', { picture: 'two' })]
    await until(() => started.length === 1, 'one picture is rendered')
    await pause()
    expect(started).toHaveLength(1)
    end(started[0] ?? '')
    await until(() => started.length === 2, 'the other one is rendered afterwards')
    end(started[1] ?? '')
    await Promise.all(all)
    expect(warn.mock.calls.filter(([line]) => String(line).includes('how much memory is free is not known'))).toHaveLength(1)
  })
})

describe('the shell of a joining command', { timeout: TIME }, () => {
  it('runs each command in a place and gives it back when the command has ended or could not start', async () => {
    const run = await colony()
    const heavy = { count: 1, rules: RULES, freeMemoryPercent: 10, pollMs: 5 }
    const { places, shell } = createHeavy({ ctx: run.ctx, life }, heavy, () => undefined)
    const ends: (() => void)[] = []
    const spec = run.ctx.shell.resolve({ command: 'true', workdir: run.folder })
    const wrapped = shell({
      resolve: request => run.ctx.shell.resolve(request),
      execute: async (one: ShellExecSpec) => {
        if (ends.length === 1) throw new Error('no shell')
        const execution = await run.ctx.shell.execute(one)
        await new Promise<void>((resolve) => { ends.push(resolve) })
        return execution
      },
    })
    expect(wrapped.resolve({ command: 'true', workdir: run.folder })).toEqual(spec)
    const first = wrapped.execute(spec)
    await until(() => ends.length === 1, 'the first command runs')
    expect(places.taken).toBe(1)
    const second = wrapped.execute(spec)
    ends[0]?.()
    await (await first).result()
    await expect(second).rejects.toThrow('no shell')
    expect(places.taken).toBe(0)
  })
})
