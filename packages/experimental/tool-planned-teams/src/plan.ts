/**
 * Reading and checking of a plan folder.
 *
 * A plan folder holds `PROJECT.md`, one folder per team under `teams/` with `TEAM.md` and numbered goal files
 * under `goals/`, and optional notes under `notes/`. A goal file is `NN-<slug>.md`: its text up to the heading
 * `## Expected results` is the goal, and the list under that heading holds the expected results. Its optional
 * front matter names goals of other teams that must be reached first: `needs: [<team>/<NN>]`. A note's front
 * matter says who is given it: `for:` one or several of `everyone`, `managers`, `workers`, `judges`, and
 * optionally `teams:` a list of team ids; without `teams` the note goes to every team.
 *
 * A plan whose parts are put together into one whole also holds `WHOLE.md`: front matter `owner:` (the team that
 * makes the whole) and, where the whole has them, `start:` (one command that checks that it starts) and `open:`
 * (how a person opens it), then what the whole is. Each `TEAM.md` of such a plan names in front matter `part:`
 * the folder its team works in.
 * @module
 */

import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { parse as parseYaml } from 'yaml'

/** Who a note is given to. */
export const AUDIENCES = ['everyone', 'managers', 'workers', 'judges'] as const

/** One entry of {@link AUDIENCES}. */
export type Audience = typeof AUDIENCES[number]

/** The role a note is looked up for. */
export type Reader = 'manager' | 'worker' | 'judge'

/** One goal of a team. */
export interface PlanGoal {
  /** Id of the team the goal belongs to. */
  readonly team: string
  /** Place in the team's list, from 1. */
  readonly number: number
  /** Path of the goal file inside the plan folder. */
  readonly file: string
  /** The goal as its file states it, without the expected results. */
  readonly text: string
  /** What a result must show for the goal to count as reached. */
  readonly expected: readonly string[]
  /** Keys (`<team>/<number>`) of goals of other teams that must be reached before this one starts. */
  readonly needs: readonly string[]
}

/** One team of a plan. */
export interface PlanTeam {
  readonly id: string
  /** What the team answers for, as `TEAM.md` states it. */
  readonly text: string
  /** The team's goals in the order they are to be reached. */
  readonly goals: readonly PlanGoal[]
  /** The folder the team works in, from the run folder, with `/` separators; undefined when `TEAM.md` names none. */
  readonly part: string | undefined
}

/** The whole a plan's parts are put together in, as `WHOLE.md` declares it. */
export interface PlanWhole {
  /** Id of the team that makes the whole. */
  readonly owner: string
  /**
   * One command, run in the whole's folder, that ends by itself and fails when the whole does not start;
   * undefined for a whole that has no such check.
   */
  readonly start: string | undefined
  /** How a person opens the whole; undefined when `WHOLE.md` does not say. */
  readonly open: string | undefined
  /** What the whole is. */
  readonly text: string
}

/** One note of a plan. */
export interface PlanNote {
  /** Path of the note inside the plan folder. */
  readonly file: string
  readonly audiences: readonly Audience[]
  /** Ids of the teams the note is for; undefined when it is for every team. */
  readonly teams: readonly string[] | undefined
  readonly text: string
}

/** A plan folder as read. */
export interface Plan {
  /** What is being made, as `PROJECT.md` states it. */
  readonly project: string
  readonly teams: readonly PlanTeam[]
  readonly notes: readonly PlanNote[]
  /** The whole the parts are put together in; undefined for a plan without `WHOLE.md`. */
  readonly whole: PlanWhole | undefined
}

/** The checks of a plan that a deployment decides. */
export interface PlanRules {
  /** Whether a goal starts only once every goal in its `needs` is reached: goals that wait in a circle are then refused. */
  readonly needsGate: boolean
  /** Whether a plan without `WHOLE.md` is refused. */
  readonly requireWhole: boolean
  /** Folders, from the run folder, that no team's `part` may be, hold or lie in. */
  readonly reserved: readonly string[]
}

/** The most characters each kind of plan text may have. */
export interface PlanLimits {
  readonly projectChars: number
  readonly teamChars: number
  readonly goalChars: number
  readonly noteChars: number
}

/** What reading a plan folder came to. */
export interface PlanReading {
  /** The plan, when the folder passed every check. */
  readonly plan: Plan | undefined
  /** Every problem found, each a sentence that names the file. */
  readonly problems: readonly string[]
}

const TEAM_ID = /^[a-z][a-z0-9-]{0,23}$/
const GOAL_FILE = /^(\d{2})-[a-z0-9][a-z0-9-]*\.md$/
const EXPECTED_HEADING = /^#{1,6}\s*expected results\s*:?\s*$/i
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const NEED = /^([a-z][a-z0-9-]{0,23})\/(\d{1,2})$/

/**
 * The key of the goal a `needs` entry names.
 * @param need - an entry as written in a goal's front matter, `<team>/<number>`.
 * @returns the goal's key, or undefined when the entry is not written that way.
 */
export function needKey(need: string): string | undefined {
  const named = NEED.exec(need)
  return named === null ? undefined : goalKey(String(named[1]), Number(named[2]))
}

/**
 * The key a goal is named by in `needs` and in result files.
 * @param team - id of the goal's team.
 * @param number - place of the goal in its team's list, from 1.
 * @returns `<team>/<two-digit number>`.
 */
export function goalKey(team: string, number: number): string {
  return `${team}/${String(number).padStart(2, '0')}`
}

/** A Markdown file split into its front matter and the text after it. */
interface Parsed {
  readonly data: Record<string, unknown>
  readonly body: string
}

/** Split a Markdown text at its front matter. A text without one is all body; a broken one is reported. */
function splitFrontMatter(raw: string): Parsed | string {
  const text = raw.replace(/^﻿/, '')
  const lines = text.split(/\r?\n/)
  if (lines[0] !== '---') return { data: {}, body: text }
  const end = lines.indexOf('---', 1)
  if (end < 0) return 'its front matter has no closing `---` line'
  let data: unknown
  try {
    data = parseYaml(lines.slice(1, end).join('\n'))
  } catch (error: unknown) {
    return `its front matter is not valid YAML (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`
  }
  if (data === null || data === undefined) return { data: {}, body: lines.slice(end + 1).join('\n') }
  if (typeof data !== 'object' || Array.isArray(data)) return 'its front matter is not a list of `key: value` lines'
  return { data: { ...data }, body: lines.slice(end + 1).join('\n') }
}

/** A front-matter value as a list of strings: one string, a list of strings, or undefined when it is neither. */
function stringList(value: unknown): string[] | undefined {
  if (typeof value === 'string') return [value.trim()]
  if (Array.isArray(value) && value.every(item => typeof item === 'string' || typeof item === 'number')) {
    return value.map(item => String(item).trim())
  }
  return undefined
}

/** Read one text file; undefined when it does not exist or cannot be read. */
async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    // A missing or unreadable file is reported by the caller as the problem it is for that place in the plan.
    return undefined
  }
}

/** The entries of one folder, sorted; an empty list when it does not exist. */
async function entries(path: string, kind: 'folders' | 'files'): Promise<string[]> {
  try {
    const found = await readdir(path, { withFileTypes: true })
    return found
      .filter(entry => kind === 'folders' ? entry.isDirectory() : entry.isFile())
      .map(entry => entry.name)
      .filter(name => !name.startsWith('.'))
      .sort()
  } catch {
    // A missing folder has no entries; the caller reports what the plan lacks because of it.
    return []
  }
}

/** Split a goal file's body into the goal and its expected results. */
function splitGoal(body: string): { text: string; expected: string[] } | undefined {
  const lines = body.split(/\r?\n/)
  const at = lines.findIndex(line => EXPECTED_HEADING.test(line.trim()))
  if (at < 0) return undefined
  const expected: string[] = []
  for (const line of lines.slice(at + 1)) {
    const item = LIST_ITEM.exec(line)
    if (item !== null) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- the pattern's one group always takes part in a match
      expected.push(item[1]!.trim())
    } else if (line.trim().length > 0 && expected.length > 0) {
      // A line under a list item continues that item.
      expected[expected.length - 1] = `${expected[expected.length - 1]} ${line.trim()}`
    }
  }
  return { text: lines.slice(0, at).join('\n').trim(), expected: expected.filter(item => item.length > 0) }
}

/** Read one team folder, adding what is wrong with it to `problems`. */
async function readTeam(root: string, id: string, limits: PlanLimits, problems: string[]): Promise<PlanTeam> {
  const folder = `teams/${id}`
  if (!TEAM_ID.test(id)) {
    problems.push(`${folder}: a team folder is named with 1 to 24 lower-case letters, digits or hyphens, starting with a letter.`)
  }
  const parsedTeam = splitFrontMatter(await readText(join(root, folder, 'TEAM.md')) ?? '')
  if (typeof parsedTeam === 'string') problems.push(`${folder}/TEAM.md: ${parsedTeam}.`)
  const text = typeof parsedTeam === 'string' ? '' : parsedTeam.body.trim()
  const named = typeof parsedTeam === 'string' ? undefined : parsedTeam.data['part']
  if (named !== undefined && (typeof named !== 'string' || named.trim().length === 0)) {
    problems.push(`${folder}/TEAM.md: \`part\` is one folder, written from the run folder.`)
  }
  const part = typeof named === 'string' && named.trim().length > 0 ? normalize(named.trim()).replaceAll('\\', '/').replace(/\/$/, '') : undefined
  if (text.length === 0 && typeof parsedTeam !== 'string') problems.push(`${folder}/TEAM.md is missing or empty: it says what the team answers for.`)
  if (text.length > limits.teamChars) {
    problems.push(`${folder}/TEAM.md has ${text.length} characters; ${limits.teamChars} is the most. Every agent of the team is given it whole, so keep to what they all need.`)
  }
  const goals: PlanGoal[] = []
  const files = await entries(join(root, folder, 'goals'), 'files')
  if (files.length === 0) problems.push(`${folder}/goals holds no goal file: a team needs at least \`01-<name>.md\`.`)
  for (const [index, name] of files.entries()) {
    const file = `${folder}/goals/${name}`
    const numbered = GOAL_FILE.exec(name)
    const number = index + 1
    if (numbered === null) {
      problems.push(`${file}: a goal file is named \`NN-<name>.md\`, with a two-digit number and lower-case letters, digits or hyphens.`)
      continue
    }
    if (Number(numbered[1]) !== number) {
      problems.push(`${file}: the goal files of a team are numbered 01, 02, 03 … without a gap; this one should be ${String(number).padStart(2, '0')}.`)
    }
    const raw = await readText(join(root, file))
    /* v8 ignore next 4 -- the file was listed a moment ago; it is unreadable only when it is removed in between */
    if (raw === undefined) {
      problems.push(`${file} could not be read.`)
      continue
    }
    const parsed = splitFrontMatter(raw)
    if (typeof parsed === 'string') {
      problems.push(`${file}: ${parsed}.`)
      continue
    }
    const needs = parsed.data['needs'] === undefined ? [] : stringList(parsed.data['needs'])
    if (needs === undefined) problems.push(`${file}: \`needs\` is a list of goals of other teams, each written \`<team>/<number>\`.`)
    const split = splitGoal(parsed.body)
    if (split === undefined) {
      problems.push(`${file} has no \`## Expected results\` heading: under it, list what a result must show for the goal to count as reached.`)
      continue
    }
    if (split.text.length === 0) problems.push(`${file} states no goal above \`## Expected results\`.`)
    if (split.expected.length === 0) problems.push(`${file} lists no expected result under \`## Expected results\`: write each as one list item.`)
    const size = split.text.length + split.expected.join('\n').length
    if (size > limits.goalChars) problems.push(`${file} has ${size} characters; ${limits.goalChars} is the most.`)
    goals.push({ team: id, number, file, text: split.text, expected: split.expected, needs: needs ?? [] })
  }
  return { id, text, goals, part }
}

/** Whether one folder is another or lies inside it; both from the run folder, with `/` separators. */
function within(folder: string, other: string): boolean {
  return folder === other || folder.startsWith(`${other}/`)
}

/**
 * Read `WHOLE.md` and check it and the teams' parts against it, adding what is wrong to `problems`.
 * @returns the whole as declared; undefined when the plan has no `WHOLE.md`.
 */
async function readWhole(root: string, teams: readonly PlanTeam[], rules: PlanRules, problems: string[]): Promise<PlanWhole | undefined> {
  const raw = await readText(join(root, 'WHOLE.md'))
  if (raw === undefined) {
    if (rules.requireWhole) {
      problems.push('WHOLE.md is missing: its front matter names the team that makes the whole (`owner:`) and, where the whole has them, one command that checks that the whole starts (`start:`) and how a person opens it (`open:`), and below it the file says what the whole is.')
    }
    return undefined
  }
  const parsed = splitFrontMatter(raw)
  if (typeof parsed === 'string') {
    problems.push(`WHOLE.md: ${parsed}.`)
    return undefined
  }
  const field = (key: string): string | undefined => {
    const value = parsed.data[key]
    if (value !== undefined && value !== null && typeof value !== 'string') problems.push(`WHOLE.md: \`${key}\` is one line of text.`)
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
  }
  const whole: PlanWhole = { owner: field('owner') ?? '', start: field('start'), open: field('open'), text: parsed.body.trim() }
  const owner = teams.find(team => team.id === whole.owner)
  if (owner === undefined) {
    problems.push(`WHOLE.md: \`owner\` names ${JSON.stringify(whole.owner)}, and the plan has no such team: it is the id of the team that makes the whole.`)
  } else if (owner.goals[0] !== undefined && owner.goals[0].needs.length > 0) {
    problems.push(`${owner.goals[0].file}: the first goal of the team that makes the whole has no \`needs\`: every other part is judged inside the whole, so the whole comes first.`)
  }
  for (const team of teams) {
    const file = `teams/${team.id}/TEAM.md`
    const { part } = team
    if (part === undefined) {
      problems.push(`${file} names no \`part\` in its front matter: with WHOLE.md, every team names the one folder it works in.`)
      continue
    }
    if (isAbsolute(part) || part === '.' || part === '..' || part.startsWith('../')) {
      problems.push(`${file}: \`part\` is ${JSON.stringify(part)}: it is a folder inside the run folder, written from there.`)
      continue
    }
    const kept = rules.reserved.find(folder => within(part, folder) || within(folder, part))
    if (kept !== undefined) problems.push(`${file}: \`part\` is ${JSON.stringify(part)}, which is, holds or lies in \`${kept}/\`: that folder is not a team's to work in.`)
    const other = teams.find(one => one !== team && one.part !== undefined && one.part !== part && within(part, one.part))
      ?? teams.find(one => one.id < team.id && one.part === part)
    if (other !== undefined) {
      problems.push(`${file}: \`part\` is ${JSON.stringify(part)}, which is or lies inside the part of team ${JSON.stringify(other.id)} (${JSON.stringify(other.part)}): each team works in a folder of its own.`)
    }
  }
  return whole
}

/** Read one note, adding what is wrong with it to `problems`. */
async function readNote(root: string, name: string, limits: PlanLimits, problems: string[]): Promise<PlanNote | undefined> {
  const file = `notes/${name}`
  const raw = await readText(join(root, file))
  /* v8 ignore next 4 -- the file was listed a moment ago; it is unreadable only when it is removed in between */
  if (raw === undefined) {
    problems.push(`${file} could not be read.`)
    return undefined
  }
  const parsed = splitFrontMatter(raw)
  if (typeof parsed === 'string') {
    problems.push(`${file}: ${parsed}.`)
    return undefined
  }
  const audiences = stringList(parsed.data['for'])
  const known = (value: string): value is Audience => AUDIENCES.some(audience => audience === value)
  if (audiences === undefined || audiences.length === 0 || !audiences.every(known)) {
    problems.push(`${file}: its front matter needs \`for:\` with one or several of ${AUDIENCES.join(', ')}.`)
    return undefined
  }
  const teams = parsed.data['teams'] === undefined ? undefined : stringList(parsed.data['teams'])
  if (parsed.data['teams'] !== undefined && teams === undefined) {
    problems.push(`${file}: \`teams\` is a list of team ids.`)
    return undefined
  }
  const text = parsed.body.trim()
  if (text.length === 0) problems.push(`${file} has no text after its front matter.`)
  if (text.length > limits.noteChars) problems.push(`${file} has ${text.length} characters; ${limits.noteChars} is the most.`)
  return { file, audiences: audiences.filter(known), teams, text }
}

/**
 * Add to `problems` every `needs` entry that names no goal or names its own team and, where goals wait for what
 * they need (`gate`), every circle of goals that wait for each other.
 */
function checkNeeds(teams: readonly PlanTeam[], gate: boolean, problems: string[]): void {
  const goals = new Map<string, PlanGoal>()
  for (const team of teams) for (const goal of team.goals) goals.set(goalKey(goal.team, goal.number), goal)
  const waitsFor = (goal: PlanGoal): string[] => [
    ...goal.number > 1 ? [goalKey(goal.team, goal.number - 1)] : [],
    ...goal.needs.flatMap((need) => {
      const named = NEED.exec(need)
      return named === null ? [] : [goalKey(String(named[1]), Number(named[2]))]
    }),
  ]
  for (const goal of goals.values()) {
    for (const need of goal.needs) {
      const named = NEED.exec(need)
      if (named === null) {
        problems.push(`${goal.file}: \`needs\` entry "${need}" is not written \`<team>/<number>\`.`)
      } else if (named[1] === goal.team) {
        problems.push(`${goal.file}: \`needs\` names a goal of its own team ("${need}"); the goals of one team are reached in order already.`)
      } else if (!goals.has(goalKey(String(named[1]), Number(named[2])))) {
        problems.push(`${goal.file}: \`needs\` names "${need}", and the plan has no such goal.`)
      }
    }
  }
  // Without the gate two teams may use each other's parts: nothing waits, so nothing can wait in a circle.
  if (!gate) return
  const state = new Map<string, 'open' | 'done'>()
  const circles = new Set<string>()
  const visit = (key: string, path: readonly string[]): void => {
    if (state.get(key) === 'done') return
    if (state.get(key) === 'open') {
      circles.add([...path.slice(path.indexOf(key)), key].join(' → '))
      return
    }
    state.set(key, 'open')
    const goal = goals.get(key)
    if (goal !== undefined) for (const next of waitsFor(goal)) visit(next, [...path, key])
    state.set(key, 'done')
  }
  for (const key of goals.keys()) visit(key, [])
  for (const circle of circles) problems.push(`These goals wait for each other in a circle, so none of them could start: ${circle}.`)
}

/**
 * Read and check a plan folder.
 * @param root - absolute path of the plan folder.
 * @param limits - the most characters each kind of plan text may have.
 * @param rules - the checks the deployment decides.
 * @returns the plan when every check passed, and every problem found otherwise.
 */
export async function readPlan(root: string, limits: PlanLimits, rules: PlanRules): Promise<PlanReading> {
  const problems: string[] = []
  const project = (await readText(join(root, 'PROJECT.md')))?.trim() ?? ''
  if (project.length === 0) problems.push('PROJECT.md is missing or empty: it says what is being made and is given to every agent.')
  if (project.length > limits.projectChars) {
    problems.push(`PROJECT.md has ${project.length} characters; ${limits.projectChars} is the most. Every agent is given it whole, so keep to what they all need.`)
  }
  const ids = await entries(join(root, 'teams'), 'folders')
  if (ids.length === 0) problems.push('teams/ holds no team folder: a plan needs at least one team.')
  const teams: PlanTeam[] = []
  for (const id of ids) teams.push(await readTeam(root, id, limits, problems))
  const notes: PlanNote[] = []
  for (const name of (await entries(join(root, 'notes'), 'files')).filter(file => file.endsWith('.md'))) {
    const note = await readNote(root, name, limits, problems)
    if (note === undefined) continue
    for (const team of note.teams ?? []) {
      if (!ids.includes(team)) problems.push(`${note.file}: \`teams\` names "${team}", and the plan has no such team.`)
    }
    notes.push(note)
  }
  checkNeeds(teams, rules.needsGate, problems)
  const whole = await readWhole(root, teams, rules, problems)
  return problems.length === 0 ? { plan: { project, teams, notes, whole }, problems } : { plan: undefined, problems }
}

/**
 * The notes of a plan that one agent is given.
 * @param plan - the plan the notes belong to.
 * @param reader - the role of the agent.
 * @param team - id of the plan team the agent works for.
 * @returns the notes for that role and team, in file order.
 */
export function notesFor(plan: Plan, reader: Reader, team: string): PlanNote[] {
  const audience: Audience = `${reader}s`
  return plan.notes.filter(note =>
    (note.audiences.includes('everyone') || note.audiences.includes(audience))
    && (note.teams === undefined || note.teams.includes(team)))
}
