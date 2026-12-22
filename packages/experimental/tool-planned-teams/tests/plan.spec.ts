import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  agentName, goalKey, isWithin, needKey, needTeam, notesFor, outerTeam, readPlan, teamFileText, teamFolder,
} from '../src/plan.ts'
import type { Plan, PlanRules } from '../src/plan.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

const LIMITS = { projectChars: 6000, teamChars: 3000, goalChars: 4000, noteChars: 4000 }
const RULES: PlanRules = { needsGate: true, requireWhole: false, reserved: ['parts'] }

const goal = (needs?: string): string => `${needs === undefined ? '' : `---\nneeds: [${needs}]\n---\n`}Make it.\n\n## Expected results\n\n- It is made.\n`
const team = (part?: string): string => `${part === undefined ? '' : `---\npart: ${part}\n---\n`}What the team answers for.\n`
const WHOLE = '---\nowner: shell\njoin: node join.mjs\nopen: open index.html in a browser\n---\nA town to walk through.\n'

/** Texts of files by path; `undefined` leaves a file out. */
type Files = Record<string, string | undefined>

/** A plan folder holding `files`. */
async function planFolder(files: Files): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plan-'))
  folders.push(root)
  for (const [path, text] of Object.entries(files)) {
    if (text === undefined) continue
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

/** A plan of the teams `shell` and `build`, each with one goal, with `changed` laid over it. */
async function wholePlan(changed: Files = {}): Promise<string> {
  return planFolder({
    'PROJECT.md': 'A town.\n',
    'WHOLE.md': WHOLE,
    'teams/shell/TEAM.md': team('game/shell'),
    'teams/shell/goals/01-page.md': goal(),
    'teams/build/TEAM.md': team('game/build'),
    'teams/build/goals/01-houses.md': goal('shell/1'),
    ...changed,
  })
}

/** A plan of the team `town` with one goal and no whole, with `changed` laid over it. */
async function townPlan(changed: Files = {}): Promise<string> {
  return planFolder({
    'PROJECT.md': 'A town.\n',
    'teams/town/TEAM.md': team(),
    'teams/town/goals/01-houses.md': goal(),
    ...changed,
  })
}

/** The files of teams with one goal each, by team id. */
function teamFiles(...ids: string[]): Files {
  return Object.fromEntries(ids.flatMap(id => [
    [`${teamFolder(id)}/TEAM.md`, team()],
    [`${teamFolder(id)}/goals/01-make.md`, goal()],
  ]))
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
    expect(plan?.teams).toMatchObject([{ id: 'shell', text: 'What the team answers for.', part: undefined, request: undefined }])
  })

  it('reads the whole and each team\'s part, and keeps the front matter out of the team\'s text', async () => {
    const { plan, problems } = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team('./game/build/') }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.whole).toEqual({ owner: 'shell', join: 'node join.mjs', open: 'open index.html in a browser', text: 'A town to walk through.' })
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
    expect(problems[0]).toContain('the command that puts all parts together (`join:`)')
  })

  it('refuses an owner that is no team, no owner, and an owner whose first goal needs another', async () => {
    const stranger = await readPlan(await wholePlan({ 'WHOLE.md': WHOLE.replace('owner: shell', 'owner: page') }), LIMITS, RULES)
    expect(stranger.problems).toEqual([expect.stringContaining('`owner` names "page", and the plan has no such team')])
    const none = await readPlan(await wholePlan({ 'WHOLE.md': 'A town to walk through.\n' }), LIMITS, RULES)
    expect(none.problems).toEqual([expect.stringContaining('`owner` names "", and the plan has no such team')])
    const waiting = await readPlan(await wholePlan({
      'teams/shell/goals/01-page.md': goal('build/1'),
      'teams/build/goals/01-houses.md': goal(),
    }), LIMITS, RULES)
    expect(waiting.problems).toEqual([expect.stringContaining('teams/shell/goals/01-page.md: the first goal of the team that makes the whole has no `needs`')])
  })

  it('refuses an owner that lies inside another team', async () => {
    const { problems } = await readPlan(await wholePlan({
      'WHOLE.md': WHOLE.replace('owner: shell', 'owner: shell/page'),
      'teams/shell/teams/page/TEAM.md': team('game/page'),
      'teams/shell/teams/page/goals/01-page.md': goal(),
    }), LIMITS, RULES)
    expect(problems).toEqual(['WHOLE.md: `owner` names "shell/page", a team inside another one: the whole is made by a team directly under `teams/`.'])
  })

  it('takes a whole that no command puts together and that has no way to open it', async () => {
    for (const front of ['owner: shell', 'owner: shell\njoin: ""\nopen:']) {
      const { plan, problems } = await readPlan(await wholePlan({ 'WHOLE.md': `---\n${front}\n---\nA paper with its proofs.\n` }), LIMITS, RULES)
      expect(problems).toEqual([])
      expect(plan?.whole).toEqual({ owner: 'shell', join: undefined, open: undefined, text: 'A paper with its proofs.' })
    }
  })

  it('refuses a command or a way to open the whole that is not one line of text', async () => {
    const { problems } = await readPlan(await wholePlan({ 'WHOLE.md': '---\nowner: shell\njoin: [make, test]\n---\nA town.\n' }), LIMITS, RULES)
    expect(problems).toEqual(['WHOLE.md: `join` is one line of text.'])
  })

  it('refuses `start:`, with a command or without, and says what to write in its place', async () => {
    for (const start of ['start: test -f index.html', 'start:']) {
      const { plan, problems } = await readPlan(await wholePlan({ 'WHOLE.md': WHOLE.replace('join: node join.mjs', start) }), LIMITS, RULES)
      expect(plan).toBeUndefined()
      expect(problems).toEqual([expect.stringContaining('WHOLE.md: `start:` is no longer read. `join:` names the command that puts all parts together.')])
      for (const duty of [
        'newest version of the folder of the team that makes the whole',
        '`PARTS` names a folder that holds one folder per part under its team\'s name',
        '`WHOLE` names an empty folder that the command puts the whole into',
        'prints one line `joined <team>: <what came in>` for each part that came in',
        'ends by itself, and fails when the parts do not go together',
      ]) expect(problems[0]).toContain(duty)
    }
  })

  it('refuses a WHOLE.md that says more of the whole than everybody who makes or judges a part can be given', async () => {
    const longest = await readPlan(await wholePlan({ 'WHOLE.md': WHOLE.replace(/---\n[^-]*$/, `---\n${'a'.repeat(3000)}\n`) }), LIMITS, RULES)
    expect(longest.problems).toEqual([])
    const longer = await readPlan(await wholePlan({ 'WHOLE.md': WHOLE.replace(/---\n[^-]*$/, `---\n${'a'.repeat(3001)}\n`) }), LIMITS, RULES)
    expect(longer.problems).toEqual(['WHOLE.md has 3001 characters below its front matter; 3000 is the most. Everybody who makes or judges a part is given them, so keep to what they all need.'])
  })

  it('refuses a WHOLE.md with broken front matter and one that cannot be read', async () => {
    const broken = await readPlan(await wholePlan({ 'WHOLE.md': '---\nowner: shell\nA town.\n' }), LIMITS, RULES)
    expect(broken.problems).toEqual(['WHOLE.md: its front matter has no closing `---` line.'])
    const folder = await readPlan(await wholePlan({ 'WHOLE.md': undefined, 'WHOLE.md/notes.txt': 'A town.\n' }), LIMITS, RULES)
    expect(folder.problems).toEqual([expect.stringMatching(/^WHOLE\.md could not be read \(.+\): it has to be a file that can be read\.$/)])
  })

  it('refuses a team without a part, and a part that is absolute or leaves the run folder', async () => {
    const none = await readPlan(await wholePlan({ 'teams/build/TEAM.md': team() }), LIMITS, RULES)
    expect(none.problems).toEqual([expect.stringContaining('teams/build/TEAM.md names no `part`')])
    for (const part of ['/srv/build', '../build', 'game/../../build', 'game\\..\\..\\build', '.']) {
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

  it('keeps the parts of teams at every depth apart', async () => {
    const inner = (part?: string): Files => ({
      'teams/build/teams/houses/TEAM.md': team(part),
      'teams/build/teams/houses/goals/01-houses.md': goal(),
    })
    const apart = await readPlan(await wholePlan(inner('game/houses')), LIMITS, RULES)
    expect(apart.problems).toEqual([])
    const inOuter = await readPlan(await wholePlan(inner('game/build/houses')), LIMITS, RULES)
    expect(inOuter.problems).toEqual([expect.stringContaining('teams/build/teams/houses/TEAM.md: `part` is "game/build/houses", which is or lies inside the part of team "build" ("game/build")')])
    const inOther = await readPlan(await wholePlan(inner('game/shell')), LIMITS, RULES)
    expect(inOther.problems).toEqual([expect.stringContaining('teams/shell/TEAM.md: `part` is "game/shell", which is or lies inside the part of team "build/houses" ("game/shell")')])
    const none = await readPlan(await wholePlan(inner()), LIMITS, RULES)
    expect(none.problems).toEqual([expect.stringContaining('teams/build/teams/houses/TEAM.md names no `part`')])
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

describe('readPlan with teams inside teams', () => {
  it('reads them to any depth, an outer team directly before the teams inside it, teams side by side by name', async () => {
    const { plan, problems } = await readPlan(await planFolder({
      'PROJECT.md': 'A town.\n',
      ...teamFiles('harbour', 'canyon-01', 'canyon', 'canyon/right-tower', 'canyon/left-tower'),
      'teams/canyon/teams/left-tower/teams/roof/TEAM.md': 'The roof.\n',
      'teams/canyon/teams/left-tower/teams/roof/goals/01-tiles.md': goal(),
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams.map(one => one.id)).toEqual([
      'canyon', 'canyon/left-tower', 'canyon/left-tower/roof', 'canyon/right-tower', 'canyon-01', 'harbour',
    ])
    expect(plan?.teams[2]).toEqual({
      id: 'canyon/left-tower/roof',
      text: 'The roof.',
      goals: [{
        team: 'canyon/left-tower/roof',
        number: 1,
        file: 'teams/canyon/teams/left-tower/teams/roof/goals/01-tiles.md',
        text: 'Make it.',
        expected: ['It is made.'],
        needs: [],
      }],
      part: undefined,
      request: undefined,
    })
  })

  it('reports what is wrong with a team under its own folder, and goes on with the teams inside it', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      'teams/town/teams/2nd-market/TEAM.md': team(),
      'teams/town/teams/2nd-market/goals/01-stalls.md': goal(),
      'teams/town/teams/2nd-market/teams/stalls/TEAM.md': '',
      'teams/town/teams/2nd-market/teams/stalls/goals/01-stalls.md': goal(),
    }), LIMITS, RULES)
    expect(plan).toBeUndefined()
    expect(problems).toEqual([
      'teams/town/teams/2nd-market: a team folder is named with 1 to 24 lower-case letters, digits or hyphens, starting with a letter.',
      'teams/town/teams/2nd-market/teams/stalls/TEAM.md is missing or empty: it says what the team answers for.',
    ])
  })

  it('refuses a team named `current`, `whole` or `request` at every level', async () => {
    for (const id of ['current', 'whole', 'request', 'town/current', 'town/market/whole']) {
      const { problems } = await readPlan(await townPlan(teamFiles('town/market', id)), LIMITS, RULES)
      expect(problems).toEqual([expect.stringContaining(`${teamFolder(id)}: no team folder may be named \`current\`, \`whole\` or \`request\``)])
    }
  })

  it('reports a team that lies in the folder of another one but not in its `teams/` folder', async () => {
    const { problems } = await readPlan(await townPlan({
      'teams/town/market/TEAM.md': team(),
      'teams/town/pictures/square.txt': 'A square.\n',
    }), LIMITS, RULES)
    expect(problems).toEqual([
      'teams/town/market/TEAM.md is in the wrong place: a team inside another one lies in that team\'s `teams/` folder. Move teams/town/market to teams/town/teams/market.',
    ])
  })

  it('lets a goal need a goal of a team at any depth', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      ...teamFiles('town/market', 'town/market/stalls'),
      'teams/town/goals/01-houses.md': goal('town/market/stalls/1'),
      'teams/town/teams/market/goals/01-make.md': goal('town/market/stalls/01'),
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams[0]?.goals[0]?.needs).toEqual(['town/market/stalls/1'])
  })

  it('refuses a need of the own team, of no goal, and in a circle for teams inside teams too', async () => {
    const problemsOf = async (changed: Files): Promise<readonly string[]> =>
      (await readPlan(await townPlan({ ...teamFiles('town/market'), ...changed }), LIMITS, RULES)).problems
    expect(await problemsOf({ 'teams/town/teams/market/goals/02-roofs.md': goal('town/market/1') })).toEqual([
      'teams/town/teams/market/goals/02-roofs.md: `needs` names a goal of its own team ("town/market/1"); the goals of one team are reached in order already.',
    ])
    expect(await problemsOf({ 'teams/town/goals/01-houses.md': goal('market/1') })).toEqual([
      'teams/town/goals/01-houses.md: `needs` names "market/1", and the plan has no such goal. A goal of a team inside another one is written `<outer team>/<team>/<number>`.',
    ])
    expect(await problemsOf({
      'teams/town/goals/01-houses.md': goal('town/market/1'),
      'teams/town/teams/market/goals/01-make.md': goal('town/1'),
    })).toEqual([
      'These goals wait for each other in a circle, so none of them could start: town/01 → town/market/01 → town/01.',
    ])
  })

  it('lets a note name a team at any depth, and refuses one that is not in the plan', async () => {
    const note = { 'notes/stone.md': '---\nfor: workers\nteams: [town/market]\n---\nGrey stone.\n' }
    const known = await readPlan(await townPlan({ ...teamFiles('town/market'), ...note }), LIMITS, RULES)
    expect(known.problems).toEqual([])
    expect(known.plan?.notes[0]?.teams).toEqual(['town/market'])
    const unknown = await readPlan(await townPlan(note), LIMITS, RULES)
    expect(unknown.problems).toEqual([expect.stringContaining('notes/stone.md: `teams` names "town/market", and the plan has no such team.')])
  })

  it.each([
    ['with `-` for `/`', 'canyon/left-tower', 'canyon-left-tower', ['canyon']],
    ['cut at the front', 'north-tower/decorations-inside', 'south-tower/decorations-inside', ['north-tower', 'south-tower']],
    ['cut down to a letter', 'keep-7/tower-of-the-east-gate', 'tower-of-the-east-gate', ['keep-7']],
  ])('refuses two teams whose managers would get the same names %s', async (_how, first, second, outer) => {
    const { plan, problems } = await readPlan(await planFolder({ 'PROJECT.md': 'A town.\n', ...teamFiles(...outer, first, second) }), LIMITS, RULES)
    expect(plan).toBeUndefined()
    expect(problems).toEqual([expect.stringContaining(`${teamFolder(second)}: teams "${first}" and "${second}" would give their managers the same names`)])
  })

  it.each([
    ['town', 'town-04'],
    ['north-tower/decorations-inside-it', 'flower/decorations-inside-it-04'],
  ])('refuses teams "%s" and "%s" once the tenth manager of a goal of the one would have the name of a manager of the other', async (first, second) => {
    const goals = (id: string, count: number): Files =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`${teamFolder(id)}/goals/${String(index + 1).padStart(2, '0')}-make.md`, goal()]))
    const problemsWith = async (ofFirst: number, ofSecond: number): Promise<readonly string[]> => (await readPlan(await planFolder({
      'PROJECT.md': 'A town.\n',
      ...teamFiles(...[first, second].flatMap(id => [outerTeam(id) ?? id, id])),
      ...goals(first, ofFirst),
      ...goals(second, ofSecond),
    }), LIMITS, RULES)).problems
    expect(await problemsWith(4, 9)).toEqual([])
    expect(await problemsWith(3, 10)).toEqual([])
    expect(agentName(first, '04-10')).toBe(agentName(second, '10'))
    expect(await problemsWith(4, 10)).toEqual([
      `${teamFolder(second)}: teams "${first}" and "${second}" would give their managers the same names: the tenth manager of goal 4 of the one and the first manager of goal 10 of the other`
      + ` would both be called "${agentName(second, '10')}". Rename one of the folders so that these names differ.`,
    ])
  })

  it('takes teams of one name inside different teams', async () => {
    const { problems } = await readPlan(await planFolder({
      'PROJECT.md': 'A town.\n',
      ...teamFiles('north-tower', 'north-tower/roof', 'south-tower', 'south-tower/roof'),
    }), LIMITS, RULES)
    expect(problems).toEqual([])
  })
})

describe('readPlan with teams opened by a request', () => {
  it('takes such a team with goals and without', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      'teams/town/teams/bakery/TEAM.md': '---\nrequest: 7\n---\nThe bakery.\n',
      'teams/town/teams/market/TEAM.md': '---\nrequest: 12\n---\nThe market.\n',
      'teams/town/teams/market/goals/01-stalls.md': goal(),
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams.map(one => [one.id, one.request, one.goals.length])).toEqual([
      ['town', undefined, 1], ['town/bakery', 7, 0], ['town/market', 12, 1],
    ])
  })

  it('takes such a team whose id with hyphens is the name of another team, until it has a goal of its own', async () => {
    const opened = { ...teamFiles('canyon', 'canyon-left'), 'teams/canyon/teams/left/TEAM.md': '---\nrequest: 7\n---\nThe left side.\n' }
    expect((await readPlan(await townPlan(opened), LIMITS, RULES)).problems).toEqual([])
    const { problems } = await readPlan(await townPlan({ ...opened, 'teams/canyon/teams/left/goals/01-make.md': goal() }), LIMITS, RULES)
    expect(problems).toEqual([expect.stringContaining('teams "canyon/left" and "canyon-left" would give their managers the same names')])
  })

  it.each(['0', '-3', '1.5', '"7"', 'seven', '[7]', '1e400', ''])('refuses `request: %s`', async (request) => {
    const { problems } = await readPlan(await townPlan({
      'teams/bakery/TEAM.md': `---\nrequest: ${request}\n---\nThe bakery.\n`,
    }), LIMITS, RULES)
    expect(problems).toEqual([
      'teams/bakery/TEAM.md: `request` is the number of the request the team was opened for, a whole number from 1 up. Take the line out of the file of a team that no request opened.',
    ])
  })
})

describe('readPlan on one file', () => {
  it.each<[what: string, changed: Files, problem: string]>([
    ['no PROJECT.md', { 'PROJECT.md': undefined }, 'PROJECT.md is missing or empty'],
    ['a long PROJECT.md', { 'PROJECT.md': 'a'.repeat(6001) }, 'PROJECT.md has 6001 characters; 6000 is the most.'],
    ['no team', { 'teams/town/TEAM.md': undefined, 'teams/town/goals/01-houses.md': undefined }, 'teams/ holds no team folder'],
    ['no TEAM.md', { 'teams/town/TEAM.md': undefined }, 'teams/town/TEAM.md is missing or empty'],
    ['a long TEAM.md', { 'teams/town/TEAM.md': 'a'.repeat(3001) }, 'teams/town/TEAM.md has 3001 characters; 3000 is the most.'],
    ['front matter without an end', { 'teams/town/TEAM.md': '---\npart: game\nHouses.\n' }, 'teams/town/TEAM.md: its front matter has no closing `---` line.'],
    ['front matter that is no YAML', { 'teams/town/TEAM.md': '---\npart: [game\n---\nHouses.\n' }, 'teams/town/TEAM.md: its front matter is not valid YAML ('],
    ['front matter that is a list', { 'teams/town/TEAM.md': '---\n- part\n---\nHouses.\n' }, 'teams/town/TEAM.md: its front matter is not a list of `key: value` lines.'],
    ['front matter that is one word', { 'teams/town/TEAM.md': '---\npart\n---\nHouses.\n' }, 'teams/town/TEAM.md: its front matter is not a list of `key: value` lines.'],
    ['a part that is no text', { 'teams/town/TEAM.md': team('[game, town]') }, 'teams/town/TEAM.md: `part` is one folder'],
    ['an empty part', { 'teams/town/TEAM.md': team('" "') }, 'teams/town/TEAM.md: `part` is one folder'],
    ['no goal file', { 'teams/town/goals/01-houses.md': undefined }, 'teams/town/goals holds no goal file'],
    ['a goal file named another way', { 'teams/town/goals/02_roofs.md': goal() }, 'teams/town/goals/02_roofs.md: a goal file is named `NN-<name>.md`'],
    ['a gap in the numbers', { 'teams/town/goals/03-roofs.md': goal() }, 'teams/town/goals/03-roofs.md: the goal files of a team are numbered 01, 02, 03 … without a gap; this one should be 02.'],
    ['broken front matter of a goal', { 'teams/town/goals/01-houses.md': '---\nneeds: []\n' }, 'teams/town/goals/01-houses.md: its front matter has no closing `---` line.'],
    ['needs that are no list', { 'teams/town/goals/01-houses.md': goal('{ shell: 1 }') }, 'teams/town/goals/01-houses.md: `needs` is a list of goals of other teams'],
    ['a need without a number', { 'teams/town/goals/01-houses.md': goal('shell') }, 'teams/town/goals/01-houses.md: `needs` entry "shell" is not written `<team>/<number>`.'],
    ['a need of the own team', { 'teams/town/goals/02-roofs.md': goal('town/1') }, 'teams/town/goals/02-roofs.md: `needs` names a goal of its own team ("town/1")'],
    ['no heading for the expected results', { 'teams/town/goals/01-houses.md': 'Make it.\n' }, 'teams/town/goals/01-houses.md has no `## Expected results` heading'],
    ['no goal above that heading', { 'teams/town/goals/01-houses.md': '## Expected results\n\n- It is made.\n' }, 'teams/town/goals/01-houses.md states no goal above'],
    ['no list under that heading', { 'teams/town/goals/01-houses.md': 'Make it.\n\n## Expected results\n\nIt is made.\n' }, 'teams/town/goals/01-houses.md lists no expected result'],
    ['a long goal', { 'teams/town/goals/01-houses.md': `${'a'.repeat(3990)}\n${goal()}` }, 'teams/town/goals/01-houses.md has 4010 characters; 4000 is the most.'],
    ['broken front matter of a note', { 'notes/stone.md': '---\nfor: everyone\n' }, 'notes/stone.md: its front matter has no closing `---` line.'],
    ['a note for no one', { 'notes/stone.md': 'Grey stone.\n' }, 'notes/stone.md: its front matter needs `for:` with one or several of everyone, managers, workers, judges.'],
    ['a note for an empty list', { 'notes/stone.md': '---\nfor: []\n---\nGrey stone.\n' }, 'notes/stone.md: its front matter needs `for:`'],
    ['a note for an unknown reader', { 'notes/stone.md': '---\nfor: [workers, painters]\n---\nGrey stone.\n' }, 'notes/stone.md: its front matter needs `for:`'],
    ['a note whose teams are no list', { 'notes/stone.md': '---\nfor: everyone\nteams: { town: 1 }\n---\nGrey stone.\n' }, 'notes/stone.md: `teams` is a list of team ids.'],
    ['a note for an unknown team', { 'notes/stone.md': '---\nfor: everyone\nteams: [town, market]\n---\nGrey stone.\n' }, 'notes/stone.md: `teams` names "market", and the plan has no such team. A team inside another one is written `<outer team>/<team>`.'],
    ['a note for no team', { 'notes/stone.md': '---\nfor: everyone\nteams: []\n---\nGrey stone.\n' }, 'notes/stone.md: `teams` names no team, so nobody would be given the note.'],
    ['a note without text', { 'notes/stone.md': '---\nfor: everyone\n---\n' }, 'notes/stone.md has no text after its front matter.'],
    ['a long note', { 'notes/stone.md': `---\nfor: everyone\n---\n${'a'.repeat(4001)}` }, 'notes/stone.md has 4001 characters; 4000 is the most.'],
  ])('refuses %s with one sentence that names the place', async (_what, changed, problem) => {
    const { plan, problems } = await readPlan(await townPlan(changed), LIMITS, RULES)
    expect(plan).toBeUndefined()
    expect(problems).toEqual([expect.stringContaining(problem)])
  })

  it('reports a folder that cannot be read, so that no team in it is left out unseen', async () => {
    const { problems } = await readPlan(await townPlan({ 'teams/town/teams': 'market\n' }), LIMITS, RULES)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^teams\/town\/teams could not be read \(.+\): it has to be a folder that can be read\.$/)
  })

  it('reports a link among the teams, the goals and the notes, so that what it leads to is not left out unseen', async () => {
    const root = await townPlan({ 'elsewhere/market/TEAM.md': team(), 'notes/stone.md': '---\nfor: everyone\n---\nGrey stone.\n' })
    // Windows lets everybody make a link of this kind; the kind says nothing on other systems.
    for (const link of ['teams/market', 'teams/town/goals/02-roofs.md', 'notes/wood.md', 'teams/.hidden', 'teams/town/pictures']) {
      await symlink(join(root, 'elsewhere'), join(root, link), 'junction')
    }
    const { plan, problems } = await readPlan(root, LIMITS, RULES)
    expect(plan).toBeUndefined()
    expect(problems).toEqual([
      'teams/market is a link, and what it leads to is not read. Put the folder itself there, or take the link away.',
      'teams/town/goals/02-roofs.md is a link, and what it leads to is not read. Put the file itself there, or take the link away.',
      'notes/wood.md is a link, and what it leads to is not read. Put the file itself there, or take the link away.',
    ])
  })

  it('reads a goal\'s expected results as one list, with the lines under an item as part of it', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      'teams/town/goals/01-houses.md': [
        'Make the houses.', '', 'All of them.', '', '### Expected results:', 'Look for:',
        '- Every house has', '  a door.', '', '* The roofs are red.', '-  ', '2. Nobody lives there.', '',
      ].join('\n'),
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams[0]?.goals[0]).toMatchObject({
      text: 'Make the houses.\n\nAll of them.',
      expected: ['Every house has a door.', 'The roofs are red.', 'Nobody lives there.'],
    })
  })

  it('reads files with a byte order mark, Windows line breaks or empty front matter, and `needs` that is one text', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      ...teamFiles('shell'),
      'teams/town/TEAM.md': '\uFEFF---\r\npart: game/town\r\n---\r\nThe houses.\r\n\r\nAnd their doors.\r\n',
      'teams/shell/TEAM.md': '---\n---\nThe page.\n',
      'teams/town/goals/01-houses.md': '---\r\nneeds: shell/1\r\n---\r\nMake it.\r\n\r\n## Expected results\r\n\r\n- It is made.\r\n',
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams).toMatchObject([
      { id: 'shell', text: 'The page.', part: undefined },
      { id: 'town', text: 'The houses.\r\n\r\nAnd their doors.', part: 'game/town', goals: [{ text: 'Make it.', expected: ['It is made.'], needs: ['shell/1'] }] },
    ])
  })

  it('passes over names that start with a dot and files that are no notes', async () => {
    const { plan, problems } = await readPlan(await townPlan({
      'teams/.market/TEAM.md': '',
      'teams/town/goals/.02-roofs.md.part': '',
      'notes/stone.png': '',
      'notes/stone.md': '---\nfor: everyone\n---\nGrey stone.\n',
    }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams.map(one => one.id)).toEqual(['town'])
    expect(plan?.notes).toEqual([{ file: 'notes/stone.md', audiences: ['everyone'], teams: undefined, text: 'Grey stone.' }])
  })
})

describe('team ids', () => {
  it('names the folder of a team inside the plan folder', () => {
    expect(teamFolder('canyon')).toBe('teams/canyon')
    expect(teamFolder('canyon/left-tower/roof')).toBe('teams/canyon/teams/left-tower/teams/roof')
  })

  it('names the team a team lies directly inside', () => {
    expect(outerTeam('canyon')).toBeUndefined()
    expect(outerTeam('canyon/left-tower')).toBe('canyon')
    expect(outerTeam('canyon/left-tower/roof')).toBe('canyon/left-tower')
  })

  it('tells a team inside another from one whose name only starts the same', () => {
    expect(isWithin('canyon', 'canyon')).toBe(true)
    expect(isWithin('canyon/left-tower/roof', 'canyon')).toBe(true)
    expect(isWithin('canyon-01', 'canyon')).toBe(false)
    expect(isWithin('canyon', 'canyon/left-tower')).toBe(false)
  })

  it('takes the team and the goal out of a `needs` entry', () => {
    expect([needTeam('shell/1'), needKey('shell/1')]).toEqual(['shell', 'shell/01'])
    expect([needTeam('canyon/left-tower/12'), needKey('canyon/left-tower/12')]).toEqual(['canyon/left-tower', 'canyon/left-tower/12'])
    for (const need of ['shell', 'shell/', '/1', 'canyon//1', 'Shell/1', 'shell/100', 'shell/1/']) {
      expect([needTeam(need), needKey(need)]).toEqual([undefined, undefined])
    }
    expect(goalKey('canyon/left-tower', 2)).toBe('canyon/left-tower/02')
  })
})

describe('agentName', () => {
  it('puts the suffix after the id, with `-` for each `/`', () => {
    expect(agentName('core', '02')).toBe('core-02')
    expect(agentName('canyon/left-tower/roof', '02-3')).toBe('canyon-left-tower-roof-02-3')
    expect(agentName('a'.repeat(24), '99-9999')).toBe(`${'a'.repeat(24)}-99-9999`)
  })

  it('cuts a long id at its front, down to the next letter, and leaves the suffix whole', () => {
    expect(agentName('north-canyon/left-tower-of-the-keep', '01')).toBe('canyon-left-tower-of-the-keep-01')
    expect(agentName('north-canyon/left-tower-of-the-keep', '01-2')).toBe('nyon-left-tower-of-the-keep-01-2')
    expect(agentName('keep-7/tower-of-the-east-gate', '01-9999')).toBe('tower-of-the-east-gate-01-9999')
  })

  it('gives a name the subagent runtime takes for every id a plan can have', () => {
    for (const id of ['a', 'a/b', `a${'1'.repeat(23)}`, `canyon/a${'-'.repeat(23)}`, Array.from({ length: 9 }, () => 'left-tower').join('/')]) {
      for (const suffix of ['01', '01-2', '99-9999']) expect(agentName(id, suffix)).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
    }
  })
})

describe('teamFileText', () => {
  it.each([
    [{ part: 'game/bakery', request: 7, text: 'The bakery.' }],
    [{ part: undefined, request: 120, text: 'The bakery.\n\n- Bread.\n- Cakes.' }],
    [{ part: `game/#1: the baker's "${'long '.repeat(30)}" house`, request: 1, text: '---\npart: other\n---\nThe bakery.' }],
    [{ part: '- 07', request: 9, text: 'The bakery.\r\n---\r\nIts oven.' }],
  ])('gives a TEAM.md that is read back with the same values', async (written) => {
    const { plan, problems } = await readPlan(await townPlan({ 'teams/bakery/TEAM.md': teamFileText(written) }), LIMITS, RULES)
    expect(problems).toEqual([])
    expect(plan?.teams[0]).toEqual({ id: 'bakery', goals: [], ...written })
  })

  it('writes front matter a person can read, and one line break at the end', () => {
    expect(teamFileText({ part: 'game/bakery', request: 7, text: '\nThe bakery.\n\n' }))
      .toBe('---\npart: game/bakery\nrequest: 7\n---\nThe bakery.\n')
  })
})

describe('notesFor', () => {
  const plan: Plan = {
    project: 'A town.',
    teams: [],
    notes: [
      { file: 'notes/all.md', audiences: ['everyone'], teams: undefined, text: 'For all.' },
      { file: 'notes/hands.md', audiences: ['workers', 'judges'], teams: undefined, text: 'For hands.' },
      { file: 'notes/tower.md', audiences: ['managers'], teams: ['harbour', 'canyon/left-tower'], text: 'For the tower.' },
    ],
    whole: undefined,
  }
  const files = (...args: [reader: 'manager' | 'worker' | 'judge', team: string]): string[] => notesFor(plan, ...args).map(note => note.file)

  it('gives each role the notes that name it, and those for everyone', () => {
    expect(files('manager', 'canyon')).toEqual(['notes/all.md'])
    expect(files('worker', 'canyon')).toEqual(['notes/all.md', 'notes/hands.md'])
    expect(files('judge', 'canyon')).toEqual(['notes/all.md', 'notes/hands.md'])
  })

  it('gives a note for a team to that team and the teams inside it, at any depth', () => {
    expect(files('manager', 'canyon/left-tower')).toContain('notes/tower.md')
    expect(files('manager', 'canyon/left-tower/roof')).toContain('notes/tower.md')
    expect(files('manager', 'canyon/right-tower')).not.toContain('notes/tower.md')
    expect(files('manager', 'canyon/left-tower-2')).not.toContain('notes/tower.md')
  })
})
