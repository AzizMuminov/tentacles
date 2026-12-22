/**
 * What comes from outside the run as files of the watched folder, and what the user said after seeing the result, kept
 * word for word in the plan's `results/USER.md`: one entry per message, each about one team's part or about the whole.
 * @module
 */

import { isWithin } from './plan.ts'
import { bound, CUT_NOTICE } from './texts.ts'

/** File under the plan's `results/` that holds the user's words. */
export const USER_FILE = 'USER.md'

/** What an entry is about when it concerns no single team. */
export const WHOLE = 'whole'

const ENTRY = /^- \d\d:\d\d, about "([^"]*)": /

/** What one file of the watched folder holds. */
export type Outside =
  | {
    /** A message for one agent. */
    readonly kind: 'message'
    /** Name or Session id of the agent the message is for. */
    readonly to: string
    readonly text: string
    /** Whether the text is what the user said after seeing the result. */
    readonly verdict: boolean
    /** The team whose part such words are about, or {@link WHOLE}; undefined when the file names neither. */
    readonly about: string | undefined
  }
  | {
    /** What the user asks for. */
    readonly kind: 'words'
    /** The words, unchanged. */
    readonly text: string
    /** Paths of the pictures that come with the words, as the file names them. */
    readonly pictures: readonly string[]
  }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWritten(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** The message for an agent, or the words of the user, that a file holds; undefined when it holds neither. */
function outsideIn(value: unknown): Outside | undefined {
  const { to, text, verdict, about, pictures } = isRecord(value) ? value : {}
  if (!isWritten(text)) return undefined
  if (to === undefined) {
    if (verdict !== undefined || about !== undefined) return undefined
    if (pictures === undefined) return { kind: 'words', text, pictures: [] }
    return Array.isArray(pictures) && pictures.every(isWritten) ? { kind: 'words', text, pictures } : undefined
  }
  if (typeof to !== 'string' || pictures !== undefined) return undefined
  if (verdict !== undefined && typeof verdict !== 'boolean') return undefined
  if (about !== undefined && !isWritten(about)) return undefined
  return { kind: 'message', to, text, verdict: verdict === true, about: about?.trim() }
}

/**
 * Decode the content of a file of the watched folder. A file that names an agent in `to` holds a message for it; a
 * file without `to` holds what the user asks for.
 * @param value - the parsed JSON of the file.
 * @returns the message, or the words of the user.
 * @throws Error naming the fields each of the two holds, when `value` is neither.
 */
export function readOutside(value: unknown): Outside {
  const outside = outsideIn(value)
  if (outside === undefined) {
    throw /* plain-error: caught by the message reader, which moves the file aside with this text. */ new Error('a message file holds { "to": "<agent name or Session id>", "text": "<message>" }, and for what the user said after seeing the result also "verdict": true and, optionally, "about": "<team>" or "whole"; a file with what the user asks for has no "to", "verdict" or "about" and holds { "text": "<the words>" } and, optionally, "pictures": ["<path of a picture>"]')
  }
  return outside
}

/**
 * One entry of {@link USER_FILE}.
 * @param at - when the words arrived; its local hour and minute are written.
 * @param about - id of the team whose part the words are about, or {@link WHOLE}.
 * @param words - the user's words; kept word for word, later lines indented under the first.
 * @returns the entry, ending in a line break.
 */
export function userEntry(at: Date, about: string, words: string): string {
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
  return `- ${time}, about ${JSON.stringify(about)}: ${words.trim().split('\n').join('\n  ')}\n`
}

/**
 * The entries of {@link USER_FILE} that concern one team: those about its part, about the part of a team around it
 * and about the whole.
 * @param text - content of the file.
 * @param team - id of the team.
 * @param maxChars - the most characters returned; the newest entries are kept and the cut is marked. Undefined
 * returns every entry whole.
 * @returns the entries in the order they were written; undefined when none concerns the team.
 */
export function userNotes(text: string, team: string, maxChars: number | undefined): string | undefined {
  const entries: { about: string; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const about = ENTRY.exec(line)?.[1]
    if (about !== undefined) entries.push({ about, lines: [line] })
    else if (line.trim().length > 0) entries.at(-1)?.lines.push(line)
  }
  const own = entries.filter(entry => entry.about === WHOLE || isWithin(team, entry.about)).map(entry => entry.lines.join('\n'))
  const newest = own.at(-1)
  if (newest === undefined) return undefined
  const all = own.join('\n')
  if (maxChars === undefined || all.length <= maxChars) return all
  const marker = CUT_NOTICE.trimStart()
  const kept: string[] = []
  let size = marker.length
  for (const entry of own.toReversed()) {
    size += entry.length + 1
    if (size > maxChars) break
    kept.unshift(entry)
  }
  // Not even the newest entry fits: it is cut itself, after the mark for the entries before it.
  if (kept.length === 0) return bound(own.length === 1 ? newest : `${marker}\n${newest}`, maxChars)
  return [marker, ...kept].join('\n')
}
