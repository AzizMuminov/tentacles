/** What a run that goes on after a stop takes up again, what it leaves, and what it tells whoever goes on. */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  call, colony, coverOf, gate, handOver, judge, LONG_PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
const status = (run: Colony): Promise<string> => run.read('plan/results/STATUS.md').catch(() => '')
const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const recordOf = (run: Colony, who: string): Promise<string> => run.read(`plan/results/${who}.md`).catch(() => '')
const areAtWork = (run: Colony, ...who: string[]): Promise<void> =>
  until(() => who.every(name => run.told(name).length > 0), `${who.join(', ')} are at work`)

/** Stop a run, and leave nothing in the watched folder: the next run numbers its lines from 1 again. */
async function stop(run: Colony): Promise<void> {
  await run.ctx.fiber.dispose()
  await rm(join(run.folder, 'messages'), { recursive: true, force: true })
}

/** The long plan with everybody at work, none of whom ends. */
async function allAtWork(): Promise<Colony> {
  const run = await colony()
  await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
  run.cast.play('planner', planner)
  run.cast.play(/^(?:book|maps|index)-01$/, goesOn)
  void run.begin(TASK)
  await areAtWork(run, 'book-01', 'maps-01', 'index-01')
  return run
}

describe('a new plan in a folder that was used before, once it is stopped and goes on', { timeout: TIME }, () => {
  it('takes up its own requests and versions, not those of the plan before it', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* goesOn('', [])
    })
    await first.line('Draw the rivers in blue.')
    await until(async () => (await recordOf(first, 'request-1')).includes('Blue rivers.'), 'request 1 is taken on')
    await stop(first)

    const second = await colony({}, { folder: first.folder })
    second.cast.play('planner', planner)
    second.cast.play(/^(?:book|maps|index)-01$/, goesOn)
    second.cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'A quay.' })
      yield* goesOn('', [])
    })
    void second.begin('Write a handbook about the harbour.')
    await areAtWork(second, 'book-01', 'maps-01', 'index-01')
    await second.line('Draw the quay.')
    await until(async () => (await recordOf(second, 'request-2')).includes('A quay.'), 'request 2 is taken on')
    await stop(second)

    const third = await colony({ continuePlan: true }, { folder: first.folder })
    third.cast.play(/./, goesOn)
    void third.begin('Write a handbook about the harbour.')
    await areAtWork(third, 'book-01-2', 'maps-01-2', 'index-01-2', 'request-2-2')
    expect(third.told('request-1-2')).toEqual([])
    expect(third.told('maps-01-2')[0]).toContain('Draw the quay.')
    expect(third.told('maps-01-2')[0]).not.toContain('Draw the rivers in blue.')
    expect(await page(third)).not.toContain('Draw the rivers in blue.')
    // The cover and the maps that were accepted before are of the other handbook.
    expect(third.told('maps-01-2')[0]).not.toContain('Both maps')
    expect(await third.read('parts/INDEX.md').catch(() => '')).toBe('')
  })
})

describe('a run that goes on after a stop', { timeout: TIME }, () => {
  it('tells whoever has the work of an asker now what that one had asked for', async () => {
    const asks = gate()
    const { run: first, cast } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(asks)
        yield call('post', { text: 'A list of the streets.', wants: 'thing', about: 'maps' })
        yield* goesOn('', [])
      },
    })
    cast.play('request-1', goesOn)
    asks.open()
    await areAtWork(first, 'request-1')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('index-01-2', goesOn)
    second.cast.play('request-1-2', handOver('The list of the streets, by name.', () => second.write({ 'work/maps/streets.txt': 'streets\n' })))
    void second.begin(TASK)
    await until(() => second.told('index-01-2').join('\n').includes('The list of the streets, by name.'), 'the index hears of the list')
  })

  it('gives a team what it had written about its material although the plan is taken from before a half change', async () => {
    const { run: first } = await started()
    await first.write({ 'plan/teams/index/MATERIAL.md': 'The picture shows an index in three columns.\n' })
    // A planner's change, half made: one goal has no expected results, and a new team has written nothing but its material.
    await first.write({ 'plan/teams/maps/goals/02-names.md': 'Names on the maps.\n', 'plan/teams/coast/MATERIAL.md': 'A coast.\n' })
    await first.ctx.fiber.dispose()
    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play('index-01-2', goesOn)
    void second.begin(TASK)
    await areAtWork(second, 'index-01-2')
    expect(await page(second)).toContain('Nothing has to be done unless that change is to be made after all')
    expect(second.told('index-01-2')[0]).toContain('The picture shows an index in three columns.')
    expect(second.has('plan/teams/coast')).toBe(false)
    expect(await second.read('plan/results/plan-unread-1/teams/coast/MATERIAL.md')).toBe('A coast.\n')
  })

  it('judges what is handed over after a turn that ended while a judge\'s place waited for the whole', async () => {
    const first = await allAtWork()
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true, judgeSeats: 1, replans: 0 }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play(/^(?:book|index)-01-2$/, goesOn)
    second.cast.play('maps-01-2', handOver('Both maps.'))
    const turn = second.begin(TASK)
    // There is no whole yet, so what the maps are judged in is waited for.
    await until(async () => (await recordOf(second, 'maps-01-2')).includes('## Handed over'), 'the maps are handed over')
    await areAtWork(second, 'book-01-2', 'index-01-2')
    second.root.cancel({ kind: 'user' })
    await turn
    second.cast.play('book-01-3', coverOf(second))
    second.cast.play('maps-01-3', handOver('Both maps.'))
    second.cast.play('index-01-3', handOver('The index.'))
    await second.begin(TASK)
    expect(await status(second)).toContain('- maps/01: reached')
  })

  it('tells a manager that begins with what the user took as it is to hand that over, and no judge looks', async () => {
    const first = await allAtWork()
    expect(await first.line('/accept maps')).toContain('is taken as it is')
    await until(() => first.has('plan/results/AS-IT-IS.json') || first.has('plan/results'), 'it is kept')
    await stop(first)

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: (?:book|index)/, judge())
    second.cast.play('book-01-2', coverOf(second))
    second.cast.play('index-01-2', goesOn)
    second.cast.play('maps-01-2', handOver('What was there.'))
    void second.begin(TASK)
    await until(async () => (await status(second)).includes('- maps/01: reached'), 'the maps are in')
    expect(second.told('maps-01-2')[0]).toContain('The user takes what is there as it is. Hand it over with handover as it stands now. No judge looks at it.')
    expect(second.told('judge: maps-01-2')).toEqual([])
  })
})

describe('a piece that uses the thing of another team in a plan without a whole', { timeout: TIME }, () => {
  it('is told that what is there now is the newest', async () => {
    const run = await colony()
    const { 'plan/WHOLE.md': _whole, ...plan } = LONG_PLAN
    const goes = gate()
    await run.write({ ...plan, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', goesOn)
    run.cast.play('maps-01', handOver('Both maps are in work/maps.'))
    run.cast.play('index-01', async function* () {
      yield* workUntilOpen(goes)
      yield call('divide', {
        found: 'Nothing.', finished: 'An index.', joins: 'side by side',
        pieces: [
          { name: 'streets', what: 'The streets.', answers: [1], uses: ['maps'], inside: ['the streets'] },
          { name: 'rivers', what: 'The rivers.', expected: ['They are there.'], inside: ['the rivers'] },
        ],
      })
      while (true) yield say('I wait.')
    })
    run.cast.play(/^index-01\//, goesOn)
    run.cast.play(/^judge: /, judge())
    void run.begin(TASK)
    await until(async () => (await status(run)).includes('- maps/01: reached'), 'the maps are done')
    goes.open()
    await areAtWork(run, 'index-01/streets')
    expect(run.told('index-01/streets')[0]).toContain('It is a team that works in the project\'s files: what is there now is the newest.')
  })
})
