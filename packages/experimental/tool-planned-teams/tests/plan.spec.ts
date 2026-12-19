import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { readPlan } from '../src/plan.ts'
import type { PlanRules } from '../src/plan.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

const LIMITS = { projectChars: 6000, teamChars: 3000, goalChars: 4000, noteChars: 4000 }
const RULES: PlanRules = { needsGate: true, requireWhole: false, reserved: ['parts'] }

const goal = (needs?: string): string => `${needs === undefined ? '' : `---\nneeds: [${needs}]\n---\n`}Make it.\n\n## Expected results\n\n- It is made.\n`
const team = (part?: string): string => `${part === undefined ? '' : `---\npart: ${part}\n---\n`}What the team answers for.\n`
const WHOLE = '---\nowner: shell\nstart: test -f index.html\nopen: open index.html in a browser\n---\nA town to walk through.\n'

/** A plan folder holding `files`, by path. */
async function planFolder(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plan-'))
  folders.push(root)
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

/** A plan of the teams `shell` and `build`, each with one goal, with `changed` laid over it; `undefined` leaves a file out. */
async function wholePlan(changed: Record<string, string | undefined> = {}): Promise<string> {
  const files: Record<string, string | undefined> = {
    'PROJECT.md': 'A town.\n',
    'WHOLE.md': WHOLE,
    'teams/shell/TEAM.md': team('game/shell'),
    'teams/shell/goals/01-page.md': goal(),
    'teams/build/TEAM.md': team('game/build'),
    'teams/build/goals/01-houses.md': goal('shell/1'),
    ...changed,
  }
  return planFolder(Object.fromEntries(Object.entries(files).flatMap(([path, text]) => text === undefined ? [] : [[path, text]])))
}

describe('readPlan', () => {
  it('reads a plan without WHOLE.md as before: no whole, no parts, TEAM.md whole', async () => {
    const root = await planFolder({
      'PROJECT.md': 'A town.\n',
      'teams/shell/TEAM.md': 'What the team answers for.\n',
      'teams/shell/goals/01-page.md': goal(),
    })
    const { plan, problems } = await readPlan(root, LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.whole).toBeUndefined()
    expect(plan?.teams).toMatchObject([{ id: 'shell', text: 'What the team answers for.', part: undefined }])
  })

  it('reads the whole and each team\'s part, and keeps the front matter out of the team\'s text', async () => {
    const { plan, problems } = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team('./game/build/') }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.whole).toEqual({ owner: 'shell', start: 'test -f index.html', open: 'open index.html in a browser', text: 'A town to walk through.' })
    expect(plan?.teams.map(one => [one.id, one.part, one.text])).toEqual([
      ['build', 'game/build', 'What the team answers for.'],
      ['shell', 'game/shell', 'What the team answers for.'],
    ])
  })

  it('refuses a plan without WHOLE.md only where the deployment requires one', async () => {
    const root = await wholePlan({ 'WHOLE.md': undefined })
    expect((await readPlan(root, LIMITS, RULES)).problems).toEqual([])
    const { plan, problems } = await readPlan(root, LIMITS, { ...RULES, requireWhole: true })
    expect(plan).toBeUndefined()
    expect(problems).toEqual([expect.stringContaining('WHOLE.md is missing')])
  })

  it('refuses an owner that is no team, and an owner whose first goal needs another', async () => {
    const stranger = await readPlan(await wholePlan({ 'WHOLE.md': WHOLE.replace('owner: shell', 'owner: page') }), LIMITS, RULES)
    expect(stranger.problems).toEqual([expect.stringContaining('`owner` names "page", and the plan has no such team')])
    const waiting = await readPlan(await wholePlan({
      'teams/shell/goals/01-page.md': goal('build/1'),
      'teams/build/goals/01-houses.md': goal(),
    }), LIMITS, RULES)
    expect(waiting.problems).toEqual([expect.stringContaining('teams/shell/goals/01-page.md: the first goal of the team that makes the whole has no `needs`')])
  })

  it('takes a whole that has no start command and no way to open it', async () => {
    for (const front of ['owner: shell', 'owner: shell\nstart: ""\nopen:']) {
      const { plan, problems } = await readPlan(await wholePlan({ 'WHOLE.md': `---\n${front}\n---\nA paper with its proofs.\n` }), LIMITS, RULES)
      expect(problems).toEqual([])
      expect(plan?.whole).toEqual({ owner: 'shell', start: undefined, open: undefined, text: 'A paper with its proofs.' })
    }
  })

  it('refuses a start command or a way to open the whole that is not one line of text', async () => {
    const { problems } = await readPlan(await wholePlan({ 'WHOLE.md': '---\nowner: shell\nstart: [make, test]\n---\nA town.\n' }), LIMITS, RULES)
    expect(problems).toEqual(['WHOLE.md: `start` is one line of text.'])
  })

  it('refuses a team without a part, and a part that is absolute or leaves the run folder', async () => {
    const none = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team() }), LIMITS, RULES)
    expect(none.problems).toEqual([expect.stringContaining('teams/build/TEAM.md names no `part`')])
    for (const part of ['/srv/build', '../build', 'game/../../build', '.']) {
      const { problems } = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team(part) }), LIMITS, RULES)
      expect(problems).toEqual([expect.stringContaining('it is a folder inside the run folder')])
    }
  })

  it('refuses a part that is or lies inside another team\'s, and one that meets the folder of the kept versions', async () => {
    const inside = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team('game/shell/houses') }), LIMITS, RULES)
    expect(inside.problems).toEqual([expect.stringContaining('teams/build/TEAM.md: `part` is "game/shell/houses", which is or lies inside the part of team "shell"')])
    const same = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team('game/shell') }), LIMITS, RULES)
    expect(same.problems).toEqual([expect.stringContaining('teams/shell/TEAM.md: `part` is "game/shell", which is or lies inside the part of team "build"')])
    for (const part of ['parts', 'parts/build', 'kept']) {
      const { problems } = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team(part) }), LIMITS, { ...RULES, reserved: ['parts', 'kept/versions'] })
      expect(problems).toEqual([expect.stringContaining('that folder is not a team\'s to work in')])
    }
  })

  it('refuses goals that need each other in a circle only where a goal waits for what it needs', async () => {
    const root = await wholePlan({
      'teams/build/goals/01-houses.md': goal('ground/1'),
      'teams/ground/TEAM.md': team('game/ground'),
      'teams/ground/goals/01-streets.md': goal('build/1'),
    })
    const gated = await readPlan(root, LIMITS, RULES)
    expect(gated.problems).toEqual([expect.stringContaining('wait for each other in a circle')])
    const open = await readPlan(root, LIMITS, { ...RULES, needsGate: false })
    expect(open.problems).toEqual([])
    expect(open.plan?.teams.map(one => one.id)).toEqual(['build', 'ground', 'shell'])
  })

  it('still refuses a need that names no goal where nothing waits', async () => {
    const { problems } = await readPlan(await wholePlan({ 'teams/build/goals/01-houses.md': goal('roof/1') }), LIMITS, { ...RULES, needsGate: false })
    expect(problems).toEqual([expect.stringContaining('`needs` names "roof/1", and the plan has no such goal')])
  })
})
