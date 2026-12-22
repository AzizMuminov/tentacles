import { afterEach, describe, expect, it } from 'vitest'

import { call, colony, coverOf, handing, handOver, judge, PLAN, planner, takeDown, TASK, TIME } from './colony-fixture.ts'

afterEach(takeDown, TIME)

describe('a plan', { timeout: TIME }, () => {
  it('is worked on every level: a piece with several things inside is a team, any other goes to one agent', async () => {
    const run = await colony()
    const { cast } = run
    await run.write(PLAN)
    cast.play('planner', planner)
    cast.play('book-01', coverOf(run))
    cast.play('maps-01', async function* () {
      const back = yield call('divide', {
        found: 'Nothing.',
        finished: 'Two maps.',
        pieces: [
          { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the old town', 'the new town'] },
          { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
        ],
        joins: 'both files lie in the folder of the team',
      })
      expect(back).toContain('"maps-01/streets": a team')
      expect(back).toContain('"maps-01/rivers": one worker')
      yield* handing('Both maps.')
    })
    cast.play('maps-01/streets', async function* (first, tools) {
      expect(tools).toContain('divide')
      expect(first).toContain(TASK)
      yield call('divide', {
        found: 'Nothing.',
        finished: 'A map of the streets.',
        pieces: [
          { name: 'old', what: 'The old town.', answers: [1], inside: ['the old town'] },
          { name: 'new', what: 'The new town.', answers: [1], inside: ['the new town'] },
        ],
        joins: 'the two halves lie side by side in one file',
      })
      yield* handing('The map of the streets.')
    })
    cast.play('maps-01/streets/old', handOver('The old town.', () => run.write({ 'work/maps/old.txt': 'old town\n' })))
    cast.play('maps-01/streets/new', handOver('The new town.', () => run.write({ 'work/maps/new.txt': 'new town\n' })))
    cast.play('maps-01/rivers', async function* (first, tools) {
      expect(tools).toContain('hire')
      expect(tools).not.toContain('divide')
      expect(first).toContain('There is a map of the rivers.')
      await run.write({ 'work/maps/rivers.txt': 'rivers\n' })
      yield* handing('The map of the rivers.')
    })
    cast.play(/^judge: /, judge())

    await run.begin(TASK)

    expect(await run.read('plan/results/STATUS.md')).toBe('# Where the plan stands\n\n## book\n- book/01: reached\n\n## maps\n- maps/01: reached\n')
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nnew town\nold town\nrivers\n')
  })
})
