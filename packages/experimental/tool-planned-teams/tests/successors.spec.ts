import { afterEach, describe, expect, it } from 'vitest'

import { call, colony, coverOf, gate, handing, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntil, workUntilOpen } from './colony-fixture.ts'
import type { Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

/** The part of an agent that stops with its task open, whatever it is asked. */
const giveUp: Part = async function* () {
  while (true) yield say('I leave it at that.')
}

describe('a message to an agent', { timeout: TIME }, () => {
  it('goes to whoever has the goal now when that agent stopped with it open', async () => {
    const run = await colony()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', giveUp)
    run.cast.play('maps-01-2', async function* () {
      yield* workUntil(/Draw the rivers in blue\./)
      yield* handing('Both maps.')
    })
    run.cast.play(/^judge: /, judge())
    const over = run.begin(TASK)
    await until(() => run.told('maps-01-2').length > 0, 'another manager has the goal')
    const before = run.told('maps-01').length
    expect(await run.drop({ to: 'maps-01', text: 'Draw the rivers in blue.' })).toBe('')
    await over
    expect(run.told('maps-01')).toHaveLength(before)
    expect(await run.read('messages/delivered/001.json.answer.txt')).toBe('maps-01-2 has the task of maps-01 now and got the message.\n')
    expect(await run.read('plan/results/maps-01.md')).toContain('## Work ended\n\nmaps-01-2 has its task now.')
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('goes to the agent it names when that one is done and nobody has its task', async () => {
    const { run, cast, index, over } = await started()
    const read = gate()
    cast.play('request-1', async function* () {
      let told = yield call('take_on', { thing: '', understood: 'The user wants to know the rivers.', answer: 'There are two rivers.' })
      while (!told.includes('Which of them is longer?')) told = yield say('It is answered.')
      read.open()
      yield say('The first.')
    })
    await run.line('Which rivers are there?')
    await until(async () => (await run.read('plan/PAGE.md')).includes('There are two rivers.'), 'the request is answered')
    expect(await run.drop({ to: 'request-1', text: 'Which of them is longer?' })).toBe('')
    await until(() => read.isOpen(), 'the agent has read it')
    expect(run.has('messages/delivered/002.json')).toBe(true)
    expect(run.has('messages/delivered/002.json.answer.txt')).toBe(false)
    index.open()
    await over
  })

  it('goes to whoever has the request now when that agent stopped with it open', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', giveUp)
    cast.play('request-1-2', async function* () {
      yield* workUntil(/Only the big ones\./)
      yield call('take_on', { thing: '', understood: 'The user wants to know the rivers.', answer: 'There are two rivers.' })
    })
    await run.line('Which rivers are there?')
    await until(() => run.told('request-1-2').length > 0, 'another manager has the request')
    const before = run.told('request-1').length
    await run.drop({ to: 'request-1', text: 'Only the big ones.' })
    await until(async () => (await run.read('plan/PAGE.md')).includes('There are two rivers.'), 'the request is answered')
    index.open()
    await over
    expect(run.told('request-1')).toHaveLength(before)
  })

  it('is read right after its first message by one that has not started yet', async () => {
    const run = await colony()
    const told = gate()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
      const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'], waits: ['streets'] }
      yield call('divide', { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' })
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield* workUntilOpen(told)
      yield* handing('The streets.')
    })
    run.cast.play('maps-01/rivers', async function* () {
      yield* workUntil(/Draw the rivers in blue\./)
      yield* handing('The rivers.')
    })
    run.cast.play(/^judge: /, judge())
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets').length > 0, 'the streets are begun')
    expect(await run.drop({ to: 'maps-01/rivers', text: 'Draw the rivers in blue.' })).toBe('')
    told.open()
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('goes to the team that took the task over from it, by the name of the agent or its Session id', async () => {
    const run = await colony()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      const streets = { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] }
      const rivers = { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] }
      yield call('divide', { found: 'Nothing.', finished: 'Two maps.', pieces: [streets, rivers], joins: 'both files lie in the folder' })
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', async function* () {
      yield call('handover', { account: 'The town has two halves.', where: 'work/maps', several: ['the old streets', 'the new streets'] })
    })
    const heard: string[] = []
    run.cast.play('maps-01/streets-2', async function* () {
      heard.push(yield* workUntil(/Name every street\./), yield* workUntil(/North is up\./))
      yield* handing('The streets.')
    })
    run.cast.play('maps-01/rivers', handOver('The rivers.'))
    run.cast.play(/^judge: /, judge())
    const over = run.begin(TASK)
    await until(() => run.told('maps-01/streets-2').length > 0, 'a team has the streets')
    await run.drop({ to: 'maps-01/streets', text: 'Name every street.' })
    await until(() => heard.length === 1 || run.told('maps-01/streets-2').some(text => text.includes('Name every street.')), 'the first message is read')
    await run.drop({ to: run.idOf('maps-01/streets'), text: 'North is up.' })
    await over
    expect(heard).toHaveLength(2)
    expect(await run.read('messages/delivered/001.json.answer.txt')).toBe('maps-01/streets-2 has the task of maps-01/streets now and got the message.\n')
  })
})

describe('a part that somebody else goes on with', { timeout: TIME }, () => {
  it('is given with what WHOLE.md says of the whole, to its makers and its judges', async () => {
    const run = await colony()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.'))
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(run.told('maps-01')[0]).toContain('# The whole and the parts\n\nA handbook.\n\n')
    expect(run.told('judge: maps-01')[0]).toContain('# What the whole is\n\nA handbook.\n\n# Where to look')
  })
})
