/**
 * The folder watched for what comes from outside the run: words of the user, which are taken up like a line typed
 * into the run, and messages for one agent.
 * @module
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'

import { heirOf, messageOf, rankOf } from './colony.ts'
import type { Colony } from './colony.ts'
import { createLanes } from './lanes.ts'
import type { Lines } from './lines.ts'
import { isOver } from './seats.ts'
import { hasCode } from './requests.ts'
import { PLUGIN } from './settings.ts'
import { readOutside, USER_FILE, userEntry, WHOLE } from './user-notes.ts'
import type { Outside } from './user-notes.ts'

/** The lane of the user's words: they are taken up one after the other, in the order they were written. */
const WORDS_LANE = ''

/**
 * Watch the folder until the plugin is unloaded. A file whose content was delivered moves to `delivered/`, one that
 * could not be to `failed/`, each with a text file beside it when there is something to say. Words of the user that
 * arrive while no plan is worked on stay in the folder until one is.
 * @param colony - the shared state.
 * @param lines - takes up the user's words.
 * @param folder - absolute path of the folder.
 */
export function watchOutside(colony: Colony, lines: Lines, folder: string): void {
  const { ctx, settings, life } = colony
  const unload = new AbortController()
  const signal = AbortSignal.any([life, unload.signal])
  /** One lane for each recipient: one that is slow to take a message holds only its own later messages. */
  const lanes = createLanes()
  /** Files taken up and not yet moved aside. One that could not be moved stays here, so it is delivered once. */
  const taken = new Set<string>()
  /** Files that could not be read once: whoever writes one may not have finished. */
  const unread = new Set<string>()

  /** Move a file aside, with what there is to say about it in a file beside it. */
  const moveAside = async (file: string, to: 'delivered' | 'failed', said: string | undefined): Promise<void> => {
    await mkdir(join(folder, to), { recursive: true })
    await rename(join(folder, file), join(folder, to, file))
    if (said === undefined) return
    // Whoever wrote the message may be waiting for this file, and reads it as soon as it is there.
    const beside = join(folder, to, `${file}.${to === 'failed' ? 'error' : 'answer'}.txt`)
    await writeFile(`${beside}.tmp`, `${said}\n`)
    await rename(`${beside}.tmp`, beside)
  }

  const takeWords = async (file: string, words: Outside & { kind: 'words' }): Promise<void> => {
    const current = colony.run
    // The work has ended since the folder was read: the file stays, and is taken up when the work goes on.
    if (current === undefined) return
    let answer: string
    try {
      answer = await lines.take(current, words.text, words.pictures.map(path => isAbsolute(path) ? path : join(folder, path)))
    } catch (error: unknown) {
      return moveAside(file, 'failed', messageOf(error))
    }
    return moveAside(file, 'delivered', answer)
  }

  /**
   * Deliver a message to the agent it names. What the user said after seeing the result is kept in {@link USER_FILE}
   * once it is delivered; when it cannot be kept, because no plan is worked on or it is about a team the plan does not
   * have, nothing is delivered.
   */
  const deliverTo = async (file: string, message: Outside & { kind: 'message' }): Promise<void> => {
    const { to, text } = message
    const addressed = [...colony.seats.values()].find(seat => seat.name === to || seat.id === to)
    // An agent from before the work went on has no place any more: only its name is known.
    const named = addressed === undefined || isOver(addressed) ? heirOf(colony, addressed?.name ?? to) ?? addressed : addressed
    const about = message.about ?? named?.team ?? WHOLE
    const current = colony.run
    if (message.verdict && current === undefined) {
      return moveAside(file, 'failed', 'no plan is being worked on, so what the user said after seeing the result cannot be kept: nothing was delivered')
    }
    if (message.verdict && about !== WHOLE && current?.plan.teams.every(team => team.id !== about) === true) {
      return moveAside(file, 'failed', `"about" names ${JSON.stringify(about)}, and the plan has no such team: nothing was delivered`)
    }
    try {
      // One that has not started yet reads it right after its first message.
      if (named?.state === 'waiting') named.unsent.push(text)
      else await colony.send(named?.id ?? brandString<SessionId>(to), text, named === undefined ? [1] : rankOf(named, 'woken'))
    } catch (error: unknown) {
      return moveAside(file, 'failed', named === undefined
        ? `no agent of this plan is named ${JSON.stringify(to)}, and as a Session id it could not be reached: ${messageOf(error)}`
        : messageOf(error))
    }
    if (message.verdict && current !== undefined) colony.records.append(join(current.dir, 'results', USER_FILE), userEntry(new Date(), about, text))
    return moveAside(file, 'delivered', named === addressed || named === undefined ? undefined : `${named.name} has the task of ${to} now and got the message.`)
  }

  /** Take up every new file, oldest name first, each in the lane of whoever it is for. */
  const takeUp = async (): Promise<void> => {
    let files: string[]
    try {
      files = (await readdir(folder)).filter(file => file.endsWith('.json') && !taken.has(file)).sort()
    } catch (error: unknown) {
      // The folder does not exist until its first file is written.
      if (hasCode(error, 'ENOENT')) return
      throw error
    }
    for (const file of files) {
      const release = (): void => { taken.delete(file) }
      const failed = (error: unknown): void => {
        ctx.logger.warn(`${PLUGIN}: the outside file ${file} could not be moved aside: ${messageOf(error)}`)
      }
      let outside: Outside
      try {
        outside = readOutside(JSON.parse(await readFile(join(folder, file), 'utf8')))
      } catch (error: unknown) {
        if (!unread.delete(file)) {
          unread.add(file)
          continue
        }
        taken.add(file)
        await moveAside(file, 'failed', messageOf(error)).then(release, failed)
        continue
      }
      unread.delete(file)
      if (outside.kind === 'words') {
        if (colony.run === undefined) continue
        taken.add(file)
        const words = outside
        void lanes.run(WORDS_LANE, () => takeWords(file, words)).then(release, failed)
      } else {
        taken.add(file)
        const message = outside
        void lanes.run(message.to, () => deliverTo(file, message)).then(release, failed)
      }
    }
  }

  ctx.effect(() => {
    const watching = (async (): Promise<void> => {
      let isNamed = false
      while (!signal.aborted) {
        try {
          await takeUp()
          isNamed = false
        } catch (error: unknown) {
          // The folder is read again and again: the log names it once, until it can be read.
          if (!isNamed) ctx.logger.warn(`${PLUGIN}: the outside folder could not be read: ${messageOf(error)}`)
          isNamed = true
        }
        try {
          await delay(settings.messagesPollMs, undefined, { signal, ref: false })
        } catch {
          // The wait ends by the abort that ends the watching.
          return
        }
      }
    })()
    return async () => {
      unload.abort()
      await watching
      await lanes.idle()
    }
  }, `${PLUGIN}.outside`)
}
