import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Colony, Run } from '../src/colony.ts'
import { openPostBook } from '../src/posts.ts'
import { createRecords } from '../src/records.ts'
import { FRESH_STANDING, storeRequest } from '../src/requests.ts'
import type { RequestDraft, RequestStanding } from '../src/requests.ts'
import type { Seat } from '../src/seats.ts'
import { resolve } from '../src/settings.ts'
import { createShowing } from '../src/showing.ts'
import { removeLocked } from '../src/versions.ts'
import type { Whole } from '../src/whole.ts'
import { call, colony, gate, handing, judge, say, started, takeDown, TASK, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Colony as Made, Gate, Part } from './colony-fixture.ts'
import { seatOf } from './seat.ts'

afterEach(takeDown, TIME)

const AT = new Date(2026, 11, 21, 14, 3)

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'planned-teams-showing-'))
  await mkdir(join(root, 'plan'))
})

afterEach(() => removeLocked(root))

/** What is shown of a plan with nothing in it but what a test adds. */
async function shown(seats: readonly Seat[] = [], outage?: Colony['outages']['now']) {
  const role = { agentPreset: 'any' }
  const dir = join(root, 'plan')
  const records = createRecords((_path, error) => { throw error })
  const { book } = await openPostBook(dir, { now: () => AT, write: () => undefined })
  const current = {
    dir, plan: { project: '', teams: [], notes: [], whole: undefined }, teams: new Map(), reached: new Set(), requests: [], notices: [], ends: [],
    replans: 0, planning: false, posts: book, over: new AbortController().signal, whole: { entries: new Map() } as Partial<Whole> as Whole,
  } as Partial<Run> as Run
  const showing = createShowing({
    settings: resolve({ planner: role, manager: role, worker: role, judge: role }), records, onSettled: [], run: current,
    seats: new Map(seats.map(seat => [seat.id, seat] as const)), outages: { now: outage } as Partial<Colony['outages']> as Colony['outages'],
  } as Partial<Colony> as Colony, undefined)
  return {
    current,
    showing,
    book,
    /** Something is asked for, and this has become of it. */
    asks: async (
      draft: Partial<RequestDraft> & { readonly text: string }, standing: Partial<RequestStanding>, pictures: readonly string[] = [],
    ): Promise<void> => {
      const request = await storeRequest({ dir, shown: 'plan' }, {
        at: AT.toISOString(), from: 'user', by: undefined, post: undefined, line: undefined, team: false, about: undefined, bring: [],
        said: undefined, ...draft,
      }, pictures)
      current.requests.push({ request, standing: { ...FRESH_STANDING, ...standing } })
    },
    page: async (): Promise<string> => {
      showing.page(current)
      await records.settled()
      return readFile(join(dir, 'PAGE.md'), 'utf8')
    },
  }
}

describe('the requests of the user as an agent is shown them', () => {
  it('say what became of each, with its sentences under their numbers while they are few', async () => {
    const { current, showing, asks } = await shown()
    expect(showing.requests(current, 1)).toBeUndefined()
    await writeFile(join(root, 'harbour.png'), 'a harbour')
    await asks({ text: 'Draw the harbour. Show the quays.' }, { state: 'done', thing: 'maps', answer: 'With\nthe quays.' })
    await asks({ text: '' }, { state: 'at-work' }, [join(root, 'harbour.png')])
    await asks({ text: '```\nquay 1\nquay 2\n```' }, {})
    await asks({ text: 'One. Two. Three. Four. Five. Six.' }, { state: 'stopped' })
    await asks({ text: 'What an agent asks for.', from: 'agent' }, {})
    await asks({ text: 'What the agent is to do itself.' }, {})
    expect(showing.requests(current, 6)?.split('\n')).toEqual([
      '- Request 1, 21 December 14:03, done, about "maps": 1.1 “Draw the harbour.” 1.2 “Show the quays.” — With the quays.',
      '- Request 2, 21 December 14:03, being worked on: (only what came with it)',
      '- Request 3, 21 December 14:03, being looked into: ``` quay 1 quay 2 ```',
      '- Request 4, 21 December 14:03, stopped: One. Two. Three. Four. Five. Six. Its sentences are in `plan/requests/0004/REQUEST.md`.',
    ])
  })
})

describe('what waits for the user at the top of the page', () => {
  it('is what agents ask only the user, each with where the answer goes', async () => {
    const { book, page } = await shown([
      seatOf('maps-01', { state: 'working' }), seatOf('index-01', { state: 'accepted' }), seatOf('book-01', { state: 'stopped' }), seatOf('gate-01', { state: 'replaced' }),
    ])
    const asks = (by: string, text: string, about?: string): void => { book.add({ by, team: 'maps', about, text, wants: 'user', answers: undefined }) }
    asks('maps-01', 'Is north up?', 'maps')
    asks('index-01', 'With page numbers?')
    asks('book-01', 'Which paper?')
    asks('harbour-01', 'Which harbour?')
    asks('gate-01', 'Which gate?')
    book.add({ by: 'maps-01', team: 'maps', about: undefined, text: 'Where is the river?', wants: 'answer', answers: undefined })
    expect((await page()).split('\n').slice(2)).toEqual([
      '## Waits for you', '',
      '- maps-01 asks about maps: Is north up?', '  - Answer with `/answer 1 <your answer>`. The work goes on meanwhile.',
      '- index-01 asks: With page numbers?', '  - Answer with `/answer 2 <your answer>`. Whoever asked is done: your answer opens a new request.',
      '- book-01 asks: Which paper?', '  - Answer with `/answer 3 <your answer>`. Your answer goes to whoever has that work now.',
      '- harbour-01 asks: Which harbour?', '  - Answer with `/answer 4 <your answer>`. Your answer goes to whoever has that work now.',
      '',
    ])
  })

  it('is what could not be done, whoever asked for it, unless an agent at work hears of it itself', async () => {
    const { asks, page } = await shown([seatOf('maps-01', { state: 'working' }), seatOf('index-01', { state: 'accepted' })])
    const back = { state: 'back', reason: 'there is no paint' } as const
    await asks({ text: 'Draw the harbour.' }, back)
    await asks({ text: 'Blue ink.', from: 'agent', by: 'maps-01' }, back)
    await asks({ text: 'Red ink.', from: 'agent', by: 'index-01' }, back)
    await asks({ text: 'Take it in.', from: 'program', bring: ['maps/quays'], about: 'maps' }, back)
    // As a person can write the files of a request.
    await asks({ text: 'Take it in.', from: 'program', bring: ['maps/quays', 'maps/boats'] }, { state: 'back' })
    expect((await page()).split('\n').filter(line => line.includes('could not be done'))).toEqual([
      '- Request 1 could not be done: there is no paint',
      '- Something an agent asked for (request 3, Red ink.) could not be done: there is no paint',
      '- Putting the part of maps/quays into the part of maps could not be done: there is no paint',
      '- Putting the part of maps/quays, maps/boats into the part of the team around it could not be done',
      '  - It could not be done and waits for you: there is no paint',
    ])
  })

  it('is that no model answers, and what else the program has to say', async () => {
    const { current, page } = await shown([], { since: AT, message: '402: no credit is left' })
    current.notices.push({ text: 'What you wrote was not taken up.', how: 'Write it once more.' })
    expect((await page()).split('\n').slice(2)).toEqual([
      '## Waits for you', '',
      '- No model has answered since 14:03: 402: no credit is left', '  - The agents go on by themselves as soon as one answers.',
      '- What you wrote was not taken up.', '  - Write it once more.', '',
    ])
  })
})

const pageOf = (run: Made): Promise<string> => run.read('plan/PAGE.md')

/** The manager of a request about one thing, who is at work until the test lets it hand over. */
const about = (thing: string, end: Gate): Part => async function* () {
  yield call('take_on', { thing, understood: `More of the ${thing}.` })
  yield* workUntilOpen(end)
  yield* handing(`More of the ${thing}.`)
}

describe('a goal list that ended before its last goal', { timeout: TIME }, () => {
  it('waits for the user once no planner is to look at it, until they have its thing carried on', async () => {
    const early = 'The goals of index ended before the last one: goal index/01 was not reached: its manager says that it cannot be done as asked: There are no pages yet.'
    const [looked, roads, pages] = [gate(), gate(), gate()]
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        yield* workUntilOpen(end)
        yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'There are no pages yet.' })
      },
    })
    cast.play(/^planner: /, async function* (first) {
      if (first.includes('There are no pages yet.')) yield* workUntilOpen(looked)
      yield say('I change nothing.')
    })
    cast.play('request-1', about('maps', roads))
    await run.line('Draw the roads.')
    await until(() => run.told('request-1').length > 1, 'the roads are begun')
    index.open()
    await until(() => run.told('planner: goal lists ended').some(told => told.includes('There are no pages yet.')), 'a planner looks at the list')
    cast.play('request-2', async function* () { yield call('take_on', { answer: 'Only the index is missing.', understood: 'How things stand.' }) })
    await run.line('How far are you?')
    await until(async () => (await pageOf(run)).includes('Only the index is missing.'), 'the page is written once more')
    expect(await pageOf(run)).not.toContain('ended before the last one')
    looked.open()
    await until(async () => (await pageOf(run)).includes('ended before the last one'), 'the page names the list')
    expect(await pageOf(run)).toContain(`## Waits for you\n\n- ${early}\n  - Say in a new line what is to be done instead.\n`)

    cast.play('request-3', about('index', pages))
    await run.line('Write the index without pages.')
    await until(async () => (await pageOf(run)).includes('request-3 is at work'), 'the index is carried on')
    expect(await pageOf(run)).not.toContain('Waits for you')
    await run.write({ 'work/index/index.txt': 'index\n' })
    pages.open()
    roads.open()
    await over
    expect(await pageOf(run)).not.toContain('Waits for you')
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: stopped: goal index/01 was not reached')
  })
})

describe('a thing the user stopped', { timeout: TIME }, () => {
  it('is shown as that until a newer line is about it, also after a stop and a start again', async () => {
    const stopped = 'Its goals are not worked on any more: you stopped it'
    const never = gate()
    const { run, cast } = await started()
    cast.play('request-1', about('maps', never))
    await run.line('Draw the roads.')
    await until(() => run.told('request-1').length > 1, 'the roads are begun')
    await run.line('/stop index')
    await until(async () => (await pageOf(run)).includes(stopped), 'the page says so')
    expect(await pageOf(run)).not.toContain('Waits for you')
    cast.play('request-2', about('index', never))
    await run.line('Write the index after all.')
    await until(() => run.told('request-2').length > 1, 'the index is carried on')
    await until(async () => !(await pageOf(run)).includes(stopped), 'the page does not say so any more')
    await run.ctx.fiber.dispose()

    const pages = gate()
    const second = await colony({ continuePlan: true }, { folder: run.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('request-1-2', async function* () { yield* workUntilOpen(never) })
    second.cast.play('request-2-2', async function* () {
      yield* workUntilOpen(pages)
      await second.write({ 'work/index/index.txt': 'index\n' })
      yield* handing('The index.')
    })
    void second.begin(TASK)
    await until(() => second.told('request-2-2').length > 0, 'the index is carried on again')
    expect(await pageOf(second)).not.toContain(stopped)
    pages.open()
    await until(async () => (await pageOf(second)).includes('- Done'), 'the index is there')
    expect(await pageOf(second)).not.toContain(stopped)
    expect(await second.read('plan/results/STATUS.md')).toContain('index/01: stopped: the user stopped it')
    expect(await second.read('parts/whole/current/all.txt')).toContain('index\n')
    await second.ctx.fiber.dispose()

    const third = await colony({ continuePlan: true }, { folder: run.folder })
    third.cast.play('request-1-3', async function* () { yield* workUntilOpen(never) })
    void third.begin(TASK)
    await until(() => third.told('request-1-3').length > 0, 'the roads are begun again')
    expect(await pageOf(third)).not.toContain(stopped)
    await third.drop({ text: '/stop index' })
    await until(async () => (await pageOf(third)).includes(stopped), 'the page says so again')
  })
})
