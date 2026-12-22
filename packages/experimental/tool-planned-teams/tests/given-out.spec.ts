/** What becomes of pieces of work, and of what other teams were asked for, after they were given out. */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Config } from '../src/index.ts'
import { storeRequest } from '../src/requests.ts'
import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

// The functions stay as they are; some cases hold a single call of one.
vi.mock('../src/requests.ts', { spy: true })

afterEach(takeDown, TIME)

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] }
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
const ALL_IN = /With this, nothing you had given out is at work any more\./

/** A run of the plan whose cover is reached at once, with this part for the manager of the maps. */
async function maps(manager: (run: Colony) => Part, config: Partial<Config> = {}): Promise<Colony> {
  const run = await colony(config)
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', manager(run))
  run.cast.play(/^judge: /, judge())
  return run
}

const pageOf = async (run: Colony): Promise<string> => run.has('plan/PAGE.md') ? run.read('plan/PAGE.md') : ''

async function* waitsUntil(told: RegExp, answer = ''): AsyncGenerator<Act, string, string> {
  let last = answer
  while (!told.test(last)) last = yield say('I wait.')
  return last
}

describe('work that is given out', { timeout: TIME }, () => {
  it('the page stops saying that one agent makes it once a team does, on the line of the user', async () => {
    const { run, cast, index, over } = await started()
    const drawing = { name: 'all', what: 'The harbour.', answers: [1], inside: ['the drawing'] }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield call('divide', { found: 'It is one drawing.', finished: 'A harbour.', pieces: [drawing] })
      yield call('divide', { found: 'It is one drawing.', finished: 'A harbour.', pieces: [drawing] })
    })
    cast.play('request-1/all', async function* () { yield* workUntilOpen(gate()) })
    cast.play('request-1/all-2', handOver('The harbour.'))
    await run.line('/new-team Draw the harbour.')
    await until(async () => (await pageOf(run)).includes('You asked for a team, and one agent makes it: It is one drawing.'), 'it is said')
    await until(() => run.told('request-1/all').length > 0, 'one agent draws the harbour')
    expect(await run.line('/new-team request-1/all')).toBe('request-1/all has a team of its own now.')
    await until(async () => (await pageOf(run)).includes('- Done'), 'the harbour is done')
    index.open()
    await over
    expect(await pageOf(run)).not.toContain('one agent makes it')
  })

  it('the page stops saying that one agent makes it once its manager gives it out in pieces', async () => {
    const { run, cast, index, over } = await started()
    const drawing = { name: 'all', what: 'The harbour.', answers: [1], inside: ['the drawing'] }
    const piece = (name: string) => ({ name, what: `The ${name}.`, answers: [1], inside: [`the ${name}`] })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield call('divide', { found: 'It is one drawing.', finished: 'A harbour.', pieces: [drawing] })
      const back = yield call('divide', { found: 'It is one drawing.', finished: 'A harbour.', pieces: [drawing] })
      yield* waitsUntil(/gave its task back: it is several pieces of work/, back)
      yield call('divide', { found: 'Two.', finished: 'A harbour.', joins: 'side by side', pieces: [piece('quay'), piece('sea')] })
      yield* handingOnto('The harbour.')
    })
    cast.play('request-1/all', async function* () {
      yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the quay', 'the sea'] })
    })
    cast.play(/^request-1\/(quay|sea)$/, handOver('A part of it.'))
    await run.line('/new-team Draw the harbour.')
    await until(async () => (await pageOf(run)).includes('- Done'), 'the harbour is done')
    index.open()
    await over
    expect(await pageOf(run)).not.toContain('one agent makes it')
  })

  it('who uses a piece hears that it is done when its giver lets it stand as it is', async () => {
    const run = await maps(made => async function* () {
      yield* waitsUntil(/"maps-01\/streets" has handed over once/, yield call('divide', {
        ...both, pieces: [streets, { ...rivers, uses: ['streets'] }],
      }))
      await until(() => made.told('maps-01/rivers').length > 0, 'the rivers are begun')
      yield* waitsUntil(ALL_IN, yield call('divide', { found: 'The streets are drawn.', finished: 'Two maps.', enough: ['streets'] }))
      yield* handing('Both maps.')
    }, { missesBeforeWayOut: 1 })
    run.cast.play('judge: maps-01/streets', judge({ open: [1] }))
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets, one is missing.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('maps-01/rivers', async function* (first) {
      expect(first).toContain('- "maps-01/streets": not ready yet. You get a message when it is.')
      const record = (): Promise<string> => run.read('plan/results/maps-01/streets.md')
      await until(async () => (await record()).includes('What a judge left open on it stays open.'), 'the streets are enough')
      for (let step = 0; step < 5; step += 1) yield call('look')
      yield* handing('The rivers.')
    })
    await run.begin(TASK)
    expect(run.told('maps-01/rivers').join('\n')).toContain('"maps-01/streets", whose result you use, is done.')
  })

  it('what an agent asks of another team is not begun when the user stopped its request meanwhile', async () => {
    const { run, cast, index, over } = await started()
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour with its map.' })
      vi.mocked(storeRequest).mockImplementationOnce(async (...request) => {
        await run.line('/stop 1')
        return store(...request)
      })
      yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'quay', what: 'The quay.', answers: [1], inside: ['the quay'] },
          { name: 'map', what: 'The map shows the harbour.', answers: [1], inside: ['the map'], of: 'maps' },
        ],
      })
    })
    cast.play('request-2', async function* () { yield* handingOnto('The map with the harbour.') })
    await run.line('Draw the harbour.')
    await until(() => run.has('plan/requests/0002'), 'the map is asked for')
    for (let look = 0; look < 40; look += 1) await new Promise(resolve => setTimeout(resolve, 20))
    index.open()
    await over
    expect(await pageOf(run)).toContain('- You stopped it')
    expect(run.told('request-2')).toEqual([])
  })

  it('each piece keeps its expected result when newer words replace one while another team is asked', async () => {
    const { run, cast, index, over } = await started()
    const [asked, replaced] = [gate(), gate()]
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      vi.mocked(storeRequest).mockImplementationOnce(async (...request) => {
        asked.open()
        await until(() => replaced.isOpen(), 'the first sentence is replaced')
        return store(...request)
      })
      yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'map', what: 'The map shows the harbour.', answers: [1], inside: ['the map'], of: 'maps' },
          { name: 'quay', what: 'The quay.', answers: [2], inside: ['the quay'] },
          { name: 'sea', what: 'The sea.', answers: [3], inside: ['the sea'] },
        ],
      })
    })
    cast.play(/^request-1\/(quay|sea)$/, async function* () { yield* workUntilOpen(gate()) })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'No harbour on the map.', replaced: ['1.1'] })
      replaced.open()
      yield* handingOnto('It is not on the map.')
    })
    cast.play('request-3', async function* () { yield* handingOnto('The map with the harbour.') })
    await run.line('The harbour is on the map. The quay is 200 m long. The sea is blue.')
    await until(() => asked.isOpen(), 'the map is asked for')
    await run.line('The harbour is not on the map.')
    await until(() => run.told('request-1/quay').length > 0 && run.told('request-1/sea').length > 0, 'both pieces are begun')
    await run.line('/stop 1')
    index.open()
    await over
    expect(run.told('request-1/quay')[0]).toContain('# Expected results\n\n1. The quay is 200 m long.\n\n')
    expect(run.told('request-1/sea')[0]).toContain('# Expected results\n\n1. The sea is blue.\n\n')
  })

  it('who gets a piece that is given out again reads how the pieces are put together', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/"maps-01\/streets" gave its task back/, yield call('divide', both))
      const roads = { ...streets, name: 'roads', replaces: 'streets' }
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [roads], joins: undefined }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'They have no names.' })
    })
    run.cast.play('maps-01/rivers', async function* () {
      await until(() => run.told('maps-01/roads').length > 0, 'the streets are given out again')
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/roads', handOver('The roads.'))
    await run.begin(TASK)
    const joined = 'The pieces are put together by: both files lie in the folder'
    expect(run.told('maps-01/rivers')[0]).toContain(joined)
    expect(run.told('maps-01/roads')[0]).toContain(joined)
    expect(run.told('judge: maps-01/roads')[0]).toContain(joined)
  })

  it('a piece that is given to two others, the first of them under the name it has, goes to both', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/"maps-01\/streets" gave its task back/, yield call('divide', both))
      const fewer = { ...streets, what: 'The streets without the squares.' }
      const squares = { name: 'squares', what: 'The squares.', answers: [1], inside: ['the squares'], replaces: 'streets' }
      const back = yield call('divide', { ...both, pieces: [fewer, squares] })
      expect(back).toContain('- "maps-01/streets-2": one worker\n- "maps-01/squares": one worker')
      yield* waitsUntil(ALL_IN, back)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield call('handover', { account: 'I began.', where: 'nowhere', cannot: 'There are too many squares.' })
    })
    run.cast.play('maps-01/rivers', async function* () {
      await until(() => run.told('maps-01/squares').length > 0, 'the streets are given out again')
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/streets-2', handOver('The streets.'))
    run.cast.play('maps-01/squares', handOver('The squares.'))
    await run.begin(TASK)
    expect(run.has('plan/results/maps-01/streets-2.md') ? await run.read('plan/results/maps-01/streets-2.md') : '')
      .not.toContain('maps-01 gave its task to maps-01/squares.')
    expect(run.told('maps-01/streets-2')).not.toEqual([])
  })

  it('a piece cannot be finished as it is and given out again in one call', async () => {
    let back = ''
    const run = await maps(() => async function* () {
      yield* waitsUntil(/"maps-01\/streets" has handed over once/, yield call('divide', both))
      const again = { found: 'One is missing.', finished: 'Two maps.', pieces: [streets] }
      back = yield call('divide', { ...again, enough: ['streets'] })
      // Once it is refused, the call is made again without the contradiction.
      if (!back.includes('Given out:')) yield* waitsUntil(ALL_IN, yield call('divide', again))
      yield* handing('Both maps.')
    }, { missesBeforeWayOut: 1 })
    run.cast.play('judge: maps-01/streets', judge({ open: [1] }))
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets, one is missing.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('maps-01/streets-2', handOver('Every street.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(back).not.toContain('- "maps-01/streets-2": one worker')
    expect(run.told('maps-01/streets-2')).not.toEqual([])
  })

  it('a team that the user opens for a piece that a judge still has with its last agent waits for that judge', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', both))
      const pieces = [{ ...streets, name: 'roads', replaces: 'streets' }, { ...rivers, name: 'brooks', replaces: 'rivers' }]
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(() => run.has('plan/results/maps-01/roads.md'), 'the streets are given out again')
      expect(await run.line('/new-team maps-01/roads')).toBe('maps-01/roads has a team of its own now.')
      await until(() => run.told('maps-01/brooks').length > 0, 'the brooks are begun')
      yield* judge()(first, tools)
    })
    run.cast.play('maps-01/rivers', async function* () {
      await until(() => run.told('judge: maps-01/streets').length > 0, 'a judge has the streets')
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'The town has only brooks.' })
    })
    run.cast.play('maps-01/brooks', handOver('The brooks.'))
    run.cast.play('maps-01/roads-2', handOver('The roads.'))
    await run.begin(TASK)
    expect(run.told('maps-01/roads-2')).toEqual([])
  })

  it('whoever answers somebody who is done is told that the answer is kept, not that they have it', async () => {
    const left = gate()
    let said = ''
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        let heard = ''
        while (!heard.includes('asks (post 1')) heard = yield call('look')
        yield* workUntilOpen(left)
        said = yield call('post', { text: 'A page is 80 characters wide.', wants: 'nothing', answers: 1 })
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'How wide is a page?', wants: 'answer', about: 'index' })
      yield* handing('The harbour.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await pageOf(run)).includes('- Done'), 'the harbour is done')
    left.open()
    await until(() => said.length > 0, 'the answer is given')
    index.open()
    await over
    expect(run.told('request-1').join('\n')).not.toContain('answers your post 1')
    expect(said).toBe('Post 2 is kept.')
  })
})
