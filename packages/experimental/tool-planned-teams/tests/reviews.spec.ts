import { copyFile, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'

import type { Config } from '../src/index.ts'
import { AS_IT_IS_TEXT, COMMAND_RUNS_TEXT } from '../src/texts.ts'
import { removeLocked } from '../src/versions.ts'
import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, LONG_PLAN, PLAN, planner, say, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Act, Colony, Findings, Gate, Part } from './colony-fixture.ts'

vi.mock('node:fs/promises', { spy: true })

afterEach(async () => {
  vi.resetAllMocks()
  await takeDown()
}, TIME)

/** The functions of the file system as they are, for a test that lets one of them wait or fail. */
const actual = (): Promise<typeof import('node:fs/promises')> => vi.importActual('node:fs/promises')

/** A run of the plan with these parts for the two managers; every judge finds everything met unless a test says so. */
async function run(
  parts: { readonly maps: (run: Colony) => Part; readonly book?: (run: Colony) => Part }, config: Partial<Config> = {},
): Promise<Colony> {
  const made = await colony(config)
  await made.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
  made.cast.play('planner', planner)
  made.cast.play('book-01', (parts.book ?? coverOf)(made))
  made.cast.play('maps-01', parts.maps(made))
  return made
}

const status = (made: Colony): Promise<string> => made.read('plan/results/STATUS.md')

/** A joining command that puts every part into one file and says so. */
const ALL = 'for part in "$PARTS"/*; do cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): 1 file"; done\n'

/** A joining command that leaves out every part but the cover. */
const ONLY_COVER = 'cat "$PARTS/book"/*.txt >> "$WHOLE/all.txt"; echo "joined book: 1 file"\n'

/** A joining command that waits while the run folder has a file `hold`, says so with a file `joining`, and fails over a broken part. */
const SLOW = `run="$WHOLE/../../.."
if [ -e "$run/hold" ]; then touch "$run/joining"; while [ -e "$run/hold" ]; do sleep 0.02; done; rm "$run/joining"; fi
if grep -q broken "$PARTS"/*/*.txt; then echo "a part is broken"; exit 3; fi
${ALL}`

/** Why a part that the joining command leaves out is given up when nobody changes the command. */
const NOBODY_MENDS = 'its part does not come into the whole, and nobody works for team "book", which makes the joining command'

/** The cover with a joining command of the test's own. */
const covers = (join: string) => (made: Colony): Part =>
  handOver('The cover.', () => made.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': join }))

/** One more goal of the team that makes the whole, whose manager hands over once something is so. */
async function bookGoesOn(made: Colony, goalNumber: number, holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  await made.write({ [`plan/teams/book/goals/0${goalNumber}-order.md`]: goal('The order.', 'It is in order.') })
  made.cast.play(`book-0${goalNumber}`, handOver('The order.', () => until(holds, what)))
}

/** The steps of an agent that works on until it is told this, however many steps that takes. Gives back what it was told then. */
async function* worksUntil(words: string): AsyncGenerator<Act, string, string> {
  let told = ''
  while (!told.includes(words)) told = yield call('look')
  return told
}

/** Whether the part of a place waits because the joining command does not bring it in. */
const waits = (made: Colony, name: string) => async (): Promise<boolean> =>
  made.has(`plan/results/${name}.md`) && (await made.read(`plan/results/${name}.md`)).includes('## Its part did not come into the whole')

/** The goal of the maps in two pieces, for one agent each. */
const BOTH = {
  found: 'Nothing.', finished: 'Two maps.', joins: 'side by side', pieces: [
    { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
    { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
  ],
}

/** A request for blue rivers given out as one piece. */
const rivers = {
  found: 'One map.', finished: 'Blue rivers.', pieces: [{ name: 'rivers', what: 'Blue rivers.', answers: [1], inside: ['the rivers'] }],
}

/** A judge that says that it is fine and gives no report. */
const silent: Part = async function* () { while (true) yield say('It is fine.') }

/** A judge that names one picture. */
const naming = (path: string, findings: Findings = {}): Part => async function* (first, tools) {
  const steps = judge(findings)(first, tools)
  for (let step = await steps.next(''); step.done !== true; step = await steps.next('')) {
    const act = step.value
    const reports = 'args' in act && act.tool === 'structured_output'
    yield reports ? { ...act, args: { ...act.args, pictures: [{ path, shows: 'the maps' }] } } : act
  }
}

describe('a hand-over', { timeout: TIME }, () => {
  it('goes in when it is nearer to what was asked, and its maker goes on with what is open', async () => {
    const made = await run({
      maps: made => async function* () {
        const open = yield* handing('The streets.')
        expect(open).toContain('There is a map of the rivers.')
        expect(open).toContain('Make number 2.')
        expect(await made.read('parts/maps/current/maps.txt')).toBe('maps\n')
        await made.write({ 'work/maps/rivers.txt': 'rivers\n' })
        yield* handing('Both maps.')
      },
    })
    made.cast.play('judge: maps-01', judge({ open: [2], nearer: true }))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/maps/current/rivers.txt')).toBe('rivers\n')
    expect(await made.read('parts/maps/1/maps.txt')).toBe('maps\n')
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('does not go in when what was there before is nearer to what was asked, although it has everything that was asked for', async () => {
    const made = await run({
      maps: made => async function* () {
        yield* handing('A sketch.')
        expect(made.has('parts/maps/current')).toBe(false)
        yield* handing('The streets.')
        await made.write({ 'work/maps/maps.txt': 'maps without names\n' })
        const lost = yield* handing('Both maps.')
        expect(lost).toContain('it has what was asked for, and something good that was there before is lost')
        expect(lost).toMatch(/It did not go in: the version before, `parts\/maps\/\d\/`, is nearer to what was asked for\./)
        expect(await made.read('parts/maps/current/maps.txt')).toBe('maps\n')
        await made.write({ 'work/maps/maps.txt': 'maps with names\n' })
        yield* handing('Both maps, with the names.')
      },
    })
    made.cast.play('judge: maps-01', judge({ open: [1, 2], nearer: false }))
    made.cast.play('judge: maps-01', judge({ open: [2], nearer: true }))
    made.cast.play('judge: maps-01', judge({ nearer: false }))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps with names\n')
  })

  it('is accepted with what no judge can tell from there, which then stands on the page', async () => {
    const made = await run({ maps: () => handOver('Both maps.') })
    made.cast.play('judge: maps-01', judge({ unseen: [2] }))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
    expect(await made.read('plan/PAGE.md')).toContain('No judge could see whether this is met: There is a map of the rivers.')
  })

  it('is not accepted by a judge who could see nothing of it', async () => {
    const made = await run({
      maps: made => async function* () {
        const blind = yield* handing('Both maps.')
        expect(blind).toContain('could not tell from there whether it has what was asked for')
        expect(made.has('parts/maps/current')).toBe(false)
        yield* handing('Both maps, in maps.txt.')
      },
    })
    made.cast.play('judge: maps-01', judge({ unseen: [1, 2], nearer: true }))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('of a folder without a file is an answer, which is judged without a version', async () => {
    const made = await colony()
    await made.write(PLAN)
    await mkdir(join(made.folder, 'work/maps/drafts'), { recursive: true })
    made.cast.play('planner', planner)
    made.cast.play('book-01', covers(`for part in "$PARTS"/*; do
  if ls "$part"/*.txt > /dev/null 2>&1; then cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): 1 file"; fi
done
`)(made))
    made.cast.play('maps-01', async function* () { yield* handing('The town has neither streets nor rivers.', 'in this account') })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
    expect(made.told('judge: maps-01')[0]).toContain('# Where the maker says the result is\n\nin this account')
    expect(made.told('judge: maps-01')[0]).not.toContain('The version handed over is')
    expect(made.has('parts/maps/current')).toBe(false)
  })

  it('is judged by another judge when the first gives no report', async () => {
    const made = await run({ maps: () => handOver('Both maps.') })
    made.cast.play('judge: maps-01', async function* () { yield say('It is fine.'); yield say('It is fine.') })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('comes back to its maker undecided when one judge says nothing at all and the next reports on a part of the task only', async () => {
    const made = await run({
      maps: () => async function* () {
        const back = yield* handing('Both maps.')
        expect(back).toContain('could not be reviewed: the judge ended (completed) without a report on every expected result.')
        expect(back).toContain('Nothing was decided about your work.')
        yield* handing('Both maps.')
      },
    })
    made.cast.play('judge: maps-01', async function* () { while (true) yield say('') })
    made.cast.play('judge: maps-01', async function* () {
      const results = [{ found: 'I saw it.', stands: 'met' }]
      yield call('structured_output', { results, nearer: true, fixes: [], evidence: 'I opened it.' })
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(made.told('judge: maps-01').filter(told => told.includes('# Expected results'))).toHaveLength(3)
    expect(await made.read('plan/results/maps-01.md')).toMatch(/## Review failed[^]*## Judge: reached/)
    expect(await status(made)).toContain('maps/01: reached')
  })
})

describe('a hand-over of a thing that has no whole around it', { timeout: TIME }, () => {
  it('is judged where its maker says it is and needs no folder, whoever opened its team and also when it is taken as it is', async () => {
    const made = await colony()
    const { 'plan/PROJECT.md': project, 'plan/teams/maps/goals/01-maps.md': goals } = PLAN
    await made.write({
      'plan/PROJECT.md': project,
      'plan/teams/maps/TEAM.md': 'What there is to know about the maps.\n',
      'plan/teams/maps/goals/01-maps.md': goals,
      'plan/teams/maps/goals/02-names.md': goal('The names.', 'Every street has its name.'),
    })
    made.cast.play('planner', planner)
    made.cast.play('maps-01', async function* () { yield* handing('Both are described.', 'maps.md') })
    made.cast.play('maps-02', async function* () { yield* workUntilOpen(gate()) })
    made.cast.play('request-1', async function* () {
      const taken = yield call('take_on', { thing: 'roads', understood: 'How old each road is.' })
      expect(taken).not.toContain('You work in')
      yield* handing('The age of each road.', 'roads.md')
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.told('maps-02').length > 0, 'the names are at work')
    await made.line('Find out how old each road is.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('- Done'), 'the roads are done')
    expect(await made.line('/accept maps')).toContain('What maps-02 has now is taken as it is.')
    await over
    expect(made.told('judge: maps-01').join('\n')).toContain('maps.md')
    expect(made.told('judge: maps-01').join('\n')).not.toContain('# The whole')
    expect(made.told('judge: maps-02')).toEqual([])
    expect(await made.read('plan/teams/roads/TEAM.md')).not.toContain('part:')
    expect(await status(made)).toMatch(/maps\/01: reached[^]*maps\/02: reached/)
  })
})

describe('a hand-over that no judge gets', { timeout: TIME }, () => {
  it('comes back when there is no folder to make a version of', async () => {
    const made = await colony()
    await made.write(PLAN)
    made.cast.play('planner', planner)
    made.cast.play('book-01', coverOf(made))
    made.cast.play('maps-01', async function* () {
      const back = yield* handing('Both maps.')
      expect(back).toContain('the folder `work/maps/` could not be copied as a version of your team\'s part (it does not exist)')
      await made.write({ 'work/maps/maps.txt': 'maps\n' })
      yield* handing('Both maps.')
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
  })

  it('ends its goal, or goes back to whoever gave it out, when the team that makes the whole has given up', async () => {
    const handedOver = async (name: string): Promise<boolean> =>
      made.has(`plan/results/${name}.md`) && (await made.read(`plan/results/${name}.md`)).includes('## Handed over')
    const stopped = gate()
    const made: Colony = await run({
      book: () => async function* () {
        yield* workUntilOpen(stopped)
        yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'There is no paper.' })
      },
      maps: () => handOver('Both maps.'),
    })
    await made.write({ ...LONG_PLAN, 'work/index/index.txt': 'index\n' })
    made.cast.play('index-01', async function* () {
      const pieces = [{ name: 'pages', what: 'The number of each page.', answers: [1], inside: ['the numbers'] }]
      const told = yield call('divide', { found: 'Nothing.', finished: 'An index.', pieces })
      expect(told).toContain('"index-01/pages" stopped without handing over; its task is open.')
      expect(told).toContain('the goal list of team "book", which makes it, ended without one.')
      yield call('handover', { account: 'The numbers are there.', where: 'nowhere', cannot: 'There is no book.' })
    })
    made.cast.play('index-01/pages', handOver('The numbers.'))
    made.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    const over = made.begin(TASK)
    await until(() => made.told('maps-01').length > 0, 'the maps are at work')
    await made.line('Draw the rivers in blue.')
    for (const name of ['maps-01', 'index-01/pages', 'request-1']) await until(() => handedOver(name), `${name} has handed over`)
    await made.line('/stop 1')
    stopped.open()
    await over
    const ended = await status(made)
    expect(ended).toMatch(/maps\/01: stopped: .*no accepted version: the goal list of team "book", which makes it, ended without one/)
    expect(ended).toMatch(/index\/01: stopped: .*There is no book\./)
    // What the user stopped stays as it was: its manager hears nothing, and its record ends there.
    expect(made.told('request-1')).toHaveLength(3)
    expect(await made.read('plan/results/request-1.md')).toMatch(/## Not judged\n\nthe whole has no accepted version: .*\n\n$/)
    expect(made.cast.heard.filter(one => one.who.startsWith('judge: '))).toEqual([])
  })

  it('is no failed review when the plugin is unloaded while it waits for the whole, and its goal can be taken up again', async () => {
    const made = await run({ book: () => async function* () { yield* workUntilOpen(gate()) }, maps: () => handOver('Both maps.') })
    const record = (): Promise<string> => made.read('plan/results/maps-01.md').catch(() => '')
    void made.begin(TASK)
    await until(async () => (await record()).includes('## Handed over'), 'the maps are handed over')
    await made.ctx.fiber.dispose()
    expect(await record()).not.toContain('## Review failed')
    expect(await status(made)).toContain('maps/01: at work (maps-01)')
    const page = async (): Promise<boolean> => (await made.read('plan/PAGE.md')).includes('What is still open here can be continued.')
    await until(page, 'the page says that the work can go on')
  })

  it('is dropped when its task ends while it is in line', async () => {
    const looking = gate()
    const made = await run({
      maps: () => async function* () {
        let back = yield call('divide', BOTH)
        while (!back.includes('"maps-01/streets" handed over')) back = yield say('I wait.')
        yield* handing('Both maps.')
      },
    }, { judgeSeats: 1 })
    made.cast.play('maps-01/streets', handOver('The streets.'))
    made.cast.play('maps-01/rivers', async function* () {
      await until(() => made.told('judge: maps-01/streets').length > 0, 'a judge has the streets')
      yield* handing('The rivers.')
    })
    made.cast.play('judge: maps-01/streets', async function* (first, tools) {
      yield* workUntilOpen(looking)
      yield* judge()(first, tools)
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    const record = (): Promise<string> => made.read('plan/results/maps-01/rivers.md').catch(() => '')
    await until(async () => (await record()).includes('## Handed over'), 'the rivers are in line')
    expect(await made.line('/stop maps-01/rivers')).toBe('Stopped: maps-01/rivers.')
    looking.open()
    await over
    expect(made.told('judge: maps-01/rivers')).toEqual([])
    expect(made.told('maps-01').join('\n')).toContain('"maps-01/rivers"')
  })
})

describe('a hand-over with a judge', { timeout: TIME }, () => {
  it('goes nowhere when its task ends meanwhile, whether the judge reports on it or not', async () => {
    const { run: made, cast, index, over } = await started()
    for (const [number, report] of [[1, judge()], [2, silent]] as const) {
      const stopped = gate()
      cast.play(`request-${number}`, async function* () {
        yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
        yield* handing('Blue rivers.')
      })
      const late: Part = async function* (first, tools) {
        await until(() => stopped.isOpen(), 'the request is stopped')
        yield* report(first, tools)
      }
      cast.play(`judge: request-${number}`, late)
      cast.play(`judge: request-${number}`, late)
      await made.line('Draw the rivers in blue.')
      await until(() => made.told(`judge: request-${number}`).length > 0, 'a judge has it')
      await made.line(`/stop ${number}`)
      stopped.open()
      const record = async (): Promise<string> => made.read(`plan/results/request-${number}.md`)
      await until(async () => (await record()).includes('## Judged after its work ended'), 'the judge is done')
      expect((await record()).includes('without a report on every expected result')).toBe(report === silent)
      expect(made.told(`request-${number}`)).toHaveLength(3)
    }
    index.open()
    await over
    expect(await made.read('parts/INDEX.md')).toMatch(/maps[^\n]*maps-01/)
    expect((await readdir(join(made.folder, 'parts/maps'))).filter(name => /^\d+$/.test(name))).toEqual(['1'])
    expect((await made.read('plan/PAGE.md')).match(/You stopped it/g)).toHaveLength(2)
  })

  it('whose maker\'s conversation is shortened meanwhile concerns whoever gave it out only when something stays open', async () => {
    const seen: string[] = []
    const made = await run({
      maps: () => async function* () {
        let told = yield call('divide', BOTH)
        while (!told.includes('nothing you had given out is at work any more')) {
          seen.push(told)
          told = yield say('I wait.')
        }
        seen.push(told)
        yield* handing('Both maps.')
      },
    })
    for (const { name } of BOTH.pieces) {
      made.cast.play(`maps-01/${name}`, async function* () {
        const session = made.ctx.agents.get(made.idOf(`maps-01/${name}`))?.session
        made.cast.play(`judge: maps-01/${name}`, async function* (first, tools) {
          // The conversation of the maker ends in a summary while its hand-over is with the judge.
          session?.append('compaction/end', { compactionId: brandString<CompactionId>('c1'), turn: null })
          yield* judge(name === 'streets' ? {} : { open: [1] })(first, tools)
        })
        yield* handing('A map.')
        yield* handing('A map, once more.')
      })
    }
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    const told = seen.join('\n')
    expect(told).toContain('"maps-01/rivers" has worked for so long that its conversation was shortened to a summary')
    expect(told).not.toContain('"maps-01/streets" has worked for so long')
    expect(await made.read('plan/results/maps-01/streets.md')).toContain('## Conversation shortened')
  })

  it('comes back when the version could not be kept', async () => {
    const made = await run({
      maps: () => async function* () {
        expect(yield* handing('Both maps.')).toContain('could not be copied')
        yield* handing('Both maps.')
      },
    })
    made.cast.play('judge: maps-01', async function* (first, tools) {
      await removeLocked(join(made.folder, 'parts/maps/1'))
      yield* judge()(first, tools)
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('plan/results/maps-01.md')).toContain('## Version not kept')
    expect(await status(made)).toContain('maps/01: reached')
  })
})

describe('a joining command', { timeout: TIME }, () => {
  it('that fails sends the hand-over back with what it printed', async () => {
    const made = await run({
      book: made => async function* () {
        await made.write({ 'work/book/cover.txt': 'cover\n', 'work/book/join.sh': 'echo "no glue"; exit 3\n' })
        const back = yield* handing('The cover.')
        expect(back).toContain('no glue')
        await made.write({ 'work/book/join.sh': ALL })
        yield* handing('The cover.')
      },
      maps: () => handOver('Both maps.'),
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
    expect(made.told('judge: book-01')).toHaveLength(2)
  })

  it('that fails once the work on a part has been stopped brings nobody back to it', async () => {
    const dealtWith = gate()
    const made = await run({
      book: covers(SLOW),
      maps: made => handOver('Both maps.', async () => {
        await until(() => made.told('book-02').length > 0, 'the cover is in')
        await made.write({ 'work/maps/maps.txt': 'broken\n', hold: '' })
      }),
    })
    await bookGoesOn(made, 2, () => dealtWith.isOpen(), 'the maps are dealt with')
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.has('joining'), 'the maps are on their way into the whole')
    expect(await made.line('/stop maps-01')).toContain('Stopped: maps-01.')
    await rm(join(made.folder, 'hold'))
    const record = (): Promise<string> => made.read('plan/results/maps-01.md')
    await until(async () => (await record()).includes('## The parts did not go together'), 'the command has failed')
    dealtWith.open()
    await over
    expect(await status(made)).toMatch(/maps\/01: stopped: .*the user stopped it/)
    expect(made.told('maps-01')).toHaveLength(2)
  })

  it('that leaves a part out is given to the team that makes it, and the part waits', async () => {
    const made = await run({
      book: covers(ONLY_COVER),
      maps: made => async function* () {
        await until(async () => made.has('parts/INDEX.md'), 'the cover is in')
        yield* handing('Both maps.')
      },
    })
    made.cast.play('request-1', async function* (first) {
      expect(first).toContain('joined maps')
      await made.write({ 'work/book/join.sh': ALL })
      yield* handing('The command brings in every part.')
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('that never brings a part in ends the goal of that part, once the team that makes it was asked for it', async () => {
    const made = await run({
      book: covers(ONLY_COVER),
      maps: made => async function* () {
        await until(async () => made.has('parts/INDEX.md'), 'the cover is in')
        yield* handing('Both maps.')
      },
    }, { goalAttempts: 1 })
    made.cast.play('request-1', handOver('Nothing is wrong with the command.'))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain(NOBODY_MENDS)
    expect(made.told('judge: maps-01')).toEqual([])
  })

  it('that leaves a part out is given to whoever is at work for the team that makes it', async () => {
    const made = await run({
      book: covers(ONLY_COVER),
      maps: made => handOver('Both maps.', () => until(() => made.told('book-02').length > 0, 'the order is at work')),
    })
    await made.write({ 'plan/teams/book/goals/02-order.md': goal('The order of the parts.', 'The parts are in order.') })
    made.cast.play('book-02', async function* () {
      yield* worksUntil('joined maps')
      await made.write({ 'work/book/join.sh': ALL })
      yield* handing('The order.')
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
    expect(made.told('request-1')).toEqual([])
  })

  it('that changes while a judge looks is run once more: what it leaves out waits, and what does not go together comes back', async () => {
    const [first, second] = [gate(), gate()]
    const made = await run({
      maps: made => async function* () {
        await made.write({ 'work/maps/wide.txt': 'a wide map\n' })
        expect(yield* handing('Both maps.')).toContain('the maps are too wide')
        await rm(join(made.folder, 'work/maps/wide.txt'))
        yield* handing('Both maps, narrow.')
      },
    })
    await made.write({
      'plan/teams/book/goals/02-order.md': goal('The order.', 'It is in order.'),
      'plan/teams/book/goals/03-all.md': goal('Every part.', 'Every part is there.'),
      'plan/teams/book/goals/04-width.md': goal('One width.', 'No map is wider than a page.'),
    })
    /** A judge of the maps that looks until this version of the cover is in. */
    const lookingUntil = (version: number, looks: Gate): Part => async function* (told, tools) {
      looks.open()
      await until(async () => (await made.read('parts/INDEX.md')).includes(`version ${version}`), `version ${version} of the cover is in`)
      yield* judge()(told, tools)
    }
    /** A manager of the cover that hands over this command once something is so. */
    const commandOnce = (holds: () => boolean | Promise<boolean>, what: string, command: string): Part =>
      handOver('The command.', async () => {
        await until(holds, what)
        await made.write({ 'work/book/join.sh': command })
      })
    made.cast.play('judge: maps-01', lookingUntil(2, first))
    const narrow = `if [ -e "$PARTS/maps/wide.txt" ]; then echo "the maps are too wide"; exit 3; fi; ${ALL}`
    made.cast.play('book-02', commandOnce(() => first.isOpen(), 'a judge has the maps', ONLY_COVER))
    made.cast.play('book-03', commandOnce(waits(made, 'maps-01'), 'the maps wait', ALL))
    made.cast.play('judge: maps-01', lookingUntil(4, second))
    made.cast.play('book-04', commandOnce(() => second.isOpen(), 'a judge has the maps again', narrow))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
  })

  it('whose folder cannot be removed sends the hand-over back without a finding', async () => {
    const { rm: remove } = await actual()
    const made = await run({
      maps: () => async function* () {
        expect(yield* handing('Both maps.')).toContain('Your hand-over could not be reviewed: EBUSY: resource busy')
        vi.mocked(rm).mockReset()
        yield* handing('Both maps.')
      },
    })
    made.cast.play('judge: maps-01', async function* (first, tools) {
      const whole = /it is in the whole in `([^`]+)\/`/.exec(first)?.[1] ?? ''
      vi.mocked(rm).mockImplementation(async (path, options) => {
        if (path === join(made.folder, whole)) throw new Error('EBUSY: resource busy')
        await remove(path, options)
      })
      yield* judge({ open: [1] })(first, tools)
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('plan/results/maps-01.md')).toContain('## Review failed')
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('that no longer brings in a part it had before is not taken', async () => {
    const made = await colony()
    await made.write({
      ...PLAN,
      'work/maps/maps.txt': 'maps\n',
      'plan/teams/book/goals/02-order.md': goal('The maps come first.', 'The maps come first.'),
    })
    made.cast.play('planner', planner)
    made.cast.play('book-01', coverOf(made))
    made.cast.play('maps-01', handOver('Both maps.'))
    made.cast.play('book-02', async function* () {
      await until(async () => (await made.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
      await made.write({ 'work/book/join.sh': 'cat "$PARTS/book"/*.txt >> "$WHOLE/all.txt"; echo "joined book: 1 file"\n' })
      const back = yield* handing('The maps first.')
      expect(back).toContain('maps')
      await made.write({
        'work/book/join.sh': 'for part in maps book; do cat "$PARTS/$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $part: 1 file"; done\n',
      })
      yield* handing('The maps first.')
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('maps\ncover\n')
    expect(await status(made)).toContain('book/02: reached')
  })
})

describe('a joining command that was to be mended', { timeout: TIME }, () => {
  it('changes nothing when its request is stopped while it runs, and the part it was to bring in is given up', async () => {
    const dealtWith = gate()
    const made = await run({ book: covers(ONLY_COVER), maps: () => handOver('Both maps.') })
    await made.write({ ...LONG_PLAN, 'work/index/index.txt': 'index\n' })
    made.cast.play('index-01', async function* () { yield* workUntilOpen(dealtWith) })
    made.cast.play('request-1', handOver('It brings in every part.', () => made.write({ 'work/book/join.sh': SLOW, hold: '' })))
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.has('joining'), 'the new command runs')
    expect(await made.line('/stop 1')).toBe('Stopped: request 1.')
    await until(async () => (await status(made)).includes(NOBODY_MENDS), 'the maps are given up')
    await rm(join(made.folder, 'hold'))
    const record = (): Promise<string> => made.read('plan/results/request-1.md')
    await until(async () => /## (Judged after its work ended|Not judged)/.test(await record()), 'the command has ended')
    await made.line('/stop index')
    dealtWith.open()
    await over
    expect(made.told('request-1')).toHaveLength(2)
    expect(made.told('judge: maps-01')).toEqual([])
    expect(await made.read('parts/INDEX.md')).toContain('"book": version 1,')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\n')
  })
})

describe('a part that waits for the joining command', { timeout: TIME }, () => {
  it('is passed over when its work has ended by then', async () => {
    const stopped = gate()
    const made = await run({
      book: covers(ONLY_COVER),
      maps: made => handOver('Both maps.', () => until(() => made.told('book-02').length > 0, 'the order is at work')),
    })
    await bookGoesOn(made, 2, () => stopped.isOpen(), 'the maps are stopped')
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(waits(made, 'maps-01'), 'the maps wait')
    expect(await made.line('/stop maps-01')).toContain('Stopped: maps-01.')
    stopped.open()
    await over
    // The command leaves the maps out as before, which nobody minds any more.
    expect(made.told('book-02')).toHaveLength(2)
    expect(await status(made)).toContain('book/02: reached')
    expect(await made.read('plan/results/maps-01.md')).toContain('## Not judged')
    expect(made.told('maps-01')).toHaveLength(2)
  })

  it('has to be made again when its folder is gone by then', async () => {
    const gone = gate()
    const made = await run({
      book: covers(ONLY_COVER),
      maps: made => async function* () {
        await until(() => made.told('book-02').length > 0, 'the order is at work')
        let told = yield* handing('Both maps.')
        while (!told.includes('could not be copied as a version of your team\'s part')) told = yield say('I wait.')
        await made.write({ 'work/maps/maps.txt': 'new maps\n' })
        yield* handing('Both maps.')
      },
    })
    await bookGoesOn(made, 2, () => gone.isOpen(), 'the folder of the maps is gone')
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(waits(made, 'maps-01'), 'the maps wait')
    await rm(join(made.folder, 'work/maps'), { recursive: true })
    await made.write({ 'work/book/join.sh': ALL })
    gone.open()
    await over
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nnew maps\n')
  })

  it('is judged by itself when a planner takes the whole out of the plan', async () => {
    const made = await run({ book: covers(ONLY_COVER), maps: () => handOver('Both maps.') })
    made.cast.play('planner: goal lists ended', async function* () {
      await until(waits(made, 'maps-01'), 'the maps wait')
      await rm(join(made.folder, 'plan/WHOLE.md'))
      yield call('submit_plan')
    })
    made.cast.play('request-1', handOver('There is no command any more.', () =>
      until(async () => (await status(made)).includes('maps/01: reached'), 'the maps are done')))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
    expect(made.told('judge: maps-01')[0]).not.toContain('The version handed over is')
    expect(made.has('parts/maps/current')).toBe(false)
  })
})

describe('a version whose joining command runs', { timeout: TIME }, () => {
  it('is judged with nothing said of what the whole is when a planner takes the whole out of the plan meanwhile', async () => {
    const made = await run({ book: covers(SLOW), maps: () => handOver('Both maps.') })
    const called = gate()
    made.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'names', understood: 'The names of the rivers.' })
      await made.write({ 'work/names/names.txt': 'names\n' })
      await until(async () => called.isOpen() && (await status(made)).includes('- maps/01: reached'), 'the maps are in')
      await made.write({ hold: '' })
      yield* handing('The names.')
    })
    made.cast.play('planner: goal lists ended', async function* () {
      called.open()
      await until(() => made.has('joining'), 'the names are being brought in')
      await rm(join(made.folder, 'plan/WHOLE.md'))
      await made.write({ 'plan/teams/maps/goals/02-names.md': goal('The names.', 'Every street has its name.') })
      yield call('submit_plan')
    })
    // It starts once the plan has been changed.
    made.cast.play('maps-02', async function* () {
      await rm(join(made.folder, 'hold'))
      yield* workUntilOpen(gate())
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.told('maps-01').length > 0, 'the maps are at work')
    await made.line('Write down the names of the rivers.')
    await until(() => made.told('judge: request-1').length > 0, 'a judge has the names')
    const [first] = made.told('judge: request-1')
    expect(first).toContain('The version handed over is')
    expect(first).not.toContain('# What the whole is')
    expect(await made.line('/stop maps')).toContain('maps')
    await over
  })
})

describe('what the user takes as it is', { timeout: TIME }, () => {
  it('still has to go together with the other parts, which its maker sees to, and no judge looks at it', async () => {
    const begun = gate()
    const made = await run({
      book: covers(SLOW),
      maps: made => async function* () {
        await made.write({ 'work/maps/maps.txt': 'half a map, and a broken one\n' })
        begun.open()
        expect(yield* worksUntil('a part is broken')).toContain(AS_IT_IS_TEXT)
        await made.write({ 'work/maps/maps.txt': 'half a map\n' })
        yield call('handover', { account: 'Half a map.', where: 'maps.txt' })
      },
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => begun.isOpen() && made.has('parts/INDEX.md'), 'the cover is in, and the maps are begun')
    expect(await made.line('/accept maps')).toContain('If it does not go together with the other parts, maps-01 puts that right first.')
    await over
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nhalf a map\n')
    expect(made.told('judge: maps-01')).toEqual([])
  })

  it('goes in although the judge who has it by then gives no report, and its maker has nothing more to do', async () => {
    const taken = gate()
    const made = await run({ maps: () => handOver('Both maps.') })
    const late: Part = async function* (first, tools) {
      await until(() => taken.isOpen(), 'the user has taken the maps')
      yield* silent(first, tools)
    }
    made.cast.play('judge: maps-01', late)
    made.cast.play('judge: maps-01', late)
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.told('judge: maps-01').length > 0, 'a judge has the maps')
    expect(await made.line('/accept maps')).toContain('What maps-01 has now is taken as it is.')
    taken.open()
    await over
    expect(await status(made)).toContain('maps/01: reached')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nmaps\n')
    expect(made.told('maps-01')).toHaveLength(2)
  })

  it('ends the work of everybody who made a piece of it, also of an agent that cannot be interrupted', async () => {
    const made = await run({ maps: () => async function* () { yield call('divide', BOTH) } })
    made.cast.play(/^maps-01\//, async function* () { yield* workUntilOpen(gate()) })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    const pieces = ['maps-01/streets', 'maps-01/rivers']
    await until(() => pieces.every(name => made.told(name).length > 0), 'both pieces are at work')
    vi.spyOn(made.ctx.subagents, 'interrupt').mockImplementation(() => { throw new Error('there is no such agent') })
    expect(await made.line('/accept maps')).toContain('What maps-01 has now is taken as it is.')
    await over
    for (const name of pieces) {
      expect(await made.read(`plan/results/${name}.md`)).toContain('## Work ended\n\nThe user takes the whole as it is.')
    }
    expect(await status(made)).toContain('maps/01: reached')
    expect(await made.read('parts/maps/current/maps.txt')).toBe('maps\n')
  })
})

describe('a version of a part', { timeout: TIME }, () => {
  it('goes in with what the other parts have by then', async () => {
    const made = await run({ maps: () => handOver('Both maps.') })
    await made.write({ 'plan/teams/book/goals/02-index.md': goal('An index.', 'There is an index.') })
    made.cast.play('maps-01', async function* () {
      await until(() => made.told('judge: book-02').length > 0, 'the index is judged')
      yield* handing('Both maps.')
    })
    made.cast.play('book-02', handOver('The index.', () => made.write({ 'work/book/index.txt': 'index\n' })))
    made.cast.play('judge: book-02', async function* (first, tools) {
      await until(async () => (await made.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
      yield* judge()(first, tools)
    })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })

  it('on its way in after a judge counts as done when the user takes it as it is, and is judged again when they say more', async () => {
    const made = await run({ book: covers(SLOW), maps: () => handOver('Both maps.') })
    /** A judge that looks until this version of the cover is in, after which the joining command runs once more. */
    const looking = (version: number, findings: Findings): Part => async function* (first, tools) {
      await until(async () => (await made.read('parts/INDEX.md')).includes(`version ${version}`), `version ${version} of the cover is in`)
      await made.write({ hold: '' })
      yield* judge(findings)(first, tools)
    }
    const goesIn = async (): Promise<void> => {
      await rm(join(made.folder, 'joining'), { force: true })
      await rm(join(made.folder, 'hold'))
    }
    await bookGoesOn(made, 2, () => made.told('judge: maps-01').length > 0, 'a judge has the maps')
    await bookGoesOn(made, 3, () => made.told('judge: request-1').length > 0, 'a judge has the rivers')
    made.cast.play('judge: maps-01', looking(2, { open: [2], nearer: true }))
    made.cast.play('judge: request-1', looking(3, {}))
    made.cast.play(/^judge: /, judge())
    made.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      let told = yield* handing('Blue rivers.')
      while (!told.includes('the task has changed since. The result is in the whole as version 2.')) told = yield say('I wait.')
      expect(told).toContain('2. Show the harbour.')
      yield* handing('The harbour.')
    })
    made.cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is on the maps.' }) })
    const over = made.begin(TASK)
    await until(() => made.has('joining'), 'the maps are on their way in')
    expect(await made.line('/accept maps')).toContain('What maps-01 has now is taken as it is.')
    await goesIn()
    await until(async () => (await status(made)).includes('maps/01: reached'), 'the maps are done')
    expect(made.told('maps-01')).toHaveLength(2)
    await made.line('Draw the rivers in blue.')
    await until(() => made.has('joining'), 'the rivers are on their way in')
    await made.line('Show the harbour.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('request-1 takes it along'), 'request 1 has the harbour')
    await goesIn()
    await over
    expect(made.told('judge: request-1').at(-2)).toContain('2. Show the harbour.')
    expect((await made.read('plan/PAGE.md')).match(/- Done/g)).toHaveLength(2)
  })

  it('goes back to its maker when another version of the part went in while a judge looked at it', async () => {
    const { run: made, cast, index, over } = await started()
    const second = gate()
    const looking = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      await made.write({ 'work/maps/maps.txt': 'maps, blue\n' })
      let back = yield* handing('Blue rivers.')
      while (!back.includes('version 3 of the same part went in since you began')) back = yield say('I wait.')
      expect(await made.read('parts/maps/3/maps.txt')).toBe('maps, green\n')
      yield* handing('Blue rivers and green woods.')
    })
    cast.play('judge: request-1', async function* (first, tools) {
      looking.open()
      await until(() => second.isOpen(), 'the other version is in')
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green woods.' })
      yield* workUntilOpen(looking)
      await made.write({ 'work/maps-r2/maps.txt': 'maps, green\n' })
      yield* handing('Green woods.')
    })
    await made.line('Draw the rivers in blue.')
    await until(() => made.told('request-1').length > 1, 'request 1 is taken on')
    await made.line('Draw the woods in green.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('- Done'), 'the woods are done')
    second.open()
    await until(async () => ((await made.read('plan/PAGE.md')).match(/- Done/g) ?? []).length === 2, 'the rivers are done')
    index.open()
    await over
    expect(await made.read('plan/results/STATUS.md')).toContain('index/01: reached')
  })
})

describe('a version of a whole that no command puts together', { timeout: TIME }, () => {
  it('is that whole, and a piece that uses it hears of it, as of the piece it uses that comes later', async () => {
    const made = await run({
      book: made => handOver('The cover.', async () => {
        await until(() => made.told('maps-01/streets').length > 0, 'the streets are at work')
        await made.write({ 'work/book/cover.txt': 'cover\n' })
      }),
      maps: () => async function* () {
        const [streets, rivers] = BOTH.pieces
        const told = yield call('divide', { ...BOTH, pieces: [{ ...streets, uses: ['rivers', 'book'] }, rivers] })
        expect(told).toContain('"maps-01/streets" uses this and was finished before it was there: look at the two together.')
        expect(told).toContain('pictures or other files, is in `plan/results/pictures/maps/maps-01/rivers/1-reached/`.')
        yield* handing('Both maps.')
      },
    }, { judgePictures: { keep: 2 } })
    await made.write({
      'plan/WHOLE.md': '---\nowner: book\nopen: cat cover.txt\n---\nA handbook.\n', 'shot.png': 'a picture of the rivers',
    })
    made.cast.play('maps-01/streets', async function* () {
      expect(yield* worksUntil('"book" has a new accepted version')).toContain('`parts/book/current/`')
      yield* handing('The streets.')
    })
    made.cast.play('maps-01/rivers', handOver('The rivers.', () =>
      until(async () => (await made.read('plan/results/maps-01/streets.md')).includes('## Judge: reached'), 'the streets are done')))
    made.cast.play('judge: maps-01/rivers', naming('shot.png'))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(made.told('judge: book-01')[0])
      .toContain('The version handed over is `parts/book/1/`, and it is in the whole in `parts/book/1/`')
    expect(made.told('judge: maps-01')[0]).toContain('The whole in `parts/book/current/` does not have it yet.')
    expect(await made.read('plan/results/maps-01/rivers.md')).not.toContain('## Files left out')
    expect(await status(made)).toContain('maps/01: reached')
  })
})

describe('a piece that is the whole task of whoever gave it out', { timeout: TIME }, () => {
  it('ends that task without a turn, with words taken along since that nobody has to work on', async () => {
    const { run: made, cast, index, over } = await started()
    const looking = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      const told = yield call('divide', rivers)
      expect(told).toContain('2. There are no bridges.')
      const rest = [
        { number: 2, why: 'There is nothing to draw.', holds: false }, { number: 3, why: 'It is so for every page.', holds: true },
      ]
      yield call('divide', { found: 'One map.', finished: 'Blue rivers, no bridges.', rest })
    })
    cast.play('request-1/rivers', handOver('Blue rivers.'))
    cast.play('judge: request-1/rivers', async function* (first, tools) {
      looking.open()
      await until(async () => (await made.read('plan/PAGE.md')).includes('There is nothing to draw.'), 'the page says why nobody does')
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is about the same map.' }) })
    await made.line('Draw the rivers in blue.')
    await until(() => looking.isOpen(), 'a judge has the rivers')
    await made.line('There are no bridges. Write every name in two languages.')
    await until(async () => ((await made.read('plan/PAGE.md')).match(/- Done/g) ?? []).length === 2, 'both requests are done')
    index.open()
    await over
    expect(await made.read('CONTEXT.md')).toContain('Write every name in two languages.')
    expect(made.told('request-1')).toHaveLength(3)
  })

  it('is a part of it once words that were taken along since ask for more', async () => {
    const { run: made, cast, index, over } = await started()
    const looking = gate()
    const heard = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      let told = yield call('divide', rivers)
      expect(told).toContain('2. Show the harbour.')
      heard.open()
      while (!told.includes('"request-1/rivers" handed over')) told = yield say('I wait.')
      await made.write({ 'work/maps/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    cast.play('request-1/rivers', handOver('Blue rivers.'))
    cast.play('judge: request-1/rivers', async function* (first, tools) {
      looking.open()
      await until(() => heard.isOpen(), 'the manager has heard of the harbour')
      yield* judge()(first, tools)
    })
    cast.play('request-2', async function* () { yield call('take_on', { with: 'request-1', understood: 'It is about the same map.' }) })
    await made.line('Draw the rivers in blue.')
    await until(() => looking.isOpen(), 'a judge has the rivers')
    await made.line('Show the harbour.')
    await until(async () => ((await made.read('plan/PAGE.md')).match(/- Done/g) ?? []).length === 2, 'both requests are done')
    index.open()
    await over
    expect(made.told('judge: request-1')[0]).toContain('# Expected results\n\n1. Draw the rivers in blue.\n2. Show the harbour.\n')
    expect(await made.read('parts/whole/current/all.txt')).toContain('harbour')
  })
})

describe('an expected result that its maker left out', { timeout: TIME }, () => {
  it('does not count when a judge finds it missing, and the page says why nobody worked on it', async () => {
    const { run: made, cast, index, over } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers and a song.' })
      yield call('divide', { ...rivers, rest: [{ number: 2, why: 'A book cannot sing.', holds: false }] })
      yield* handing('Blue rivers, without a song.')
    })
    cast.play('request-1/rivers', handOver('Blue rivers.'))
    cast.play('judge: request-1', judge({ open: [2], nearer: true }))
    await made.line('Draw the rivers in blue. Add a song.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('- Done'), 'the rivers are done')
    index.open()
    await over
    expect(made.told('judge: request-1')[0])
      .toContain('Left out by the maker, with why; this does not count against the result:\n2. A book cannot sing.')
    expect(await made.read('plan/PAGE.md')).toContain('A book cannot sing.')
    expect(await made.read('parts/INDEX.md')).toMatch(/maps[^\n]*request-1/)
  })
})

describe('an expected result that judges leave open again and again', { timeout: TIME }, () => {
  it('is brought to whoever gave out the task, who can give out something else in its place', async () => {
    const made = await run({
      maps: () => async function* () {
        const pieces = [
          { name: 'streets', what: 'The map of the streets.', answers: [1], expected: ['Every street is on it.'], inside: ['the streets'] },
          {
            name: 'rivers', what: 'The map of the rivers.', answers: [2], expected: ['Every river is on it.', 'It has a scale.'],
            inside: ['the rivers'],
          },
        ]
        let back = yield call('divide', { found: 'Nothing.', finished: 'Two maps.', joins: 'side by side', pieces })
        while (!back.includes('It is missing.')) back = yield say('I wait.')
        expect(back).toContain('It has a scale.')
        expect(back).not.toContain('Every river is on it.')
        back = yield call('divide', {
          found: 'The rivers are drawn.', finished: 'Two maps.',
          pieces: [{ ...pieces[1], name: 'brooks', what: 'The map of the brooks.', replaces: 'rivers' }],
        })
        while (!back.includes('"maps-01/brooks" handed over')) back = yield say('I wait.')
        yield* handing('Both maps.')
      },
    }, { missesBeforeHint: 1, missesBeforeWayOut: 2 })
    // A worker gives a part of its task to somebody it hires.
    made.cast.play('maps-01/streets', async function* () {
      const names = { name: 'names', task: 'The names of the streets.', expected: ['Every street has its name.'], inside: ['the names'] }
      let back = yield call('hire', names)
      while (!back.includes('It is missing.')) back = yield say('I wait.')
      expect(back)
        .toContain('"maps-01/streets/names" has handed over 2 times, and each time a judge found the same expected result not reached')
      expect(back).toContain('call hire with `replaces` naming it')
      yield call('hire', { ...names, name: 'signs', task: 'The names as the signs have them.', replaces: 'names' })
      while (!back.includes('"maps-01/streets/signs" handed over')) back = yield say('I wait.')
      yield* handing('The streets.')
    })
    made.cast.play('maps-01/streets/names', async function* () {
      yield* handing('The names.')
      yield* handing('The names again.')
      yield* workUntilOpen(gate())
    })
    made.cast.play('maps-01/streets/signs', handOver('The names.'))
    made.cast.play('judge: maps-01/streets/names', judge({ open: [1] }))
    made.cast.play('judge: maps-01/streets/names', judge({ open: [1] }))
    made.cast.play('maps-01/rivers', async function* () {
      expect(yield* handing('The rivers.')).toContain('Make number 3.')
      yield* handing('The rivers again.')
      yield* workUntilOpen(gate())
    })
    made.cast.play('maps-01/brooks', handOver('The brooks.', (first) => { expect(first).toContain('It has a scale.') }))
    made.cast.play('judge: maps-01/rivers', judge({ open: [3] }))
    made.cast.play('judge: maps-01/rivers', judge({ open: [3] }))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('of a request stands on the page for the user, and its manager goes on', async () => {
    const { run: made, cast, index, over } = await started({ missesBeforeWayOut: 2 })
    const seen = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
      yield* handing('Blue rivers, once more.')
      yield* workUntilOpen(seen)
      yield* handing('Bluer rivers.')
    })
    cast.play('judge: request-1', judge({ open: [1] }))
    cast.play('judge: request-1', judge({ open: [1] }))
    await made.line('Draw the rivers in blue.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('(the last one found: It is missing.)'), 'it stands on the page')
    seen.open()
    await until(async () => (await made.read('plan/PAGE.md')).includes('- Done'), 'the rivers are done')
    index.open()
    await over
    expect(await made.read('plan/PAGE.md')).not.toContain('It is missing.')
  })
})

describe('the pictures a judge names', { timeout: TIME }, () => {
  it('are kept, shown on the page and given to the next judge', async () => {
    const made = await run({
      maps: () => async function* () {
        yield* handing('The streets.')
        yield* handing('Both maps.')
      },
    }, { judgePictures: { keep: 2 } })
    await made.write({ 'shots/streets.png': 'a picture of the streets', 'shots/rivers.png': 'a picture of the rivers' })
    const shows = (path: string, open: readonly number[]): Part => async function* () {
      yield call('maker_account', { found: [] })
      const results = [1, 2].map(number => ({ found: 'I looked.', stands: open.includes(number) ? 'not met' : 'met' }))
      const pictures = [{ path, shows: 'the maps from above' }, { path: 'shots/none.png', shows: 'nothing' }]
      yield call('structured_output', { results, nearer: true, fixes: [], evidence: 'I looked.', pictures })
    }
    made.cast.play('judge: maps-01', shows('shots/streets.png', [2]))
    made.cast.play('judge: maps-01', shows('shots/rivers.png', []))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(made.told('judge: maps-01').at(2)).toContain('plan/results/pictures/maps/maps-01/1-open')
    expect(await made.read('plan/PAGE.md')).toContain('Pictures and files: `plan/results/pictures/maps/maps-01/2-reached`')
    expect(await made.read('plan/results/pictures/maps/maps-01/2-reached/rivers.png')).toBe('a picture of the rivers')
  })
})

describe('a hand-over that a judge left open', { timeout: TIME }, () => {
  it('goes in without a judge when the user takes it as it is before its maker has heard, and is let go when they stop it', async () => {
    const dealtWith = gate()
    const made = await run({ maps: () => handOver('Both maps.') }, { judgePictures: { keep: 2 } })
    await made.write({ 'shot.png': 'a picture of the maps' })
    await bookGoesOn(made, 2, () => dealtWith.isOpen(), 'the rivers are dealt with')
    const { copyFile: copy } = await actual()
    let [keeping, said] = [gate(), gate()]
    vi.mocked(copyFile).mockImplementation(async (from, to, mode) => {
      if (String(to).includes('pictures')) {
        keeping.open()
        await until(() => said.isOpen(), 'the user has said something')
      }
      await copy(from, to, mode)
    })
    made.cast.play('judge: maps-01', naming('shot.png', { open: [1, 2] }))
    made.cast.play('judge: request-1', naming('shot.png', { open: [1] }))
    made.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => keeping.isOpen(), 'a judge has left the maps open')
    await made.line('/accept maps')
    said.open()
    await until(async () => (await status(made)).includes('maps/01: reached'), 'the maps are done')
    expect(await made.read('parts/whole/current/all.txt')).toContain('maps')
    expect(made.told('maps-01')).toHaveLength(2)
    keeping = gate()
    said = gate()
    await made.line('Draw the rivers in blue.')
    await until(() => keeping.isOpen(), 'a judge has left the rivers open')
    await made.line('/stop 1')
    said.open()
    const record = (): Promise<string> => made.read('plan/results/request-1.md')
    await until(async () => (await record()).includes('## Judged after its work ended'), 'the rivers are dealt with')
    dealtWith.open()
    await over
    expect(made.told('request-1')).toHaveLength(3)
    expect(await made.read('parts/INDEX.md')).toMatch(/maps[^\n]*maps-01/)
  })
})

describe('a picture a judge names that cannot be kept', { timeout: TIME }, () => {
  it('is left out, and its record says so', async () => {
    const made = await run({ maps: () => handOver('Both maps.') }, { judgePictures: { keep: 2 } })
    made.cast.play('judge: maps-01', naming('nowhere.png'))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('plan/results/maps-01.md')).toMatch(/## Files left out\n\n- .*nowhere\.png/)
  })

  it('changes nothing about the verdict when the folder for it cannot be made', async () => {
    const made = await run({ maps: () => handOver('Both maps.') }, { judgePictures: { keep: 2 } })
    await made.write({ 'plan/results/pictures': 'a file', 'shot.png': 'a picture' })
    made.cast.play('judge: maps-01', naming('shot.png'))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await made.read('plan/results/maps-01.md')).toContain('## Pictures not kept')
    expect(await status(made)).toContain('maps/01: reached')
  })
})

describe('an agent with a command that goes on', { timeout: TIME }, () => {
  it('keeps its turn open until the command has ended', async () => {
    const made = await run({
      maps: () => async function* () {
        yield call('background', { job: 'film' })
        expect(yield say('I wait for the film.')).toBe('The command film has ended.')
        yield* handing('Both maps.')
      },
    })
    made.cast.play(/^judge: /, judge())
    const over = made.begin(TASK)
    await until(() => made.told('maps-01').length === 2, 'the film is begun')
    await until(async () => (await status(made)).includes('book/01: reached'), 'the cover is done')
    expect(await status(made)).toContain('maps/01: at work (maps-01)')
    made.endJob('film')
    await over
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('is asked now and then whether it still needs it', async () => {
    const made = await run({
      maps: () => async function* () {
        yield call('background', { job: 'server' })
        expect(yield say('The server runs.')).toContain(COMMAND_RUNS_TEXT)
        yield* handing('Both maps.')
      },
    }, { commandCheckMs: 30 })
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: reached')
  })

  it('keeps the command while it waits for others, and is asked about it meanwhile', async () => {
    const made = await run({
      maps: () => async function* () {
        yield call('background', { job: 'server' })
        let told = yield call('divide', {
          found: 'Nothing.', finished: 'Two maps.', joins: 'side by side', pieces: [
            { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
            { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
          ],
        })
        expect(told).toContain('A command you started still runs.')
        while (!told.includes('nothing you had given out is at work any more')) told = yield say('I still need the server.')
        yield* handing('Both maps.')
      },
    }, { commandCheckMs: 30 })
    const slow: Part = async function* () {
      yield* workUntilOpen({ open: () => undefined, isOpen: () => made.told('maps-01/streets').length > 20 })
      yield* handing('A map.')
    }
    made.cast.play('maps-01/streets', slow)
    made.cast.play('maps-01/rivers', handOver('The rivers.'))
    made.cast.play(/^judge: /, judge())
    await made.begin(TASK)
    expect(made.told('maps-01').join('\n')).toContain(COMMAND_RUNS_TEXT)
    expect(await status(made)).toContain('maps/01: reached')
  })
})
