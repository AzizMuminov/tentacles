import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'

import { ACCEPTED_ALREADY_TEXT, bound, GIVEN_ON_TEXT, WITH_JUDGE_TEXT } from '../src/texts.ts'
import {
  call, colony, coverOf, gate, handing, handOver, judge, PLAN, say, started, takeDown, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony } from './colony-fixture.ts'

afterEach(() => { vi.restoreAllMocks() })
afterEach(takeDown, TIME)

/** What the interface shows of a call an agent makes, and of its result. */
function shown(run: Colony, who: string, tool: string, args: object): unknown {
  const definition = run.ctx.tools.get(tool, who === 'planner' ? run.root : run.ctx.agents.get(run.idOf(who)))
  expect(definition?.presentResult?.(args, { content: [], isError: false })).toEqual({ card: 'generic' })
  return definition?.presentCall?.(args)
}

/** Call a tool in the name of a live agent, and give back what the agent is told and whether its turn ends with that. */
async function called(run: Colony, who: string, tool: string, args: object): Promise<{ readonly text: string; readonly ends: boolean }> {
  const agent = who === 'planner' ? run.root : run.ctx.agents.get(run.idOf(who))
  if (agent === undefined) throw new Error(`${who} has been put away`)
  const { results, concluded } = await run.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`${tool}-of-${who}`), name: tool, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
    agent,
  })
  return { text: (results[0]?.result.content ?? []).map(block => block.type === 'text' ? block.text : '').join('\n'), ends: concluded }
}

/** Run a tool that an agent has for another caller, without the registry, which finds it for that agent alone. */
async function direct(run: Colony, who: string, tool: string, args: object, caller: { readonly agent?: Agent }): Promise<unknown> {
  const callId = brandString<ToolCallId>(`${tool}-directly`)
  const exec: ToolRunContext = {
    callId, rootCallId: callId, name: tool, arguments: args, token: Symbol(tool) as ToolExecutionToken,
    signal: new AbortController().signal, deferContext() {}, concludeTurn() {}, ...caller,
  }
  return run.ctx.tools.get(tool, run.ctx.agents.get(run.idOf(who)))?.execute(args, exec)
}

/** Lets an agent go on although its task has ended, as one does whose tool call cannot be interrupted. */
function cannotBeEnded(run: Colony, name: string): void {
  const { subagents } = run.ctx
  const start = subagents.startActivation.bind(subagents)
  vi.spyOn(subagents, 'startActivation').mockImplementation(async (spec) => {
    const activation = await start(spec)
    if (spec.name === name) vi.spyOn(activation, 'dispose').mockResolvedValue()
    return activation
  })
  vi.spyOn(subagents, 'interrupt').mockImplementation(() => { throw new Error('there is no such agent') })
}

const piece = { name: 'old', what: 'The old streets.', answers: [1], inside: ['the old streets'] }

/** A hand-over without a check of its own. */
const result = { account: 'The old streets.', where: 'in its folder' }

describe('the hand-over tool', { timeout: TIME }, () => {
  it('answers an agent whose hand-over waits for a free judge as one whose hand-over a judge has', async () => {
    const [looked, rested] = [gate(), gate()]
    const { run, cast, index, over } = await started({ judgeSeats: 1 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const other = { name: 'new', what: 'The new streets.', answers: [1], inside: ['the new streets'] }
      let told = yield call('divide', { found: 'Black rivers.', finished: 'Blue maps.', joins: 'side by side', pieces: [piece, other] })
      while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
      yield* handing('Blue maps.')
    })
    cast.play('request-1/old', handOver('The old streets.'))
    cast.play('judge: request-1/old', async function* (first, tools) {
      yield* workUntilOpen(looked)
      yield* judge()(first, tools)
    })
    cast.play('request-1/new', async function* () {
      await until(() => run.told('judge: request-1/old').length > 0, 'the only judge has the old streets')
      yield* handing('The new streets.')
      // Words that hold for all work call it again, so it is live while the test calls a tool in its name.
      yield* workUntilOpen(rested)
    })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'For all pages.', holds: [1] }) })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/results/request-1/new.md').catch(() => '')).includes('## Handed over'), 'the new streets are handed over')
    await run.line('Write every name in two languages.')
    await until(() => run.told('request-1/new').join('\n').includes('Write every name in two languages.'), 'their maker hears of the words')
    expect(run.told('judge: request-1/new')).toEqual([])
    expect(await called(run, 'request-1/new', 'handover', result)).toEqual({ text: WITH_JUDGE_TEXT, ends: true })
    looked.open()
    rested.open()
    index.open()
    await over
  })
})

describe('the tools of the plugin', { timeout: TIME }, () => {
  it('are shown with a title and the words that matter', async () => {
    const looking = gate()
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      const maps = { thing: 'maps', understood: 'Blue rivers.' }
      expect(shown(run, 'request-1', 'take_on', maps)).toEqual({ card: 'generic', title: 'Take on a request', rawInput: 'Blue rivers.' })
      yield call('take_on', maps)
      const divided = { found: 'Black rivers.', finished: 'Blue maps.' }
      expect(shown(run, 'request-1', 'divide', { ...divided, pieces: [piece] }))
        .toEqual({ card: 'generic', title: 'Give out 1 pieces', rawInput: 'Blue maps.' })
      expect(shown(run, 'request-1', 'divide', { ...divided, enough: ['old'] }))
        .toEqual({ card: 'generic', title: 'Give out 0 pieces', rawInput: 'Blue maps.' })
      expect(shown(run, 'request-1', 'handover', { account: 'Done.', where: 'here' })).toEqual({ card: 'generic', title: 'Hand over' })
      yield call('divide', { ...divided, pieces: [piece] })
    })
    cast.play('request-1/old', async function* () {
      const lanes = { name: 'lanes', task: 'The lanes.', expected: ['Lanes.'], inside: ['the lanes'] }
      expect(shown(run, 'request-1/old', 'hire', lanes)).toEqual({ card: 'generic', title: 'Give out lanes', rawInput: 'The lanes.' })
      const post = { text: 'The sea is grey.', wants: 'nothing' }
      expect(shown(run, 'request-1/old', 'post', post)).toEqual({ card: 'generic', title: 'Post', rawInput: 'The sea is grey.' })
      yield* handing('The old streets.')
    })
    cast.play('judge: request-1/old', async function* (first, tools) {
      expect(shown(run, 'judge: request-1/old', 'maker_account', { found: [] }))
        .toEqual({ card: 'generic', title: 'Read the maker\'s account' })
      looking.open()
      yield* judge()(first, tools)
    })
    expect(shown(run, 'planner', 'submit_plan', {})).toEqual({ card: 'generic', title: 'Submit the plan' })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    expect(looking.isOpen()).toBe(true)
    index.open()
    await over
  })

  it('that give out or hand over wait until it is said what the request is about, and ask once for the team that was wanted', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      const first = 'Say first with take_on what your request is about.'
      expect(yield call('divide', { found: 'Nothing.', finished: 'Maps.', pieces: [piece] })).toContain(first)
      expect(yield call('handover', { account: 'Done.', where: 'here' })).toContain(first)
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      expect(yield call('handover', result)).toContain('You were asked for a team, and nobody but you has worked on this.')
      yield* handing('Blue rivers.')
    })
    await run.line('/new-team Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('- You asked for a team, and one agent makes it: its manager made it itself\n')
    // Its turn ended with the hand-over.
    expect(run.told('request-1')).toHaveLength(6)
  })

  it('that hand over say what is wrong with a call, want a fresh check after an open one, and cut what is too long', async () => {
    const { run, cast, index, over } = await started({ missesBeforeHint: 1, limits: { accountChars: 60, findingChars: 40 } })
    const long = 'Every stream is blue from its spring down to the sea. '.repeat(2).trim()
    const base = { account: 'Done.', where: 'here' }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const pieces = [piece, { ...piece, name: 'lakes', what: 'The lakes.' }]
      let told = yield call('divide', { found: 'Black rivers.', finished: 'Blue maps.', joins: 'side by side', pieces })
      while (!told.includes('"request-1/old" handed over')) told = yield say('I wait.')
      yield* handing('Blue rivers.')
    })
    cast.play('request-1/lakes', async function* () { yield call('handover', { ...base, cannot: long }) })
    cast.play('request-1/old', async function* () {
      const both = yield call('handover', { ...base, several: ['one', 'two'], cannot: 'No.' })
      expect(both).toContain('give either `several` or `cannot`, not both')
      expect(yield call('handover', { ...base, several: ['one'] })).toContain('`several` names one piece')
      expect(yield call('handover', base)).toContain('1. Draw the rivers in blue.')
      expect(yield call('handover', { ...base, check: [] })).toContain('`check` has 0 entries and your task has 1 expected results')
      const open = yield call('handover', { ...base, check: [{ found: 'They are black.', stands: 'not met' }] })
      expect(open).toContain('They are black.')
      expect(open).toContain('This task has now missed its expected results 1 times.')
      const met = [{ found: 'They are blue.', stands: 'met' }]
      expect(yield call('handover', { ...base, check: met })).toContain('Not handed over yet. First check your result')
      yield call('post', { text: long, wants: 'nothing' })
      yield* handing(long, long)
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    const back = '"request-1/lakes" gave its task back: it cannot be done as asked. What stands in the way:'
    expect(run.told('request-1').join('\n')).toContain(`${back}\n${bound(long, 40)}\n`)
    expect(run.told('request-1/lakes')).toHaveLength(1)
    const record = await run.read('plan/results/request-1/old.md')
    expect(record).toContain('## Own check: open')
    expect(record).toContain('## Judge, before reading the maker\'s account\n\nNothing to send back.\n')
    const [cut, judged] = [bound(long, 60), run.told('judge: request-1/old').join('\n')]
    expect(judged).toContain(`# Where the maker says the result is\n\n${cut}\n`)
    expect(judged).toContain(`# What the maker handed over\n\n${cut}\n`)
    expect(await run.read('plan/posts/0001.md')).toContain(`\n${cut}\n`)
  })

  it('count as work: an agent that has called one is sent back to its open task as often as before', async () => {
    const { run, index, over } = await started({ idleNudges: 1 }, {
      index: (_run, end) => async function* () {
        yield say('I look at the pages.')
        yield call('post', { text: 'The book has 80 pages.', wants: 'nothing' })
        yield say('I look at the pages once more.')
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    index.open()
    await over
    expect(run.told('index-01').join('\n').match(/Your task is still open/g)).toHaveLength(2)
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: reached')
  })

  it('that hand over end the turn of an agent that can only wait, or is done', async () => {
    const [lanes, looked, rested] = [gate(), gate(), gate()]
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield call('divide', { found: 'Black rivers.', finished: 'Blue maps.', pieces: [piece] })
    })
    cast.play('request-1/old', async function* () {
      yield call('hire', { name: 'lanes', task: 'The lanes.', expected: ['There are lanes.'], inside: ['the lanes'] })
      let told = yield* workUntilOpen(lanes)
      while (!told.includes('"request-1/old/lanes" handed over')) told = yield say('I wait.')
      yield* handing('The old streets.')
      // Words that hold for all work call it again, so it is live while the test calls a tool in its name.
      yield* workUntilOpen(rested)
    })
    cast.play('request-1/old/lanes', async function* () {
      yield* workUntilOpen(lanes)
      yield* handing('The lanes.')
    })
    cast.play('judge: request-1/old', async function* (first, tools) {
      yield* workUntilOpen(looked)
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'For all pages.', holds: [1] }) })
    await run.line('Draw the rivers in blue.')
    await until(() => run.told('request-1/old/lanes').length > 0, 'the lanes are being drawn')
    const early = await called(run, 'request-1/old', 'handover', result)
    expect(early.text).toContain('Not handed over: "request-1/old/lanes" is still at work for you.')
    expect(early.ends).toBe(true)
    lanes.open()
    await until(() => run.told('judge: request-1/old').length > 0, 'a judge looks at the old streets')
    await run.line('Write every name in two languages.')
    await until(() => run.told('request-1/old').join('\n').includes('Write every name in two languages.'), 'their maker hears of the words')
    expect(await called(run, 'request-1/old', 'handover', result)).toEqual({ text: WITH_JUDGE_TEXT, ends: true })
    looked.open()
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    expect(await called(run, 'request-1/old', 'handover', result)).toEqual({ text: ACCEPTED_ALREADY_TEXT, ends: true })
    rested.open()
    index.open()
    await over
    expect((await run.read('plan/results/request-1/old.md')).match(/^## Handed over$/gm)).toHaveLength(1)
  })

  it('leave the turn of a manager open while nothing it gave out is at work, and name the way out it has', async () => {
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 1 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const divided = { found: 'Black rivers.', finished: 'Blue maps.' }
      expect(yield call('divide', { ...divided, pieces: [piece] })).toContain('a judge found this not reached')
      const enough = yield call('divide', { ...divided, enough: ['old'] })
      expect(enough).toContain('Finished as it is: "old". What a judge left open there stays recorded as open.')
      expect(enough).toContain('Nothing you gave out is at work. Look at the whole as the one who asked will use it')
      yield call('handover', result)
      const open = yield call('handover', { ...result, check: [{ found: 'Some are black.', stands: 'not met' }] })
      expect(open).toContain('Not handed over: by your own check 1 of 1 expected results is not met.')
      expect(open).toContain('What cannot be done at all goes into `rest` of divide, with why')
      expect(open).not.toContain('`several`')
      yield call('divide', { ...divided, rest: [{ number: 1, why: 'There is no blue paint.' }] })
      yield call('handover', result)
      yield call('handover', { ...result, check: [{ found: 'All are black.', stands: 'not met' }] })
    })
    cast.play('judge: request-1/old', judge({ open: [1] }))
    cast.play('request-1/old', async function* () {
      yield* handing('The old streets.')
      yield* workUntilOpen(gate())
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are as good as they can be')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('- Nobody works on “Draw the rivers in blue.”: There is no blue paint.')
  })

  it('tell an agent whose task the user has ended that its work is over', async () => {
    const ended = gate()
    const seen: string[] = []
    const { run, cast, index, over } = await started()
    cannotBeEnded(run, 'old')
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      let back = yield call('divide', {
        found: 'Black rivers.', finished: 'Blue maps.', joins: 'side by side', rest: [],
        pieces: [piece, { ...piece, name: 'new', what: 'The new streets.' }],
      })
      while (!back.includes('"request-1/new" handed over')) back = yield say('I wait.')
      yield* handing('Blue rivers.')
    })
    cast.play('request-1/old', async function* () {
      yield* workUntilOpen(ended)
      seen.push(yield call('post', { text: 'The sea is grey.', wants: 'nothing' }))
    })
    cast.play('request-1/new', async function* () {
      yield* workUntilOpen(ended)
      yield* handing('The new streets.')
    })
    await run.line('Draw the rivers in blue.')
    await until(() => run.told('request-1/old').length > 0, 'the old streets are being drawn')
    await run.line('/stop request-1/old')
    expect(await called(run, 'request-1/old', 'handover', result)).toEqual({ text: GIVEN_ON_TEXT, ends: true })
    ended.open()
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain('Your work on this task has ended')
    // Its judge is not told that somebody makes the old streets.
    expect(run.told('judge: request-1/new')[0]).not.toContain('Made by others')
  })

  it('are refused without a caller, and to one that has no task or is no judge', async () => {
    const { run, cast, index, over } = await started()
    const { root } = run
    await expect(direct(run, 'index-01', 'handover', result, {}))
      .rejects.toMatchObject({ code: 'TOOL_CONTEXT_UNAVAILABLE', message: 'handover requires a calling Agent' })
    await expect(direct(run, 'index-01', 'handover', result, { agent: root }))
      .rejects.toMatchObject({ code: 'PLAN_NO_TASK', message: 'handover is for agents that work on a task of the plan.' })
    cast.play('judge: index-01', async function* (first, tools) {
      await expect(direct(run, 'judge: index-01', 'maker_account', { found: [] }, { agent: root }))
        .rejects.toMatchObject({ code: 'PLAN_NO_TASK', message: 'maker_account is for a judge that is checking a result.' })
      yield* judge()(first, tools)
    })
    index.open()
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: reached')
  })

  it('are refused to an agent that goes on after the work on the plan was ended', async () => {
    const seen: string[] = []
    const cancelled = gate()
    const { run, cast, over } = await started()
    cannotBeEnded(run, 'request-1')
    cast.play('request-1', async function* () {
      yield* workUntilOpen(cancelled)
      seen.push(yield call('post', { text: 'The sea is grey.', wants: 'nothing' }))
    })
    await run.line('Draw the rivers in blue.')
    await until(() => run.told('request-1').length > 0, 'the request is looked into')
    run.root.cancel({ kind: 'user' })
    await over
    cancelled.open()
    await until(() => seen.length > 0, 'the agent has called')
    expect(seen[0]).toContain('is for agents that work on a task of the plan')
  })
})

describe('an agent that writes the plan', { timeout: TIME }, () => {
  it('cannot have a second one worked on at the same time', async () => {
    const { run, index, over } = await started()
    expect((await called(run, 'planner', 'submit_plan', {})).text).toContain('A plan is already being worked on.')
    index.open()
    await over
  })

  it('has one plan taken up when two are submitted at the same moment', async () => {
    const run = await colony()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.'))
    run.cast.play(/^judge: /, judge())
    const answers = await Promise.all([called(run, 'planner', 'submit_plan', {}), called(run, 'planner', 'submit_plan', {})])
    const texts = answers.map(({ text }) => text)
    expect(texts.filter(text => text.includes('Every goal list has ended.'))).toHaveLength(1)
    expect(texts.filter(text => text.includes('A plan is already being worked on.'))).toHaveLength(1)
    expect([...run.cast.names.values()].filter(name => name.startsWith('book-'))).toEqual(['book-01'])
  })
})
