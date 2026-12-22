/** What an agent is told while something it asked of others is still being made, and when that is there. */

import { afterEach, describe, expect, it } from 'vitest'

import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, LONG_PLAN, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const recordOf = (run: Colony, who: string): Promise<string> => run.read(`plan/results/${who}.md`).catch(() => '')
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }

/** The steps of an agent that waits until it is told something; `last` is what it was told before. */
async function* waitsUntil(told: RegExp, last = ''): AsyncGenerator<Act, string, string> {
  let heard = last
  while (!told.test(heard)) heard = yield say('I wait.')
  return heard
}

describe('a manager whose own pieces are done while another team still makes one for it', { timeout: TIME }, () => {
  it('is told what is still to come, not that nothing is at work any more', async () => {
    let heard = ''
    const told = gate()
    const run = await colony()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play(/^judge: /, judge())
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      await until(async () => (await run.read('parts/INDEX.md').catch(() => '')).includes('The cover.'), 'the cover is in')
      const cover = { name: 'cover', what: 'The cover shows the rivers.', answers: [2], inside: ['the cover'], of: 'book' }
      const division = { found: 'Nothing.', finished: 'Two maps.', joins: 'both files lie in the folder', pieces: [streets, cover] }
      heard = yield* waitsUntil(/"maps-01\/streets" handed over/, yield call('divide', division))
      told.open()
      yield* waitsUntil(/What you asked for is there/)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('request-1', async function* () {
      yield* workUntilOpen(told)
      await run.write({ 'work/book/cover.txt': 'cover with rivers\n' })
      yield* handingOnto('The cover with the rivers.')
    })
    await run.begin(TASK)
    expect(heard).toContain('Still to come is what you asked others for: request 1. You get a message when it is there.')
    expect(heard).not.toContain('nothing you had given out is at work any more')
  })

  it('does not end a request of the user before that is there', async () => {
    const map = gate()
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour, and it is on the map.' })
      const pieces = [
        { name: 'quay', what: 'The quay.', answers: [1], inside: ['the quay'] },
        { name: 'map', what: 'The map shows the harbour.', answers: [2], inside: ['the map'], of: 'maps' },
      ]
      const division = { found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces }
      yield* waitsUntil(/nothing you had given out is at work any more|What you asked for is there/, yield call('divide', division))
      yield* handing('The harbour.')
    })
    cast.play('request-1/quay', handOver('The quay.'))
    cast.play('request-2', async function* () {
      yield* workUntilOpen(map)
      yield* handingOnto('The map with the harbour.')
    })
    await run.line('Draw the harbour. The map shows the harbour.')
    await until(() => run.told('request-2').length > 0, 'the map is begun')
    await until(() => run.told('request-1').join('\n').includes('"request-1/quay" handed over'), 'the manager hears of the quay')
    const from = run.told('index-01').length
    await until(() => run.told('index-01').length > from + 40, 'the index has gone on')
    expect(await recordOf(run, 'request-1')).not.toContain('## Handed over')
    expect(await page(run)).not.toContain('  - Done')
    map.open()
    await until(async () => (await page(run)).includes('  - Done'), 'the harbour is done')
    index.open()
    await over
  })
})

describe('what an agent asked for', { timeout: TIME }, () => {
  it('is told to it also when it had stopped waiting for it', async () => {
    const asks = gate()
    const { run, cast, over } = await started({ stillMs: 200 }, {
      index: () => async function* () {
        yield* workUntilOpen(asks)
        yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
        yield* waitsUntil(/Nobody is at work on anything any more/)
        yield* goesOn('', [])
      },
    })
    cast.play('request-1', async function* () {
      yield call('post', { text: 'The cover has to say which scale the maps have.', wants: 'thing', about: 'book' })
      yield* waitsUntil(/Nobody is at work on anything any more/)
      await until(() => run.told('index-01').join('\n').includes('You still wait for request 1.'), 'the index goes on without the coast')
      yield* handingOnto('The coast, with every name.')
    })
    // Whoever makes the coast takes that along while it waits for the cover: the two wait for each other, and the index for both.
    cast.play('request-2', async function* () {
      yield call('post', { text: 'The maps need a scale.', wants: 'thing', about: 'maps' })
      yield* waitsUntil(/Nobody is at work on anything any more/)
      yield* handingOnto('The cover, with the scale.')
    })
    // The scale goes into the cover, whose maker was done before it was there.
    cast.play(/^request-\d$/, handOver('It is in.'))
    asks.open()
    await until(() => run.told('index-01').join('\n').includes('The coast, with every name.'), 'the index hears of the coast')
    expect(run.told('index-01').join('\n')).toContain('What you asked for is there')
    await run.line('/stop index')
    await over
  })

  it('is told to whoever makes the whole when it is made and waits for the whole', async () => {
    const index = gate()
    const run = await colony()
    const { cast } = run
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    cast.play('planner', planner)
    cast.play(/^judge: /, judge())
    let heard = ''
    cast.play('book-01', async function* () {
      yield call('post', { text: 'The maps need a legend so that they can be joined.', wants: 'thing', about: 'maps' })
      heard = yield say('I wait.')
      yield* coverOf(run)('', [])
    })
    cast.play('maps-01', async function* () {
      yield* workUntilOpen(index)
      yield* handingOnto('Both maps.')
    })
    cast.play('index-01', async function* () {
      yield* workUntilOpen(index)
      yield* handing('The index.')
    })
    cast.play('request-1', async function* () { yield* handingOnto('The legend.') })
    cast.play(/^request-/, async function* () { yield* handingOnto('It is put in.') })
    const over = run.begin(TASK)
    await until(async () => (await recordOf(run, 'request-1')).includes('## Handed over'), 'the legend is handed over')
    await until(async () => (await recordOf(run, 'book-01')).includes('## Handed over'), 'whoever makes the whole goes on')
    expect(index.isOpen()).toBe(false)
    expect(heard).toContain('It goes in once the whole has a first version, which your team makes: go on with what is there.')
    expect(heard).toContain('The legend.')
    index.open()
    await over
  })
})
