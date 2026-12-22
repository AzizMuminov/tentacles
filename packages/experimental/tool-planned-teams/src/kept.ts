/**
 * What is kept in the plan's `results/` so that the work can go on after it was stopped: what the user asked for, the
 * plan as it was last taken over, and how far the numbers of earlier plans in the same folder had come.
 * @module
 */

import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { MATERIAL_FILE } from './plan.ts'
import { hasCode, storeFiles } from './requests.ts'
import type { PlanFolder } from './requests.ts'
import { ifThere } from './versions.ts'

/** File in the plan's `results/` with what the user asked for. */
export const TASK_FILE = 'TASK.json'

/** File in the plan's `results/` with the {@link Earlier} numbers. */
export const EARLIER_FILE = 'EARLIER.json'

/** Folder in the plan's `results/` with the plan as it was last taken over. */
export const PLAN_COPY = 'plan'

/** What a plan folder holds that the plan is read from. */
const PLAN_ENTRIES = ['PROJECT.md', 'WHOLE.md', 'teams', 'notes']

/** What the user asked for before the plan was handed over. */
export interface Task {
  /** Word for word. */
  readonly text: string
  /** Pictures that came with it, from the run folder. */
  readonly pictures: readonly string[]
}

/**
 * The highest numbers that had been given in the folder when a plan began: requests and versions up to them belong to
 * earlier plans.
 */
export interface Earlier {
  /** Number of the newest request; 0 when there was none. */
  readonly requests: number
  /** The highest number in each place of the parts folder that had one, by its path in that folder. */
  readonly versions: Readonly<Record<string, number>>
}

function isTask(value: unknown): value is Task {
  return typeof value === 'object' && value !== null && 'text' in value && typeof value.text === 'string'
    && 'pictures' in value && Array.isArray(value.pictures) && value.pictures.every(path => typeof path === 'string')
}

function isEarlier(value: unknown): value is Earlier {
  return typeof value === 'object' && value !== null && 'requests' in value && Number.isSafeInteger(value.requests)
    && 'versions' in value && typeof value.versions === 'object' && value.versions !== null
    && Object.values(value.versions).every(number => Number.isSafeInteger(number))
}

/** Write a file of the plan's `results/` as a whole: whoever reads it meets the old or the new content, never a part. */
async function writeKept(dir: string, file: string, value: Task | Earlier): Promise<void> {
  await mkdir(join(dir, 'results'), { recursive: true })
  const path = join(dir, 'results', file)
  await writeFile(`${path}.tmp`, `${JSON.stringify(value, undefined, 2)}\n`)
  await rename(`${path}.tmp`, path)
}

/** Read such a file back, undefined when there is none; `what` and `needs` say in an error what the file has to hold. */
async function readKept<T>(
  dir: string, file: string, holds: { readonly is: (value: unknown) => value is T; readonly what: string; readonly needs: string },
): Promise<T | undefined> {
  const path = join(dir, 'results', file)
  let value: unknown
  try {
    value = JSON.parse(await readFile(path, 'utf8'))
  } catch (error: unknown) {
    if (hasCode(error, 'ENOENT')) return undefined
    throw /* plain-error: ends the first agent's turn with a text for the user. */ new Error(`${path} holds ${holds.what} and could not be read: ${String(error)}`, { cause: error })
  }
  if (!holds.is(value)) throw /* plain-error: ends the first agent's turn with a text for the user. */ new Error(`${path} does not hold ${holds.what}: it needs ${holds.needs}`)
  return value
}

/**
 * Keep what the user asked for, in place of what was kept before.
 * @param plan - the plan folder.
 * @param text - its words.
 * @param files - absolute paths of the pictures that came with it; they are copied.
 * @returns what was kept, with the paths of the copies.
 * @throws Error naming every picture that does not exist or is no file, and what the file system throws.
 */
export async function keepTask(plan: PlanFolder, text: string, files: readonly string[]): Promise<Task> {
  const task: Task = { text, pictures: await storeFiles(plan, 'results/task', files, 'the pictures were not kept') }
  await writeKept(plan.dir, TASK_FILE, task)
  return task
}

/**
 * Read back what the user asked for.
 * @param dir - absolute path of the plan folder.
 * @returns the words with the pictures; undefined when nothing was kept.
 * @throws Error when the file holds something else.
 */
export function readTask(dir: string): Promise<Task | undefined> {
  return readKept(dir, TASK_FILE, { is: isTask, what: 'what the user asked for', needs: '"text" and "pictures"' })
}

/**
 * Keep how far the numbers of earlier plans in this folder have come, when a plan begins.
 * @param dir - absolute path of the plan folder.
 * @param earlier - the numbers.
 */
export async function keepEarlier(dir: string, earlier: Earlier): Promise<void> {
  await writeKept(dir, EARLIER_FILE, earlier)
}

/**
 * Read back how far the numbers of earlier plans had come when the plan in this folder began.
 * @param dir - absolute path of the plan folder.
 * @returns the numbers; none for a folder without the file.
 * @throws Error when the file holds something else.
 */
export async function readEarlier(dir: string): Promise<Earlier> {
  const kept = await readKept(dir, EARLIER_FILE, { is: isEarlier, what: 'the numbers of earlier plans', needs: '"requests" and "versions"' })
  return kept ?? { requests: 0, versions: {} }
}

/**
 * Keep the plan as it is now, in place of the one kept before.
 * @param dir - absolute path of the plan folder.
 */
export async function keepPlan(dir: string): Promise<void> {
  const kept = join(dir, 'results', PLAN_COPY)
  const making = `${kept}.part`
  await rm(making, { recursive: true, force: true })
  await mkdir(making, { recursive: true })
  for (const entry of PLAN_ENTRIES) {
    if (existsSync(join(dir, entry))) await cp(join(dir, entry), join(making, entry), { recursive: true, verbatimSymlinks: true })
  }
  await rm(kept, { recursive: true, force: true })
  await rename(making, kept)
}

/**
 * Keep the folder of a team that a request opened besides the plan that was kept.
 * @param dir - absolute path of the plan folder.
 * @param team - the team's folder, from the plan folder.
 */
export async function keepTeam(dir: string, team: string): Promise<void> {
  await cp(join(dir, team), join(dir, 'results', PLAN_COPY, team), { recursive: true, verbatimSymlinks: true })
}

/**
 * The folder with the plan that was kept.
 * @param dir - absolute path of the plan folder.
 * @returns its absolute path; undefined when none was kept.
 */
export function keptPlan(dir: string): string | undefined {
  const kept = join(dir, 'results', PLAN_COPY)
  // The second one is whole when the first was gone already as the process ended.
  return [kept, `${kept}.part`].find(path => existsSync(path))
}

/**
 * Put a kept plan in the place of the one in the plan folder. What the teams have written about their material since is
 * no part of a planner's change: it stays, for every team that the kept plan has.
 * @param dir - absolute path of the plan folder.
 * @param kept - absolute path of the folder with the kept plan; it stays.
 * @returns the folder the files that were there are in now, from the plan folder.
 */
export async function bringBack(dir: string, kept: string): Promise<string> {
  let count = 1
  while (existsSync(join(dir, 'results', `plan-unread-${count}`))) count += 1
  const aside = `results/plan-unread-${count}`
  await mkdir(join(dir, aside))
  for (const entry of PLAN_ENTRIES) {
    if (existsSync(join(dir, entry))) await rename(join(dir, entry), join(dir, aside, entry))
    if (existsSync(join(kept, entry))) await cp(join(kept, entry), join(dir, entry), { recursive: true, verbatimSymlinks: true })
  }
  const files = await ifThere(readdir(join(dir, aside, 'teams'), { recursive: true })) ?? []
  for (const file of files.filter(path => basename(path) === MATERIAL_FILE)) {
    if (existsSync(join(dir, 'teams', dirname(file)))) await cp(join(dir, aside, 'teams', file), join(dir, 'teams', file))
  }
  return aside
}
