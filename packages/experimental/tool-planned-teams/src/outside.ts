/**
 * The folder through which people and other programs change a colony while it is at work: one JSON file for each message
 * or change. A file that was carried out is moved to `delivered/`, one that could not be to `failed/`, with the reason
 * beside it.
 * @module
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Change } from './colony.ts'
import { createLanes } from './lanes.ts'

/** What a file asks for. */
export type Order =
  /** `{"to": "<team>" | "planner", "text": "…"}` */
  | { readonly kind: 'say'; readonly to: string; readonly text: string }
  /** `{"team": "<team>", "goal"?: "…", "pause"?: true | false, "end"?: "<why>"}` */
  | { readonly kind: 'change'; readonly team: string; readonly change: Change }
  /** `{"hire": "<goal>", "under"?: "<team>"}` */
  | { readonly kind: 'hire'; readonly goal: string; readonly under: string | undefined }

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

/**
 * Read what a file asks for.
 * @param text - content of the file.
 * @returns what it asks for, or why it cannot be read as one of the forms.
 */
export function readOrder(text: string): Order | { readonly kind: 'unreadable'; readonly why: string } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error: unknown) {
    return { kind: 'unreadable', why: `it is not JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  const unreadable = { kind: 'unreadable', why: 'it has none of the forms {"to", "text"}, {"team", "goal" | "pause" | "end"} and {"hire", "under"?}' } as const
  if (typeof value !== 'object' || value === null) return unreadable
  const { to, text: words, team, goal, pause, end, hire, under } = value as Record<string, unknown>
  if (isText(to) && isText(words)) return { kind: 'say', to: to.trim(), text: words }
  if (isText(hire) && (under === undefined || isText(under))) return { kind: 'hire', goal: hire, under }
  const isChange = isText(team) && [goal, end].every(field => field === undefined || isText(field)) && (pause === undefined || typeof pause === 'boolean')
  if (!isChange || (goal === undefined && pause === undefined && end === undefined)) return unreadable
  return { kind: 'change', team: team.trim(), change: { goal: goal as string | undefined, paused: pause, end: end as string | undefined } }
}

/** What is carried out in order. Words for a team on hold wait until it goes on, so what lets it go on is not among them. */
function laneOf(order: Order): string {
  switch (order.kind) {
    case 'say': return `say ${order.to}`
    case 'change': return `change ${order.team}`
    case 'hire': return 'hire'
  }
}

/**
 * Watch a folder and carry out what is put into it, oldest name first. The changes of one team are carried out in order,
 * and so are the messages to one; neither holds up the other, or anything that concerns another team.
 * @param spec - `dir`: absolute path of the folder, which need not exist; `pollMs`: milliseconds between two looks;
 * `signal`: ends the watching; `carryOut`: does what a file asks for, and rejects with the reason when it cannot;
 * `warn`: told of files that could not be moved.
 * @returns settles when the watching has ended and nothing is being carried out any more.
 */
export async function watchOutside(spec: {
  readonly dir: string
  readonly pollMs: number
  readonly signal: AbortSignal
  readonly carryOut: (order: Order) => Promise<void>
  readonly warn: (what: string, error: unknown) => void
}): Promise<void> {
  const { dir, signal } = spec
  const lanes = createLanes()
  /** Files taken up and still in the folder. One that could not be moved stays here, so it is carried out once. */
  const taken = new Set<string>()

  const moveAside = async (file: string, failure: string | undefined): Promise<void> => {
    const folder = join(dir, failure === undefined ? 'delivered' : 'failed')
    await mkdir(folder, { recursive: true })
    if (failure !== undefined) await writeFile(join(folder, `${file}.error.txt`), `${failure}\n`)
    await rename(join(dir, file), join(folder, file))
    taken.delete(file)
  }

  const take = async (file: string): Promise<void> => {
    const order = readOrder(await readFile(join(dir, file), 'utf8'))
    if (order.kind === 'unreadable') {
      await moveAside(file, order.why)
      return
    }
    lanes.run(laneOf(order), async () => {
      let failure: string | undefined
      try {
        await spec.carryOut(order)
      } catch (error: unknown) {
        failure = error instanceof Error ? error.message : String(error)
      }
      await moveAside(file, failure)
    }).catch((error: unknown) => { spec.warn(`${file} could not be moved aside`, error) })
  }

  while (!signal.aborted) {
    let files: string[] = []
    try {
      files = (await readdir(dir)).filter(file => file.endsWith('.json') && !taken.has(file)).sort()
    } catch (_missing: unknown) {
      // The folder does not exist until something is put into it, so there is nothing to carry out yet.
    }
    for (const file of files) {
      taken.add(file)
      await take(file).catch((error: unknown) => { spec.warn(`${file} could not be read`, error) })
    }
    try {
      await sleep(spec.pollMs, undefined, { signal, ref: false })
    } catch (_aborted: unknown) {
      // The signal that ends the watching cut the wait short, and the loop sees it next.
    }
  }
  await lanes.idle()
}
