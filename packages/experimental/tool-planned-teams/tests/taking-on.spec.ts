import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

import { workCopy } from '../src/copies.ts'
import { call, gate, handing, handingOnto, handOver, say, started, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'
import type { Act, Colony, Gate, Part } from './colony-fixture.ts'

vi.mock('../src/copies.ts', { spy: true })

afterEach(takeDown, TIME)

const page = (run: Colony): Promise<string> => run.read('plan/PAGE.md')
const heard = (run: Colony, who: string): string => run.told(who).join('\n')

/** Wait until the page says of so many requests of the user that they are done. */
async function untilDone(run: Colony, requests = 1): Promise<void> {
  await until(async () => ((await page(run)).match(/- Done/g) ?? []).length === requests, `${requests} requests are done`)
}

/** The manager of an index of which somebody else makes a version meanwhile. */
const onto = (_run: Colony, end: Gate): Part => async function* () {
  yield* workUntilOpen(end)
  yield* handingOnto('The index.')
}

/** The part of an agent that works on until it is ended. */
const endless: Part = async function* () { yield* workUntilOpen(gate()) }

/** The steps of an agent that asks for something and ends its turn until it is told what became of that. Gives back what it was told. */
async function* asking(text: string): AsyncGenerator<Act, string, string> {
  let told = yield call('post', { text, wants: 'thing' })
  while (!told.includes('What you asked for')) told = yield say('I wait.')
  return told
}

/** Call `take_on` in the name of an agent at work, and give back what the agent is told. */
async function takeOn(run: Colony, who: string, args: object): Promise<string> {
  const agent = run.ctx.agents.get(run.idOf(who))
  if (agent === undefined) throw new Error(`${who} has been put away`)
  const { results } = await run.ctx.tools.execute({
    calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`take-on-${who}`), name: 'take_on', arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
    agent,
  })
  return JSON.stringify(results[0]?.result)
}

describe('words of the user that stop work', { timeout: TIME }, () => {
  it('have to name what is there, and end all of it at once', async () => {
    const { run, cast, over } = await started()
    const both = gate()
    cast.play('request-1', async function* (first, tools) {
      yield* workUntilOpen(both)
      const harbour = { thing: 'harbour', understood: 'A map of the harbour.' }
      const back = yield call('take_on', { ...harbour, replaced: ['1.1', '2.1'] })
      expect(back).toContain('`replaced` names 1.1, 2.1, and no earlier request has such a sentence')
      yield call('take_on', harbour)
      yield* endless(first, tools)
    })
    cast.play('request-2', async function* () {
      const understood = 'No harbour, and no index either.'
      const nobody = yield call('take_on', { understood, with: 'request-2', stops: ['sea', '2', 'request 7', 'request-2'] })
      expect(nobody).toContain('`with` names "request-2", and nobody of that name is at work')
      for (const what of ['sea', '2', 'request 7', 'request-2']) {
        const is = `\`stops\` names "${what}", and there is no team, no earlier open request and no other agent at work of that name`
        expect(nobody).toContain(is)
      }
      await until(async () => (await page(run)).includes('Team: harbour'), 'the harbour is taken on')
      for (const [taker, what] of [['index-01', 'index-01'], ['index-01', 'index'], ['request-1', '1'], ['request-1', 'harbour']]) {
        expect(yield call('take_on', { understood, with: taker, stops: [what] }))
          .toContain(`\`stops\` ends the work of "${taker}", which \`with\` names: name the thing in \`thing\` instead`)
      }
      yield call('take_on', { understood, stops: ['index', 'index-01', '1'] })
    })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-1').length > 0, 'the harbour is looked into')
    await run.line('Forget the harbour and the index.')
    await until(() => heard(run, 'request-1').includes('The user has written more since'), 'the first manager hears of it')
    both.open()
    await over
    expect(await run.read('plan/results/STATUS.md')).toContain('index/01: stopped: the user stopped it')
    expect(await page(run)).toMatch(/\*\*Request 2\*\*.*\n {2}- Answer: No harbour, and no index either\.\n/)
    expect(await page(run)).toMatch(/\*\*Request 1\*\*.*\n {2}- Team: harbour\n(?: {2}- .*\n)* {2}- You stopped it\n/)
    expect(await run.read('plan/results/request-1.md')).toContain('Team: harbour (new)\nHow the words are taken: A map of the harbour.\n')
    expect(run.told('request-2')).toHaveLength(6)
  })
})

describe('words about a thing somebody is at work on', { timeout: TIME }, () => {
  it('are told to that agent, who takes in what comes of them, and a sentence that holds for all work needs no maker', async () => {
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        yield* workUntilOpen(end)
        const pieces = [{ name: 'rows', what: 'The rows.', answers: [1], inside: ['the rows'] }]
        yield call('divide', { found: 'No rows.', finished: 'The index.', pieces })
        yield* handingOnto('The index.')
      },
    })
    cast.play('index-01/rows', async function* (first) {
      // The folder is the manager's, and all its pieces work in it.
      expect(first).toMatch(/version 1, in `parts\/index\/1\/`\.\n/)
      expect(first).not.toContain('Bring it into yours')
      yield* handing('The rows.')
    })
    cast.play('request-1', async function* () {
      const taken = yield call('take_on', { thing: 'index', understood: 'An index in two columns.', holds: [1] })
      expect(taken).toContain('You work in `work/index-r1/`')
      const pieces = [{ name: 'columns', what: 'The columns.', answers: [2], inside: ['the columns'] }]
      let told = yield call('divide', { found: 'One column.', finished: 'An index in two columns.', pieces })
      expect(told).toContain('- "request-1/columns": one worker')
      while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
      yield* handing('The index in two columns.')
    })
    cast.play('request-1/columns', handOver('The columns.'))
    await run.line('Write every name in two languages. Put the index in two columns.')
    await untilDone(run)
    index.open()
    await over
    expect(await page(run)).toContain('- Holds for all work: “Write every name in two languages.”')
    const asked = 'The user has asked for something more about what you work on (request 1). Somebody else does it'
    expect(heard(run, 'index-01')).toContain(asked)
    expect(heard(run, 'request-1')).not.toContain(asked)
    expect(await run.read('plan/results/request-1.md')).toContain('Team: index\nHow the words are taken: An index in two columns.\n')
  })
})

describe('what an agent asks for', { timeout: TIME }, () => {
  it('can be answered or made, and neither ends work of others nor replaces words of the user', async () => {
    const { run, cast, index, over } = await started({}, { index: onto })
    const seen: string[] = []
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      seen.push(yield* asking('How wide is a page?'))
      seen.push(yield* asking('The index has to list the rivers.'))
      yield* handing('Blue rivers.')
    })
    cast.play('request-2', async function* () {
      const answer = { understood: 'A question.', answer: '80 characters.' }
      const back = yield call('take_on', { ...answer, stops: ['index'], replaced: ['1.1'], holds: [1] })
      expect(back).toContain('`stops` is for words of the user: the work of others ends only when they say so')
      expect(back).toContain('`replaced` names 1.1, and no earlier request has such a sentence')
      expect(back).toContain('`holds` names 1, and the request has no such sentence')
      yield call('take_on', answer)
    })
    cast.play('request-3', async function* () {
      yield call('take_on', { thing: 'index', understood: 'An index with the rivers.' })
      yield* handing('The index with the rivers.')
    })
    await run.line('Draw the rivers in blue.')
    await untilDone(run)
    index.open()
    await over
    expect(seen[0]).toContain('What you asked for was looked into (request 2: How wide is a page?) The answer:\n\n80 characters.')
    expect(seen[1]).toContain([
      'What you asked for is there (request 3: The index has to list the rivers.)', 'It is in `parts/index/current/`.',
    ].join(' '))
    expect(await run.read('plan/posts/LIST.md')).toContain('How wide is a page? (answered with request 2)')
    expect(heard(run, 'index-01')).not.toContain('The user has asked for something more')
  })
})

describe('words that ask for a team', { timeout: TIME }, () => {
  it('come back once when nothing would be made for them', async () => {
    const { run, cast, index, over } = await started()
    const twice = (args: object): Part => async function* () {
      const back = yield call('take_on', args)
      expect(back).toContain('you were asked for a team: look once more whether these words really ask for nothing to be made')
      yield call('take_on', args)
    }
    cast.play('request-1', twice({ understood: 'A question.', answer: 'It has 80 pages.' }))
    cast.play('request-2', twice({ understood: 'For all pages.', holds: [1] }))
    await run.line('/new-team How long is it?')
    await run.line('/new-team Write every name in two languages.')
    await until(async () => {
      const said = await page(run)
      return said.includes('Holds for all work') && said.includes('It has 80 pages.')
    }, 'both are taken')
    index.open()
    await over
    expect(await run.read('CONTEXT.md')).toContain('Write every name in two languages.')
    for (const who of ['request-1', 'request-2']) expect(run.told(who)).toHaveLength(2)
  })
})

describe('words given along to an agent at work', { timeout: TIME }, () => {
  it('join its task with their pictures, and everybody who works for it hears of them', async () => {
    const ready = gate()
    const asked = gate()
    const { run, cast, index, over } = await started({}, {
      index: () => async function* () {
        yield* workUntilOpen(ready)
        let told = yield call('divide', {
          found: 'Nothing.', finished: 'An index.', joins: 'side by side', pieces: [
            { name: 'names', what: 'The names.', answers: [1], inside: ['the people', 'the streets'] },
            { name: 'pages', what: 'The numbers of the pages.', answers: [1], inside: ['the numbers'] },
          ],
        })
        while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
        yield* handing('The index.')
      },
    })
    cast.play(/^request-\d$/, async function* () { yield call('take_on', { with: 'index-01', understood: 'It belongs to the index.' }) })
    cast.play('index-01/names', async function* (_first, tools) {
      expect(tools).toContain('divide')
      const told = yield* asking('A list of all bridges.')
      expect(told).toContain('What you asked for is not coming')
      expect(told).toContain('"index-01" makes it with its own task, once yours is done.')
      expect(told).toContain('What cannot be reached because of that goes into `rest` of divide')
      asked.open()
      yield* workUntilOpen(index)
      yield* handing('The names.')
    })
    cast.play('index-01/pages', async function* () {
      yield* workUntilOpen(asked)
      const told = yield* asking('A number on every page.')
      expect(told).toContain('What you asked for is not coming')
      expect(told).toContain('say when you hand over what is missing because of that')
      yield* workUntilOpen(index)
      yield* handing('The numbers.')
    })
    ready.open()
    await until(() => heard(run, 'index-01').includes('(request 2)'), 'both needs are given along')
    await run.write({ 'messages/bridge.png': 'a picture of the bridge' })
    const bridge = { text: 'Put the bridge on the first page of the index.', pictures: ['bridge.png'] }
    expect(await run.drop(bridge)).toBe('Request 3 is taken up.')
    const pieces = ['index-01/names', 'index-01/pages']
    const more = 'The user has asked for something more about what you work on'
    await until(() => pieces.every(who => heard(run, who).includes(`${more} (request 3).`)), 'the pieces hear of the bridge')
    // What the other piece asked for are no words of the user.
    expect(heard(run, 'index-01/pages')).not.toContain(`${more} (request 1)`)
    index.open()
    await over
    expect(await page(run)).toContain('- Done')
    const judged = heard(run, 'judge: index-01')
    expect(judged).toContain('Put the bridge on the first page of the index.\n  Came with it: `plan/requests/0003/bridge.png`\n')
    expect(judged).toContain([
      '# Expected results', '',
      '1. There is an index.', '2. A list of all bridges.', '3. A number on every page.',
      '4. Put the bridge on the first page of the index.', '',
    ].join('\n'))
  })

  it('go to a fresh agent when the one that has them is over without making them', async () => {
    const given = gate()
    const { run, cast, over } = await started()
    cast.play('request-1', async function* () {
      yield* workUntilOpen(given)
      yield call('take_on', { understood: 'A question.', answer: 'It has 80 pages.' })
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is looked into there.' }) })
    cast.play('request-2-2', async function* (first, tools) {
      expect(tools).toContain('take_on')
      expect(first).toContain('"request-2" before you')
      expect(first).toContain('# The latest requests, and what became of them')
      const along = { with: 'index-01', understood: 'Two columns.' }
      expect(yield call('take_on', { ...along, stops: ['request-2-2'] })).toContain('`stops` names "request-2-2", and there is no team')
      yield call('take_on', along)
    })
    cast.play('request-2-3', async function* (first, tools) {
      expect(tools).not.toContain('take_on')
      expect(first).not.toContain('# The latest requests')
      expect(first).toContain('You work in `work/index/`')
      expect(first).toContain('# Expected results\n\n1. Put the index in two columns.\n')
      await run.write({ 'work/index/index.txt': 'index, in two columns\n' })
      yield* handing('The index in two columns.')
    })
    await run.line('How long is it?')
    await run.line('Put the index in two columns.')
    const along = 'belongs to your task from now on:\n\nPut the index in two columns.'
    await until(() => heard(run, 'request-1').includes(along), 'request 1 is told of them')
    await until(async () => (await page(run)).includes('- request-1 takes it along with its other work'), 'the page says who has them')
    given.open()
    await until(async () => (await page(run)).includes('index-01 takes it along'), 'the index has them')
    expect(await run.line('/stop index-01')).toContain('Stopped: index-01.')
    await over
    expect(await page(run)).toMatch(/\*\*Request 2\*\*[^]*- Done\n[^]*\*\*Request 1\*\*.*\n {2}- Answer: It has 80 pages\./)
    expect(await run.read('parts/index/current/index.txt')).toBe('index, in two columns\n')
    expect(run.told('request-2')).toHaveLength(1)
    expect(run.told('request-2-2')).toHaveLength(2)
    expect(heard(run, 'index-01')).not.toContain('The user has asked for something more')
  })

  it('are done when the user takes that agent\'s result as it is, and what it was to take in goes to a fresh agent', async () => {
    const { run, cast, over } = await started({}, { index: () => endless })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'names', within: 'index', understood: 'A list of the names.' })
      await run.write({ 'work/index-names/names.txt': 'names\n' })
      yield* handing('The names.')
    })
    cast.play('request-2', async function* (first) {
      expect(first).toContain('"index/names": version 1 at `parts/index/names/current/`')
      await run.write({ 'work/index/names.txt': 'names\n' })
      yield* handing('The index with the names.')
    })
    cast.play('request-3', async function* () { yield call('take_on', { with: 'index-01', understood: 'Two columns.' }) })
    await run.line('Write a list of all names for the index.')
    await until(() => heard(run, 'index-01').includes('(request 2)'), 'the names are to go into the index')
    await run.line('Put the index in two columns.')
    await until(async () => (await page(run)).includes('index-01 takes it along'), 'the index has them')
    expect(run.told('request-2')).toEqual([])
    expect(await run.line('/accept index')).toContain('What index-01 has now is taken as it is.')
    await over
    await untilDone(run, 2)
    expect(await run.read('parts/whole/current/all.txt')).toBe('cover\nindex\nnames\nmaps\n')
  })
})

describe('a request that is stopped while its manager takes it on', { timeout: TIME }, () => {
  it('is over once the folder of its new thing is there', async () => {
    const { run, cast, index, over } = await started()
    const stopped = gate()
    cast.play('request-1', endless)
    await run.line('Draw the harbour.')
    await until(() => run.told('request-1').length > 0, 'the request is looked into')
    vi.mocked(workCopy).mockImplementationOnce(async (from, to) => {
      await until(() => stopped.isOpen(), 'the maps are stopped')
      await workCopy(from, to)
    })
    const taken = takeOn(run, 'request-1', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
    await until(async () => (await page(run)).includes('Team: maps/harbour'), 'the harbour is taken on')
    expect(await run.line('/stop maps')).toBe('Stopped: maps, maps/harbour.')
    stopped.open()
    expect(await taken).toContain('The user has stopped this work. There is nothing more for you to do.')
    index.open()
    await over
    expect(await page(run)).toContain('- You stopped it')
  })

  it('stays stopped when the folder cannot be made after that, and can be taken on again when it could not before', async () => {
    const { run, cast, index, over } = await started()
    const failed = gate()
    const stopped = gate()
    const args = { thing: 'index', understood: 'Two columns.' }
    vi.mocked(workCopy).mockRejectedValueOnce(new Error('the disk is full'))
    cast.play('request-1', async function* (first, tools) {
      expect(yield call('take_on', args)).toContain('the disk is full')
      failed.open()
      yield* endless(first, tools)
    })
    await run.line('Put the index in two columns.')
    await until(async () => failed.isOpen() && (await page(run)).includes('- Being looked into'), 'the folder was not made')
    vi.mocked(workCopy).mockImplementationOnce(async () => {
      await until(() => stopped.isOpen(), 'the request is stopped')
      throw new Error('the disk is still full')
    })
    const taken = takeOn(run, 'request-1', args)
    await until(async () => (await page(run)).includes('Team: index'), 'the index is taken on')
    expect(await run.line('/stop 1')).toBe('Stopped: request 1.')
    stopped.open()
    expect(await taken).toContain('the disk is still full')
    index.open()
    await over
    expect(await page(run)).toContain('- You stopped it')
    expect(heard(run, 'index-01')).not.toContain('The user has asked for something more')
  })

  it('by words that belong to the same thing leaves those words to be answered', async () => {
    const { run, cast, index, over } = await started({}, {
      index: (_run, end) => async function* () {
        yield call('post', { text: 'How many columns?', wants: 'user' })
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    const answered = gate()
    const opened = gate()
    cast.play('request-1', async function* (first, tools) {
      yield* workUntilOpen(answered)
      yield call('take_on', { thing: 'index', understood: 'A new index.' })
      opened.open()
      yield* endless(first, tools)
    })
    cast.play(/^planner: goal lists ended$/, async function* (first) {
      if (!first.includes('Team "index" reached all 1 of its goals.')) return
      await rm(join(run.folder, 'plan/teams/index'), { recursive: true })
      yield call('submit_plan')
    })
    cast.play('request-2', async function* (first, tools) {
      expect(tools).toContain('take_on')
      expect(first).toContain('No index at all.')
      answered.open()
      yield* workUntilOpen(opened)
      yield call('take_on', { understood: 'No index.', stops: ['index'] })
    })
    await run.line('Write the index anew.')
    index.open()
    await until(async () => !(await page(run)).includes('**index**'), 'the plan is without an index')
    expect(await run.line('/answer 1 No index at all.')).toBe('Whoever asked is done, so your answer is taken up as request 2.')
    await over
    expect((await page(run)).match(/- You stopped it/g)).toHaveLength(1)
    expect(await page(run)).toContain('- Answer: No index.')
    expect(run.told('request-2-2')).toEqual([])
  })
})
