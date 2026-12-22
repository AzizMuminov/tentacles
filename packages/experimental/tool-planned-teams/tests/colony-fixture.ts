/**
 * A run of the plugin for tests: the subagent runtime, agent loop, goal service and Session storage of a real run, a
 * shell that runs commands, and agents that each follow a script in place of a model.
 */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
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
import CommandRuntime from '@deepseek-ai/dsh-commands'
import GoalService from '@deepseek-ai/dsh-goal'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { createUserMessage, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { TestSessionQuery } from '../../../subagent/subagent/tests/test-session-query.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import * as plugin from '../src/index.ts'
import type { Config } from '../src/index.ts'
import type { JoinShell } from '../src/join.ts'
import { removeLocked } from '../src/versions.ts'
import { plainShell } from './plain-shell.ts'

/** One step of an agent: a tool call, or a text that ends its turn. */
export type Act = { readonly tool: string; readonly args: object } | { readonly say: string }

/** What an agent does. Each `yield` is one step, and gives back what the agent is told after it. */
export type Script = AsyncGenerator<Act, void, string>

/** Starts an agent's script with its first message. */
export type Part = (first: string, tools: readonly string[]) => Script

/** A tool call as a step. */
export const call = (tool: string, args: object = {}): Act => ({ tool, args })
/** A text as a step. */
export const say = (text: string): Act => ({ say: text })

/** The part of an agent that hands its result over with every expected result met. */
export function handOver(account: string, work: (first: string) => unknown = () => undefined): Part {
  return async function* (first) {
    await work(first)
    yield* handing(account)
  }
}

/**
 * The two steps of a hand-over, for an agent that is not done after it. One that was asked for a team and works alone is
 * sent back first, and hands over again. Gives back what the agent is told next.
 */
export async function* handing(account: string, where = 'in its folder'): AsyncGenerator<Act, string, string> {
  let list = yield call('handover', { account, where })
  if (list.startsWith('You were asked for a team')) list = yield call('handover', { account, where })
  const expected = /Expected results:\n((?:\d+\. .*\n)+)/.exec(list)?.[1] ?? ''
  const check = expected.trim().split('\n').map(() => ({ found: 'It is there.', stands: 'met' }))
  return yield call('handover', { account, where, check })
}

/** The steps of {@link handing}, once more when another version of the same part went in first. */
export async function* handingOnto(account: string): AsyncGenerator<Act, string, string> {
  const told = yield* handing(account)
  return told.includes('went in since you began') ? yield* handing(account) : told
}

/** The steps of an agent that works on until it is told something. Gives back what it was told then. */
export async function* workUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    const heard = yield call('look')
    if (told.test(heard)) return heard
  }
  throw new Error(`the agent was never told ${String(told)}`)
}

/** The steps of an agent that works on until the test opens a gate. Gives back all it was told meanwhile. */
export async function* workUntilOpen(end: Gate): AsyncGenerator<Act, string, string> {
  let heard = ''
  while (!end.isOpen()) heard += `\n${yield call('look')}`
  return heard
}

/** Numbers of the expected results a judge finds not met, or cannot judge. */
export interface Findings {
  readonly open?: readonly number[]
  readonly unseen?: readonly number[]
  readonly nearer?: boolean
}

/** The part of a judge. */
export function judge(findings: Findings = {}): Part {
  return async function* (first) {
    const { open = [], unseen = [], nearer = open.length === 0 } = findings
    const expected = /# Expected results\n\n((?:\d+\. .*\n?)+)/.exec(first)?.[1]?.trim().split('\n') ?? []
    yield call('maker_account', { found: open.map(number => `number ${number} is missing`) })
    const results = expected.map((_, index) => {
      if (open.includes(index + 1)) return { found: 'It is missing.', stands: 'not met' }
      return { found: 'I saw it.', stands: unseen.includes(index + 1) ? 'cannot be judged from here' : 'met' }
    })
    const report = { results, fixes: open.map(number => `Make number ${number}.`), evidence: 'I opened it.' }
    yield call('structured_output', first.includes('The version handed over is') ? { ...report, nearer } : report)
  }
}

function textsOf(content: GenerateOptions['messages'][number]['content']): string {
  return content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

/** A planner that is called back and finds that everything asked for is there. */
const content: Part = async function* () { yield say('It is what was asked for.') }

/** Agents by name, each with its script. */
class Cast extends LlmAdapter {
  /** What each agent was told, by name: one entry for each time its model was asked. */
  readonly heard: { readonly who: string; readonly text: string }[] = []
  readonly names = new Map<string, string>()
  /** What went wrong in the scripts themselves, such as a check of the test that failed. */
  readonly faults: unknown[] = []
  private readonly parts: { readonly who: string | RegExp; readonly part: Part }[] = []
  private readonly scripts = new Map<string, Script>()
  private readonly refusals = new Set<{ readonly who: RegExp; readonly error: Error }>()
  private calls = 0

  /** Give a part to the next agent with a name; a pattern gives it to every such agent that has no part of its own. */
  play(who: string | RegExp, part: Part): void {
    this.parts.push({ who, part })
  }

  /**
   * Let every request of some agents fail, as while their provider refuses them. Their scripts stay where they are.
   * @returns the end of that.
   */
  refuse(who: RegExp, error: Error = new LlmError('402: this request needs more credit than is left', 'QUOTA', { status: 402 })): () => void {
    const refusal = { who, error }
    this.refusals.add(refusal)
    return () => { this.refusals.delete(refusal) }
  }

  private partOf(name: string): Part {
    const own = this.parts.findIndex(({ who }) => who === name)
    const index = own < 0 ? this.parts.findIndex(({ who }) => typeof who !== 'string' && who.test(name)) : own
    const found = this.parts[index]
    if (found !== undefined) {
      if (typeof found.who === 'string') this.parts.splice(index, 1)
      return found.part
    }
    if (name === 'planner: goal lists ended') return content
    throw new Error(`the test has no part for ${name}`)
  }

  /** The next step of an agent's script; its part begins with the first. */
  private async next(id: string, who: string, text: string, tools: readonly string[]): Promise<IteratorResult<Act, void>> {
    try {
      const known = this.scripts.get(id)
      if (known !== undefined) return await known.next(text)
      const script = this.partOf(who)(text, tools)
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
    const text = options.messages.slice(last + 1)
      .filter(message => message.role !== 'user' || message.source?.kind !== 'runtime-context')
      .map(message => textsOf(message.content)).join('\n\n')
    this.heard.push({ who, text })
    for (const refusal of this.refusals) {
      if (refusal.who.test(who)) throw refusal.error
    }
    // A script that waits for something is left where it is when its agent is ended.
    const ended = new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => { reject(new Error(`${who} was ended`)) }, { once: true })
    })
    ended.catch(() => {})
    const step = await Promise.race([this.next(id, who, text, options.tools?.map(tool => tool.name) ?? []), ended])
    const act = step.done === true ? say('There is nothing left for me to do.') : step.value
    this.calls += 1
    yield * 'say' in act ? textResponse(act.say) : toolCallResponse(`call-${this.calls}`, act.tool, act.args)
  }
}

/** The shell of the runs here. */
class PlainShell extends Service {
  readonly resolve: JoinShell['resolve'] = request => plainShell.resolve(request)
  readonly execute: JoinShell['execute'] = spec => plainShell.execute(spec)

  constructor(ctx: Context) {
    super(ctx, 'shell')
  }
}

/** The settings every run here has, with what a test wants to be different. */
const configWith = (more: Partial<Config>): Config => ({
  planner: { agentPreset: 'planner' },
  manager: { agentPreset: 'manager' },
  worker: { agentPreset: 'worker' },
  judge: { agentPreset: 'judge' },
  requireWhole: false,
  gating: { needs: false },
  slotWaitMs: 20,
  messagesPollMs: 20,
  outage: { pauseMs: 20, times: 4 },
  // Longer than any case takes: on a busy machine nobody may be at work for a moment.
  stillMs: 600_000,
  ...more,
})

/** Milliseconds a case, or its teardown, may take on a busy machine: most run a whole plan, with a shell for each join. */
export const TIME = 30_000

/** What the user asks for in every run here. */
export const TASK = 'Write a handbook about the town. It has to have maps.'

/** The text of a goal file. */
export const goal = (what: string, ...expected: string[]): string =>
  `${what}\n\n## Expected results\n\n${expected.map(text => `- ${text}`).join('\n')}\n`

/** A plan whose team `book` puts the whole together and whose team `maps` makes a part of it. */
export const PLAN = {
  'plan/PROJECT.md': 'A handbook about a town.\n',
  'plan/WHOLE.md': '---\nowner: book\njoin: sh join.sh\nopen: cat all.txt\n---\nA handbook.\n',
  'plan/teams/book/TEAM.md': '---\npart: work/book\n---\nThe cover and what joins the chapters.\n',
  'plan/teams/book/goals/01-cover.md': goal('A cover.', 'There is a cover.'),
  'plan/teams/maps/TEAM.md': '---\npart: work/maps\n---\nThe maps.\n',
  'plan/teams/maps/goals/01-maps.md': goal('The maps.', 'There is a map of the streets.', 'There is a map of the rivers.'),
}

/** The command of that plan that puts the whole together. */
const JOIN = `for part in "$PARTS"/*; do
  team=$(basename "$part")
  cat "$part"/*.txt >> "$WHOLE/all.txt"
  echo "joined $team: $(ls "$part" | wc -l) files"
done
`

/** The agent that writes the plan: the plan folder is there already, it hands it over. */
export const planner: Part = async function* () { yield call('submit_plan') }

/** The manager of the team that puts the whole together, with a goal that is reached at once. */
export function coverOf(run: Colony): Part {
  return handOver('The cover.', () => run.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': JOIN }))
}

/** Something a script waits for until the test lets it go on. */
export interface Gate {
  /** Let everybody who waits go on. */
  open(): void
  isOpen(): boolean
}

export function gate(): Gate {
  let isOpen = false
  return { open: () => { isOpen = true }, isOpen: () => isOpen }
}

/** A run and what a test does with it. */
export interface Colony {
  readonly ctx: Context
  /** The run folder. */
  readonly folder: string
  readonly root: Agent
  readonly cast: Cast
  /** Write files of the run folder. */
  write(files: Record<string, string>): Promise<void>
  /** Read a file of the run folder. */
  read(path: string): Promise<string>
  /** Whether the run folder has a file. */
  has(path: string): boolean
  /** Give the first agent the task; settles when its turn has ended. */
  begin(task: string): Promise<void>
  /** How each turn of the first agent ended, as its Session records it. */
  ends(): string[]
  /** Everything an agent was told, in order. */
  told(who: string): string[]
  /** Id of the agent with a name. */
  idOf(who: string): SessionId
  /** Write the user's words into the watched folder; gives back what the program answers. */
  line(text: string): Promise<string>
  /** Write a message file; gives back what lies beside it when it was moved aside, `''` when nothing does. */
  drop(message: object | string): Promise<string>
  /** Let a background command end. */
  endJob(job: string): void
}

const cleanups: (() => unknown)[] = []

/** Take down every run of a test. */
export async function takeDown(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

/** Wait until something holds. */
export async function until(holds: () => boolean | Promise<boolean>, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms
  while (!await holds()) {
    if (Date.now() > end) throw new Error(`waited in vain until ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** Start a run in a new folder, or in the folder of an earlier one. */
export async function colony(
  config: Partial<Config> = {}, options: { readonly folder?: string; readonly places?: number } = {},
): Promise<Colony> {
  const folder = options.folder ?? await mkdtemp(join(tmpdir(), 'planned-teams-colony-'))
  if (options.folder === undefined) cleanups.push(() => removeLocked(folder))
  const sessions = await mkdtemp(join(tmpdir(), 'planned-teams-sessions-'))
  cleanups.push(() => removeLocked(sessions))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(Loader)
  ctx.loader.builtins['include'] = Include
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: sessions })
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentPresets, { default: 'planner' })
  for (const id of ['planner', 'manager', 'worker', 'judge']) await ctx.agentPresets.register({ id, description: id, plugins: [] })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(GoalService)
  await ctx.plugin(CommandRuntime)
  await ctx.plugin(PlainShell)
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: options.places ?? 32, maxDepth: 10 })
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  const cast = new Cast()
  ctx.llm.registerAdapter(['mock'], cast)
  // One step of an agent's own work.
  ctx.tools.register(defineTool({
    name: 'look',
    description: 'Look around.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute: async (_args, exec) => {
      await new Promise(resolve => setTimeout(resolve, 5))
      // A model takes its steps slower than its Session is written. Without this, a step follows before the last one is
      // stored, and whoever waits until all of it is stored waits for the end of the turn.
      if (exec.agent !== undefined) await ctx.sessions.flush(exec.agent.session)
      return 'Nothing new.'
    },
  }))
  // A command that goes on in the background until the test ends it or its agent is put away, as the job registry records one.
  const jobs = new Map<string, () => void>()
  ctx.tools.register(defineTool({
    name: 'background',
    description: 'Start a command that goes on in the background.',
    parameters: { job: { type: 'string', description: 'Its name.', required: true } },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute: async ({ job }, exec) => {
      const { agent } = exec
      if (agent === undefined) throw new Error('an agent runs commands')
      const data = {
        jobId: brandString<JobId>(job), owner: agent.id, kind: 'shell', label: job, startedAt: Date.now(),
        toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
      }
      agent.session.append('job/registered', data)
      jobs.set(job, () => {
        agent.session.append('job/settled', { ...data, finishedAt: Date.now(), status: 'completed', cause: 'producer', producerReported: true })
        agent.inject(createUserMessage({ content: [{ type: 'text', text: `The command ${job} has ended.` }], source: { kind: 'user' } }))
      })
      agent.ctx.effect(() => () => {
        if (!jobs.has(job)) return
        jobs.set(job, () => {})
        agent.session.append('job/settled', { ...data, finishedAt: Date.now(), status: 'killed', cause: 'teardown', producerReported: false })
      })
      return `${job} runs in the background.`
    },
  }))

  // An agent is known by its path of names, one without a name by its label.
  const { subagents } = ctx
  const start = subagents.startActivation.bind(subagents)
  subagents.startActivation = ((spec: Parameters<typeof start>[0]) => {
    const above = cast.names.get(spec.parent.id)
    const under = above === undefined || above === 'planner' ? '' : `${above}/`
    const name = spec.name === undefined ? spec.label : `${under}${spec.name}`
    if (spec.childId !== undefined) cast.names.set(spec.childId, name)
    return start(spec)
  }) as typeof subagents.startActivation

  const messagesDir = join(folder, 'messages')
  await ctx.plugin(plugin, configWith({ messagesDir, ...config }))
  const root = await ctx.agentLoop.create(brandString<SessionId>('planner'), { provider: 'mock', model: 'mock' }, { cwd: folder })
  let lines = 0

  const read = (path: string): Promise<string> => readFile(join(folder, path), 'utf8')
  const made: Colony = {
    ctx,
    folder,
    root,
    cast,
    async write(files) {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(folder, path)), { recursive: true })
        await writeFile(join(folder, path), text)
      }
    },
    read,
    has: path => existsSync(join(folder, path)),
    begin(task) {
      const over = new Promise<void>((resolve) => {
        ctx.on('agent/status', ({ agent, status }) => { if (agent === root && status !== 'running') resolve() })
      })
      root.followup(createUserMessage({ content: [{ type: 'text', text: task }], source: { kind: 'user' } }))
      return over.then(() => { if (cast.faults.length > 0) throw cast.faults[0] })
    },
    ends: () => root.session.snapshotEvents().flatMap(event => event.type === 'turn/end' ? [JSON.stringify(event.data.reason)] : []),
    told: who => cast.heard.filter(one => one.who === who).map(one => one.text),
    idOf(who) {
      const id = [...cast.names].find(([, name]) => name === who)?.[0]
      if (id === undefined) throw new Error(`no agent called ${who} was started`)
      return brandString<SessionId>(id)
    },
    line: text => made.drop({ text }),
    async drop(message) {
      lines += 1
      const file = `${String(lines).padStart(3, '0')}.json`
      const content = typeof message === 'string' ? message : JSON.stringify(message)
      await mkdir(messagesDir, { recursive: true })
      await writeFile(join(messagesDir, `${file}.part`), content)
      await rename(join(messagesDir, `${file}.part`), join(messagesDir, file))
      const asWords = typeof message !== 'string' && !('to' in message)
      const beside = [`messages/failed/${file}.error.txt`, asWords ? `messages/delivered/${file}.answer.txt` : `messages/delivered/${file}`]
      await until(() => beside.some(path => existsSync(join(folder, path))), `the message ${content} was moved aside`)
      const found = beside.find(path => existsSync(join(folder, path))) ?? ''
      return found.endsWith('.txt') ? (await read(found)).trim() : ''
    },
    endJob(job) {
      const end = jobs.get(job)
      if (end === undefined) throw new Error(`no command called ${job} was started`)
      jobs.delete(job)
      end()
    },
  }
  return made
}

/** The plan with a third team, `index`. */
export const LONG_PLAN = {
  ...PLAN,
  'plan/teams/index/TEAM.md': '---\npart: work/index\n---\nThe index.\n',
  'plan/teams/index/goals/01-index.md': goal('The index.', 'There is an index.'),
}

/** The manager of the maps, with a goal that is reached at once. */
const mapsOf = (run: Colony): Part => handOver('Both maps.', () => run.write({ 'work/maps/maps.txt': 'maps\n' }))

/** The manager of the index: it is at work until the test lets it hand over. */
const indexOf = (run: Colony, end: Gate): Part => async function* () {
  yield* workUntilOpen(end)
  await run.write({ 'work/index/index.txt': 'index\n' })
  yield* handing('The index.')
}

/** A run of the long plan in which the index is at work and the other parts are in. */
export async function started(
  config: Partial<Config> = {}, options: { readonly places?: number; readonly index?: (run: Colony, end: Gate) => Part } = {},
): Promise<{
  readonly run: Colony
  readonly cast: Cast
  /** Lets the manager of the index hand over. */
  readonly index: Gate
  /** Settles when the plan's work has ended. */
  readonly over: Promise<void>
}> {
  const run = await colony(config, options)
  const { cast } = run
  const index = gate()
  await run.write(options.index === undefined ? LONG_PLAN : { ...LONG_PLAN, 'work/index/index.txt': 'index\n' })
  cast.play('planner', planner)
  cast.play('book-01', coverOf(run))
  cast.play('maps-01', mapsOf(run))
  cast.play('index-01', (options.index ?? indexOf)(run, index))
  cast.play(/^judge: /, judge())
  const over = run.begin(TASK)
  await until(async () => run.has('parts/INDEX.md') && (await run.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
  await until(() => run.told('index-01').length > 0, 'the index is at work')
  return { run, cast, index, over }
}
