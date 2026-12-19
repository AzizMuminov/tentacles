/**
 * The versions of a team's part: numbered read-only copies of the folder the team works in under
 * `<parts>/<team>/<n>/`, and the link `<parts>/<team>/current` to the one that is in the whole. A version a judge
 * accepted holds {@link ACCEPTED_MARK}; a copy without it is a hand-over that was never decided.
 * @module
 */

import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { chmod, cp, lstat, mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

/** File in a version's folder that marks it as accepted; it holds the version's line of the list of parts. */
export const ACCEPTED_MARK = '.accepted'

/** Name of the link to the version of a part that is in the whole. */
export const CURRENT = 'current'

/** A hand-over's copy of a part, put in the whole for its start check and its judge. */
export interface Candidate {
  /** Id of the team whose part it is. */
  readonly team: string
  /** Number of the copy. */
  readonly version: number
  /** The version that was in the whole before it; undefined when none was. */
  readonly before: number | undefined
}

const NUMBER = /^[1-9]\d*$/

/** Whether an error of the file system says that the named file or folder does not exist. */
function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/**
 * The numbers of the copies of a team's part.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns the numbers in rising order; none when the team has no folder yet.
 */
export async function versionsOf(parts: string, team: string): Promise<number[]> {
  const found = await readdir(join(parts, team), { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
  return found.filter(entry => entry.isDirectory() && NUMBER.test(entry.name)).map(entry => Number(entry.name)).sort((a, b) => a - b)
}

/**
 * The version of a team's part that is in the whole.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns its number; undefined when the team's `current` link does not exist or names no version.
 */
export async function currentOf(parts: string, team: string): Promise<number | undefined> {
  const target = await readlink(join(parts, team, CURRENT)).catch((error: unknown) => {
    if (missing(error)) return undefined
    throw error
  })
  return target !== undefined && NUMBER.test(target) ? Number(target) : undefined
}

/** Point a team's `current` link at one version, or take the link away; a reader meets the old or the new link, never none. */
async function point(parts: string, team: string, version: number | undefined): Promise<void> {
  const link = join(parts, team, CURRENT)
  if (version === undefined) {
    await rm(link, { force: true })
    return
  }
  const fresh = `${link}.new`
  await rm(fresh, { force: true })
  await symlink(String(version), fresh)
  await rename(fresh, link)
}

/** Every folder and file under a folder, the folder itself first; links are named and not followed. */
async function walk(folder: string): Promise<{ path: string; folder: boolean; link: boolean }[]> {
  const found = [{ path: folder, folder: true, link: false }]
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    found.push({ path: join(entry.parentPath, entry.name), folder: entry.isDirectory(), link: entry.isSymbolicLink() })
  }
  return found
}

/** Take the write permission from everything under a folder. */
async function lock(folder: string): Promise<void> {
  for (const entry of (await walk(folder)).reverse()) {
    if (entry.link) continue
    const { mode } = await lstat(entry.path)
    await chmod(entry.path, mode & 0o7777 & ~0o222)
  }
}

/** Remove a folder whose folders may be read-only. */
async function removeLocked(folder: string): Promise<void> {
  const entries = await walk(folder).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
  for (const entry of entries) if (entry.folder) await chmod(entry.path, 0o700)
  await rm(folder, { recursive: true, force: true })
}

const run = promisify(execFile)

/** What a command that failed wrote about it; undefined when the failure carries no such text. */
function written(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('stderr' in error) || typeof error.stderr !== 'string') return undefined
  const text = error.stderr.trim()
  return text.length > 0 ? text : undefined
}

/**
 * Copy a folder to a path that does not exist yet; a link in it is copied as a link. Files are cloned where the
 * volume can. Node asks the volume for that on Linux; on macOS its own copy never clones (a 300 MB file took
 * 300 MB of an APFS volume under Node 26), so the system's `cp -c` makes the copy there.
 */
async function copyTree(from: string, to: string): Promise<void> {
  // A link is refused too: the copy would be the link, and locking it would reach the folder it names.
  if (!(await lstat(from)).isDirectory()) throw /* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error('it is not a folder')
  if (process.platform !== 'darwin') {
    const mode = constants.COPYFILE_FICLONE
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, mode })
    return
  }
  await mkdir(dirname(to), { recursive: true })
  try {
    await run('/bin/cp', ['-c', '-R', from, to])
  } catch (error: unknown) {
    throw /* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error(written(error) ?? 'the copy command failed', { cause: error })
  }
}

/**
 * Copy the folder a team works in as the next version of its part, read-only, and put it in the whole. Files are
 * cloned where the volume can, so a copy of unchanged files takes no room of its own.
 * @param spec - `from`: absolute path of the folder the team works in; `parts`: absolute path of the parts
 * folder; `team`: id of the team.
 * @returns the copy that is now in the whole.
 * @throws when `from` is no folder or the copy fails; nothing of the copy is left then, and the whole is as before.
 */
export async function putIn(spec: { readonly from: string; readonly parts: string; readonly team: string }): Promise<Candidate> {
  const { parts, team } = spec
  const before = await currentOf(parts, team)
  const version = ((await versionsOf(parts, team)).at(-1) ?? 0) + 1
  const folder = join(parts, team, String(version))
  try {
    await copyTree(spec.from, folder)
    // A file of this name in the team's own folder must not make its copy count as accepted.
    await rm(join(folder, ACCEPTED_MARK), { force: true })
    await lock(folder)
    await point(parts, team, version)
  } catch (error: unknown) {
    await removeLocked(folder)
    throw error
  }
  return { team, version, before }
}

/**
 * Take a copy out of the whole again: the version before it is back in the whole and the copy is removed.
 * @param parts - absolute path of the parts folder.
 * @param candidate - the copy.
 */
export async function takeOut(parts: string, candidate: Candidate): Promise<void> {
  await point(parts, candidate.team, candidate.before)
  await removeLocked(join(parts, candidate.team, String(candidate.version)))
}

/**
 * Mark a copy as an accepted version and remove the oldest versions beyond the number kept.
 * @param parts - absolute path of the parts folder.
 * @param candidate - the copy; it stays in the whole.
 * @param line - the version's line of the list of parts.
 * @param keep - how many versions of the part stay, the accepted one included.
 * @returns the numbers of the versions that stay, in rising order.
 */
export async function accept(parts: string, candidate: Candidate, line: string, keep: number): Promise<number[]> {
  const folder = join(parts, candidate.team, String(candidate.version))
  const mode = (await lstat(folder)).mode & 0o7777
  await chmod(folder, mode | 0o200)
  await writeFile(join(folder, ACCEPTED_MARK), line, { mode: 0o444 })
  await chmod(folder, mode)
  const versions = await versionsOf(parts, candidate.team)
  const gone = versions.slice(0, Math.max(0, versions.length - keep)).filter(version => version !== candidate.version)
  for (const version of gone) await removeLocked(join(parts, candidate.team, String(version)))
  return versions.filter(version => !gone.includes(version))
}

/**
 * Put a team's part back in order after a run that was stopped while a hand-over was in the whole: every copy that
 * no judge accepted is removed, and `current` points at the newest accepted version.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns the newest accepted version with its line of the list of parts; undefined when the team has none.
 */
export async function repair(parts: string, team: string): Promise<{ version: number; line: string } | undefined> {
  let newest: { version: number; line: string } | undefined
  for (const version of await versionsOf(parts, team)) {
    const line = await readFile(join(parts, team, String(version), ACCEPTED_MARK), 'utf8').catch((error: unknown) => {
      if (missing(error)) return undefined
      throw error
    })
    if (line === undefined) await removeLocked(join(parts, team, String(version)))
    else newest = { version, line }
  }
  if (await currentOf(parts, team) !== newest?.version) await point(parts, team, newest?.version)
  return newest
}
