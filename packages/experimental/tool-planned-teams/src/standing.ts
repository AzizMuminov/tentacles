/**
 * Where a plan stands, as the plan folder records it.
 *
 * `results/STATUS.md` lists every goal on one line with its state; the plugin rewrites the file whenever a state
 * changes. Each manager's record is `results/<manager name>.md`. A plan that is continued starts from these two:
 * a goal whose line says `reached` is not given out again, and a goal that has a manager's record gets its next
 * manager under the next name.
 * @module
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { goalKey } from './plan.ts'
import type { Plan, PlanGoal } from './plan.ts'

/** Path of the status file inside the plan folder. */
export const STATUS_FILE = 'results/STATUS.md'

/** The state of one goal, as the status file shows it. */
export type GoalMark =
  | { readonly kind: 'reached' }
  | { readonly kind: 'at-work'; readonly manager: string }
  | { readonly kind: 'stopped'; readonly reason: string }
  | { readonly kind: 'not-started' }

const REACHED = 'reached'
const GOAL_LINE = /^- ([a-z][a-z0-9-]{0,23}\/\d{2}): (.*)$/

function markText(mark: GoalMark): string {
  switch (mark.kind) {
    case 'reached': return REACHED
    case 'at-work': return `at work (${mark.manager})`
    // A reason holds an agent's own words: on one line it cannot be read as the line of another goal.
    case 'stopped': return `stopped: ${mark.reason.replaceAll(/\s+/g, ' ').trim()}`
    case 'not-started': return 'not started'
  }
}

/**
 * The text of the status file.
 * @param plan - the plan whose goals are listed.
 * @param markOf - the state of one goal.
 * @returns the file's text: a heading per team and one line per goal.
 */
export function statusText(plan: Plan, markOf: (goal: PlanGoal) => GoalMark): string {
  const lines = plan.teams.flatMap(team => [
    `## ${team.id}`,
    ...team.goals.map(goal => `- ${goalKey(team.id, goal.number)}: ${markText(markOf(goal))}`),
    '',
  ])
  return `# Where the plan stands\n\n${lines.join('\n')}`
}

/**
 * The name of one manager of a plan goal; its record is `results/<name>.md`.
 * @param team - id of the goal's team.
 * @param number - place of the goal in its team's list, from 1.
 * @param started - which manager of the goal this is, from 1, counted over the whole life of the plan.
 * @returns the name: `<team>-<NN>` for the first manager, `<team>-<NN>-<started>` for a later one.
 */
export function managerName(team: string, number: number, started: number): string {
  return `${team}-${String(number).padStart(2, '0')}${started === 1 ? '' : `-${String(started)}`}`.slice(0, 32)
}

/** Where a plan stood when work on it ended. */
export interface Standing {
  /** Keys of the goals the status file records as reached. */
  readonly reached: readonly string[]
  /** How many managers each goal has had, by goal key; a goal without a manager's record is left out. */
  readonly managers: ReadonlyMap<string, number>
}

/** What reading a plan's standing came to. */
export interface StandingReading {
  /** The standing, when the records could be read and fit the plan. */
  readonly standing: Standing | undefined
  /** Every problem found, each a sentence that names the file. */
  readonly problems: readonly string[]
}

/**
 * Read where a plan stands from its `results/` folder.
 * @param root - absolute path of the plan folder.
 * @param plan - the plan as read from that folder.
 * @returns the standing, or every reason the records cannot be continued from.
 */
export async function readStanding(root: string, plan: Plan): Promise<StandingReading> {
  let text: string
  try {
    text = await readFile(join(root, STATUS_FILE), 'utf8')
  } catch {
    // Without the file nothing says which goals were reached: the caller reports it.
    return { standing: undefined, problems: [`${STATUS_FILE} is missing: nothing records how far work on this plan came, so there is nothing to continue.`] }
  }
  const recorded = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const goal = GOAL_LINE.exec(line)
    if (goal !== null && goal[2] === REACHED) recorded.add(String(goal[1]))
  }
  const problems: string[] = []
  const known = new Set(plan.teams.flatMap(team => team.goals.map(goal => goalKey(team.id, goal.number))))
  for (const key of recorded) {
    if (!known.has(key)) problems.push(`${STATUS_FILE} records goal ${key} as reached, and the plan has no such goal.`)
  }
  for (const team of plan.teams) {
    const open = team.goals.find(goal => !recorded.has(goalKey(team.id, goal.number)))
    if (open === undefined) continue
    const later = team.goals.find(goal => goal.number > open.number && recorded.has(goalKey(team.id, goal.number)))
    if (later === undefined) continue
    problems.push(`${STATUS_FILE} records goal ${goalKey(team.id, later.number)} as reached and ${goalKey(team.id, open.number)} not: the goals of a team are reached in their order.`)
  }
  if (problems.length > 0) return { standing: undefined, problems }
  let files: string[]
  try {
    files = await readdir(join(root, 'results'))
  } catch {
    /* v8 ignore next 2 -- the status file in this folder was read a moment ago */
    files = []
  }
  const records = new Set(files)
  const managers = new Map<string, number>()
  for (const team of plan.teams) {
    for (const goal of team.goals) {
      let started = 0
      while (records.has(`${managerName(team.id, goal.number, started + 1)}.md`)) started += 1
      if (started > 0) managers.set(goalKey(team.id, goal.number), started)
    }
  }
  return { standing: { reached: [...recorded], managers }, problems }
}
