/**
 * The colony's folder. The planners write `JOB.md`, `TEAM-OR-WORKER.md` and `roles/`; everything else in it is written
 * by the program: the state of every team, the overview, the user's words, the list of checks, and a record of each team.
 * @module
 */

import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { Check } from './checks.ts'
import { parseTeam } from './state.ts'
import type { TeamFile } from './state.ts'

/** What everybody has to know, written by the planners. */
export const JOB_FILE = 'JOB.md'
/** What is worth a team in this job and what one worker makes, written by the planners. */
export const MEASURE_FILE = 'TEAM-OR-WORKER.md'
/** One line for each team. */
export const OVERVIEW_FILE = 'TEAMS.md'
/** What the user asked for and what they said later. */
export const USER_FILE = 'USER.md'
/** The checks of the job. */
export const CHECKS_FILE = 'checks.json'
/** Folder of the teams' JSON files. */
export const TEAMS_DIR = 'teams'
/** Folder of the teams' records. */
export const RECORDS_DIR = 'records'
/** Folder of the words the planners write for a role. */
export const ROLES_DIR = 'roles'

/** What the planners wrote: for everybody, for whoever divides work, and for each role; empty where they wrote nothing. */
export interface Rules {
  readonly job: string
  /** Content of {@link MEASURE_FILE}. */
  readonly measure: string
  readonly manager: string
  readonly worker: string
}

/** Something the user said while the colony was at work. */
export interface Said {
  /** The hour and minute, such as `16:05`. */
  readonly at: string
  /** The team it was said to; undefined when it was said to all. */
  readonly to: string | undefined
  readonly text: string
}

const SINCE = '# What the user said since'
const SAID = /^- (\d\d:\d\d), to (all|`([^`]+)`): ?(.*)$/

/**
 * Content of {@link USER_FILE}.
 * @param task - what the user asked for, word for word.
 * @param said - what they said later, in order.
 * @returns the text.
 */
export function userText(task: string, said: readonly Said[]): string {
  const entries = said.map(({ at, to, text }) => `- ${at}, to ${to === undefined ? 'all' : `\`${to}\``}: ${text.trim().split('\n').join('\n  ')}`)
  return ['# What the user asked for', '', task.trim(), '', ...entries.length === 0 ? [] : [SINCE, '', ...entries, '']].join('\n')
}

/**
 * Read back what the user said later from {@link USER_FILE}.
 * @param text - content of the file.
 * @returns the entries, in order.
 */
export function parseSaid(text: string): Said[] {
  const start = text.lastIndexOf(`\n${SINCE}\n`)
  if (start < 0) return []
  const said: { at: string; to: string | undefined; lines: string[] }[] = []
  for (const line of text.slice(start + SINCE.length + 2).split('\n')) {
    const [, at, , to, first] = SAID.exec(line) ?? []
    if (at !== undefined) said.push({ at, to, lines: [first ?? ''] })
    else said.at(-1)?.lines.push(line.replace(/^ {2}/, ''))
  }
  return said.map(({ at, to, lines }) => ({ at, to, text: lines.join('\n').trim() }))
}

/** The content of a file, `''` while it does not exist. */
async function readIfThere(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return ''
    throw error
  }
}

/**
 * Read what the planners wrote.
 * @param dir - absolute path of the colony's folder.
 * @returns the texts as they stand.
 */
export async function readRules(dir: string): Promise<Rules> {
  const [job, measure, manager, worker] = await Promise.all([JOB_FILE, MEASURE_FILE, `${ROLES_DIR}/manager.md`, `${ROLES_DIR}/worker.md`].map(async file => (await readIfThere(join(dir, file))).trim()))
  return { job: job ?? '', measure: measure ?? '', manager: manager ?? '', worker: worker ?? '' }
}

/**
 * Read the state of every team.
 * @param dir - absolute path of the colony's folder.
 * @returns the teams, in no order.
 * @throws {PlannedTeamsError} `TEAM_FILE_UNREADABLE` when a file is not one this program wrote.
 */
export async function readTeams(dir: string): Promise<TeamFile[]> {
  const from = join(dir, TEAMS_DIR)
  await mkdir(from, { recursive: true })
  const files = (await readdir(from, { recursive: true })).filter(file => file.endsWith('.json'))
  return Promise.all(files.map(async file => parseTeam(await readFile(join(from, file), 'utf8'), join(from, file))))
}

/**
 * Read the list of checks.
 * @param dir - absolute path of the colony's folder.
 * @returns the checks; none while there is no list.
 */
export async function readChecks(dir: string): Promise<Check[]> {
  const text = await readIfThere(join(dir, CHECKS_FILE))
  return text.length === 0 ? [] : JSON.parse(text) as Check[]
}

/**
 * Read what the user said later.
 * @param dir - absolute path of the colony's folder.
 * @returns the entries, in order.
 */
export async function readSaid(dir: string): Promise<Said[]> {
  return parseSaid(await readIfThere(join(dir, USER_FILE)))
}

/** Writes the program's files, in the order of the calls. A write that fails is reported and the work goes on. */
export interface Files {
  /**
   * Replace a file of the colony's folder; whoever reads it finds the old or the new content, never a part.
   * @param file - path from the folder.
   * @param text - the content, or a function asked for it when its turn to be written comes.
   */
  replace(file: string, text: string | (() => string)): void
  /** Replace the JSON file of a team. */
  team(team: TeamFile): void
  /** Add an entry to a team's record. */
  record(team: string, heading: string, body: string): void
  /** Settles when everything asked for so far is written. */
  written(): Promise<void>
}

/**
 * Create the writer of a colony's folder.
 * @param dir - absolute path of the folder.
 * @param failed - told the path and the error of a write that failed.
 * @returns the writer.
 */
export function createFiles(dir: string, failed: (path: string, error: unknown) => void): Files {
  let last: Promise<void> = Promise.resolve()
  const add = (file: string, write: (path: string) => Promise<void>): void => {
    const path = join(dir, file)
    last = last.then(async () => {
      await mkdir(dirname(path), { recursive: true })
      await write(path)
    }).catch((error: unknown) => { failed(path, error) })
  }
  const replace = (file: string, text: string | (() => string)): void => {
    add(file, async (path) => {
      await writeFile(`${path}.part`, typeof text === 'string' ? text : text())
      await rename(`${path}.part`, path)
    })
  }
  return {
    replace,
    team: (team) => { replace(`${TEAMS_DIR}/${team.team}.json`, `${JSON.stringify(team, undefined, 2)}\n`) },
    record: (team, heading, body) => { add(`${RECORDS_DIR}/${team}.md`, path => appendFile(path, `## ${heading}\n\n${body.trim()}\n\n`)) },
    written: () => last,
  }
}
