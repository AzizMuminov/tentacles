/**
 * Names of hired teams, and which named part of a goal a hire is for.
 * @module
 */

import { ROOT_AGENT_NAME } from '@deepseek-ai/dsh-subagent'

import type { Part } from './state.ts'

/** Name under which messages from outside reach a planner, and who hired the first teams. */
export const PLANNER = 'planner'

/** The most characters the subagent runtime takes for an agent's own name. */
const NAME_CHARS = 32
/** The most words of a goal that become a name. */
const NAME_WORDS = 4
/** The fewest letters that tell a part when its words are written as one. */
const JOINED_CHARS = 6
/** Words a goal can begin with that say nothing about the thing. */
const FILLER = new Set([
  'build', 'make', 'create', 'design', 'write', 'draw', 'model', 'produce', 'prepare', 'develop',
  'a', 'an', 'the', 'its', 'their', 'our', 'and', 'or', 'of', 'for', 'on', 'in', 'at', 'to', 'with', 'by', 'from', 'as',
])

function wordsOf(text: string): string[] {
  return text.normalize('NFKD').replaceAll(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 0)
}

/** What stands before the first colon, full stop or line break: what a goal calls its thing. */
function headOf(goal: string): string {
  return goal.trim().split(/[:.\n]/, 1)[0] ?? ''
}

/** A named part with the words of its name and those of the short names it gives itself. */
interface Named {
  readonly name: string
  readonly words: readonly string[]
  readonly short: readonly (readonly string[])[]
}

/**
 * The parts a goal lists in brackets before its first colon: "Materials [stone, glass]: …" is for all three. Round brackets
 * often only say more about the thing, so one part named in them does not count.
 */
function inBrackets(goal: string, parts: readonly Named[]): string[] {
  const [, bracket = '', list = ''] = /^[^:\n[(]*([[(])([^\])]*)/.exec(goal.trim()) ?? []
  const words = wordsOf(list)
  const listed = parts.filter(part => [part.words, ...part.short].some(name => holds(words, name))).map(part => part.name)
  return bracket === '[' || listed.length > 1 ? listed : []
}

/**
 * The short names a part gives in its own name, in quotes or brackets, as in `Tan siding ("Siding_Tan")`. An underscore or a
 * dot tells them from a word that only says more, as in "Conifers (near)".
 */
function shortNames(name: string): string[][] {
  return [...name.matchAll(/["“`(]([^\s"“”`()]+)["”`)]/g)].map(([, short = '']) => short)
    .filter(short => /[a-z][a-z0-9]*[_.][a-z0-9]/i.test(short)).map(wordsOf)
}

/**
 * The parts that stand in quotes or square brackets in the title of a goal, or whose short name stands anywhere in it:
 * `Folder "Materials: ground" [Grass_Lawn, Soil_Mulch]: …`. The title ends at the first colon, full stop or line break that is
 * not inside quotes or brackets.
 */
function inTitle(goal: string, parts: readonly Named[]): string[] {
  const [title = ''] = /^(?:"[^"\n]*"|\[[^\]\n]*\]|\([^)\n]*\)|\.(?!\s|$)|[^".:\n[(])*/.exec(goal.trim()) ?? []
  const marked = [...title.matchAll(/"[^"\n]*"|\[[^\]\n]*\]/g)].map(([text]) => wordsOf(text))
  const words = wordsOf(title)
  return parts.filter(part => marked.some(text => holds(text, part.words)) || part.short.some(name => holds(words, name)))
    .map(part => part.name)
}

function withoutFiller(words: readonly string[]): readonly string[] {
  const first = words.findIndex(word => !FILLER.has(word))
  return first < 0 ? [] : words.slice(first)
}

function begins(words: readonly string[], start: readonly string[]): boolean {
  return start.length > 0 && start.every((word, index) => words[index] === word)
}

function holds(words: readonly string[], inner: readonly string[]): boolean {
  return words.some((_, index) => begins(words.slice(index), inner))
}

/** The words of a text that say what it is about, each in one form for one thing and for several. */
function telling(text: string): Set<string> {
  return new Set(wordsOf(text).filter(word => !FILLER.has(word)).map(word => word.length > 3 ? word.replace(/e?s?$/, '') : word))
}

/**
 * Which of the named parts a hire is for: the part its goal begins with and those it lists in brackets, or else every part
 * named before the first colon, full stop or line break, or else those in quotes or square brackets in its title and those
 * whose short name stands in it, or the one part whose words stand before that first mark written as one. A goal in
 * other words is for the part that shares the most words with what stands there without the hirer's own name, then with the
 * first sentence; the first sentence alone counts when nothing but the hirer's own name stands there.
 * @param goal - the goal of the hire.
 * @param parts - the parts the hirer's goal is made of.
 * @param hirer - the hirer's own name; hirers begin goals with it.
 * @returns the names of the parts; none when the goal is about none of them.
 */
export function partsMeant(goal: string, parts: readonly Part[], hirer: string): string[] {
  const words = withoutFiller(wordsOf(goal))
  const own = parts.map(part => ({ name: part.name, words: withoutFiller(wordsOf(part.name)), short: shortNames(part.name) }))
  const first = own.filter(part => begins(words, part.words)).sort((a, b) => b.words.length - a.words.length).at(0)
  if (first !== undefined) return [...new Set([first.name, ...inBrackets(goal, own)])]
  const head = wordsOf(headOf(goal))
  const named = own.filter(part => holds(head, part.words)).map(part => part.name)
  if (named.length > 0) return named
  const titled = inTitle(goal, own)
  if (titled.length > 0) return titled
  // "Midground" is the part "Mid-ground blocks", written as one word.
  const joined = withoutFiller(head).join('')
  const joinedParts = own.filter(part => joined.length >= JOINED_CHARS && part.words.join('').startsWith(joined))
  if (joinedParts.length === 1) return joinedParts.map(part => part.name)
  const hirerWords = telling(hirer)
  const title = [...telling(headOf(goal))].filter(word => !hirerWords.has(word))
  const opening = [...telling(goal.trim().split(/\.\s|\n/, 1)[0] ?? '')]
  const near = parts.map((part) => {
    const partWords = telling(part.name)
    const sharedWith = (others: readonly string[]): number => others.filter(word => partWords.has(word)).length
    return { name: part.name, size: partWords.size, ofTitle: sharedWith(title), ofOpening: sharedWith(opening) }
  })
    .filter(({ size, ofTitle, ofOpening }) => title.length > 0 ? ofTitle > 0 : ofOpening >= Math.min(size, 2) && ofOpening > 0)
    .sort((a, b) => b.ofTitle - a.ofTitle || b.ofOpening - a.ofOpening)
  return near.filter(({ ofTitle, ofOpening }) => ofTitle === near[0]?.ofTitle && ofOpening === near[0].ofOpening).map(({ name }) => name)
}

/**
 * A name for a team, made from its goal: lower-case letters, digits and hyphens, starting with a letter.
 * @param goal - the goal, or the name of the part it is for.
 * @param taken - the names its hirer has given already.
 * @returns the name, with a number behind it when it was given before.
 */
export function nameFrom(goal: string, taken: ReadonlySet<string>): string {
  const kept = wordsOf(headOf(goal)).filter(word => !FILLER.has(word)).slice(0, NAME_WORDS)
  while (kept.length > 1 && kept.join('-').length > NAME_CHARS) kept.pop()
  const plain = kept.join('-').replace(/^(?=\d)/, 'no-').slice(0, NAME_CHARS) || 'team'
  const free = (name: string): boolean => !taken.has(name) && name !== ROOT_AGENT_NAME && name !== PLANNER
  if (free(plain)) return plain
  for (let number = 2; ; number += 1) {
    const ending = `-${number}`
    const name = `${plain.slice(0, NAME_CHARS - ending.length)}${ending}`
    if (free(name)) return name
  }
}
