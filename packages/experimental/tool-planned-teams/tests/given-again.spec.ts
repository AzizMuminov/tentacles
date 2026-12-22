/** Pieces that are given out again while a judge or another team still has something of them: who ends, who waits and who begins. */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { storeRequest } from '../src/requests.ts'
import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

vi.mock('../src/requests.ts', { spy: true })

afterEach(async () => {
  vi.mocked(storeRequest).mockReset()
  await takeDown()
}, TIME)

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] }
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
const whole = { found: 'Nothing.', finished: 'Two maps.', pieces: [{ name: 'all', what: 'Both maps.', answers: [1, 2], inside: ['the maps'] }] }
const ALL_IN = /With this, nothing you had given out is at work any more\./

/** A run of the short plan whose cover is reached at once, with this part for the manager of the maps. */
async function maps(manager: (run: Colony) => Part): Promise<Colony> {
  const run = await colony()
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', manager(run))
  run.cast.play(/^judge: /, judge())
  return run
}

/** The steps of an agent that waits until it is told something; `last` is what it was told before. */
async function* waitsUntil(told: RegExp, last = ''): AsyncGenerator<Act, string, string> {
  let heard = last
  while (!told.test(heard)) heard = yield say('I wait.')
  return heard
}

/** The part of a piece that gives its task back. */
const givesBack = (cannot: string): Part => async function* () {
  yield call('handover', { account: 'I looked.', where: 'nowhere', cannot })
}

const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
const recordOf = (run: Colony, who: string): Promise<string> => run.read(`plan/results/${who}.md`).catch(() => '')
const divisions = async (run: Colony): Promise<number> => (await recordOf(run, 'maps-01')).split('## Given out').length - 1
const isJudged = (run: Colony, who: string): Promise<void> => until(() => run.told(`judge: ${who}`).length > 0, `a judge has the hand-over of ${who}`)
const coverIsIn = (run: Colony): Promise<void> =>
  until(async () => (await run.read('parts/INDEX.md').catch(() => '')).includes('The cover.'), 'the cover is in')

describe('a piece that is given out again while a judge has it', { timeout: TIME }, () => {
  it('ends its first agent when the judge leaves something open', async () => {
    let further = -1
    const run = await maps(made => async function* () {
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      await isJudged(made, 'maps-01/streets')
      const pieces = [{ ...streets, name: 'roads', replaces: 'streets' }, { ...rivers, name: 'brooks', replaces: 'rivers' }]
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets, one is missing.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(async () => await divisions(run) === 2, 'the streets are given out again')
      yield* judge({ open: [1] })(first, tools)
    })
    run.cast.play('maps-01/rivers', givesBack('The town has only brooks.'))
    run.cast.play('maps-01/brooks', handOver('The brooks.'))
    run.cast.play('maps-01/roads', async function* () {
      const before = run.told('maps-01/streets').length
      for (let step = 0; step < 40; step += 1) yield call('look')
      further = run.told('maps-01/streets').length - before
      yield* handing('The roads.')
    })
    await run.begin(TASK)
    expect(further).toBeGreaterThanOrEqual(0)
    expect(further).toBeLessThan(3)
  })

  it('waits for that judge also when it is given out a third time meanwhile', async () => {
    let early = -1
    const run = await maps(made => async function* () {
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      await isJudged(made, 'maps-01/streets')
      const second = [streets, { ...rivers, name: 'brooks', replaces: 'rivers' }]
      yield* waitsUntil(/"maps-01\/brooks" gave its task back/, yield call('divide', { ...both, pieces: second }))
      const third = [streets, { ...rivers, name: 'creeks', replaces: 'brooks' }]
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: third }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets, one is missing.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(async () => await divisions(run) === 3, 'the streets are given out a third time')
      for (let step = 0; step < 20; step += 1) yield call('look')
      early = run.told('maps-01/streets-2').length + run.told('maps-01/streets-3').length
      yield* judge({ open: [1] })(first, tools)
    })
    run.cast.play('maps-01/rivers', givesBack('The town has only brooks.'))
    run.cast.play('maps-01/brooks', givesBack('The town has only creeks.'))
    run.cast.play('maps-01/creeks', handOver('The creeks.'))
    run.cast.play('maps-01/streets-3', handOver('The streets.'))
    await run.begin(TASK)
    expect(early).toBe(0)
    expect(run.told('maps-01/streets-2')).toEqual([])
    expect(run.told('maps-01/streets-3')).not.toEqual([])
    expect(await recordOf(run, 'maps-01/streets')).toContain('maps-01 gave its task to')
  })

  it('starts what waits for its new agent when the judge finds the old one\'s work met', async () => {
    const run = await maps(made => async function* () {
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      await isJudged(made, 'maps-01/streets')
      const pieces = [{ ...streets, name: 'roads', replaces: 'streets' }, { ...rivers, name: 'brooks', replaces: 'rivers', waits: ['roads'] }]
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(async () => await divisions(run) === 2, 'the streets are given out again')
      yield* judge()(first, tools)
    })
    run.cast.play('maps-01/rivers', givesBack('The town has only brooks.'))
    run.cast.play('maps-01/brooks', handOver('The brooks.'))
    await run.begin(TASK)
    expect(run.told('maps-01/roads')).toEqual([])
    expect(run.told('maps-01/brooks')).not.toEqual([])
    expect(await recordOf(run, 'maps-01/brooks')).toContain('## Judge: reached')
  })
})

describe('a piece that another team is asked for', { timeout: TIME }, () => {
  it('ends the agent it replaces', async () => {
    let ended = ''
    const run = await maps(made => async function* () {
      await coverIsIn(made)
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      const cover = { name: 'cover', what: 'The cover shows the streets.', answers: [1], inside: ['the cover'], of: 'book', replaces: 'streets' }
      const back = yield call('divide', { ...both, pieces: [cover, { ...rivers, name: 'brooks', replaces: 'rivers' }] })
      yield* waitsUntil(/What you asked for is there/, back)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', goesOn)
    run.cast.play('maps-01/rivers', async function* () {
      await until(() => run.told('maps-01/streets').length > 0, 'the streets are at work')
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'The town has only brooks.' })
    })
    run.cast.play('maps-01/brooks', handOver('The brooks.'))
    run.cast.play('request-1', async function* () {
      await until(async () => (await recordOf(run, 'maps-01/streets')).includes('## Work ended'), 'the streets have ended')
      ended = await recordOf(run, 'maps-01/streets')
      await run.write({ 'work/book/cover.txt': 'cover with streets\n' })
      yield* handingOnto('The cover with the streets.')
    })
    await run.begin(TASK)
    expect(ended).toContain('maps-01 asked team book for it.')
  })

  it('takes the place of one that was given back', async () => {
    const run = await maps(made => async function* () {
      await coverIsIn(made)
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      const cover = { name: 'cover', what: 'The cover shows the rivers.', answers: [2], inside: ['the cover'], of: 'book', replaces: 'rivers' }
      yield* waitsUntil(/What you asked for is there/, yield call('divide', { ...both, pieces: [cover] }))
      yield* handing('The map of the streets, and a cover with the rivers.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', givesBack('The rivers are on the cover already.'))
    run.cast.play('request-1', async function* () {
      await run.write({ 'work/book/cover.txt': 'cover with rivers\n' })
      yield* handingOnto('The cover with the rivers.')
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('- maps/01: reached')
    expect(await recordOf(run, 'maps-01/rivers')).not.toContain('asked team book for it')
  })

  it('ends with its task when the user stops that task while the other team is asked', async () => {
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    const { run, cast, index, over } = await started()
    const piece = (name: string) => ({ name, what: `The ${name}.`, answers: [1], inside: [name] })
    const harbour = { found: 'Nothing.', finished: 'A harbour.', joins: 'side by side' }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield* waitsUntil(/"request-1\/sea" gave its task back/, yield call('divide', { ...harbour, pieces: [piece('quay'), piece('sea')] }))
      vi.mocked(storeRequest).mockImplementationOnce(async (...request) => {
        await run.line('/stop 1')
        return store(...request)
      })
      yield call('divide', { ...harbour, pieces: [piece('quay'), { ...piece('map'), of: 'maps' }] })
    })
    cast.play('request-1/quay', goesOn)
    cast.play('request-1/sea', async function* () {
      await until(() => run.told('request-1/quay').length > 0, 'the quay is at work')
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'There is no sea.' })
    })
    cast.play('request-2', async function* () { yield* handingOnto('The map with the harbour.') })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('You stopped it'), 'it is stopped')
    await until(async () => (await recordOf(run, 'request-1/quay')).includes('## Work ended'), 'the quay has ended')
    const before = run.told('request-1/quay').length
    const from = run.told('index-01').length
    await until(() => run.told('index-01').length > from + 40, 'the index has gone on')
    expect(run.told('request-1/quay').length - before).toBeLessThan(3)
    index.open()
    await over
  })
})

describe('the name and the size of what is given out again', { timeout: TIME }, () => {
  it('is refused for a hire that has the name of somebody at work, and that one keeps its task', async () => {
    let answer = ''
    const run = await maps(() => async function* () {
      yield* waitsUntil(ALL_IN, yield call('divide', whole))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all', async function* () {
      yield call('hire', { name: 'signs', task: 'The signs of the streets.', expected: ['Every street has a sign.'], inside: ['the streets'] })
      const second = { task: 'The signs of the rivers.', expected: ['Every river has a sign.'], inside: ['the rivers'] }
      answer = yield call('hire', { name: 'signs', ...second })
      yield* waitsUntil(ALL_IN, yield call('hire', { name: 'boards', ...second }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all/signs', async function* () {
      await until(() => run.told('maps-01/all/boards').length > 0, 'the second one is at work')
      yield* handing('The signs of the streets.')
    })
    run.cast.play('maps-01/all/boards', handOver('The signs of the rivers.'))
    await run.begin(TASK)
    expect(answer).toContain('somebody you hired as "signs" is at work')
    expect(answer).toContain('`replaces`')
    expect(await recordOf(run, 'maps-01/all/signs')).not.toContain('## Work ended')
    expect(await recordOf(run, 'maps-01/all/signs')).toContain('## Judge: reached')
  })

  it('is refused for one team that would have the giver\'s whole goal, also after one agent gave the whole back', async () => {
    let answer = ''
    const run = await maps(() => async function* () {
      yield* waitsUntil(/gave its task back/, yield call('divide', whole))
      const town = { name: 'town', what: 'Every map of the town.', answers: [1, 2], inside: ['the streets', 'the rivers'], replaces: 'all' }
      answer = yield call('divide', { ...whole, pieces: [town] })
      yield* waitsUntil(ALL_IN, yield call('divide', both))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all', async function* () {
      yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the streets', 'the rivers'] })
    })
    run.cast.play(/^maps-01\/(?:streets|rivers)$/, handOver('It is there.'))
    await run.begin(TASK)
    expect(answer).toContain('would be a team for your whole goal')
    expect(run.told('maps-01/town')).toEqual([])
  })
})
