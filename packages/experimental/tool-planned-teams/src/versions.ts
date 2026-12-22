/**
 * The versions of a team's part: numbered read-only copies of the folder the team works in, `<parts>/<team>/<n>/`,
 * and the link `<parts>/<team>/current` to the newest one a judge accepted. An accepted version holds
 * {@link ACCEPTED_MARK}; a copy without it is a hand-over nobody has decided on yet. The file `.last` holds the highest
 * number given, so that no number is given again once its copy is removed.
 *
 * The folder of a team with teams inside it holds the folders of those teams too, such as
 * `<parts>/canyon/left-tower/`. What is done for one team reads and changes only the link, that file and the entries
 * whose names begin with a number.
 * @module
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { chmod, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

import { copyInto } from './copies.ts'

/** File in a version's folder that marks it as accepted; it holds the version's line of the list of parts. */
export const ACCEPTED_MARK = '.accepted'

/** Name of the link to the newest accepted version of a part. */
export const CURRENT = 'current'

/** File beside numbered entries that holds the highest number given there so far. */
const LAST = '.last'

/** What the name of a version's folder ends in while the version is removed. */
const REMOVED = '.old'

/** A hand-over's copy of a part, for its judge. */
export interface Candidate {
  /** Id of the team whose part it is. */
  readonly team: string
  /** Number of the copy. */
  readonly version: number
  /** The newest accepted version when the copy was made; undefined when there was none. */
  readonly before: number | undefined
}

/**
 * A number that {@link takeNumber} gave, as a whole name and at the beginning of one. One with more digits is somebody
 * else's name for something, and one more than it could not be told from it.
 */
const NUMBER = /^[1-9]\d{0,14}$/
const NUMBER_FIRST = /^[1-9]\d{0,14}(?:\.|$)/

/** Whether an error of the file system carries this code. */
function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

/**
 * Wait for a call of the file system on a path that may not exist.
 * @param call - the call.
 * @returns what it gives; undefined when the path does not exist.
 */
export async function ifThere<T>(call: Promise<T>): Promise<T | undefined> {
  try {
    return await call
  } catch (error: unknown) {
    if (hasCode(error, 'ENOENT')) return undefined
    throw error
  }
}

/**
 * The entries of a folder whose names begin with a number, alone or followed by a point: `7` and `7.parts`.
 * @param folder - absolute path of the folder.
 * @returns their names, in no order; none when the folder does not exist. `Number.parseInt` gives the number.
 */
export async function numbered(folder: string): Promise<string[]> {
  return (await ifThere(readdir(folder)) ?? []).filter(name => NUMBER_FIRST.test(name))
}

/** The highest number that was given in a place so far, in one go; 0 when none was. */
function lastNumber(folder: string): number {
  const names = readdirSync(folder)
  const last = names.includes(LAST) ? readFileSync(join(folder, LAST), 'utf8') : ''
  const taken = names.filter(name => NUMBER_FIRST.test(name)).map(name => Number.parseInt(name, 10))
  return Math.max(NUMBER.test(last) ? Number(last) : 0, ...taken)
}

/**
 * The highest number that was given so far in each place of the parts folder.
 * @param parts - absolute path of the parts folder.
 * @returns the numbers by the path of the place in that folder, such as the id of a team; a place without one is left out.
 */
export async function lastNumbers(parts: string): Promise<Record<string, number>> {
  const found: Record<string, number> = {}
  const look = async (folder: string, above: string): Promise<void> => {
    for (const entry of await ifThere(readdir(folder, { withFileTypes: true })) ?? []) {
      if (!entry.isDirectory() || NUMBER_FIRST.test(entry.name)) continue
      const place = `${above}${entry.name}`
      const last = lastNumber(join(folder, entry.name))
      if (last > 0) found[place] = last
      await look(join(folder, entry.name), `${place}/`)
    }
  }
  await look(parts, '')
  return found
}

/**
 * Make an empty folder that is named by the next number: one more than the highest that was given in this place before
 * or that an entry here begins with. Two calls at the same time get two numbers. A number is not given again when its
 * entries are removed: a program that outlived its join may still write under the old name, and somebody who was told
 * the number may still use it.
 * @param folder - absolute path of the folder to make it in; made too when it does not exist.
 * @param ending - what follows the number in the name: a point and more, or nothing.
 * @returns the number.
 */
export async function takeNumber(folder: string, ending: string): Promise<number> {
  await mkdir(folder, { recursive: true })
  const file = join(folder, LAST)
  // No `await` from here on: another call at the same time must not find the same number free.
  const number = lastNumber(folder) + 1
  // The file holds the number before or this one, also when the process is stopped here.
  writeFileSync(`${file}.new`, String(number))
  renameSync(`${file}.new`, file)
  mkdirSync(join(folder, `${number}${ending}`))
  return number
}

/**
 * The numbers of the copies of a team's part.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns the numbers in rising order; none when the team has no folder yet.
 */
export async function versionsOf(parts: string, team: string): Promise<number[]> {
  const found = await ifThere(readdir(join(parts, team), { withFileTypes: true })) ?? []
  return found.filter(entry => entry.isDirectory() && NUMBER.test(entry.name)).map(entry => Number(entry.name)).sort((a, b) => a - b)
}

/** What a link names; undefined when something that is no link has its name. */
async function targetOf(link: string): Promise<string | undefined> {
  while (true) {
    try {
      return await readlink(link)
    } catch (error: unknown) {
      if (!hasCode(error, 'EINVAL')) throw error
    }
    // macOS gives this error for a link too, in the moment in which the link is replaced: it is read again then.
    if (!(await lstat(link)).isSymbolicLink()) return undefined
  }
}

/**
 * The newest accepted version of a team's part. It can be asked for while another version is accepted.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns its number; undefined when the team has no `current` link, or the link names no version.
 */
export async function currentOf(parts: string, team: string): Promise<number | undefined> {
  const target = await ifThere(targetOf(join(parts, team, CURRENT)))
  return target !== undefined && NUMBER.test(target) ? Number(target) : undefined
}

/**
 * Point the `current` link of a folder at one of the numbered folders beside it, or take the link away. A reader
 * meets the old or the new link, never none; under macOS a path through the link can fail with `EINVAL` in the moment
 * of the change and works when it is tried again. A file or a folder that somebody else made under the name of the link
 * is removed. Calls for the same folder must come one after another.
 * @param folder - absolute path of the folder.
 * @param number - the number; undefined takes the link away.
 */
export async function pointCurrent(folder: string, number: number | undefined): Promise<void> {
  const link = join(folder, CURRENT)
  const fresh = `${link}.new`
  await removeLocked(fresh)
  if (number === undefined) {
    await removeLocked(link)
    return
  }
  await symlink(String(number), fresh)
  // A link takes the place of another link or a file, not that of a folder.
  if ((await ifThere(lstat(link)))?.isDirectory() === true) await removeLocked(link)
  await rename(fresh, link)
}

/** Take the write permission from a file or a folder, not from what a folder holds. */
async function lockOne(path: string): Promise<void> {
  const { mode } = await lstat(path)
  await chmod(path, mode & 0o7777 & ~0o222)
}

/**
 * Take the write permission from a folder and everything in it. A link is left out, with what it names.
 * @param folder - absolute path of the folder.
 * @param link - called with the absolute path of every link in it, before its folder is read-only.
 */
async function lock(folder: string, link: (path: string) => Promise<void>): Promise<void> {
  // Not a recursive `readdir`: that one goes on through links to folders, out of the copy.
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) await lock(path, link)
    else if (entry.isSymbolicLink()) await link(path)
    else await lockOne(path)
  }
  await lockOne(folder)
}

/**
 * Make a link that names a file of the copied folder by its absolute path name the same file of the copy: what it
 * names would go on changing otherwise. Every other link stays as it is.
 * @param path - absolute path of the link in the copy.
 * @param from - absolute paths of the copied folder, with and without links in them.
 * @param copy - absolute path of the copy.
 */
async function linkWithin(path: string, from: readonly string[], copy: string): Promise<void> {
  const target = await readlink(path)
  const root = isAbsolute(target) ? from.find(folder => `${target}${sep}`.startsWith(`${folder}${sep}`)) : undefined
  if (root === undefined) return
  await unlink(path)
  await symlink(relative(dirname(path), join(copy, relative(root, target))) || '.', path)
}

/** Give the owner every permission on a folder and the folders in it, so that they can be emptied. */
async function unlock(folder: string): Promise<void> {
  await chmod(folder, 0o700)
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await ifThere(unlock(join(folder, entry.name)))
  }
}

/**
 * Remove a folder with everything in it, read-only folders too, or a file or a link; what a link names stays. A path
 * that does not exist is passed over, and two calls may remove the same folder at the same time.
 * @param folder - absolute path of the folder.
 */
export async function removeLocked(folder: string): Promise<void> {
  const found = await ifThere(lstat(folder))
  if (found?.isDirectory() !== true) {
    await ifThere(unlink(folder))
    return
  }
  await ifThere(unlock(folder))
  // A program that somebody started in the folder may still write into it, which makes a single try fail.
  await rm(folder, { recursive: true, force: true, maxRetries: 3 })
}

/**
 * Remove a version. Its folder gets another name first, so that a removal that is stopped half-way leaves no accepted
 * version with some of its files missing. Two calls may remove the same version at the same time.
 */
async function removeVersion(parts: string, team: string, version: number): Promise<void> {
  const folder = join(parts, team, String(version))
  const removed = `${folder}${REMOVED}`
  try {
    await rename(folder, removed)
  } catch (error: unknown) {
    // It is gone when another call was faster. macOS can report that as `EACCES`, not only as `ENOENT`.
    if (await ifThere(lstat(folder)) !== undefined) throw error
  }
  await removeLocked(removed)
}

/**
 * Copy the folder a team works in as the next version of its part, read-only. `current` stays where it is. Several
 * copies can be made at the same time, of the same part too.
 * @param spec - `from`: absolute path of the folder the team works in; `parts`: absolute path of the parts
 * folder; `team`: id of the team.
 * @returns the copy, which nobody has accepted yet.
 * @throws when `from` is no folder, when the folder of the versions leads into it, or when the copy fails, with the
 * reason. Nothing of the copy is left then; what cannot be removed at that moment is no version, and {@link repair}
 * removes it.
 */
export async function copyIn(spec: { readonly from: string; readonly parts: string; readonly team: string }): Promise<Candidate> {
  const { from, parts, team } = spec
  const found = await ifThere(lstat(from))
  if (found === undefined) throw /* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error('it does not exist')
  // A link is refused too: the folder it names is not the one the plan gives the team.
  if (!found.isDirectory()) throw /* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error('it is not a folder')
  const versions = join(parts, team)
  await mkdir(versions, { recursive: true })
  const real = await realpath(from)
  // Somebody can have made a link of this name to the team's own folder. The copy would then be copied into itself,
  // until its paths are too long to be removed.
  if (`${await realpath(versions)}${sep}`.startsWith(`${real}${sep}`)) {
    throw /* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error(`${versions}, the folder of its versions, leads into it: there must be no link of that name`)
  }
  const before = await currentOf(parts, team)
  const version = await takeNumber(versions, '')
  const folder = join(versions, String(version))
  const fresh = `${folder}.new`
  try {
    await mkdir(fresh)
    await copyInto(from, fresh)
    // An entry of this name in the team's own folder must not make its copy count as accepted. It is gone before the
    // copy gets the place of the empty folder that the number names.
    await removeLocked(join(fresh, ACCEPTED_MARK))
    await rename(fresh, folder)
    await lock(folder, path => linkWithin(path, [from, real], folder))
  } catch (error: unknown) {
    // A removal that fails too must not take the place of the reason. The number stays taken until both are gone.
    await Promise.allSettled([fresh, folder].map(path => removeLocked(path)))
    throw error
  }
  return { team, version, before }
}

/**
 * Remove a copy that no judge accepted. `current` stays where it is.
 * @param parts - absolute path of the parts folder.
 * @param candidate - the copy.
 */
export async function discard(parts: string, candidate: Candidate): Promise<void> {
  await removeVersion(parts, candidate.team, candidate.version)
}

/** Write the mark of an accepted version into its read-only folder: the whole mark or, when this is stopped, none. */
async function mark(folder: string, line: string): Promise<void> {
  const { mode } = await lstat(folder)
  const fresh = join(folder, `${ACCEPTED_MARK}.new`)
  await chmod(folder, (mode & 0o7777) | 0o200)
  try {
    // An entry of this name in the team's own folder is a read-only one in its copy.
    await removeLocked(fresh)
    await writeFile(fresh, line, { mode: 0o444 })
    await rename(fresh, join(folder, ACCEPTED_MARK))
  } finally {
    await chmod(folder, mode & 0o7777)
  }
}

/** Point a team's `current` link at its newest accepted version and give all accepted ones, in rising order. */
async function pointAtNewest(parts: string, team: string): Promise<{ version: number; line: string }[]> {
  const accepted: { version: number; line: string }[] = []
  for (const version of await versionsOf(parts, team)) {
    const line = await ifThere(readFile(join(parts, team, String(version), ACCEPTED_MARK), 'utf8'))
    if (line !== undefined) accepted.push({ version, line })
  }
  const newest = accepted.at(-1)?.version
  if (await currentOf(parts, team) !== newest) await pointCurrent(join(parts, team), newest)
  return accepted
}

/**
 * Mark a copy as an accepted version, point `current` at the newest accepted one, and remove the oldest accepted ones
 * beyond the number kept. The one that was the newest until this call stays in any case: somebody who asked for the
 * newest one before may be about to use it. A copy that nobody has decided on yet is neither counted nor removed.
 * Calls for the same team must come one after another.
 * @param parts - absolute path of the parts folder.
 * @param candidate - the copy.
 * @param line - the version's line of the list of parts.
 * @param keep - `count`: how many accepted versions stay, at least 1; `inUse`: numbers of older ones that stay too,
 * read once `current` is set.
 * @returns the numbers of the accepted versions that stay, in rising order; this one is always among them.
 * @throws when the mark could not be written, or the link not be read or set; the copy has to be discarded then,
 * because its mark may be there already. An older version that cannot be removed now is no reason to throw: a later
 * call or {@link repair} removes what is left of it.
 */
export async function accept(
  parts: string, candidate: Candidate, line: string, keep: { readonly count: number; readonly inUse: ReadonlySet<number> },
): Promise<number[]> {
  const { team, version } = candidate
  const folder = join(parts, team)
  const former = await currentOf(parts, team)
  const left = (await numbered(folder)).filter(name => name.endsWith(REMOVED))
  await mark(join(folder, String(version)), line)
  const accepted = (await pointAtNewest(parts, team)).map(one => one.version)
  // Nothing from here on may throw: the link can name this version, and a caller told of a failure discards it.
  const gone = accepted.slice(0, Math.max(0, accepted.length - keep.count))
    .filter(number => number !== version && number !== former && !keep.inUse.has(number))
  await Promise.allSettled([
    ...gone.map(number => removeVersion(parts, team, number)),
    ...left.map(name => removeLocked(join(folder, name))),
  ])
  return accepted.filter(number => !gone.includes(number))
}

/**
 * Put a team's part back in order after a run that was stopped: `current` points at the newest accepted version, every
 * accepted version is read-only, and every copy that no judge accepted is removed. A copy that cannot be removed now
 * does not stop the run from going on: it is no version, and the next call tries again. Nothing may be at work on the
 * team's part meanwhile.
 * @param parts - absolute path of the parts folder.
 * @param team - id of the team.
 * @returns the newest accepted version with its line of the list of parts; undefined when the team has none.
 */
export async function repair(parts: string, team: string): Promise<{ version: number; line: string } | undefined> {
  const folder = join(parts, team)
  const accepted = await pointAtNewest(parts, team)
  const kept = accepted.map(one => String(one.version))
  const gone = (await numbered(folder)).filter(name => !kept.includes(name))
  await Promise.allSettled([
    // A run that is stopped right after it wrote the mark leaves the version's folder open to writing.
    ...kept.map(name => lockOne(join(folder, name))),
    ...gone.map(name => removeLocked(join(folder, name))),
  ])
  return accepted.at(-1)
}
