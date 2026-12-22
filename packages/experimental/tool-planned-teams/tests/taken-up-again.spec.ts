/** What a plan needs to be worked on again after a stop, and what the watched folder takes. */

import { readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { workCopy } from '../src/copies.ts'
import { readTask } from '../src/kept.ts'
import { storeRequest } from '../src/requests.ts'
import {
  call, colony, gate, handing, handOver, judge, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

vi.mock('node:fs/promises', { spy: true })
vi.mock('../src/copies.ts', { spy: true })
vi.mock('../src/requests.ts', { spy: true })

afterEach(takeDown, TIME)

/** The run that goes on in the folder of another one, with every judge content and a manager for the index. */
async function goingOn(first: Colony): Promise<Colony> {
  const second = await colony({ continuePlan: true, replans: 0 }, { folder: first.folder })
  second.cast.play(/^judge: /, judge())
  second.cast.play(/^index-01-\d$/, handOver('The index.', () => second.write({ 'work/index/index.txt': 'index\n' })))
  return second
}

const requests = (run: Colony): string[] =>
  [...new Set(run.cast.heard.map(one => one.who))].filter(who => who.startsWith('request-')).sort()

const answers: Part = async function* () { yield call('take_on', { answer: 'Two.', understood: 'How many there are.' }) }

describe('work that goes on after a stop', { timeout: TIME }, () => {
  it('goes on when the list of folders is empty or cut off', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    await first.write({ 'plan/results/FOLDERS.json': '{ "versions": {' })
    const second = await goingOn(first)
    await second.begin(TASK)
    expect(second.ends().join('\n')).not.toContain('JSON')
    expect(await second.read('plan/results/STATUS.md')).toContain('- index/01: reached')
  })

  it('names the file when the first words of the user are cut off', async () => {
    const run = await colony()
    await run.write({ 'plan/results/TASK.json': '{ "text": "Write a hand' })
    await expect(readTask(join(run.folder, 'plan'))).rejects.toThrow(join(run.folder, 'plan/results/TASK.json'))
  })

  it('asks for nothing new when the user repeats the first words after a turn that failed', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    const kept = await first.read('plan/results/TASK.json')
    await first.write({ 'plan/results/TASK.json': '{}' })
    const second = await goingOn(first)
    second.cast.play(/^request-/, answers)
    await second.begin(TASK)
    expect(second.ends().join('\n')).toContain('does not hold what the user asked for')
    await second.write({ 'plan/results/TASK.json': kept })
    await second.begin(TASK)
    await until(async () => (await second.read('plan/results/STATUS.md')).includes('- index/01: reached'), 'the index is reached')
    expect(second.has('plan/requests/0001')).toBe(false)
    expect(requests(second)).toEqual([])
  })

  it('does not ask the user to submit a plan that was brought back', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    await first.write({ 'plan/teams/index/goals/01-index.md': 'The index.\n' })
    const second = await goingOn(first)
    await second.begin(TASK)
    const page = await second.read('plan/PAGE.md')
    expect(page).toContain('The plan could not be read when the work went on')
    expect(page).toContain('goals/01-index.md')
    expect(page).not.toContain('submit again')
  })

  it('takes up every line that waited in the watched folder when the work ended', async () => {
    const { run: first, over } = await started()
    const [storing, ended] = [gate(), gate()]
    const actual = await vi.importActual<typeof import('../src/requests.ts')>('../src/requests.ts')
    vi.mocked(storeRequest).mockImplementationOnce(async (...given) => {
      storing.open()
      await until(() => ended.isOpen(), 'the work has ended')
      return actual.storeRequest(...given)
    })
    await first.write({
      'messages/a.json': JSON.stringify({ text: 'How many maps are there?' }),
      'messages/b.json': JSON.stringify({ text: 'How many covers are there?' }),
      'messages/c.json': JSON.stringify({ to: 'index-01', text: 'All were read.' }),
    })
    await until(() => storing.isOpen(), 'the first line is being stored')
    await until(() => first.told('index-01').join('\n').includes('All were read.'), 'the lines before the last file were read')
    first.root.cancel({ kind: 'user' })
    await over
    ended.open()
    await first.ctx.fiber.dispose()
    expect(first.has('messages/failed/b.json')).toBe(false)

    const second = await goingOn(first)
    second.cast.play(/^request-/, answers)
    await second.begin(TASK)
    const told = second.cast.heard.map(one => one.text).join('\n')
    expect(told).toContain('How many maps are there?')
    expect(told).toContain('How many covers are there?')
  })

  it('makes the thing of a request although an agent was making its folder when the turn before ended', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    const second = await colony({ continuePlan: true, replans: 0 }, { folder: first.folder })
    const [copying, again] = [gate(), gate()]
    let left = 0
    second.ctx.on('tools/execute', async (exec, next) => {
      try {
        return await next()
      } finally {
        if (exec.name === 'take_on') left += 1
      }
    })
    const actual = await vi.importActual<typeof import('../src/copies.ts')>('../src/copies.ts')
    const takesOn = { thing: 'legend', within: 'maps', understood: 'A legend.' }
    let told = ''
    second.cast.play(/^judge: /, judge())
    second.cast.play(/^index-01-\d$/, async function* () { yield* workUntilOpen(gate()) })
    second.cast.play('request-1', async function* () { yield call('take_on', takesOn) })
    second.cast.play('request-1-2', async function* () {
      again.open()
      await until(() => left === 1, 'the call of the turn before is over')
      told = yield call('take_on', takesOn)
      yield* handing('The legend.')
    })
    const one = second.begin(TASK)
    await until(() => second.told('index-01-2').length > 0, 'the work goes on')
    vi.mocked(workCopy).mockImplementationOnce(async (from, to) => {
      copying.open()
      await until(() => again.isOpen(), 'the next turn has begun')
      await actual.workCopy(from, to)
    })
    await second.write({ 'messages/legend.json': JSON.stringify({ text: 'Draw a legend.' }) })
    await until(() => copying.isOpen(), 'the folder of the legend is being made')
    second.root.cancel({ kind: 'user' })
    await one
    void second.begin(TASK)
    await until(() => told !== '', 'the legend was taken on')
    expect(told).toContain('You work in `work/maps-legend')
  })

  it('is ended on the page as soon as the plugin is unloaded, which is when a process that was sent a signal exits', async () => {
    const { run } = await started()
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    // A disk that is busy: what is written from now on is there a while later.
    vi.mocked(rename).mockImplementation(async (from, to) => {
      await delay(100)
      await actual.rename(from, to)
    })
    try {
      await run.ctx.fiber.dispose()
      expect(await run.read('plan/PAGE.md')).toContain('The work has ended.')
    } finally {
      vi.mocked(rename).mockImplementation(actual.rename)
    }
  })
})

describe('the watched folder', { timeout: TIME }, () => {
  it('brings a message that names an agent from before a stop to whoever has its task now, and says so', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play('index-01-2', async function* () { yield* workUntilOpen(gate()) })
    void second.begin(TASK)
    await until(() => second.told('index-01-2').length > 1, 'the index is at work again')
    expect(await second.drop({ to: 'index-01', text: 'Names first.' })).toBe('')
    await until(() => second.told('index-01-2').join('\n').includes('Names first.'), 'it is read')
    await until(() => second.has('messages/delivered/001.json.answer.txt'), 'it is said who got it')
    expect(await second.read('messages/delivered/001.json.answer.txt')).toContain('index-01-2')
  })

  it('is named in the log once when it cannot be read, and is read again when it can be', async () => {
    const run = await colony()
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    const named = (): number => warn.mock.calls.filter(one => String(one).includes('the outside folder could not be read')).length
    await run.write({ messages: 'a file with the name of the folder' })
    const looks = (): number => vi.mocked(readdir).mock.calls.filter(([path]) => path === join(run.folder, 'messages')).length
    const before = looks()
    await until(() => looks() > before + 3, 'it was looked at several times')
    expect(named()).toBe(1)
    await rm(join(run.folder, 'messages'))
    expect(await run.drop({ to: 7 })).toContain('a message file holds')
    expect(named()).toBe(1)
  })
})
