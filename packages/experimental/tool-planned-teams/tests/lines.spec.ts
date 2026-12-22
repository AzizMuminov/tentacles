import { chmod, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { workCopy } from '../src/copies.ts'
import { storeRequest } from '../src/requests.ts'
import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, LONG_PLAN, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

// The functions stay as they are; a test holds single calls of them or lets these fail.
vi.mock('../src/copies.ts', { spy: true })
vi.mock('../src/requests.ts', { spy: true })

afterEach(takeDown, TIME)

/** Settles once the page for the user has a text, which can take all the time a test has when many agents work on it. */
const onPage = (run: Colony, text: string): Promise<void> =>
  until(async () => (await run.read('plan/PAGE.md')).includes(text), `the page says: ${text}`, TIME)

/** The part of an agent that works on until its work is ended. */
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }

/**
 * The steps of an agent that works on until it is told something. Gives back what it was told then. The fixture's own
 * gives up after a number of steps, and on a busy machine the others need more than those.
 */
async function* workUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  let heard = ''
  while (!told.test(heard)) heard = yield call('look')
  return heard
}

/** The steps of an agent whose turn is over until it is told something. Gives back what it was told then. */
async function* waitFor(told: RegExp, heard = ''): AsyncGenerator<Act, string, string> {
  let last = heard
  while (!told.test(last)) last = yield say('I wait.')
  return last
}

describe('a line of the user', { timeout: TIME }, () => {
  it('opens a team with a folder of its own inside the team whose thing it is a part of, which then takes the part in', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* (first, tools) {
      expect(tools).toContain('take_on')
      expect(first).toContain('Build a map of the harbour.')
      const taken = yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour with its lighthouse.' })
      expect(taken).toContain('You work in `work/maps-harbour/`, which began as a copy of `parts/maps/1/`.')
      expect(await run.read('work/maps-harbour/maps.txt')).toBe('maps\n')
      yield call('divide', {
        found: 'The maps of the streets and the rivers.',
        finished: 'A map of the harbour.',
        pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [2], inside: ['the lighthouse'] },
        ],
        joins: 'both lie in the folder',
      })
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', handOver('The quays.', () => run.write({ 'work/maps-harbour/maps.txt': 'maps\nquays\n' })))
    cast.play('request-1/light', handOver('The lighthouse.', () => run.write({ 'work/maps-harbour/light.txt': 'light\n' })))
    cast.play('request-2', async function* (first) {
      expect(first).toContain('"maps/harbour": version 1 at `parts/maps/harbour/current/`')
      expect(first).toContain('- Request 1, ')
      expect(first).toContain('Build a map of the harbour. It has to show the lighthouse.')
      await run.write({ 'work/maps/maps.txt': 'maps\nquays\n', 'work/maps/light.txt': 'light\n' })
      yield* handing('The maps with the harbour.')
    })

    expect(await run.line('/new-team Build a map of the harbour. It has to show the lighthouse.')).toBe('Request 1 is taken up.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('version 2'), 'the maps have the harbour', TIME)
    index.open()
    await over

    expect(await run.read('plan/PAGE.md')).toContain('- **Request 1**')
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nlight\nmaps\nquays\n')
  })

  it('brings words that hold for all work into the rules file and to everybody at work', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { understood: 'All maps are drawn in blue from now on.', holds: [1] })
    })
    expect(await run.line('Everything is drawn in blue from now on.')).toBe('Request 1 is taken up.')
    await until(async () => run.has('CONTEXT.md') && (await run.read('CONTEXT.md')).includes('blue'), 'the rule stands in the file')
    index.open()
    await over
    expect(run.told('index-01').join('\n')).toContain('Everything is drawn in blue from now on.')
    expect(await run.read('plan/PAGE.md')).toContain('Holds for all work')
  })

  it('answers words that only ask something', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { understood: 'A question about where things stand.', answer: 'The maps are done, the index is at work.' })
    })
    await run.line('How far are you?')
    await until(async () => (await run.read('plan/PAGE.md')).includes('The maps are done, the index is at work.'), 'the answer is on the page')
    index.open()
    await over
  })

  it('goes along with an agent that is at work on just that', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* (first) {
      expect(first).toContain('index-01 is at work')
      yield call('take_on', { understood: 'The index is to be in two columns.', with: 'index-01' })
    })
    await run.line('Put the index in two columns.')
    await until(async () => (await run.read('plan/requests/1/STANDING.json').catch(() => '')).includes('given-on') || (await run.read('plan/PAGE.md')).includes('index-01'), 'the words are with index-01')
    index.open()
    await over
    expect(run.told('index-01').join('\n')).toContain('Put the index in two columns.')
    expect(run.told('judge: index-01').join('\n')).toContain('2. Put the index in two columns.')
    expect(await run.read('plan/PAGE.md')).toContain('Done')
  })

  it('takes the place of earlier words', async () => {
    const { run, cast, index, over } = await started()
    const north = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'North is up and streets are black.' })
      yield* workUntilOpen(north)
      yield* handing('The maps with black streets.')
      yield* handing('The maps with black streets, from version 2.')
    })
    cast.play('request-2', async function* (first) {
      expect(first).toContain('1.1 “Put north at the top of the maps.”')
      yield call('take_on', { thing: 'maps', understood: 'South is up.', replaced: ['1.1'] })
      yield* handing('The maps, south up.')
    })
    await run.line('Put north at the top of the maps. Draw the streets black.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    await run.line('No, put south at the top.')
    const done = async (): Promise<number> => ((await run.read('plan/PAGE.md')).match(/- Done/g) ?? []).length
    await until(async () => await done() === 1, 'request 2 is done')
    north.open()
    await until(async () => await done() === 2, 'both are done')
    index.open()
    await over
    expect(run.told('request-1').join('\n')).toContain('No, put south at the top.')
    expect(run.told('request-1').join('\n')).toContain('version 2 of the same part went in since you began')
    expect(run.told('judge: request-1').join('\n')).toMatch(/# Expected results\n\n1\. Draw the streets black\.\n\n/)
  })

  it('ends the work on a team, a request or an agent', async () => {
    const { run, cast, over } = await started()
    const never = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A map.', joins: 'side by side', pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [2], inside: ['the lighthouse'] },
        ],
      })
    })
    const waits: Part = async function* () { yield* workUntilOpen(never) }
    cast.play('request-1/quays', waits)
    cast.play('request-1/light', waits)
    await run.line('/new-team Draw the harbour. Show the lighthouse.')
    await until(() => run.told('request-1/light').length > 0 && run.told('request-1/quays').length > 0, 'both pieces are at work')
    expect(await run.line('/stop nobody')).toContain('nothing was stopped')
    expect(await run.line('/stop request-1/light')).toBe('Stopped: request-1/light.')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    expect(await run.line('/stop index')).toBe('Stopped: index.')
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('the user stopped it')
    expect(await run.read('plan/PAGE.md')).toContain('You stopped it')
  })

  it('ends the work on a team with everything given out in it and in the teams inside it', async () => {
    const { run, cast, index, over } = await started()
    const never = gate()
    const waits: Part = async function* () { yield* workUntilOpen(never) }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'A map of the town at night.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A map.', joins: 'lights', pieces: [
          { name: 'streets', what: 'The streets at night.', answers: [1], inside: ['the old town', 'the new town'] },
          { name: 'lights', what: 'The lights.', answers: [1], inside: ['the lights'], waits: ['streets'] },
        ],
      })
    })
    cast.play('request-1/streets', async function* () {
      yield call('divide', { found: 'Nothing.', finished: 'Streets.', pieces: [{ name: 'old', what: 'The old town.', answers: [1], inside: ['the old town'] }] })
    })
    cast.play('request-1/streets/old', waits)
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps/harbour', understood: 'A map of the harbour.' })
      yield* workUntilOpen(never)
    })
    await run.line('/new-team Draw the town at night.')
    await until(() => run.told('request-1/streets/old').length > 0, 'the old town is being drawn')
    await run.line('/new-team Draw the harbour.')
    await until(() => run.has('work/maps-harbour'), 'the harbour has its folder')
    expect(await run.line('/stop maps')).toBe('Stopped: maps, maps/harbour.')
    const drawn = run.told('request-1/streets/old').length
    index.open()
    await over
    expect(run.told('request-1/streets/old').length - drawn).toBeLessThan(3)
    expect(run.told('request-1/lights')).toEqual([])
    const page = await run.read('plan/PAGE.md')
    expect(page.match(/You stopped it/g)).toHaveLength(2)
    expect(page).not.toContain('is at work')
  })

  it('that asks for a team is looked at once more when the answer would be one agent', async () => {
    const { run, cast, index, over } = await started()
    const piece = { name: 'harbour', what: 'The map of the harbour.', answers: [1], inside: ['the harbour'] }
    const one = { found: 'Nothing.', finished: 'A map.', pieces: [piece] }
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'A map of the harbour.' })
      expect(yield call('divide', one)).toContain('you were asked for a team')
      expect(yield call('divide', one)).toContain('- "request-1/harbour": one worker')
      yield* handing('The harbour.')
    })
    cast.play('request-1/harbour', handOver('The harbour.'))
    await run.line('/new-team Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is drawn')
    index.open()
    await over
    expect(run.told('request-1/harbour').length).toBeGreaterThan(0)
  })

  it('that asks for a team is looked at once more when somebody at work would take it along', async () => {
    const { run, cast, index, over } = await started()
    const along = { with: 'index-01', understood: 'The index names the harbour.' }
    cast.play('request-1', async function* () {
      expect(yield call('take_on', along)).toContain('you were asked for a team of its own')
      yield call('take_on', along)
    })
    await run.line('/new-team Put the harbour into the index.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('index-01 takes it along'), 'it is taken along')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('- Done')
  })

  it('about a part of a thing somebody is at work on: the part is taken in by somebody else, and they bring their work onto that', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* workUntil(/Team "maps\/harbour" has a new accepted version[^]*by somebody else/)
      await until(async () => (await run.read('parts/INDEX.md')).includes('version 2'), 'the harbour is in the maps')
      await run.write({ 'work/maps/maps.txt': 'maps, blue\n' })
      expect(yield* handing('Blue rivers.')).toContain('version 2 of the same part went in since you began')
      await run.write({ 'work/maps/harbour.txt': await run.read('parts/maps/2/harbour.txt') })
      yield* handing('Blue rivers, with the harbour.')
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
      await run.write({ 'work/maps-harbour/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    cast.play('request-3', async function* (first) {
      expect(first).toContain('Team "maps/harbour" has a new accepted version of what it makes, in `parts/maps/harbour/current/`. Its maker says: The harbour.')
      expect(first).toContain('Its folder began as a copy of `parts/maps/1/`')
      await until(async () => (await run.read('plan/PAGE.md')).includes('Done, and being put into the part of maps'), 'the page says so')
      await run.write({ 'work/maps-r3/harbour.txt': 'harbour\n' })
      yield* handing('The maps with the harbour.')
    })
    await run.line('Draw the rivers in blue.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    await run.line('/new-team Draw the harbour.')
    await until(async () => ((await run.read('plan/PAGE.md')).match(/- Done\n/g) ?? []).length === 2, 'both are done')
    index.open()
    await over
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nharbour\nmaps, blue\n')
  })

  it('about a part of the thing a goal of the plan is at work on: that goal takes the part in, even when a judge has it already', async () => {
    const looking = gate()
    const { run, cast, over } = await started({}, {
      index: made => async function* () {
        await until(() => made.told('request-1').length > 1, 'the names are being written')
        let told = yield* handing('The index.')
        while (!told.includes('the task has changed since. The result is in the whole as version 1.')) told += yield say('I wait.')
        expect(told).toContain('The expected results of your task are now:\n1. There is an index.\n2. The part of team "index" shows')
        expect(told).toContain('This has come up too (request 2)')
        expect(told).not.toContain('Its folder began')
        await made.write({ 'work/index/names.txt': 'names\n' })
        yield* handing('The index with the names.')
      },
    })
    cast.play('judge: index-01', async function* (first, tools) {
      looking.open()
      await until(() => run.has('plan/requests/0002/STANDING.json'), 'the names are given along')
      yield* judge()(first, tools)
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'names', within: 'index', understood: 'A list of names.' })
      yield* workUntilOpen(looking)
      await run.write({ 'work/index-names/names.txt': 'names\n' })
      yield* handing('The names.')
    })
    await run.line('/new-team Write a list of the names.')
    await over
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nnames\nmaps\n')
    expect(run.told('request-2')).toEqual([])
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: reached')
  })

  it('takes what is there as it is', async () => {
    const { run, over } = await started()
    await run.write({ 'work/index/index.txt': 'half an index\n' })
    expect(await run.line('/accept index')).toContain('taken as it is')
    await over
    expect(await run.read('parts/whole/current/all.txt')).toContain('half an index')
    expect(run.told('judge: index-01')).toEqual([])
  })

  it('comes back to its manager with everything that has to be mended in how it is taken', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      const back = yield call('take_on', { understood: ' ', thing: 'Harbour!', within: 'sea', with: 'nobody', holds: [7], replaced: ['9.1'] })
      for (const problem of [
        'give only one of `thing`, `with` and `answer`', '`understood` is empty', '`holds` names 7, and the request has no such sentence',
        '`replaced` names 9.1, and no earlier request has such a sentence', '`with` names "nobody", and nobody of that name is at work',
        'there is no team "sea", so nothing can be opened inside it', 'a new one cannot be called "Harbour!"',
      ]) expect(back).toContain(problem)
      const again = yield call('take_on', { understood: 'x'.repeat(3001) })
      expect(again).toContain('name in `thing` what the words are about')
      expect(again).toContain('`understood` has 3001 characters, and 3000 is the most')
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const late = yield call('take_on', { thing: 'index', understood: 'Blue rivers.' })
      expect(late).toContain('before it has said what the request is about')
      yield* handing('Blue rivers.')
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
  })

  it('goes to another manager when the first one stops, with what judges had found, and comes back to the user after that', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 1 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
      yield say('I do not know how to go on.')
      yield say('I still do not know.')
    })
    cast.play('judge: request-1', judge({ open: [1] }))
    cast.play('request-1-2', async function* (first) {
      expect(first).toContain('"request-1" before you')
      expect(first).toContain('It is missing.')
      yield call('handover', { account: 'I looked at the paper.', where: 'nowhere', cannot: 'There is no blue paint.' })
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('There is no blue paint.'), 'the page says what stands in the way')
    index.open()
    await over
    const page = await run.read('plan/PAGE.md')
    expect(page).toContain('Request 1 could not be done: its manager says that it cannot be done as asked: There is no blue paint.')
    expect(page).toContain('Say in a new line what is to be done instead.')
  })

  it('comes back to the user when nobody can be started for it', async () => {
    const { run, index, over } = await started()
    vi.spyOn(run.ctx.subagents, 'startActivation').mockRejectedValue(new Error('no more agents today'))
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('could not be done'), 'the page says so')
    vi.restoreAllMocks()
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('nobody could be started for it: no more agents today')
  })

  it('gives a new thing a folder that nobody has', async () => {
    const { run, cast, index, over } = await started()
    await run.write({ 'work/harbour/old.txt': 'somebody else\'s\n' })
    cast.play('request-1', async function* () {
      const taken = yield call('take_on', { thing: 'harbour', understood: 'A book about the harbour.' })
      expect(taken).toContain('You work in `work/harbour-2/`')
      await run.write({ 'work/harbour-2/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    await run.line('Write about the harbour too.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is there')
    index.open()
    await over
    expect(await run.read('plan/teams/harbour/TEAM.md')).toBe('---\npart: work/harbour-2\nrequest: 1\n---\nA book about the harbour.\n')
  })

  it('can be taken again when the folder of a new thing could not be made', async () => {
    const { run, cast, index, over } = await started()
    await run.write({ 'work/index/locked/page.txt': 'index\n' })
    const locked = join(run.folder, 'work/index/locked')
    await chmod(locked, 0)
    cast.play('request-1', async function* () {
      const names = { thing: 'names', within: 'index', understood: 'A list of names.' }
      expect(yield call('take_on', names)).toMatch(/EACCES|Permission denied/)
      await chmod(locked, 0o755)
      expect(yield call('take_on', names)).toContain('You work in `work/index-names/`, which began as a copy of `work/index/`')
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'Nobody has a name.' })
    })
    await run.line('Write a list of the names.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('Nobody has a name.'), 'the request is over')
    index.open()
    await over
    expect((await run.read('plan/PAGE.md')).match(/index\/names/g)?.length).toBeGreaterThan(0)
  })

  it('has a sentence that holds for all work when its manager says so while giving out the rest', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers, and no red anywhere.' })
      yield call('divide', {
        found: 'Black rivers.', finished: 'Blue rivers.', rest: [{ number: 2, why: 'It is for everybody.', holds: true }],
        pieces: [{ name: 'rivers', what: 'The rivers.', answers: [1], inside: ['the rivers'] }],
      })
      yield* handing('Blue rivers.')
    })
    cast.play('request-1/rivers', handOver('The rivers.'))
    await run.line('Draw the rivers in blue. Use red for nothing.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    expect(await run.read('CONTEXT.md')).toContain('- Use red for nothing. [1.2]')
    expect(run.told('index-01').join('\n')).toContain('Use red for nothing.')
  })

  it('takes its words out of what was given out for them, and ends what was asked for by them alone', async () => {
    const { run, cast, index, over } = await started()
    const never = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Quays, a lighthouse and boats.' })
      let back = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'boats', rest: [{ number: 3, why: 'The boats come later.' }],
        pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [2], inside: ['the lighthouse'] },
        ],
      })
      while (!back.includes('"request-1/light" handed over')) back = yield say('I wait.')
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', async function* () { yield* workUntilOpen(never) })
    cast.play('request-1/light', async function* () {
      yield* workUntil(/no longer/)
      yield* handing('The lighthouse.')
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { answer: 'No quays, then.', understood: 'There are no quays.', replaced: ['1.1'] })
    })
    await run.line('Draw the quays. Draw the lighthouse. Draw the boats.')
    await until(() => run.told('request-1/light').length > 0 && run.told('request-1/quays').length > 0, 'both pieces are at work')
    await run.line('Leave the quays out.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is drawn')
    index.open()
    await over
    expect(await run.read('plan/results/request-1/quays.md')).toContain('Nothing it was asked for is wanted any more.')
    expect(run.told('judge: request-1').join('\n')).toMatch(/# Expected results\n\n1\. Draw the lighthouse\.\n2\. Draw the boats\.\n\n/)
  })

  it('is over when newer words replace all of it', async () => {
    const { run, cast, index, over } = await started()
    const never = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'North is up.' })
      yield* workUntilOpen(never)
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'South is up.', replaced: ['1.1'] })
      yield* handing('The maps, south up.')
    })
    await run.line('Put north at the top of the maps.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    await run.line('No, put south at the top.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'south is up')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('newer words in request 2 replaced all of it')
  })

  it('about a part of a thing: a newer version of that part goes in with the work that takes the earlier one in', async () => {
    const { run, cast, index, over } = await started()
    const second = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
      await run.write({ 'work/maps-harbour/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield* workUntil(/Team "maps\/harbour" has a new accepted version[^]*With boats\./)
      await run.write({ 'work/maps/harbour.txt': 'harbour, boats\n' })
      yield* handing('The maps with the harbour and its boats.')
    })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'maps/harbour', understood: 'Boats.' })
      yield* workUntilOpen(second)
      await run.write({ 'work/maps-harbour/harbour.txt': 'harbour, boats\n' })
      yield* handing('With boats.')
    })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-2').length > 0, 'the maps take the harbour in')
    await run.line('Draw boats in the harbour.')
    await until(() => run.told('request-3').length > 1, 'request 3 is taken on')
    second.open()
    await until(async () => (await run.read('parts/INDEX.md')).includes('version 2'), 'the maps have both')
    index.open()
    await over
    expect(run.told('request-4')).toEqual([])
    expect(await run.read('parts/whole/current/all.txt')).toContain('harbour, boats')
  })

  it('about a part of the thing a goal of the plan is at work on: that goal takes the newest version in', async () => {
    const { run, cast, index, over } = await started({}, {
      index: (made, end) => async function* () {
        expect(yield* workUntil(/Take this version in, not the one before\./)).toContain('Its maker says: Sorted names.')
        yield* workUntilOpen(end)
        await made.write({ 'work/index/names.txt': await made.read('parts/index/names/current/names.txt') })
        yield* handing('The index with sorted names.')
      },
    })
    const names = (words: string): Part => async function* () {
      yield call('take_on', { thing: 'index/names', understood: words })
      await run.write({ 'work/index-names/names.txt': `${words}\n` })
      yield* handing(words)
    }
    cast.play('request-1', names('Names.'))
    cast.play('request-3', names('Sorted names.'))
    await run.line('Write a list of the names.')
    await until(() => run.told('index-01').join('\n').includes('(request 2)'), 'the index takes the names in')
    await run.line('Sort the names.')
    await until(() => run.has('parts/index/names/2'), 'the names are sorted')
    index.open()
    await over
    expect(run.told('request-4')).toEqual([])
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nSorted names.\nmaps\n')
  })

  it('names what is taken as it is by its team, its goal, its number or its manager', async () => {
    const { run, cast, over } = await started()
    const never = gate()
    await run.write({ 'work/index/index.txt': 'half an index\n' })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      await run.write({ 'work/maps/maps.txt': 'maps, half blue\n' })
      yield* workUntilOpen(never)
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('work/maps/maps.txt')).includes('blue'), 'request 1 is at work')
    expect(await run.line('/accept rivers')).toContain('nothing was accepted: nobody is at work on a team, goal or request called "rivers"')
    expect(await run.line('/accept request 1')).toContain('What request-1 has now is taken as it is.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'request 1 is done')
    expect(await run.line('/accept index/01')).toContain('What index-01 has now is taken as it is.')
    await over
    expect(await run.read('parts/whole/current/all.txt')).toContain('maps, half blue')
  })
})

describe('a request that the user stops', { timeout: TIME }, () => {
  it('is reported as not coming to everybody who waits for it, whether it was stopped itself or with its team', async () => {
    const { run, over } = await started({}, {
      index: ({ cast }) => {
        cast.play('index-01/names', async function* () {
          yield call('post', { text: 'A list of the streets.', wants: 'thing', about: 'maps' })
          yield say('I wait for the list.')
          yield* handing('The names, without the streets.')
        })
        cast.play(/^request-[12]$/, goesOn)
        return async function* () {
          yield call('post', { text: 'A map of the coast, north up.', wants: 'thing', about: 'maps' })
          yield call('divide', {
            found: 'Nothing.', finished: 'An index.', pieces: [{ name: 'names', what: 'The names.', answers: [1], inside: ['the names'] }],
          })
          yield say('I wait.')
        }
      },
    })
    await until(() => run.told('index-01/names').length > 1, 'both have asked for something')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    await until(() => run.told('request-2').length > 0, 'what request 1 had taken along has a manager of its own')
    expect(await run.line('/stop maps')).toBe('Stopped: maps.')
    await over
    const notComing = 'What you asked for is not coming'
    const why = 'The reason: the user stopped it. Go on without it'
    expect(run.told('index-01').join('\n'))
      .toContain(`${notComing} (request 1: A map of the coast, north up.) ${why}. What cannot be reached because of that goes into \`rest\` of divide`)
    expect(run.told('index-01/names').join('\n'))
      .toContain(`${notComing} (request 2: A list of the streets.) ${why}, and say when you hand over what is missing because of that.`)
  })

  it('is not begun when that happens while its folder is being made', async () => {
    const copying = gate()
    const stopped = gate()
    const asks = gate()
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(asks)
        yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
        yield say('I wait for the coast.')
        yield* handing('The index, without the coast.')
      },
    })
    // Somebody is at work in the folder of the maps, so the next request about them gets a copy.
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* goesOn('', [])
    })
    await run.line('Draw the rivers in blue.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    const actual = await vi.importActual<typeof import('../src/copies.ts')>('../src/copies.ts')
    vi.mocked(workCopy).mockImplementationOnce(async (from, to) => {
      copying.open()
      await until(() => stopped.isOpen(), 'the maps are stopped')
      await actual.workCopy(from, to)
    })
    asks.open()
    await until(() => copying.isOpen(), 'the folder of request 2 is being made')
    expect(await run.line('/stop maps')).toBe('Stopped: maps.')
    stopped.open()
    await over
    expect(run.told('index-01').join('\n')).toContain('What you asked for is not coming (request 2: A map of the coast.)')
    expect(run.told('request-2')).toEqual([])
  })

  it('and that somebody took along no longer belongs to their task, which they are told once', async () => {
    const { run, cast, index, over } = await started()
    for (const [at, text] of ['Put the index in two columns.', 'There is an index.', 'Number the pages.'].entries()) {
      cast.play(`request-${at + 1}`, async function* () { yield call('take_on', { understood: 'It is about the index.', with: 'index-01' }) })
      await run.line(text)
      await until(async () => (await run.read('plan/PAGE.md')).split('index-01 takes it along').length === at + 2, `request ${at + 1} is taken along`)
    }
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    expect(await run.line('/stop 2')).toBe('Stopped: request 2.')
    cast.play('request-4', async function* () { yield call('take_on', { understood: 'No numbers.', answer: 'There will be none.', replaced: ['3.1'] }) })
    await run.line('Leave the page numbers out after all.')
    await onPage(run, 'Stopped: newer words in request 4 replaced all of it')
    index.open()
    await over
    const told = run.told('index-01').join('\n')
    const gone = (number: number, text: string): string => `Request ${number} does not belong to your task any more (the user stopped it): ${text}`
    const left = '\n\nThe expected results of your task are now:\n1. There is an index.\n2. Number the pages.\n'
    expect(told).toContain(gone(1, `Put the index in two columns.${left}`))
    // It asked for nothing that the goal of the plan does not ask for.
    expect(told).toContain(gone(2, `There is an index.${left}`))
    expect(told).toContain('This no longer holds, because the user has said something newer: Number the pages.')
    expect(told).not.toContain('Request 3 does not')
    expect(run.told('judge: index-01').join('\n')).toMatch(/# Expected results\n\n1\. There is an index\.\n\n/)
  })

  it('ends with all that its agents asked for, of other teams and of the user', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('post', { text: 'Which colour has the lighthouse?', wants: 'user' })
      yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
      yield* goesOn('', [])
    })
    cast.play('request-2', goesOn)
    await run.line('Draw the harbour.')
    await until(() => run.told('request-2').length > 0, 'the coast is being drawn')
    await onPage(run, 'Which colour has the lighthouse?')
    expect(await run.line('/stop request-1')).toBe('Stopped: request 1.')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('You stopped it')
    expect(await run.read('plan/PAGE.md')).not.toContain('Which colour has the lighthouse?')
    expect(await run.read('plan/requests/0002/STANDING.json')).toContain('"stopped"')
  })

  it('leaves nothing in the whole, although a judge had found its version good and it was going in', async () => {
    const run = await colony()
    const { cast } = run
    const judged = gate()
    const end = gate()
    const hold = join(run.folder, 'hold')
    // The test decides how long the command runs.
    const joining = `if [ -f '${hold}' ]; then touch '${run.folder}/joining'; while [ -f '${hold}' ]; do sleep 0.01; done; fi
for part in "$PARTS"/*; do cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): 1 file"; done
`
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' })
    cast.play('planner', planner)
    cast.play('book-01', handOver('The cover.', () => run.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': joining })))
    cast.play('maps-01', handOver('Both maps.', () => until(() => judged.isOpen(), 'a judge has the harbour')))
    cast.play('index-01', handOver('The index.', () => until(() => end.isOpen(), 'the harbour is dealt with')))
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      await run.write({ 'work/harbour/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    cast.play('judge: request-1', async function* (first, tools) {
      judged.open()
      await until(() => run.has('hold'), 'the maps went in while the judge looked')
      yield* judge()(first, tools)
    })
    cast.play(/^judge: /, judge())
    const over = run.begin(TASK)
    await until(() => run.has('parts/INDEX.md'), 'the cover is in')
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
    await run.write({ hold: '' })
    await until(() => run.has('joining'), 'the version of the harbour is going in')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    await rm(hold)
    await until(async () => (await run.read('plan/results/request-1.md')).includes('## Judged after its work ended'), 'the harbour is dealt with')
    expect(run.has('parts/harbour/1')).toBe(false)
    end.open()
    await over
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })
})

describe('a sentence that newer words replace', { timeout: TIME }, () => {
  it('goes out of its task and of what was given out for it, and what was left out or holds for everybody stays so', async () => {
    const { run, cast, index, over } = await started()
    const piece = (name: string, answers: number) => ({ name, what: `The ${name}.`, answers: [answers], inside: [`the ${name}`] })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const all = { why: 'It is for everybody.', holds: true }
      const told = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'both lie in the folder', pieces: [piece('quays', 3), piece('light', 4)],
        rest: [{ number: 1, why: 'There is no second ship.' }, { number: 2, ...all }, { number: 5, ...all }],
      })
      yield* waitFor(/"request-1\/quays" handed over/, told)
      // Every expected result it has left has its place: nothing has to be said about them once more.
      expect(yield call('divide', { found: 'Quays.', finished: 'A harbour.', pieces: [piece('boats', 3)] })).toContain('- "request-1/boats": one worker')
      const met = { found: 'It is there.', stands: 'met' }
      yield call('handover', { account: 'The harbour.', where: 'its folder' })
      yield call('handover', { account: 'The harbour.', where: 'its folder', check: [{ found: 'There is one.', stands: 'not met' }, met, met, met] })
    })
    cast.play('request-1/quays', async function* () {
      yield* workUntil(/no longer holds/)
      yield* handing('The quays.')
    })
    cast.play('request-1/light', goesOn)
    cast.play('request-1/boats', handOver('The boats.'))
    cast.play('judge: request-1', judge({ open: [1], nearer: true }))
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'No lighthouse.', answer: 'There will be none.', replaced: ['1.4'] }) })
    await run.line('Show both ships. Use red for nothing. Draw the quays. Draw the lighthouse. North is up.')
    await until(() => run.told('request-1/light').length > 0 && run.told('request-1/quays').length > 0, 'both pieces are at work')
    await run.line('Leave the lighthouse out.')
    await onPage(run, '- Done')
    index.open()
    await over
    expect(run.told('request-1').join('\n')).toContain('1. Show both ships.\n2. Use red for nothing.\n3. Draw the quays.\n4. North is up.\n')
    expect(run.told('judge: request-1').join('\n')).toContain('Show both ships. [nobody works on this: There is no second ship.] Use red')
    const page = await run.read('plan/PAGE.md')
    for (const said of [
      'No longer holds since request 2: “Draw the lighthouse.”', 'Holds for all work: “Use red for nothing.”', 'Holds for all work: “North is up.”',
      'Nobody works on “Show both ships.”: There is no second ship.',
    ]) expect(page).toContain(said)
  })

  it('is taken back from everybody when it held for all work, from whoever takes it along, and from what waits for the user', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'It holds from now on.', holds: [1] }) })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'It is about the index.', with: 'index-01' }) })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Red rivers.' })
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'There is no red paint.' })
    })
    cast.play('request-4', async function* () {
      yield call('take_on', { understood: 'None of the three.', answer: 'It is taken back.', replaced: ['1.1', '2.1', '3.1'] })
    })
    await run.line('Everything is drawn in blue from now on.')
    await until(() => run.told('index-01').join('\n').includes('Everything is drawn in blue from now on.'), 'the index is told what holds')
    await run.line('Put the index in two columns. Number the pages.')
    await onPage(run, 'index-01 takes it along')
    await run.line('Paint the rivers red.')
    await onPage(run, 'Request 3 could not be done')
    await run.line('Forget the blue, the columns and the red rivers.')
    await onPage(run, 'It is taken back.')
    const page = await run.read('plan/PAGE.md')
    expect(page).not.toContain('Waits for you')
    expect(page).toContain('Stopped: newer words in request 4 replaced all of it')
    expect(page).toContain('index-01 takes it along')
    index.open()
    await over
    const told = run.told('index-01').join('\n')
    const newer = (text: string): string => `, because the user has said something newer: ${text}\n\nThe newer words (request 4):\nForget the blue, the columns and the red rivers.`
    expect(told).toContain(`This no longer holds for all work${newer('Everything is drawn in blue from now on.')}`)
    expect(told).toContain(`This no longer holds${newer('Put the index in two columns.')}\n\nThe expected results of your task are now:\n1. There is an index.\n2. Number the pages.\n`)
    expect(await run.read('CONTEXT.md')).not.toContain('blue')
  })

  it('goes out of what another team was asked for, which goes on with the rest', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* waitFor(/What you asked for is there \(request 2: The coast\.\)/, yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', pieces: [{ name: 'coast', what: 'The coast.', answers: [1, 2], of: 'maps', inside: ['the coast'] }],
      }))
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      expect(yield* workUntil(/no longer holds/)).toContain('The expected results of your task are now:\n1. Draw the bridges.')
      yield* handing('The bridges.')
    })
    cast.play('request-3', async function* () { yield call('take_on', { understood: 'No cliffs.', answer: 'So be it.', replaced: ['1.1'] }) })
    await run.line('Draw the cliffs. Draw the bridges.')
    await until(() => run.told('request-2').length > 0, 'the maps are asked for the coast')
    await run.line('Leave the cliffs out.')
    await onPage(run, '- Done')
    index.open()
    await over
    expect(run.told('judge: request-2')[0]).toContain('# Expected results\n\n1. Draw the bridges.\n\n')
  })

  it('is not in the task of a later manager, who has nothing to do for what holds for all work', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'North, rivers and a rule.', holds: [3] })
      yield* workUntil(/no longer holds/)
      yield say('I do not know how to go on.')
    })
    cast.play('request-1-2', async function* (first) {
      expect(first).toContain('# Expected results\n\n1. Draw the rivers in blue.\n2. Use red for nothing.\n\n')
      expect(yield call('divide', {
        found: 'Nothing.', finished: 'Blue rivers.', pieces: [{ name: 'rivers', what: 'The rivers.', answers: [1], inside: ['the rivers'] }],
      })).toContain('- "request-1-2/rivers": one worker')
      yield* handing('Blue rivers.')
    })
    cast.play('request-1-2/rivers', handOver('The rivers.'))
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'South is up.', answer: 'So be it.', replaced: ['1.1'] }) })
    await run.line('Put north at the top. Draw the rivers in blue. Use red for nothing.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    await run.line('No, leave the direction as it is.')
    await onPage(run, '- Done')
    index.open()
    await over
  })
})

describe('what holds for all work', { timeout: TIME }, () => {
  it('is kept for each goal of the plan that says so, and for words that were taken along', async () => {
    const run = await colony()
    const { cast } = run
    const along = gate()
    await run.write({
      ...LONG_PLAN,
      'work/maps/maps.txt': 'maps\n',
      'work/index/index.txt': 'index\n',
      'plan/teams/maps/goals/01-maps.md': goal('The maps.', 'There is a map.', 'North is up on every page.'),
      'plan/teams/index/goals/01-index.md': goal('The index.', 'There is an index.', 'All names are in English.'),
    })
    const all = (number: number) => ({ number, why: 'It is for everybody.', holds: true })
    cast.play('planner', planner)
    cast.play('book-01', coverOf(run))
    cast.play(/^judge: /, judge())
    cast.play('maps-01', async function* () {
      yield* waitFor(/"maps-01\/map" handed over/, yield call('divide', {
        found: 'Nothing.', finished: 'A map.', pieces: [{ name: 'map', what: 'The map.', answers: [1], inside: ['the map'] }], rest: [all(2)],
      }))
      yield* handing('The maps.')
    })
    cast.play('maps-01/map', async function* () {
      yield* workUntil(/All names are in English\./)
      yield* handing('The map.')
    })
    cast.play('index-01', async function* () {
      yield* workUntilOpen(along)
      yield call('divide', {
        found: 'Nothing.', finished: 'An index.', joins: 'side by side', rest: [all(2), all(3)],
        pieces: [
          { name: 'names', what: 'The names.', answers: [1], inside: ['the names'] },
          { name: 'pages', what: 'The pages.', answers: [4, 5], inside: ['the pages'] },
        ],
      })
      yield* handing('The index.')
    })
    cast.play('index-01/names', handOver('The names.'))
    cast.play('index-01/pages', handOver('The pages.'))
    for (const number of [1, 2]) {
      cast.play(`request-${number}`, async function* () { yield call('take_on', { understood: 'It is about the index.', with: 'index-01' }) })
    }
    const over = run.begin(TASK)
    await until(() => run.told('index-01').join('\n').includes('This holds for all work from now on:'), 'the index is told what holds')
    await run.line('Every map has a frame from now on. Number the pages.')
    await until(() => run.told('index-01').join('\n').includes('Number the pages.'), 'the first words are taken along')
    await run.line('Give every page a title.')
    await until(() => run.told('index-01').join('\n').includes('Give every page a title.'), 'the second words are taken along')
    along.open()
    await over
    expect((await run.read('CONTEXT.md')).split('\n').filter(line => line.startsWith('- ')).toSorted()).toEqual([
      '- All names are in English. [0.1]', '- Every map has a frame from now on. [1.1]', '- North is up on every page. [0.1]',
    ])
    expect(run.told('maps-01/map').join('\n')).toContain('Every map has a frame from now on.')
    expect(await run.read('plan/PAGE.md')).toContain('Holds for all work: “Every map has a frame from now on.”')
  })
})

describe('a line about work that goes on', { timeout: TIME }, () => {
  it('ends the piece, the goal or the request that an agent has, and leaves words that belong to no team yet', async () => {
    const { run, cast, over } = await started({ idleNudges: 0 })
    const looking = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const told = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [1, 2], inside: ['the lighthouse'] },
        ],
      })
      expect(yield* waitFor(/The user stopped "request-1\/light"/, told)).toContain('counts as left out now: 2.')
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', handOver('The quays.'))
    cast.play('request-1/light', goesOn)
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield say('I do not know how to go on.')
    })
    cast.play('request-2-2', goesOn)
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green parks.' })
      yield call('divide', {
        found: 'Grey parks.', finished: 'Green parks.', pieces: [{ name: 'parks', what: 'The parks.', answers: [1], inside: ['the parks'] }],
      })
    })
    cast.play('request-3/parks', goesOn)
    cast.play('request-4', async function* () {
      yield* workUntilOpen(looking)
      yield call('take_on', { understood: 'A question.', answer: 'It has nine pages.' })
    })
    for (const words of ['Draw the harbour. Show the lighthouse.', 'Draw the rivers in blue.', 'Draw the parks in green.', 'How long is it?']) await run.line(words)
    await onPage(run, '1 of 2 pieces done')
    await until(() => ['request-1/light', 'request-2-2', 'request-3/parks', 'request-4', 'index-01'].every(who => run.told(who).length > 0), 'all are at work')
    expect(await run.line('/stop request-1/light')).toBe('Stopped: request-1/light.')
    await onPage(run, 'Nobody works on “Show the lighthouse.”: the user stopped the work on it')
    expect(await run.line('/stop request-2-2')).toBe('Stopped: request 2, which request-2-2 was at work on.')
    // The one piece that a task was given to has the whole of it.
    expect(await run.line('/stop request-3/parks')).toBe('Stopped: request 3, which request-3/parks was at work on.')
    expect(await run.line('/stop maps')).toBe('Stopped: maps.')
    expect(await run.line('/stop index-01')).toBe(
      'Stopped: index-01. A planner can give its goal to somebody else; `/stop index` ends the work on that team\'s thing for good.',
    )
    looking.open()
    await over
    const page = await run.read('plan/PAGE.md')
    expect(page).toContain('- Answer: It has nine pages.')
    expect(page.match(/- You stopped it/g)).toHaveLength(2)
    expect(await run.read('plan/results/STATUS.md')).toContain('the user stopped it')
  })

  it('changes nothing when that work is over, has made nothing or has not been given to anybody, and says so', async () => {
    const { run, cast, index, over } = await started()
    const looking = gate()
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'It holds from now on.', holds: [1] }) })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'It is about the index.', with: 'index-01' }) })
    cast.play('request-3', async function* () {
      yield* workUntilOpen(looking)
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    await run.line('Everything is drawn in blue from now on.')
    await onPage(run, 'Holds for all work')
    await run.line('Put the index in two columns.')
    await onPage(run, 'index-01 takes it along')
    await run.line('Draw the rivers in blue.')
    expect(await run.line('/stop 1')).toBe('nothing was stopped: request 1 is answered; what it says for all work holds until newer words take it back')
    expect(await run.line('/accept 2')).toBe('nothing was accepted: request 2 is taken along by "index-01"')
    expect(await run.line('/accept 3')).toBe('nothing was accepted: request 3 is being looked into')
    expect(await run.line('/accept index')).toBe('nothing was accepted: index-01 has made nothing yet, there is no folder `work/index/`')
    looking.open()
    await onPage(run, '- Done')
    expect(await run.line('/stop 3')).toBe('nothing was stopped: request 3 is done')
    index.open()
    await over
    expect(await run.read('CONTEXT.md')).toContain('Everything is drawn in blue from now on.')
  })

  it('gives a piece a team of its own when it only repeats the name of that piece, also when the piece is a whole task', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', pieces: [{ name: 'map', what: 'The map.', answers: [1, 2], inside: ['the map'] }],
      })
    })
    cast.play('request-1/map', goesOn)
    cast.play('request-1/map-2', async function* (first, tools) {
      expect(tools).toContain('divide')
      expect(first).toContain('was given to "request-1/map" before you')
      const told = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', pieces: [{ name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] }],
        rest: [{ number: 2, why: 'It has no lighthouse.' }],
      })
      yield* waitFor(/"request-1\/map-2\/quays" handed over/, told)
      yield* handing('The harbour.')
    })
    cast.play('request-1/map-2/quays', handOver('The quays.'))
    await run.line('Draw the harbour. Show the lighthouse.')
    await until(() => run.told('request-1/map').length > 0, 'one agent draws the map')
    expect(await run.line('/new-team request-1/map')).toBe('request-1/map has a team of its own now.')
    await onPage(run, '- Done')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('Nobody works on “Show the lighthouse.”: It has no lighthouse.')
    expect(run.has('plan/requests/0002')).toBe(false)
  })
})

describe('an answer to a question for the user', { timeout: TIME }, () => {
  it('goes to whoever has the work of an agent that has left, before or after that one begins', async () => {
    const asked = gate()
    const { run, cast, index, over } = await started({ idleNudges: 0 }, {
      index: () => async function* () {
        yield call('post', { text: 'How many\ncolumns?', wants: 'user' })
        yield* workUntilOpen(asked)
      },
    })
    cast.play('index-01-2', async function* () {
      yield* workUntilOpen(index)
      yield* handing('The index.')
    })
    await onPage(run, 'index-01 asks: How many')
    const full = vi.spyOn(run.ctx.subagents, 'capacityOf').mockReturnValue({ running: 32, limit: 32 })
    asked.open()
    await until(() => run.has('plan/results/index-01-2.md'), 'the goal is given to somebody else')
    expect(await run.line('/answer 1 Two.')).toBe('Your answer to post 1 is with index-01-2, who has that work now.')
    expect(run.told('index-01-2')).toEqual([])
    full.mockRestore()
    const heard = 'The user answers what "index-01", who had this work before you, asked in post 1 (How many columns?):\n\n'
    await until(() => run.told('index-01-2').join('\n').includes(`${heard}Two.`), 'the answer is read after the first message')
    expect(await run.line('/answer 1 No, three.')).toBe('Your answer to post 1 is with index-01-2, who has that work now.')
    await until(() => run.told('index-01-2').join('\n').includes(`${heard}No, three.`), 'the second answer is read')
    index.open()
    await over
  })

  it('is taken up as new words when whoever asked has only answered, with the question', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('post', { text: 'Do you mean the old maps?', wants: 'user' })
      yield call('take_on', { understood: 'A question.', answer: 'The old ones have no colours.' })
    })
    cast.play('request-2', async function* (first, tools) {
      expect(tools).toContain('take_on')
      expect(first).toMatch(/Yes, the old ones\.\n\nWith this the user answers what "request-1" asked in post 1\b/)
      expect(first).toContain('Do you mean the old maps?')
      yield call('take_on', { thing: 'maps', understood: 'The old maps.' })
      yield* handing('The old maps, in colour.')
    })
    await run.line('Do the maps have colours?')
    await onPage(run, 'The old ones have no colours.')
    expect(await run.line('/answer 1 Yes, the old ones.')).toBe('Whoever asked is done, so your answer is taken up as request 2.')
    await onPage(run, '- Done')
    index.open()
    await over
    expect(run.told('judge: request-2')[0]).toContain('# Expected results\n\n1. Yes, the old ones.\n')
  })
})

describe('something that an agent asks for', { timeout: TIME }, () => {
  it('without saying whose thing it is goes to a manager who says that, and to whoever puts the work together when it comes late', async () => {
    const { run, cast, index, over } = await started()
    const late = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      const told = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [2], inside: ['the lighthouse'] },
        ],
      })
      const came = yield* waitFor(/asked for something and was done before it was there/, told)
      expect(came).toContain('"request-1/quays" asked for something and was done before it was there')
      expect(came).toContain('(request 2: A list of the ships.)')
      expect(came).toContain('It is there now, in `parts/ships/current/`. Its maker says:\n\nNine ships.')
      late.open()
      yield* waitFor(/With this, nothing you had given out is at work/, came)
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', async function* () {
      expect(yield call('post', { text: 'A list of the ships.', wants: 'thing' })).toContain('Post 1 is request 2')
      yield* handing('The quays, without ships.')
    })
    cast.play('request-1/light', async function* () {
      await until(() => run.told('request-2').length > 0, 'the quays have asked for something')
      expect(yield call('post', { text: 'A lamp for the lighthouse.', wants: 'thing' })).toContain('Post 2 is request 3')
      expect(yield* workUntil(/What you asked for is there/)).toContain('(request 3: A lamp for the lighthouse.) It is in `parts/lamp/current/`.')
      yield* workUntilOpen(late)
      yield* handing('The lighthouse.')
    })
    cast.play('request-2', async function* (first, tools) {
      expect(tools).toContain('take_on')
      expect(first).toContain('A list of the ships.')
      await until(async () => (await run.read('plan/PAGE.md')).includes('1 of 2 pieces done'), 'the quays are done')
      yield call('take_on', { thing: 'ships', understood: 'A list of the ships.' })
      yield* handing('Nine ships.')
    })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'lamp', understood: 'A lamp.' })
      yield* handing('A lamp.')
    })
    await run.line('Draw the quays. Draw the lighthouse.')
    await onPage(run, '- Done')
    index.open()
    await over
  })
})

describe('a picture that came with words of the user', { timeout: TIME }, () => {
  it('is named to whoever makes a piece of it or works on the thing later, to their judges, and to whoever gets it as an answer', async () => {
    const { run, cast, index, over } = await started()
    const [quay, tower] = ['plan/requests/0001/quay.png', 'plan/posts/0001-answer/tower.png']
    cast.play('request-1', async function* (first) {
      expect(first).toContain(quay)
      yield call('take_on', { thing: 'harbour', understood: 'The harbour of the picture.' })
      const told = yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [2], inside: ['the lighthouse'] },
        ],
      })
      yield* waitFor(/With this, nothing you had given out is at work/, told)
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', handOver('The quays.'))
    cast.play('request-1/light', async function* () {
      yield call('post', { text: 'What does the lighthouse look like?', wants: 'user' })
      expect(yield* workUntil(/answers your/)).toContain(`Like this.\n\nPictures that came with it:\n- \`${tower}\``)
      yield* handing('The lighthouse.')
    })
    cast.play('request-2', async function* () {
      expect(yield call('take_on', { thing: 'harbour', understood: 'Blue water.' })).toContain(quay)
      yield* handing('Blue water.')
    })
    await run.write({ 'messages/quay.png': 'a quay', 'messages/tower.png': 'a tower' })
    await run.drop({ text: 'Draw the quays as in the picture. Show the lighthouse.', pictures: ['quay.png'] })
    await onPage(run, 'What does the lighthouse look like?')
    expect(await run.drop({ text: '/answer 1 Like this.', pictures: ['tower.png'] })).toBe('Your answer to post 1 is with whoever asked.')
    await onPage(run, '- Done')
    await run.line('Paint the water of the harbour blue.')
    await until(async () => (await run.read('plan/PAGE.md')).match(/- Done/g)?.length === 2, 'the water is blue')
    index.open()
    await over
    const without = ['request-1/quays', 'request-1/light', 'judge: request-1/quays', 'judge: request-1', 'judge: request-2']
      .filter(who => run.told(who)[0]?.includes(quay) !== true)
    expect(without).toEqual([])
    expect(await run.read(tower)).toBe('a tower')
  })
})

describe('a request that cannot be written down', { timeout: TIME }, () => {
  /** Lets every request of the program fail, or only the first; gives back the warnings of the run. */
  const noRoom = async (run: Colony, times: number): Promise<() => string> => {
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    let left = times
    vi.mocked(storeRequest).mockImplementation(async (folder, draft, pictures) => {
      if (draft.from !== 'program' || left === 0) return store(folder, draft, pictures)
      left -= 1
      throw new Error('ENOSPC: no space left on device')
    })
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    return () => warn.mock.calls.join('\n')
  }
  afterEach(() => { vi.mocked(storeRequest).mockReset() })

  it('because the program asks for a part or something late to be put in is named in the log, and the rest goes on', async () => {
    const { run, cast, index, over } = await started()
    const warned = await noRoom(run, 2)
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
      yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
      yield* handing('The harbour, without the coast.')
    })
    cast.play('request-2', async function* () {
      await onPage(run, '- Done')
      yield* handing('The coast.')
    })
    await run.line('Draw the harbour.')
    await until(() => warned().includes('nobody could be asked to put in'), 'the coast is there')
    index.open()
    await over
    expect(warned()).toContain('team maps could not be asked to take in the part of maps/harbour: ENOSPC: no space left on device')
    expect(warned()).toContain('nobody could be asked to put in what request 2 made: ENOSPC: no space left on device')
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: reached')
  })

  it('because a part does not come into the whole is asked for once more', async () => {
    const run = await colony()
    const { cast } = run
    const warned = await noRoom(run, 1)
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    const joins = (teams: string): string => `for team in ${teams}; do cat "$PARTS/$team"/*.txt >> "$WHOLE/all.txt"; echo "joined $team: 1 file"; done\n`
    cast.play('planner', planner)
    cast.play('book-01', handOver('The cover.', () => run.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': joins('book') })))
    cast.play('maps-01', handOver('Both maps.', () => until(() => run.has('parts/INDEX.md'), 'the cover is in')))
    cast.play('request-1', handOver('Every part comes in.', () => run.write({ 'work/book/join.sh': joins('book maps') })))
    cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(warned()).toContain('team book could not be asked for the part of maps: ENOSPC: no space left on device')
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
  })

  it('any more after it was taken on is made all the same, and the page says so', async () => {
    const { run, cast, index, over } = await started()
    const held = gate()
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* workUntilOpen(held)
      yield* handing('Blue rivers.')
    })
    await run.line('Draw the rivers in blue.')
    const kept = 'plan/requests/0001/STANDING.json'
    await until(async () => run.told('request-1').length > 1 && (await run.read(kept)).includes('"folder": "work/maps"'), 'request 1 is taken on')
    await rm(join(run.folder, kept))
    await mkdir(join(run.folder, kept))
    held.open()
    await onPage(run, '- Done')
    index.open()
    await over
    expect(warn.mock.calls.join('\n')).toContain('the standing of request 1 was not kept: ')
  })
})

describe('a request when the work on the plan is ended from outside', { timeout: TIME }, () => {
  it('is begun when the work goes on, also when it was still being stored, and one that was answered is not', async () => {
    const { run, cast, over } = await started()
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'A question.', answer: 'It has nine pages.' }) })
    await run.line('How long is it?')
    await onPage(run, 'It has nine pages.')
    const storing = gate()
    const ended = gate()
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    vi.mocked(storeRequest).mockImplementationOnce(async (...given) => {
      storing.open()
      await until(() => ended.isOpen(), 'the work has ended')
      return store(...given)
    })
    const said = run.line('Draw the harbour.')
    await until(() => storing.isOpen(), 'request 2 is being stored')
    run.root.cancel({ kind: 'user' })
    await over
    ended.open()
    await said
    expect(run.told('request-2')).toEqual([])
    await run.write({ 'plan/requests/0007/REQUEST.md': 'nothing that can be read' })
    await run.ctx.fiber.dispose()

    const again = await colony({ continuePlan: true }, { folder: run.folder })
    const warn = vi.spyOn(again.ctx.logger, 'warn').mockImplementation(() => undefined)
    again.cast.play('index-01-2', handOver('The index.', () => again.write({ 'work/index/index.txt': 'index\n' })))
    again.cast.play('request-2', async function* () { yield call('take_on', { understood: 'No harbour.', answer: 'The town has none.' }) })
    again.cast.play(/^judge: /, judge())
    await again.begin(TASK)
    const page = await again.read('plan/PAGE.md')
    expect(page).toContain('- Answer: The town has none.')
    expect(page).toContain('- Answer: It has nine pages.')
    expect(warn.mock.calls.join('\n')).toContain('plan/requests/0007 was left out')
  })
})
