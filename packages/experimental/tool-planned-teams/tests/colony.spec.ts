import { afterEach, describe, expect, it } from 'vitest'

import { ASKER_TEXT } from '../src/texts.ts'
import {
  call, content, handingInWhenDone, madeOf, maker, manager, openRun, planner, restUntil, say, takeDown, TASK, TIME, until, workUntil,
} from './colony-fixture.ts'

afterEach(takeDown)

describe('a goal of one thing', () => {
  it('is asked about, made by one agent, looked at by a fresh planner and done; the first turn lasts until then', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', maker('The handbook is in book.txt.'))
    await run.begin()

    const [question = ''] = run.told('question: Handbook: it can be read.')
    expect(question).toContain(`${TASK}\nAbove are the user's words.`)
    const asked = run.cast.heard.find(({ who }) => who.startsWith('question'))
    expect(asked?.tools).toEqual(['structured_output'])
    // Nothing about tools it has not.
    expect(asked?.system).toBe(ASKER_TEXT)
    // It reads that the work is not its own before it reads the work.
    expect(question.indexOf(TASK)).toBeGreaterThan(question.indexOf('You do not do this work'))
    expect(question).toContain('There is no goal above this one.\n\nThe goal, in the words that were written to the one who reaches it, not to you:\n\n<goal>\nHandbook: it can be read.\n</goal>\n\nWhat exists so far: nothing has been made yet.')
    const [brief = ''] = run.told('handbook')
    for (const text of [TASK, 'Everything is written in plain words.', 'You are `handbook`, hired by the planner.', 'Your directory is `work/handbook`.']) expect(brief).toContain(text)
    expect(run.told('planner: look handbook')[0]).toContain('`handbook` handed in its result: The handbook is in book.txt.')
    expect(await run.team('handbook')).toMatchObject({ state: 'done', role: 'worker', hiredBy: 'planner', goal: 'Handbook: it can be read.', result: 'The handbook is in book.txt.' })
    expect(await run.read('colony/TEAMS.md')).toBe('# Teams and workers\n\n- `handbook` (one worker, done): Handbook: it can be read.\n')
  }, TIME)

  it('goes back to planning with what the planner misses, and its agent is told where it stands', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', async function* () {
      yield call('hand_in', { account: 'Done.' })
      yield call('hand_in', { account: 'Now with maps.' })
    })
    run.cast.play('planner: look handbook', async function* () {
      yield call('judge', { team: 'handbook', found: 'There is no map.', verdict: 'sent back', missing: 'The maps.' })
    })
    await run.begin()

    const heard = run.told('handbook')[1] ?? ''
    expect(heard).toContain('Your result was not taken yet. A planner found: There is no map.\n\nMissing: The maps.')
    expect(heard).toContain('Where `handbook` stands. The goal: Handbook: it can be read.\n\nState: working. Get in what is missing: The maps.')
    expect(run.told('planner: look handbook').join('\n')).toContain('Earlier looks sent it back for:\n- The maps.')
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)

  it('takes no result while whoever judges leaves open whether it goes back', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', async function* () {
      yield call('hand_in', { account: 'Done.' })
      yield call('hand_in', { account: 'Now with maps.' })
    })
    const refused: string[] = []
    run.cast.play('planner: look handbook', async function* () {
      // All it wants done stands in `found`.
      refused.push(yield call('judge', { team: 'handbook', found: 'It has no maps. Draw them.' }))
      refused.push(yield call('judge', { team: 'handbook', found: 'It has no maps. Draw them.', verdict: 'sent back' }))
      refused.push(yield call('judge', { team: 'handbook', found: 'It has no maps.', verdict: 'taken', missing: 'The maps.' }))
      yield call('judge', { team: 'handbook', found: 'It has no maps.', verdict: 'sent back', missing: 'The maps.' })
    })
    await run.begin()

    expect(refused[0]).toContain('verdict')
    expect(refused[1]).toContain('`sent back` needs `missing`')
    expect(refused[2]).toContain('a result that is `taken` lacks nothing')
    expect(run.told('handbook')[1]).toContain('A planner found: It has no maps.\n\nMissing: The maps.')
    expect(await run.read('colony/records/handbook.md')).toMatch(/## Not taken by A planner[^]*## Taken by A planner/)
  }, TIME)
})

describe('a goal of several things', () => {
  it('gets a manager who hires teams that hire teams, and who cannot hand in while a part has nobody', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Chapters: 'folder' }, 'The chapters name the maps.'))
    run.cast.play(/^question: chapters/, madeOf({ North: 'file', South: 'file' }))
    let refused = ''
    run.cast.play('handbook', async function* (first) {
      refused = yield call('hand_in', { account: 'Done.' })
      yield* manager(['maps', 'chapters'])(first)
    })
    run.cast.play('handbook/chapters', manager(['north', 'south']))
    run.cast.play(/^handbook\/(maps|chapters\/(north|south))$/, maker())
    await run.begin()

    expect(refused).toBe('Not handed in: nobody was hired for Maps; Chapters. Call `hire` for them. If your folder no longer holds these, call `split` to have it asked again.')
    expect(run.told('handbook')[0]).toContain('- Maps (a file): The Maps can be used.\n- Chapters (a folder): The Chapters can be used.')
    // A file starts without the question.
    expect(run.cast.heard.filter(({ who }) => who.startsWith('question: ')).map(({ who }) => who)).toEqual(['question: Handbook: it can be read.', 'question: chapters: it can be used.'])
    expect(run.told('question: chapters: it can be used.')[0]).toContain('The goals above this one, from the top:\n- Handbook: it can be read.\n  In it, each with somebody of its own: Maps; Chapters')
    for (const team of ['handbook', 'handbook/maps', 'handbook/chapters', 'handbook/chapters/north', 'handbook/chapters/south']) expect((await run.team(team)).state).toBe('done')
    expect(await run.team('handbook/chapters/south')).toMatchObject({ folder: 'work/handbook/chapters/south', hiredBy: 'handbook/chapters', makes: ['South'], order: [1, 2, 2] })
    // Planners look at the first two levels, and only the hirer at what is below.
    expect(run.cast.heard.filter(({ who }) => who.startsWith('planner: look')).map(({ who }) => who).filter((who, index, all) => all.indexOf(who) === index).sort())
      .toEqual(['planner: look handbook', 'planner: look handbook/chapters', 'planner: look handbook/maps'])
    // Whoever looks at one part passes on what it sees wrong elsewhere; whoever looks at the whole has it all before it.
    expect(run.told('planner: look handbook/maps')[0]).toContain('Report what you see wrong outside this piece as well. Write it to `handbook`, who joins the pieces, with `send_message`')
    expect(run.told('planner: look handbook')[0]).not.toContain('outside this piece')
  }, TIME)

  it('is asked about again when one name stands for all of a kind, and is made by one agent when that does not end', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Atlas: it can be read.', 'Handbook: it can be read.'))
    run.cast.play('question: Atlas: it can be read.', madeOf({ 'Every map': 'folder' }))
    run.cast.play('question: Atlas: it can be read.', madeOf({ North: 'file', South: 'file' }))
    run.cast.play(/^question: Handbook/, madeOf({ 'Every chapter': 'file' }))
    run.cast.play('atlas', manager(['north', 'south']))
    run.cast.play(/^(atlas\/(north|south)|handbook)$/, maker())
    await run.begin()

    expect(await run.team('atlas')).toMatchObject({ role: 'manager', parts: ['North', 'South'], state: 'done' })
    expect(run.told('question: Handbook: it can be read.')).toHaveLength(3)
    expect(await run.team('handbook')).toMatchObject({ role: 'worker', state: 'done' })
    expect(await run.read('colony/records/handbook.md')).toContain('It was called a folder, and fewer than two things in it were named.')
  }, TIME)

  it('lets size count for a folder right under the top, and for none above or below it', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Chapters: 'folder', Maps: 'file' }))
    run.cast.play(/^question: chapters/, madeOf({ North: 'folder', South: 'file' }))
    run.cast.play(/^question: north/, madeOf({ Streets: 'file', Parks: 'file' }))
    run.cast.play('handbook', manager(['chapters', 'maps']))
    run.cast.play('handbook/chapters', manager(['north', 'south']))
    run.cast.play('handbook/chapters/north', manager(['streets', 'parks']))
    run.cast.play(/^handbook\/(maps|chapters\/(south|north\/(streets|parks)))$/, maker())
    await run.begin()

    const size = 'It counts how much of the whole result a thing makes up.'
    expect(run.told('question: Handbook: it can be read.')[0]).not.toContain(size)
    expect(run.told('question: chapters: it can be used.')[0]).toContain(size)
    expect(run.told('question: north: it can be used.')[0]).not.toContain(size)
  }, TIME)

  it('sends a part back with what its hirer misses', async () => {
    const run = await openRun({ plannerLooks: 1 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play(/^question/, madeOf({ Maps: 'file', Index: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      yield call('hire', { goal: 'Index: every street.' })
      yield* restUntil(/`handbook\/maps` has handed in/)
      yield call('judge', { team: 'handbook/maps', found: 'One map.', verdict: 'sent back', missing: 'The second map.' })
      yield* restUntil(/`handbook\/maps` has handed in, for the 2\. time: Both maps\./)
      yield call('judge', { team: 'maps', found: 'Both maps.', verdict: 'taken' })
      yield* restUntil(/`handbook\/index` has handed in/)
      yield call('judge', { team: 'index', found: 'Every street.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    run.cast.play('handbook/maps', async function* () {
      yield call('hand_in', { account: 'One map.' })
      yield call('hand_in', { account: 'Both maps.' })
    })
    // It hands in once the other part was sent back and handed in again.
    run.cast.play('handbook/index', async function* () {
      while (!run.has('colony/records/handbook/maps.md') || !(await run.read('colony/records/handbook/maps.md')).includes('Taken by')) yield call('look')
      yield call('hand_in', { account: 'The index.' })
    })
    await run.begin()

    expect(run.told('handbook/maps')[1]).toContain('Your result was not taken yet. `handbook` found: One map.\n\nMissing: The second map.')
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)

  it('ends the turn of a manager that hands in while its hires are at work', async () => {
    const run = await openRun({ plannerLooks: 1 })
    let isEarly = false
    let heard = ''
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play(/^question/, madeOf({ Maps: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      isEarly = true
      heard = yield call('hand_in', { account: 'Nothing yet.' })
      yield call('judge', { team: 'maps', found: 'Both maps.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    run.cast.play('handbook/maps', async function* () {
      while (!isEarly) yield call('look')
      for (let looks = 0; looks < 5; looks += 1) yield call('look')
      yield call('hand_in', { account: 'Both maps.' })
    })
    await run.begin()

    // The refusal and the message it waited for reach it together: its model was not asked in between.
    expect(heard).toMatch(/^Not handed in: `handbook\/maps` is not done\. You get a message about each\./)
    expect(heard).toContain('`handbook/maps` has handed in: Both maps.')
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)

  it('finishes with two places for live agents, one branch after the other', async () => {
    const run = await openRun({ plannerLooks: 1 }, { places: 2 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ North: 'folder', South: 'folder' }))
    run.cast.play(/^question/, madeOf({ Text: 'file', Map: 'file' }))
    run.cast.play('handbook', manager(['north', 'south']))
    run.cast.play(/^handbook\/(north|south)$/, manager(['text', 'map']))
    run.cast.play(/\/(text|map)$/, maker())
    await run.begin()

    expect((await run.team('handbook')).state).toBe('done')
    expect((await run.team('handbook/south/map')).state).toBe('done')
  }, TIME)
})

describe('an agent whose piece is bigger than it looked', () => {
  it('has the question asked again and manages the team from then on, with the model of a manager', async () => {
    const run = await openRun({ manager: { agentPreset: 'manager', provider: 'mock', model: 'mock-manager' } })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({}))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Text: 'file' }))
    run.cast.play('handbook', async function* (first) {
      const heard = yield call('split')
      expect(heard).toContain('You manage this team. The goal is yours')
      yield* manager(['maps', 'text'])(first)
    })
    run.cast.play(/^handbook\//, maker())
    await run.begin()

    expect(run.told('question: Handbook: it can be read.')[1]).toContain('somebody has begun with it, and thinks that it may be several things.')
    expect(await run.team('handbook')).toMatchObject({ role: 'manager', parts: ['Maps', 'Text'], state: 'done' })
    const asked = run.cast.heard.filter(({ who }) => who === 'handbook').map(({ system, model }) => ({ manages: system.includes('You manage this team.'), model }))
    expect([asked[0], asked.at(-1)]).toEqual([{ manages: false, model: 'mock' }, { manages: true, model: 'mock-manager' }])
  }, TIME)

  it('manages from its first hire on, with the model of a manager, without having the question asked again', async () => {
    const run = await openRun({ manager: { agentPreset: 'manager', provider: 'mock', model: 'mock-manager' } })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({}))
    run.cast.play(/^question: Maps/, madeOf({}))
    run.cast.play('handbook', manager(['maps']))
    run.cast.play('handbook/maps', maker())
    await run.begin()

    expect(await run.team('handbook')).toMatchObject({ role: 'manager', state: 'done' })
    expect(await run.read('colony/records/handbook.md')).toContain('Became a folder')
    const models = run.cast.heard.filter(({ who }) => who === 'handbook').map(({ model }) => model)
    expect([models[0], models.at(-1)]).toEqual(['mock', 'mock-manager'])
  }, TIME)

  it('cannot hire on the deepest level', async () => {
    const run = await openRun({}, { maxDepth: 1 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    const heard: string[] = []
    run.cast.play('handbook', async function* () {
      heard.push(yield call('hire', { goal: 'Maps: both.' }), yield call('split'))
      yield call('hand_in', { account: 'Done.' })
    })
    await run.begin()

    expect(run.cast.heard.some(({ who }) => who.startsWith('question'))).toBe(false)
    for (const text of heard) expect(text).toContain('You are at the deepest level of teams and cannot hire. Make it yourself.')
  }, TIME)
})

describe('an agent that ends its turn with its goal open', () => {
  it('is sent back twice, then counts as stopped, and a planner that does nothing about it ends the team', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', async function* () {
      for (;;) yield say('I would rather not.')
    })
    run.cast.play('planner: stopped handbook', async function* () { yield say('Let it be.') })
    await run.begin()

    expect(run.told('handbook').slice(1, 3)).toEqual(Array.from({ length: 2 }, () => 'Your goal is still open and nobody works for you. Go on, or call `hand_in` when it is reached.'))
    expect(run.told('planner: stopped handbook')[0]).toContain('stopped before it handed in. The last it wrote: I would rather not.')
    expect((await run.team('handbook')).ended).toBe('It stopped, and the planner that was called neither wrote to it nor ended it.')
  }, TIME)

  it('is reported to the manager who hired it, who can hire again', async () => {
    const run = await openRun({ plannerLooks: 1, idleNudges: 0 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Text: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      yield call('hire', { goal: 'Text: all of it.' })
      let heard = yield* restUntil(/`handbook\/maps` stopped before it handed in/)
      heard += yield call('change_team', { team: 'handbook/maps', end: 'It stopped.' })
      heard += yield call('hire', { goal: 'Maps: both.' })
      while (!/maps-2` has handed in/.test(heard) || !/text` has handed in/.test(heard)) heard += yield say('I wait.')
      yield call('judge', { team: 'maps-2', found: 'Both maps.', verdict: 'taken' })
      yield call('judge', { team: 'text', found: 'All of it.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    run.cast.play('handbook/maps', async function* () { yield say('I cannot draw.') })
    run.cast.play('handbook/maps-2', maker())
    run.cast.play('handbook/text', maker())
    await run.begin()

    expect(await run.team('handbook/maps')).toMatchObject({ ended: 'It stopped.' })
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)
})

describe('a model that cannot be asked', () => {
  it('is asked again after a pause: by the same agent for a goal, by a fresh one for the question and a look', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', maker())
    for (const who of ['question: Handbook: it can be read.', 'handbook', 'planner: look handbook']) run.cast.silence(who, 2)
    await run.begin()
    expect(await run.team('handbook')).toMatchObject({ state: 'done', result: 'It is made.' })
    expect(new Set(run.cast.names.values())).toEqual(new Set(['lead', 'question: Handbook: it can be read.', 'handbook', 'planner: look handbook']))
    expect([...run.cast.names.values()].filter(name => name === 'planner: look handbook')).toHaveLength(3)
  }, TIME)

  it('counts its agent as stopped when it stays so, with the reason', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.silence('handbook', 100)
    run.cast.play('planner: stopped handbook', async function* () { yield call('change_team', { team: 'handbook', end: 'Nobody can work on it.' }) })
    await run.begin()
    expect(run.told('planner: stopped handbook')[0]).toContain('The last it wrote: The provider has no credit.')
    expect((await run.team('handbook')).ended).toBe('Nobody can work on it.')
  }, TIME)
})

describe('a result nobody judges', () => {
  it('counts as taken after two planners said nothing about it, and the record says so', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('handbook', maker())
    run.cast.play(/^planner: look/, async function* () { for (;;) yield say('It is nice.') })
    await run.begin()
    expect((await run.team('handbook')).state).toBe('done')
    expect(await run.read('colony/records/handbook.md')).toContain('Taken without a look')
  }, TIME)
})

describe('the first planner', () => {
  it('cannot hire before it wrote what everybody has to know and what is a folder in this job', async () => {
    const run = await openRun()
    const refused: string[] = []
    run.cast.play('lead', async function* (first) {
      expect(first).toContain('Write `colony/JOB.md` and `colony/TEAM-OR-WORKER.md`. Then call `hire`, and end your turn.')
      refused.push(yield call('hire', { goal: 'Handbook: it can be read.' }))
      yield call('write', { path: 'colony/JOB.md', text: 'Everything is written in plain words.' })
      refused.push(yield call('hire', { goal: 'Handbook: it can be read.' }))
      yield* planner('Handbook: it can be read.')(first)
    })
    run.cast.play('handbook', maker())
    await run.begin()
    expect(refused[0]).toContain('Write `colony/JOB.md` first: everybody you hire is given it.')
    expect(refused[1]).toContain('Write `colony/TEAM-OR-WORKER.md` first: whoever divides the work goes by it.')
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)

  it('is not written to by the teams', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    let refused = ''
    run.cast.play('handbook', async function* () {
      refused = yield call('send_message', { agent: 'lead', message: 'Which town?' })
      yield call('hand_in', { account: 'Done.' })
    })
    await run.begin()
    expect(refused).toContain('`lead` reads no messages while the colony works.')
  }, TIME)
})

describe('what planners add during the run', () => {
  it('measures every goal that is divided, as it was written last', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.', 'Atlas: it can be read.'))
    run.cast.play('question: Atlas: it can be read.', madeOf({ Maps: 'file', Towns: 'folder' }))
    run.cast.play('handbook', maker())
    run.cast.play('planner: look handbook', async function* (first) {
      expect(first).toContain('# `colony/TEAM-OR-WORKER.md` as it stands\n\nA chapter is a file, and a book is a folder.')
      yield call('write', { path: 'colony/TEAM-OR-WORKER.md', text: 'Two chapters are one worker\'s.' })
      yield* content(first)
    })
    run.cast.play('atlas', async function* (first) {
      await until(async () => (await run.team('handbook')).state === 'done', 'the handbook is done')
      yield* manager(['maps', 'towns'])(first)
    })
    run.cast.play(/^atlas\//, maker())
    await run.begin()
    expect(run.told('question: Handbook: it can be read.')[0]).toContain('A chapter is a file, and a book is a folder.')
    expect(run.told('question: towns: it can be used.')[0]).toContain('Two chapters are one worker\'s.')
    const hiring = run.cast.heard.filter(({ tools }) => tools.includes('hand_in'))
    expect(new Set(hiring.map(({ who }) => who))).toEqual(new Set(['handbook', 'atlas', 'atlas/maps', 'atlas/towns']))
    for (const { system, tools } of hiring) {
      expect(tools).toContain('hire')
      expect(system).toContain('What is a folder and what is a file in this job, `colony/TEAM-OR-WORKER.md` says by examples.')
    }
    for (const who of ['handbook', 'atlas/maps']) expect(run.told(who)[0]).toContain('# What is a folder and what is a file in this job\n\n')
  }, TIME)

  it('reaches a team at work and every team after it', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.', 'Poster: it can be hung.'))
    run.cast.play('handbook', maker())
    run.cast.play('planner: look handbook', async function* (first) {
      yield call('write', { path: 'colony/JOB.md', text: 'Every page has a number.' })
      yield call('write', { path: 'colony/roles/worker.md', text: 'Write short sentences.' })
      yield* content(first)
    })
    let heard = ''
    run.cast.play('poster', async function* () {
      heard = yield* workUntil(/Every page has a number/)
      yield call('hand_in', { account: 'Done.' })
    })
    await run.begin()
    expect(heard).toContain('A planner changed what this job\'s agents have to know. It holds from now on:\n\n# `colony/JOB.md`\n\nEvery page has a number.\n\n# `colony/roles/worker.md`\n\nWrite short sentences.')
  }, TIME)

  it('adds a check only when it refuses what it should, and a check sends results back and calls a planner', async () => {
    const run = await openRun()
    const told: string[] = []
    const command = 'grep -q map "$RESULT/book.txt" || { echo "$TEAM has no map"; exit 10; }'
    await run.write('bad/book.txt', 'text only\n')
    run.cast.play('lead', async function* (first) {
      told.push(yield call('set_check', { name: 'maps', command: 'true', refuses: 'bad' }))
      told.push(yield call('set_check', { name: 'maps', command: 'exit 1', refuses: 'bad' }))
      told.push(yield call('set_check', { name: 'maps', command, refuses: 'bad' }))
      yield* planner('Handbook: it can be read.')(first)
    })
    run.cast.play('handbook', async function* () {
      yield call('write', { path: 'work/handbook/book.txt', text: 'text' })
      told.push(yield call('hand_in', { account: 'Done.' }))
      told.push(yield call('hand_in', { account: 'Done again.' }))
      yield call('write', { path: 'work/handbook/book.txt', text: 'a map' })
      yield call('hand_in', { account: 'With a map.' })
    })
    run.cast.play('planner: refused handbook', async function* () { yield say('The check is right.') })
    await run.begin()

    expect(told[0]).toContain('The check was not added. It let `bad` through, which it has to refuse. It refuses with exit code 10.')
    expect(told[1]).toContain('The check was not added. It failed itself, so it can tell nothing.')
    expect(told[2]).toContain('`maps` refused `bad` as it should, and looks from now on at every result handed in by `**`. It said: example has no map')
    expect(told[3]).toContain('Your result was not taken yet. A check of this job found: `maps`: handbook has no map')
    expect(run.told('planner: refused handbook')[0]).toContain('The check `maps` has refused the result of `handbook` 2 times in a row.')
    expect(run.told('planner: look handbook')).toHaveLength(2)
    expect(await run.team('handbook')).toMatchObject({ state: 'done', checks: [{ name: 'maps', passed: true }] })
  }, TIME)
})

describe('a check that fails itself', () => {
  it('holds nothing up, and a planner is told once', async () => {
    const run = await openRun()
    run.cast.play('lead', async function* (first) {
      yield call('set_check', { name: 'maps', command: '[ "$TEAM" = example ] && exit 10; echo "no such program"; exit 3', refuses: '.' })
      yield* planner('Handbook: it can be read.', 'Poster: it can be seen.')(first)
    })
    run.cast.play(/^(handbook|poster)$/, maker())
    run.cast.play(/^planner: broken/, async function* () { yield say('I will see.') })
    await run.begin()
    const told = run.cast.heard.filter(({ who }) => who.startsWith('planner: broken')).map(({ text }) => text)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('no such program')
    expect([(await run.team('handbook')).state, (await run.team('poster')).state]).toEqual(['done', 'done'])
  }, TIME)
})

describe('a standstill', () => {
  it('counts whoever leaves a result unjudged as stopped when everybody else waits for that', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Chapters: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      yield call('hire', { goal: 'Chapters: all of them.' })
      for (;;) yield say('I wait.')
    })
    run.cast.play('handbook/maps', maker())
    run.cast.play('handbook/chapters', async function* () {
      yield call('wait_for', { team: 'handbook/maps' })
      yield* restUntil(/which you waited for/)
    })
    await run.begin()

    expect(run.told('handbook').join('\n')).toContain('- `handbook/maps`: handed in, and waits for you to open and judge it\n- `handbook/chapters`: working')
    expect(run.told('planner: stopped handbook')[0]).toContain('`handbook`, which a planner hired, stopped before it handed in. The last it wrote: I wait.')
    expect(await run.read('colony/TEAMS.md')).toContain('- `handbook` (team of 2, ended)')
  }, TIME)

  it('lets go on what an agent put on hold and forgot, but not what the user did', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      yield call('change_team', { team: 'maps', paused: true })
      yield* restUntil(/maps` has handed in/)
      yield call('judge', { team: 'maps', found: 'Both maps.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    run.cast.play('handbook/maps', async function* () {
      yield* workUntil(/Take your time\./)
      yield call('hand_in', { account: 'Both maps.' })
    })
    const over = run.begin()
    await until(async () => run.has('colony/teams/handbook/maps.json') && (await run.team('handbook/maps')).paused, 'the maps are on hold')
    await until(async () => !(await run.team('handbook/maps')).paused, 'the maps go on')

    expect(await run.drop({ team: 'handbook/maps', pause: true })).toBe('')
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(await run.team('handbook/maps')).toMatchObject({ paused: true, state: 'working' })
    expect(await Promise.all([run.drop({ to: 'handbook/maps', text: 'Take your time.' }), run.drop({ team: 'handbook/maps', pause: false })])).toEqual(['', ''])
    await over
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)
})

describe('from outside', () => {
  it('the user writes to a team or a planner, changes a goal, and holds a team', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    let last = ''
    run.cast.play('handbook', async function* () {
      yield* workUntil(/Use a bigger script\./)
      yield* workUntil(/The user changed your goal\. It was: Handbook: it can be read\.\n\nIt is now: Handbook: with maps\./)
      last = yield* workUntil(/Go on\./)
      yield call('hand_in', { account: 'Done.' })
    })
    run.cast.play('planner: said', async function* () { yield say('Noted.') })
    const over = run.begin()
    await until(() => run.told('handbook').length > 0, 'the handbook is at work')

    expect(await run.drop({ to: 'handbook', text: 'Use a bigger script.' })).toBe('')
    expect(await run.drop({ to: 'planner', text: 'I like it.' })).toBe('')
    expect(await run.drop({ team: 'handbook', goal: 'Handbook: with maps.' })).toBe('')
    expect((await run.team('handbook')).goal).toBe('Handbook: with maps.')
    await until(() => run.told('handbook').some(text => text.includes('The user changed your goal')), 'the new goal is known')

    // Two changes at the same moment both hold.
    expect(await Promise.all([run.drop({ team: 'handbook', pause: true }), run.drop({ to: 'planner', text: 'Wait.' })])).toEqual(['', ''])
    expect(await run.team('handbook')).toMatchObject({ paused: true, goal: 'Handbook: with maps.' })
    await new Promise(resolve => setTimeout(resolve, 100))
    const steps = run.told('handbook').length
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(run.told('handbook')).toHaveLength(steps)

    // A program that watches the run writes to one agent: its words are not the user's.
    const id = [...run.cast.names].find(([, name]) => name === 'handbook')?.[0]
    expect(await Promise.all([run.drop({ to: id, text: 'Your command was ended.' }), run.drop({ team: 'handbook', pause: false })])).toEqual(['', ''])
    expect(await run.read('colony/USER.md')).not.toContain('Your command was ended.')
    expect(await run.drop({ to: 'handbook', text: 'Go on.' })).toBe('')
    await over
    expect(last).toContain('Go on.')
    expect(run.told('planner: said')[0]).toContain('The user says: I like it.')
    expect(await run.read('colony/USER.md')).toMatch(/, to `handbook`: Use a bigger script\.\n- \d\d:\d\d, to all: I like it\.\n/)
    expect(await run.drop({ team: 'poster', pause: true })).toContain('No team is named `poster`.')
  }, TIME)

  it('the user hires a team of their own, and one under a manager who did not think of it', async () => {
    const run = await openRun()
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Text: 'file' }))
    run.cast.play('handbook', async function* () {
      yield* workUntil(/index` has handed in/)
      yield call('judge', { team: 'index', found: 'It lists every page.', verdict: 'taken' })
      yield* manager(['maps', 'text'])('')
    })
    run.cast.play(/^(poster|handbook\/.*)$/, maker())
    const over = run.begin()
    await until(() => run.told('handbook').length > 0, 'the manager is at work')
    expect(await run.drop({ hire: 'Index: it lists every page.', under: 'handbook' })).toBe('')
    expect(await run.drop({ hire: 'Poster: it can be seen.' })).toBe('')
    await over
    expect(await run.read('colony/TEAMS.md')).toBe([
      '# Teams and workers\n',
      '- `handbook` (team of 3, done): Handbook: it can be read.',
      '  - `handbook/index` (one worker, done): Index: it lists every page.',
      '  - `handbook/maps` (one worker, done): maps: it can be used.',
      '  - `handbook/text` (one worker, done): text: it can be used.',
      '- `poster` (one worker, done): Poster: it can be seen.\n',
    ].join('\n'))
  }, TIME)

  it('a changed goal opens a team again that was done, and those above it', async () => {
    const run = await openRun({ plannerLooks: 1 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play('question: Handbook: it can be read.', madeOf({ Maps: 'file', Text: 'file' }))
    run.cast.play('handbook', async function* () {
      yield call('hire', { goal: 'Maps: both.' })
      yield call('hire', { goal: 'Text: all of it.' })
      yield* restUntil(/maps` has handed in/)
      yield call('judge', { team: 'maps', found: 'Both maps.', verdict: 'taken' })
      yield* restUntil(/The user changed the goal of `handbook\/maps`, which was done\./)
      yield* restUntil(/maps` has handed in, for the 2\. time/)
      yield call('judge', { team: 'maps', found: 'Three maps.', verdict: 'taken' })
      yield* restUntil(/text` has handed in/)
      yield call('judge', { team: 'text', found: 'All of it.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    run.cast.play('handbook/maps', async function* () {
      yield call('hand_in', { account: 'Both maps.' })
      yield call('hand_in', { account: 'Three maps.' })
    })
    run.cast.play('handbook/text', async function* () {
      yield* workUntil(/Finish\./)
      yield call('hand_in', { account: 'All of it.' })
    })
    const over = run.begin()
    await until(async () => run.has('colony/teams/handbook/maps.json') && (await run.team('handbook/maps')).state === 'done', 'the maps are done')
    expect(await run.drop({ team: 'handbook/maps', goal: 'Maps: three.' })).toBe('')
    await until(async () => (await run.team('handbook/maps')).result === 'Three maps.' && (await run.team('handbook/maps')).state === 'done', 'the maps are done again')
    expect(await run.drop({ to: 'handbook/text', text: 'Finish.' })).toBe('')
    await over
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)
})

describe('a team that needs another one', () => {
  it('waits for it, and is refused where both would wait', async () => {
    const run = await openRun({ plannerLooks: 1 })
    run.cast.play('lead', planner('Handbook: it can be read.'))
    run.cast.play(/^question/, madeOf({ Maps: 'file', Text: 'file' }))
    run.cast.play('handbook', manager(['maps', 'text']))
    let circle = ''
    let waited = ''
    run.cast.play('handbook/text', async function* () {
      circle = yield call('wait_for', { team: 'handbook' })
      waited = yield call('wait_for', { team: 'handbook/maps' })
      yield call('hand_in', { account: 'All of it.' })
    })
    run.cast.play('handbook/maps', async function* () {
      while (!run.has('colony/teams/handbook/text.json') || (await run.team('handbook/text')).waitsFor.length === 0) yield call('look')
      yield call('hand_in', { account: 'Both maps.' })
    })
    await run.begin()
    expect(circle).toContain('`handbook` cannot be done before you are, so you would both wait.')
    // Its model is asked again only when there is something new.
    expect(waited).toMatch(/`handbook\/maps`, which you waited for, is done\. It is in `work\/handbook\/maps`\./)
    expect((await run.team('handbook')).state).toBe('done')
  }, TIME)
})

describe('a stopped run', () => {
  it('goes on from its files: done teams stay done, the others get fresh agents that know what was there', async () => {
    const first = await openRun({ plannerLooks: 1 })
    first.cast.play('lead', planner('Handbook: it can be read.'))
    first.cast.play(/^question/, madeOf({ Maps: 'file', Text: 'file' }))
    first.cast.play('handbook', manager(['maps', 'text']))
    first.cast.play('handbook/maps', maker('Both maps.'))
    first.cast.play('handbook/text', async function* () { for (;;) yield call('look') })
    void first.begin()
    await until(async () => first.has('colony/teams/handbook/text.json') && (await first.team('handbook/maps')).state === 'done' && (await first.team('handbook/text')).state === 'working', 'one part is done and the other at work')
    await first.ctx.fiber.dispose()

    const second = await openRun({ plannerLooks: 1, continueRun: true }, { folder: first.folder })
    second.cast.play('handbook', async function* () {
      yield* restUntil(/`handbook\/text` has handed in/)
      yield call('judge', { team: 'handbook/text', found: 'All of it.', verdict: 'taken' })
      yield* handingInWhenDone()
    })
    second.cast.play('handbook/text', maker('All of it.'))
    await second.begin()

    expect(second.told('lead')).toEqual([])
    expect(second.told('handbook')[0]).toContain('Another agent worked on this goal and is gone; the state was `working`.')
    expect(second.told('handbook')[0]).toContain('- Maps (a file; `handbook/maps` done): The Maps can be used.')
    expect(second.told('handbook/maps')).toEqual([])
    expect(await second.team('handbook')).toMatchObject({ state: 'done', parts: ['Maps', 'Text'] })
  }, TIME)
})
