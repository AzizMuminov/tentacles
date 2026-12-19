/**
 * What the user said after seeing the result, kept word for word in the plan's `results/USER.md`: one entry per
 * message, each about one team's part or about the whole.
 * @module
 */

import { bound, CUT_NOTICE } from './texts.ts'

/** File under the plan's `results/` that holds the user's words. */
export const USER_FILE = 'USER.md'

/** What an entry is about when it concerns no single team. */
export const WHOLE = 'whole'

const ENTRY = /^- \d\d:\d\d, about "([^"]*)": /

/** A message from outside the run, as one file of the watched folder holds it. */
export interface OutsideMessage {
  /** Name or Session id of the agent the message is for. */
  readonly to: string
  readonly text: string
  /** Whether the text is what the user said after seeing the result. */
  readonly verdict: boolean
  /** The team whose part such words are about, or {@link WHOLE}; undefined when the file names neither. */
  readonly about: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Decode the content of a message file.
 * @param value - the parsed JSON of the file.
 * @returns the message.
 * @throws Error naming the fields a message file holds, when `value` is not such a message.
 */
export function readOutsideMessage(value: unknown): OutsideMessage {
  const { to, text, verdict, about } = isRecord(value) ? value : {}
  if (
    typeof to !== 'string' || typeof text !== 'string' || text.trim().length === 0
    || (verdict !== undefined && typeof verdict !== 'boolean')
    || (about !== undefined && (typeof about !== 'string' || about.trim().length === 0))
  ) {
    throw /* plain-error: caught by the message reader, which moves the file aside with this text. */ new Error('a message file holds { "to": "<agent name or Session id>", "text": "<message>" }, and for what the user said after seeing the result also "verdict": true and, optionally, "about": "<team>" or "whole"')
  }
  return { to, text, verdict: verdict === true, about: about?.trim() }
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
 * The entries of {@link USER_FILE} that concern one team: those about its part and those about the whole.
 * @param text - content of the file.
 * @param team - id of the team.
 * @param maxChars - the most characters returned; the newest entries are kept and the cut is marked.
 * @returns the entries in the order they were written; undefined when none concerns the team.
 */
export function userNotes(text: string, team: string, maxChars: number): string | undefined {
  const entries: { about: string; lines: string[] }[] = []
  for (const line of text.split('\n')) {
    const about = ENTRY.exec(line)?.[1]
    if (about !== undefined) entries.push({ about, lines: [line] })
    else if (line.trim().length > 0) entries.at(-1)?.lines.push(line)
  }
  const own = entries.filter(entry => entry.about === team || entry.about === WHOLE).map(entry => entry.lines.join('\n'))
  const newest = own.at(-1)
  if (newest === undefined) return undefined
  const marker = CUT_NOTICE.trimStart()
  const kept: string[] = []
  let size = 0
  for (const entry of own.toReversed()) {
    const left = own.length - kept.length - 1
    if (size + entry.length + 1 + (left > 0 ? marker.length + 1 : 0) > maxChars) break
    kept.unshift(entry)
    size += entry.length + 1
  }
  if (kept.length === own.length) return kept.join('\n')
  // Not even the newest entry fits: it is cut itself, after the mark for the entries before it.
  if (kept.length === 0) return bound(own.length === 1 ? newest : `${marker}\n${newest}`, maxChars)
  return [marker, ...kept].join('\n')
}
