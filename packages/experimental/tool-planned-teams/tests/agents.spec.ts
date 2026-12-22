import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'

import { attendAgents } from '../src/attending.ts'
import type { Config } from '../src/index.ts'
import { freeName } from '../src/starts.ts'
import {
  call, colony, coverOf, gate, handing, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'
import { seatOf } from './seat.ts'

afterEach(() => { vi.restoreAllMocks() })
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
const both = { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' }
const streetsAlone = { ...both, pieces: [streets], rest: [{ number: 2, why: 'It comes later.' }] }
/** The part of an agent that gives its task back. */
const givingBack = (cannot: string): Part => async function* () {
  yield call('handover', { account: 'I looked.', where: 'nowhere', cannot })
}
const status = (run: Colony): Promise<string> => run.read('plan/results/STATUS.md')

/** The part of a manager that gives out both maps, waits until it is told something and hands over. */
const givesOut = (told: RegExp, division: object = both, seen: string[] = []): Part => async function* () {
  let back = yield call('divide', division)
  seen.push(back)
  while (!told.test(seen.join('\n'))) {
    back = yield say('I wait.')
    seen.push(back)
  }
  yield* handing('Both maps.')
}

/** The steps of an agent that works on until it is told something, however long that takes. Gives back what it was told then. */
async function* workUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  let heard = ''
  while (!told.test(heard)) heard = yield call('look')
  return heard
}

/** The part of an agent that is at work until its work is ended. */
const endless: Part = async function* () { while (true) yield call('look') }

/** Have starts of agents with such a name go through `change`. */
function changeStarts(run: Colony, who: RegExp, change: (start: () => Promise<SubagentActivation>) => Promise<SubagentActivation>): void {
  const { subagents } = run.ctx
  const start = subagents.startActivation.bind(subagents)
  vi.spyOn(subagents, 'startActivation').mockImplementation(spec => who.test(spec.name ?? '') ? change(() => start(spec)) : start(spec))
}

/** End the conversation of a Session up to now in a summary, as the compaction service records it. */
function shorten(session: Session | undefined): void {
  session?.append('compaction/end', { compactionId: brandString<CompactionId>('c1'), turn: null })
}

describe('freeName', () => {
  it('gives a name nobody has had: the wanted one, or that with the next number behind it, at most 32 characters long', () => {
    expect(freeName(new Set(['rivers']), 'streets')).toBe('streets')
    expect(freeName(new Set(['streets', 'streets-2']), 'streets')).toBe('streets-3')
    const long = 'the-old-streets-below-the-castle'
    expect(freeName(new Set([long]), long)).toBe('the-old-streets-below-the-cast-2')
  })
})

describe('an agent that is to start', { timeout: TIME }, () => {
  it('gets the model of its role, and the limit on the depth when the runtime has one', async () => {
    const run = await maps(({ ctx: { subagents } }) => {
      const limit = vi.spyOn(subagents, 'resolveMaxDepth').mockReturnValue(undefined)
      return async function* (first, tools) {
        limit.mockRestore()
        yield* givesOut(/"maps-01\/streets" handed over/, streetsAlone)(first, tools)
      }
    }, { worker: { agentPreset: 'worker', provider: 'mock', model: 'large' } })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    const starts = vi.spyOn(run.ctx.subagents, 'startActivation')
    const asked = vi.spyOn(run.cast, 'stream')
    await run.begin(TASK)
    const startOf = (name: string): object | undefined => starts.mock.calls.map(([spec]) => spec).find(spec => spec.name === name)
    expect(startOf('maps-01')).not.toHaveProperty('maxDepth')
    expect(startOf('streets')).toHaveProperty('maxDepth', 10)
    const large = asked.mock.calls.filter(([{ model }]) => model === 'large').map(([{ sessionId }]) => run.cast.names.get(sessionId ?? ''))
    expect(new Set(large)).toEqual(new Set(['maps-01/streets']))
  })

  it('is reported to its giver when it cannot be started', async () => {
    const seen: string[] = []
    const each = /(?:"maps-01\/(?:rivers|streets)" could not be started[^]*){2}/
    const run = await maps(() => givesOut(each, both, seen), { worker: { agentPreset: 'nobody' } })
    await run.begin(TASK)
    expect(seen.join('\n')).toContain('Unknown agent preset')
    expect(await run.read('plan/results/maps-01/rivers.md')).toContain('## Not started')
  })

  it('is reported to the worker that hired it when it cannot be started, and that one goes on', async () => {
    const run = await maps(() => givesOut(/"maps-01\/streets" handed over/, streetsAlone))
    changeStarts(run, /^lanes$/, () => Promise.reject(new Error('no more agents today')))
    run.cast.play('maps-01/streets', async function* () {
      yield call('hire', { name: 'lanes', task: 'The lanes.', expected: ['There are lanes.'], inside: ['the lanes'] })
      const told = yield* workUntil(/could not be started/)
      expect(told).toContain('"maps-01/streets/lanes" could not be started: no more agents today')
      expect(told).toContain('with hire')
      yield* handing('The streets and the lanes.')
    })
    await run.begin(TASK)
    expect(await status(run)).toContain('maps/01: reached')
    expect(await run.read('plan/results/maps-01/streets/lanes.md')).toContain('## Not started\n\nno more agents today')
  })

  it('waits until fewer of the same giver are at work than may be at a time, however the work of one before it ended', async () => {
    const names = ['streets', 'rivers', 'lakes', 'roads', 'signs']
    const pieces = names.map(name => ({ name, what: `The map of the ${name}.`, answers: [1, 2], inside: [`the ${name}`] }))
    const manager = givesOut(/nothing you had given out is at work any more/, { ...both, pieces })
    const run = await maps(() => manager, { teamSize: 1, idleNudges: 0 })
    const begun = (): string[] => names.filter(name => run.told(`maps-01/${name}`).length > 0)
    const ways: Record<string, Part> = {
      streets: givingBack('The town has no streets.'),
      rivers: async function* () { yield say('I give up.') },
      lakes: endless,
      roads: handOver('The roads.'),
      signs: handOver('The signs.'),
    }
    const alone: string[][] = []
    for (const [name, way] of Object.entries(ways)) {
      run.cast.play(`maps-01/${name}`, async function* (first, tools) {
        yield call('look')
        alone.push(begun())
        yield* way(first, tools)
      })
    }
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/lakes').length > 1, 'the lakes are being drawn')
    expect(await run.line('/stop maps-01/lakes')).toBe('Stopped: maps-01/lakes.')
    await over
    expect(alone).toEqual(names.map((_, index) => names.slice(0, index + 1)))
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is not started when what it waits for is not coming, and its giver hears that', async () => {
    const seen: string[] = []
    const held = /Not started, because what they wait for is not coming: "maps-01\/rivers"/
    const run = await maps(() => givesOut(held, { ...both, pieces: [streets, { ...rivers, waits: ['streets'] }] }, seen))
    run.cast.play('maps-01/streets', givingBack('There are no streets.'))
    await run.begin(TASK)
    expect(seen.join('\n')).toContain('There are no streets.')
    expect(run.told('maps-01/rivers')).toEqual([])
  })

  it('is started once everybody is done who got a part of what it waits for, when that was given out again', async () => {
    const isIn = gate()
    const run = await maps(() => async function* (first, tools) {
      let told = yield call('divide', { ...both, pieces: [streets, { ...rivers, waits: ['streets'] }] })
      while (!told.includes('do not fit on one map')) told = yield say('I wait.')
      const pieces = [
        { ...streets, name: 'north', what: 'The streets of the north.', replaces: 'streets' },
        { ...streets, name: 'south', what: 'The streets of the south.', replaces: 'streets' },
      ]
      yield* givesOut(/nothing you had given out is at work any more/, { ...both, pieces })(first, tools)
    })
    run.cast.play('maps-01/streets', givingBack('The streets do not fit on one map.'))
    run.cast.play('maps-01/north', handOver('The north.'))
    run.cast.play('maps-01/south', async function* () {
      yield* workUntilOpen(isIn)
      expect(run.told('maps-01/rivers')).toEqual([])
      yield* handing('The south.')
    })
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    const over = run.begin(TASK)
    const north = 'plan/results/maps-01/north.md'
    await until(async () => run.has(north) && (await run.read(north)).includes('Judge: reached'), 'the north is in')
    isIn.open()
    await over
    expect(await run.read('plan/results/maps-01/rivers.md')).toContain('Judge: reached')
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is told once it has started what came while it was being started', async () => {
    const riversAlone = { ...both, pieces: [rivers], rest: [{ number: 1, why: 'They come later.' }] }
    const run = await maps(() => givesOut(/"maps-01\/rivers" handed over/, riversAlone))
    changeStarts(run, /^rivers$/, async (start) => {
      await run.line('Use red for nothing.')
      const rules = 'CONTEXT.md'
      await until(async () => run.has(rules) && (await run.read(rules)).includes('Use red for nothing.'), 'it holds for all work')
      return start()
    })
    run.cast.play('request-1', async function* () { yield call('take_on', { understood: 'No red anywhere.', holds: [1] }) })
    run.cast.play('maps-01/rivers', async function* (first) {
      expect(first).not.toContain('Use red for nothing.')
      yield* workUntil(/Use red for nothing\./)
      yield* handing('The rivers.')
    })
    await run.begin(TASK)
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is not started when its work ends while it waits for a free place', async () => {
    const stopped = gate()
    const lakes = { name: 'lakes', what: 'The map of the lakes.', answers: [2], inside: ['the lakes'] }
    const three = { ...both, pieces: [streets, rivers, lakes] }
    const run = await maps(() => givesOut(/With this, nothing you had given out is at work any more/, three), {}, { places: 2 })
    for (const name of ['streets', 'rivers']) {
      run.cast.play(`maps-01/${name}`, async function* () {
        yield* workUntilOpen(stopped)
        yield* handing(`The ${name}.`)
      })
    }
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets').length > 0 && run.told('maps-01/rivers').length > 0, 'both places are taken')
    expect(await run.line('/stop maps-01/lakes')).toBe('Stopped: maps-01/lakes.')
    stopped.open()
    await over
    expect(run.told('maps-01/lakes')).toEqual([])
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is not reported as one that could not be started when its work had ended before that', async () => {
    const broken = gate()
    const starting: number[] = []
    const { run, index, over } = await started({}, {
      index: (made, end) => {
        changeStarts(made, /^(letters|request-1)$/, async () => {
          starting.push(1)
          await until(() => broken.isOpen(), 'the start may fail')
          starting.pop()
          throw new Error('no more agents today')
        })
        made.cast.play('index-01/numbers', async function* () {
          yield* workUntilOpen(end)
          yield* handing('The numbers.')
        })
        const pieces = ['letters', 'numbers'].map(name => ({ name, what: `The ${name}.`, answers: [1], inside: [`the ${name}`] }))
        return givesOut(/nothing you had given out is at work any more/, { ...both, pieces })
      },
    })
    await until(() => starting.length === 1, 'the letters are being started')
    expect(await run.line('/stop index-01/letters')).toBe('Stopped: index-01/letters.')
    await run.line('Draw the harbour.')
    await until(() => starting.length === 2, 'the manager of the request is being started')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    broken.open()
    await until(() => starting.length === 0, 'both starts have failed')
    index.open()
    await over
    expect(await status(run)).toContain('index/01: reached')
    for (const name of ['index-01/letters', 'request-1']) expect(await run.read(`plan/results/${name}.md`)).not.toContain('## Not started')
    expect(run.told('index-01').join('\n')).not.toContain('could not be started')
  })

  it('leaves what it was given along to somebody else when it cannot be started', async () => {
    const broken = gate()
    let isStarting = false
    const { run, cast, index, over } = await started()
    changeStarts(run, /^request-2$/, async () => {
      isStarting = true
      await until(() => broken.isOpen(), 'the start may fail')
      throw new Error('no more agents today')
    })
    const needs = (thing: string, need: string, comes: RegExp): Part => async function* () {
      yield call('take_on', { thing, understood: `The ${thing}.` })
      let told = yield call('post', { text: need, wants: 'thing', about: 'maps' })
      while (!comes.test(told)) told = yield say('I wait.')
      yield* handing(`The ${thing}.`)
    }
    cast.play('request-1', needs('harbour', 'A map of the coast.', /What you asked for is there \(request 2/))
    cast.play('request-3', needs('names', 'The maps need a scale.', /What you asked for is there \(request 4/))
    cast.play(/^request-/, handOver('It is in.'))
    await run.line('Draw the harbour.')
    await until(() => isStarting, 'the manager for the coast is being started')
    await run.line('List the names.')
    const scale = 'plan/requests/0004/STANDING.json'
    await until(async () => run.has(scale) && (await run.read(scale)).includes('given-on'), 'it is to draw the scale too')
    broken.open()
    index.open()
    await over
    expect((await run.read('plan/PAGE.md')).match(/^ {2}- Done$/gm)).toHaveLength(2)
  })

  it('goes on although the log of its giver could not be stored after its start, nor its own be read after its first turn', async () => {
    const run = await maps(() => givesOut(/"maps-01\/streets" handed over/))
    changeStarts(run, /^streets$/, async (start) => {
      const activation = await start()
      const result = Promise.withResolvers<never>()
      setImmediate(() => { result.reject(new Error('the log cannot be read')) })
      return { ...activation, result: result.promise }
    })
    const { subagents } = run.ctx
    const maintain = subagents.maintain.bind(subagents)
    let failed = 0
    vi.spyOn(subagents, 'maintain').mockImplementation(async (id, authority, signal, change) => {
      const changed = await maintain(id, authority, signal, change)
      if (id !== run.idOf('maps-01') || failed > 0) return changed
      failed += 1
      throw new Error('the disk is full')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(failed).toBe(1)
    expect(await status(run)).toContain('maps/01: reached')
  })
})

describe('an agent that stopped with its task open', { timeout: TIME }, () => {
  it('is asked first what its request is about when it has not said so yet', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      expect(yield say('I look into it.')).toContain('Your request is still open: say with take_on what the words are about.')
      yield call('take_on', { understood: 'A question.', answer: 'It has 80 pages.' })
    })
    await run.line('How long is it?')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('- Answer: It has 80 pages.')
  })

  it('is at work again when a message brings it back', async () => {
    const run = await maps(() => async function* () {
      expect(yield call('divide', { ...both, pieces: [streets], rest: [{ number: 2, why: 'It comes later.' }] })).toContain('Which town?')
      yield* workUntil(/"maps-01\/streets" handed over/)
      yield* handing('The streets.')
    }, { idleNudges: 0 })
    run.cast.play('maps-01/streets', async function* () {
      const again = yield say('Which town?')
      expect(again).toContain('The one by the sea.')
      yield* handing('The streets.')
    })
    const over = run.begin(TASK)
    await until(() => run.told('maps-01').length > 1, 'the manager has heard of it')
    expect(await run.drop({ to: 'maps-01/streets', text: 'The one by the sea.' })).toBe('')
    await over
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is recorded as such when it wrote nothing', async () => {
    const run = await maps(() => async function* () { yield say('') }, { idleNudges: 0, goalAttempts: 1, replans: 0 })
    await run.begin(TASK)
    expect(await status(run)).toContain('its manager stopped without a word')
    expect(await run.read('plan/results/maps-01.md')).toContain('(it wrote nothing)')
  })

  it('is recorded as such when it has no goal of its own to mark, because that could not be made', async () => {
    const run = await maps(() => async function* () { yield say('I give up.') }, { idleNudges: 0, goalAttempts: 1, replans: 0 })
    const { goals } = run.ctx
    const create = goals.create.bind(goals)
    vi.spyOn(goals, 'create').mockImplementation((agent, goal) => {
      if (run.cast.names.get(agent.id) === 'maps-01') throw new Error('the disk is full')
      return create(agent, goal)
    })
    await run.begin(TASK)
    const record = await run.read('plan/results/maps-01.md')
    expect(record.match(/^## (?!Task).*$/gm)).toEqual(['## Goal record not changed', '## Stopped without handing over'])
    expect(record).toContain('open: the disk is full')
  })
})

describe('a message of the program', { timeout: TIME }, () => {
  it('that cannot be delivered is kept in the record, and an agent that waited for it has stopped', async () => {
    const run = await maps(() => givesOut(/never/), { goalAttempts: 1, replans: 0 })
    const { subagents } = run.ctx
    const prompt = subagents.prompt.bind(subagents)
    vi.spyOn(subagents, 'prompt').mockImplementation((request, signal) => request.childSessionId === run.idOf('maps-01')
      ? Promise.reject(new Error('the agent is gone'))
      : prompt(request, signal))
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    await run.begin(TASK)
    expect(await run.read('plan/results/maps-01.md')).toContain('## Message not delivered\n\nthe agent is gone')
    expect(await status(run)).toContain('A message to it could not be delivered.')
  })

  it('that cannot be delivered to an agent at work is kept in the record, and that agent goes on', async () => {
    const { run, cast, index, over } = await started()
    const { subagents } = run.ctx
    const prompt = subagents.prompt.bind(subagents)
    vi.spyOn(subagents, 'prompt').mockImplementation((request, signal) => request.childSessionId === run.idOf('index-01')
      ? Promise.reject(new Error('its log cannot be written'))
      : prompt(request, signal))
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'No red anywhere.', holds: [1] }) })
    await run.line('Use red for nothing.')
    const record = (): Promise<string> => run.read('plan/results/index-01.md')
    await until(async () => (await record()).includes('## Message not delivered\n\nits log cannot be written'), 'the record says so')
    index.open()
    await over
    expect(await record()).not.toContain('## Stopped without handing over')
    expect(await status(run)).toContain('index/01: reached')
  })

  it('that cannot be delivered while its agent waits to be asked again leaves that agent its task', async () => {
    const { run, cast, index, over } = await started({ outage: { pauseMs: 300, times: 8 } })
    const { subagents } = run.ctx
    const prompt = subagents.prompt.bind(subagents)
    vi.spyOn(subagents, 'prompt').mockImplementation((request, signal) =>
      request.childSessionId === run.idOf('index-01') && JSON.stringify(request.content).includes('holds for all work from now on')
        ? Promise.reject(new Error('its log cannot be written'))
        : prompt(request, signal))
    const back = cast.refuse(/^index-01$/)
    const record = 'plan/results/index-01.md'
    const says = async (what: string): Promise<boolean> => (await run.read(record)).includes(what)
    await until(() => says('It is asked again after a pause.'), 'the pause has begun')
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'No red anywhere.', holds: [1] }) })
    await run.line('Use red for nothing.')
    await until(() => says('## Message not delivered'), 'the message did not reach it')
    back()
    index.open()
    await over
    expect(await says('## Stopped without handing over')).toBe(false)
    expect(await status(run)).toContain('index/01: reached')
  })

  it('does not keep the work from going on when a record cannot be written', async () => {
    const run = await maps(() => handOver('Both maps.'))
    await run.write({ 'plan/results/maps-01.md/taken.txt': '' })
    await run.begin(TASK)
    expect(await status(run)).toContain('maps/01: reached')
  })
})

describe('an agent whose work the user ends', { timeout: TIME }, () => {
  it('is let go of although it cannot be interrupted or put away in order', async () => {
    const waits = gate()
    const run = await maps(() => givesOut(/"maps-01\/rivers" handed over/, both))
    changeStarts(run, /^streets$/, async (start) => {
      const activation = await start()
      vi.spyOn(activation, 'dispose').mockRejectedValue(new Error('it is busy'))
      return activation
    })
    run.cast.play('maps-01/streets', async function* () { yield* workUntilOpen(waits) })
    run.cast.play('maps-01/rivers', async function* () {
      yield* workUntilOpen(waits)
      yield* handing('The rivers.')
    })
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets').length > 0, 'the streets are at work')
    const interrupt = vi.spyOn(run.ctx.subagents, 'interrupt').mockImplementation(() => { throw new Error('there is no such agent') })
    expect(await run.line('/stop maps-01/streets')).toBe('Stopped: maps-01/streets.')
    interrupt.mockRestore()
    waits.open()
    await over
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('and that has a command at work ends with it', async () => {
    const run = await maps(() => givesOut(/"maps-01\/rivers" handed over/, both))
    run.cast.play('maps-01/streets', async function* () {
      yield call('background', { job: 'long' })
      yield say('I wait for the command.')
    })
    run.cast.play('maps-01/rivers', endless)
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets').length > 1, 'the command runs')
    expect(await run.line('/stop maps-01/streets')).toBe('Stopped: maps-01/streets.')
    expect(await run.line('/stop maps')).toBe('Stopped: maps.')
    await over
    expect(await status(run)).toContain('the user stopped it')
  })
})

describe('an agent at work', { timeout: TIME }, () => {
  it('goes on with the words it takes along when they replace all it was asked for', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'North is up.' })
      yield* workUntil(/No, put south at the top\./)
      yield* handing('Maps with south at the top.')
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { with: 'request-1', understood: 'South is up instead.', replaced: ['1.1'] })
    })
    await run.line('Put north at the top of the maps.')
    await until(() => run.told('request-1').length > 1, 'the first words are taken on')
    await run.line('No, put south at the top.')
    index.open()
    await over
    expect(run.told('judge: request-1').join('\n')).toContain('# Expected results\n\n1. No, put south at the top.\n\n')
    expect(await run.read('plan/requests/0002/STANDING.json')).toContain('"done"')
  })

  it('is let go of when the turn of the first agent is cancelled, and others do its work when the plan is submitted again', async () => {
    const run = await colony()
    const { cast } = run
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    cast.play('planner', async function* () { while (true) yield call('submit_plan') })
    for (const name of ['book-01', 'maps-01']) cast.play(name, endless)
    cast.play(/^book-01-/, coverOf(run))
    cast.play(/^maps-01-/, handOver('Both maps.'))
    cast.play(/^judge: /, judge())
    const cancelled = run.begin(TASK)
    await until(() => run.told('book-01').length > 1 && run.told('maps-01').length > 1, 'both teams are at work')
    run.root.cancel({ kind: 'user' })
    await cancelled
    await until(() => run.ctx.subagents.capacityOf(run.root).running === 0, 'nobody is at work any more')
    const makers = (): string[] => [...cast.names.values()].filter(name => /^(book|maps)-/.test(name)).toSorted()
    for (const [words, count] of [['Go on.', 2], ['The maps have to be larger.', 3]] as const) {
      const before = makers()
      await run.begin(words)
      expect(makers().filter(name => !before.includes(name))).toEqual([`book-01-${count}`, `maps-01-${count}`])
      for (const goal of ['book/01', 'maps/01']) expect(await status(run)).toContain(`${goal}: reached`)
    }
  })
})

describe('an agent that is still at work when the work on the plan has ended', () => {
  it('is not asked again when its model fails, and does not get the words of its task again', async () => {
    const ctx = new Context()
    const seat = seatOf('maps-01', { state: 'working' })
    const did = vi.fn()
    const colony = {
      ctx, run: undefined, seats: new Map([[seat.id, seat]]), settings: { outage: { times: 4 } }, onUndelivered: [], note: did, tell: did,
      outages: { of: () => ({ times: 1, message: 'The credit is used up.', canPass: true }), pause: did, isPausing: () => false },
    }
    attendAgents(colony as never, { briefs: { shared: did, pictures: did }, pieces: { shortened: did }, starts: { stop: did } } as never)
    ctx.emit('agent/status', { agent: { id: seat.id }, status: 'idle' } as never)
    ctx.emit('session/event', { id: seat.id } as never, { type: 'compaction/end', data: {} } as never)
    await new Promise(resolve => setImmediate(resolve))
    expect(did).not.toHaveBeenCalled()
    expect(seat).toMatchObject({ state: 'working', coming: 0 })
  })
})

describe('an agent brought back after whoever gave out its task was done', { timeout: TIME }, () => {
  it('is let go of when the work on the plan ends', async () => {
    const { run, cast, index, over } = await started({ idleNudges: 0 })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      let heard = yield call('divide', {
        found: 'Nothing.', finished: 'Both.', joins: 'side by side',
        pieces: [
          { name: 'quays', what: 'The quays.', answers: [1], inside: ['the quays'] },
          { name: 'boats', what: 'The boats.', answers: [1], inside: ['the boats'] },
        ],
      })
      for (const news of ['stopped without handing over', '"request-1/boats" handed over']) {
        while (!heard.includes(news)) heard += yield say('I wait.')
      }
      yield* handing('The harbour, without the quays.')
    })
    cast.play('request-1/quays', async function* (first, tools) {
      yield say('I give up.')
      yield* endless(first, tools)
    })
    cast.play('request-1/boats', handOver('The boats.'))
    await run.line('Draw the harbour.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the harbour is done')
    expect(await run.drop({ to: 'request-1/quays', text: 'Go on all the same.' })).toBe('')
    await until(() => run.told('request-1/quays').length > 3, 'the quays are being drawn again')
    index.open()
    await over
    await until(() => run.ctx.subagents.capacityOf(run.root).running === 0, 'nobody is at work any more')
    expect(await status(run)).toContain('index/01: reached')
  })
})

describe('a conversation that is shortened', { timeout: TIME }, () => {
  it('concerns nobody when its agent has no task of the plan, or is done with it', async () => {
    const { run, cast, index, over } = await started()
    const looking = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    cast.play('judge: request-1', async function* (first, tools) {
      yield* workUntilOpen(looking)
      shorten(run.ctx.agents.get(run.idOf('judge: request-1'))?.session)
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { understood: 'A question.', answer: 'It has 80 pages.' }) })
    const shortensOnce = run.ctx.on('agent/turn-stopping', ({ agent }) => {
      if (cast.names.get(agent.id) !== 'request-2') return
      shortensOnce()
      shorten(agent.session)
    })
    await run.line('Draw the rivers in blue.')
    await run.line('How long is it?')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Answer: It has 80 pages.'), 'the question is answered')
    await until(() => run.told('judge: request-1').length > 0, 'a judge has the rivers')
    looking.open()
    index.open()
    await over
    for (const who of ['judge: request-1', 'request-2']) expect(run.told(who).join('\n')).not.toContain('was shortened')
    expect(await run.read('plan/results/request-2.md')).not.toContain('## Conversation shortened')
  })

  it('of a manager that has not said yet what its request is about brings back the words of the request', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      shorten(run.ctx.agents.get(run.idOf('request-1'))?.session)
      expect(yield* workUntil(/Draw the rivers in blue\./)).toContain(TASK)
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
  })

  it('is noted when the words cannot be given again', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const agent = run.ctx.agents.get(run.idOf('request-1'))
      if (agent !== undefined) vi.spyOn(agent, 'inject').mockImplementationOnce(() => { throw new Error('the agent takes no message') })
      shorten(agent?.session)
      yield call('look')
      yield* handing('Blue rivers.')
    })
    await run.line('Draw the rivers in blue.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the rivers are blue')
    index.open()
    await over
    expect(run.told('request-1').join('\n')).not.toContain('was shortened')
  })
})
