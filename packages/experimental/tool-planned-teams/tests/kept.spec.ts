import { mkdir, mkdtemp, readdir, readFile, readlink, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { bringBack, EARLIER_FILE, keepEarlier, keepPlan, keepTask, keepTeam, keptPlan, readEarlier, readTask, TASK_FILE } from '../src/kept.ts'
import type { PlanFolder } from '../src/requests.ts'
import { removeLocked } from '../src/versions.ts'
import { call, colony, gate, handing, judge, LONG_PLAN, started, takeDown, TASK, TIME, until, workUntilOpen } from './colony-fixture.ts'

afterEach(takeDown, TIME)

let folder: string
/** The plan folder of a case that needs no run. */
let plan: PlanFolder

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'planned-teams-kept-'))
  plan = { dir: join(folder, 'plan'), shown: 'plan' }
  await mkdir(plan.dir)
})

afterEach(() => removeLocked(folder))

/** Write files into the plan folder. */
async function put(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(plan.dir, path)), { recursive: true })
    await writeFile(join(plan.dir, path), text)
  }
}

const read = (path: string): Promise<string> => readFile(join(plan.dir, path), 'utf8')

/** Every file in a folder of the plan folder, by its path from there. */
async function filesIn(path: string): Promise<string[]> {
  const from = join(plan.dir, path)
  const entries = await readdir(from, { recursive: true, withFileTypes: true })
  return entries.filter(entry => !entry.isDirectory()).map(entry => relative(from, join(entry.parentPath, entry.name))).sort()
}

describe('what the user asked for', () => {
  it('is read back as it was written, with copies of the pictures that came with it', async () => {
    const text = 'Write a handbook:\r\n\t"The town" \uD83D and nothing else.  \n'
    await put({ 'from/harbour.png': 'a harbour', 'from/old/harbour.png': 'an old harbour' })
    const kept = await keepTask(plan, text, [join(plan.dir, 'from/harbour.png'), join(plan.dir, 'from/old/harbour.png')])
    expect(kept).toEqual({ text, pictures: ['plan/results/task/harbour.png', 'plan/results/task/2-harbour.png'] })
    expect(await readTask(plan.dir)).toEqual(kept)
    expect(await read('results/task/2-harbour.png')).toBe('an old harbour')
  })

  it('takes the place of an earlier one, whose pictures stay as they are', async () => {
    await put({ 'from/town.png': 'the town' })
    await keepTask(plan, 'Draw the town.', [join(plan.dir, 'from/town.png')])
    await put({ 'from/town.png': 'the town by night' })
    await keepTask(plan, 'Draw the town by night.', [join(plan.dir, 'from/town.png')])
    expect(await readTask(plan.dir)).toEqual({ text: 'Draw the town by night.', pictures: ['plan/results/task-2/town.png'] })
    expect(await read('results/task/town.png')).toBe('the town')
    expect((await readdir(join(plan.dir, 'results'))).sort()).toEqual([TASK_FILE, 'task', 'task-2'])
  })

  it('is not kept without a picture that came with it, and what was kept before stays', async () => {
    await keepTask(plan, 'Draw the town.', [])
    const missing = join(plan.dir, 'harbour.png')
    await expect(keepTask(plan, 'Draw the harbour.', [missing])).rejects.toThrow(`the pictures were not kept, because there is no file at ${JSON.stringify(missing)}`)
    expect(await readTask(plan.dir)).toEqual({ text: 'Draw the town.', pictures: [] })
  })

  it('is not there when none was kept', async () => {
    expect(await readTask(plan.dir)).toBeUndefined()
  })

  it.each([
    ['nothing', 'null'],
    ['a list', '[]'],
    ['only a text', '"Draw the town."'],
    ['no words', '{ "pictures": [] }'],
    ['a number for the words', '{ "text": 7, "pictures": [] }'],
    ['no list of pictures', '{ "text": "Draw the town." }'],
    ['one picture that is in no list', '{ "text": "Draw the town.", "pictures": "town.png" }'],
    ['a picture without a path', '{ "text": "Draw the town.", "pictures": ["town.png", null] }'],
  ])('cannot be taken from a file that holds %s, and the error names the file', async (_what, text) => {
    await put({ [`results/${TASK_FILE}`]: text })
    await expect(readTask(plan.dir)).rejects.toThrow(`${join(plan.dir, 'results', TASK_FILE)} does not hold what the user asked for: it needs "text" and "pictures"`)
  })

  it('is not taken for missing when its file is cut off or cannot be read', async () => {
    for (const text of ['', '{ "text": "Draw the']) {
      await put({ [`results/${TASK_FILE}`]: text })
      await expect(readTask(plan.dir)).rejects.toThrow('JSON')
    }
    await removeLocked(join(plan.dir, 'results', TASK_FILE))
    await mkdir(join(plan.dir, 'results', TASK_FILE))
    await expect(readTask(plan.dir)).rejects.toThrow('EISDIR')
  })
})

describe('how far the numbers of earlier plans had come', () => {
  it('is read back as it was kept last, and is nothing for a folder without the file', async () => {
    expect(await readEarlier(plan.dir)).toEqual({ requests: 0, versions: {} })
    await keepEarlier(plan.dir, { requests: 2, versions: { maps: 3 } })
    await keepEarlier(plan.dir, { requests: 7, versions: { 'maps/streets': 1, 'whole': 4 } })
    expect(await readEarlier(plan.dir)).toEqual({ requests: 7, versions: { 'maps/streets': 1, 'whole': 4 } })
    expect(await readdir(join(plan.dir, 'results'))).toEqual([EARLIER_FILE])
  })

  it.each([
    ['nothing', 'null'],
    ['no number of requests', '{ "versions": {} }'],
    ['a text for the number of requests', '{ "requests": "7", "versions": {} }'],
    ['no versions', '{ "requests": 7 }'],
    ['nothing for the versions', '{ "requests": 7, "versions": null }'],
    ['a version that is no number', '{ "requests": 7, "versions": { "maps": "3" } }'],
  ])('is not guessed from a file that holds %s, and the error names the file', async (_what, text) => {
    await put({ [`results/${EARLIER_FILE}`]: text })
    await expect(readEarlier(plan.dir)).rejects.toThrow(`${join(plan.dir, 'results', EARLIER_FILE)} does not hold the numbers of earlier plans: it needs "requests" and "versions"`)
  })
})

describe('the plan that is kept', () => {
  it('holds what a plan is read from and nothing else, in place of the one before', async () => {
    await put({ 'PROJECT.md': 'A town.', 'WHOLE.md': 'A book.', 'teams/maps/TEAM.md': 'Maps.', 'teams/maps/goals/01-maps.md': 'The maps.', 'PAGE.md': 'A page.' })
    await symlink('TEAM.md', join(plan.dir, 'teams/maps/ABOUT.md'))
    await keepPlan(plan.dir)
    expect(await filesIn('results/plan')).toEqual(['PROJECT.md', 'WHOLE.md', 'teams/maps/ABOUT.md', 'teams/maps/TEAM.md', 'teams/maps/goals/01-maps.md'])
    expect(await readlink(join(plan.dir, 'results/plan/teams/maps/ABOUT.md'))).toBe('TEAM.md')

    await removeLocked(join(plan.dir, 'WHOLE.md'))
    await removeLocked(join(plan.dir, 'teams/maps'))
    await put({ 'teams/index/TEAM.md': 'An index.', 'notes/style.md': 'Short words.', 'results/plan.part/teams/half/TEAM.md': 'Left by a stop.' })
    await keepPlan(plan.dir)
    expect(await filesIn('results/plan')).toEqual(['PROJECT.md', 'notes/style.md', 'teams/index/TEAM.md'])
    expect(await readdir(join(plan.dir, 'results'))).toEqual(['plan'])
  })

  it('takes in the team a request opened since', async () => {
    await put({ 'PROJECT.md': 'A town.', 'teams/maps/TEAM.md': 'Maps.' })
    await keepPlan(plan.dir)
    await put({ 'PROJECT.md': 'Half a chan', 'teams/maps/teams/harbour/TEAM.md': 'The harbour.' })
    await keepTeam(plan.dir, 'teams/maps/teams/harbour')
    expect(await filesIn('results/plan')).toEqual(['PROJECT.md', 'teams/maps/TEAM.md', 'teams/maps/teams/harbour/TEAM.md'])
    expect(await read('results/plan/PROJECT.md')).toBe('A town.')
  })

  it('is found also when the process ended before it had its name', async () => {
    expect(keptPlan(plan.dir)).toBeUndefined()
    await put({ 'PROJECT.md': 'A town.' })
    await keepPlan(plan.dir)
    await rename(join(plan.dir, 'results/plan'), join(plan.dir, 'results/plan.part'))
    expect(keptPlan(plan.dir)).toBe(join(plan.dir, 'results/plan.part'))
    // While both are there the second one is not complete.
    await put({ 'results/plan/PROJECT.md': 'A town.' })
    expect(keptPlan(plan.dir)).toBe(join(plan.dir, 'results/plan'))
  })

  it('takes the place of the one in the plan folder, whose files are put aside each time in a folder of their own', async () => {
    await put({ 'PROJECT.md': 'A town.', 'WHOLE.md': 'A book.', 'teams/maps/TEAM.md': 'Maps.' })
    await keepPlan(plan.dir)
    await removeLocked(join(plan.dir, 'WHOLE.md'))
    await put({ 'PROJECT.md': 'Half a chan', 'teams/legend/TEAM.md': 'The leg', 'notes/style.md': 'Short', 'PAGE.md': 'A page.' })
    const kept = keptPlan(plan.dir) ?? ''
    expect(await bringBack(plan.dir, kept)).toBe('results/plan-unread-1')
    expect(await filesIn('results/plan-unread-1')).toEqual(['PROJECT.md', 'notes/style.md', 'teams/legend/TEAM.md', 'teams/maps/TEAM.md'])
    expect((await readdir(plan.dir)).sort()).toEqual(['PAGE.md', 'PROJECT.md', 'WHOLE.md', 'results', 'teams'])
    expect(await filesIn('teams')).toEqual(['maps/TEAM.md'])
    expect(await read('PROJECT.md')).toBe('A town.')

    await put({ 'PROJECT.md': 'Half another chan' })
    expect(await bringBack(plan.dir, kept)).toBe('results/plan-unread-2')
    expect([await read('PROJECT.md'), await read('results/plan-unread-1/PROJECT.md'), await read('results/plan-unread-2/PROJECT.md')])
      .toEqual(['A town.', 'Half a chan', 'Half another chan'])
  })
})

describe('what a team wrote about its material', () => {
  it('stays when the kept plan is brought back, for each team that plan has', async () => {
    await put({ 'PROJECT.md': 'A town.', 'teams/maps/TEAM.md': 'Maps.', 'teams/maps/teams/old/TEAM.md': 'Old maps.', 'teams/maps/MATERIAL.md': 'Two maps.' })
    await keepPlan(plan.dir)
    await put({ 'teams/maps/MATERIAL.md': 'Three maps.', 'teams/maps/teams/old/MATERIAL.md': 'A map of 1850.', 'teams/legend/MATERIAL.md': 'A legend.' })
    await bringBack(plan.dir, keptPlan(plan.dir) ?? '')
    expect(await filesIn('teams')).toEqual(['maps/MATERIAL.md', 'maps/TEAM.md', 'maps/teams/old/MATERIAL.md', 'maps/teams/old/TEAM.md'])
    expect([await read('teams/maps/MATERIAL.md'), await read('teams/maps/teams/old/MATERIAL.md')]).toEqual(['Three maps.', 'A map of 1850.'])
  })

  it('is not looked for in a plan folder without teams', async () => {
    await put({ 'PROJECT.md': 'A town.', 'teams/maps/TEAM.md': 'Maps.' })
    await keepPlan(plan.dir)
    await removeLocked(join(plan.dir, 'teams'))
    await bringBack(plan.dir, keptPlan(plan.dir) ?? '')
    expect(await filesIn('teams')).toEqual(['maps/TEAM.md'])
  })
})

describe('work that goes on after a stop', { timeout: TIME }, () => {
  it('goes on with the plan from before a planner\'s change when the change was half made, and with the teams opened since', async () => {
    const { run: first } = await started()
    first.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', within: 'maps', understood: 'A map of the harbour.' })
      yield* workUntilOpen(gate())
    })
    await first.line('/new-team Draw the harbour.')
    await until(() => first.told('request-1').length > 1, 'the harbour is begun')
    await first.write({
      'plan/teams/index/goals/01-index.md': 'The index, with the number of each page.\n', 'plan/notes/style.md': 'Short', 'work/maps-harbour/harbour.txt': 'harbour\n',
    })
    await first.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true, replans: 0 }, { folder: first.folder })
    second.cast.play(/^judge: /, judge())
    second.cast.play('index-01-2', async function* (told) {
      expect(told).toContain('1. There is an index.')
      await second.write({ 'work/index/index.txt': 'index\n' })
      yield* handing('The index.')
    })
    second.cast.play('request-1-2', async function* () { yield* handing('The harbour.') })
    second.cast.play('request-2', async function* () {
      await second.write({ 'work/maps/harbour.txt': 'harbour\n' })
      yield* handing('The harbour is on the maps.')
    })
    await second.begin(TASK)
    expect(await second.read('plan/teams/index/goals/01-index.md')).toBe(LONG_PLAN['plan/teams/index/goals/01-index.md'])
    expect(second.has('plan/notes')).toBe(false)
    expect(await second.read('plan/results/plan-unread-1/teams/index/goals/01-index.md')).toBe('The index, with the number of each page.\n')
    expect(await second.read('plan/results/plan-unread-1/notes/style.md')).toBe('Short')
    const page = await second.read('plan/PAGE.md')
    expect(page).toContain('The plan could not be read when the work went on, so it is the one from before its last change.')
    expect(page).toContain('goals/01-index.md')
    expect(page).toContain('What was there is in `plan/results/plan-unread-1/`.')
    expect(await second.read('parts/whole/current/all.txt')).toBe('cover\nindex\nharbour\nmaps\n')
  })

  it('does not begin when neither the plan nor the one kept from before can be read', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    const broken = { 'plan/teams/index/goals/01-index.md': 'The index.\n', 'plan/results/plan/teams/maps/goals/01-maps.md': 'The maps.\n' }
    await first.write(broken)
    const second = await colony({ continuePlan: true }, { folder: first.folder })
    const errors: unknown[] = []
    second.ctx.on('agent/error', ({ error }) => { errors.push(error) })
    await second.begin(TASK)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ code: 'PLAN_INVALID' })
    expect(String(errors[0])).toContain('teams/index/goals/01-index.md')
    for (const [path, text] of Object.entries(broken)) expect(await second.read(path)).toBe(text)
    expect(second.has('plan/results/plan-unread-1')).toBe(false)
    expect(second.cast.heard).toEqual([])
  })

  it('does not begin with other words when those it began with cannot be read', async () => {
    const { run: first } = await started()
    await first.ctx.fiber.dispose()
    await first.write({ 'plan/results/TASK.json': '{}' })
    const second = await colony({ continuePlan: true }, { folder: first.folder })
    await second.begin('Go on.')
    expect(second.ends()).toEqual([expect.stringContaining('does not hold what the user asked for')])
    expect(await second.read('plan/results/TASK.json')).toBe('{}')
    expect(second.cast.heard).toEqual([])
  })
})
