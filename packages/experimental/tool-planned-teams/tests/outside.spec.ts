import { afterEach, describe, expect, it, vi } from 'vitest'

import { call, colony, gate, handing, judge, started, takeDown, TIME, until } from './colony-fixture.ts'

afterEach(takeDown, TIME)

describe('a file in the watched folder', { timeout: TIME }, () => {
  it('brings pictures with the words of the user, named from that folder or by their whole path', async () => {
    const { run, cast, index, over } = await started()
    await run.write({ 'messages/harbour.png': 'a picture', 'depths.csv': '1,2' })
    cast.play('request-1', async function* (first) {
      expect(first).toContain('plan/requests/0001/harbour.png')
      expect(first).toContain('plan/requests/0001/depths.csv')
      yield call('take_on', { thing: 'maps', understood: 'The harbour as in the picture.' })
      yield* handing('Like the picture.')
    })
    expect(await run.drop({ text: 'Like this.', pictures: ['lost.png'] })).toMatch(/^the request was not kept, because there is no file at ".*lost\.png"/)
    expect(await run.drop({ text: 'Like this.', pictures: ['harbour.png', `${run.folder}/depths.csv`] })).toBe('Request 1 is taken up.')
    index.open()
    await over
    expect(await run.read('plan/requests/0001/depths.csv')).toBe('1,2')
  })

  it('brings a message to the agent it names', async () => {
    const heard = gate()
    const { run, index, over } = await started({}, {
      index: () => async function* () {
        let told = ''
        while (!told.includes('Names first.')) told = yield call('look')
        heard.open()
        yield* handing('The index.')
      },
    })
    expect(await run.drop({ to: 'index-01', text: 'Names first.' })).toBe('')
    await until(() => heard.isOpen(), 'the message is read')
    index.open()
    await over
    expect(run.has('plan/results/USER.md')).toBe(false)
  })

  it('is moved aside with the reason when its message does not get to the agent it names', async () => {
    const { run, index, over } = await started()
    const { subagents } = run.ctx
    const prompt = subagents.prompt.bind(subagents)
    vi.spyOn(subagents, 'prompt').mockImplementation(async (request, signal) => {
      // What a signal is aborted with need not be an error.
      if (request.childSessionId === run.idOf('index-01')) AbortSignal.abort('its session is locked').throwIfAborted()
      return prompt(request, signal)
    })
    expect(await run.drop({ to: 'index-01', text: 'The rivers are missing.', verdict: true })).toBe('its session is locked')
    index.open()
    await over
    expect(run.has('plan/results/USER.md')).toBe(false)
  })

  it('is delivered once when it cannot be moved aside, and the log names it', async () => {
    const { run, index, over } = await started()
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    // The folder for what was delivered cannot be made while a file has its name.
    await run.write({ 'messages/delivered': 'a file' })
    for (const [file, text] of [['a', 'Names first.'], ['b', 'Then the streets.']]) {
      await run.write({ [`messages/${file}.json`]: JSON.stringify({ to: 'index-01', text }) })
      await until(() => warn.mock.calls.join('\n').includes(`the outside file ${file}.json could not be moved aside: `), `the log names ${file}`)
    }
    await until(() => run.told('index-01').join('\n').includes('Then the streets.'), 'the second message is read')
    index.open()
    await over
    expect(run.told('index-01').join('\n').split('Names first.')).toHaveLength(2)
    expect(run.has('messages/a.json')).toBe(true)
  })

  it('keeps what the user said after seeing the result for everybody who works on it later', async () => {
    const { run, cast, index, over } = await started()
    expect(await run.drop({ to: 'index-01', text: 'Too few names.', verdict: true })).toBe('')
    expect(await run.drop({ to: 'index-01', text: 'The rivers are missing.', verdict: true, about: 'maps' })).toBe('')
    expect(await run.drop({ to: 'index-01', text: 'Nice.', verdict: true, about: 'towers' })).toContain('"about" names "towers", and the plan has no such team')
    expect(await run.drop({ to: 'nobody', text: 'Nice.' })).toContain('no agent of this plan is named "nobody"')
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'The maps once more.' })
      yield* handing('The maps with rivers.')
    })
    cast.play('judge: request-1', async function* (first, tools) {
      expect(first).toContain('The rivers are missing.')
      expect(first).not.toContain('Too few names.')
      yield* judge()(first, tools)
    })
    await run.line('Go over the maps once more.')
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the maps are judged')
    index.open()
    await over
    expect(await run.read('plan/results/USER.md')).toMatch(/about "index": Too few names\.\n.*about "maps": The rivers are missing\./)
  })

  it('stays where it is until a plan is worked on when it holds words, and is moved aside with the reason when it cannot be read', async () => {
    const run = await colony()
    await run.write({ 'messages/000.json': JSON.stringify({ text: 'Draw the harbour.' }) })
    expect(await run.drop('{ "text": ')).toMatch(/JSON/)
    expect(await run.drop({ to: 7 })).toContain('a message file holds')
    expect(await run.drop({ to: 'maps-01', text: 'Nice.', verdict: true })).toContain('no plan is being worked on')
    expect(run.has('messages/000.json')).toBe(true)
  })
})
