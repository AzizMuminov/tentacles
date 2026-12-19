/**
 * The parts of a whole: which teams use which part, and the list of accepted versions in the parts folder's
 * `INDEX.md`, one line per part.
 * @module
 */

import type { Plan } from './plan.ts'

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

/**
 * The ids of the teams whose parts a team uses: every team a goal of it names in `needs`.
 * @param plan - the plan.
 * @param team - id of the team.
 * @returns the ids in plan order.
 */
export function usedBy(plan: Plan, team: string): string[] {
  const named = new Set(plan.teams.find(own => own.id === team)?.goals.flatMap(goal => goal.needs.map(need => need.split('/')[0])))
  return plan.teams.map(other => other.id).filter(id => id !== team && named.has(id))
}

/**
 * The ids of the teams that use a team's part.
 * @param plan - the plan.
 * @param team - id of the team whose part it is.
 * @returns the ids in plan order.
 */
export function usersOf(plan: Plan, team: string): string[] {
  return plan.teams.map(other => other.id).filter(id => id !== team && usedBy(plan, id).includes(team))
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
  const line = text.split('\n').map(candidate => candidate.trim()).find(candidate => candidate.length > 0) ?? ''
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

const INDEX_LINE = /^- "([^"]+)": version (\d+), accepted (\d\d:\d\d) by "([^"]*)", used by ((?:"[^"]*"(?:, )?)+|nobody)\. (.*)$/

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
    /* v8 ignore next -- every group of the pattern takes part in a match */
    if (team === undefined || version === undefined || accepted === undefined || maker === undefined || users === undefined) return []
    return [{
      team,
      version: Number(version),
      accepted,
      maker,
      users: users === 'nobody' ? [] : [...users.matchAll(/"([^"]*)"/g)].flatMap(found => found[1] === undefined ? [] : [found[1]]),
      account: account ?? '',
    }]
  })
}
