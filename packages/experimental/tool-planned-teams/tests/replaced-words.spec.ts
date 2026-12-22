/** Whose task words of the user leave when they are stopped or newer words replace them. */

import { afterEach, describe, expect, it, vi } from 'vitest'

import { storeRequest } from '../src/requests.ts'
import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

vi.mock('../src/requests.ts', { spy: true })

afterEach(async () => {
  vi.mocked(storeRequest).mockReset()
  await takeDown()
}, TIME)

const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
/** Works on until it is told something, however many steps the others need. */
async function* workUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  let heard = ''
  while (!told.test(heard)) heard = yield call('look')
  return heard
}
/** The numbered expected results in the first message of an agent. */
const asked = (run: Colony, who: string): string[] =>
  (/# Expected results\n\n((?:\d+\. .*(?:\n|$))+)/.exec(run.told(who)[0] ?? '')?.[1] ?? '').split('\n').filter(line => line.length > 0)
const piece = (name: string, answers: number[], of?: string) => ({ name, what: `The ${name}.`, answers, of, inside: [`the ${name}`] })

describe('words that are stopped or replaced', { timeout: TIME }, () => {
  it('a team that a planner has just added stays stopped when the user stops it before its first goal begins', async () => {
    const run = await colony({ missesBeforeWayOut: 1 })
    const { cast } = run
    const stopped = gate()
    const added = gate()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    cast.play('planner', planner)
    cast.play('book-01', coverOf(run))
    cast.play('maps-01', async function* () {
      yield* handing('Both maps.')
      yield* handing('Both maps, better.')
    })
    cast.play('judge: maps-01', judge({ open: [1] }))
    cast.play('judge: maps-01', async function* (first, tools) {
      await until(() => stopped.isOpen(), 'the user has stopped the new team')
      yield* judge()(first, tools)
    })
    cast.play(/^judge: /, judge())
    cast.play(/^planner: goal lists ended$/, async function* (first) {
      if (!first.includes('Team "maps"\'s goal 01') || added.isOpen()) return
      added.open()
      await until(() => run.told('judge: maps-01').length > 2, 'a judge has the maps again')
      await run.write({ 'plan/teams/index/TEAM.md': '---\npart: work/index\n---\nThe index.\n', 'plan/teams/index/goals/01-index.md': goal('The index.', 'There is an index.') })
      yield call('submit_plan')
    })
    cast.play(/^index-01/, handOver('The index.', () => run.write({ 'work/index/index.txt': 'index\n' })))
    const over = run.begin(TASK)
    await until(async () => (await page(run).catch(() => '')).includes('**index**'), 'the page shows the new team')
    const said = await run.line('/stop index')
    const before = run.told('index-01').length
    stopped.open()
    await over
    expect({ said, before, startedAfterwards: run.told('index-01').length > before }).toEqual({ said: 'Stopped: index.', before: 0, startedAfterwards: false })
  })

  it('words that were given along to a manager who has no place yet are not in its task when their request is stopped', async () => {
    const asks = gate()
    const { run, cast, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(asks)
        yield call('post', { text: 'A map of the coast.', wants: 'thing', about: 'maps' })
        yield call('post', { text: 'A list of the streets.', wants: 'thing', about: 'maps' })
        yield* goesOn('', [])
      },
    })
    cast.play('request-1', goesOn)
    await until(async () => (await run.read('parts/INDEX.md').catch(() => '')).includes('maps'), 'the maps are in')
    const full = vi.spyOn(run.ctx.subagents, 'capacityOf').mockReturnValue({ running: 32, limit: 32 })
    asks.open()
    await until(async () => (await run.read('plan/requests/0002/STANDING.json').catch(() => '')).includes('given-on'), 'request 2 is given along')
    expect(await run.line('/stop 2')).toBe('Stopped: request 2.')
    full.mockRestore()
    await until(() => run.told('request-1').length > 0, 'request 1 is begun')
    await run.line('/stop index')
    await run.line('/stop maps')
    await over
    expect(asked(run, 'request-1')).toEqual(['1. A map of the coast.'])
  })

  it.each([
    ['when only one of them is stopped', async (run: Colony) => { expect(await run.line('/stop 1')).toBe('Stopped: request 1.') }, true],
    ['when newer words replace it in only one of them', async (run: Colony) => {
      run.cast.play('request-3', async function* () { yield call('take_on', { understood: 'No.', answer: 'There will be none.', replaced: ['1.1'] }) })
      await run.line('Forget what I said first.')
      await until(async () => (await page(run)).includes('replaced all of it'), 'the first one is over')
    }, true],
    ['unless both are stopped', async (run: Colony) => { for (const number of [1, 2]) await run.line(`/stop ${number}`) }, false],
  ] as const)('a sentence that two requests ask for stays in the task %s', async (_when, change, stays) => {
    const { run, cast, index, over } = await started()
    for (const [at, text] of ['Number the pages.', 'Number the pages. Give every page a title.'].entries()) {
      cast.play(`request-${at + 1}`, async function* () { yield call('take_on', { understood: 'It is about the index.', with: 'index-01' }) })
      await run.line(text)
      await until(async () => (await page(run)).split('index-01 takes it along').length === at + 2, `request ${at + 1} is taken along`)
    }
    await change(run)
    index.open()
    await over
    expect(asked(run, 'judge: index-01').map(line => line.slice(3)).toSorted())
      .toEqual(stays ? ['Give every page a title.', 'Number the pages.', 'There is an index.'] : ['There is an index.'])
  })

  it('a piece gets the expected results it was given out for when newer words replace one while another team is being asked', async () => {
    const { run, cast, index, over } = await started()
    const asking = gate()
    const replaced = gate()
    const { storeRequest: store } = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    vi.mocked(storeRequest).mockImplementation(async (folder, draft, pictures) => {
      if (draft.from === 'agent') {
        asking.open()
        await until(() => replaced.isOpen(), 'the newer words are taken')
      }
      return store(folder, draft, pictures)
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [
          { name: 'coast', what: 'The coast.', answers: [1], of: 'maps', inside: ['the coast'] },
          { name: 'quays', what: 'The quays.', answers: [2], inside: ['the quays'] },
          { name: 'light', what: 'The lighthouse.', answers: [3], inside: ['the lighthouse'] },
        ],
      })
      while (true) yield say('I wait.')
    })
    cast.play(/^request-1\//, goesOn)
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'No coast.', answer: 'There will be none.', replaced: ['1.1'] }) })
    cast.play('request-3', goesOn)
    await run.line('Draw the coast. Draw the quays. Draw the lighthouse.')
    await until(() => asking.isOpen(), 'the maps are being asked for the coast')
    await run.line('Leave the coast out.')
    await until(async () => (await page(run)).includes('No longer holds since request 2'), 'the coast is taken back')
    replaced.open()
    await until(() => run.told('request-1/quays').length > 0 && run.told('request-1/light').length > 0, 'both pieces are at work')
    await run.line('/stop 1')
    index.open()
    await over
    expect({ quays: asked(run, 'request-1/quays'), light: asked(run, 'request-1/light') })
      .toEqual({ quays: ['1. Draw the quays.'], light: ['1. Draw the lighthouse.'] })
  })

  it('what a piece asked another team for is not made any more when newer words replace all it was asked for', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      let told = yield call('divide', { found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [piece('coast', [1], 'maps'), piece('quays', [2])] })
      while (!/What you asked for is (?:not coming|there)/.test(told) || !told.includes('"request-1/quays" handed over')) told += yield say('I wait.')
      yield* handing('The harbour.')
    })
    cast.play('request-1/quays', handOver('The quays.'))
    cast.play('request-2', async function* () {
      yield* workUntil(/no longer holds/)
      yield say('Nothing is left for me to do.')
    })
    cast.play('request-2-2', handOver('The coast.', () => run.write({ 'work/maps/coast.txt': 'coast\n' })))
    cast.play('request-3', async function* () { yield call('take_on', { understood: 'No coast.', answer: 'There will be none.', replaced: ['1.1'] }) })
    await run.line('Draw the coast. Draw the quays.')
    await until(() => run.told('request-2').length > 0, 'the maps are asked for the coast')
    await run.line('Leave the coast out.')
    await until(async () => (await page(run)).includes('- Done'), 'the harbour is there')
    index.open()
    await over
    expect((await run.read('parts/whole/current/all.txt')).split('\n')).not.toContain('coast')
  })

  it('a sentence that a piece asked another team for goes out of the task of whoever takes it along when newer words replace it', async () => {
    const { run, cast, index, over } = await started()
    const replaced = gate()
    for (const [number, thing, one, other] of [[1, 'harbour', 'coast', 'quays'], [3, 'river', 'bridges', 'boats']] as const) {
      cast.play(`request-${number}`, async function* () {
        yield call('take_on', { thing, understood: `A map of the ${thing}.` })
        yield call('divide', { found: 'Nothing.', finished: `A ${thing}.`, joins: 'side by side', pieces: [piece(one, [1], 'maps'), piece(other, [2])] })
        yield* goesOn('', [])
      })
      cast.play(`request-${number}/${other}`, goesOn)
    }
    cast.play('request-2', async function* () {
      yield* workUntilOpen(replaced)
      yield* handing('The coast.')
    })
    cast.play('request-5', async function* () { yield call('take_on', { understood: 'No bridges.', answer: 'There will be none.', replaced: ['3.1'] }) })
    await run.line('Draw the coast. Draw the quays.')
    await until(() => run.told('request-2').length > 0, 'the maps are asked for the coast')
    await run.line('Draw the bridges. Draw the boats.')
    await until(() => run.told('request-2').join('\n').includes('Draw the bridges.'), 'the bridges are taken along')
    await run.line('Leave the bridges out.')
    await until(async () => (await page(run)).includes('No longer holds since request 5'), 'the bridges are taken back')
    replaced.open()
    await until(async () => (await run.read('plan/requests/0002/STANDING.json')).includes('"done"'), 'the coast is there')
    await run.line('/stop 1')
    await run.line('/stop 3')
    index.open()
    await over
    expect(asked(run, 'judge: request-2')).toEqual(['1. Draw the coast.'])
  })

  it('a sentence that newer words replaced is not in the task of a later manager of what a piece asked another team for', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', { found: 'Nothing.', finished: 'A harbour.', joins: 'side by side', pieces: [piece('coast', [1, 2], 'maps'), piece('quays', [3])] })
      yield* goesOn('', [])
    })
    cast.play('request-1/quays', goesOn)
    cast.play('request-2', async function* () {
      yield* workUntil(/no longer holds/)
      yield say('I do not know how to go on.')
    })
    cast.play('request-2-2', goesOn)
    cast.play('request-3', async function* () { yield call('take_on', { understood: 'No coast.', answer: 'There will be none.', replaced: ['1.1'] }) })
    await run.line('Draw the coast. Draw the bridges. Draw the quays.')
    await until(() => run.told('request-2').length > 0, 'the maps are asked for the coast')
    await run.line('Leave the coast out.')
    await until(() => run.told('request-2-2').length > 0, 'somebody else has that work')
    await run.line('/stop 1')
    index.open()
    await over
    expect(asked(run, 'request-2-2')).toEqual(['1. Draw the bridges.'])
  })

  it('a request whose words were all replaced is not begun again when its manager stops, who went on with words it took along', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    const stops = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* workUntilOpen(stops)
      yield say('I do not know how to go on.')
    })
    cast.play('request-1-2', goesOn)
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'It is about the harbour.', with: 'request-1' }) })
    cast.play('request-2-2', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'Ships in the harbour.' })
      yield* handing('The ships.')
    })
    cast.play('request-3', async function* () { yield call('take_on', { understood: 'No quays.', answer: 'There will be none.', replaced: ['1.1'] }) })
    await run.line('Draw the quays.')
    await until(() => run.told('request-1').length > 1, 'request 1 is taken on')
    await run.line('Show the ships.')
    await until(() => run.told('request-1').join('\n').includes('Show the ships.'), 'the ships are taken along')
    await run.line('Leave the quays out.')
    await until(async () => (await page(run)).includes('No longer holds since request 3'), 'the quays are taken back')
    stops.open()
    await until(async () => (await run.read('plan/requests/0002/STANDING.json')).includes('"done"'), 'the ships are there')
    const again = asked(run, 'request-1-2')
    const now = await run.read('plan/requests/0001/STANDING.json')
    await run.line('/stop 1')
    index.open()
    await over
    expect({ again, state: /"state": "([a-z-]+)"/.exec(now)?.[1] }).toEqual({ again: [], state: 'stopped' })
  })

  it('a sentence that newer words replaced is not in the task of whoever takes its request along after that', async () => {
    const { run, cast, index, over } = await started()
    const replaced = gate()
    cast.play('request-1', async function* () {
      yield* workUntilOpen(replaced)
      yield call('take_on', { understood: 'It is about the index.', with: 'index-01' })
    })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'No numbers.', answer: 'There will be none.', replaced: ['1.1'] }) })
    await run.line('Number the pages. Give every page a title.')
    await until(() => run.told('request-1').length > 0, 'request 1 is being looked into')
    await run.line('Leave the page numbers out.')
    await until(async () => (await page(run)).includes('No longer holds since request 2'), 'the numbers are taken back')
    replaced.open()
    await until(async () => (await page(run)).includes('index-01 takes it along'), 'request 1 is taken along')
    index.open()
    await over
    expect(asked(run, 'judge: index-01')).toEqual(['1. There is an index.', '2. Give every page a title.'])
  })
})
