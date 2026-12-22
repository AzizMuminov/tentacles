import { afterEach, describe, expect, it, vi } from 'vitest'

import { call, colony, coverOf, gate, handing, handOver, judge, PLAN, planner, takeDown, TASK, TIME, until, workUntil, workUntilOpen } from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'
import type { Config } from '../src/index.ts'

afterEach(takeDown, TIME)

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the north', 'the south'] }
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
const north = { name: 'north', task: 'The rivers of the north.', expected: ['Every river of the north is there.'], inside: ['the north'] }

/** A run in which the manager of the maps gives out both maps, with this many levels of agents below the first one. */
async function maps(levels: number, config: Partial<Config> = {}): Promise<Colony> {
  const run = await colony(config)
  vi.spyOn(run.ctx.subagents, 'resolveMaxDepth').mockReturnValue(levels)
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', async function* () {
    yield call('divide', both)
    yield* handing('Both maps.')
  })
  run.cast.play('maps-01/streets', handOver('The streets.'))
  run.cast.play(/^judge: /, judge())
  return run
}

/** What stands on the page for the user, empty while there is no page. */
const pageOf = async (run: Colony): Promise<string> => run.has('plan/PAGE.md') ? run.read('plan/PAGE.md') : ''

describe('an agent with no level of agents left below it', { timeout: TIME }, () => {
  it('makes a piece with several things in it alone, whatever it or the user says', async () => {
    const run = await maps(2)
    const said = gate()
    run.cast.play('maps-01/rivers', async function* () {
      yield* workUntilOpen(said)
      expect(yield call('hire', north)).toContain('Nobody can be put to work below you, so nothing was given out: make this part yourself.')
      expect(yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the north', 'the south'] }))
        .toBe('The task stays with you, because nobody can be put to work below you. Make these pieces one after the other, put them together, and hand over when the task is done.')
      yield* handing('The rivers.')
    })
    const over = run.begin(TASK)
    await until(async () => (await pageOf(run)).includes('- maps-01/rivers, 2 things: no level of agents is left below it'), 'the page names it')
    expect(await run.line('/new-team maps-01/rivers')).toBe(
      'maps-01/rivers stays with one agent, because no level of agents is left below it. Write what you want made there in words of your own, and it gets a manager of its own.',
    )
    said.open()
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
    expect(run.has('plan/requests')).toBe(false)
  })

  it('has a team in its place where there is a level for the agents of that team', async () => {
    const run = await maps(3, { teams: { firstTask: 1 } })
    const part: Part = (first, tools) => {
      expect(tools).toContain('divide')
      return handOver('The rivers.')(first, tools)
    }
    run.cast.play('maps-01/rivers', part)
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })
})

describe('an agent whose task turns out to be several pieces when no team can take it over', { timeout: TIME }, () => {
  it('keeps those at work it has put to work before', async () => {
    const run = await maps(10, { teams: { firstTask: 0 } })
    const said = gate()
    run.cast.play('maps-01/rivers', async function* () {
      expect(yield call('hire', north)).toContain('"maps-01/rivers/north", one worker, works on it.')
      expect(yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the north', 'the south'] }))
        .toContain('Give each of these pieces to an agent of its own with hire')
      said.open()
      yield* workUntil(/"maps-01\/rivers\/north" handed over/)
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/rivers/north', async function* () {
      yield* workUntilOpen(said)
      yield* handing('The north.')
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/maps-01/rivers/north.md')).not.toContain('Work ended')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })
})
