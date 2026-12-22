/**
 * What a judge reports about one hand-over: the format of the report, and how a report is read.
 * @module
 */

import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import type { JudgePicture } from './pictures.ts'
import type { TextLimits } from './settings.ts'
import { bound } from './texts.ts'
import type { Finding, Mark, Verdict } from './texts.ts'

/** The words an agent or a judge says in how an expected result stands. */
export const STANDS = ['met', 'not met', 'cannot be judged from here'] as const

/**
 * The mark behind the words an expected result was judged with.
 * @param stands - one of {@link STANDS}.
 * @returns the mark; undefined for anything else.
 */
export function markOf(stands: unknown): Mark | undefined {
  switch (stands) {
    case 'met': return 'reached'
    case 'not met': return 'open'
    case 'cannot be judged from here': return 'unseen'
    default: return undefined
  }
}

/**
 * The report format of a judge: one entry per expected result, in the order given.
 * @param keep - the most pictures a judge may name; undefined leaves the pictures out of the format.
 * @param versioned - whether the hand-over is a version that can take the place of the one before.
 * @returns the format.
 */
export const verdictSchema = (keep: number | undefined, versioned: boolean): ObjectJsonSchema => ({
  type: 'object',
  properties: {
    results: {
      type: 'array',
      description: 'One entry for each expected result, in the order they were given to you.',
      items: {
        type: 'object',
        properties: {
          found: { type: 'string', description: 'What you found for this expected result when you checked it yourself. When it is not met: how far the result is from it.' },
          stands: { type: 'string', enum: [...STANDS], description: 'Whether the one who asked has, with the result as it stands now, what these words want. Words that name a fault are met once the fault is gone. `cannot be judged from here` is for what only shows once other parts are there, or in a place you cannot get to.' },
        },
        required: ['found', 'stands'],
        additionalProperties: false,
      },
    },
    ...versioned
      ? { nearer: { type: 'boolean', description: 'Whether this version should take the place of what is there now, even while something is not met: it is nearer to what was asked for, and nothing that was good before got lost.' } }
      : {},
    fixes: { type: 'array', items: { type: 'string' }, description: 'What the maker should change, most important first, one concrete change per entry. Empty when nothing is open.' },
    evidence: { type: 'string', description: 'What you opened, ran or looked at to judge.' },
    /* jscpd:ignore-start -- tool-hire asks its critics for pictures in the same words; a shared package waits for a third user. */
    ...keep === undefined
      ? {}
      : {
        pictures: {
          type: 'array',
          description: `The pictures you took of the result while judging, and other files you made that show it, at most ${keep} in all: for each its path and, in a few words, what it shows and from where. Leave it out when you made none.`,
          items: {
            type: 'object',
            properties: { path: { type: 'string' }, shows: { type: 'string' } },
            required: ['path', 'shows'],
            additionalProperties: false,
          },
        },
      },
    /* jscpd:ignore-end */
  },
  required: ['results', ...versioned ? ['nearer'] : [], 'fixes', 'evidence'],
  additionalProperties: false,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Decode a judge's structured report.
 * @param value - the report as the judge returned it.
 * @param expected - the expected results the judge was given, in their order.
 * @param limits - the most characters kept of each finding and of the evidence.
 * @param versioned - whether the hand-over is a version that can take the place of the one before.
 * @returns the report, with every picture entry outside the format left out; undefined when the report itself is
 * outside the format.
 */
export function readVerdict(
  value: unknown, expected: readonly string[], limits: Pick<TextLimits, 'findingChars' | 'accountChars'>, versioned: boolean,
): Verdict | undefined {
  if (!isRecord(value)) return undefined
  const { results, fixes, evidence, nearer, pictures } = value
  if (!Array.isArray(results) || results.length !== expected.length) return undefined
  if (!Array.isArray(fixes) || !fixes.every(fix => typeof fix === 'string') || typeof evidence !== 'string') return undefined
  if (versioned && typeof nearer !== 'boolean') return undefined
  const read: Finding[] = []
  for (const [index, text] of expected.entries()) {
    const result: unknown = results[index]
    if (!isRecord(result) || typeof result['found'] !== 'string') return undefined
    const mark = markOf(result['stands'])
    if (mark === undefined) return undefined
    read.push({ expected: text, found: bound(result['found'].trim(), limits.findingChars), mark })
  }
  return {
    results: read,
    fixes: fixes.map(fix => bound(fix.trim(), limits.findingChars)).filter(fix => fix.length > 0),
    evidence: bound(evidence.trim(), limits.accountChars),
    nearer: versioned ? nearer === true : undefined,
    // An entry outside the format is left out: the pictures are an addition to the report, which stands without them.
    pictures: Array.isArray(pictures)
      ? pictures.flatMap((picture): JudgePicture[] => isRecord(picture) && typeof picture['path'] === 'string'
        && typeof picture['shows'] === 'string' && picture['path'].trim().length > 0
        ? [{ path: picture['path'].trim(), shows: bound(picture['shows'].trim().replaceAll(/\s+/g, ' '), limits.findingChars) }]
        : [])
      : [],
  }
}
