/** What ends, and who hears of it, when words of the user that somebody took along are stopped or replaced. */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { workCopy } from '../src/copies.ts'
import { call, gate, handing, handOver, say, started, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Act, Colony, Gate, Part } from './colony-fixture.ts'

vi.mock('../src/copies.ts', { spy: true })

afterEach(async () => {
  vi.mocked(workCopy).mockReset()
  await takeDown()
}, TIME)

const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const heard = (run: Colony, who: string): string => run.told(who).join('\n')
/** Everybody who was told anything. */
const names = (run: Colony): string[] => [...new Set(run.cast.heard.map(one => one.who))]

/** What the page says of one request: its line and the points under it. */
async function entry(run: Colony, request: number): Promise<string> {
  return new RegExp(`- \\*\\*Request ${request}\\*\\*[^\\n]*\\n(?: {2}- [^\\n]*\\n)*`).exec(await page(run))?.[0] ?? ''
}

/** The state of a request as it is kept. */
async function stateOf(run: Colony, request: number): Promise<string | undefined> {
  const kept = await run.read(`plan/requests/000${request}/STANDING.json`).catch(() => '')
  return /"state": "([^"]*)"/.exec(kept)?.[1]
}

/** The numbered expected results in the first message of an agent. */
const asked = (run: Colony, who: string): string[] =>
  (/# Expected results\n\n((?:\d+\. .*(?:\n|$))+)/.exec(run.told(who)[0] ?? '')?.[1] ?? '').split('\n').filter(line => line.length > 0)

const piece = (name: string, more: object = {}) => ({ name, what: `The ${name}.`, answers: [1], inside: [`the ${name}`], ...more })
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
async function* waits(): AsyncGenerator<Act, never, string> { while (true) yield say('I wait.') }

/** The part of a manager that gives its task out once the gate opens, and waits. */
const givesOut = (ready: Gate, ...pieces: readonly object[]): Part => async function* () {
  yield* workUntilOpen(ready)
  yield call('divide', { found: 'Nothing.', finished: 'It is there.', joins: 'side by side', pieces })
  yield* waits()
}

/** Until an agent has taken a number of further steps: what was sent before that has reached everybody. */
async function steps(run: Colony, who: string, count = 40): Promise<void> {
  const from = run.told(who).length
  await until(() => run.told(who).length > from + count, `${who} has gone on`)
}

/** Whether an agent takes steps while another one goes on. */
async function goesOnBeside(run: Colony, who: string, other: string): Promise<boolean> {
  const from = run.told(who).length
  await steps(run, other)
  return run.told(who).length > from + 5
}

describe('words that somebody took along', { timeout: TIME }, () => {
  it('are told to a manager that had not begun, and also which of them are stopped by then', async () => {
    const asks = gate()
    const { run, cast, index, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(asks)
        yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
        yield call('post', { text: 'A list of the streets. It names every street once.', wants: 'thing', about: 'maps' })
        yield call('post', { text: 'A list of the ships.', wants: 'thing', about: 'maps' })
        yield* workUntilOpen(index)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', goesOn)
    await until(async () => (await run.read('parts/INDEX.md').catch(() => '')).includes('maps'), 'the maps are in')
    const full = vi.spyOn(run.ctx.subagents, 'capacityOf').mockReturnValue({ running: 32, limit: 32 })
    asks.open()
    await until(async () => await stateOf(run, 3) === 'given-on', 'requests 2 and 3 are given along')
    expect(await run.line('/stop 3')).toBe('Stopped: request 3.')
    full.mockRestore()
    await until(() => heard(run, 'request-1').includes('Request 3 does not belong'), 'whoever makes them hears of all three')
    expect(run.told('request-1')[0]).toContain('A map of the coast.')
    expect(asked(run, 'request-1')).toEqual(['1. A map of the coast.', '2. A list of the streets. It names every street once.'])
    expect(heard(run, 'request-1')).toContain('"index-01" asks for this too (request 2), and you have the thing in hand, so it belongs to your task from now on:\n\nA list of the streets. It names every street once.')
    expect(heard(run, 'request-1')).toContain('Request 3 does not belong to your task any more (the user stopped it): A list of the ships.\n\nThe expected results of your task are now:\n1. A map of the coast.\n2. A list of the streets. It names every street once.')
    await run.line('/stop maps')
    index.open()
    await over
  })

  it('are told to a manager that had not begun, and also which of them newer words replaced by then', async () => {
    const { run, cast, index, over } = await started()
    const copied = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Larger letters.' })
      yield* goesOn('', [])
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side',
        pieces: [piece('coast', { of: 'maps' }), piece('ships', { answers: [2], of: 'maps' }), piece('quays', { answers: [3] })],
      })
      yield* waits()
    })
    cast.play('request-2/quays', goesOn)
    cast.play(/^request-[34]$/, goesOn)
    await run.line('Write larger letters on the maps.')
    await until(async () => (await entry(run, 1)).includes('Team: maps'), 'somebody works in the folder of the maps')
    // Whoever comes next gets a copy of that folder.
    const { workCopy: copy } = await vi.importActual<typeof import('../src/copies.ts')>('../src/copies.ts')
    vi.mocked(workCopy).mockImplementation(async (from, to) => {
      if (to.includes('maps')) await until(() => copied.isOpen(), 'the newer words are taken')
      return copy(from, to)
    })
    await run.line('Draw the coast. Show the ships. Draw the quays.')
    // The maps are asked for both at once: whoever makes the one that was stored first takes the other along.
    let along = 0
    await until(async () => {
      for (const number of [3, 4]) if (await stateOf(run, number) === 'given-on') along = number
      return along > 0
    }, 'the maps are asked for the coast and the ships')
    const maker = `request-${along === 3 ? 4 : 3}`
    const isCoast = (await run.read(`plan/requests/000${along}/REQUEST.md`)).includes('Draw the coast.')
    cast.play('request-5', async function* () {
      yield call('take_on', { understood: 'Leave it out.', answer: 'There will be none.', replaced: [isCoast ? '2.1' : '2.2'] })
    })
    await run.line(isCoast ? 'Leave the coast out.' : 'Leave the ships out.')
    await until(async () => await stateOf(run, along) === 'stopped', 'what was taken along is taken back')
    expect(run.told(maker)).toEqual([])
    copied.open()
    await until(() => run.told(maker).slice(1).join('\n').includes('no longer holds'), 'the maker hears of all that')
    expect(asked(run, maker)).toEqual([isCoast ? '1. Show the ships.' : '1. Draw the coast.'])
    expect(heard(run, maker)).toContain(`(request ${along}), and you have the thing in hand`)
    for (const what of ['1', '2']) await run.line(`/stop ${what}`)
    index.open()
    await over
  })

  it('end with what was made only for them, and those who go on hear what their task is now', async () => {
    const [ready, people] = [gate(), gate()]
    const { run, cast, over } = await started({}, {
      index: () => givesOut(
        ready, piece('names', { answers: [1, 2], inside: ['the people', 'the colours'] }), piece('pages'),
        piece('swatches', { answers: [2], expected: ['There is a file with the colours.'] }), piece('inks', { answers: [2], of: 'maps' }),
      ),
    })
    cast.play('request-1', async function* () { yield call('take_on', { with: 'index-01', understood: 'It is about the index.' }) })
    cast.play('index-01/names', givesOut(ready, piece('people'), piece('colours', { answers: [2] })))
    cast.play('index-01/names/people', async function* () {
      yield* workUntilOpen(people)
      yield* handing('The people.')
    })
    for (const who of ['index-01/names/colours', 'index-01/pages', 'index-01/swatches', 'request-2']) cast.play(who, goesOn)
    await run.line('Print the names in the colours of the maps.')
    await until(() => heard(run, 'index-01').includes('(request 1)'), 'the index has the words')
    ready.open()
    const begun = ['index-01/names/colours', 'index-01/swatches', 'request-2']
    await until(() => begun.every(who => run.told(who).length > 0), 'the colours are at work everywhere')
    people.open()
    const record = 'plan/results/index-01/names/people.md'
    await until(async () => run.has(record) && (await run.read(record)).includes('## Judge: reached'), 'the people are accepted')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    await until(() => heard(run, 'index-01/names').includes('any more (the user stopped it)'), 'the manager of the names is brought back')
    expect(heard(run, 'index-01/names')).toContain('Request 1 does not belong to your task any more (the user stopped it): Print the names in the colours of the maps.\n\nThe expected results of your task are now:\n1. There is an index.')
    await steps(run, 'index-01/pages')
    for (const who of begun) expect({ who, goesOn: await goesOnBeside(run, who, 'index-01/pages') }).toEqual({ who, goesOn: false })
    expect(await stateOf(run, 2)).toBe('stopped')
    await run.line('/stop index')
    await over
  })

  it('do not end what another request with the same words has asked for', async () => {
    const { run, cast, over } = await started({}, { index: () => goesOn })
    cast.play('request-1', async function* () { yield call('take_on', { with: 'index-01', understood: 'It is about the index.' }) })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'On the maps and on the cover.' })
      yield call('divide', {
        found: 'Black names.', finished: 'Red names.', joins: 'side by side',
        pieces: [piece('cover', { of: 'book' }), piece('rivers', { answers: [], expected: ['The rivers have red names.'] })],
      })
      yield* waits()
    })
    cast.play('request-2/rivers', goesOn)
    cast.play('request-3', goesOn)
    await run.line('Write the names in red.')
    await until(() => heard(run, 'index-01').includes('(request 1)'), 'the index has the words')
    await run.line('Write the names in red.')
    await until(() => run.told('request-3').length > 0, 'the cover is asked for')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    await until(() => heard(run, 'index-01').includes('Request 1 does not belong to your task any more'), 'the index hears of the stop')
    expect(await goesOnBeside(run, 'request-3', 'index-01')).toBe(true)
    expect(await stateOf(run, 3)).toBe('at-work')
    await run.line('/stop 2')
    await run.line('/stop index')
    await over
  })

  it('go back to their request when a team takes over the piece that has them, and end with it', async () => {
    const [ready, has, ends] = [gate(), gate(), gate()]
    const { run, cast, over } = await started({}, { index: () => givesOut(ready, piece('names'), piece('pages')) })
    cast.play('index-01/names', async function* () {
      yield* workUntilOpen(has)
      yield call('handover', { account: 'I began.', where: 'work/index', several: ['the people', 'the streets'] })
    })
    cast.play('index-01/names-2', async function* () {
      yield* workUntilOpen(ends)
      yield call('handover', { account: 'The names.', where: 'work/index' })
      yield* goesOn('', [])
    })
    cast.play('index-01/pages', goesOn)
    cast.play('request-1', async function* () { yield call('take_on', { with: 'index-01/names', understood: 'It is about the names.' }) })
    cast.play('request-1-2', goesOn)
    ready.open()
    await until(() => run.told('index-01/names').length > 0, 'the names are at work')
    await run.line('Write the names in red.')
    await until(() => heard(run, 'index-01/names').includes('(request 1)'), 'the names have the words')
    has.open()
    await until(() => run.told('index-01/names-2').length > 0 && run.told('request-1-2').length > 0, 'a team has the names, and a manager the words')
    expect(asked(run, 'index-01/names-2')).toEqual(['1. There is an index.'])
    expect(asked(run, 'request-1-2')).toEqual(['1. Write the names in red.'])
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    ends.open()
    await until(() => heard(run, 'index-01/names-2').includes('Expected results:'), 'the team hands over')
    expect(/Expected results:\n((?:\d+\. .*\n)+)/.exec(heard(run, 'index-01/names-2'))?.[1]).toBe('1. There is an index.\n')
    await run.line('/stop index')
    await over
  })

  it('are made before they count as done when they replace the very words that their taker works for', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    const red = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'The harbour in blue.' })
      yield call('divide', { found: 'Nothing.', finished: 'The harbour.', joins: 'side by side', pieces: [piece('paint'), piece('quay')] })
      yield* waits()
    })
    cast.play(/^request-1\//, goesOn)
    cast.play('request-2', async function* () {
      yield call('take_on', { with: 'request-1/paint', understood: 'Red in the place of blue.', replaced: ['1.1'] })
    })
    cast.play('request-2-2', handOver('The harbour in red.', () => until(() => red.isOpen(), 'the page has been read')))
    await run.line('Paint the harbour blue.')
    await until(() => run.told('request-1/paint').length > 0 && run.told('request-1/quay').length > 0, 'the painter is at work')
    await run.line('No, paint it red.')
    await until(() => run.told('request-2-2').length > 0, 'somebody else has the red')
    await until(async () => (await entry(run, 1)).includes('No longer holds since request 2'), 'the blue is taken back')
    await steps(run, 'index-01')
    expect(await entry(run, 2)).not.toContain('- Done')
    expect(await stateOf(run, 2)).toBe('at-work')
    red.open()
    index.open()
    await over
    expect(names(run).filter(name => name.startsWith('judge: request'))).toEqual(['judge: request-2-2'])
    expect(await stateOf(run, 2)).toBe('done')
  })

  it('end the work of their taker when nothing else is left of its task', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'The harbour in blue.' })
      yield* goesOn('', [])
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'Red in the place of blue.', replaced: ['1.1'] }) })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green in the place of red.', replaced: ['2.1'] })
      yield* goesOn('', [])
    })
    await run.line('Paint the harbour blue.')
    await until(async () => (await entry(run, 1)).includes('Team: maps'), 'the blue is taken on')
    await run.line('No, paint it red.')
    await until(async () => (await entry(run, 2)).includes('request-1 takes it along'), 'the red is taken along')
    expect(await stateOf(run, 1)).toBe('at-work')
    await run.line('No, paint it green.')
    await until(async () => (await entry(run, 3)).includes('Team: maps'), 'the green is taken on')
    expect(await goesOnBeside(run, 'request-1', 'index-01')).toBe(false)
    expect(await stateOf(run, 1)).toBe('stopped')
    expect(await entry(run, 1)).toContain('newer words in request 3 replaced all of it')
    await run.line('/stop 3')
    index.open()
    await over
  })
})

describe('the words of a request that the user stops', { timeout: TIME }, () => {
  it('end what its agents had asked for also when that had come back and waited for the user', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0, goalAttempts: 1 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A list of the ships.', wants: 'thing', about: 'maps' })
      yield* goesOn('', [])
    })
    cast.play('request-2', async function* () { yield say('I do not know how.') })
    await run.line('Draw the harbour.')
    await until(async () => await stateOf(run, 2) === 'back', 'nobody could make the list')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    await until(async () => await stateOf(run, 2) === 'stopped', 'the list is not waited for any more')
    index.open()
    await over
  })
})
