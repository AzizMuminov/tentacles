/**
 * A run of the plugin for tests: the agent loop, subagent runtime and Session storage of a real run, a shell that runs
 * commands, and agents that each follow a script in place of a model.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { Context, Service } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import type { ShellRunResult } from '@deepseek-ai/dsh-shell'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TestSessionQuery } from '../../../subagent/subagent/tests/test-session-query.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import type { CommandShell } from '../src/command.ts'
import * as plugin from '../src/index.ts'
import type { Config } from '../src/settings.ts'
import type { Answer, TeamFile } from '../src/state.ts'

/** One step of an agent: a tool call, or a text that ends its turn. */
export type Act = { readonly tool: string; readonly args: object } | { readonly say: string }

/** What an agent does. Each `yield` is one step, and gives back what the agent is told after it. */
export type Script = AsyncGenerator<Act, void, string>

/** Starts an agent's script with its first message. */
export type Part = (first: string) => Script

/** A tool call as a step. */
export const call = (tool: string, args: object = {}): Act => ({ tool, args })
/** A text as a step. */
export const say = (text: string): Act => ({ say: text })

/** The steps of an agent that works on until it is told something. Gives back what it was told then. */
export async function* workUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  const end = Date.now() + 10_000
  while (Date.now() < end) {
    const heard = yield call('look')
    if (told.test(heard)) return heard
  }
  throw new Error(`the agent was never told ${String(told)}`)
}

/** The steps of an agent that ends its turn and is told something later, as often as it takes to be told what it waits for. */
export async function* restUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  for (let times = 0; times < 20; times += 1) {
    const heard = yield say('I wait.')
    if (told.test(heard)) return heard
  }
  throw new Error(`the agent was never told ${String(told)}`)
}

/** Answers the question what a goal is made of: with what is in it, each a file or a folder. */
export function madeOf(parts: Record<string, 'file' | 'folder'>, together = 'The parts fit each other.'): Part {
  return async function* () {
    const named: Answer['parts'] = Object.entries(parts).map(([name, kind]) => ({ name, finished: `The ${name} can be used.`, kind }))
    yield call('structured_output', { is_file: named.length === 0, parts: named, together: named.length === 0 ? '' : together })
  }
}

/** Hands a result in at once. */
export const maker = (account = 'It is made.'): Part => async function* () { yield call('hand_in', { account }) }

/** Hires for every part, takes every result, and hands the whole in. */
export const manager = (parts: readonly string[]): Part => async function* () {
  // A result can arrive with the answer to any step, so all that is heard is kept.
  let heard = ''
  for (const part of parts) heard += yield call('hire', { goal: `${part}: it can be used.` })
  const taken = new Set<string>()
  while (taken.size < parts.length) {
    const next = [...heard.matchAll(/`([^`]+)` has handed in/g)].map(([, team = '']) => team).find(team => !taken.has(team))
    if (next === undefined) {
      heard += yield say('I wait for them.')
      continue
    }
    taken.add(next)
    heard += yield call('judge', { team: next, found: 'I opened it, and it can be used.', verdict: 'taken' })
  }
  yield* handingInWhenDone()
}

/** Hands in as soon as every hire is done, which can take another message when a planner looks at them too. */
export async function* handingInWhenDone(account = 'The parts are joined.'): AsyncGenerator<Act, void, string> {
  while ((yield call('hand_in', { account })).startsWith('Not handed in')) yield say('I wait.')
}

/** Takes the result it was called for. */
export const content: Part = async function* (first) {
  const team = /`([^`]+)` handed in its result/.exec(first)?.[1]
  if (team !== undefined) yield call('judge', { team, found: 'It is what the user asked for.', verdict: 'taken' })
}

/** The first planner: writes what everybody has to know and what is a folder, and hires for each goal. */
export const planner = (...goals: string[]): Part => async function* () {
  yield call('write', { path: 'colony/JOB.md', text: 'Everything is written in plain words.' })
  yield call('write', { path: 'colony/TEAM-OR-WORKER.md', text: 'A chapter is a file, and a book is a folder.' })
  for (const goal of goals) yield call('hire', { goal })
}

const textsOf = (messages: GenerateOptions['messages']): string =>
  messages.map(message => message.content.map(block => block.type === 'text' ? block.text : '').join('\n')).join('\n\n')

/** Agents by name, each with its script. */
class Cast extends LlmAdapter {
  /** What each agent was told: one entry for each time its model was asked. */
  readonly heard: {
    readonly who: string
    readonly model: string
    readonly text: string
    readonly system: string
    readonly tools: readonly string[]
  }[] = []
  readonly names = new Map<string, string>()
  /** What went wrong in the scripts themselves. */
  readonly faults: unknown[] = []
  private readonly parts: { readonly who: string | RegExp; readonly part: Part }[] = []
  private readonly scripts = new Map<string, Script>()
  private readonly unanswered = new Map<string, number>()
  private calls = 0

  /** Give a part to the next agent with a name; a pattern gives it to every such agent that has no part of its own. */
  play(who: string | RegExp, part: Part): void {
    this.parts.push({ who, part })
  }

  /** Leave the next requests of the agents with a name unanswered. */
  silence(who: string, times: number): void {
    this.unanswered.set(who, times)
  }

  private partOf(name: string): Part {
    const own = this.parts.findIndex(({ who }) => who === name)
    if (own >= 0) return this.parts.splice(own, 1)[0]?.part ?? content
    const found = this.parts.find(({ who }) => typeof who !== 'string' && who.test(name))
    if (found !== undefined) return found.part
    if (name.startsWith('question: ')) return madeOf({})
    if (name.startsWith('planner: ')) return content
    throw new Error(`the test has no part for ${name}`)
  }

  private async next(id: string, who: string, text: string): Promise<IteratorResult<Act, void>> {
    try {
      const known = this.scripts.get(id)
      if (known !== undefined) return await known.next(text)
      const script = this.partOf(who)(text)
      this.scripts.set(id, script)
      return await script.next()
    } catch (error: unknown) {
      this.faults.push(error)
      throw error
    }
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const id = options.sessionId ?? ''
    const who = this.names.get(id) ?? id
    const last = options.messages.findLastIndex(message => message.role === 'assistant')
    const text = textsOf(options.messages.slice(last + 1).filter(message => message.role !== 'system' && (message.role !== 'user' || message.source?.kind !== 'runtime-context')))
    const system = textsOf(options.messages.filter(message => message.role === 'system'))
    const silent = this.unanswered.get(who) ?? 0
    if (silent > 0) {
      this.unanswered.set(who, silent - 1)
      throw new LlmError('The provider has no credit.', 'RATE_LIMIT')
    }
    this.heard.push({ who, model: options.model, text, system, tools: (options.tools ?? []).map(tool => tool.name) })
    const step = await this.next(id, who, text)
    const act = step.done === true ? say('There is nothing left for me to do.') : step.value
    this.calls += 1
    yield * 'say' in act ? textResponse(act.say) : toolCallResponse(`call-${this.calls}`, act.tool, act.args)
  }
}

/** Runs each command with `sh` and collects all it prints; time limits are passed over. */
export const plainShell: CommandShell = {
  resolve: ({ command, workdir = '', timeoutMs = 0, env }) => ({ command, workdir, timeoutMs, onExpiry: 'kill', stdoutMaxBytes: 0, sandboxPolicy: undefined, env }),
  execute: async ({ command, workdir, timeoutMs, env }) => {
    const result = new Promise<ShellRunResult>((resolve) => {
      execFile('sh', ['-c', command], { cwd: workdir, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
        const failed = typeof error?.code === 'number' ? error.code : 1
        resolve({
          exitCode: error === null ? 0 : failed, signal: null, timedOut: false, aborted: false, timeoutMs,
          stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false },
        })
      })
    })
    // A command here is only ever asked for its result.
    return { result: () => result } as never
  },
}

class PlainShell extends Service {
  readonly resolve: CommandShell['resolve'] = request => plainShell.resolve(request)
  readonly execute: CommandShell['execute'] = spec => plainShell.execute(spec)

  constructor(ctx: Context) {
    super(ctx, 'shell')
  }
}

/** What the user asks for in every run here. */
export const TASK = 'Write a handbook about the town. It has to have maps.'

/** Milliseconds a case may take on a busy machine. */
export const TIME = 20_000

/** A run and what a test does with it. */
export interface Run {
  readonly ctx: Context
  readonly folder: string
  readonly cast: Cast
  write(path: string, text: string): Promise<void>
  read(path: string): Promise<string>
  has(path: string): boolean
  /** The JSON file of a team. */
  team(name: string): Promise<TeamFile>
  /** Give the first agent the task; settles when its turn has ended. */
  begin(task?: string): Promise<void>
  /** Everything an agent was told, in order. */
  told(who: string): string[]
  /** Put a file into the watched folder; gives back why it failed, `''` when it was carried out. */
  drop(order: object): Promise<string>
}

const cleanups: (() => unknown)[] = []

/** Take down every run of a test. */
export async function takeDown(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

/** Wait until something holds. */
export async function until(holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 10_000
  while (!await holds()) {
    if (Date.now() > end) throw new Error(`waited in vain until ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** Start a run in a new folder, or in the folder of an earlier one. */
export async function openRun(
  config: Partial<Config> = {}, options: { readonly folder?: string; readonly places?: number; readonly maxDepth?: number } = {},
): Promise<Run> {
  const folder = options.folder ?? await mkdtemp(join(tmpdir(), 'colony-'))
  const sessions = await mkdtemp(join(tmpdir(), 'colony-sessions-'))
  cleanups.push(() => rm(folder, { recursive: true, force: true }), () => rm(sessions, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Loader)
  ctx.loader.builtins['include'] = Include
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: sessions })
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentPresets, { default: 'planner' })
  for (const id of ['planner', 'manager', 'worker']) await ctx.agentPresets.register({ id, description: id, plugins: [] })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(PlainShell)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: options.places ?? 32, maxDepth: options.maxDepth ?? 10 })
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  const cast = new Cast()
  ctx.llm.registerAdapter(['mock'], cast)
  const output = { schema: { type: 'string' }, render: (_args: unknown, text: string) => [{ type: 'text' as const, text }] } as const
  const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), text)
  }
  ctx.tools.register(defineTool({
    name: 'look',
    description: 'Look around.',
    parameters: {},
    output,
    execute: async (_args, exec) => {
      await new Promise(resolve => setTimeout(resolve, 10))
      // A model takes its steps slower than its Session is written; without this, a restart would find less than it did.
      if (exec.agent !== undefined) await ctx.sessions.flush(exec.agent.session)
      return 'Nothing new.'
    },
  }))
  ctx.tools.register(defineTool({
    name: 'write',
    description: 'Write a file.',
    parameters: { path: { type: 'string', required: true }, text: { type: 'string', required: true } },
    output,
    execute: async ({ path, text }) => {
      await write(path, text)
      return 'Written.'
    },
  }))
  ctx.tools.register(defineTool({
    name: 'send_message',
    description: 'Write to an agent.',
    parameters: { agent: { type: 'string', required: true }, message: { type: 'string', required: true } },
    output,
    execute: async () => 'Sent.',
  }))

  // An agent is known by its path of names, one without a name by what it is for.
  const { subagents } = ctx
  const start = subagents.startActivation.bind(subagents)
  subagents.startActivation = ((spec: Parameters<typeof start>[0]) => {
    const above = cast.names.get(spec.parent.id)
    const under = above === undefined || above === 'lead' ? '' : `${above}/`
    if (spec.childId !== undefined) cast.names.set(spec.childId, spec.name === undefined ? spec.label : `${under}${spec.name}`)
    return start(spec)
  }) as typeof subagents.startActivation

  const messagesDir = join(folder, 'messages')
  await ctx.plugin(plugin, {
    planner: { agentPreset: 'planner' }, manager: { agentPreset: 'manager' }, worker: { agentPreset: 'worker' },
    slotWaitMs: 20, messagesPollMs: 20, standstillMs: 40, outage: { pauseMs: 20, times: 3 }, messagesDir, ...config,
  })
  const root: Agent = await ctx.agentLoop.create(brandString<SessionId>('lead'), { provider: 'mock', model: 'mock' }, { cwd: folder })
  cast.names.set(root.id, 'lead')
  let orders = 0
  const read = (path: string): Promise<string> => readFile(join(folder, path), 'utf8')
  const has = (path: string): boolean => existsSync(join(folder, path))
  return {
    ctx,
    folder,
    cast,
    write,
    read,
    has,
    team: async name => JSON.parse(await read(`colony/teams/${name}.json`)) as TeamFile,
    begin(task = TASK) {
      const over = new Promise<void>((resolve) => {
        ctx.on('agent/status', ({ agent, status }) => { if (agent === root && status !== 'running') resolve() })
      })
      root.followup(createUserMessage({ content: [{ type: 'text', text: task }], source: { kind: 'user' } }))
      return over.then(() => { if (cast.faults.length > 0) throw cast.faults[0] })
    },
    told: who => cast.heard.filter(one => one.who === who).map(one => one.text),
    async drop(order) {
      orders += 1
      const file = `${String(orders).padStart(3, '0')}.json`
      await write(`messages/${file}.part`, JSON.stringify(order))
      await rename(join(messagesDir, `${file}.part`), join(messagesDir, file))
      await until(() => has(`messages/delivered/${file}`) || has(`messages/failed/${file}`), `the order ${JSON.stringify(order)} was moved aside`)
      return has(`messages/failed/${file}`) ? (await read(`messages/failed/${file}.error.txt`)).trim() : ''
    },
  }
}
