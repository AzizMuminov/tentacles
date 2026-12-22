import { join } from 'node:path'

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  call, colony, coverOf, gate, handing, handOver, judge, PLAN, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

/** Type a command into the first agent's session. */
async function command(run: Colony, line: string): Promise<{ readonly kind: string; readonly text: string | undefined }> {
  const done = await run.ctx.commands.execute(run.root, line, [], new AbortController().signal)
  if (done === undefined) throw new Error(`there is no command for ${line}`)
  return { kind: done.result.kind, text: done.result.text }
}

/** Type a message to the first agent. */
function type(run: Colony, ...content: ContentBlock[]): void {
  run.root.followup(createUserMessage({ content, source: { kind: 'user' } }))
}

const text = (words: string): ContentBlock => ({ type: 'text', text: words })

/** Everything the first agent is told at the end. */
const told = (run: Colony): string => run.told('planner').join('\n')

describe('a command typed into the session', { timeout: TIME }, () => {
  it('is a line of the user like one in the watched folder', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* (first) {
      expect(first).toContain('and asked for a team for it')
      expect(first).toContain('Draw the harbour.')
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      await run.write({ 'work/harbour/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    expect(await command(run, '/new-team Draw the harbour.')).toEqual({ kind: 'success', text: 'Request 1 is taken up.' })
    expect(await command(run, '/answer 7 Blue.')).toEqual({ kind: 'error', text: 'there is no post 7' })
    expect(await command(run, '/stop nobody'))
      .toEqual({ kind: 'error', text: 'nothing was stopped: there is no team, request or agent at work called "nobody"' })
    index.open()
    await over
    expect(await run.read('parts/whole/current/all.txt')).toContain('harbour\n')
  })

  it('says that nothing is worked on when that is so', async () => {
    const run = await colony()
    expect(await command(run, '/new-team Draw the harbour.'))
      .toEqual({ kind: 'error', text: 'No plan is being worked on. Write what you want as a message first.' })
  })
})

/** Gives attached pictures and files a place on this machine, all but one called `lost`. */
function keepsFiles(folder: string) {
  return class extends Service {
    constructor(ctx: Context) {
      super(ctx, 'attachments')
    }

    imageHostPath({ name = 'lost' }: { readonly name?: string }): string | undefined {
      return name === 'lost' ? undefined : join(folder, name)
    }

    fileHostPath({ name }: { readonly name: string }): string {
      return join(folder, name)
    }
  }
}

describe('a message typed to the first agent while a plan is worked on', { timeout: TIME }, () => {
  it('is taken up as a line at once, and that agent hears of it only when the plan is done', async () => {
    const { run, cast, index, over } = await started()
    cast.play('request-1', async function* (first) {
      expect(first).toContain('The streets are to be black.')
      yield call('take_on', { thing: 'maps', understood: 'Black streets.' })
      yield* handing('Black streets.')
    })
    type(run, text('The streets are to be black.'))
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the line is dealt with')
    expect(told(run)).not.toContain('black')
    index.open()
    await over
    expect(told(run)).toContain('While the teams were at work, the user wrote:\n\nThe streets are to be black.\n\nThis has been dealt with already: Request 1 is taken up.')
  })

  it('brings its pictures and files, and says so when one is not to be had', async () => {
    const { run, cast, index, over } = await started()
    await run.ctx.plugin(keepsFiles(run.folder))
    await run.write({ 'harbour.png': 'a picture', 'depths.csv': '1,2' })
    const attachmentId = brandString<AttachmentId>('sha256:1')
    const picture = (name: string): ContentBlock => ({ type: 'image', attachment: { attachmentId, name, mediaType: 'image/png', bytes: 9, width: 1, height: 1 } })
    cast.play('request-1', async function* (first) {
      expect(first).toContain('plan/requests/0001/harbour.png')
      expect(first).toContain('plan/requests/0001/depths.csv')
      yield call('take_on', { thing: 'maps', understood: 'The harbour as in the picture.' })
      yield* handing('Like the picture.')
    })
    type(run, text('Like that.'), picture('lost'))
    await until(async () => (await run.read('plan/PAGE.md')).includes('was not taken up'), 'the page names the first message')
    expect(await run.read('plan/PAGE.md')).toMatch(/- What you wrote at \d\d:\d\d was not taken up: what came .*\n {2}- Write it once more: “Like that\.”/)
    type(run, text('Like this.'), picture('harbour.png'), { type: 'file', attachment: { attachmentId, name: 'depths.csv', bytes: 3 } })
    await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the second is dealt with')
    index.open()
    await over
    expect(told(run)).toContain('Like that.\n\nThis has been dealt with already: It was not taken up: what came with these words is not kept as a file on this machine')
    expect(await run.read('plan/requests/0001/harbour.png')).toBe('a picture')
  })

  it('asks for what came with it to be made as it is shown, when it has no words or none that make a sentence', async () => {
    const { run, cast, index, over } = await started()
    await run.ctx.plugin(keepsFiles(run.folder))
    await run.write({ 'harbour.png': 'a picture' })
    const attachmentId = brandString<AttachmentId>('sha256:1')
    const picture: ContentBlock = { type: 'image', attachment: { attachmentId, name: 'harbour.png', mediaType: 'image/png', bytes: 9, width: 1, height: 1 } }
    const asked = (words: string, expected: string): Part => async function* (first) {
      expect(first).toContain(`The words are theirs.\n\n${words}\n\n`)
      expect(first).toContain(`# Expected results\n\n1. ${expected}\n\n`)
      yield call('take_on', { thing: 'harbour', understood: 'The harbour.' })
      yield* handing('The harbour.')
    }
    const shown = 'It is as what came with these words shows.'
    cast.play('request-1', asked('(No words, only what came with them.)', shown))
    cast.play('request-2', asked('???', shown))
    cast.play('request-3', asked('!!!', '!!!'))
    const done = async (times: number): Promise<boolean> => ((await run.read('plan/PAGE.md')).match(/- Done/g) ?? []).length === times
    type(run, picture)
    await until(() => done(1), 'the picture alone is dealt with')
    type(run, text('???'), picture)
    await until(() => done(2), 'the picture with three signs is dealt with')
    type(run, text('!!!'))
    await until(() => done(3), 'the three signs are dealt with')
    index.open()
    await over
    for (const [who, expected] of [['judge: request-1', shown], ['judge: request-2', shown], ['judge: request-3', '!!!']] as const) {
      expect(run.told(who)[0]).toContain(`# Expected results\n\n1. ${expected}\n`)
    }
  })

  it('is taken up when the work begins, when it came while that agent wrote the plan', async () => {
    const run = await colony()
    const { cast } = run
    const written = gate()
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    cast.play('planner', async function* () {
      yield* workUntilOpen(written)
      yield call('submit_plan')
    })
    cast.play('book-01', coverOf(run))
    cast.play('maps-01', handOver('Both maps.'))
    cast.play(/^judge: /, judge())
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'A question.', answer: 'They have none.' }) })
    const over = run.begin(TASK)
    await until(() => run.told('planner').length > 1, 'the plan is being written')
    type(run, text('Do the maps have colours?'))
    written.open()
    await over
    expect(await run.read('plan/PAGE.md')).toMatch(/\*\*Request 1\*\*.*: Do the maps have colours\?\n {2}- Answer: They have none\./)
    expect(told(run)).toContain('the user wrote:\n\nDo the maps have colours?\n\nThis has been dealt with already: Request 1 is taken up.')
  })

  it('is not taken up as well when that agent has read it, and is dealt with although that agent cannot be told of it', async () => {
    const { run, cast, index, over } = await started()
    const warn = vi.spyOn(run.ctx.logger, 'warn').mockImplementation(() => undefined)
    cast.play('request-1', async function* () { yield call('take_on', { understood: 'A question.', answer: 'The maps are done.' }) })
    type(run, text('Go on like this.'))
    for (const { id } of [...run.root.inbox.nextTurn]) run.root.inbox.remove(id)
    vi.spyOn(run.root, 'inject').mockImplementationOnce(() => { throw new Error('its session is closed') })
    type(run, text('How far are you?'))
    await until(async () => (await run.read('plan/PAGE.md')).includes('The maps are done.'), 'the second message is dealt with')
    index.open()
    await over
    expect(await run.read('plan/PAGE.md')).not.toContain('Go on like this.')
    expect(told(run)).not.toContain('the user wrote')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('a message of the user could not be taken up: its session is closed'))
  })
})
