import { setTimeout as sleep } from 'node:timers/promises'

import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, LlmFailure } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Config } from '../src/index.ts'
import { createOutages } from '../src/outage.ts'
import { MODEL_BACK_TEXT } from '../src/texts.ts'
import { call, colony, coverOf, handing, handOver, judge, PLAN, planner, say, takeDown, TASK, TIME, until } from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

// The real timer, which keeps how long it was asked to wait.
vi.mock('node:timers/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:timers/promises')>()
  return { ...real, setTimeout: vi.fn(real.setTimeout) }
})

afterEach(() => { vi.useRealTimers() })
afterEach(takeDown, TIME)

const ONE = brandString<SessionId>('one')
const OTHER = brandString<SessionId>('other')

/** Outages with what agents' Sessions record; only the fields that are read are there. */
function followed(pauseMs = 1) {
  const ctx = new Context()
  const outages = createOutages(ctx, pauseMs)
  const record = (id: SessionId, type: string, data: object): void => {
    ctx.emit('session/event', { id } as never, { type, data } as never)
  }
  return {
    outages,
    refused: (id: SessionId, message: string, code: BuiltinLlmFailureCode = 'QUOTA', status?: number): void => {
      const error: LlmFailure = status === undefined ? { message, code } : { message, code, status }
      record(id, 'turn/end', { reason: { kind: 'error', error } })
    },
    answered: (id: SessionId): void => { record(id, 'assistant/message', {}) },
    ended: (id: SessionId): void => { record(id, 'turn/end', { reason: { kind: 'completed' } }) },
    began: (id: SessionId): void => { record(id, 'turn/start', {}) },
  }
}

describe('a request to a model', () => {
  const canPass = (code: BuiltinLlmFailureCode, status?: number): boolean | undefined => {
    const { outages, refused } = followed()
    refused(ONE, 'no', code, status)
    return outages.of(ONE)?.canPass
  }

  it.each<[string, BuiltinLlmFailureCode, number?]>([
    ['the credit is used up', 'QUOTA', 402],
    ['too many are made at a time', 'RATE_LIMIT', 429],
    ['the provider is down', 'SERVER', 503],
    ['there is no connection', 'TRANSPORT'],
  ])('can be made again later when %s', (_why, code, status) => {
    expect(canPass(code, status)).toBe(true)
  })

  it.each<[string, BuiltinLlmFailureCode, number?]>([
    ['the conversation is too long', CONTEXT_WINDOW_EXCEEDED_CODE],
    ['it is not a valid one', 'INVALID_REQUEST'],
    ['its content is refused', 'CONTENT_REFUSED'],
    ['the provider calls it a bad one', 'HTTP_400', 400],
    ['the provider does not have the model', 'HTTP_404', 404],
    ['the provider calls it too large', 'HTTP_413', 413],
    ['the provider cannot read it', 'HTTP_422', 422],
  ])('is refused again when %s', (_why, code, status) => {
    expect(canPass(code, status)).toBe(false)
  })

  it('counts among the failures in a row of its agent until one is answered or a turn ends in another way', () => {
    const { outages, refused, answered, ended, began } = followed()
    refused(ONE, 'the first')
    refused(OTHER, 'of another agent')
    began(ONE)
    refused(ONE, 'the second')
    expect(outages.of(ONE)).toEqual({ times: 2, message: 'the second', canPass: true })
    answered(ONE)
    expect(outages.of(ONE)).toBeUndefined()
    expect(outages.of(OTHER)?.times).toBe(1)
    refused(ONE, 'the third')
    expect(outages.of(ONE)?.times).toBe(1)
    ended(ONE)
    expect(outages.of(ONE)).toBeUndefined()
  })

  it('is known not to be answered since the first that failed, until one of any agent is', () => {
    const { outages, refused, answered } = followed()
    const since = new Date(2026, 0, 1, 12, 0)
    vi.setSystemTime(since)
    refused(ONE, 'the credit is used up')
    vi.setSystemTime(new Date(2026, 0, 1, 12, 5))
    refused(OTHER, 'the provider is down', 'SERVER')
    // It says nothing about the requests of the others.
    refused(OTHER, 'the conversation is too long', CONTEXT_WINDOW_EXCEEDED_CODE)
    expect(outages.now).toEqual({ since, message: 'the provider is down' })
    answered(OTHER)
    expect(outages.now).toBeUndefined()
  })
})

describe('the pause before an agent is asked again', () => {
  /** How long each pause of a row is, in milliseconds. */
  const pauses = async (first: number): Promise<unknown[]> => {
    vi.mocked(sleep).mockClear()
    const outages = createOutages(new Context(), first)
    for (const times of [1, 2, 3, 4, 5, 6, 40]) await expect(outages.pause(ONE, times, AbortSignal.abort())).rejects.toThrow()
    return vi.mocked(sleep).mock.calls.map(([ms]) => ms)
  }

  it('is twice as long with every failure in a row, up to ten times the first one', async () => {
    expect(await pauses(30_000)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000])
  })

  it('is never longer than a timer can be', async () => {
    const first = Math.floor(MAX_TIMER_DELAY_MS / 3)
    expect(await pauses(first)).toEqual([first, 2 * first, ...Array<number>(5).fill(MAX_TIMER_DELAY_MS)])
  })

  it('passes, or ends when the work does', async () => {
    const work = new AbortController()
    await expect(createOutages(new Context(), 1).pause(ONE, 1, work.signal)).resolves.toBeUndefined()
    const pause = createOutages(new Context(), 60_000).pause(ONE, 1, work.signal)
    work.abort()
    await expect(pause).rejects.toThrow()
  })

  it('goes on when its model fails again meanwhile, which is not one more failure in a row, and ends once it answers', async () => {
    const { outages, refused, answered } = followed(60_000)
    refused(ONE, 'the first')
    const pause = outages.pause(ONE, 1, new AbortController().signal)
    refused(ONE, 'the second')
    refused(OTHER, 'the first')
    answered(OTHER)
    expect(outages.of(ONE)).toMatchObject({ times: 1, message: 'the second' })
    expect([outages.isPausing(ONE), outages.isPausing(OTHER), outages.pausing]).toEqual([true, false, 1])
    // At once, because the turn can end with the answer.
    answered(ONE)
    expect([outages.isPausing(ONE), outages.pausing]).toEqual([false, 0])
    refused(ONE, 'the third')
    expect(outages.of(ONE)?.times).toBe(1)
    const work = new AbortController()
    const next = outages.pause(ONE, 1, work.signal)
    await expect(pause).rejects.toThrow()
    expect(outages.isPausing(ONE)).toBe(true)
    work.abort()
    await expect(next).rejects.toThrow()
    expect(outages.isPausing(ONE)).toBe(false)
  })
})

/** A run of the plan with this part for the manager of the maps. */
async function maps(manager: (run: Colony) => Part, config: Partial<Config>): Promise<Colony> {
  const run = await colony(config)
  await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  run.cast.play('planner', planner)
  run.cast.play('book-01', coverOf(run))
  run.cast.play('maps-01', manager(run))
  run.cast.play(/^judge: /, judge())
  return run
}

const status = (run: Colony): Promise<string> => run.read('plan/results/STATUS.md')

const saysSo = async (run: Colony): Promise<boolean> =>
  run.has('plan/PAGE.md') && (await run.read('plan/PAGE.md')).includes('No model has answered since')

describe('an agent whose model cannot be asked', { timeout: TIME }, () => {
  it('goes on in its conversation once a model answers again', async () => {
    const heard: string[] = []
    const back: (() => void)[] = []
    const run = await maps(({ cast }) => async function* () {
      back.push(cast.refuse(/^maps-01$/))
      heard.push(yield call('look'))
      yield* handing('Both maps.')
    }, { outage: { pauseMs: 5, times: 1_000 } })
    // Its first request is refused, that of the other in the middle of its work.
    back.push(run.cast.refuse(/^book-01$/))
    const over = run.begin(TASK)
    await until(() => run.told('maps-01').length > 4 && run.told('book-01').length > 2, 'both were asked several times')
    await until(() => saysSo(run), 'the page says so')
    for (const end of back) end()
    await over
    expect(heard).toEqual([expect.stringContaining('Nothing new.')])
    // However often it was asked, it reads once why its turn had ended.
    expect(heard[0]?.split(MODEL_BACK_TEXT)).toHaveLength(2)
    expect([...run.cast.names.values()].filter(name => /^(book|maps)-/.test(name)).sort()).toEqual(['book-01', 'maps-01'])
    expect(await status(run)).toContain('maps/01: reached')
    expect(await run.read('plan/results/maps-01.md'))
      .toContain('## Its model could not be asked\n\n402: this request needs more credit than is left\n\nThat is 1 in a row.')
    expect(await saysSo(run)).toBe(false)
  })

  it('is replaced after so many failures in a row as are set', async () => {
    const run = await maps(() => handOver('Both maps.'), { outage: { pauseMs: 5, times: 2 } })
    run.cast.refuse(/^maps-01$/)
    run.cast.play('maps-01-2', handOver('Both maps.'))
    await run.begin(TASK)
    expect(run.told('maps-01')).toHaveLength(3)
    const record = await run.read('plan/results/maps-01.md')
    expect(record).toContain('## Stopped without handing over\n\nIts model could not be asked: 402: this request')
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is not asked again when its request was refused for what it holds, and whoever gave out its task hears why', async () => {
    const told: string[] = []
    const run = await maps(() => async function* () {
      told.push(yield call('divide', {
        found: 'Nothing.', finished: 'Two maps.', joins: 'both files lie in the folder',
        pieces: [
          { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
          { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
        ],
      }))
      while (!told.join('\n').includes('"maps-01/streets" handed over')) told.push(yield say('I wait.'))
      yield* handing('Both maps.')
    }, {})
    run.cast.play('maps-01/streets', async function* () {
      yield call('hire', { name: 'bridges', task: 'Draw the bridges.', expected: ['The bridges are there.'], inside: [] })
      told.push(yield say('I wait.'))
      yield* handing('The streets.')
    })
    run.cast.refuse(/rivers$/, new LlmError('the conversation is too long', CONTEXT_WINDOW_EXCEEDED_CODE))
    run.cast.refuse(/bridges$/, new LlmError('400: no such field', 'INVALID_REQUEST', { status: 400 }))
    await run.begin(TASK)
    expect(run.told('maps-01/rivers')).toHaveLength(1)
    expect(run.told('maps-01/streets/bridges')).toHaveLength(1)
    const all = told.join('\n')
    expect(all).toContain('Its model could not be asked: the conversation is too long')
    expect(all).toContain('give it out again with divide, and name "rivers" in `replaces`')
    expect(all).toContain('Its model could not be asked: 400: no such field')
    expect(all).toContain('give it out again with hire, and name "bridges" in `replaces`')
  })

  it('is asked for as long as is set, however many messages come for it meanwhile', async () => {
    const pauseMs = 300
    const run = await maps(() => handOver('Both maps.'), { outage: { pauseMs, times: 3 } })
    run.cast.refuse(/^maps-01$/)
    run.cast.play('maps-01-2', handOver('Both maps.'))
    const over = run.begin(TASK)
    await until(() => run.told('maps-01').length > 0, 'its model could not be asked')
    const since = performance.now()
    for (const text of ['The town is small.', 'It has a harbour.', 'It has a church.']) {
      const before = run.told('maps-01').length
      await run.drop({ to: 'maps-01', text })
      await until(() => run.told('maps-01').length > before, 'the message reached it')
    }
    await until(() => run.told('maps-01-2').length > 0, 'its task is given to somebody else')
    // A pause after the first failure, one twice as long after the second and one four times as long after the third.
    expect(performance.now() - since).toBeGreaterThan(7 * pauseMs - 50)
    await over
  })

  it('is asked about its open task as always once a message has brought it back during the pause and its model answered', async () => {
    let asked = ''
    const run = await maps(({ cast }) => async function* () {
      const back = cast.refuse(/^maps-01$/)
      void until(() => run.told('maps-01').length > 1, 'its model could not be asked').then(async () => {
        back()
        await run.drop({ to: 'maps-01', text: 'The town is small.' })
      })
      expect(yield call('look')).toContain('The town is small.')
      asked = yield say('I stop here.')
      yield* handing('Both maps.')
    }, { outage: { pauseMs: 3_600_000, times: 4 } })
    await run.begin(TASK)
    expect(asked).toContain('Your task is still open')
    expect(run.told('maps-01').join('\n')).not.toContain(MODEL_BACK_TEXT)
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('does not hold up the end of the work', async () => {
    const run = await maps(() => handOver('Both maps.'), { outage: { pauseMs: 3_600_000, times: 4 } })
    run.cast.refuse(/^maps-01$/)
    const over = run.begin(TASK)
    const record = 'plan/results/maps-01.md'
    await until(async () => run.has(record) && (await run.read(record)).includes('It is asked again after a pause.'), 'the pause has begun')
    expect(await run.line('/stop maps')).toBe('Stopped: maps.')
    await over
    expect(run.told('maps-01')).toHaveLength(1)
  })
})

describe('a judge whose model cannot be asked', { timeout: TIME }, () => {
  it('leaves its place to a fresh one, and the maker hears nothing of it', async () => {
    const run = await maps(() => handOver('Both maps.'), { outage: { pauseMs: 5, times: 1_000 } })
    const back = run.cast.refuse(/^judge: maps-01$/)
    const over = run.begin(TASK)
    await until(() => run.told('judge: maps-01').length > 2, 'several were asked')
    back()
    await over
    expect([...run.cast.names.values()].filter(name => name === 'judge: maps-01').length).toBeGreaterThan(2)
    expect(run.told('maps-01').join('\n')).not.toContain('402')
    expect(await status(run)).toContain('maps/01: reached')
  })

  it('is at work all the same, so that nobody who waits for it is told that the work stands still', async () => {
    const run = await maps(() => async function* () {
      let told = yield call('divide', {
        found: 'Nothing.', finished: 'Two maps.', joins: 'both files lie in the folder',
        pieces: [
          { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
          { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
        ],
      })
      while (!told.includes('nothing you had given out is at work any more')) told = yield say('I wait.')
      yield* handing('Both maps.')
    }, { stillMs: 100, outage: { pauseMs: 1_000, times: 4 } })
    run.cast.play(/^maps-01\//, handOver('It is drawn.'))
    const back = run.cast.refuse(/^judge: maps-01\/rivers$/)
    const over = run.begin(TASK)
    await until(() => run.told('judge: maps-01/rivers').length > 0, 'the judge was asked')
    back()
    await over
    expect(run.told('maps-01').join('\n')).not.toContain('Nobody is at work on anything any more')
    expect([...run.cast.names.values()]).not.toContain('maps-01-2')
  })

  it('leaves the hand-over undecided when that lasts, and the maker hands over again', async () => {
    const back: (() => void)[] = []
    const run = await maps(({ cast }) => async function* () {
      back.push(cast.refuse(/^judge: maps-01$/))
      expect(yield* handing('Both maps.')).toContain('could not be reviewed: Subagent failure (code: QUOTA; HTTP status: 402)')
      for (const end of back) end()
      yield* handing('Both maps.')
    }, { outage: { pauseMs: 5, times: 1 } })
    await run.begin(TASK)
    // Two judges for each of the two looks it takes, and the one that answers.
    expect(run.told('judge: maps-01').filter(text => text.includes('# Expected results'))).toHaveLength(5)
    expect(await status(run)).toContain('maps/01: reached')
  })
})
