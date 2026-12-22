/** Agents whose work had ended and that a message brings back: what they make counts, and a message that came too late is no way back. */

import { afterEach, describe, expect, it } from 'vitest'

import type { Config } from '../src/index.ts'
import {
  call, colony, coverOf, gate, handing, judge, LONG_PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Gate, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const LOST = 'I do not know how to go on.'
/** One try for each goal, an agent that stops is not asked to go on, and no planner looks at a list that ended. */
const ONCE: Partial<Config> = { goalAttempts: 1, idleNudges: 0, replans: 0 }
const status = (run: Colony): Promise<string> => run.read('plan/results/STATUS.md').catch(() => '')
const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const recordOf = (run: Colony, who: string): Promise<string> => run.read(`plan/results/${who}.md`).catch(() => '')

/** The long plan with maps whose manager stops at once, and with an index that is at work until the gate opens. */
async function lostMaps(index: Gate, goesOn: Part): Promise<{ readonly run: Colony; readonly over: Promise<void> }> {
  const run = await colony(ONCE)
  await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
  run.cast.play('planner', planner)
  run.cast.play(/^judge: /, judge())
  run.cast.play('book-01', coverOf(run))
  run.cast.play('index-01', async function* () {
    yield* workUntilOpen(index)
    yield* handing('The index.')
  })
  run.cast.play('maps-01', async function* (first, tools) {
    yield say(LOST)
    yield* goesOn(first, tools)
  })
  const over = run.begin(TASK)
  await until(async () => (await status(run)).includes(LOST), 'the list of the maps has ended')
  return { run, over }
}

describe('a manager that a message brings back after its goal list ended', { timeout: TIME }, () => {
  it('has its goal again: what it hands over reaches that goal', async () => {
    const index = gate()
    const { run, over } = await lostMaps(index, async function* () { yield* handing('Both maps.') })
    expect(await run.drop({ to: 'maps-01', text: 'Draw them by hand.' })).toBe('')
    await until(async () => (await status(run)).includes('- maps/01: reached'), 'the goal is reached')
    expect(await status(run)).not.toContain(LOST)
    index.open()
    await over
    expect(run.root.session.snapshotEvents().map(event => JSON.stringify(event.data)).join('\n')).toContain('- maps: 1 of 1 goals reached')
  })

  it('is waited for: the work does not end while it is at work', async () => {
    const [index, back] = [gate(), gate()]
    const { run, over } = await lostMaps(index, async function* () {
      back.open()
      await until(async () => (await status(run)).includes('- index/01: reached'), 'the other lists are done')
      for (let step = 0; step < 40; step += 1) yield call('look')
      yield* handing('Both maps.')
    })
    await run.drop({ to: 'maps-01', text: 'Draw them by hand.' })
    await until(() => back.isOpen(), 'the maps are at work again')
    index.open()
    await over
    expect(await recordOf(run, 'maps-01')).toContain('## Judge: reached')
    expect(await status(run)).toContain('- maps/01: reached')
  })
})

describe('a manager that a message brings back after a planner had looked at the end of its list', { timeout: TIME }, () => {
  it('has its goal again when that planner left the list as it was', async () => {
    const index = gate()
    const run = await colony({ ...ONCE, replans: 1 })
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    run.cast.play('planner', planner)
    run.cast.play(/^judge: /, judge())
    run.cast.play('book-01', async function* (first, tools) {
      await until(async () => (await status(run)).includes(LOST), 'the list of the maps has ended')
      yield* coverOf(run)(first, tools)
    })
    run.cast.play('index-01', async function* () {
      yield* workUntilOpen(index)
      yield* handing('The index.')
    })
    run.cast.play('maps-01', async function* () {
      yield say(LOST)
      yield* handing('Both maps.')
    })
    const over = run.begin(TASK)
    await until(() => run.told('planner: goal lists ended').length > 0, 'a planner looks at the plan')
    await run.drop({ to: 'maps-01', text: 'Draw them by hand.' })
    await until(async () => (await status(run)).includes('- maps/01: reached'), 'the goal is reached')
    index.open()
    await over
  })
})

describe('the manager of a request that a message brings back', { timeout: TIME }, () => {
  it('says what the request is about when it had stopped before that', async () => {
    const { run, cast, index, over } = await started({ goalAttempts: 1, idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield say(LOST)
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield* handing('The harbour.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await page(run)).includes(LOST), 'the request waits for the user')
    await run.drop({ to: 'request-1', text: 'Draw it by hand.' })
    await until(async () => (await page(run)).includes('  - Done'), 'the request is done')
    expect(await run.read('plan/teams/harbour/TEAM.md')).toContain('request: 1')
    index.open()
    await over
  })

  it('has the request again: it is done with what that manager hands over', async () => {
    const { run, cast, index, over } = await started({ goalAttempts: 1, idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield say(LOST)
      yield* handing('The harbour.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await page(run)).includes(LOST), 'the request waits for the user')
    await run.drop({ to: 'request-1', text: 'Draw it by hand.' })
    await until(async () => (await page(run)).includes('  - Done'), 'the request is done')
    expect(await page(run)).not.toContain(LOST)
    index.open()
    await over
  })
})

describe('an agent that was stopped while a message for it waited for a free place', { timeout: TIME }, () => {
  it('is ended again when the message brings it back', async () => {
    const tells = gate()
    const { run, cast, index, over } = await started({}, {
      places: 2,
      index: (_run, end) => async function* () {
        yield* workUntilOpen(tells)
        yield call('post', { text: 'The harbour has two quays.', wants: 'nothing', about: 'harbour' })
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield call('post', { text: 'A map of the harbour.', wants: 'thing', about: 'maps' })
      yield say('I wait.')
      yield* workUntilOpen(gate())
    })
    cast.play('request-2', async function* () { yield* workUntilOpen(gate()) })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-2').length > 0, 'the map has the second place')
    tells.open()
    await until(async () => (await run.read('plan/posts/LIST.md').catch(() => '')).includes('two quays'), 'the message is on its way')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    const before = run.told('request-1').length
    // The message goes in now that places are free; whoever it brings back takes no further steps.
    const from = run.told('index-01').length
    await until(() => run.told('index-01').length > from + 60, 'the index has gone on')
    expect(run.told('request-1').length - before).toBeLessThan(3)
    index.open()
    await over
  })
})
