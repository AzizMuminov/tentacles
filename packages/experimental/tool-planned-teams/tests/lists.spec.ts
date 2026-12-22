import { writeFileSync } from 'node:fs'
import { chmod, cp, mkdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { type Context, Service } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

import {
  call, colony, coverOf, gate, goal, handing, handingOnto, handOver, judge, LONG_PLAN, PLAN, planner, say, started, takeDown, TASK, TIME,
  until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'
import { workCopy } from '../src/copies.ts'
import type { Config } from '../src/index.ts'
import { storeRequest } from '../src/requests.ts'

// The functions stay as they are; a test holds single calls of them.
vi.mock('../src/copies.ts', { spy: true })

afterEach(takeDown, TIME)

/** The part of an agent that works on until it is ended. */
const endless: Part = async function* () { yield* workUntilOpen(gate()) }

/** The manager of the cover, with a joining command that runs for as long as a file `hold` lies in the run folder. */
const heldCover = (made: Colony): Part => handOver('The cover.', () => made.write({
  'work/book/cover.txt': 'cover\n',
  'work/book/join.sh': `touch '${made.folder}/joining'
while [ -e '${made.folder}/hold' ]; do sleep 0.01; done
for part in "$PARTS"/*; do cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): its text"; done
rm '${made.folder}/joining'
`,
}))

/** What has become of a request of the user or of an agent. */
const stateOf = async (made: Colony, number: number): Promise<string> =>
  /"state": "([^"]*)"/.exec(await made.read(`plan/requests/000${number}/STANDING.json`).catch(() => ''))?.[1] ?? 'none'

/** The managers that were asked anything, each once. */
const managersIn = (made: Colony): string[] =>
  [...new Set(made.cast.heard.map(one => one.who))].filter(who => !/^(?:judge|planner)|\//.test(who)).sort()

/** A run of the plan in which every judge finds everything met. */
async function run(
  config: Partial<Config> = {}, files: Record<string, string> = PLAN, folder?: string, cover: (made: Colony) => Part = coverOf,
): Promise<Colony> {
  const made = await colony(config, folder === undefined ? {} : { folder })
  await made.write(files)
  made.cast.play('planner', planner)
  made.cast.play('book-01', cover(made))
  made.cast.play(/^judge: /, judge())
  return made
}

const status = (made: Colony): Promise<string> => made.read('plan/results/STATUS.md')
const maps = (made: Colony, account = 'Both maps.') => handOver(account, () => made.write({ 'work/maps/maps.txt': 'maps\n' }))

describe('a goal list', { timeout: TIME }, () => {
  it('gives each goal a fresh manager once the one before is reached', async () => {
    const made = await run({}, { ...PLAN, 'plan/teams/maps/goals/02-names.md': goal('Names on the maps.', 'Every street has its name.') })
    made.cast.play('maps-01', maps(made))
    made.cast.play('maps-02', async function* (first) {
      expect(first).toContain('Names on the maps.')
      expect(first).toContain('The newest accepted version of what you work on is version 1, in `parts/maps/1/`.')
      yield* handing('The names.')
    })
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached\n- maps/02: reached')
  })

  it('has at most so many goals at work as are set', async () => {
    const made = await run({ goalsAtWork: 1 }, { ...LONG_PLAN, 'work/index/index.txt': 'index\n' })
    const alone = (key: string, account: string) => async function* () {
      await until(async () => (await status(made)).includes(`- ${key}: at work`), `${key} is at work`)
      expect((await status(made)).match(/at work/g)).toHaveLength(1)
      yield* handing(account)
    }
    made.cast.play('maps-01', async function* () {
      await made.write({ 'work/maps/maps.txt': 'maps\n' })
      yield* alone('maps/01', 'Both maps.')()
    })
    made.cast.play('index-01', alone('index/01', 'The index.'))
    await made.begin(TASK)
    expect(await status(made)).toContain('- index/01: reached')
  })

  it('holds a goal back until the goals it needs are reached', async () => {
    const made = await run({ gating: { needs: true } }, {
      ...PLAN, 'plan/teams/maps/goals/01-maps.md': `---\nneeds: [book/01]\n---\n${PLAN['plan/teams/maps/goals/01-maps.md']}`,
    })
    made.cast.play('maps-01', async function* () {
      // The whole has a version from the moment a judge accepts the cover.
      expect(made.has('parts/whole/current/all.txt')).toBe(true)
      yield* maps(made)('', [])
    })
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
  })

  it('ends when the managers of a goal stop, and what waits for that goal ends with it', async () => {
    const made = await run({ gating: { needs: true }, idleNudges: 0, replans: 0 }, {
      ...PLAN, 'plan/teams/book/goals/02-order.md': `---\nneeds: [maps/01]\n---\n${goal('The order.', 'The maps come first.')}`,
    })
    made.cast.play('maps-01', async function* () { yield say('I do not know how.') })
    made.cast.play('maps-01-2', async function* (first) {
      expect(first).toContain('# Work on this goal before you')
      expect(first).toContain('`plan/results/maps-01.md`')
      yield say('Nor do I.')
    })
    await made.begin(TASK)
    const stands = await status(made)
    expect(stands).toContain('maps/01')
    const answer = made.cast.heard.length
    expect(answer).toBeGreaterThan(0)
    expect(stands).not.toContain('- maps/01: reached')
    expect(stands).not.toContain('- book/02: reached')
  })

  it('ends when nobody can be started for a goal', async () => {
    const made = await colony({ manager: { agentPreset: 'nobody' }, replans: 0 })
    await made.write(PLAN)
    made.cast.play('planner', planner)
    await made.begin(TASK)
    expect(await status(made)).toContain('maps/01: stopped: goal maps/01 was not reached: nobody could be started for it: Unknown agent preset: nobody')
    expect(await made.read('plan/PAGE.md')).toContain('Its goals are not worked on any more: goal maps/01 was not reached: nobody could be started for it: ')
  })

  it('is not tried again when its manager says that the goal cannot be reached as it is', async () => {
    const made = await run()
    made.cast.play('maps-01', async function* () {
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'The town has no river.' })
    })
    made.cast.play('planner: goal lists ended', async function* (first) {
      expect(first).toContain('Team "maps" reached 0 of its 1 goals and then stopped: goal maps/01 was not reached:')
      expect(first).toContain('The town has no river.')
      yield say('Then it stays as it is.')
    })
    await made.begin(TASK)
    expect(made.told('maps-01-2')).toEqual([])
    expect(await status(made)).not.toContain('- maps/01: reached')
  })
})

describe('the work on a plan', { timeout: TIME }, () => {
  it('goes to its end where no folder for lines is set, and where nobody can say which agents there were before', async () => {
    const nowhere: { readonly messagesDir?: string | undefined } = { messagesDir: undefined }
    const made = await run(nowhere as Partial<Config>)
    vi.spyOn(made.ctx.subagents, 'listDescendants').mockRejectedValue(new Error('the conversations cannot be read'))
    made.cast.play('maps-01', maps(made))
    await made.begin(TASK)
    expect(await status(made)).toContain('- book/01: reached\n\n## maps\n- maps/01: reached')
    expect(made.has('messages')).toBe(false)
  })

  it('goes on when a whole cannot be kept: the part is in, and the log names it', async () => {
    // The joining command of the cover leaves a folder where the list of what came into the whole is to go.
    const made = await run({}, PLAN, undefined, one => handOver('The cover.', () => one.write({
      'work/book/cover.txt': 'cover\n',
      'work/book/join.sh': `for part in "$PARTS"/*; do cat "$part"/*.txt >> "$WHOLE/all.txt"; echo "joined $(basename "$part"): its text"; done
if [ -d "$PARTS/maps" ]; then mkdir -p "$WHOLE.kept/left"; fi
`,
    })))
    const warn = vi.spyOn(made.ctx.logger, 'warn').mockImplementation(() => undefined)
    made.cast.play('maps-01', handOver('Both maps.', async () => {
      await until(() => made.has('parts/whole/current/all.txt'), 'the cover is in')
      await made.write({ 'work/maps/maps.txt': 'maps\n' })
    }))
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
    expect(warn.mock.calls.join('\n')).toContain('the whole with version 1 of "maps" could not be kept: ')
    expect(await made.read('parts/maps/current/maps.txt')).toBe('maps\n')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\n')
  })
})

describe('a planner that is called back', { timeout: TIME }, () => {
  it('adds goals and teams, which are worked on then', async () => {
    const made = await run()
    made.cast.play('maps-01', maps(made))
    made.cast.play('planner: goal lists ended', async function* (first) {
      expect(first).toContain('reached all 1 of its goals.')
      await made.write({
        'plan/teams/maps/goals/02-names.md': goal('Names on the maps.', 'Every street has its name.'),
        'plan/teams/index/TEAM.md': '---\npart: work/index\n---\nThe index.\n',
        'plan/teams/index/goals/01-index.md': goal('The index.', 'There is an index.'),
        'work/index/index.txt': 'index\n',
      })
      yield call('submit_plan')
    })
    made.cast.play('maps-02', handOver('The names.'))
    made.cast.play('index-01', handOver('The index.'))
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/02: reached')
    expect(await status(made)).toContain('- index/01: reached')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })

  it('hears what is wrong with a changed plan, and the plan stays as it was when it leaves it so', async () => {
    const made = await run({ replans: 1 })
    made.cast.play('maps-01', maps(made))
    made.cast.play('planner: goal lists ended', async function* () {
      await made.write({ 'plan/teams/maps/goals/02-names.md': 'Names on the maps.\n' })
      expect(yield call('submit_plan')).toContain('cannot be used yet')
      yield say('Then not.')
    })
    await made.begin(TASK)
    expect(await status(made)).not.toContain('maps/02')
  })

  it('hears of a goal judges leave open while its manager is at work, and a changed goal goes to a fresh manager', async () => {
    const made = await run({ missesBeforeWayOut: 2 }, { ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    const rewritten = gate()
    made.cast.play('maps-01', async function* () {
      yield* handing('The streets.')
      yield* handing('The streets again.')
      yield* workUntilOpen(gate())
    })
    made.cast.play('judge: maps-01', judge({ open: [2], nearer: true }))
    made.cast.play('judge: maps-01', judge({ open: [2], nearer: true }))
    made.cast.play(/^planner: goal lists ended$/, async function* (first) {
      if (!first.includes('was handed over 2 times')) return
      expect(first).toContain('There is a map of the rivers.')
      await made.write({ 'plan/teams/maps/goals/01-maps.md': goal('The maps.', 'There is a map of the streets.', 'There is a map of the brooks.') })
      rewritten.open()
      yield call('submit_plan')
    })
    made.cast.play('maps-01-2', async function* (first) {
      expect(first).toContain('There is a map of the brooks.')
      expect(first).toContain('What judges found, for each expected result that stayed open:')
      yield* handing('The maps.')
    })
    await made.begin(TASK)
    expect(rewritten.isOpen()).toBe(true)
    expect(await status(made)).toContain('- maps/01: reached')
  })
})

describe('a planner that is called back to a list that had ended', { timeout: TIME }, () => {
  it('has it go on with the goals it adds', async () => {
    const made = await run()
    const added = gate()
    made.cast.play('maps-01', async function* () {
      yield* workUntilOpen(added)
      yield* maps(made)('', [])
    })
    made.cast.play('planner: goal lists ended', async function* () {
      await made.write({ 'plan/teams/book/goals/02-index.md': goal('An index.', 'There is an index.') })
      yield call('submit_plan')
    })
    made.cast.play('book-02', async function* () {
      added.open()
      await made.write({ 'work/book/index.txt': 'index\n' })
      yield* handing('The index.')
    })
    await made.begin(TASK)
    expect(await status(made)).toContain('- book/02: reached')
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })

  it('takes no thing of the user out of the plan while somebody works on it', async () => {
    const { run: made, cast, index, over } = await started({ replans: 9 })
    const end = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* workUntilOpen(end)
      await made.write({ 'work/harbour/harbour.txt': 'harbour\n' })
      yield* handing('The harbour.')
    })
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'woods', understood: 'A map of the woods.' })
      yield* handing('The woods.')
    })
    await made.line('Draw the harbour.')
    await made.line('Draw the woods.')
    await until(async () => await stateOf(made, 1) === 'at-work' && await stateOf(made, 2) === 'done', 'the woods are done')
    cast.play('planner: goal lists ended', async function* () {
      for (const team of ['harbour', 'woods']) await rm(join(made.folder, 'plan/teams', team), { recursive: true })
      yield call('submit_plan')
    })
    index.open()
    await until(async () => !(await made.read('plan/PAGE.md')).includes('- **woods**'), 'the woods are out of the plan')
    expect(await made.read('plan/PAGE.md')).toContain('- **harbour**')
    end.open()
    await over
    expect(await stateOf(made, 1)).toBe('done')
    expect(await made.read('parts/harbour/current/harbour.txt')).toBe('harbour\n')
  })

  it('leaves the plan as it was when it is broken after it was checked, and what is wrong is kept', async () => {
    const made = await run({ replans: 1 })
    made.cast.play('maps-01', maps(made))
    made.cast.play('planner: goal lists ended', async function* () {
      await made.write({ 'plan/teams/maps/goals/02-names.md': goal('Names on the maps.', 'Every street has its name.') })
      yield call('submit_plan')
    })
    // Somebody writes into the plan folder just as the planner is done.
    made.ctx.on('agent/disposed', ({ agent }) => {
      if (made.cast.names.get(agent.id) !== 'planner: goal lists ended') return
      writeFileSync(join(made.folder, 'plan/teams/maps/goals/02-names.md'), 'Names on the maps.\n')
    })
    await made.begin(TASK)
    expect(await made.read('plan/results/PLAN-PROBLEMS.md')).toContain('teams/maps/goals/02-names.md')
    expect(await status(made)).not.toContain('maps/02')
  })

  it('is done without when it cannot be started', async () => {
    const made = await run({ planner: { agentPreset: 'nobody' } })
    made.cast.play('maps-01', maps(made))
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
  })
})

describe('a goal that judges leave open and the planner leaves as it is', { timeout: TIME }, () => {
  /** What the planner does once it hears that the maps do not get on. */
  const stuck = async (then: (made: Colony) => Promise<void>): Promise<Colony> => {
    const made = await run({ missesBeforeWayOut: 1 }, { ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    const back = gate()
    /** The folder of the plan that is kept: another one from the moment a planner's submission is taken over. */
    const kept = async (): Promise<number | undefined> => (await stat(join(made.folder, 'plan/results/plan')).catch(() => undefined))?.ino
    made.cast.play('maps-01', async function* () {
      const before = await kept()
      yield* handing('The maps.')
      yield* workUntilOpen(back)
      while ([before, undefined].includes(await kept())) yield call('look')
      yield* handing('The maps, with what was missing.')
    })
    made.cast.play('judge: maps-01', judge({ open: [1, 2], nearer: true }))
    made.cast.play(/^planner: goal lists ended$/, async function* (first) {
      if (!first.includes('was handed over')) return
      await then(made)
      back.open()
      yield call('submit_plan')
    })
    return made
  }

  it('stays with its manager', async () => {
    const made = await stuck(async () => {})
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
    expect(made.told('maps-01-2')).toEqual([])
    expect(await made.read('plan/results/maps-01.md')).toContain('## Stuck: told the planner')
  })

  it('goes to one fresh manager when several of its expected results were open and the planner changes it', async () => {
    const made = await stuck(made => made.write({ 'plan/teams/maps/goals/01-maps.md': goal('The maps.', 'There is a map of the lakes.') }))
    made.cast.play('maps-01-2', handOver('The lakes.'))
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
    expect(made.told('maps-01-3')).toEqual([])
  })

  it('stays reached when a judge finds it reached before the planner is done', async () => {
    const made = await run({ missesBeforeWayOut: 1 }, { ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    const called = gate()
    made.cast.play('maps-01', async function* () {
      yield* handing('The maps.')
      yield* workUntilOpen(called)
      yield* handing('The maps, with what was missing.')
    })
    made.cast.play('judge: maps-01', judge({ open: [1], nearer: true }))
    made.cast.play(/^planner: goal lists ended$/, async function* (first) {
      if (!first.includes('was handed over')) return
      called.open()
      await until(async () => (await status(made)).includes('- maps/01: reached'), 'the maps are reached')
      yield call('submit_plan')
    })
    await made.begin(TASK)
    expect(await status(made)).toContain('- maps/01: reached')
    expect(made.told('maps-01-2')).toEqual([])
  })
})

describe('work that was stopped', { timeout: TIME }, () => {
  it('is taken up again in the same folder: what was reached stays, the rest gets fresh managers', async () => {
    const { run: first } = await started()
    first.cast.play('request-1', async function* () {
      expect(yield call('take_on', { understood: 'A map of the harbour.', thing: 'maps/harbour' })).toContain('Team "maps/harbour" is new')
      yield* workUntilOpen(gate())
    })
    await first.line('/new-team Draw the harbour.')
    await until(() => first.told('request-1').length > 1, 'the harbour is begun')
    await first.write({ 'work/maps-harbour/harbour.txt': 'half a harbour\n' })
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('index-01-2', async function* (told) {
      expect(told).toContain('# Work on this goal before you')
      await second.write({ 'work/index/index.txt': 'index\n' })
      yield* handing('The index.')
    })
    second.cast.play('request-1-2', async function* (told) {
      expect(told).toContain('Draw the harbour.')
      expect(await second.read('work/maps-harbour/harbour.txt')).toBe('half a harbour\n')
      yield* handing('The harbour.')
    })
    second.cast.play(/^request-2/, handOver('The harbour is on the maps.', () => second.write({ 'work/maps/harbour.txt': 'harbour\n' })))
    await second.begin(TASK)
    expect(second.told('book-01')).toEqual([])
    expect(await status(second)).toContain('- index/01: reached')
    expect(await second.read('parts/maps/harbour/current/harbour.txt')).toBe('half a harbour\n')
    expect(second.told('planner')).toEqual([])
  })

  it('is not taken up for a team the user stopped, nor when the plan has no whole', async () => {
    const { run: first, over } = await started()
    await first.line('/stop maps')
    await first.line('/stop index')
    await over
    await first.ctx.fiber.dispose()
    await first.write({ 'plan/teams/maps/goals/02-names.md': goal('Names on the maps.', 'Every street has its name.'), 'plan/posts/0007.md': 'nothing that can be read' })
    await rm(join(first.folder, 'plan/WHOLE.md'))
    const second = await colony({ continuePlan: true }, { folder: first.folder })
    await second.begin(TASK)
    expect(second.cast.heard).toEqual([])
    expect(await status(second)).toContain('maps/02: stopped: the user stopped it')
    expect(await second.read('plan/PAGE.md')).toContain('you stopped it')
  })

  it('is not taken up from a folder that holds no such work', async () => {
    const made = await colony({ continuePlan: true })
    await made.write(PLAN)
    await made.begin(TASK)
    expect(made.cast.heard).toEqual([])
    expect(made.ends().at(-1)).toContain('plan/results/STATUS.md')
    await made.write({ 'plan/teams/maps/goals/01-maps.md': 'The maps.\n' })
    await made.begin(TASK)
    expect(made.ends().at(-1)).toContain('goals/01-maps.md')
  })

  it('stays open for more lines when that is set, until it is stopped from outside', async () => {
    const made = await run({ stayOpen: true, replans: 0 }, { ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    made.cast.play('maps-01', handOver('Both maps.'))
    void made.begin(TASK)
    await until(async () => (await made.read('parts/INDEX.md').catch(() => '')).includes('maps'), 'the parts are in')
    await until(async () => !(await status(made)).includes('at work'), 'nobody is at work')
    made.cast.play('request-1', async function* () {
      yield call('take_on', { understood: 'How things stand.', answer: 'Both parts are in.' })
    })
    expect(await made.line('How far are you?')).toBe('Request 1 is taken up.')
    await until(async () => (await made.read('plan/PAGE.md')).includes('Both parts are in.'), 'the answer is on the page')
    expect(made.root.status).toBe('running')
  })
})

describe('a plan that goes on after a stop', { timeout: TIME }, () => {
  it('has one manager for every goal and request that was open, whatever was going on with it, and none for the others', async () => {
    const { run: first, cast, index } = await started({}, {
      index: (_made, end) => async function* () {
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    const rivers = [
      { name: 'north', what: 'The rivers of the north.', answers: [1], inside: ['the rivers'] },
      { name: 'south', what: 'The rivers of the south.', answers: [], expected: ['The south is there.'], inside: ['the rivers'] },
    ]
    cast.play('judge: index-01', endless)
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield call('post', { text: 'An entry for each river.', wants: 'thing', about: 'index' })
      yield call('divide', { found: 'Black rivers.', finished: 'Blue ones.', joins: 'side by side', pieces: rivers })
      yield* endless('', [])
    })
    cast.play(/^request-1\/|^request-[24]$/, endless)
    cast.play('request-3', async function* () { yield call('take_on', { with: 'request-1', understood: 'The woods go with the rivers.' }) })
    cast.play('request-5', async function* () { yield call('take_on', { answer: 'Two.', understood: 'How many maps there are.' }) })
    await first.line('Draw the rivers in blue.')
    await until(() => ['request-2', 'request-1/north', 'request-1/south'].every(who => first.told(who).length > 0), 'the rivers are at work')
    for (const text of ['Draw the woods in green.', 'Where is north?', 'How many maps are there?']) await first.line(text)
    index.open()
    await until(() => ['judge: index-01', 'request-4'].every(who => first.told(who).length > 0), 'a judge has the index')
    await until(async () => await stateOf(first, 3) === 'given-on' && await stateOf(first, 5) === 'answered', 'the woods go along')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('request-4-2', async function* () { yield call('take_on', { answer: 'Up.', understood: 'Where north is.' }) })
    second.cast.play(/^request-3-2$/, async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green woods.' })
      yield* handingOnto('Green woods.')
    })
    second.cast.play(/-2$/, async function* () { yield* handingOnto('It is there.') })
    await second.begin(TASK)
    expect(managersIn(second)).toEqual(['index-01-2', 'request-1-2', 'request-2-2', 'request-3-2', 'request-4-2'])
    expect(await status(second)).toMatch(/book\/01: reached[^]*index\/01: reached[^]*maps\/01: reached/)
    expect(await Promise.all([1, 2, 3, 4, 5].map(number => stateOf(second, number)))).toEqual(['done', 'done', 'done', 'answered', 'answered'])
    // Nothing is left for a third start.
    const asked = second.cast.heard.length
    await second.begin(TASK)
    expect(second.cast.heard).toHaveLength(asked)
  })

  it('begins with the first goal of each list when nothing had been reached, for the words given now when none were kept', async () => {
    const first = await run({}, LONG_PLAN, undefined, () => endless)
    const names = ['book-01', 'index-01', 'maps-01']
    for (const name of names) first.cast.play(name, endless)
    void first.begin(TASK)
    await until(() => names.every(name => first.told(name).length > 1), 'everybody is at work')
    await first.ctx.fiber.dispose()
    await rm(join(first.folder, 'plan/results/TASK.json'))

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('book-01-2', coverOf(second))
    second.cast.play('maps-01-2', maps(second))
    second.cast.play('index-01-2', handOver('The index.', () => second.write({ 'work/index/index.txt': 'index\n' })))
    await second.begin('Write a guide to the town.')
    expect(managersIn(second)).toEqual(names.map(name => `${name}-2`))
    expect(second.told('book-01-2')[0]).toContain('Write a guide to the town.')
    expect(second.has('plan/requests/0001')).toBe(false)
    expect((await status(second)).match(/: reached/g)).toHaveLength(3)
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })

  it('has nobody at work any more once the user ends the turn, and goes on in the same conversation with fresh agents', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* endless('', [])
    })
    await first.line('Draw the rivers in blue.')
    await until(() => first.told('request-1').length > 1, 'the rivers are at work')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    const looking = gate()
    second.cast.play('index-01-2', handOver('The index.', () => second.write({ 'work/index/index.txt': 'index\n' })))
    second.cast.play('judge: index-01-2', async function* () {
      looking.open()
      yield* endless('', [])
    })
    second.cast.play('request-1-2', async function* () {
      yield call('divide', { found: 'Black rivers.', finished: 'Blue ones.', pieces: [{ name: 'blue', what: 'Blue.', answers: [1], inside: ['blue'] }] })
      yield* endless('', [])
    })
    second.cast.play('request-1-2/blue', endless)
    const turn = second.begin(TASK)
    await until(() => looking.isOpen() && second.told('request-1-2/blue').length > 0, 'both are at work again')
    second.root.cancel({ kind: 'user' })
    await turn
    await until(() => second.ctx.subagents.capacityOf(second.root).running === 0, 'nobody is at work')
    second.cast.play(/^judge: /, judge())
    second.cast.play('index-01-3', handOver('The index.'))
    second.cast.play('request-1-3', handOver('Blue rivers.'))
    await second.begin(TASK)
    expect(managersIn(second)).toEqual(['index-01-2', 'index-01-3', 'request-1-2', 'request-1-3'])
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\n')
  })

  it('leaves what was stopped, taken as it is, answered or given back as it was', async () => {
    const { run: first, cast, over } = await started()
    cast.play(/^request-[12]$/, async function* () {
      yield call('take_on', { thing: 'maps', understood: 'It is about the maps.' })
      yield* endless('', [])
    })
    cast.play('request-3', async function* () { yield call('take_on', { answer: 'Two.', understood: 'How many maps there are.' }) })
    cast.play('request-4', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Green woods.' })
      yield call('handover', { account: 'I looked.', where: 'nowhere', cannot: 'There is no green ink.' })
    })
    for (const [text, state] of [['Blue rivers.', 'at-work'], ['Red roads.', 'at-work'], ['How many maps?', 'answered'], ['Green woods.', 'back']]) {
      const number = Number((await first.line(text ?? '')).replaceAll(/\D/g, ''))
      await until(async () => await stateOf(first, number) === state, `request ${number} is ${state}`)
    }
    expect(await first.line('/stop 1')).toBe('Stopped: request 1.')
    expect(await first.line('/accept 2')).toContain('What request-2 has now is taken as it is.')
    await until(async () => await stateOf(first, 2) === 'done', 'request 2 is done')
    expect(await first.line('/stop index')).toBe('Stopped: index.')
    await over
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    await second.begin(TASK)
    expect(second.cast.heard).toEqual([])
    expect(await Promise.all([1, 2, 3, 4].map(number => stateOf(second, number)))).toEqual(['stopped', 'done', 'answered', 'back'])
    expect(await second.read('plan/PAGE.md')).toContain('## Waits for you\n\n- Request 4 could not be done: its manager says that it cannot be done as asked')
    expect(await status(second)).toContain('- index/01: stopped: the user stopped it')
    // Nobody goes on with what the user may have stopped.
    await rm(join(first.folder, 'plan/results/STOPPED'))
    await mkdir(join(first.folder, 'plan/results/STOPPED'))
    await second.begin(TASK)
    expect(second.cast.heard).toEqual([])
    expect(second.ends().at(-1)).toContain('EISDIR')
  })

  it('has the newest version that was marked as accepted, and takes nothing for made that the stop left half made', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* endless('', [])
    })
    await first.line('Draw the rivers in blue.')
    await until(() => first.told('request-1').length > 1, 'the rivers are at work')
    await first.ctx.fiber.dispose()
    const at = (path: string): string => join(first.folder, path)
    // Marked, but neither the link nor the list names it yet.
    await cp(at('parts/maps/1'), at('parts/maps/2'), { recursive: true })
    for (const path of ['parts/maps/2', 'parts/maps/2/.accepted']) await chmod(at(path), 0o755)
    await first.write({
      'parts/maps/2/rivers.txt': 'blue rivers\n',
      'parts/maps/2/.accepted': '- "maps": version 2, accepted 10:00 by "request-1", used by "book". Blue rivers.\n',
      // Handed over, and no judge had decided.
      'parts/maps/3/maps.txt': 'never judged\n',
      // Begun, and not complete.
      'parts/index/1.new/index.txt': 'half',
      'parts/whole/90/all.txt': 'half a whole',
      'parts/whole/91.joined': 'joined maps\n',
      'plan/requests/0001/STANDING.json.tmp': '{"state": "at-',
      'plan/results/STATUS.md.tmp': '# Where',
      'messages/half.json.part': '{"text": "half a li',
    })
    // A request that nobody has looked at, and the folder of one that has no words yet.
    await storeRequest({ dir: at('plan'), shown: 'plan' }, {
      at: '2026-12-22T10:00:00.000Z', from: 'user', by: undefined, post: undefined, line: undefined, team: false, about: undefined, bring: [],
      said: undefined, text: 'How many maps are there?',
    }, [])
    await mkdir(at('plan/requests/0003'))

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('index-01-2', handOver('The index.', () => second.write({ 'work/index/index.txt': 'index\n' })))
    second.cast.play('request-1-2', endless)
    second.cast.play('request-2', async function* () { yield call('take_on', { answer: 'Two.', understood: 'How many maps there are.' }) })
    void second.begin(TASK)
    await until(async () => (await status(second)).includes('- index/01: reached') && await stateOf(second, 2) === 'answered', 'the rest is done')
    expect(managersIn(second)).toEqual(['index-01-2', 'request-1-2', 'request-2'])
    expect(second.told('request-1-2')[0]).toContain('version 2, in `parts/maps/2/`')
    expect(await second.read('parts/maps/current/rivers.txt')).toBe('blue rivers\n')
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nindex\nmaps\nblue rivers\n')
    expect(second.has('parts/maps/3')).toBe(false)
  })

  it('brings the answer to a question from before to whoever has that work now', async () => {
    const { run: first, cast } = await started()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield call('post', { text: 'Which blue?', wants: 'user' })
      yield* endless('', [])
    })
    await first.line('Draw the rivers in blue.')
    await until(async () => (await first.read('plan/PAGE.md')).includes('request-1 asks: Which blue?'), 'the question is on the page')
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play(/-2$/, endless)
    void second.begin(TASK)
    await until(() => second.told('request-1-2').length > 0, 'the rivers are at work again')
    const asks = '`/answer 1 <your answer>`. Your answer goes to whoever has that work now.'
    await until(async () => (await second.read('plan/PAGE.md')).includes(asks), 'the question waits for the user again')
    await second.write({ 'messages/blue.json': JSON.stringify({ text: '/answer 1 A dark blue.' }) })
    await until(() => second.told('request-1-2').join('\n').includes('A dark blue.'), 'the answer is there')
    await until(async () => !(await second.read('plan/PAGE.md')).includes('Which blue?'), 'nothing waits for the user')
  })

  it('takes what the user had accepted as it is, without a judge, when it was on its way into the whole', async () => {
    const first = await run({}, { ...PLAN, 'work/maps/maps.txt': 'half a map\n' }, undefined, heldCover)
    first.cast.play('maps-01', endless)
    void first.begin(TASK)
    await until(() => first.has('parts/INDEX.md') && first.told('maps-01').length > 0, 'the cover is in')
    await first.write({ hold: '' })
    expect(await first.line('/accept maps')).toContain('What maps-01 has now is taken as it is.')
    await until(() => first.has('joining'), 'the maps are on their way')
    await first.ctx.fiber.dispose()
    await rm(join(first.folder, 'hold'))
    await until(() => !first.has('joining'), 'the command of the run before has ended')

    const second = await colony({ continuePlan: true }, { folder: first.folder })
    second.cast.play('maps-01-2', handOver('What there is of the maps.'))
    await second.begin(TASK)
    expect(managersIn(second)).toEqual(['maps-01-2'])
    expect(second.cast.heard.filter(one => one.who.startsWith('judge: '))).toEqual([])
    expect(await status(second)).toContain('- maps/01: reached')
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nhalf a map\n')
  })
})

describe('a plan whose goals are all reached', { timeout: TIME }, () => {
  /** A run that is to go on with such a plan. */
  const finished = async (): Promise<Colony> => {
    const made = await colony({ continuePlan: true })
    await made.write({ ...PLAN, 'plan/results/STATUS.md': '- book/01: reached\n- maps/01: reached\n' })
    await made.begin(TASK)
    expect(made.cast.heard).toEqual([])
    return made
  }

  it('goes on with what the user wrote while nothing was at work, and with other words than those it began with', async () => {
    const made = await finished()
    made.cast.play(/^request-\d$/, async function* () { yield call('take_on', { answer: 'Two.', understood: 'How many there are.' }) })
    await made.write({ 'messages/late.json': JSON.stringify({ text: 'How many maps are there?' }) })
    await made.begin(TASK)
    expect(managersIn(made)).toEqual(['request-1'])
    expect(made.told('request-1')[0]).toContain('How many maps are there?')
    await made.begin('How many covers are there?')
    expect(managersIn(made)).toEqual(['request-1', 'request-2'])
    expect(made.told('request-2')[0]).toContain('How many covers are there?')
    await made.begin('/stop towers')
    expect(managersIn(made)).toEqual(['request-1', 'request-2'])
    expect(await made.read('plan/PAGE.md')).toMatch(
      /- What you wrote when the work went on was not taken up: nothing was stopped: .*"towers"\n {2}- Write it once more\./,
    )
  })

  it('tells the user which pictures did not arrive with the words it goes on with', async () => {
    const made = await finished()
    const gone = join(made.folder, 'gone.png')
    await made.ctx.plugin(class extends Service {
      constructor(ctx: Context) { super(ctx, 'attachments') }
      imageHostPath({ name }: { readonly name?: string }): string | undefined { return name === 'gone.png' ? gone : undefined }
    })
    /** Begin again with a picture, and wait until that turn is over. */
    const show = async (name: string): Promise<void> => {
      const turns = made.ends().length
      const attachment = { attachmentId: brandString<AttachmentId>('sha256:1'), name, mediaType: 'image/png' as const, bytes: 9, width: 1, height: 1 }
      made.root.followup(createUserMessage({ content: [{ type: 'text', text: TASK }, { type: 'image', attachment }], source: { kind: 'user' } }))
      await until(() => made.ends().length > turns, 'the turn is over')
    }
    const lost = 'The pictures that came with your first words did not reach the teams: '
    await show('elsewhere.png')
    expect(await made.read('plan/PAGE.md')).toContain(`- ${lost}what came with these words is not kept as a file on this machine\n  - Send them once more`)
    // Without words that were kept before, those of now are what the teams work for.
    await rm(join(made.folder, 'plan/results/TASK.json'))
    await show('gone.png')
    expect(await made.read('plan/PAGE.md')).toContain(`- ${lost}the pictures were not kept, because there is no file at ${JSON.stringify(gone)}`)
    expect(JSON.parse(await made.read('plan/results/TASK.json'))).toEqual({ text: TASK, pictures: [] })
  })
})

describe('a goal that one agent makes for its manager', { timeout: TIME }, () => {
  it('is not reached before that manager has taken in what was made inside its thing meanwhile', async () => {
    const [looking, given] = [gate(), gate()]
    const { run: made, cast, over } = await started({}, {
      index: (one) => {
        one.cast.play('index-01/words', handOver('The index.', () => one.write({ 'work/index/index.txt': 'index\n' })))
        one.cast.play('judge: index-01/words', async function* (first, tools) {
          looking.open()
          yield* workUntilOpen(given)
          yield* judge()(first, tools)
        })
        return async function* () {
          const words = { name: 'words', what: 'The index.', answers: [1], inside: ['the index'] }
          let told = yield call('divide', { found: 'No index.', finished: 'An index.', pieces: [words] })
          while (!told.includes('"index-01/words" handed over')) told = yield say('I wait.')
          await one.write({ 'work/index/names.txt': 'names\n' })
          yield* handing('The index with the names.')
        }
      },
    })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'names', within: 'index', understood: 'A list of the names.' })
      await made.write({ 'work/index-names/names.txt': 'names\n' })
      yield* handing('The names.')
    })
    await until(() => looking.isOpen(), 'a judge has the index')
    await made.line('/new-team Write a list of the names.')
    await until(async () => await stateOf(made, 2) === 'given-on', 'the manager of the index is to take the names in')
    given.open()
    await over
    expect(await status(made)).toContain('- index/01: reached')
    expect(await stateOf(made, 2)).toBe('done')
    expect(made.told('request-2')).toEqual([])
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nindex\nnames\nmaps\n')
  })
})

describe('a goal the user stops', { timeout: TIME }, () => {
  it('stays stopped while a nearer version of it is on its way into the whole, and its manager does not go on', async () => {
    const files = { ...LONG_PLAN, 'work/maps/maps.txt': 'maps\n', 'work/index/index.txt': 'index\n' }
    const made = await run({ replans: 0 }, files, undefined, heldCover)
    const [look, end] = [gate(), gate()]
    made.cast.play('maps-01', handOver('Both maps.'))
    made.cast.play('index-01', handOver('The index.', () => until(() => made.told('judge: maps-01').length > 0, 'a judge has the maps')))
    made.cast.play('judge: maps-01', async function* (first, tools) {
      yield* workUntilOpen(look)
      yield* judge({ open: [2], nearer: true })(first, tools)
    })
    made.cast.play('request-1', async function* () {
      yield* workUntilOpen(end)
      yield call('take_on', { answer: 'Two.', understood: 'How many maps there are.' })
    })
    const over = made.begin(TASK)
    await until(async () => made.has('plan/results/STATUS.md') && (await status(made)).includes('index/01: reached'), 'the index is in')
    // It keeps the work going until the maps are dealt with.
    await made.line('How many maps are there?')
    await made.write({ hold: '' })
    look.open()
    await until(() => made.has('joining'), 'the maps are on their way')
    expect(await made.line('/stop maps')).toBe('Stopped: maps.')
    await rm(join(made.folder, 'hold'))
    await until(async () => (await made.read('plan/results/maps-01.md')).includes('## Judged after its work ended'), 'the maps are dealt with')
    end.open()
    await over
    expect(await status(made)).toContain('- maps/01: stopped: the user stopped it')
    expect(made.told('maps-01')).toHaveLength(2)
    expect(managersIn(made)).toEqual(['book-01', 'index-01', 'maps-01', 'request-1'])
    expect(await made.read('parts/whole/current/all.txt')).toBe('cover\nindex\n')
  })
  it('goes to nobody when the folder for it was still being made', async () => {
    const made = await run({ gating: { needs: true }, replans: 0 }, {
      ...LONG_PLAN, 'work/index/index.txt': 'index\n',
      'plan/teams/maps/goals/02-names.md': `---\nneeds: [index/01]\n---\n${goal('Names on the maps.', 'Every street has its name.')}`,
    })
    const [indexed, copying, stopped] = [gate(), gate(), gate()]
    made.cast.play('maps-01', maps(made))
    made.cast.play('index-01', async function* () {
      yield* workUntilOpen(indexed)
      yield* handing('The index.')
    })
    // It works where the maps are made, so the next goal gets a copy.
    made.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* endless('', [])
    })
    const over = made.begin(TASK)
    await until(async () => made.has('plan/results/STATUS.md') && (await status(made)).includes('- maps/01: reached'), 'the maps are in')
    await made.line('Draw the rivers in blue.')
    await until(() => made.told('request-1').length > 1, 'the rivers are at work')
    const actual = await vi.importActual<typeof import('../src/copies.ts')>('../src/copies.ts')
    vi.mocked(workCopy).mockImplementationOnce(async (from, to) => {
      copying.open()
      await until(() => stopped.isOpen(), 'the maps are stopped')
      await actual.workCopy(from, to)
    })
    indexed.open()
    await until(() => copying.isOpen(), 'the folder for the names is being made')
    expect(await made.line('/stop maps')).toBe('Stopped: maps.')
    stopped.open()
    await over
    await until(() => made.has('work/maps-g2'), 'the folder is there')
    expect(managersIn(made)).toEqual(['book-01', 'index-01', 'maps-01', 'request-1'])
    expect(await status(made)).toContain('- maps/01: reached\n- maps/02: stopped: the user stopped it')
  })
})
