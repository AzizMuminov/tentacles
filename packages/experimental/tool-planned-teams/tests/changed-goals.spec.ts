/** Goals that a planner called back changes while somebody is at work on them. */

import { rename } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, LONG_PLAN, planner, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const GOAL = 'plan/teams/index/goals/01-index.md'
const TAKEN_OVER = `plan/results/${GOAL}`

const status = async (run: Colony): Promise<string[]> => (await run.read('plan/results/STATUS.md')).split('\n').filter(line => line.includes('index/'))
/** What the judges of the index were told, all together. */
const judged = (run: Colony): string => run.cast.heard.filter(one => one.who.startsWith('judge: index')).map(one => one.text).join('\n')

/** A run whose index is at work while a planner is called back because the other lists ended, and changes the plan. */
async function changedBy(plan: Record<string, string>, change: (run: Colony) => Promise<void>): Promise<Colony> {
  const run = await colony({ replans: 1 })
  const { cast } = run
  const changed = gate()
  await run.write({ ...LONG_PLAN, ...plan, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
  cast.play('planner', planner)
  cast.play('book-01', coverOf(run))
  cast.play('maps-01', handOver('Both maps.'))
  cast.play('index-01', async function* () {
    yield* workUntilOpen(changed)
    yield* handing('The index as it was asked for first.')
  })
  cast.play(/^index-0\d/, handOver('The index as it is asked for now.'))
  cast.play(/^judge: /, judge())
  let isChanged = false
  cast.play('planner: goal lists ended', async function* () {
    await change(run)
    isChanged = true
    yield call('submit_plan')
  })
  const over = run.begin(TASK)
  await until(async () => isChanged && await run.read(TAKEN_OVER).catch(() => '') === await run.read(GOAL), 'the change is taken over')
  changed.open()
  await over
  return run
}

describe('a goal that a planner changes while its manager is at work', { timeout: TIME }, () => {
  it('goes to a new manager with what is asked for now, and is judged by that', async () => {
    const run = await changedBy({}, made =>
      made.write({ [GOAL]: goal('The index, with page numbers.', 'There is an index.', 'Every entry has its page number.') }))
    expect(await status(run)).toEqual(['- index/01: reached'])
    expect(run.told('index-01-2')[0]).toContain('Every entry has its page number.')
    expect(judged(run)).toContain('Every entry has its page number.')
    expect(await run.read('plan/results/index-01.md')).toContain('## Work ended')
  })

  it('is worked on when it takes the number of a goal that was given up', async () => {
    const names = 'plan/teams/index/goals/02-names.md'
    const run = await changedBy({ [names]: goal('A list of names.', 'Every name is in the list.') }, made =>
      rename(join(made.folder, names), join(made.folder, GOAL)))
    expect(await status(run)).toEqual(['- index/01: reached'])
    expect(judged(run)).toContain('Every name is in the list.')
    expect(judged(run)).not.toContain('There is an index.')
  })

  it('stays with its manager when only its line breaks and spaces changed', async () => {
    const run = await changedBy({ [GOAL]: goal('The index of the whole\nhandbook.', 'There is an index.') }, made =>
      made.write({ [GOAL]: goal('The index of the whole handbook. ', 'There is  an index.') }))
    expect(await status(run)).toEqual(['- index/01: reached'])
    expect(run.told('index-01-2')).toEqual([])
    expect(await run.read('plan/results/index-01.md')).toContain('## Judge: reached')
  })
})

describe('a planner called back', { timeout: TIME }, () => {
  it('is told that a goal somebody is at work on stays with them until its file is changed', async () => {
    const run = await changedBy({}, async () => undefined)
    expect(run.told('planner: goal lists ended')[0]).toContain('A goal somebody is at work on stays with them for as long as you leave its file as it is; once you change it, a new manager takes it over.')
    expect(run.told('index-01-2')).toEqual([])
  })
})
