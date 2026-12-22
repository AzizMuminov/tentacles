/**
 * The folder each manager works in: the folder of its team's part, or a copy beside it while somebody else is at work
 * in that folder or has left other work unfinished there.
 * @module
 */

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { managersOf } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { workCopy } from './copies.ts'
import { createLanes } from './lanes.ts'
import { workKey } from './seats.ts'
import type { Seat } from './seats.ts'

/** File in the plan's `results/` that says what each work folder holds. */
export const FOLDERS_FILE = 'FOLDERS.json'

/** A request's number in the name of whoever made a version. */
const REQUEST_MAKER = /^request-(\d+)/

/** The team and the version of its part that a folder holds. */
type Holds = { readonly team: string; readonly version: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const isText = (value: unknown): value is string => typeof value === 'string'

const isHolds = (value: unknown): value is Holds => isRecord(value) && isText(value['team']) && typeof value['version'] === 'number'

/** The entries of one map of {@link FOLDERS_FILE}; one with a value of another kind is left out. */
function entriesOf<T>(value: unknown, is: (item: unknown) => item is T): [string, T][] {
  if (!isRecord(value)) return []
  return Object.entries(value).flatMap(([key, item]): [string, T][] => is(item) ? [[key, item]] : [])
}

/**
 * Keep what the work folders hold, for a run that goes on after this one was stopped.
 * @param colony - the shared state.
 * @param current - the plan being worked on.
 */
export function saveFolders(colony: Colony, current: Run): void {
  const { folders, copies, unfinished } = current
  const kept = { versions: Object.fromEntries(folders), copies: Object.fromEntries(copies), unfinished: Object.fromEntries(unfinished) }
  colony.records.replace(join(current.dir, 'results', FOLDERS_FILE), `${JSON.stringify(kept, undefined, 2)}\n`)
}

/** Gives managers their folders. */
export interface Folders {
  /**
   * Make the folder of a new team's part. A manager that asks for a folder of that team meanwhile gets it afterwards.
   * @param current - the plan being worked on.
   * @param team - id of the team.
   * @param part - the folder, from the run folder; it must not exist.
   * @param from - the folder it starts as a copy of, from the run folder; it starts empty when this is undefined or
   * is not there.
   * @returns settles once the folder is there.
   */
  open(current: Run, team: string, part: string, from: string | undefined): Promise<void>
  /**
   * Set the folder a manager works in on its team's thing. Managers of one team that come at the same time are served
   * one after the other, so that no two take the same folder. A later manager of the same goal or request gets the
   * folder the earlier one had.
   * @param current - the plan being worked on.
   * @param seat - the manager's place, with its team; its `folder` is set, and stays undefined for a team without a part.
   * @param ending - ends the name of the copy, when one is made.
   * @returns settles once the folder is there.
   */
  give(current: Run, seat: Seat, ending: string): Promise<void>
  /**
   * Read back which folder holds what, for a run whose parts were read back.
   * @param current - the plan being worked on, with its requests read back.
   * @returns settles once it is known.
   */
  restore(current: Run): Promise<void>
}

/**
 * Create the giver of folders.
 * @param colony - the shared state.
 * @returns the functions.
 */
export function createFolders(colony: Colony): Folders {
  const { partsDir } = colony.settings
  const lanes = createLanes()

  // What was made in a folder is finished once it is accepted.
  colony.onSettled.push((seat) => {
    const current = colony.run
    const { folder } = seat
    if (current === undefined || seat.state !== 'accepted' || folder === undefined) return
    if (current.unfinished.get(folder) !== workKey(seat)) return
    current.unfinished.delete(folder)
    saveFolders(colony, current)
  })

  const make = async (current: Run, folder: string, from: string | undefined): Promise<void> => {
    const isThere = from !== undefined && existsSync(join(current.folder, from))
    await workCopy(isThere ? join(current.folder, from) : undefined, join(current.folder, folder))
    if (isThere) current.copies.set(folder, from)
  }

  const folderFor = async (current: Run, team: string, ending: string, seat: Seat): Promise<string | undefined> => {
    const part = current.plan.teams.find(one => one.id === team)?.part
    if (part === undefined) return undefined
    const beside = `${part}-${ending}`
    // An earlier manager of the same goal or request worked there.
    if (existsSync(join(current.folder, beside))) return beside
    const newest = current.whole.entries.get(team)?.version
    const isFree = managersOf(colony, team).every(other => other === seat || other.folder !== part)
    const left = current.unfinished.get(part)
    // Work of another goal or request that was not accepted would be handed over with this one.
    if (isFree && (newest === undefined || left === undefined || left === workKey(seat))) return part
    await make(current, beside, newest === undefined ? part : `${partsDir}/${team}/${newest}`)
    if (newest !== undefined) current.folders.set(beside, { team, version: newest })
    return beside
  }

  return {
    open: (current, team, part, from) => lanes.run(team, async () => {
      await make(current, part, from)
      saveFolders(colony, current)
    }),
    async give(current, seat, ending) {
      const { team } = seat
      if (team === undefined) return
      await lanes.run(team, async () => {
        const folder = await folderFor(current, team, ending, seat)
        seat.folder = folder
        if (folder === undefined) return
        current.unfinished.set(folder, workKey(seat))
        saveFolders(colony, current)
      })
    },
    async restore(current) {
      let kept: unknown
      try {
        kept = JSON.parse(await readFile(join(current.dir, 'results', FOLDERS_FILE), 'utf8'))
      } catch {
        // A run that ended before its first folder was given out has no such file, and one that is cut off tells nothing.
        kept = undefined
      }
      if (kept !== undefined) {
        if (isRecord(kept)) {
          for (const [folder, holds] of entriesOf(kept['versions'], isHolds)) current.folders.set(folder, holds)
          for (const [folder, from] of entriesOf(kept['copies'], isText)) current.copies.set(folder, from)
          for (const [folder, work] of entriesOf(kept['unfinished'], isText)) current.unfinished.set(folder, work)
        }
        return
      }
      for (const { id, part } of current.plan.teams) {
        const entry = current.whole.entries.get(id)
        if (entry === undefined || part === undefined) continue
        const number = Number(REQUEST_MAKER.exec(entry.maker)?.[1])
        const folder = current.requests.find(({ request }) => request.number === number)?.standing.folder
        current.folders.set(folder ?? part, { team: id, version: entry.version })
      }
    },
  }
}
