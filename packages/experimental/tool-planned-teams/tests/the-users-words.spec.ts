/** Which words of the user the work is done and judged by, and by which number an agent names one of them. */

import { afterEach, describe, expect, it } from 'vitest'

import { brandString } from '@deepseek-ai/dsh-brand'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import {
  call, colony, coverOf, gate, handing, handOver, judge, LONG_PLAN, PLAN, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const goesOn: Part = async function* () { yield* workUntilOpen(gate()) }
const rules = (run: Colony): Promise<string> => run.read('CONTEXT.md').catch(() => '')

/** The steps of an agent that works on until it is told something, however long that takes. */
async function* worksUntil(told: RegExp): AsyncGenerator<Act, string, string> {
  let heard = ''
  while (!told.test(heard)) heard = yield call('look')
  return heard
}

/** Give everybody of the short plan a part, except the planner. */
async function shortPlan(run: Colony): Promise<void> {
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', handOver('Both maps.'))
  run.cast.play(/^judge: /, judge())
}

/** Replace the conversation of the first agent with a summary, as the compaction of the agent loop does. */
function shorten({ root: { session } }: Colony): void {
  const nodes = session.surface.nodes.filter(seq => session.eventAt(seq)?.type !== 'system/message')
  const [first, last] = [nodes[0], nodes.at(-1)]
  if (first === undefined || last === undefined) throw new Error('the conversation is empty')
  const compactionId = brandString<CompactionId>('shortened')
  const start = session.append('compaction/start', { compactionId, turn: 1 })
  const summary = createUserMessage({ content: [{ type: 'text', text: 'Summary: the plan is written.' }], source: compactCheckpointSource(compactionId) })
  session.append('user/message', summary, { surfaceOp: { op: 'replace', startSeq: first, endSeq: last }, sourceEventSeqs: [start.seq, ...nodes] })
  session.append('compaction/end', { compactionId, turn: 1 })
}

describe('what the user asked for', { timeout: TIME }, () => {
  it('is everything the user wrote before the plan was handed over', async () => {
    const run = await colony()
    await shortPlan(run)
    run.cast.play('planner', async function* () {
      yield say('Which town?')
      yield call('submit_plan')
    })
    await run.begin('Write a handbook about the town.')
    await run.begin('It is Bergen. All texts have to be in Norwegian.')
    expect(JSON.parse(await run.read('plan/results/TASK.json'))).toEqual({
      text: 'Write a handbook about the town.\n\nIt is Bergen. All texts have to be in Norwegian.', pictures: [],
    })
    for (const who of ['maps-01', 'judge: maps-01']) {
      expect(run.told(who)[0]).toContain('Write a handbook about the town.')
      expect(run.told(who)[0]).toContain('All texts have to be in Norwegian.')
    }
  })

  it('holds for a second plan in the same conversation with what the user wrote since the first', async () => {
    const run = await colony()
    await shortPlan(run)
    run.cast.play('planner', async function* () {
      yield call('submit_plan')
      yield call('submit_plan')
    })
    await run.begin('Write a handbook about the town.')
    run.cast.play(/^(?:book|maps)-01/, async function* () { yield* handing('Once more.') })
    await run.begin('Now write the same handbook in Norwegian.')
    const task = 'Write a handbook about the town.\n\nNow write the same handbook in Norwegian.'
    expect(JSON.parse(await run.read('plan/results/TASK.json'))).toEqual({ text: task, pictures: [] })
    const last = run.cast.heard.filter(one => one.who.startsWith('judge: maps-01')).at(-2)?.text
    expect(last).toContain('Now write the same handbook in Norwegian.')
  })

  it('is given to agents and judges also when the planner\'s conversation was shortened before it handed the plan over', async () => {
    const run = await colony()
    await run.write({ ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n' })
    run.cast.play('planner', async function* () {
      yield call('look')
      shorten(run)
      yield call('submit_plan')
    })
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.'))
    run.cast.play('index-01', goesOn)
    run.cast.play(/^judge: /, judge())
    void run.begin(TASK)
    await until(async () => (await run.read('parts/INDEX.md').catch(() => '')).includes('maps'), 'the maps are in')
    expect(JSON.stringify(run.root.session.deriveMessages())).toContain('Summary: the plan is written.')
    expect(JSON.stringify(run.root.session.deriveMessages())).not.toContain(TASK)
    expect(JSON.parse(await run.read('plan/results/TASK.json'))).toEqual({ text: TASK, pictures: [] })
    expect(run.told('maps-01')[0]).toContain(TASK)
    expect(run.told('judge: maps-01')[0]).toContain(TASK)
    await run.ctx.fiber.dispose()

    // The same words again are not taken for something new.
    const second = await colony({ continuePlan: true }, { folder: run.folder })
    second.cast.play(/./, goesOn)
    void second.begin(TASK)
    await until(() => second.told('index-01-2').length > 0, 'the index is at work again')
    expect(second.has('plan/requests')).toBe(false)
  })
})

describe('a sentence that holds for all work', { timeout: TIME }, () => {
  const redSky: Part = async function* () {
    yield call('take_on', { thing: 'maps', understood: 'A red sky.', replaced: ['1.1'] })
    yield* goesOn('', [])
  }

  it('is named by the number its manager was given last, after newer words replaced one before it', async () => {
    const { run, cast } = await started()
    let list = ''
    cast.play('request-1', async function* () {
      list = yield* worksUntil(/no longer holds/)
      yield call('take_on', { thing: 'maps', understood: 'So many samples.', holds: [1] })
      yield* goesOn('', [])
    })
    cast.play('request-2', redSky)
    await run.line('Make the sky blue. Use 256 samples everywhere.')
    await until(() => run.told('request-1').length > 0, 'request 1 is looked into')
    await run.line('No, make the sky red.')
    await until(async () => (await rules(run)).includes('samples'), 'something holds for all work')
    expect(list).toContain('The expected results of your task are now:\n1. Use 256 samples everywhere.')
    expect(await rules(run)).toContain('- Use 256 samples everywhere.')
    expect(await rules(run)).not.toContain('blue')
  })

  it('is named by its number in the first message of a manager that begins after that', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', goesOn)
    cast.play('request-2', redSky)
    await first.line('Make the sky blue. Use 256 samples everywhere.')
    await until(() => first.told('request-1').length > 0, 'request 1 is looked into')
    await first.line('No, make the sky red.')
    await until(async () => (await first.read('plan/PAGE.md')).includes('No longer holds since request 2'), 'the blue sky is taken back')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^(?:index|request-2)/, goesOn)
    second.cast.play('request-1-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'So many samples.', holds: [1] })
      yield* goesOn('', [])
    })
    void second.begin(TASK)
    await until(async () => (await rules(second)).includes('samples'), 'something holds for all work')
    expect(second.told('request-1-2')[0]).toContain('# Expected results\n\n1. Use 256 samples everywhere.')
    expect(await rules(second)).toContain('- Use 256 samples everywhere.')
  })

  it('is refused with a number that no expected result of the manager has', async () => {
    const { run, cast, index, over } = await started()
    let answer = ''
    cast.play('request-1', async function* () {
      answer = yield call('take_on', { thing: 'maps', understood: 'Blue.', holds: [2] })
      yield call('take_on', { answer: 'It is blue already.', understood: 'Blue.' })
    })
    await run.line('Make the sky blue.')
    await until(() => answer !== '', 'the call is answered')
    expect(answer).toContain('`holds` names 2, and the request has no such sentence')
    index.open()
    await over
  })
})
