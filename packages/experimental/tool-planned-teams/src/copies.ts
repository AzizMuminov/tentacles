/**
 * Copies of folders: one that keeps everything as it is, and one whose content can be changed, so that two agents can
 * work on the same thing without meeting in its files.
 * @module
 */

import { execFile } from 'node:child_process'
import type { ExecFileException } from 'node:child_process'
import { constants } from 'node:fs'
import { chmod, cp, lstat, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/* v8 ignore start -- only the `cp` of macOS has the option `-c`; the CI lane of macOS runs this. */
/**
 * Why the copy command failed. It prints a line for each file it could not copy, which can be thousands on a full disk:
 * the first one stands for all.
 */
function whyNotCopied(error: ExecFileException, said: string): string {
  const [first = '', ...more] = said.trim().split('\n')
  if (first.length > 0) return more.length === 0 ? first : `${first}, and more lines like it`
  return typeof error.signal === 'string' ? `it was ended by ${error.signal}` : error.message
}

/** Copy what is in a folder into another one with the system's `cp`, which clones files where the volume can. */
async function cloneInto(from: string, to: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile('/bin/cp', ['-c', '-R', `${from}/.`, to], (error, _printed, said) => {
      if (error === null) resolve()
      else reject(/* plain-error: caught by the hand-over, which sends this text back to the agent. */ new Error(`the copy command failed: ${whyNotCopied(error, said)}`, { cause: error }))
    })
  })
}
/* v8 ignore stop */

/**
 * Copy what is in a folder into an empty one; a link in it is copied as a link. Files are cloned where the volume can,
 * so that a copy of unchanged files takes no room of its own. Node asks the volume for that on Linux; on macOS its
 * own copy never clones (a 300 MB file took 300 MB of an APFS volume under Node 26), so the system's `cp -c` makes
 * the copy there.
 * @param from - absolute path of the folder; not that of a link to it.
 * @param to - absolute path of the empty folder.
 * @returns settles when the copy is complete.
 * @throws when something could not be copied, with the reason.
 */
export async function copyInto(from: string, to: string): Promise<void> {
  /* v8 ignore next -- only the CI lane of macOS takes the first branch. */
  if (process.platform === 'darwin') await cloneInto(from, to)
  else await cp(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
}

/** Make a folder and everything in it writable for its owner; links are left as they are. */
async function openUp(path: string): Promise<void> {
  const stats = await lstat(path)
  if (stats.isSymbolicLink()) return
  await chmod(path, (stats.mode & 0o7777) | (stats.isDirectory() ? 0o700 : 0o600))
  if (!stats.isDirectory()) return
  for (const entry of await readdir(path)) await openUp(join(path, entry))
}

/**
 * Copy a folder to a new place where its content can be changed. A copy that fails leaves what it made so far.
 * @param from - absolute path of the folder, or of a link to it.
 * @param to - absolute path of the new folder, which must not exist; the folder it goes into must.
 * @returns settles when the copy is complete.
 * @throws what the file system or the copy command reports.
 */
export async function openCopy(from: string, to: string): Promise<void> {
  await mkdir(to)
  await copyInto(await realpath(from), to)
  await openUp(to)
}

/**
 * Make a folder to work in, as a copy of another one or empty. The new folder is there only once the copy is
 * complete: until then it is made beside its place, under the name with `.part` at its end.
 * @param from - absolute path of the folder, or of a link to it; undefined makes an empty folder.
 * @param to - absolute path of the new folder, which must not exist.
 * @returns settles when the copy is complete.
 * @throws what the file system reports, such as for a folder that exists already and has something in it.
 */
export async function workCopy(from: string | undefined, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  if (from === undefined) {
    await mkdir(to)
    return
  }
  const making = `${to}.part`
  // Left by a process that ended in the middle of a copy.
  await rm(making, { recursive: true, force: true })
  await openCopy(from, making)
  await rename(making, to)
}
