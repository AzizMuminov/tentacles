/**
 * The parts of a whole: which teams use which part, and the list of accepted versions in the parts folder's
 * `INDEX.md`, one line per part.
 *
 * A team uses the parts of the teams whose goals its own goals name in `needs`, and the parts of the teams directly
 * inside it. The team that makes the whole uses the part of every other team directly under `teams/` too.
 * @module
 */

import { needTeam, outerTeam } from './plan.ts'
import type { Plan, PlanTeam } from './plan.ts'

/** File in the parts folder that lists the newest accepted version of every part. */
export const INDEX_FILE = 'INDEX.md'

/** The newest accepted version of one team's part. */
export interface PartEntry {
  /** Id of the team whose part it is. */
  readonly team: string
  /** Number of the version, counted from 1. */
  readonly version: number
  /** Local time the version was accepted, `HH:MM`. */
  readonly accepted: string
  /** Name of the manager that handed it over. */
  readonly maker: string
  /** Ids of the teams that use the part. */
  readonly users: readonly string[]
  /** First line of what its maker handed over. */
  readonly account: string
}

/** Whether one team uses the part of another. */
function uses(plan: Plan, user: PlanTeam, other: PlanTeam): boolean {
  if (user.id === other.id) return false
  const outer = outerTeam(other.id)
  return outer === user.id
    || (outer === undefined && plan.whole?.owner === user.id)
    || user.goals.some(goal => goal.needs.some(need => needTeam(need) === other.id))
}

/**
 * The ids of the teams whose parts a team uses.
 * @param plan - the plan.
 * @param team - id of the team.
 * @returns the ids in plan order; none for a team the plan does not have.
 */
export function usedBy(plan: Plan, team: string): string[] {
  const user = plan.teams.find(one => one.id === team)
  if (user === undefined) return []
  return plan.teams.filter(other => uses(plan, user, other)).map(other => other.id)
}

/**
 * The ids of the teams that use a team's part.
 * @param plan - the plan.
 * @param team - id of the team whose part it is.
 * @returns the ids in plan order; none for a team the plan does not have.
 */
export function usersOf(plan: Plan, team: string): string[] {
  const used = plan.teams.find(one => one.id === team)
  if (used === undefined) return []
  return plan.teams.filter(user => uses(plan, user, used)).map(user => user.id)
}

/**
 * The time of day as the list of parts shows it.
 * @param at - the moment.
 * @returns the local time, `HH:MM`.
 */
export function clock(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

/**
 * The first line of a text that is not empty, as one line of a list can hold it.
 * @param text - the text.
 * @returns that line without the marks of a heading or list item; empty when the text has no such line.
 */
export function firstLine(text: string): string {
  const line = text.split(/[\n\r\u2028\u2029]/u).map(candidate => candidate.trim()).find(candidate => candidate.length > 0) ?? ''
  return line.replace(/^(?:#{1,6}|[-*+])\s+/, '')
}

/**
 * The content of {@link INDEX_FILE}.
 * @param entries - the newest accepted version of every part that has one.
 * @returns one line per part, each ending in a line break.
 */
export function indexText(entries: readonly PartEntry[]): string {
  return entries.map((entry) => {
    const users = entry.users.length === 0 ? 'nobody' : entry.users.map(user => JSON.stringify(user)).join(', ')
    return `- ${JSON.stringify(entry.team)}: version ${entry.version}, accepted ${entry.accepted} by ${JSON.stringify(entry.maker)}, used by ${users}. ${entry.account}\n`
  }).join('')
}

const INDEX_LINE = /^- "([^"]+)": version (\d+), accepted (\d\d:\d\d) by "([^"]*)", used by ((?:"[^"]*"(?:, )?)+|nobody)\. (.*)$/s

/**
 * Read the content of {@link INDEX_FILE}.
 * @param text - the file's content.
 * @returns the entries of the lines written by {@link indexText}; every other line is passed over.
 */
export function readIndex(text: string): PartEntry[] {
  return text.split('\n').flatMap((line): PartEntry[] => {
    const match = INDEX_LINE.exec(line)
    if (match === null) return []
    const [, team, version, accepted, maker, users, account] = match
    /* v8 ignore next 4 -- every group of the pattern takes part in a match */
    if (
      team === undefined || version === undefined || accepted === undefined
      || maker === undefined || users === undefined || account === undefined
    ) return []
    return [{
      team,
      version: Number(version),
      accepted,
      maker,
      users: users === 'nobody' ? [] : [...users.matchAll(/"([^"]*)"/g)].map(found => String(found[1])),
      account,
    }]
  })
}
