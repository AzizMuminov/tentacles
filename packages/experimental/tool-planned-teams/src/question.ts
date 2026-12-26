/**
 * The question asked before a team starts: what is in this folder? The answer decides whether one agent
 * makes the goal or a manager hires for its parts.
 * @module
 */

import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import type { Answer, Part } from './state.ts'
import { FOLDERS_TEXT } from './texts.ts'

/**
 * What stands before everything else in the question. Most of what follows it is an order to somebody who builds: an agent that
 * read the order first took the work for its own, looked for tools and gave an empty answer (14 of 16 times; none with this).
 */
export const OPENING_TEXT = 'You are asked one question, which stands at the end of this message: what is in the folder of one piece of work? You do not do this work, and you look nothing up: others do that. Answer from what stands here. First comes what the user asked for, then the goal, in the words that were written to the one who reaches it.'

/**
 * How large a thing is within the whole decides who makes it. Without these words it was chance whether a building that fills a
 * fifth of the user's picture got a team or one worker (12 of 36 times a team, 35 of 36 with them). They stand only in the
 * question about a folder right under the top, where the whole is what the user asked for: asked about every folder, they
 * divided the far background without an end, since each folder is a whole of its own.
 */
const SIZE_TEXT = 'It counts how much of the whole result a thing makes up. What makes up much of it is a folder, even when it is one thing: its own parts are what is in it. What makes up little of it is a file, even when there are many of it.'

/**
 * What is asked about a goal, after {@link FOLDERS_TEXT}. Three things in it came from answers that went wrong: the whole job
 * was called a file where it ends in one document (4 of 10 times), so it is asked about as the top folder; a quarter of what
 * was named were lists, notes and test pictures, or with a smaller model the scripts and files an order asks to be handed in
 * (28 of 103), so all of these are named as what goes with a thing; and without the last two sentences a research question was
 * divided without an end, because every opened folder named more.
 * @param above - how many goals stand above this one.
 * @returns the question.
 */
export const question = (above: number): string => [
  `It is a tree of work, not of paths on a disk${above === 0 ? ', and the goal is the folder at the top of it.' : '. The goal is one folder or one file in it.'} What is in the goal?`,
  'Name the things in it, each with what it has to be when it is finished, and say for each whether it is a file or a folder itself.',
  ...above === 1 ? [SIZE_TEXT] : [],
  'Putting them together and checking the whole is not one of them; somebody else does that afterwards.',
  'Neither are the files a thing is handed in as, nor the scripts, test pictures, notes and lists that go with it: whoever makes the thing makes them too.',
  above === 0 ? 'Only when the whole job is so small that one worker makes all of it alone, call the goal a file.' : 'If the goal is a file, say so.',
  'Name only what lies directly in it, not what is inside its folders. Name only what is known to be in it now; what the work shows later goes in then.',
].join(' ')

/** Form of the answer. */
export const ANSWER_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  properties: {
    is_file: { type: 'boolean', description: 'Whether the goal itself is a file.' },
    parts: {
      type: 'array',
      description: 'What is in the folder; empty when the goal is a file.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'What it is called, in a few words.' },
          finished: { type: 'string', description: 'What it has to be when it is finished.' },
          kind: { type: 'string', enum: ['file', 'folder'], description: 'Whether it is a file or a folder itself.' },
        },
        required: ['name', 'finished', 'kind'],
        additionalProperties: false,
      },
    },
    together: { type: 'string', description: 'What has to be true of the whole once everything is in, in one sentence; empty when the goal is a file.' },
  },
  required: ['is_file', 'parts', 'together'],
  additionalProperties: false,
}

/** A goal above the one asked about. */
export interface Above {
  readonly goal: string
  /** Names of its parts. */
  readonly parts: readonly string[]
}

/** The goals above one, from the top, each with its parts. */
function aboveText(above: readonly Above[]): string {
  if (above.length === 0) return 'There is no goal above this one.'
  const lines = above.map(({ goal, parts }) => `- ${goal}${parts.length === 0 ? '' : `\n  In it, each with somebody of its own: ${parts.join('; ')}`}`)
  return `The goals above this one, from the top:\n${lines.join('\n')}`
}

/** The planner's examples. */
const measureText = (measure: string): string => `What is a folder and what is a file in this job, by examples:\n\n${measure}\n\nWhat the goals above name beside this one is made by others already: do not name it again.`

/**
 * The question about one goal, as it follows {@link OPENING_TEXT} and the user's words and pictures.
 * @param spec - `pictures`: whether pictures of the user came before it; `above`: the goals above, from the top; `goal`:
 * the goal; `exists`: what has been made so far and by whom, one line each; `measure`: what the planners wrote about what
 * is a folder and what a file in this job, empty when they wrote nothing.
 * @returns the text.
 */
export function questionText(spec: {
  readonly pictures: boolean
  readonly above: readonly Above[]
  readonly goal: string
  readonly exists: string
  readonly measure: string
}): string {
  return [
    `Above are the user's words${spec.pictures ? ' and their pictures' : ''}.`,
    aboveText(spec.above),
    `The goal, in the words that were written to the one who reaches it, not to you:\n\n<goal>\n${spec.goal}\n</goal>`,
    `What exists so far: ${spec.exists}`,
    ...spec.measure.length === 0 ? [] : [measureText(spec.measure)],
    `${FOLDERS_TEXT} ${question(spec.above.length)}`,
  ].join('\n\n')
}

/**
 * Read an answer that has the form of {@link ANSWER_SCHEMA}.
 * @param value - the answer; the subagent runtime has held it against the form.
 * @returns the parts, or an answer without parts for a file; undefined when there is no answer that can be used: none at all,
 * or one that calls the goal a folder and names fewer than two things in it, such as one name for all of a kind.
 */
export function readAnswer(value: unknown): Answer | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { is_file: isFile, parts, together } = value as { is_file: boolean; parts: Part[]; together: string }
  if (isFile) return { parts: [], together: '' }
  const named = new Map<string, Part>()
  for (const part of parts) {
    const name = part.name.trim()
    const key = name.toLowerCase()
    if (name.length > 0 && !named.has(key)) named.set(key, { name, finished: part.finished.trim(), kind: part.kind })
  }
  return named.size < 2 ? undefined : { parts: [...named.values()], together: together.trim() }
}
