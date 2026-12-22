import { afterEach, describe, expect, it, vi } from 'vitest'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'

import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'
import { seatOf } from './seat.ts'
import type { Colony as State, Run } from '../src/colony.ts'
import type { Config } from '../src/index.ts'
import { createPieces } from '../src/pieces.ts'
import type { PieceHooks } from '../src/pieces.ts'
import { storeRequest } from '../src/requests.ts'
import type { Seat } from '../src/seats.ts'
import { resolve } from '../src/settings.ts'
import type { Starts } from '../src/starts.ts'

// The functions stay as they are; one test holds a single call of one.
vi.mock('../src/requests.ts', { spy: true })

afterEach(takeDown, TIME)

/** A run of the plan whose cover is reached at once, with this part for the manager of the maps. */
async function maps(
  manager: (run: Colony) => Part, config: Partial<Config> = {}, options: { readonly places?: number } = {},
): Promise<Colony> {
  const run = await colony(config, options)
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', manager(run))
  run.cast.play(/^judge: /, judge())
  return run
}

const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] }
const legend = { name: 'legend', what: 'The legend.', expected: ['It has every sign.'], inside: ['the signs'] }
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
/** The whole goal as one piece. */
const all = {
  found: 'Nothing.', finished: 'Two maps.', pieces: [{ name: 'all', what: 'Both maps.', answers: [1, 2], inside: ['the maps'] }],
}
/** What a giver is told with the last of its pieces. */
const ALL_IN = /With this, nothing you had given out is at work any more\./
const signs = { name: 'signs', task: 'Draw the signs.', expected: ['There is a sign for a bridge.'], inside: ['the signs'] }

/** The part of an agent that finds that its task cannot be done as asked. */
const givingBack = (cannot: string): Part => async function* () {
  yield call('handover', { account: 'I looked.', where: 'nowhere', cannot })
}

/** What stands on the page for the user, empty while there is no page. */
const pageOf = async (run: Colony): Promise<string> => run.has('plan/PAGE.md') ? run.read('plan/PAGE.md') : ''

/** The steps of an agent that works on until it is told something, however long that takes. Gives back what it was told then. */
async function* worksUntil(told: RegExp, answer = ''): AsyncGenerator<Act, string, string> {
  let last = answer
  while (!told.test(last)) last = yield call('look')
  return last
}

/** The steps of an agent whose turn is over until it is told something. Gives back what it was told then. */
async function* waitsUntil(told: RegExp, answer = ''): AsyncGenerator<Act, string, string> {
  let last = answer
  while (!told.test(last)) last = yield say('I wait.')
  return last
}

/** The conversation of an agent at work is shortened to a summary. */
function shorten(run: Colony, who: string): void {
  run.ctx.agents.get(run.idOf(who))?.session.append('compaction/end', { compactionId: brandString<CompactionId>('c1'), turn: null })
}

/** The functions over these places alone: what each giver is told, and whose work is over. */
function over(seats: readonly Seat[]) {
  const role = { agentPreset: 'any' }
  const told: string[] = []
  const done: string[] = []
  const state = {
    ctx: { subagents: { resolveMaxDepth: () => undefined } } as never, note: () => undefined,
    settings: resolve({ planner: role, manager: role, worker: role, judge: role }),
    seats: new Map(seats.map(seat => [seat.id, seat] as const)), report: (giver, text) => { told.push(`to ${giver.name}: ${text}`) },
    settled: (seat) => { done.push(`${seat.name}: ${seat.state}`) },
    goals: { mark: () => Promise.resolve() } as Partial<State['goals']> as State['goals'],
  } as Partial<State> as State
  const starts = { open: ({ called }) => seatOf(called), advance: () => undefined } as Partial<Starts> as Starts
  return { told, done, pieces: createPieces(state, starts, {} as PieceHooks) }
}

describe('giving out pieces', { timeout: TIME }, () => {
  it('is over for the giver once the one piece that is its whole task is accepted', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', all)
      throw new Error('the manager is not called again')
    })
    run.cast.play('maps-01/all', handOver('Both maps.'))
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
    expect(run.told('judge: maps-01')).toEqual([])
  })

  it('comes back with everything that has to be mended', async () => {
    const run = await maps(() => async function* () {
      const back = yield call('divide', { ...both, joins: undefined, pieces: [streets, { ...rivers, answers: [], name: 'Rivers!' }] })
      expect(back).toContain('2')
      expect(back).toMatch(/joins/)
      expect(back).toContain('Rivers!')
      yield* handing('Both maps.')
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('asks for a place for a result whose piece came back, whatever was said of that result before', async () => {
    const run = await maps(() => async function* () {
      const saying = (number: number, holds: boolean): object => ({ number, why: 'It is for everybody.', holds })
      const nothing = { found: 'Nothing.', finished: 'Two maps.' }
      yield call('divide', { ...nothing, rest: [saying(1, false), saying(2, true)] })
      yield call('divide', { ...nothing, rest: [saying(2, false)] })
      yield* waitsUntil(/"maps-01\/rivers" gave its task back/, yield call('divide', { ...nothing, pieces: [rivers] }))
      const back = yield call('divide', { ...nothing, pieces: [legend] })
      expect(back).toContain('these of your expected results have no place: 2 (There is a map of the rivers.).')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/rivers', givingBack('The town has only brooks.'))
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('goes on with a team in the place of an agent whose task turned out to be several pieces of work', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      const several = ['the old town', 'the new town']
      yield call('handover', { account: 'The old town is drawn.', where: 'work/maps', several })
    })
    run.cast.play('maps-01/streets-2', async function* (first, tools) {
      expect(tools).toContain('divide')
      expect(first).toContain('- the old town\n- the new town')
      expect(first).toContain('maps-01/streets')
      yield* handing('The map of the streets.')
    })
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    // Its work is over with that: it is not called again.
    expect(run.told('maps-01/streets')).toHaveLength(1)
    expect(run.told('maps-01/streets-2')).not.toEqual([])
    expect(await run.read('plan/results/maps-01/streets.md'))
      .toContain('## A team takes over: it is several pieces of work\n\n- the old town\n- the new town\n\nThe old town is drawn.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('tells the giver what cannot be done as asked, and goes on with what it gives out in its place', async () => {
    const run = await maps(made => async function* () {
      yield call('divide', { ...both, pieces: [rivers, streets] })
      await until(() => made.told('maps-01/streets').length > 0, 'the streets have the place that the rivers left')
      const brooks = { ...rivers, name: 'brooks', what: 'The map of the brooks.', replaces: 'rivers' }
      const back = yield call('divide', { ...both, pieces: [brooks], joins: undefined })
      expect(back).toContain('- "maps-01/brooks": one worker')
      yield* waitsUntil(/"maps-01\/brooks" handed over/, back)
      expect(yield call('divide', { found: 'Nothing.', finished: 'Two maps.', enough: ['rivers'] }))
        .toContain('`enough` names "rivers", and you gave out no piece by that name')
      yield* handing('Both maps.')
    }, { teamSize: 1 })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', givingBack('The town has no river, only brooks.'))
    run.cast.play('maps-01/brooks', async function* (first) {
      expect(first).toContain('maps-01/rivers')
      yield* handing('The brooks.')
    })
    await run.begin(TASK)
    expect(run.told('maps-01').join('\n')).toContain('The town has no river, only brooks.')
    // Its work is over with that: it is not called again.
    expect(run.told('maps-01/rivers')).toHaveLength(1)
    expect(await run.read('plan/results/maps-01/rivers.md'))
      .toContain('## Given back: it cannot be done as asked\n\nThe town has no river, only brooks.\n\nI looked.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('gives a goal to nobody else once its manager finds that it cannot be done as asked', async () => {
    const run = await maps(() => givingBack('There is no paper.'))
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md'))
      .toContain('maps/01: stopped: goal maps/01 was not reached: its manager says that it cannot be done as asked: There is no paper.')
    expect(run.told('maps-01-2')).toEqual([])
  })

  it('starts a piece that waits for others once they are done, and gives a piece what it uses when that is ready', async () => {
    const order: string[] = []
    const run = await maps(() => async function* () {
      const pieces = [{ ...streets, uses: ['rivers'] }, { ...rivers, uses: ['streets'] }, { ...legend, waits: ['streets', 'rivers'] }]
      const told = yield call('divide', { ...both, joins: 'legend', pieces })
      // The streets were done without the rivers that they use.
      expect(told).toContain('"maps-01/streets" uses this and was finished before it was there: look at the two together.')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets, in blue.', () => order.push('streets')))
    run.cast.play('maps-01/rivers', async function* (first) {
      expect(first).toContain('- "maps-01/streets": ')
      yield* worksUntil(/The streets, in blue\./, first)
      order.push('rivers')
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/legend', handOver('The legend.', () => order.push('legend')))
    await run.begin(TASK)
    expect(order).toEqual(['streets', 'rivers', 'legend'])
  })

  it('has each piece judged by its share of what was asked for, and the whole in the version that was handed over', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      yield* handing(`Both maps are drawn. ${'Every house is there. '.repeat(50)}`)
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(run.told('judge: maps-01/rivers')[0]).toContain([
      '# What it is a piece of', 'The maps.',
      'What the finished thing has to be: Two maps.\nThe pieces are put together by: both files lie in the folder',
      'Made by others:\n- "streets": The map of the streets.', '# Expected results', '1. There is a map of the rivers.',
      'An expected result can ask for more than this piece. What counts here is what this piece has to do for it;',
    ].join('\n\n'))
    const [whole = ''] = run.told('judge: maps-01')
    expect(whole).not.toContain('# What it is a piece of')
    expect(whole).toContain('What this names in `work/maps/` lies in `parts/maps/1/` as it was handed over.')
    const [, account = ''] = /"maps": version 1, .*? used by "book"\. (.*)/.exec(await run.read('parts/INDEX.md')) ?? []
    expect(account).toMatch(/^Both maps are drawn\. (Every house is there\. )+.*…$/)
    expect(account.length).toBeLessThanOrEqual(300)
  })

  it('starts a piece only when a place among the live agents is free, and drops none', async () => {
    const towns = ['north', 'south', 'east', 'west', 'middle', 'outside']
    const run = await maps(() => async function* () {
      yield call('divide', {
        ...both, pieces: towns.map(name => ({ name, what: `The map of the ${name}.`, answers: [1, 2], inside: [`the ${name}`] })),
      })
      yield* handing('All maps.')
    }, {}, { places: 4 })
    let most = 0
    for (const name of towns) {
      run.cast.play(`maps-01/${name}`, async function* () {
        yield call('look')
        most = Math.max(most, run.ctx.subagents.capacityOf(run.root).running)
        yield* handing(`The map of the ${name}.`)
      })
    }
    await run.begin(TASK)
    expect(most).toBeLessThanOrEqual(4)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('wakes the giver when an agent ends without handing over', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      // Nobody has the streets now, and what was found out about them is kept for whoever has them next.
      expect(yield call('post', { text: 'The old town has no street names.', wants: 'nothing', about: 'maps-01/streets' }))
        .toContain('Post 1 is kept. Whoever starts work on "maps" from now on is given it.')
      const back = yield call('divide', { ...both, pieces: [{ ...streets, replaces: 'streets', name: 'roads' }], joins: undefined })
      expect(back).toContain('- "maps-01/roads": one worker')
      yield* waitsUntil(/"maps-01\/roads" handed over/, back)
      yield* handing('Both maps.')
    }, { idleNudges: 1 })
    run.cast.play('maps-01/streets', async function* () { yield say('I drew something.'); yield say('I do not know how to go on.') })
    run.cast.play('maps-01/roads', handOver('The roads.', (first) => { expect(first).toContain('The old town has no street names.') }))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(run.told('maps-01').join('\n')).toContain('I do not know how to go on.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('gives out one agent for several things once no more teams may be opened, until the user writes the line of the page', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', { ...both, pieces: [{ ...streets, inside: ['old', 'new'] }, { ...rivers, inside: ['north', 'south'] }] })
      yield* handing('Both maps.')
    }, { teams: { firstTask: 1 } })
    const kinds: string[] = []
    const noted = (name: string, part: Part): Part => (first, tools) => {
      kinds.push(`${name}: ${tools.includes('divide') ? 'team' : 'one agent'}`)
      return part(first, tools)
    }
    run.cast.play('maps-01/streets', noted('streets', handOver('The streets.')))
    run.cast.play('maps-01/rivers', noted('rivers', async function* () { yield* workUntilOpen(gate()) }))
    run.cast.play('maps-01/rivers-2', noted('rivers-2', handOver('The rivers.', (first) => {
      expect(first).toContain('was given to "maps-01/rivers" before you')
      expect(first).toContain('- north\n- south')
    })))
    const over = run.begin(TASK)
    await until(async () => (await pageOf(run)).includes('- maps-01/rivers, 2 things: `/new-team maps-01/rivers`'), 'the page has the line')
    expect(await run.line('/new-team maps-01/rivers')).toBe('maps-01/rivers has a team of its own now.')
    await until(async () => !(await pageOf(run)).includes('Given to one agent'), 'the page has no such line any more')
    await over
    expect(kinds.sort()).toEqual(['rivers-2: team', 'rivers: one agent', 'streets: team'])
    const note = '## Several things, made by one agent'
    expect(await run.read('plan/results/maps-01/rivers.md')).toContain(`${note}\n\n- north\n- south`)
    expect(await run.read('plan/results/maps-01/streets.md')).not.toContain(note)
    // Whoever gave the two out hears of them together, as if nothing had changed.
    expect(run.told('maps-01')[1]).toContain('"maps-01/streets" handed over')
    expect(run.told('maps-01')[1]).toContain('"maps-01/rivers-2" handed over')
  })

  it('makes no team where nobody could be started below its manager, and an agent nobody can be started for goes on alone', async () => {
    const run = await maps(({ ctx }) => async function* () {
      vi.spyOn(ctx.subagents, 'resolveMaxDepth').mockReturnValue(3)
      const given = yield call('divide', { ...both, pieces: [{ ...streets, inside: ['the old town', 'the new town'] }, rivers] })
      expect(given).toContain('- "maps-01/streets": a team')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    run.cast.play('maps-01/streets', async function* () {
      const old = { name: 'old', what: 'The old town.', answers: [1], inside: ['the walls', 'the gates'] }
      const fresh = { ...old, name: 'new', what: 'The new town.', inside: ['the new town'] }
      expect(yield call('divide', { ...both, pieces: [old, fresh] })).toContain('- "maps-01/streets/old": one worker')
      yield* handing('The streets.')
    })
    run.cast.play('maps-01/streets/new', async function* () {
      const several = ['the station', 'the park']
      expect(yield call('handover', { account: 'I began.', where: 'work/maps', several })).toContain('The task stays with you')
      yield* handing('The new town.')
    })
    run.cast.play('maps-01/streets/old', async function* () {
      const told = yield* waitsUntil(/"maps-01\/streets\/old\/signs" could not be started/, yield call('hire', signs))
      expect(told).toContain('Nobody works on its task.')
      yield* handing('The old town, with its signs.')
    })
    await run.begin(TASK)
    const record = await run.read('plan/results/maps-01/streets/old.md')
    expect(record).toContain('## Several things, made by one agent\n\n- the walls\n- the gates')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('is refused while a judge has the hand-over, and once the task is over', async () => {
    const { run, cast, index, over } = await started()
    const [decided, accepted] = [gate(), gate()]
    const refused: string[] = []
    const quay = { name: 'quay', what: 'The quay.', answers: [1], inside: ['the quay'] }
    const division = { found: 'A harbour.', finished: 'A blue one.', pieces: [quay] }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      // Its turn is over with this, and a sentence that holds for all work wakes it.
      yield* handing('The harbour.')
      refused.push(yield call('divide', division))
      decided.open()
      yield* workUntilOpen(accepted)
      refused.push(yield call('divide', division))
    })
    cast.play('judge: request-1', async function* (first, tools) {
      yield* workUntilOpen(decided)
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'It holds from now on.', holds: [1] }) })
    await run.line('Draw the harbour.')
    await until(() => run.told('judge: request-1').length > 0, 'a judge has the harbour')
    await run.line('Every label is in English.')
    await until(async () => (await pageOf(run)).includes('- Done'), 'the harbour is accepted')
    accepted.open()
    await until(() => refused.length === 2, 'both calls are answered')
    index.open()
    await over
    expect(refused[0]).toContain('a judge has your hand-over: wait for what it finds, and give out then what is missing')
    expect(refused[1]).toContain('your task is over, and nothing more is given out for it')
    expect(run.told('request-1/quay')).toEqual([])
  })

  it('starts nobody when the user stops the work while another team is asked for its piece', async () => {
    const run = await maps(() => async function* () {
      const cover = { name: 'cover', what: 'The cover names the maps.', answers: [2], inside: ['the cover'], of: 'book' }
      yield call('divide', { ...both, pieces: [streets, cover] })
    })
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    vi.mocked(storeRequest).mockImplementationOnce(async (...request) => {
      expect(await run.line('/stop maps')).toBe('Stopped: maps.')
      return store(...request)
    })
    run.cast.play('request-1', async function* () { yield* handingOnto('The cover with the maps.') })
    await run.begin(TASK)
    expect(run.told('maps-01')).toHaveLength(1)
    expect(run.told('maps-01/streets')).toEqual([])
    expect(await run.read('plan/results/STATUS.md')).toContain('the user stopped it')
  })

  it('gives the whole of what a team was asked for to one agent once its giver has said so twice, and the page says why', async () => {
    const { run, cast, index, over } = await started()
    const why = 'It is one small drawing, and every line of it touches the others.'
    const drawing = { name: 'all', what: 'The harbour.', answers: [1], inside: ['the drawing'] }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A harbour.' })
      yield call('divide', { found: why, finished: 'A harbour.', pieces: [drawing] })
      yield call('divide', { found: why, finished: 'A harbour.', pieces: [drawing] })
      throw new Error('the manager is not called again')
    })
    cast.play('request-1/all', async function* () { yield* workUntilOpen(gate()) })
    cast.play('request-1/all-2', async function* (first, tools) {
      expect(tools).toContain('divide')
      expect(first).toContain('was given to "request-1/all" before you')
      yield* handing('The harbour.')
    })
    await run.line('/new-team Draw the harbour.')
    await until(async () => (await pageOf(run)).includes(`You asked for a team, and one agent makes it: ${why}`), 'the page says why')
    await until(() => run.told('request-1/all').length > 0, 'one agent draws the harbour')
    expect(await run.line('/new-team request-1/all')).toBe('request-1/all has a team of its own now.')
    await until(async () => (await pageOf(run)).includes('- Done'), 'the harbour is done')
    index.open()
    await over
    expect(run.told('request-1').join('\n')).toContain('you were asked for a team, and "all" would be one worker for all of it')
    expect(run.told('judge: request-1/all-2')).not.toEqual([])
    expect(run.told('judge: request-1')).toEqual([])
  })

  it('asks another team for a change of the thing it has, and what uses that goes on with what is there until it comes', async () => {
    const run = await maps(() => async function* () {
      await until(async () => run.has('parts/INDEX.md') && (await run.read('parts/INDEX.md')).includes('The cover.'), 'the cover is in')
      const cover = { name: 'cover', what: 'The cover names the maps.', answers: [2], inside: [], of: 'book' }
      // One thing that is named twice is one thing.
      const drawn = { ...streets, inside: ['the streets', 'The Streets'], uses: ['cover'], waits: ['cover'] }
      const given = yield call('divide', { ...both, pieces: [drawn, cover] })
      expect(given).toContain('- "cover": asked of team "book" as request 1\n- "maps-01/streets": one worker\n')
      yield* waitsUntil(ALL_IN, given)
      // The expected result that the other team was asked for has its place, so nothing is said about it.
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [legend], joins: undefined }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/legend', handOver('The legend.'))
    run.cast.play('maps-01/streets', async function* (first) {
      expect(first).toContain('- "book": ready. Version 1 in `parts/book/current/`. The cover.')
      expect(yield* worksUntil(/"book" has a new accepted version, 2/)).toContain('The cover with the maps.')
      yield* handing('The streets.')
    })
    run.cast.play('request-1', async function* (first) {
      expect(first).toContain('# Your task\n\nRequest 1. "maps-01" asked for this')
      expect(first).toContain('The cover names the maps.\n\n# Expected results\n\n1. There is a map of the rivers.')
      await until(() => run.told('maps-01/streets').length > 0, 'the streets are begun')
      yield* handing('The cover with the maps.')
    })
    await run.begin(TASK)
    expect(run.told('maps-01').join('\n')).toContain('What you asked for is there (request 1: The cover names the maps.)')
    expect(await run.read('plan/results/maps-01.md')).toContain('- cover: The cover names the maps.\n  Answers: 2\n  Asked of team: book\n')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('lets a worker give out a part of its task, not the whole of it, and go on with its own', async () => {
    const asked = gate()
    const run = await maps(() => async function* () { yield call('divide', all) })
    run.cast.play('maps-01/all', async function* () {
      const again = yield call('hire', { ...signs, task: ' both  maps' })
      expect(again).toContain('`task` is your own task again: it is with you, so give out a part of it')
      // A `replaces` without a name in it names nobody.
      expect(yield call('hire', { ...signs, name: ' signs ', task: 'Draw the signs.\n', replaces: ' ' }))
        .toContain('"maps-01/all/signs", one worker, works on it.')
      expect(yield call('hire', { ...signs, name: 'marks', replaces: 'nobody' }))
        .toContain('`replaces` names "nobody", and you hired nobody by that name; those you hired are "signs"')
      asked.open()
      yield* waitsUntil(/"maps-01\/all\/signs" handed over/)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all/signs', async function* (first) {
      expect(first).toContain('# Your task\n\nDraw the signs.\n\n#')
      yield* workUntilOpen(asked)
      yield* handing('The signs.')
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('tells a worker how those it hired get on, and makes a team of a part with several things inside', async () => {
    const run = await maps(() => async function* () { yield call('divide', all) })
    run.cast.play('maps-01/all', async function* () {
      const long = yield* waitsUntil(/has worked for so long/, yield call('hire', signs))
      expect(long).toContain('or was asked for wrongly, call hire with `replaces` naming it.')
      const missing = yield* waitsUntil(/cannot be done as asked/)
      expect(missing).toContain('have it tried in another way, or say in your own hand-over that it is missing.')
      const inside = ['the sign for a bridge', 'the sign for a church']
      const hired = yield call('hire', { ...signs, name: 'marks', inside, replaces: 'signs' })
      expect(hired).toContain('"maps-01/all/marks", a team, works on it in place of "maps-01/all/signs".')
      yield* waitsUntil(/"maps-01\/all\/marks" handed over/, hired)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all/signs', async function* () {
      shorten(run, 'maps-01/all/signs')
      yield* worksUntil(/These are the words you work from/)
      await until(() => run.told('maps-01/all').some(text => text.includes('has worked for so long')), 'whoever hired it was told')
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'The town has no bridge.' })
    })
    run.cast.play('maps-01/all/marks', async function* (_first, tools) {
      expect(tools).toContain('divide')
      yield* handing('The signs.')
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('wakes the giver for one agent at work alone, not for a team and not for one whose work is with a judge', () => {
    const giver = seatOf('maps-01', { role: 'manager', state: 'working' })
    const others = [seatOf('woods', { giver, role: 'manager', state: 'working' }), seatOf('rivers', { giver, state: 'judging' })]
    const streets = seatOf('streets', { giver, state: 'working' })
    const { pieces, told } = over([giver, ...others, streets])
    for (const seat of [giver, ...others, streets, streets]) pieces.shortened(seat)
    const long = 'to maps-01: "maps-01/streets" has worked for so long that its conversation was shortened to a summary'
    expect(told.map(text => text.split('. ')[0])).toEqual([long, `${long}, 2 times by now`])
  })

  it('is refused to a worker as to a manager while a judge has its hand-over, and once its task is over', () => {
    const refused = (state: Seat['state']): (() => void) => () => {
      const seat = seatOf('all', { state })
      over([seat]).pieces.hire({} as Run, seat, { name: 'signs', task: 'The signs.', expected: ['They are there.'], inside: ['the signs'] })
    }
    for (const state of ['queued', 'judging'] as const) expect(refused(state)).toThrow('a judge has your hand-over')
    for (const state of ['accepted', 'replaced'] as const) expect(refused(state)).toThrow('your task is over')
  })

  it('ends the work of an agent that gives its task back, whatever becomes of the task', () => {
    const giver = seatOf('maps-01', { role: 'manager', state: 'working' })
    const [river, street, whole] = [seatOf('river', { giver }), seatOf('street', { giver }), seatOf('whole', { giver })]
    giver.given.only = whole
    const { pieces, done } = over([giver, river, street, whole])
    const current = { requests: [] } as Partial<Run> as Run
    const several = { account: 'I began.', several: ['the north', 'the south'], cannot: undefined }
    pieces.giveBack(current, river, { account: 'I looked.', several: [], cannot: 'There is no river.' })
    pieces.giveBack(current, street, several)
    pieces.giveBack(current, whole, several)
    expect(done).toEqual(['maps-01/river: returned', 'maps-01/street: returned', 'maps-01/whole: returned'])
  })

  it('opens a team on the line of the user for one agent at work on a piece only', () => {
    const giver = seatOf('maps-01', { role: 'manager', state: 'working' })
    const seats = [giver, seatOf('woods', { giver, role: 'manager', state: 'working' }), seatOf('rivers', { giver, state: 'accepted' })]
    const { pieces } = over(seats)
    expect(['maps-01', 'maps-01/woods', 'maps-01/rivers', 'maps-01/streets'].map(name => pieces.asTeam({} as Run, name)))
      .toEqual([undefined, undefined, undefined, undefined])
    expect(seats.map(seat => seat.state)).toEqual(['working', 'working', 'accepted'])
  })

  it('wakes the giver when the conversation of an agent was shortened, and gives that agent its words again', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      const back = yield say('It goes on as it is.')
      expect(back).toContain('handed over')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      shorten(run, 'maps-01/streets')
      const again = yield* worksUntil(/There is a map of the streets/)
      expect(again).toContain(TASK)
      await until(() => run.told('maps-01').length > 1, 'the manager was called')
      yield* handing('The streets.')
    })
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(run.told('maps-01')[1]).toContain('shortened')
  })

  it('gives a manager its words again when its own conversation was shortened, and wakes nobody', async () => {
    const run = await maps(() => async function* () {
      shorten(run, 'maps-01')
      expect(yield* worksUntil(/There is a map of the streets/)).toContain(TASK)
      yield* handing('Both maps.')
    })
    await run.begin(TASK)
    expect(run.told('maps-01').join('\n')).not.toContain('has worked for so long')
    expect(await run.read('plan/results/maps-01.md')).toContain('## Conversation shortened')
  })
})

describe('the one piece that is the whole task', { timeout: TIME }, () => {
  it('is a part of the result as soon as its giver has given out something besides', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/has worked for so long/, yield call('divide', all))
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [legend], joins: undefined }))
      yield* handing('Both maps, with their legend.')
    })
    run.cast.play('maps-01/all', async function* () {
      shorten(run, 'maps-01/all')
      await until(() => run.told('maps-01/legend').length > 0, 'the legend is begun')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/legend', handOver('The legend.'))
    await run.begin(TASK)
    expect(run.told('judge: maps-01')).not.toEqual([])
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('stays the whole result, without what is left out, when its giver only leaves something out', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/has worked for so long/, yield call('divide', all))
      yield call('divide', { found: 'The streets.', finished: 'A map.', rest: [{ number: 2, why: 'There is no river.' }] })
      throw new Error('the manager is not called again')
    })
    run.cast.play('maps-01/all', async function* () {
      shorten(run, 'maps-01/all')
      await until(async () => (await run.read('plan/results/maps-01.md')).includes('- Nobody works on 2'), 'the rivers are left out')
      yield* handing('The streets.')
    })
    await run.begin(TASK)
    expect(run.told('judge: maps-01/all')[0])
      .toContain('Left out by the maker, with why; this does not count against the result:\n2. There is no river.')
    expect(run.told('judge: maps-01')).toEqual([])
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })
})

describe('a piece that is given out again', { timeout: TIME }, () => {
  /** How often the manager has given something out, as its record has it. */
  const divisions = async (run: Colony): Promise<number> => (await run.read('plan/results/maps-01.md')).split('## Given out').length - 1

  it('is known by the name it was given, by the name of the agent that has it and by the end of that name', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      expect(yield call('divide', { ...both, pieces: [rivers], joins: undefined })).toContain('- "maps-01/rivers-2": one worker')
      const brooks = { ...rivers, name: 'brooks', replaces: 'rivers-2' }
      // A new piece may be called as the agent of an older one is: then the name means the new one.
      const canals = { name: 'rivers-2', what: 'The canals.', expected: ['Both canals are there.'], inside: ['the canals'] }
      const pieces = [brooks, canals, { ...legend, uses: ['maps-01/streets', 'book'], waits: ['streets', 'rivers-2'] }]
      const back = yield call('divide', { ...both, joins: 'legend', pieces })
      expect(back).toContain([
        '- "maps-01/brooks": one worker', '- "maps-01/rivers-2-2": one worker',
        '- "maps-01/legend": one worker, once "streets" and "rivers-2" are accepted',
      ].join('\n'))
      const enough = yield call('divide', { found: 'All are there.', finished: 'Two maps.', enough: ['maps-01/streets'] })
      expect(enough).toContain('Finished as it is: "streets".')
      expect(enough).toContain('Nothing you gave out is at work.')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets, in blue.', () =>
      until(async () => run.has('parts/INDEX.md') && (await run.read('parts/INDEX.md')).includes('The cover.'), 'the cover is in')))
    run.cast.play('maps-01/rivers', givingBack('The town has no river.'))
    run.cast.play('maps-01/rivers-2', givingBack('I found none either.'))
    run.cast.play('maps-01/brooks', handOver('The brooks.', (first) => {
      expect(first).toContain('was given to "maps-01/rivers", "maps-01/rivers-2" before you')
    }))
    run.cast.play('maps-01/rivers-2-2', handOver('The canals.'))
    run.cast.play('maps-01/legend', handOver('The legend.', (first) => {
      expect(first).toContain('- "maps-01/streets": ready. The streets, in blue.\n- "book": ready. Version 1 in `parts/book/current/`. The')
    }))
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
    // It was accepted already, so nothing of it ends.
    expect(await run.read('plan/results/maps-01/streets.md')).not.toContain('## Work ended')
  })

  it('is made anew when a judge had accepted it before', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(ALL_IN, yield call('divide', both))
      const roads = { ...streets, name: 'roads', replaces: 'streets' }
      yield* waitsUntil(/"maps-01\/roads" handed over/, yield call('divide', { ...both, pieces: [roads], joins: undefined }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    run.cast.play('maps-01/roads', handOver('The roads.'))
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('stays with who had it when a judge finds it reached meanwhile, also when others were given out again since', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', both)
      await until(() => run.told('judge: maps-01/streets').length > 0, 'a judge has the streets')
      const roads = { ...streets, name: 'roads', replaces: 'streets' }
      const wide = { ...roads, answers: [], expected: ['They are 3 m wide.'] }
      expect(yield call('divide', { ...both, pieces: [wide], joins: undefined }))
        .toContain('these of your expected results have no place: 1 (There is a map of the streets.)')
      // The streets go to two others, one of them under the name they have.
      const pieces = [roads, streets, { ...rivers, name: 'brooks', replaces: 'rivers' }]
      expect(yield call('divide', { ...both, pieces })).toContain('They have no names.')
      const creeks = { ...rivers, name: 'creeks', replaces: 'brooks' }
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [creeks], joins: undefined }))
      // Whoever was to take the streets over is not there any more.
      expect(yield call('divide', { found: 'Nothing.', finished: 'Two maps.', enough: ['roads'] }))
        .toContain('`enough` names "roads", and you gave out no piece by that name')
      // The expected result of the streets has its place with them again, so nothing is said about it.
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [legend], joins: undefined }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(async () => await divisions(run) === 3, 'the streets are given out again, and the brooks after them')
      yield* judge()(first, tools)
    })
    run.cast.play('maps-01/rivers', givingBack('The town has only brooks.'))
    run.cast.play('maps-01/brooks', givingBack('They have no names.'))
    const said = 'nobody was started in its place: "maps-01/streets-2", "maps-01/roads" will not come'
    // The giver hears it at once, not only when nobody is at work any more.
    const isSaid = (): boolean => run.told('maps-01').some(text => text.includes(said))
    run.cast.play('maps-01/creeks', handOver('The creeks.', () => until(isSaid, 'it is said')))
    run.cast.play('maps-01/legend', handOver('The legend.'))
    await run.begin(TASK)
    // It is said once, however often the giver has given something out since.
    expect(run.told('maps-01').join('\n').split(said)).toHaveLength(2)
    expect(await run.read('plan/results/maps-01/roads.md'))
      .toContain('## Work ended\n\nA judge found the task of maps-01/streets, which it was to take over, reached.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('goes to somebody else once a judge has left something open on it, and what waited for it waits for them', async () => {
    const order: string[] = []
    const run = await maps(() => async function* () {
      yield call('divide', { ...both, joins: 'legend', pieces: [streets, rivers, { ...legend, uses: ['streets'], waits: ['streets'] }] })
      await until(() => run.told('judge: maps-01/streets').length > 0, 'a judge has the streets')
      // Two others make them: the streets go first, under the name they have, and the roads follow them.
      const roads = { ...streets, name: 'roads', replaces: 'streets', waits: ['streets'] }
      const back = yield call('divide', {
        found: 'There is no river.', finished: 'A map.', joins: 'legend', pieces: [roads, streets],
        rest: [{ number: 2, why: 'The town has no river.' }],
      })
      expect(back).toContain('- "maps-01/roads": one worker')
      yield* waitsUntil(ALL_IN, back)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('judge: maps-01/streets', async function* (first, tools) {
      await until(async () => await divisions(run) === 2, 'the streets are given out again')
      yield* judge({ open: [1] })(first, tools)
    })
    run.cast.play('maps-01/rivers', givingBack('The town has no river.'))
    run.cast.play('maps-01/roads', async function* (first) {
      expect(first).toContain('"maps-01/streets" before you')
      expect(first).toContain('It is missing.')
      order.push('roads')
      yield* handing('The roads.')
    })
    run.cast.play('maps-01/streets-2', handOver('The streets, in blue.', (first) => {
      expect(first).toContain('"maps-01/streets" before you')
      order.push('streets')
    }))
    run.cast.play('maps-01/legend', handOver('The legend.', (first) => {
      const used = '- "maps-01/streets-2": ready. The streets, in blue.\n- "maps-01/roads": ready. The roads.'
      expect(first).toContain(`# What you use from others\n\n${used}`)
      order.push('legend')
    }))
    await run.begin(TASK)
    expect(order).toEqual(['streets', 'roads', 'legend'])
    const record = await run.read('plan/results/maps-01.md')
    expect(record).toContain('- Nobody works on 2 (There is a map of the rivers.): The town has no river.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('counts as wanted again when the user had stopped it, and its new agent hears who had it', async () => {
    const run = await maps(() => async function* () {
      yield* waitsUntil(/The user stopped "maps-01\/streets"\./, yield call('divide', both))
      const roads = { ...streets, name: 'roads', replaces: 'streets' }
      yield* waitsUntil(ALL_IN, yield call('divide', { ...both, pieces: [roads], joins: undefined }))
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () { yield* workUntilOpen(gate()) })
    run.cast.play('maps-01/rivers', async function* () {
      await until(() => run.told('maps-01/roads').length > 0, 'the streets are given out again')
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/roads', handOver('The roads.', (first) => {
      expect(first).toContain('was given to "maps-01/streets" before you')
    }))
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets').length > 0, 'the streets are begun')
    expect(await run.line('/stop maps-01/streets')).toBe('Stopped: maps-01/streets.')
    await over
    expect(run.told('judge: maps-01')[0]).not.toContain('Left out by the maker')
  })

  it('counts as finished when its giver says that it is enough, once a judge has looked at it, and what waits for it starts', async () => {
    const run = await maps(() => async function* () {
      yield call('divide', { ...both, pieces: [streets, rivers, { ...legend, waits: ['streets'] }] })
      const early = yield call('divide', { found: 'Both are begun.', finished: 'Two maps.', enough: ['streets', 'rivers'] })
      expect(early).toContain('`enough` names "rivers", and no judge has looked at that yet')
      const back = yield call('divide', { found: 'The streets are drawn.', finished: 'Two maps.', enough: ['streets'] })
      expect(back).toContain('Finished as it is: "streets".')
      yield* waitsUntil(ALL_IN, back)
      yield* handing('Both maps.')
    }, { missesBeforeWayOut: 1 })
    run.cast.play('judge: maps-01/streets', judge({ open: [1] }))
    run.cast.play('maps-01/streets', async function* () {
      yield* handing('The streets.')
      yield* workUntilOpen(gate())
    })
    run.cast.play('maps-01/rivers', async function* () {
      const record = (): Promise<string> => run.read('plan/results/maps-01/streets.md')
      await until(async () => (await record()).includes('What a judge left open on it stays open.'), 'the streets are enough')
      yield* handing('The rivers.')
    })
    run.cast.play('maps-01/legend', handOver('The legend.'))
    await run.begin(TASK)
    expect(run.told('maps-01')[1]).toContain('"maps-01/streets" has handed over once, and a judge found this not reached:')
    expect(run.told('maps-01/legend')).not.toEqual([])
    // Whoever comes to the task later reads there what was given out.
    const record = await run.read('plan/results/maps-01.md')
    expect(record).toContain([
      '## Given out\n', 'What is there: Nothing.', 'What it has to be: Two maps.',
      '- streets: The map of the streets.', '  Answers: 1', '  Inside it: the streets',
      '- rivers: The map of the rivers.', '  Answers: 2', '  Inside it: the rivers',
      '- legend: The legend.', '  Inside it: the signs', '  Waits for: streets',
      'Put together by: both files lie in the folder\n',
    ].join('\n'))
    expect(record).toContain('What is there: The streets are drawn.\nWhat it has to be: Two maps.\nFinished as it is: streets\n')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('is taken as it is by a giver who then hears what came of the others, when nobody is at work any more', async () => {
    const seen = gate()
    const run = await maps(() => async function* () {
      expect(yield call('divide', both)).toContain('"maps-01/rivers" has handed over once')
      seen.open()
      await until(async () => (await run.read('plan/results/maps-01/streets.md')).includes('## Judge: reached'), 'the streets are accepted')
      const back = yield call('divide', { found: 'One bend is missing.', finished: 'Two maps.', enough: ['maps-01/rivers'] })
      expect(back).toContain('"maps-01/streets" handed over, and a judge found every expected result reached.')
      expect(back).toContain('Nothing you gave out is at work.')
      yield* handing('Both maps.')
    }, { missesBeforeWayOut: 1 })
    run.cast.play('maps-01/streets', handOver('The streets.', () => until(() => seen.isOpen(), 'the rivers are found open')))
    run.cast.play('judge: maps-01/rivers', judge({ open: [1] }))
    run.cast.play('maps-01/rivers', async function* () {
      yield* handing('The rivers.')
      yield* workUntilOpen(gate())
    })
    await run.begin(TASK)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('goes back to its giver when it is the whole task and turns out to be several pieces of work', async () => {
    const run = await maps(() => async function* () {
      const back = yield call('divide', all)
      expect(back).toContain('"maps-01/all" gave its task back: it is several pieces of work.\n\n- the streets\n- the rivers')
      yield call('divide', both)
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all', async function* () {
      yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the streets', 'the rivers'] })
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    // Its work is over with that: it is not called again.
    expect(run.told('maps-01/all')).toHaveLength(1)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('stays with its agent when it is several pieces of work and no more teams may be opened, and goes to one agent for each', async () => {
    const hired = gate()
    const run = await maps(() => async function* () {
      yield call('divide', { ...both, pieces: [{ ...streets, inside: ['old', 'new'] }, rivers] })
      yield* handing('Both maps.')
    }, { teams: { firstTask: 1 } })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', async function* () {
      const back = yield call('handover', { account: 'I began.', where: 'work/maps', several: ['the north', 'the south'] })
      expect(back).toContain('Give each of these pieces to an agent of its own with hire')
      await until(async () => (await pageOf(run)).includes('- maps-01/rivers, 2 things: `/new-team maps-01/rivers`'), 'the page names it')
      for (const name of ['north', 'south']) {
        const half = { name, task: `The ${name}.`, expected: [`The ${name} is there.`], inside: [`the ${name}`] }
        expect(yield call('hire', half)).toContain(`"maps-01/rivers/${name}", one worker, works on it.`)
      }
      hired.open()
      yield* waitsUntil(ALL_IN)
      yield* handing('The rivers.')
    })
    run.cast.play(/^maps-01\/rivers\/(north|south)$/, async function* () {
      yield* workUntilOpen(hired)
      yield* handing('One half.')
    })
    await run.begin(TASK)
    // It goes on in the same turn: nobody has to tell it that its task is still open.
    expect(run.told('maps-01/rivers').join('\n')).not.toContain('Your task is still open')
    const record = await run.read('plan/results/maps-01/rivers.md')
    expect(record).toContain('## Several pieces of work, and no team for them\n\n- the north\n- the south')
  })

  it('takes what a worker had given out itself with it when that worker gives its task back', async () => {
    const run = await maps(() => async function* () {
      const back = yield call('divide', all)
      expect(back).toContain('"maps-01/all" gave its task back: it cannot be done as asked. What stands in the way:\nThere is no paper.')
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/all', async function* () {
      expect(yield call('hire', { ...signs, replaces: 'nobody' })).toContain('`replaces` names "nobody", and you hired nobody by that name')
      expect(yield call('hire', signs)).toContain('"maps-01/all/signs", one worker, works on it.')
      expect(yield call('hire', { ...signs, name: 'marks', replaces: 'maps-01/all/signs' }))
        .toContain('"maps-01/all/marks", one worker, works on it in place of "maps-01/all/signs".')
      await until(() => run.told('maps-01/all/marks').length > 0, 'the marks are begun')
      yield call('handover', { account: 'I began.', where: 'work/maps', cannot: 'There is no paper.' })
    })
    run.cast.play(/^maps-01\/all\/(signs|marks)$/, async function* () { yield* workUntilOpen(gate()) })
    await run.begin(TASK)
    expect(await run.read('plan/results/maps-01/all/signs.md')).toContain('maps-01/all gave its task to maps-01/all/marks.')
    expect(await run.read('plan/results/maps-01/all/marks.md')).toContain('maps-01/all gave the task this is a part of back.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })
})
