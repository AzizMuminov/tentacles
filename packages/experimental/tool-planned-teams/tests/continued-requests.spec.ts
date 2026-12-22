import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  call, colony, gate, handing, handingOnto, handOver, judge, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')

/** The part of an agent that is at work until its run ends. */
const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }

describe('a request of the user when the work goes on after a stop', { timeout: TIME }, () => {
  it('goes to a fresh manager each time, who hears what still holds, who had it before and what the user answers them', async () => {
    const { run: first, cast, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'North is up, and the streets are black.' })
      yield say('I do not know how to go on.')
    })
    cast.play('request-1-2', async function* (told, tools) {
      yield call('post', { text: 'Which black?', wants: 'user' })
      yield* goesOn(told, tools)
    })
    cast.play('request-2', async function* (told, tools) {
      yield call('take_on', { thing: 'maps', understood: 'South is up.', replaced: ['1.1'] })
      yield* goesOn(told, tools)
    })
    await first.line('Put north at the top of the maps. Draw the streets black.')
    await until(async () => (await page(first)).includes('Which black?'), 'the second manager of request 1 has asked')
    await first.line('No, put south at the top.')
    await until(() => first.told('request-2').length > 1, 'request 2 is taken on')
    first.root.cancel({ kind: 'user' })
    await over
    await first.ctx.fiber.dispose()
    // Each run of the fixture counts its lines from 1: the answers to those of the first run are in the way.
    await rm(join(first.folder, 'messages'), { recursive: true })

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    const names = ['index-01-2', 'request-1-3', 'request-2-2']
    for (const name of names) second.cast.play(name, goesOn)
    second.cast.play('request-3', async function* () {
      yield call('take_on', { understood: 'A question.', answer: 'It takes an hour more.' })
    })
    void second.begin('Go on. How long does it take?')
    await until(() => names.every(name => second.told(name).length > 0), 'everybody is at work again')
    await until(async () => (await page(second)).includes('It takes an hour more.'), 'the new words are answered')
    expect(await second.line('/answer 1 Coal black.')).toBe('Your answer to post 1 is with request-1-3, who has that work now.')
    await until(() => second.told('request-1-3').join('\n').includes('Coal black.'), 'the answer is there')
    const [again = ''] = second.told('request-1-3')
    expect(again).toContain('"request-1", "request-1-2" before you')
    expect(again).toContain('# Expected results\n\n1. Draw the streets black.\n\n')
    for (const name of names) {
      expect(second.told(name)[0]).toContain(TASK)
      expect(second.told(name)[0]).not.toContain('How long does it take?')
    }
    await second.ctx.fiber.dispose()

    // Being cut short is no attempt: a manager that stops is followed by another one, as in a run of its own.
    const third = await colony({ continuePlan: true, idleNudges: 0 }, { folder: first.folder })
    third.cast.play('index-01-3', handOver('The index.', () => third.write({ 'work/index/index.txt': 'index\n' })))
    third.cast.play('request-1-4', async function* () { yield say('I do not know how to go on.') })
    third.cast.play('request-1-5', async function* () { yield* handingOnto('Black streets.') })
    third.cast.play('request-2-3', async function* () { yield* handingOnto('South is up.') })
    third.cast.play(/^judge: /, judge())
    await third.begin(TASK)
    expect((await page(third)).match(/- Done/g)).toHaveLength(2)
    expect(third.told('judge: request-1-5')[0]).toContain('# Expected results\n\n1. Draw the streets black.\n\n')
    expect(third.told('request-4')).toEqual([])
  })
})

describe('what a request that the user stopped had left half done', { timeout: TIME }, () => {
  it('goes into no later version of the part, also when the work goes on after a stop', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', async function* (told, tools) {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      await first.write({ 'work/maps/maps.txt': 'maps with half of the rivers blue\n' })
      yield* goesOn(told, tools)
    })
    cast.play('request-2', async function* (told, tools) {
      yield call('take_on', { thing: 'legend', within: 'maps', understood: 'A legend.' })
      yield* goesOn(told, tools)
    })
    await first.line('Draw the rivers in blue.')
    await until(async () => (await first.read('work/maps/maps.txt')).includes('half'), 'request 1 has changed the maps')
    expect(await first.line('/stop 1')).toContain('Stopped')
    await first.line('Give the maps a legend.')
    await until(() => first.told('request-2').length > 1, 'request 2 is taken on')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play('index-01-2', handOver('The index.', () => second.write({ 'work/index/index.txt': 'index\n' })))
    second.cast.play('request-2-2', handOver('The legend.', () => second.write({ 'work/maps-legend/legend.txt': 'legend\n' })))
    second.cast.play('request-3', async function* (told) {
      expect(told).toContain('Its folder began as a copy of `parts/maps/1/`')
      await second.write({ 'work/maps-r3/legend.txt': 'legend\n' })
      yield* handing('The maps with the legend.')
    })
    second.cast.play(/^judge: /, judge())
    await second.begin(TASK)
    expect(second.told('request-1-2')).toEqual([])
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nindex\nlegend\nmaps\n')
    expect(await second.read('work/maps/maps.txt')).toBe('maps with half of the rivers blue\n')
  })
})
