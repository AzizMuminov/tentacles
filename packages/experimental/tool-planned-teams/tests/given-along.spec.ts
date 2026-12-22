/** Words given along to an agent at work, and what somebody hears of the pieces and things of others. */

import { afterEach, describe, expect, it } from 'vitest'

import {
  call, colony, coverOf, gate, handing, handingOnto, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Gate, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const heard = (run: Colony, who: string): string => run.told(who).join('\n')

/** What the page says of one request: its line and the points under it. */
async function entry(run: Colony, request: number): Promise<string> {
  return new RegExp(`- \\*\\*Request ${request}\\*\\*[^\\n]*\\n(?: {2}- [^\\n]*\\n)*`).exec(await page(run))?.[0] ?? ''
}

/** A piece of a division; one with two things inside becomes a team. */
const piece = (name: string, inside: readonly string[] = [name]) => ({ name, what: `The ${name}.`, answers: [1], inside })

/** The steps of a manager that gives its task out, waits until every piece is in, and hands over. */
async function* dividing(account: string, ...pieces: readonly object[]): AsyncGenerator<Act, string, string> {
  let told = yield call('divide', { found: 'Nothing.', finished: account, joins: 'side by side', pieces })
  while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
  return yield* handingOnto(account)
}

/** The part of a manager that gives its task out once the gate opens. */
const givesOut = (ready: Gate, account: string, ...pieces: readonly object[]): Part => async function* () {
  yield* workUntilOpen(ready)
  yield* dividing(account, ...pieces)
}

/** The part of an agent that works on until the gate opens, and hands over then. */
const worksUntil = (end: Gate, account: string): Part => async function* () {
  yield* workUntilOpen(end)
  yield* handing(account)
}

/** A run in which the piece `index-01/names` takes the first words of the user along; `has` opens once it has been told. */
async function taken(words: string, inside: readonly string[], names: (end: Gate, has: Gate) => Part): ReturnType<typeof started> {
  const [ready, has] = [gate(), gate()]
  const all = await started({}, { index: () => givesOut(ready, 'The index.', piece('names', inside), piece('pages')) })
  const { run, cast, index } = all
  cast.play('index-01/names', names(index, has))
  cast.play('index-01/pages', worksUntil(index, 'The numbers.'))
  cast.play('request-1', async function* () { yield call('take_on', { with: 'index-01/names', understood: 'It is about the names.' }) })
  ready.open()
  await until(() => run.told('index-01/names').length > 0, 'the names are at work')
  await run.line(words)
  await until(() => heard(run, 'index-01/names').includes('(request 1)'), 'the names have the words')
  has.open()
  return all
}

describe('words given along to an agent', { timeout: TIME }, () => {
  it.each([
    { what: 'the one whose piece it has', taker: 'index-01/names', stops: 'index-01' },
    { what: 'the request that its piece is a part of', taker: 'request-1/sea', stops: '1' },
    { what: 'the one piece that is its whole task', taker: 'request-2', stops: 'request-2/all' },
  ])('come back when they stop $what', async ({ taker, stops }) => {
    const ready = gate()
    const { run, cast, index, over } = await started({}, { index: () => givesOut(ready, 'The index.', piece('names'), piece('pages')) })
    const makes = (thing: string, ...pieces: readonly object[]): Part => async function* () {
      yield call('take_on', { thing, understood: 'It is made anew.' })
      yield* dividing('It is there.', ...pieces)
    }
    cast.play('request-1', makes('maps', piece('sea'), piece('quay')))
    cast.play('request-2', makes('names', piece('all')))
    cast.play('request-3', async function* () {
      yield call('take_on', { understood: 'It goes along.', with: taker, stops: [stops] })
      yield call('take_on', { understood: 'It came back.', answer: 'It came back.' })
    })
    cast.play(/\//, worksUntil(index, 'A piece.'))
    // Has the task after the agent that is stopped.
    cast.play('index-01-2', worksUntil(index, 'The index.'))
    ready.open()
    await run.line('Draw the harbour.')
    await until(async () => (await entry(run, 1)).includes('Team: maps'), 'the harbour is taken on')
    await run.line('Write a book of names.')
    await until(() => ['index-01/names', 'request-1/sea', 'request-2/all'].every(who => run.told(who).length > 0), 'everybody is at work')
    await run.line('Two columns, and nothing else.')
    await until(async () => (await entry(run, 3)).includes('- Answered'), 'the words are dealt with')
    index.open()
    await over
    expect(await entry(run, 3)).toContain('- Answer: It came back.\n')
  })

  it('are not reported as not coming to that agent itself, when it had asked for them', async () => {
    const ready = gate()
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        yield* workUntilOpen(ready)
        yield call('post', { text: 'A list of all names.', wants: 'thing' })
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', async function* () { yield call('take_on', { with: 'index-01', understood: 'It belongs to the index.' }) })
    ready.open()
    await until(() => heard(run, 'index-01').includes('belongs to your task from now on'), 'the index has it')
    index.open()
    await over
    expect(/What you asked for is not coming.*/.exec(heard(run, 'index-01'))?.[0]).toBeUndefined()
  })
})

describe('words given along to an agent that has a piece', { timeout: TIME }, () => {
  const names = (end: Gate): Part => worksUntil(end, 'The names.')

  it('lose a sentence that newer words replace', async () => {
    const { run, cast, index, over } = await taken('Write the names in red. Set them in two columns.', ['the names'], names)
    cast.play('request-2', async function* () {
      yield call('take_on', { with: 'index-01/names', understood: 'Green names.', replaced: ['1.1'] })
    })
    await run.line('No, write the names in green.')
    await until(() => heard(run, 'index-01/names').includes('(request 2)'), 'the names are to be green')
    index.open()
    await over
    expect(/# Expected results\n\n(?:\d.*\n)+/.exec(heard(run, 'judge: index-01/names'))?.[0])
      .toBe('# Expected results\n\n1. There is an index.\n2. Set them in two columns.\n3. No, write the names in green.\n')
  })

  it('count for the judge of that piece', async () => {
    const { run, index, over } = await taken('Write the names in red.', ['the names'], names)
    index.open()
    await over
    expect(/- Request 1, .*/.exec(heard(run, 'judge: index-01/names'))?.[0]).toMatch(/, about "index":$/)
  })

  it('hold for all work when that agent says so while it gives out the rest', async () => {
    const names = (_end: Gate, has: Gate): Part => async function* () {
      yield* workUntilOpen(has)
      const rest = [{ number: 2, why: 'It is for everybody.', holds: true }]
      const pieces = [piece('people'), piece('streets')]
      yield call('divide', { found: 'Nothing.', finished: 'The names.', joins: 'side by side', pieces, rest })
      yield* handing('The names.')
    }
    const { run, cast, index, over } = await taken('Write every name in capitals.', ['the people', 'the streets'], names)
    cast.play(/^index-01\/names\//, handOver('Some names.'))
    await until(() => heard(run, 'judge: index-01/names').length > 0, 'the names are handed over')
    index.open()
    await over
    const rules = run.has('CONTEXT.md') ? await run.read('CONTEXT.md') : 'There is no such file.'
    expect(rules).toContain('- Write every name in capitals. [1.1]')
  })

  it('are not done before the whole that piece is a part of is there', async () => {
    const written = gate()
    const { run, index, over } = await taken('Write the names in red.', ['the names'], () => worksUntil(written, 'The names.'))
    written.open()
    const record = 'plan/results/index-01/names.md'
    await until(async () => (await run.read(record)).includes('## Judge: reached'), 'the names are accepted')
    const steps = run.told('index-01/pages').length
    await until(() => run.told('index-01/pages').length > steps + 20, 'the page is written anew')
    const said = await entry(run, 1)
    index.open()
    await over
    expect(said).not.toContain('- Done')
    expect(await entry(run, 1)).toContain('- Done')
  })
})

describe('words that stop the work on a thing', { timeout: TIME }, () => {
  it('and ask for it anew do not leave it on the page as one that the user stopped', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'New maps, in blue.', stops: ['maps'] })
      yield* handing('New maps.')
    })
    await run.line('Stop what is done on the maps, and draw them anew in blue.')
    await until(async () => (await entry(run, 1)).includes('- Done'), 'the maps are made anew')
    index.open()
    await over
    expect(await page(run)).not.toContain('Its goals are not worked on any more: you stopped it')
  })

  it('do not end what newer words ask for', async () => {
    const isTaken = gate()
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield* workUntilOpen(isTaken)
      yield call('take_on', { understood: 'No more work on the maps.', stops: ['maps'] })
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue maps after all.' })
      isTaken.open()
      yield* workUntilOpen(index)
      yield* handing('Blue maps.')
    })
    await run.line('Stop the work on the maps.')
    await run.line('No, go on with the maps, and draw them in blue.')
    await until(async () => (await entry(run, 1)).includes('- Answered'), 'the first words are dealt with')
    index.open()
    await over
    expect(await entry(run, 2)).toContain('- Done\n')
  })
})

describe('a thing inside another', { timeout: TIME }, () => {
  it('is found by its name and by what it is inside, although another thing has the same name', async () => {
    const { run, cast } = await started()
    const takes = (args: object): Part => async function* () {
      yield call('take_on', args)
      yield* workUntilOpen(gate())
    }
    cast.play('request-1', takes({ thing: 'names', understood: 'A chapter on names.' }))
    cast.play('request-2', takes({ thing: 'index/names', understood: 'A list of the names.' }))
    cast.play('request-3', takes({ thing: 'names', within: 'index', understood: 'The names in the index, in red.' }))
    await run.line('Write a chapter about names.')
    await until(async () => (await entry(run, 1)).includes('Team: names'), 'the chapter is taken on')
    await run.line('Write a list of the names for the index.')
    await until(async () => (await entry(run, 2)).includes('Team: index/names'), 'the list is taken on')
    await run.line('Print the names in the index in red.')
    await until(async () => (await entry(run, 3)).includes('Team: '), 'the red names are taken on')
    expect(await entry(run, 3)).toContain('Team: index/names\n')
  })
})

describe('a piece that uses another', { timeout: TIME }, () => {
  /** The harbour in two pieces, of which the quay uses the sea. */
  const harbour = (quay: object, enough: readonly string[] = []): Part => async function* () {
    yield call('take_on', { thing: 'maps', understood: 'The harbour.' })
    const divided = { found: 'Nothing.', finished: 'The harbour.' }
    const pieces = [piece('sea'), { ...piece('quay'), uses: ['sea'], ...quay }]
    let told = yield call('divide', { ...divided, joins: 'side by side', pieces })
    if (enough.length > 0) told = yield call('divide', { ...divided, enough })
    while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
    yield* handing('The harbour.')
  }

  it('hears that the other is there also when their giver says that what it has is enough', async () => {
    const quay = gate()
    const { run, cast, index, over } = await started({ missesBeforeWayOut: 1 })
    cast.play('request-1', harbour({}, ['sea']))
    cast.play('request-1/sea', async function* () {
      yield* handing('The sea.')
      yield* workUntilOpen(gate())
    })
    cast.play('judge: request-1/sea', judge({ open: [1] }))
    cast.play('request-1/quay', async function* (first) {
      expect(first).toContain('- "request-1/sea": not ready yet. You get a message when it is.')
      yield* workUntilOpen(quay)
      yield* handing('The quay.')
    })
    await run.line('Draw the harbour.')
    const record = 'plan/results/request-1/sea.md'
    await until(async () => run.has(record) && (await run.read(record)).includes('## Work ended'), 'the sea is enough')
    const steps = run.told('request-1/quay').length
    await until(() => run.told('request-1/quay').length > steps + 20, 'a message would have come')
    quay.open()
    await until(async () => (await entry(run, 1)).includes('- Done'), 'the harbour is there')
    index.open()
    await over
    expect(run.told('request-1/quay').slice(1).join('\n')).toContain('"request-1/sea", whose result you use, is done.')
  })

  it('and has waited for it is told once that it is there', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', harbour({ waits: ['sea'] }))
    cast.play('request-1/sea', handOver('The sea is 4 m deep.'))
    cast.play('request-1/quay', async function* (first) {
      expect(first).toContain('- "request-1/sea": ready. The sea is 4 m deep.')
      for (let step = 0; step < 20; step += 1) yield call('look')
      yield* handing('The quay.')
    })
    await run.line('Draw the harbour.')
    await until(async () => (await entry(run, 1)).includes('- Done'), 'the harbour is there')
    index.open()
    await over
    const later = run.told('request-1/quay').slice(1).join('\n')
    expect(/"request-1\/sea", whose result you use, is done.*/.exec(later)?.[0]).toBeUndefined()
  })
})

describe('the page', { timeout: TIME }, () => {
  it('does not name the goal somebody works on as the next one after a planner has changed the plan', async () => {
    const run = await colony()
    const maps = gate()
    let isPut = false
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', worksUntil(maps, 'Both maps.'))
    run.cast.play('planner: goal lists ended', async function* () {
      expect(await page(run)).not.toContain('Next: The maps.')
      yield call('submit_plan')
    })
    run.cast.play(/^judge: /, judge())
    // The planner is put away once its plan is taken over.
    run.ctx.on('agent/disposed', ({ agent }) => { if (run.cast.names.get(agent.id) === 'planner: goal lists ended') isPut = true })
    const over = run.begin(TASK)
    await until(() => isPut, 'the planner is put away')
    const steps = run.told('maps-01').length
    await until(() => run.told('maps-01').length > steps + 30, 'the page is written anew')
    const after = await page(run)
    maps.open()
    await over
    expect(after).toContain('- maps-01 is at work: The maps.\n')
    expect(after).not.toContain('Next: The maps.')
  })
})

describe('the judge of a part that a worker has hired out', { timeout: TIME }, () => {
  it('is not told that others make the rest of an expected result that this part has alone', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield call('divide', { found: 'Nothing.', finished: 'Blue maps.', pieces: [piece('rivers')] })
    })
    cast.play('request-1/rivers', async function* () {
      const brooks = { name: 'brooks', task: 'The brooks.', expected: ['Every brook has its name.'], inside: ['the brooks'] }
      let told = yield call('hire', brooks)
      while (!told.includes('"request-1/rivers/brooks" handed over')) told = yield say('I wait.')
      yield* handing('The rivers.')
    })
    cast.play('request-1/rivers/brooks', handOver('The brooks.'))
    await run.line('Draw the rivers in blue.')
    await until(async () => (await entry(run, 1)).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    const others = 'An expected result can ask for more than this piece.'
    expect(heard(run, 'request-1/rivers/brooks')).not.toContain(others)
    expect(heard(run, 'judge: request-1/rivers/brooks')).toContain('# Expected results\n\n1. Every brook has its name.\n')
    expect(heard(run, 'judge: request-1/rivers/brooks')).not.toContain(others)
  })
})
