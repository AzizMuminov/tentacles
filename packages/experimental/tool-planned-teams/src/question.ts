/**
 * The question asked before a team starts: what would each of several people make? The answer decides whether one agent
 * makes the goal or a manager hires for its parts.
 * @module
 */

import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import type { Answer, Part } from './state.ts'

/**
 * The wording that divided every single house it was asked about into its building parts, 18 of 18, when four wordings
 * were tried on two models. Another wording read "one thing" out of a whole town: change it only with a new comparison.
 */
export const QUESTION = 'If several people made this together, what would each of them make? Name the parts of the thing itself, each with what it has to be when it is finished, and say for each part whether one person makes it or whether it needs several people again. Putting the parts together and checking the whole is not one of them; somebody else does that afterwards. If it is so small that one person makes all of it in one go, say that it is one thing.'

/** Form of the answer. */
export const ANSWER_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  properties: {
    one_thing: { type: 'boolean', description: 'Whether one person makes all of it in one go.' },
    parts: {
      type: 'array',
      description: 'The parts; empty when it is one thing.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'What the part is called, in a few words.' },
          finished: { type: 'string', description: 'What the part has to be when it is finished.' },
          people: { type: 'string', enum: ['one', 'several'], description: 'Whether one person makes it or it needs several people again.' },
        },
        required: ['name', 'finished', 'people'],
        additionalProperties: false,
      },
    },
    together: { type: 'string', description: 'What has to be true of the whole once the parts are in, in one sentence; empty when it is one thing.' },
  },
  required: ['one_thing', 'parts', 'together'],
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
  const lines = above.map(({ goal, parts }) => `- ${goal}${parts.length === 0 ? '' : `\n  Its parts, each with somebody of its own: ${parts.join('; ')}`}`)
  return `The goals above this one, from the top:\n${lines.join('\n')}`
}

/** The planner's examples, and what they decide. */
const measureText = (measure: string): string => `What is worth a team in this job, and what is worth one worker, by examples:\n\n${measure}\n\nGo by these examples. They show how large a thing is on each level, and not everything there is. Think of teams as folders. A file is a piece that the user would notice if it were poor, and one person makes it with everything small that is in it. Whatever is no larger than what the examples give to one worker is a file, and so is anything tiny. What holds several such pieces is a folder and needs several people, however deep it lies. When the goal is a file, it is one thing. When it is a folder, name what lies directly in it, and leave out what is inside that. The pieces of one thing lie in the folder of that thing, not in a folder with the same piece of many things. Name things of one kind one by one; when there are more than about ten, name the folders they fall into, each by its own name. A single part that stands for all of them is no answer. What is tiny and has to be done for each of many, one person does for all. What the goals above name beside this one is made by others already: build on it, and do not name it again.`

/**
 * The question about one goal, as it follows the user's words and pictures.
 * @param spec - `pictures`: whether pictures of the user came before it; `above`: the goals above, from the top; `goal`:
 * the goal; `exists`: what has been made so far and by whom, one line each; `measure`: what the planners wrote about what
 * is worth a team in this job, empty when they wrote nothing.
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
    `The goal: ${spec.goal}`,
    `What exists so far: ${spec.exists}`,
    ...spec.measure.length === 0 ? [] : [measureText(spec.measure)],
    QUESTION,
  ].join('\n\n')
}

/**
 * Read an answer that has the form of {@link ANSWER_SCHEMA}.
 * @param value - the answer; the subagent runtime has held it against the form.
 * @returns the parts, or an answer without parts for one thing; undefined when there is no answer that can be used: none at
 * all, or one that calls the goal several things and names fewer than two of them, such as one name for all of a kind.
 */
export function readAnswer(value: unknown): Answer | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { one_thing: one, parts, together } = value as { one_thing: boolean; parts: Part[]; together: string }
  if (one) return { parts: [], together: '' }
  const named = new Map<string, Part>()
  for (const part of parts) {
    const name = part.name.trim()
    const key = name.toLowerCase()
    if (name.length > 0 && !named.has(key)) named.set(key, { name, finished: part.finished.trim(), people: part.people })
  }
  return named.size < 2 ? undefined : { parts: [...named.values()], together: together.trim() }
}
