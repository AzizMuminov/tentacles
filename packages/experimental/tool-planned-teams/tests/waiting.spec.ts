/** Agents that wait: for their model, for others, for a place, and after their work has ended. */

import { setTimeout as sleep } from 'node:timers/promises'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Config } from '../src/index.ts'
import { MODEL_BACK_TEXT } from '../src/texts.ts'
import {
  call, colony, coverOf, gate, handing, handOver, judge, LONG_PLAN, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

vi.mock('node:timers/promises', { spy: true })

afterEach(async () => {
  await takeDown()
  vi.resetAllMocks()
}, TIME)

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] }
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
const PIECES_IN = /nothing you had given out is at work any more/

async function maps(manager: (run: Colony) => Part, config: Partial<Config> = {}): Promise<Colony> {
  const run = await colony(config)
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', manager(run))
  run.cast.play(/^judge: /, judge())
  return run
}

async function* waitFor(told: RegExp, heard: string): AsyncGenerator<Act, string, string> {
  let last = heard
  while (!told.test(last)) last = yield say('I wait.')
  return last
}

const rest = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const status = (run: Colony): Promise<string> => run.read('plan/results/STATUS.md')

describe('agents that wait', { timeout: TIME }, () => {
  it('a manager is not ended while the judge of its piece waits for its model', async () => {
    const run = await maps(() => async function* () {
      yield* waitFor(PIECES_IN, yield call('divide', both))
      yield* handing('Both maps.')
    }, { stillMs: 100, outage: { pauseMs: 1_500, times: 4 } })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    run.cast.play('maps-01-2', handOver('Both maps.'))
    const back = run.cast.refuse(/^judge: maps-01\/rivers$/)
    const over = run.begin(TASK)
    await until(() => run.told('judge: maps-01/rivers').length > 0, 'the judge was asked')
    back()
    await over
    expect.soft(run.told('maps-01').join('\n')).not.toContain('Nobody is at work on anything any more')
    expect.soft([...run.cast.names.values()]).not.toContain('maps-01-2')
  })

  const heavy = { count: 2, commands: [{ tool: '^background$' }], pollMs: 5 }
  it.each<[string, 'its own' | 'of the planner', Partial<Config>]>([
    ['a circle is found although one of those in it keeps a command running', 'its own', {}],
    ['a circle is found although one of those in it keeps a heavy command running', 'its own', { heavy }],
    ['a circle is found although the planner left a heavy command running', 'of the planner', { heavy }],
  ])('%s', async (_what, whose, config) => {
    const { run, cast, index, over } = await started({ stillMs: 100, commandCheckMs: 1_000, ...config })
    if (whose === 'of the planner') {
      const id = brandString<ToolCallId>('call-of-the-planner')
      const signal = new AbortController().signal
      const server = { type: 'tool-call', id, name: 'background', arguments: JSON.stringify({ job: 'server' }) } as const
      const { results } = await run.ctx.tools.execute({ calls: [server], signal, agent: run.root })
      expect(results[0]?.result.isError).not.toBe(true)
    }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there/, yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' }))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* waitFor(/will not come by itself/, yield call('post', { text: 'The cover needs a scale.', wants: 'thing', about: 'book' }))
      yield* handing('The coast.')
    })
    cast.play('request-3', async function* () {
      if (whose === 'its own') yield call('background', { job: 'server' })
      const told = /will not come by itself|What you asked for is there/
      yield* waitFor(told, yield call('post', { text: 'The maps need a scale.', wants: 'thing', about: 'maps' }))
      if (whose === 'its own') run.endJob('server')
      yield* handing('The cover.')
    })
    cast.play(/^request-/, handOver('It is in.'))
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/requests/0004/STANDING.json').catch(() => '')).includes('given-on'), 'the circle is closed')
    index.open()
    let isOver = false
    over.then(() => { isOver = true }, () => {})
    await until(() => isOver, 'the run ends', 20_000)
  })

  it('a heavy command the planner left running does not keep the only place from everybody else', async () => {
    const run = await colony({ stillMs: 100, commandCheckMs: 300, heavy: { ...heavy, count: 1 } })
    const { cast } = run
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    cast.play('planner', async function* () {
      yield call('background', { job: 'preview of the material' })
      yield call('submit_plan')
    })
    cast.play('book-01', coverOf(run))
    cast.play('maps-01', handOver('Both maps.'))
    cast.play('index-01', handOver('The index.'))
    cast.play(/^judge: /, judge())
    let isOver = false
    run.begin(TASK).then(() => { isOver = true }, () => {})
    await until(() => isOver, 'the run ends', 20_000)
  })

  it('an agent that has gone on already is not told to go on', async () => {
    const pauseMs = 60_000
    const passed = gate()
    const { setTimeout: wait } = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')
    // The pause of its agent lasts until the gate opens.
    vi.mocked(sleep).mockImplementation(async (ms, value, options) => {
      if (ms !== pauseMs) return wait(ms, value, options)
      while (!passed.isOpen()) await wait(5, undefined, options)
      return value
    })
    let back = (): void => {}
    const run = await maps(({ cast }) => async function* () {
      back = cast.refuse(/^maps-01$/)
      expect(yield call('look')).toContain('The town is small.')
      yield* handing('Both maps.')
    }, { outage: { pauseMs, times: 4 } })
    run.cast.play('judge: maps-01', async function* (first, tools) {
      passed.open()
      await rest(100)
      yield* judge()(first, tools)
    })
    const over = run.begin(TASK)
    await until(() => run.told('maps-01').length > 1, 'its model could not be asked')
    back()
    await run.drop({ to: 'maps-01', text: 'The town is small.' })
    await over
    expect(run.told('maps-01').join('\n')).not.toContain(MODEL_BACK_TEXT)
  })

  it('messages that come during an outage do not use up the times an agent is asked again', async () => {
    const pauseMs = 300
    const run = await maps(() => handOver('Both maps.'), { outage: { pauseMs, times: 3 } })
    run.cast.play('maps-01-2', handOver('Both maps.'))
    run.cast.refuse(/^maps-01$/)
    const over = run.begin(TASK)
    await until(() => run.told('maps-01').length > 0, 'its model could not be asked')
    const since = performance.now()
    for (const text of ['The town is small.', 'It has a harbour.', 'It has a church.']) {
      const before = run.told('maps-01').length
      await run.drop({ to: 'maps-01', text })
      await until(() => run.told('maps-01').length > before, 'the message reached it')
    }
    await until(() => run.told('maps-01-2').length > 0, 'its task is given to somebody else')
    // A pause after the first failure, one twice as long after the second and one four times as long after the third.
    expect(performance.now() - since).toBeGreaterThan(7 * pauseMs - 50)
    await over
  })

  it('an agent ended because the work stood still does not come back beside whoever has its task now', async () => {
    const { run, cast, index, over } = await started({ stillMs: 200, idleNudges: 0 })
    const drawn = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there/, yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' }))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* waitFor(/What you asked for is there/, yield call('post', { text: 'The cover needs a scale.', wants: 'thing', about: 'book' }))
      yield* handing('The coast, by the first manager.')
    })
    cast.play('request-3', async function* () {
      yield* waitFor(/What you asked for is there/, yield call('post', { text: 'The maps need a scale.', wants: 'thing', about: 'maps' }))
      yield* handing('The cover, by the first manager.')
    })
    // The second manager of the maps draws until the second one of the book is done.
    cast.play('request-2-2', async function* () {
      yield* workUntilOpen(drawn)
      yield* handing('The coast, by the second manager.')
    })
    cast.play('request-3-2', handOver('The cover, by the second manager.'))
    cast.play(/^request-/, handOver('It is in.'))
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/requests/0004/STANDING.json').catch(() => '')).includes('given-on'), 'the circle is closed')
    index.open()
    await until(async () => (await run.read('plan/requests/0003/STANDING.json').catch(() => '')).includes('done'), 'the cover is done')
    // Time enough for a message to reach the first manager of the maps, whose task the second one has.
    await rest(500)
    expect.soft(run.told('request-2-2').length).toBeGreaterThan(0)
    expect.soft(run.told('request-2').join('\n')).not.toContain('What you asked for is there')
    drawn.open()
    await over.catch(() => {})
  })

  it('a piece brought back after its giver was done does not go on when the work has ended', async () => {
    const never = gate()
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      let heard = yield call('divide', {
        found: 'Nothing.', finished: 'Both.', joins: 'side by side', pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'boats', what: 'The boats.', answers: [1], inside: ['the boats'] },
        ],
      })
      while (!heard.includes('stopped without handing over') || !heard.includes('"request-1/boats" handed over')) heard += yield say('I wait.')
      yield* handing('The harbour, without the quays.')
    })
    cast.play('request-1/quays', async function* () {
      yield say('I give up.')
      yield* workUntilOpen(never)
    })
    cast.play('request-1/boats', handOver('The boats.'))
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    expect(await run.drop({ to: 'request-1/quays', text: 'Go on all the same.' })).toBe('')
    await until(() => run.told('request-1/quays').length > 3, 'the quays are being drawn again')
    index.open()
    await over
    const before = run.told('request-1/quays').length
    await rest(500)
    expect(run.told('request-1/quays').length - before).toBeLessThan(3)
    expect(await status(run)).toContain('index/01: reached')
    never.open()
  })

  it('an agent is told once to go on, however often its model could not be asked', async () => {
    let told = ''
    const run = await maps(({ cast }) => async function* () {
      const back = cast.refuse(/^maps-01$/)
      void until(() => run.told('maps-01').length > 8, 'it was asked several times').then(back)
      told = yield call('look')
      yield* handing('Both maps.')
    }, { outage: { pauseMs: 5, times: 1_000 } })
    await run.begin(TASK)
    expect(told.split(MODEL_BACK_TEXT)).toHaveLength(2)
  })
})
