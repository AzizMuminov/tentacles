/** What becomes known when judges leave an expected result open or cannot tell whether it is there. */

import { afterEach, describe, expect, it } from 'vitest'

import { call, colony, coverOf, goal, handing, handOver, judge, PLAN, planner, started, takeDown, TASK, TIME, until, workUntil } from './colony-fixture.ts'
import { askedStuckText } from '../src/texts.ts'

afterEach(takeDown, TIME)

describe('a request that judges leave open', { timeout: TIME }, () => {
  it('is told to the agent that waits for it, and the work on it goes on', async () => {
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 1 })
    let stuck = ''
    let there = ''
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' })
      stuck = yield* workUntil(/is not there yet/)
      there = yield* workUntil(/What you asked for is there/)
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* handing('The coast.')
      yield* handing('The coast, with what was missing.')
    })
    cast.play('judge: request-2', judge({ open: [1], nearer: true }))
    await run.line('Draw the harbour.')
    await until(() => there.length > 0, 'the coast is there')
    index.open()
    await over
    expect(stuck).toContain([
      'What you asked for is not there yet (request 2: A map of the coast, north up.) It was handed over once, and a judge found this not reached:',
      '1. A map of the coast, north up.',
      '   Last: It is missing.',
    ].join('\n'))
    expect(stuck).toContain('and you get a message when it is there or is not coming. The newest version is in `parts/maps/current/`. When you can do without it')
    expect(await run.read('plan/results/request-2.md')).toContain('## Stuck: told "request-1"')
  })

  it('stands on the page when the user asked for it', async () => {
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 1 })
    let page = ''
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* handing('The harbour.')
      await until(async () => {
        page = await run.read('plan/PAGE.md')
        return page.includes('A judge did not find this met')
      }, 'the page says it')
      yield* handing('The harbour, with what was missing.')
    })
    cast.play('judge: request-1', judge({ open: [1] }))
    await run.line('Draw the harbour.')
    await until(() => page.length > 0, 'the page says it')
    index.open()
    await over
    expect(page).toContain('A judge did not find this met: Draw the harbour. (the last one found: It is missing.)')
    expect(await run.read('plan/results/request-1.md')).toContain('## Stuck: written on the page')
  })

  it('says after several judges how many they were', async () => {
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 2 })
    let page = ''
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* handing('The harbour.')
      yield* handing('The harbour once more.')
      await until(async () => {
        page = await run.read('plan/PAGE.md')
        return page.includes('did not find this met')
      }, 'the page says it')
      yield* handing('The harbour, with what was missing.')
    })
    cast.play('judge: request-1', judge({ open: [1] }))
    cast.play('judge: request-1', judge({ open: [1] }))
    await run.line('Draw the harbour.')
    await until(() => page.length > 0, 'the page says it')
    index.open()
    await over
    expect(page).toContain('2 judges in a row did not find this met: Draw the harbour. (the last one found: It is missing.)')
  })

  it('stands in its record alone when the agent that asked for it has finished without it', async () => {
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 1 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' })
      yield* handing('The harbour, without the coast.')
    })
    cast.play('request-2', async function* () {
      await until(async () => (await run.read('plan/results/request-1.md')).includes('## Judge: reached'), 'the harbour is done')
      yield* handing('The coast.')
      yield* handing('The coast, with what was missing.')
    })
    cast.play('judge: request-2', judge({ open: [1], nearer: true }))
    // Puts the coast into the harbour, which was done before the coast was there.
    cast.play('request-3', handOver('The harbour with the coast.'))
    await run.line('Draw the harbour.')
    await until(async () => run.has('plan/results/request-2.md') && (await run.read('plan/results/request-2.md')).includes('## Judge: reached'), 'the coast is done')
    index.open()
    await over
    expect(await run.read('plan/results/request-2.md')).toContain('## Stuck\n\n1. A map of the coast, north up.')
  })

  it('is told without a folder while the thing has no version', () => {
    const results = [{ number: 1, expected: 'There is a map.', found: ['Nothing is there.'] }]
    expect(askedStuckText({ number: 3, text: 'A map', times: 2, results, dir: undefined })).toBe([
      'What you asked for is not there yet (request 3: A map.) It was handed over 2 times, and each time a judge found the same expected result not reached:',
      '1. There is a map.\n   Last: Nothing is there.',
      'It is still being worked on, and you get a message when it is there or is not coming. When you can do without it, or with what is there, go on with your task.',
    ].join('\n'))
  })
})

describe('an expected result that no judge could tell', { timeout: TIME }, () => {
  it('stays on the page when later goals of its team are reached', async () => {
    const run = await colony()
    await run.write({
      ...PLAN,
      'plan/teams/maps/goals/02-names.md': goal('The names.', 'Every river has its name.'),
      'work/maps/maps.txt': 'maps\n',
    })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.'))
    run.cast.play('maps-02', handOver('The names.', () => run.write({ 'work/maps/names.txt': 'names\n' })))
    run.cast.play('judge: maps-01', judge({ unseen: [2] }))
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/02: reached')
    expect(await run.read('plan/PAGE.md')).toContain('No judge could see whether this is met: There is a map of the rivers.')
  })
})
