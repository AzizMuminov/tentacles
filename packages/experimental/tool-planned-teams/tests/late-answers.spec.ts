/** Who gets what an agent asked for when somebody else has its task by the time it comes, and where it is said to be. */

import { afterEach, describe, expect, it } from 'vitest'

import { call, gate, handing, say, started, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Act, Colony, Gate, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const heard = (run: Colony, who: string): string => run.told(who).join('\n')
/** Everybody who was told anything. */
const names = (run: Colony): string[] => [...new Set(run.cast.heard.map(one => one.who))]
const piece = (name: string) => ({ name, what: `The ${name}.`, answers: [1], inside: [`the ${name}`] })
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
async function* waits(): AsyncGenerator<Act, never, string> { while (true) yield say('I wait.') }

/** The part of a manager that gives its task out as two pieces once the gate opens, and waits. */
const givesOut = (ready: Gate): Part => async function* () {
  yield* workUntilOpen(ready)
  yield call('divide', { found: 'Nothing.', finished: 'The index.', joins: 'side by side', pieces: [piece('names'), piece('pages')] })
  yield* waits()
}

/** The part of a piece that asks for something, and is found to be several pieces of work once the gate opens. */
const asksAndLeaves = (left: Gate, post: object): Part => async function* () {
  yield call('post', post)
  yield* workUntilOpen(left)
  yield call('handover', { account: 'I began.', where: 'work/index', several: ['the people', 'the streets'] })
}

describe('what an agent asked for before a team took its task over', { timeout: TIME }, () => {
  it('is told to that team when it is there', async () => {
    const [ready, coast, left] = [gate(), gate(), gate()]
    const { run, cast, over } = await started({}, { index: () => givesOut(ready) })
    cast.play('index-01/names', asksAndLeaves(left, { text: 'A map of the coast with every name on it.', wants: 'thing', about: 'maps' }))
    cast.play(/^index-01\//, goesOn)
    cast.play('request-1', async function* () {
      yield* workUntilOpen(coast)
      yield* handing('The coast, with every name.')
    })
    ready.open()
    await until(() => run.told('request-1').length > 0, 'the coast is being made')
    left.open()
    await until(() => run.told('index-01/names-2').length > 0, 'a team has the names')
    coast.open()
    await until(() => heard(run, 'index-01/names-2').includes('The coast, with every name.'), 'the team hears of the coast')
    expect(heard(run, 'index-01/names-2')).toContain('It is there now, in `parts/maps/current/`. Its maker says:\n\nThe coast, with every name.\n\nPut it in where it belongs.')
    await run.line('/stop index')
    await over
  })

  it('is told to that team when the user answers', async () => {
    const [ready, left] = [gate(), gate()]
    const { run, cast, over } = await started({}, { index: () => givesOut(ready) })
    cast.play('index-01/names', asksAndLeaves(left, { text: 'In which colour are the names to be?', wants: 'user' }))
    cast.play(/^index-01\//, goesOn)
    ready.open()
    await until(async () => (await run.read('plan/PAGE.md')).includes('In which colour'), 'the question is on the page')
    left.open()
    await until(() => run.told('index-01/names-2').length > 0, 'a team has the names')
    expect(await run.line('/answer 1 In red.')).toBe('Your answer to post 1 is with index-01/names-2, who has that work now.')
    await until(() => heard(run, 'index-01/names-2').includes('In red.'), 'the team hears the answer')
    expect(names(run).filter(name => name.startsWith('request-'))).toEqual([])
    await run.line('/stop index')
    await over
  })
})

describe('what an agent asked for and a piece of another task made', { timeout: TIME }, () => {
  it('is said to be in the folder that piece worked in, because no version has it yet', async () => {
    const [ready, sea] = [gate(), gate()]
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(ready)
        yield call('post', { text: 'A map of the sea.', wants: 'thing' })
        yield* goesOn('', [])
      },
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'The harbour.' })
      yield call('divide', { found: 'Nothing.', finished: 'The harbour.', joins: 'side by side', pieces: [piece('sea'), piece('quay')] })
      yield* waits()
    })
    cast.play('request-1/sea', async function* () {
      yield* workUntilOpen(sea)
      await run.write({ 'work/maps/sea.txt': 'sea\n' })
      yield* handing('The sea is in sea.txt.')
    })
    cast.play('request-1/quay', goesOn)
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1/sea', understood: 'The sea is made there.' }) })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-1/sea').length > 0, 'the sea is at work')
    ready.open()
    await until(() => heard(run, 'request-1/sea').includes('(request 2)'), 'the sea has the need')
    sea.open()
    await until(() => heard(run, 'index-01').includes('What you asked for is there'), 'the index is told')
    const dir = /What you asked for is there[^`]*`([^`]+)`/.exec(heard(run, 'index-01'))?.[1] ?? ''
    expect(dir).toBe('work/maps/')
    expect(run.has(`${dir}sea.txt`)).toBe(true)
    expect(run.has('parts/maps/current/sea.txt')).toBe(false)
    await run.line('/stop index')
    await run.line('/stop maps')
    await over
  })
})
