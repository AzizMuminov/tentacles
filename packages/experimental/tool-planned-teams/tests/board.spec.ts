import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@deepseek-ai/cordis'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'

import { call, gate, handing, handingOnto, say, started, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Act, Gate, Part } from './colony-fixture.ts'
import { seatOf } from './seat.ts'
import { createBoard } from '../src/board.ts'
import type { PostArguments } from '../src/board.ts'
import type { Colony as State, Run } from '../src/colony.ts'
import type { Failures } from '../src/outage.ts'
import { openPostBook } from '../src/posts.ts'
import type { Seat } from '../src/seats.ts'
import { resolve } from '../src/settings.ts'
import type { Starts } from '../src/starts.ts'

afterEach(takeDown, TIME)

/** The steps of an agent that works on until it is told something, however long that takes. Gives back what it was told then. */
async function* worksUntil(told: RegExp, answer = ''): AsyncGenerator<Act, string, string> {
  let last = answer
  while (!told.test(last)) last = yield call('look')
  return last
}

/** The steps of an agent whose turn is over until it is told something; it says the words each time it hears something else. */
async function* waitsUntil(told: RegExp, answer: string, words = 'I wait.'): AsyncGenerator<Act, string, string> {
  let last = answer
  while (!told.test(last)) last = yield say(words)
  return last
}

/** The manager of a request that posts something, works on until it is told `answer`, and hands over. */
const posting = (post: object, answer: RegExp, seen: string[]): Part => async function* () {
  yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
  const kept = yield call('post', post)
  seen.push(kept)
  seen.push(yield* worksUntil(answer, kept))
  yield* handing('The harbour.')
}

describe('a post', { timeout: TIME }, () => {
  it('that asks something goes to whoever is at work on the thing, and the answer to whoever asked', async () => {
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        const asked = yield* worksUntil(/asks \(post 1/)
        expect(asked).toContain('How wide is a page?')
        yield call('post', { text: 'A page is 80 characters wide.', wants: 'nothing', answers: 1 })
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer', about: 'index' }, /answers your/, seen))
    await run.line('Draw the harbour.')
    await until(() => seen.length === 2, 'the answer came')
    index.open()
    await over
    expect(seen[0]).toContain('"index-01", who is at work on that, has your question')
    expect(seen[1]).toContain('"index-01" answers your post 1, about "index" (How wide is a page?):\n\nA page is 80 characters wide.')
  })

  it('that asks something is looked up when nobody is at work on the thing', async () => {
    const { run, cast, index, over } = await started()
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer', about: 'maps' }, /answers your/, seen))
    cast.play('answer: post 1', async function* (first) {
      expect(first).toContain('How wide is a page?')
      yield call('structured_output', { answer: 'work/maps/maps.txt, first line: 80 characters.' })
    })
    await run.line('Draw the harbour.')
    await until(() => seen.length === 2, 'the answer came')
    index.open()
    await over
    expect(seen[0]).toContain('somebody looks it up')
    expect(seen[1]).toContain('"answer-1" answers your post 1')
  })

  it('that asks something is looked up when whoever has it hands over without an answer', async () => {
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* worksUntil(/asks \(post 1/)
        yield* handing('The index.')
      },
    })
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer', about: 'index-01' }, /answers your/, seen))
    cast.play('answer: post 1', async function* () { yield call('structured_output', { answer: 'It is not there.' }) })
    await run.line('Draw the harbour.')
    await over
    expect(seen[1]).toContain('It is not there.')
  })

  it('that asks for a thing becomes a request to the team that has it', async () => {
    const { run, cast, index, over } = await started()
    const seen: string[] = []
    const coast = { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' }
    cast.play('request-1', posting(coast, /What you asked for is there/, seen))
    cast.play('request-2', async function* (first) {
      expect(first).toContain('A map of the coast, north up.')
      await run.write({ 'work/maps/coast.txt': 'coast\n' })
      yield* handing('The coast, in coast.txt.')
    })
    await run.line('Draw the harbour.')
    await until(() => seen.length === 2, 'the thing came')
    index.open()
    await over
    expect(seen[0]).toContain('Post 1 is request 2, about "maps"')
    expect(seen[1]).toContain('(request 2: A map of the coast, north up.) It is in `parts/maps/current/`.')
    expect(seen[1]).toContain('Its maker says:\n\nThe coast, in coast.txt.')
    expect(run.told('request-3')).toEqual([])
  })

  it('that asked for a thing is not forgotten when whoever asked hands over first: the thing goes into what they made', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' })
      yield* handing('The harbour, with a white coast.')
    })
    cast.play('request-2', async function* () {
      await until(async () => (await run.read('parts/INDEX.md')).includes('harbour'), 'the harbour is in')
      await run.write({ 'work/maps/coast.txt': 'coast\n' })
      yield* handing('The coast, in coast.txt.')
    })
    cast.play('request-3', async function* (first) {
      expect(first).toContain('"request-1" asked for something and was done before it was there')
      expect(first).toContain('It is there now, in `parts/maps/current/`. Its maker says:\n\nThe coast, in coast.txt.')
      expect(first).toContain('1. What request 2 made is used in the place of what stood in for it')
      await run.write({ 'work/harbour/coast.txt': await run.read('parts/maps/current/coast.txt') })
      yield* handing('The harbour with its coast.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('The harbour with its coast.'), 'the coast is in the harbour')
    index.open()
    await over
    expect(await run.read('parts/harbour/current/coast.txt')).toBe('coast\n')
  })

  it('that only the user can answer stands on the page until they do', async () => {
    const { run, cast, index, over } = await started()
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'Which colour has the lighthouse?', wants: 'user' }, /answers your/, seen))
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('Which colour has the lighthouse?'), 'the question is on the page')
    expect(await run.read('plan/PAGE.md')).toContain('/answer 1')
    expect(await run.line('/answer 7 Red.')).toContain('there is no post 7')
    expect(await run.line('/answer 1 Red and white.')).toBe('Your answer to post 1 is with whoever asked.')
    await until(() => seen.length === 2, 'the answer came')
    await until(async () => !(await run.read('plan/PAGE.md')).includes('Waits for you'), 'nothing waits for the user any more')
    index.open()
    await over
    expect(seen[1]).toContain('The user answers your post 1 (Which colour has the lighthouse?):\n\nRed and white.')
  })

  it('is answered with a request when whoever asked is done', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'Which colour has the lighthouse?', wants: 'user' })
      yield* handing('The harbour, with a red lighthouse.')
    })
    cast.play('request-2', async function* (first) {
      expect(first).toContain('Red and white.')
      yield* handing('The harbour, red and white.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('harbour'), 'the harbour is in')
    expect(await run.line('/answer 1 Red and white.')).toBe('Whoever asked is done, so your answer is taken up as request 2.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('red and white'), 'the harbour is changed')
    index.open()
    await over
  })

  it('with something found out goes to whoever is at work on the thing, and to everybody who starts on it later', async () => {
    let heard = ''
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        heard = yield* worksUntil(/found something out/)
        yield* workUntilOpen(end)
        yield* handingOnto('The index.')
      },
    })
    const seen: string[] = []
    const sorted = { text: 'Entries are sorted by letter, see all.txt.', wants: 'nothing', about: 'index' }
    cast.play('request-1', posting(sorted, /Post 1 is/, seen))
    cast.play('request-2', async function* () {
      const taken = yield call('take_on', { thing: 'index', understood: 'Shorter.' })
      expect(taken).toContain('Entries are sorted by letter, see all.txt.')
      yield* handingOnto('A shorter index.')
    })
    await run.line('Draw the harbour.')
    await until(() => heard.length > 0, 'the finding came')
    await run.line('Make the index shorter.')
    await until(() => run.told('request-2').length > 1, 'request 2 is taken on')
    index.open()
    await over
    expect(seen[0]).toContain('Post 1 is with "index-01". Whoever starts work on "index" from now on is given it.')
  })

  it('with something found out is kept for the team its words mean: that of a path, of an agent, or its writer\'s own', async () => {
    const { run, cast, index, over } = await started()
    const kept: string[] = []
    const found = (text: string, about?: string): Act => call('post', { text, wants: 'nothing', ...about === undefined ? {} : { about } })
    cast.play('request-1', async function* () {
      kept.push(yield found('The harbour is small.'))
      yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
      kept.push(yield found('North is up.\nThe scale is 1:500.', 'work/maps/maps.txt'))
      kept.push(yield found('Lines are one pixel wide.', 'maps-01'))
      kept.push(yield found('It comes from the mill.', 'the paper'))
      kept.push(yield found('The quay is dry at noon.'))
      kept.push(yield found('Two cranes stood there.', 'parts/maps/harbour/1/quay.txt'))
      yield* handing('The harbour.')
    })
    // It brings the harbour into the maps.
    cast.play('request-2', async function* (first) {
      expect(first).toContain(': North is up.\n  The scale is 1:500.\n\n  This is about `work/maps/maps.txt`.')
      expect(first).toContain('Lines are one pixel wide.')
      expect(first).not.toContain('It comes from the mill.')
      yield* handing('The maps with the harbour.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('The maps with the harbour.'), 'the harbour is in the maps')
    index.open()
    await over
    const given = (team: string): string => `Whoever starts work on "${team}" from now on is given it.`
    expect(kept).toEqual([
      'Post 1 is kept.', `Post 2 is kept. ${given('maps')}`, `Post 3 is kept. ${given('maps')}`, 'Post 4 is kept.',
      `Post 5 is kept. ${given('maps/harbour')}`, `Post 6 is kept. ${given('maps/harbour')}`,
    ])
  })

  it('that asks something comes back with why nobody could look it up', async () => {
    const { run, cast, index, over } = await started()
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer' }, /answers your/, seen))
    cast.play('answer: post 1', async function* () { for (let step = 0; step < 5; step += 1) yield say('I found nothing.') })
    await run.line('Draw the harbour.')
    await until(() => seen.length === 2, 'the answer came')
    index.open()
    await over
    expect(seen[1]).toContain('Nobody could look this up: ')
  })

  it('that asks something comes back when no agent can be started to look it up', async () => {
    const { run, cast, index, over } = await started({ answerer: { agentPreset: 'nobody' } })
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer' }, /answers your/, seen))
    await run.line('Draw the harbour.')
    await until(() => seen.length === 2, 'the answer came')
    index.open()
    await over
    expect(seen[1]).toContain('Nobody could look this up: Unknown agent preset')
  })

  it('that asks something keeps the first answer', async () => {
    const answered = gate()
    const looking = gate()
    const done = gate()
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(looking)
        expect(yield call('post', { text: 'It has 80 characters.', wants: 'nothing', answers: 1 })).toContain('Post 2 is with "request-1".')
        answered.open()
        yield* workUntilOpen(done)
        yield* handing('The index.')
      },
    })
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer', about: ' ' }, /answers your/, seen))
    cast.play('answer: post 1', async function* () {
      looking.open()
      yield* workUntilOpen(answered)
      yield call('structured_output', { answer: 'It is not written down.' })
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    done.open()
    await over
    expect(seen[1]).toContain('It has 80 characters.')
    expect(await run.read('plan/posts/LIST.md')).not.toContain('It is not written down.')
  })

  it('that answers a question with a question is brought to whoever asked, who can answer it', async () => {
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        yield* worksUntil(/asks \(post 1/)
        const back = yield call('post', { text: 'With the margin?', wants: 'answer', answers: 1 })
        expect(back).toContain('Post 2: "request-1", who is at work on that, has your question.')
        expect(yield* worksUntil(/answers your/, back)).toContain('"request-1" answers your post 2 (With the margin?):\n\nWithout it.')
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    let last = ''
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const asked = yield call('post', { text: 'How wide is a page?', wants: 'answer', about: 'index' })
      expect(yield* worksUntil(/"index-01" asks \(post 2/, asked)).toContain('With the margin?')
      last = yield call('post', { text: 'Without it.', wants: 'nothing', answers: 2 })
      yield* handing('The harbour.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    index.open()
    await over
    // It is with whoever asked, and nobody who starts later is given it.
    expect(last).toBe('Post 3 is with "index-01".')
    expect(await run.read('plan/posts/LIST.md')).toContain('With the margin? (answered in 3)')
  })

  it('that asks somebody whose turn ends without an answer is looked up: one who asks too, or a manager who only says it', async () => {
    const { run, cast, index, over } = await started()
    const [quays, light] = [gate(), gate()]
    const piece = (name: string, number: number): object => ({ name, what: `The ${name}.`, answers: [number], inside: [`the ${name}`] })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const given = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [piece('quays', 1), piece('light', 2)],
      })
      yield* waitsUntil(/With this, nothing you had given out is at work any more\./, given, 'Our paper is white.')
      yield* handing('The harbour.')
    })
    /** Asks another agent when that one has begun, and then waits for the answer without a word to the other. */
    const asking = (who: string, own: Gate, other: Gate, then: () => AsyncGenerator<Act, void, string>): Part => async function* () {
      own.open()
      await until(() => other.isOpen(), 'both have begun')
      const posted = yield call('post', { text: `Which scale do you take, ${who}?`, wants: 'answer', about: `request-1/${who}` })
      expect(posted).toContain(`"request-1/${who}", who is at work on that, has your question`)
      yield* waitsUntil(/It is 1 to 500\./, posted)
      yield* then()
    }
    cast.play('request-1/quays', asking('light', quays, light, async function* () {
      const posted = yield call('post', { text: 'Which colour has our paper?', wants: 'answer', about: 'harbour' })
      expect(posted).toContain('"request-1", who is at work on that, has your question')
      yield* waitsUntil(/It is written nowhere\./, posted)
      yield* handing('The quays.')
    }))
    cast.play('request-1/light', asking('quays', light, quays, async function* () { yield* handing('The lighthouse.') }))
    cast.play(/^answer: post \d$/, async function* (first) {
      yield call('structured_output', { answer: first.includes('Which colour') ? 'It is written nowhere.' : 'It is 1 to 500.' })
    })
    await run.line('Draw the quays. Draw the lighthouse.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    index.open()
    await over
    const heard = run.told('request-1').join('\n')
    expect(heard).toMatch(/"request-1\/quays" asks \(post \d, about "harbour"\):\n\nWhich colour has our paper\?/)
  })

  it('that asks something is looked up when the user stops whoever has it, and not because somebody else is done', async () => {
    const asked = gate()
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* worksUntil(/asks \(post 1/)
        asked.open()
        yield* workUntilOpen(gate())
      },
    })
    const seen: string[] = []
    cast.play('request-1', posting({ text: 'How wide is a page?', wants: 'answer', about: 'index' }, /answers your/, seen))
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'A question.', answer: 'It has nine pages.' }) })
    cast.play('answer: post 1', async function* () { yield call('structured_output', { answer: 'It is written nowhere.' }) })
    await run.line('Draw the harbour.')
    await until(() => asked.isOpen(), 'the question is with the index')
    await run.line('How long is it?')
    await until(async () => (await run.read('plan/PAGE.md')).includes('It has nine pages.'), 'request 2 is answered')
    expect(run.told('answer: post 1')).toEqual([])
    expect(await run.line('/stop index')).toBe('Stopped: index.')
    await over
    expect(seen[1]).toContain('It is written nowhere.')
  })

  it('that asks for a thing is turned down when it is the writer\'s own task or would take one more team than may be opened', async () => {
    const seen: string[] = []
    const { run, cast, index, over } = await started({ teams: { perRequest: 0, firstTask: 0 } }, {
      index: (made, end) => async function* () {
        await until(async () => made.has('parts/INDEX.md') && (await made.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
        seen.push(yield call('post', { text: ' the  index', wants: 'thing' }))
        seen.push(yield call('post', { text: 'A list of the ships.', wants: 'thing' }))
        const names = 'Names on every map. I looked at:\n- the old map\n- the new map'
        const asked = yield call('post', { text: names, wants: 'thing', about: 'maps' })
        seen.push(asked)
        yield* worksUntil(/What you asked for is there/, asked)
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', async function* (first) {
      // What its writer looked at is no list of what it needs.
      expect(first).toContain('# Expected results\n\n1. Names on every map. I looked at:\n   - the old map\n   - the new map')
      expect(first).not.toContain('\n2. ')
      yield* handing('Maps with names.')
    })
    await until(async () => (await run.read('parts/INDEX.md')).includes('Maps with names.'), 'the names are in')
    index.open()
    await over
    expect(seen[0]).toContain('That is your own task, and it is with you.')
    expect(seen[1]).toContain('Nobody more can be put to work on this now.')
    expect(seen[2]).toContain('Post 1 is request 1, about "maps".')
  })

  it('about the thing its writer works on is looked up, and cannot answer a post that is not there', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const unknown = yield call('post', { text: 'Yes.', wants: 'nothing', answers: 9 })
      expect(unknown).toContain('There is no post 9. The list is `plan/posts/LIST.md`.')
      expect(yield call('post', { text: ' ', wants: 'nothing' })).toContain('`text` is empty')
      const asked = yield call('post', { text: 'Who drew the harbour before?', wants: 'answer', about: 'harbour' })
      expect(asked).toContain('somebody looks it up')
      yield* worksUntil(/answers your/, asked)
      yield* handing('The harbour.')
    })
    cast.play('answer: post 1', async function* () { yield call('structured_output', { answer: 'Nobody.' }) })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    index.open()
    await over
  })

  it('that asked for a thing stands on the page when it could not be had and whoever asked is done', async () => {
    const asked = gate()
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' })
      yield* handing('The harbour, without the coast.')
    })
    cast.play('request-2', async function* () {
      yield* workUntilOpen(asked)
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'The coast is not measured.' })
    })
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    asked.open()
    await until(async () => (await run.read('plan/PAGE.md')).includes('The coast is not measured.'), 'the page says so')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md'))
      .toContain('Something an agent asked for (request 2, A map of the coast, north up.) could not be done')
  })
})

/**
 * The board over these places alone: what each of them is told, which posts a fresh agent looks up, and which posts wait for
 * the user each time the page is written. The fresh agent never ends unless a test says how it does.
 */
async function boardOver(seats: readonly Seat[], ended?: Partial<SubagentResult>) {
  const role = { agentPreset: 'any' }
  const ctx = new Context()
  const told: string[] = []
  const lookedUp: string[] = []
  const waiting: number[][] = []
  const failing = new Map<string, Failures>()
  const { book } = await openPostBook(join(tmpdir(), 'planned-teams-no-plan'), { now: () => new Date(), write: () => undefined })
  const current = {
    plan: { project: '', teams: [], notes: [], whole: undefined }, folder: '/run', requests: [], posts: book,
    over: new AbortController().signal,
  } as Partial<Run> as Run
  const state = {
    ctx, settings: resolve({ planner: role, manager: role, worker: role, judge: role }), onSettled: [],
    seats: new Map(seats.map(seat => [seat.id, seat] as const)),
    tell: (seat, text) => { told.push(`${seat.name}: ${text.split('\n')[0]}`) },
    outages: { of: id => failing.get(id) } as Partial<State['outages']> as State['outages'],
  } as Partial<State> as State
  const starts = {
    once: (_current, agent) => {
      lookedUp.push(agent.label)
      return ended === undefined ? new Promise(() => undefined) : Promise.resolve(ended as SubagentResult)
    },
  } as Partial<Starts> as Starts
  const board = createBoard(state, starts, () => Promise.resolve(1), () => { waiting.push(book.open('user').map(post => post.number)) })
  return {
    told, lookedUp, waiting, failing, book,
    post: (seat: Seat, args: Partial<PostArguments>) => board.post(current, seat, { text: 'How wide?', wants: 'answer', ...args }),
    userAnswers: (number: number) => {
      const asked = book.get(number)
      return asked !== undefined && board.userAnswers(current, asked, 'Red.')
    },
    turnEnds: (seat: Seat): void => { ctx.emit('agent/status', { agent: { id: seat.id }, status: 'idle' } as never) },
    isDone: (seat: Seat): void => {
      seat.state = 'accepted'
      for (const hear of state.onSettled) hear(seat)
    },
  }
}

describe('a question of an agent', () => {
  it('is never put to itself, nor to an agent that has not begun, which gets everything with its first message', async () => {
    const maps = seatOf('maps-01', { role: 'manager' })
    const [streets, rivers] = [seatOf('streets', { giver: maps, state: 'working' }), seatOf('rivers', { giver: maps })]
    const { post, told, lookedUp } = await boardOver([maps, streets, rivers])
    for (const about of ['maps-01/streets', 'maps-01/rivers', 'maps']) await post(streets, { about })
    // Its own question once more, with a question for an answer.
    await post(streets, { answers: 1 })
    expect(told).toEqual([])
    expect(lookedUp).toEqual(['answer: post 1', 'answer: post 2', 'answer: post 3', 'answer: post 4'])
  })

  it('about a path is put to whoever is at work in that folder, also when the plan names no folder for their team', async () => {
    const streets = seatOf('streets', { state: 'working' })
    const harbour = seatOf('harbour-01', { role: 'manager', state: 'working', team: 'harbour', folder: 'work/harbour' })
    const { book, post, told, lookedUp } = await boardOver([streets, harbour])
    const paths = ['/run/work/harbour/quay.txt', './work/harbour', 'work/harbours']
    for (const about of paths) await post(streets, { about, text: 'How wide?\n' })
    // What lies in the folder of a team is about that team, and the path stays with the words.
    expect([1, 2, 3].map(number => book.get(number)?.text))
      .toEqual([...paths.slice(0, 2).map(path => `How wide?\n\nThis is about \`${path}\`.`), 'How wide?'])
    expect(told).toEqual([1, 2].map(number => `harbour-01: "streets" asks (post ${number}, about "harbour"):`))
    expect(lookedUp).toEqual(['answer: post 3'])
  })

  it('is looked up when the turn of whoever has it ends, not while something is on its way to them or no model answers', async () => {
    const [streets, rivers] = [seatOf('streets', { state: 'working' }), seatOf('rivers', { state: 'working' })]
    const { post, turnEnds, failing, told, lookedUp } = await boardOver([streets, rivers])
    await post(streets, { about: 'rivers' })
    expect(told).toEqual(['rivers: "streets" asks (post 1, about "maps"):'])
    rivers.coming = 1
    turnEnds(rivers)
    rivers.coming = 0
    failing.set(rivers.id, { times: 1, message: '503', canPass: true })
    turnEnds(rivers)
    turnEnds(streets)
    expect(lookedUp).toEqual([])
    failing.clear()
    turnEnds(rivers)
    turnEnds(rivers)
    expect(lookedUp).toEqual(['answer: post 1'])
  })

  it('is looked up when whoever has it is done, who waits for no answer any more', async () => {
    const [streets, rivers] = [seatOf('streets', { state: 'working' }), seatOf('rivers', { state: 'working' })]
    const { post, isDone, lookedUp } = await boardOver([streets, rivers])
    await post(streets, { about: 'rivers' })
    await post(rivers, { about: 'streets' })
    isDone(rivers)
    expect(lookedUp).toEqual(['answer: post 1'])
    expect([...rivers.awaits]).toEqual([])
    expect([...streets.awaits]).toEqual(['post 1'])
  })

  it('comes back with the words of the agent that looked, or as one that nobody could look up when it gave none', async () => {
    const answers = [['3 m wide.\n', '3 m wide.'], [' \n', 'Nobody could look this up: the agent ended (completed) without an answer.']]
    for (const [answer, said] of answers) {
      const streets = seatOf('streets', { state: 'working' })
      const { book, post, told } = await boardOver([streets], { structured: { answer }, stopReason: 'completed' })
      await post(streets, {})
      await until(() => told.length > 0, 'the answer came')
      expect(told).toEqual(['streets: "answer-1" answers your post 1 (How wide?):'])
      expect(book.get(2)?.text).toBe(said)
    }
  })

  it('is waited for until its first answer, which is not told to an agent that found it itself or asks something back', async () => {
    const [streets, rivers] = [seatOf('streets', { state: 'working' }), seatOf('rivers', { state: 'working' })]
    const { post, turnEnds, told, lookedUp } = await boardOver([streets, rivers])
    await post(streets, { about: 'rivers' })
    await post(streets, { about: 'rivers' })
    expect([...streets.awaits]).toEqual(['post 1', 'post 2'])
    await post(streets, { text: 'It is 3 m.', wants: 'nothing', answers: 1 })
    expect([...streets.awaits]).toEqual(['post 2'])
    await post(rivers, { text: 'Where?', answers: 2 })
    expect([...streets.awaits]).toEqual([])
    expect(told.slice(2)).toEqual(['streets: "rivers" asks (post 4):'])
    turnEnds(rivers)
    expect(lookedUp).toEqual([])
  })

  it('is answered by the user for as long as it or somebody in its place can go on with it', async () => {
    const maps = seatOf('maps-01', { role: 'manager', state: 'working' })
    const streets = seatOf('streets', { giver: maps, state: 'stopped' })
    const { book, post, userAnswers, told, waiting } = await boardOver([maps, streets])
    for (let count = 0; count < 3; count += 1) await post(streets, { wants: 'user' })
    // One of a run before this one, whose writer nobody knows any more.
    book.add({ by: 'maps-01/roads', team: 'maps', about: undefined, text: 'How long?', wants: 'user', answers: undefined })
    expect(userAnswers(4)).toBe(false)
    expect(userAnswers(1)).toBe(true)
    expect(waiting).toEqual([[1], [1, 2], [1, 2, 3], [1, 2, 3], [2, 3]])
    expect(told).toEqual(['maps-01/streets: The user answers your post 1 (How wide?):'])
    // Another manager gets the task, and gives it out anew.
    maps.state = 'stopped'
    expect(userAnswers(2)).toBe(false)
    streets.state = 'accepted'
    expect(userAnswers(3)).toBe(false)
    expect(told).toHaveLength(1)
  })
})
