/**
 * Writes into the plan folder and the parts folder: made one after another, in the order of the calls.
 * @module
 */

import { appendFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Files written in the order of the calls. A write that fails is reported, and the writes after it are made. */
export interface Records {
  /**
   * Add a text to the end of a file.
   * @param path - absolute path; its folder is made when it does not exist.
   * @param text - the text to add.
   */
  append(path: string, text: string): void
  /**
   * Replace a file as a whole: a reader meets the old or the new content, never a part.
   * @param path - absolute path; its folder is made when it does not exist.
   * @param text - the new content.
   */
  replace(path: string, text: string): void
  /** @returns once every write asked for before the call has been made or has failed. */
  settled(): Promise<void>
}

/**
 * Create the writer.
 * @param failed - called with the path and the error of a write that failed.
 * @returns the writer.
 */
export function createRecords(failed: (path: string, error: unknown) => void): Records {
  let writes: Promise<void> = Promise.resolve()
  /** For each path that is to be replaced and not yet written, the newest call: an older call writes nothing. */
  const newest = new Map<string, symbol>()
  const next = (path: string, write: () => Promise<void>): void => {
    writes = writes.then(async () => {
      await mkdir(dirname(path), { recursive: true })
      await write()
    }).catch((error: unknown) => { failed(path, error) })
  }
  return {
    append(path, text) {
      next(path, () => appendFile(path, text))
    },
    replace(path, text) {
      const call = Symbol(path)
      newest.set(path, call)
      next(path, async () => {
        // The newer content is written in its own turn: what was asked for before it is on disk by then.
        if (newest.get(path) !== call) return
        newest.delete(path)
        await writeFile(`${path}.tmp`, text)
        await rename(`${path}.tmp`, path)
      })
    },
    settled: () => writes,
  }
}
