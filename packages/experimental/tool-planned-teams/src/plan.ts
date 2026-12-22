/**
 * Reading and checking of a plan folder.
 *
 * A plan folder holds `PROJECT.md`, one folder per team under `teams/` with `TEAM.md` and numbered goal files
 * under `goals/`, and optional notes under `notes/`. A team's folder may hold further teams in a `teams/` folder of
 * its own, to any depth. The id of a team is the names of the team folders it lies in, outermost first, joined
 * with `/`: the team in `teams/canyon/teams/left-tower/` is `canyon/left-tower`.
 *
 * A goal file is `NN-<slug>.md`: its text up to the heading `## Expected results` is the goal, and the list under
 * that heading holds the expected results. Its optional front matter names goals of other teams that must be
 * reached first: `needs: [<team>/<NN>]`. A note's front matter says who is given it: `for:` one or several of
 * `everyone`, `managers`, `workers`, `judges`, and optionally `teams:` a list of team ids, each of which stands for
 * the teams inside it too; without `teams` the note goes to every team.
 *
 * The `TEAM.md` of a team that was opened for a request while the plan is worked on names it in front matter,
 * `request: <number>`. Only such a team may have no goal file.
 *
 * A plan whose parts are put together into one whole also holds `WHOLE.md`: front matter `owner:` (the team that
 * makes the whole, directly under `teams/`) and, where the whole has them, `join:` (the command that puts the parts
 * together) and `open:` (how a person opens it), then what the whole is. Each `TEAM.md` of such a plan names in
 * front matter `part:` the folder its team works in.
 * @module
 */

import type { Dirent } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, posix } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

/** The file in a team's plan folder where the team writes what the material its goals came with shows; no check reads it. */
export const MATERIAL_FILE = 'MATERIAL.md'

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
  /** Names of the team folders the team lies in, outermost first, joined with `/`. */
  readonly id: string
  /** What the team answers for, as `TEAM.md` states it. */
  readonly text: string
  /** The team's goals in the order they are to be reached; empty only for a team that a request opened. */
  readonly goals: readonly PlanGoal[]
  /** The folder the team works in, from the run folder, with `/` separators; undefined when `TEAM.md` names none. */
  readonly part: string | undefined
  /** Number of the request the team was opened for while the plan was worked on; undefined for a team of the plan's author. */
  readonly request: number | undefined
}

/** The whole a plan's parts are put together in, as `WHOLE.md` declares it. */
export interface PlanWhole {
  /** Id of the team that makes the whole, a team directly under `teams/`. */
  readonly owner: string
  /** Command that puts the parts together; undefined for a whole that no command puts together. */
  readonly join: string | undefined
  /** How a person opens the whole; undefined when `WHOLE.md` does not say. */
  readonly open: string | undefined
  /** What the whole is, for those who make and judge its parts; empty when `WHOLE.md` does not say. */
  readonly text: string
}

/** One note of a plan. */
export interface PlanNote {
  /** Path of the note inside the plan folder. */
  readonly file: string
  readonly audiences: readonly Audience[]
  /** Ids of the teams the note is for, the teams inside each included; undefined when it is for every team. */
  readonly teams: readonly string[] | undefined
  readonly text: string
}

/** A plan folder as read. */
export interface Plan {
  /** What is being made, as `PROJECT.md` states it. */
  readonly project: string
  /** Every team, an outer team directly before the teams inside it, and teams side by side sorted by name. */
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

/** The name of one team folder. */
export const TEAM_FOLDER = /^[a-z][a-z0-9-]{0,23}$/
/**
 * Names no team folder may have: the folder that holds the accepted versions uses the first two itself, beside those of
 * the teams, and the manager of a request is named `request-<number>`.
 */
export const TAKEN_NAMES: readonly string[] = ['current', 'whole', 'request']
const GOAL_FILE = /^(\d{2})-[a-z0-9][a-z0-9-]*\.md$/
const EXPECTED_HEADING = /^#{1,6}\s*expected results\s*:?\s*$/i
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/
const NEED = /^([a-z][a-z0-9-]{0,23}(?:\/[a-z][a-z0-9-]{0,23})*)\/(\d{1,2})$/
/** The most characters the subagent runtime takes in an agent's name. */
const AGENT_NAME_CHARS = 32
/** A suffix as long as {@link agentName} allows: it leaves room for a team folder name of the full length. */
const LONGEST_SUFFIX = '01-9999'

/**
 * The folder of a team.
 * @param id - id of the team.
 * @returns its path inside the plan folder, such as `teams/canyon/teams/left-tower` for `canyon/left-tower`.
 */
export function teamFolder(id: string): string {
  return `teams/${id.replaceAll('/', '/teams/')}`
}

/**
 * The team a team lies directly inside.
 * @param id - id of the team.
 * @returns the id of that outer team; undefined for a team directly under `teams/`.
 */
export function outerTeam(id: string): string | undefined {
  const end = id.lastIndexOf('/')
  return end < 0 ? undefined : id.slice(0, end)
}

/**
 * Whether a team is another one or lies inside it at any depth. Folders written with `/` compare the same way.
 * @param id - id of the team.
 * @param outer - id of the team that may be around it.
 * @returns true for the same id and for every id inside `outer`.
 */
export function isWithin(id: string, outer: string): boolean {
  return id === outer || id.startsWith(`${outer}/`)
}

/**
 * The team whose goal a `needs` entry names.
 * @param need - an entry as written in a goal's front matter, `<team>/<number>`.
 * @returns the team's id, or undefined when the entry is not written that way.
 */
export function needTeam(need: string): string | undefined {
  return NEED.exec(need)?.[1]
}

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
 * The name of an agent that works for a team: the team's id with `-` for each `/`, then `-` and the suffix. A name
 * that would be longer than the subagent runtime takes loses the start of the id, and with it whatever then stands
 * before the next letter; the suffix stays whole.
 * @param team - id of the team.
 * @param suffix - what tells the agents of the team apart: at most 7 lower-case letters, digits and hyphens. No two
 * teams of a plan that {@link readPlan} accepts get the same name with the same suffix.
 * @returns the name: at most 32 characters, starting with a letter.
 */
export function agentName(team: string, suffix: string): string {
  return `${team.replaceAll('/', '-')}-${suffix}`.slice(-AGENT_NAME_CHARS).replace(/^[^a-z]+/, '')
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

/**
 * Split a Markdown text at its front matter; the text after it stays as it was written. A text without front matter
 * is all body, and of a broken one the result says what is wrong with it.
 */
function splitFrontMatter(raw: string): Parsed | string {
  const text = raw.replace(/^﻿/, '')
  // Every line is followed by its line break as a piece of its own.
  const pieces = text.split(/(\r?\n)/)
  if (pieces[0] !== '---') return { data: {}, body: text }
  const end = pieces.indexOf('---', 1)
  if (end < 0) return 'its front matter has no closing `---` line'
  let data: unknown
  try {
    data = parseYaml(pieces.slice(2, end).join(''))
  } catch (error: unknown) {
    /* v8 ignore next -- the YAML parser throws Error instances only */
    return `its front matter is not valid YAML (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`
  }
  const body = pieces.slice(end + 2).join('')
  if (data === null || data === undefined) return { data: {}, body }
  if (typeof data !== 'object' || Array.isArray(data)) return 'its front matter is not a list of `key: value` lines'
  return { data: { ...data }, body }
}

/** A front-matter value as a list of strings: one string, a list of strings, or undefined when it is neither. */
function stringList(value: unknown): string[] | undefined {
  if (typeof value === 'string') return [value.trim()]
  if (Array.isArray(value) && value.every(item => typeof item === 'string' || typeof item === 'number')) {
    return value.map(item => String(item).trim())
  }
  return undefined
}

/** The number of a request as front matter holds it; undefined when the value is no positive whole number. */
function requestNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** Whether an error of the file system says that the named file or folder does not exist. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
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

/**
 * What lies in one folder of the plan, without names that start with a dot; nothing when the folder does not exist.
 * One that cannot be read is added to `problems`.
 */
async function contents(root: string, folder: string, problems: string[]): Promise<Dirent[]> {
  try {
    return (await readdir(join(root, folder), { withFileTypes: true })).filter(({ name }) => !name.startsWith('.'))
  } catch (error: unknown) {
    // A missing folder has no entries; the caller reports what the plan lacks because of it.
    if (!isMissing(error)) problems.push(`${folder} could not be read (${String(error)}): it has to be a folder that can be read.`)
    return []
  }
}

/**
 * The names of the folders, or of the files, in one folder of the plan, sorted. A link is neither, and what it leads
 * to would be left out unseen, so it is added to `problems`.
 */
async function entries(root: string, folder: string, kind: 'folders' | 'files', problems: string[]): Promise<string[]> {
  const found = await contents(root, folder, problems)
  for (const { name } of found.filter(entry => entry.isSymbolicLink())) {
    problems.push(`${folder}/${name} is a link, and what it leads to is not read. Put the ${kind === 'folders' ? 'folder' : 'file'} itself there, or take the link away.`)
  }
  return found.filter(entry => kind === 'folders' ? entry.isDirectory() : entry.isFile()).map(entry => entry.name).sort()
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
  const folder = teamFolder(id)
  const name = id.slice(id.lastIndexOf('/') + 1)
  if (!TEAM_FOLDER.test(name)) {
    problems.push(`${folder}: a team folder is named with 1 to 24 lower-case letters, digits or hyphens, starting with a letter.`)
  }
  if (TAKEN_NAMES.includes(name)) {
    problems.push(`${folder}: no team folder may be named \`current\`, \`whole\` or \`request\`: these names are used for something else. Give it another name.`)
  }
  const parsedTeam = splitFrontMatter(await readText(join(root, folder, 'TEAM.md')) ?? '')
  if (typeof parsedTeam === 'string') problems.push(`${folder}/TEAM.md: ${parsedTeam}.`)
  const { data, body }: Parsed = typeof parsedTeam === 'string' ? { data: {}, body: '' } : parsedTeam
  const text = body.trim()
  const named = data['part']
  if (named !== undefined && (typeof named !== 'string' || named.trim().length === 0)) {
    problems.push(`${folder}/TEAM.md: \`part\` is one folder, written from the run folder.`)
  }
  const part = typeof named === 'string' && named.trim().length > 0 ? posix.normalize(named.trim().replaceAll('\\', '/')).replace(/\/$/, '') : undefined
  if (text.length === 0 && typeof parsedTeam !== 'string') problems.push(`${folder}/TEAM.md is missing or empty: it says what the team answers for.`)
  if (text.length > limits.teamChars) {
    problems.push(`${folder}/TEAM.md has ${text.length} characters; ${limits.teamChars} is the most. Every manager who works for the team is given it whole, so keep to what they all need.`)
  }
  const opened = data['request']
  const request = requestNumber(opened)
  if (opened !== undefined && request === undefined) {
    problems.push(`${folder}/TEAM.md: \`request\` is the number of the request the team was opened for, a whole number from 1 up. Take the line out of the file of a team that no request opened.`)
  }
  const goals: PlanGoal[] = []
  const files = await entries(root, `${folder}/goals`, 'files', problems)
  if (files.length === 0 && opened === undefined) problems.push(`${folder}/goals holds no goal file: a team needs at least \`01-<name>.md\`.`)
  for (const [index, goalFile] of files.entries()) {
    const file = `${folder}/goals/${goalFile}`
    const numbered = GOAL_FILE.exec(goalFile)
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
  for (const { name: inner } of await contents(root, folder, problems)) {
    if (inner === 'goals' || inner === 'teams' || await readText(join(root, folder, inner, 'TEAM.md')) === undefined) continue
    problems.push(`${folder}/${inner}/TEAM.md is in the wrong place: a team inside another one lies in that team's \`teams/\` folder. Move ${folder}/${inner} to ${folder}/teams/${inner}.`)
  }
  return { id, text, goals, part, request }
}

/**
 * Read the teams in one `teams` folder, each directly before the teams inside it, adding what is wrong with them to
 * `problems`. `outer` is the id of the team whose folder that is; undefined for the plan's own.
 */
async function readTeams(root: string, outer: string | undefined, limits: PlanLimits, problems: string[]): Promise<PlanTeam[]> {
  const folder = outer === undefined ? 'teams' : `${teamFolder(outer)}/teams`
  const teams: PlanTeam[] = []
  for (const name of await entries(root, folder, 'folders', problems)) {
    const id = outer === undefined ? name : `${outer}/${name}`
    teams.push(await readTeam(root, id, limits, problems), ...await readTeams(root, id, limits, problems))
  }
  return teams
}

/** Add to `problems` every two teams of which a manager of the one would get the name of a manager of the other. */
function checkNames(teams: readonly PlanTeam[], problems: string[]): void {
  const first = new Map<string, string>()
  for (const { id, goals, request } of teams) {
    // Managers are named after their team only for its goals, and a team that a request opened has none at first.
    if (request !== undefined && goals.length === 0) continue
    // The longest suffix leaves the least of an id: two teams whose names differ with it differ with every shorter one.
    const name = agentName(id, LONGEST_SUFFIX)
    const other = first.get(name)
    if (other === undefined) {
      first.set(name, id)
      continue
    }
    problems.push(`${teamFolder(id)}: teams ${JSON.stringify(other)} and ${JSON.stringify(id)} would give their managers the same names: a manager is named after its team, with \`-\` for each \`/\`, and of a long id only the last 24 characters are sure to stay, from the first letter among them on. Rename one of the folders so that these names differ.`)
  }
  // From the tenth manager of a goal on, `<team>-<goal>-<manager>` can also be the `<team>-<goal>` of another team.
  const tenth = new Map<string, PlanGoal>()
  for (const goal of teams.flatMap(({ goals }) => goals)) tenth.set(agentName(goal.team, `${String(goal.number).padStart(2, '0')}-10`), goal)
  for (const { id, goals } of teams) {
    const name = agentName(id, '10')
    const goal = goals.length < 10 ? undefined : tenth.get(name)
    if (goal === undefined) continue
    problems.push(`${teamFolder(id)}: teams ${JSON.stringify(goal.team)} and ${JSON.stringify(id)} would give their managers the same names: the tenth manager of goal ${goal.number} of the one and the first manager of goal 10 of the other would both be called ${JSON.stringify(name)}. Rename one of the folders so that these names differ.`)
  }
}

/** What is wrong with a `WHOLE.md` that has a `start:` line, and what to write instead. */
const START_NOT_READ = 'WHOLE.md: `start:` is no longer read. `join:` names the command that puts all parts together. '
  + 'It runs in the newest version of the folder of the team that makes the whole. The environment variable `PARTS` names a folder that holds one folder per part under its team\'s name, '
  + 'and `WHOLE` names an empty folder that the command puts the whole into. The command prints one line `joined <team>: <what came in>` for each part that came in, '
  + 'ends by itself, and fails when the parts do not go together. Take the `start:` line out, and write such a command under `join:` if one puts the parts together.'

/**
 * Read `WHOLE.md` and check it and the teams' parts against it, adding what is wrong to `problems`.
 * @returns the whole as declared; undefined when the plan has no `WHOLE.md`.
 */
async function readWhole(
  root: string, teams: readonly PlanTeam[], rules: PlanRules, limits: PlanLimits, problems: string[],
): Promise<PlanWhole | undefined> {
  let raw: string
  try {
    raw = await readFile(join(root, 'WHOLE.md'), 'utf8')
  } catch (error: unknown) {
    if (!isMissing(error)) {
      problems.push(`WHOLE.md could not be read (${String(error)}): it has to be a file that can be read.`)
    } else if (rules.requireWhole) {
      problems.push('WHOLE.md is missing: its front matter names the team that makes the whole (`owner:`) and, where the whole has them, the command that puts all parts together (`join:`) and how a person opens the whole (`open:`), and below it the file says what the whole is.')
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
  if (parsed.data['start'] !== undefined) problems.push(START_NOT_READ)
  const whole: PlanWhole = { owner: field('owner') ?? '', join: field('join'), open: field('open'), text: parsed.body.trim() }
  if (whole.text.length > limits.teamChars) {
    problems.push(`WHOLE.md has ${whole.text.length} characters below its front matter; ${limits.teamChars} is the most. Everybody who makes or judges a part is given them, so keep to what they all need.`)
  }
  const owner = teams.find(team => team.id === whole.owner)
  if (owner === undefined) {
    problems.push(`WHOLE.md: \`owner\` names ${JSON.stringify(whole.owner)}, and the plan has no such team: it is the id of the team that makes the whole.`)
  } else if (outerTeam(owner.id) !== undefined) {
    problems.push(`WHOLE.md: \`owner\` names ${JSON.stringify(owner.id)}, a team inside another one: the whole is made by a team directly under \`teams/\`.`)
  } else if (owner.goals[0] !== undefined && owner.goals[0].needs.length > 0) {
    problems.push(`${owner.goals[0].file}: the first goal of the team that makes the whole has no \`needs\`: every other part is judged inside the whole, so the whole comes first.`)
  }
  for (const team of teams) {
    const file = `${teamFolder(team.id)}/TEAM.md`
    const { part } = team
    if (part === undefined) {
      problems.push(`${file} names no \`part\` in its front matter: with WHOLE.md, every team names the one folder it works in.`)
      continue
    }
    if (isAbsolute(part) || part === '.' || part === '..' || part.startsWith('../')) {
      problems.push(`${file}: \`part\` is ${JSON.stringify(part)}: it is a folder inside the run folder, written from there.`)
      continue
    }
    const kept = rules.reserved.find(folder => isWithin(part, folder) || isWithin(folder, part))
    if (kept !== undefined) problems.push(`${file}: \`part\` is ${JSON.stringify(part)}, which is, holds or lies in \`${kept}/\`: that folder is not a team's to work in.`)
    const other = teams.find(one => one !== team && one.part !== undefined && one.part !== part && isWithin(part, one.part))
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
  if (teams?.length === 0) problems.push(`${file}: \`teams\` names no team, so nobody would be given the note. Name its teams, or leave \`teams\` out for a note that goes to every team.`)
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
    ...goal.needs.flatMap(need => needKey(need) ?? []),
  ]
  for (const goal of goals.values()) {
    for (const need of goal.needs) {
      const key = needKey(need)
      if (key === undefined) {
        problems.push(`${goal.file}: \`needs\` entry "${need}" is not written \`<team>/<number>\`.`)
      } else if (needTeam(need) === goal.team) {
        problems.push(`${goal.file}: \`needs\` names a goal of its own team ("${need}"); the goals of one team are reached in order already.`)
      } else if (!goals.has(key)) {
        problems.push(`${goal.file}: \`needs\` names "${need}", and the plan has no such goal. A goal of a team inside another one is written \`<outer team>/<team>/<number>\`.`)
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
  const teams = await readTeams(root, undefined, limits, problems)
  if (teams.length === 0) problems.push('teams/ holds no team folder: a plan needs at least one team.')
  checkNames(teams, problems)
  const notes: PlanNote[] = []
  for (const name of (await entries(root, 'notes', 'files', problems)).filter(file => file.endsWith('.md'))) {
    const note = await readNote(root, name, limits, problems)
    if (note === undefined) continue
    for (const team of note.teams ?? []) {
      if (teams.some(one => one.id === team)) continue
      problems.push(`${note.file}: \`teams\` names "${team}", and the plan has no such team. A team inside another one is written \`<outer team>/<team>\`.`)
    }
    notes.push(note)
  }
  checkNeeds(teams, rules.needsGate, problems)
  const whole = await readWhole(root, teams, rules, limits, problems)
  return problems.length === 0 ? { plan: { project, teams, notes, whole }, problems } : { plan: undefined, problems }
}

/**
 * The content of the `TEAM.md` of a team that is opened for a request while the plan is worked on.
 * @param team - `part`: the folder the team works in, as {@link PlanTeam.part} holds it; `request`: number of the
 * request; `text`: what the team answers for.
 * @returns the file's content. {@link readPlan} reads the same three values from it, the text without white space
 * around it.
 */
export function teamFileText(team: { readonly part: string | undefined; readonly request: number; readonly text: string }): string {
  // A part of undefined is left out of the YAML; without a line width a long part stays on one line.
  const front = stringifyYaml({ part: team.part, request: team.request }, { lineWidth: 0 })
  return `---\n${front}---\n${team.text.trim()}\n`
}

/**
 * The notes of a plan that one agent is given. A note for a team is given to the teams inside it too.
 * @param plan - the plan the notes belong to.
 * @param reader - the role of the agent.
 * @param team - id of the plan team the agent works for; undefined while it is not known.
 * @returns the notes for that role and team, in file order; none without a team.
 */
export function notesFor(plan: Plan, reader: Reader, team: string | undefined): PlanNote[] {
  if (team === undefined) return []
  const audience: Audience = `${reader}s`
  return plan.notes.filter(note =>
    (note.audiences.includes('everyone') || note.audiences.includes(audience))
    && (note.teams === undefined || note.teams.some(outer => isWithin(team, outer))))
}
