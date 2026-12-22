/** Hand-overs whose work was divided further, stopped or ended while they waited or a judge looked. */

import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

vi.mock('node:fs/promises', { spy: true })

afterEach(async () => {
  vi.resetAllMocks()
  await takeDown()
}, TIME)

const silent: Part = async function* () { while (true) yield say('It is fine.') }

/** A joining command that waits while the run folder has a file `hold`, and says so with a file `joining`. */
const SLOW = `run="$WHOLE/../../.."
if [ -e "$run/hold" ]; then touch "$run/joining"; while [ -e "$run/hold" ]; do sleep 0.02; done; fi
for part in "$PARTS"/*; do cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): 1 file"; done
`

/** Whether the record of a place has a heading. */
const recorded = (made: Colony, name: string, heading: RegExp) => async (): Promise<boolean> =>
  made.has(`plan/results/${name}.md`) && heading.test(await made.read(`plan/results/${name}.md`))

describe('a piece that was the whole task of its giver when it was handed over', { timeout: TIME }, () => {
  it('leaves its version with the giver, also when that has given out more meanwhile', async () => {
    const { run: made, cast, index, over } = await started()
    const looking = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const rivers = { name: 'rivers', what: 'Blue rivers.', answers: [1], inside: ['the rivers'] }
      const harbour = { name: 'harbour', what: 'The harbour.', answers: [2], inside: ['the harbour'] }
      yield call('divide', { found: 'One map.', finished: 'Blue rivers.', pieces: [rivers] })
      let told = yield call('divide', {
        found: 'One map.', finished: 'Blue rivers and the harbour.', pieces: [harbour], joins: 'side by side',
      })
      while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
      told = yield* handing('Blue rivers and the harbour.')
      if (told.includes('went in since you began')) yield* handing('Blue rivers and the harbour.')
    })
    cast.play('request-1/rivers', handOver('Blue rivers.'))
    cast.play('request-1/harbour', handOver('The harbour.'))
    cast.play('judge: request-1/rivers', async function* (first, tools) {
      looking.open()
      await until(() => made.has('plan/results/request-1/harbour.md'), 'the harbour is given out too')
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is about the same map.' }) })
    await made.line('Draw the rivers in blue.')
    await until(() => looking.isOpen(), 'a judge has the rivers')
    await made.line('Show the harbour.')
    await until(async () => ((await made.read('plan/PAGE.md')).match(/- Done/g) ?? []).length === 2, 'both requests are done')
    index.open()
    await over
    expect(made.told('request-1').join('\n')).not.toContain('went in since you began')
  })

  it('comes back to its maker when another version went in first, also when its giver has given out more meanwhile', async () => {
    const { run: made, cast } = await started()
    const looking = gate()
    const second = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const rivers = { name: 'rivers', what: 'Blue rivers.', answers: [1], inside: ['the rivers'] }
      const harbour = { name: 'harbour', what: 'The harbour.', answers: [2], inside: ['the harbour'] }
      yield call('divide', { found: 'One map.', finished: 'Blue rivers.', pieces: [rivers] })
      yield call('divide', { found: 'One map.', finished: 'Blue rivers and the harbour.', pieces: [harbour], joins: 'side by side' })
      while (true) yield say('I wait.')
    })
    cast.play('request-1/rivers', async function* () {
      yield* handing('Blue rivers.')
      while (true) yield say('I wait.')
    })
    cast.play('request-1/harbour', async function* () { yield* workUntilOpen(gate()) })
    cast.play('judge: request-1/rivers', async function* (first, tools) {
      looking.open()
      await until(() => second.isOpen(), 'the other version is in')
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is about the same map.' }) })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green woods.' })
      yield* handing('Green woods.')
    })
    await made.line('Draw the rivers in blue.')
    await until(() => looking.isOpen(), 'a judge has the rivers')
    await made.line('Show the harbour.')
    await until(() => made.told('request-1/harbour').length > 0, 'the harbour is given out too')
    await made.line('Draw the woods in green.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('- Done'), 'the woods are done')
    second.open()
    await until(recorded(made, 'request-1/rivers', /## (Judge|Version 3 went in first)/), 'the judge is done with the rivers')
    const heard = (): boolean => made.told('request-1/rivers').some(text => text.includes('went in since you began'))
    await until(heard, 'the maker of the rivers has heard')
  })
})

describe('a hand-over whose work the user has stopped', { timeout: TIME }, () => {
  it('gets no judge when the whole it waited for is there', async () => {
    const waits = gate()
    const dealtWith = gate()
    const made = await colony()
    await made.write({
      ...PLAN, 'work/maps/maps.txt': 'maps\n', 'plan/teams/book/goals/02-order.md': goal('The order.', 'It is in order.'),
    })
    made.cast.play('planner', planner)
    made.cast.play('book-01', async function* (first, tools) {
      yield* workUntilOpen(waits)
      yield* coverOf(made)(first, tools)
    })
    made.cast.play('book-02', async function* () {
      yield* workUntilOpen(dealtWith)
      yield* handing('The order.')
    })
    made.cast.play('maps-01', handOver('Both maps.'))
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(recorded(made, 'maps-01', /## Handed over/), 'the maps are handed over')
    await made.line('/stop maps-01')
    waits.open()
    await until(recorded(made, 'maps-01', /## (Judged after its work ended|Not judged)/), 'the maps are dealt with')
    dealtWith.open()
    await over
    expect(made.told('judge: maps-01')).toEqual([])
  })

  it('gets no judge when it was stopped while the joining command ran', async () => {
    const dealtWith = gate()
    const made = await colony()
    await made.write({
      ...PLAN, 'work/maps/maps.txt': 'maps\n', 'plan/teams/book/goals/02-order.md': goal('The order.', 'It is in order.'),
    })
    made.cast.play('planner', planner)
    made.cast.play('book-01', handOver('The cover.', () => made.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': SLOW })))
    made.cast.play('book-02', async function* () {
      yield* workUntilOpen(dealtWith)
      yield* handing('The order.')
    })
    made.cast.play('maps-01', async function* () {
      await until(() => made.told('book-02').length > 0, 'the cover is in')
      await made.write({ hold: '' })
      yield* handing('Both maps.')
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.has('joining'), 'the maps are on their way into the whole')
    await made.line('/stop maps-01')
    await rm(join(made.folder, 'hold'))
    await until(recorded(made, 'maps-01', /## (Judged after its work ended|Not judged)/), 'the maps are dealt with')
    dealtWith.open()
    await over
    expect(made.told('judge: maps-01')).toEqual([])
  })

  it('gets no second judge when the first gives no report', async () => {
    const { run: made, cast, index, over } = await started()
    const stopped = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    const late: Part = async function* (first, tools) {
      await until(() => stopped.isOpen(), 'the request is stopped')
      yield* silent(first, tools)
    }
    cast.play('judge: request-1', late)
    cast.play('judge: request-1', late)
    await made.line('Draw the rivers in blue.')
    await until(() => made.told('judge: request-1').length > 0, 'a judge has it')
    await made.line('/stop 1')
    stopped.open()
    await until(recorded(made, 'request-1', /## Judged after its work ended/), 'the judge is done')
    index.open()
    await over
    expect(made.told('judge: request-1').filter(text => text.includes('# Expected results'))).toHaveLength(1)
  })
})

describe('the page for the user', { timeout: TIME }, () => {
  it('says that the work has ended once the plugin is unloaded, also when the disk is slow', async () => {
    const { writeFile: write } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    const made = await colony()
    await made.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    made.cast.play('planner', planner)
    made.cast.play('book-01', async function* () { yield* workUntilOpen(gate()) })
    made.cast.play('maps-01', handOver('Both maps.'))
    void made.begin(TASK)
    await until(recorded(made, 'maps-01', /## Handed over/), 'the maps are handed over')
    vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
      if (typeof path === 'string' && path.includes('PAGE.md')) await new Promise(resolve => setTimeout(resolve, 300))
      await write(path, data, options)
    })
    await made.ctx.fiber.dispose()
    expect(await made.read('plan/PAGE.md')).toContain('The work has ended.')
  })
})
