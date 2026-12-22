import type { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Seat } from '../src/seats.ts'
import { createStillness } from '../src/stillness.ts'
import type { Stopped } from '../src/texts.ts'
import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, LONG_PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act } from './colony-fixture.ts'
import { seatOf } from './seat.ts'

/** How long nobody is at work before anybody is woken. */
const STILL_MS = 1_000

/** What stands for work that goes on; here nothing does. */
const STILL = { planning: false, joining: false, running: 0, inLine: 0, taken: 0, heavy: 0, pausing: 0 }

/** The look at these places, with what it read and what it did. */
function watched(...seats: Seat[]) {
  const work = { ...STILL }
  const keeping = new Map<SessionId, () => void>()
  const told: { readonly name: string; readonly text: string }[] = []
  const stopped: { readonly name: string; readonly why: Stopped }[] = []
  const lookedAgain = vi.fn()
  const colony = {
    ctx: { logger: { warn: () => undefined }, subagents: { capacityOf: () => ({ running: work.running }) } },
    settings: { tools: { divide: 'divide', hire: 'hire', handover: 'handover' }, planDir: 'plan', stillMs: STILL_MS, idleNudges: 2 },
    seats: new Map(seats.map(seat => [seat.id, seat])),
    line: { get waiting() { return work.inLine } },
    outages: { get pausing() { return work.pausing } },
    tell: ({ name }: Seat, text: string) => { told.push({ name, text }) },
  }
  const starts = {
    stop: (seat: Seat, why: Stopped) => {
      seat.state = 'stopped'
      stopped.push({ name: seat.name, why })
    },
  }
  const places = { get taken() { return work.taken }, get waiting() { return work.heavy } }
  const run = {
    root: undefined,
    get planning() { return work.planning },
    whole: { get busy() { return work.joining } },
    wholeTurn: { resolve: lookedAgain },
  }
  const look = createStillness(colony as never, starts as never, places as never, keeping)
  return {
    work, keeping, told, stopped, lookedAgain,
    /** Let some time go by and look. */
    after: (ms: number): void => {
      vi.advanceTimersByTime(ms)
      look(run as never)
    },
  }
}

describe('work whose tasks are open', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  it.each<[string, (work: ReturnType<typeof watched>['work'], piece: Seat) => void]>([
    ['an agent is at work', (work) => { work.running = 1 }],
    ['the plan is being changed', (work) => { work.planning = true }],
    ['the parts are put together', (work) => { work.joining = true }],
    ['somebody waits for a place among the live agents', (work) => { work.inLine = 1 }],
    ['somebody waits until its model is asked again', (work) => { work.pausing = 1 }],
    ['a message is on its way', (_work, piece) => { piece.coming = 1 }],
    ['an agent is being started', (_work, piece) => { piece.starting = true }],
  ])('goes on by itself while %s, and stands still only some time after that', (_what, goesOn) => {
    const giver = seatOf('maps-01', { role: 'manager', state: 'working' })
    const piece = seatOf('streets', { giver })
    const { work, told, after } = watched(giver, piece)
    after(0)
    after(STILL_MS - 1)
    goesOn(work, piece)
    for (let look = 0; look < 3; look += 1) after(STILL_MS)
    expect(told).toEqual([])
    Object.assign(work, STILL)
    Object.assign(piece, { coming: 0, starting: false })
    after(1)
    after(STILL_MS - 1)
    expect(told).toEqual([])
    after(1)
    expect(told.map(({ name }) => name)).toEqual(['maps-01'])
  })

  it('and stands still is taken up also when those at work only keep a command running while they wait, heavy or not', () => {
    const top = seatOf('maps-01', { role: 'manager', state: 'working' })
    const { work, keeping, told, after } = watched(top)
    keeping.set(top.id, () => { throw new Error('nobody waits for its place') })
    work.running = 2
    for (let look = 0; look < 3; look += 1) after(STILL_MS)
    expect(told).toEqual([])
    work.running = 1
    after(1)
    after(STILL_MS)
    expect(told.map(({ name }) => name)).toEqual(['maps-01'])
    work.taken = 1
    after(1)
    after(STILL_MS)
    expect(told).toHaveLength(2)
  })

  it('is not looked at once every task is done', () => {
    const { told, stopped, after } = watched(seatOf('maps-01', { state: 'accepted' }), seatOf('book-01', { state: 'stopped' }))
    for (let look = 0; look < 3; look += 1) after(STILL_MS)
    expect({ told, stopped }).toEqual({ told: [], stopped: [] })
  })

  it('and stands still is taken up by those who have nobody below them that waits, and each hears what it waits for', () => {
    const top = seatOf('maps-01', { role: 'manager', state: 'working', awaits: new Set(['request 1']) })
    const streets = seatOf('streets', { role: 'manager', giver: top, state: 'working', awaits: new Set(['request 3', 'post 4']) })
    const rivers = seatOf('rivers', { giver: top, state: 'working' })
    const coast = seatOf('coast', { giver: top, state: 'working' })
    const bridges = seatOf('bridges', { giver: streets, waits: ['ink'] })
    const signs = seatOf('signs', { giver: rivers, waits: ['ink'] })
    const { told, lookedAgain, after } = watched(top, streets, rivers, coast, bridges, signs, seatOf('book-01', { state: 'judging' }))
    after(0)
    after(STILL_MS)
    const text = Object.fromEntries(told.map(one => [one.name, one.text]))
    expect(Object.keys(text)).toEqual(['maps-01/streets', 'maps-01/rivers', 'maps-01/coast'])
    expect(text['maps-01/streets']).toContain('You still wait for request 3 and post 4.')
    const held = 'has not started, because what it waits for is not there: change that with'
    expect(text['maps-01/streets']).toContain(`"maps-01/streets/bridges" ${held} divide.`)
    expect(text['maps-01/rivers']).toContain(`"maps-01/rivers/signs" ${held} hire.`)
    expect(text['maps-01/coast']).toContain('Where everything stands is in `plan/PAGE.md`.')
    expect(text['maps-01/coast']).toContain('Go on with your task, or hand over with handover')
    // It goes on without them: when they come after all, it does not wait for them a second time.
    expect([...streets.awaits]).toEqual([])
    expect([...top.awaits]).toEqual(['request 1'])
    // A hand-over that waits for a change of the whole nobody makes looks whether there is one.
    expect(lookedAgain).toHaveBeenCalledTimes(1)
  })

  it('and stands still again and again ends for whoever does not go on, and then those above are woken', () => {
    const top = seatOf('maps-01', { role: 'manager', state: 'working' })
    const { told, stopped, after } = watched(top, seatOf('streets', { giver: top, state: 'working' }))
    after(0)
    after(STILL_MS)
    // Nobody is woken twice for one time of standing still.
    after(STILL_MS - 1)
    expect(told.map(({ name }) => name)).toEqual(['maps-01/streets'])
    for (let look = 0; look < 2; look += 1) after(STILL_MS)
    expect(told.map(({ name }) => name)).toEqual(['maps-01/streets', 'maps-01/streets'])
    expect(stopped).toEqual([])
    for (let look = 0; look < 2; look += 1) after(STILL_MS)
    expect(stopped).toEqual([{
      name: 'maps-01/streets', why: { reason: 'Nobody was at work on what it waited for, and it did not go on without it.' },
    }])
    for (let look = 0; look < 2; look += 1) after(STILL_MS)
    expect(told.map(({ name }) => name)).toEqual(['maps-01/streets', 'maps-01/streets', 'maps-01'])
  })

  it.each<[string, Partial<typeof STILL>]>([
    ['a place among the live agents', { running: 2, inLine: 1 }],
    // Whoever waits for one is live too.
    ['a place for a heavy command', { running: 3, taken: 1, heavy: 1 }],
  ])('waits for %s that those keep who have a command running: the one who has kept it longest gives it back', (_what, waits) => {
    const [one, two] = [seatOf('maps-01', { state: 'working' }), seatOf('book-01', { state: 'working' })]
    const { work, keeping, told, after } = watched(one, two)
    const gaveBack: string[] = []
    for (const { id, name } of [one, two]) keeping.set(id, () => { gaveBack.push(name) })
    Object.assign(work, waits)
    // Somebody else at work may give one back first.
    work.running += 1
    for (let look = 0; look < 3; look += 1) after(STILL_MS)
    expect(gaveBack).toEqual([])
    work.running -= 1
    after(0)
    after(STILL_MS - 1)
    expect(gaveBack).toEqual([])
    after(1)
    expect(gaveBack).toEqual(['maps-01'])
    expect(told).toEqual([])
  })
})

/**
 * The steps of an agent that ends its turns until it is told something, which can have come with what it `heard` last.
 * Gives back what it was told then.
 */
async function* waitFor(told: RegExp, heard: string): AsyncGenerator<Act, string, string> {
  let last = heard
  while (!told.test(last)) last = yield say('I wait.')
  return last
}

/** What an agent asks for of a team. */
const need = (about: string, text: string): Act => call('post', { text, wants: 'thing', about })

/** A division into two pieces that have to be there together. */
const inTwo = (one: string, two: string): object => ({
  found: 'Nothing.', finished: 'Both.', joins: 'side by side',
  pieces: [one, two].map(name => ({ name, what: `The ${name}.`, answers: [1], inside: [`the ${name}`] })),
})

const PIECES_IN = /nothing you had given out is at work any more/

describe('agents that wait for each other', { timeout: TIME }, () => {
  afterEach(takeDown, TIME)

  it('in a circle go on without what they wait for, and then the others get it', async () => {
    const { run, cast, index, over } = await started({ stillMs: 300 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there \(request 2/, yield need('maps', 'A map of the coast.'))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* waitFor(PIECES_IN, yield call('divide', inTwo('coast', 'signs')))
      yield* handing('The coast, with a scale.')
    })
    cast.play('request-2/signs', handOver('The signs.'))
    let woken = ''
    cast.play('request-2/coast', async function* () {
      woken = yield* waitFor(/will not come by itself/, yield need('book', 'The cover has to say which scale the maps have.'))
      yield* handing('The coast, without a scale.')
    })
    cast.play('request-3', async function* () {
      yield* waitFor(/What you asked for is there \(request 4/, yield need('maps', 'The maps need a scale.'))
      yield* handing('The cover, with the scale.')
    })
    // The scale on the cover goes into the coast, whose maker was done before it was there.
    cast.play('request-5', handOver('The coast, with the scale of the cover.'))
    await run.line('Draw the harbour.')
    const last = 'plan/requests/0004/STANDING.json'
    await until(async () => run.has(last) && (await run.read(last)).includes('given-on'), 'the circle is closed')
    index.open()
    await over
    expect(woken).toContain('You still wait for request 3.')
    expect((await run.read('plan/PAGE.md')).split('\n').filter(line => line.includes('- Done'))).toHaveLength(1)
    expect((await run.read('plan/posts/LIST.md')).split('\n').filter(line => /^- .*\(open\)$/.test(line))).toEqual([])
  })
})

describe('an agent that was ended because the work stood still', { timeout: TIME }, () => {
  afterEach(takeDown, TIME)

  it('does not come back for what it waited for, because somebody else has its task', async () => {
    const { run, cast, index, over } = await started({ stillMs: 200, idleNudges: 0 })
    const drawn = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there/, yield need('maps', 'A map of the coast.'))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* waitFor(/What you asked for is there/, yield need('book', 'The cover has to say which scale the maps have.'))
      yield* handing('The coast, by the first manager.')
    })
    cast.play('request-3', async function* () {
      yield* waitFor(/What you asked for is there/, yield need('maps', 'The maps need a scale.'))
      yield* handing('The cover, by the first manager.')
    })
    cast.play('request-2-2', async function* () {
      yield* workUntilOpen(drawn)
      yield* handingOnto('The coast, by the second manager.')
    })
    cast.play('request-3-2', handOver('The cover, by the second manager.'))
    cast.play(/^request-/, handOver('It is in.'))
    await run.line('Draw the harbour.')
    const last = 'plan/requests/0004/STANDING.json'
    await until(async () => run.has(last) && (await run.read(last)).includes('given-on'), 'the circle is closed')
    index.open()
    await until(async () => (await run.read('plan/requests/0003/STANDING.json')).includes('"done"'), 'the cover is done')
    drawn.open()
    await over
    expect(run.told('request-2').join('\n')).not.toContain('What you asked for is there')
    expect(await run.read('plan/results/request-2-2.md')).toContain('Judge: reached')
  })
})

describe('what an agent needs of the thing that its own manager makes', { timeout: TIME }, () => {
  afterEach(takeDown, TIME)

  it('is made by somebody else, because that manager waits for it', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there \(request 2/, yield need('maps', 'A map of the coast.'))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* waitFor(PIECES_IN, yield call('divide', inTwo('coast', 'signs')))
      yield* handingOnto('The coast.')
    })
    cast.play('request-2/coast', async function* () {
      yield* waitFor(/What you asked for is there \(request 3/, yield need('maps', 'The maps need a scale.'))
      yield* handing('The coast, with the scale.')
    })
    cast.play('request-2/signs', handOver('The signs.'))
    cast.play('request-3', handOver('A scale.'))
    await run.line('Draw the harbour.')
    index.open()
    await over
    expect(await run.read('plan/requests/0003/STANDING.json')).toContain('"done"')
    expect(await run.read('plan/PAGE.md')).toContain('- Done')
  })
})

describe('agents that keep a command running while they wait for others', { timeout: TIME }, () => {
  afterEach(takeDown, TIME)

  it('give up their places among the live agents when those they wait for find none', async () => {
    const both = gate()
    const { run, cast, over } = await started({ commandCheckMs: 300, stillMs: 100 }, {
      places: 2,
      index: () => async function* () {
        yield call('background', { job: 'server of the index' })
        // Both managers are at work before either gives anything out.
        yield* workUntilOpen(both)
        yield* waitFor(PIECES_IN, yield call('divide', inTwo('letters', 'numbers')))
        yield* handing('The index.')
      },
    })
    cast.play(/^index-01\//, handOver('It is there.'))
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('background', { job: 'server of the harbour' })
      both.open()
      yield* waitFor(PIECES_IN, yield call('divide', inTwo('quays', 'boats')))
      yield* handing('The harbour.')
    })
    cast.play(/^request-1\//, handOver('It is there.'))
    await run.line('Draw the harbour.')
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: reached')
    expect(await run.read('plan/PAGE.md')).toContain('- Done')
  })

  it('give up the place for a heavy command when another waits for it', async () => {
    const run = await colony({ commandCheckMs: 300, stillMs: 100, heavy: { count: 1, commands: [{ tool: '^background$' }], pollMs: 5 } })
    const { cast } = run
    const begun = gate()
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    cast.play('planner', planner)
    cast.play('book-01', async function* (first, tools) {
      // The command that puts the parts together needs the place too.
      yield* workUntilOpen(begun)
      yield* coverOf(run)(first, tools)
    })
    cast.play('maps-01', handOver('Both maps.'))
    cast.play('index-01', async function* () {
      yield call('background', { job: 'preview of the index' })
      begun.open()
      yield* waitFor(PIECES_IN, yield call('divide', inTwo('letters', 'numbers')))
      yield* handing('The index.')
    })
    cast.play('index-01/letters', async function* () {
      yield call('background', { job: 'picture of the letters' })
      run.endJob('picture of the letters')
      yield* handing('The letters.')
    })
    cast.play('index-01/numbers', handOver('The numbers.'))
    cast.play(/^judge: /, judge())
    await run.begin(TASK)
    const status = await run.read('plan/results/STATUS.md')
    for (const goal of ['book/01', 'maps/01', 'index/01']) expect(status).toContain(`${goal}: reached`)
  })
})
