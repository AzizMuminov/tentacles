/**
 * Requests: what is asked for while a plan is worked on, by the user, by an agent or by the program itself.
 *
 * Each request has a folder of its own in the plan folder, `requests/<NNNN>/`. `REQUEST.md` holds it as it came in,
 * front matter and then the words unchanged, and is not written again. `STANDING.json` holds what has become of it
 * and is replaced as a whole each time that changes. The pictures that came with it lie beside the two.
 *
 * What the user writes is also split into sentences, each named by its place in the request, counted from 1. A
 * standing says by these places which sentences hold for all work, which nobody works on and which newer words
 * replaced. The sentences are kept in `REQUEST.md`, so that a place names the same words also after a change of
 * {@link sentences}.
 * @module
 */

import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { assertNever } from '@deepseek-ai/dsh-util-values'

import { createLanes } from './lanes.ts'
import { clock } from './parts.ts'
import { isWithin } from './plan.ts'
import { ifThere } from './versions.ts'

/** File in a request's folder that holds the request as it came in. */
export const REQUEST_FILE = 'REQUEST.md'

/** File in a request's folder that holds what has become of it. */
const STANDING_FILE = 'STANDING.json'

/** Folder of the requests inside the plan folder. */
const REQUESTS_FOLDER = 'requests'

/** One sentence the user wrote, with where it stands. */
export interface Said {
  /** Number of the request the sentence is from. */
  readonly request: number
  /** Which sentence of that request it is, counted from 1. */
  readonly place: number
  readonly text: string
}

const REQUEST_FROM = ['user', 'agent', 'program'] as const

/** Who asked for something: the user, an agent, or the program itself. */
export type RequestFrom = typeof REQUEST_FROM[number]

/** Something asked for while the plan is worked on. */
export interface WorkRequest {
  /** Its place in the order in which requests came in, counted from 1. */
  readonly number: number
  /** When it came in, ISO 8601. */
  readonly at: string
  readonly from: RequestFrom
  /** Name of the agent that asked; undefined unless `from` is `agent`. */
  readonly by: string | undefined
  /** Number of the post it came from; undefined unless an agent's post opened it. */
  readonly post: number | undefined
  /** Request of the user it belongs to: its own number for one of the user, 0 for the first task. */
  readonly line: number
  /** Whether the user asked for a team in so many words (`/new-team`). */
  readonly team: boolean
  /** Id of the team it was opened for, when whoever opened it knew. */
  readonly about: string | undefined
  /** Ids of the teams whose newest versions it brings in; empty unless `from` is `program`. */
  readonly bring: readonly string[]
  /** The words, unchanged. */
  readonly text: string
  /** What has to be there for it to be done, when whoever opened it said that besides the words; else empty. */
  readonly expected: readonly string[]
  /** The sentences of `text` for one of the user; the user's sentences it carries on for one of the program; else empty. */
  readonly said: readonly Said[]
  /** Paths of the pictures that came with it, from the run folder. */
  readonly pictures: readonly string[]
}

const REQUEST_STATES = ['looking', 'at-work', 'given-on', 'answered', 'done', 'stopped', 'back'] as const

/**
 * What has become of a request:
 * - `looking`: nobody has said yet how the words are taken.
 * - `at-work`: somebody works on it.
 * - `given-on`: somebody already at work takes it along.
 * - `answered`: it only asked something, or said what holds from now on.
 * - `done`: what it asked for is made.
 * - `stopped`: the user ended it.
 * - `back`: it could not be reached and waits for whoever asked.
 */
export type RequestState = typeof REQUEST_STATES[number]

/**
 * Whether somebody works on a request in this state, or is about to.
 * @param state - where the request stands.
 * @returns false once it is answered, done, stopped or has come back.
 */
export function isOpenState(state: RequestState): boolean {
  return state === 'looking' || state === 'at-work' || state === 'given-on'
}

/**
 * Where a request stands, as it reads after `request 3 is`.
 * @param standing - the standing.
 * @returns the words.
 */
export function standingText(standing: Pick<RequestStanding, 'state' | 'with'>): string {
  const { state } = standing
  switch (state) {
    case 'looking': return 'being looked into'
    case 'at-work': return 'being worked on'
    case 'given-on': return `taken along by ${JSON.stringify(standing.with)}`
    case 'answered': return 'answered'
    case 'done': return 'done'
    case 'stopped': return 'stopped'
    case 'back': return 'back with the user, because it could not be done'
    /* v8 ignore next -- closed RequestState union exhaustiveness guard */
    default: return assertNever(state, 'RequestState')
  }
}

/** Where a request stands, and what came of each of its sentences. */
export interface RequestStanding {
  readonly state: RequestState
  /** Id of the team it is about, once that is known. */
  readonly thing: string | undefined
  /** Folder its manager works in, from the run folder; undefined while none is named, and for a thing without a part. */
  readonly folder: string | undefined
  /** What its manager told whoever asked: how the words were taken, or the answer. */
  readonly answer: string | undefined
  /** What was handed over for it, in the words of whoever did; undefined until it is done. */
  readonly made: string | undefined
  /** Why one agent makes it although the user asked for a team; undefined when a team does, or none was asked for. */
  readonly alone: string | undefined
  /** Name of the agent that takes it along; undefined unless `given-on`. */
  readonly with: string | undefined
  /** Why it stopped or came back; while it is worked on, what judges in a row did not find met. Undefined for a stop by the user. */
  readonly reason: string | undefined
  /** How many managers it has had. */
  readonly managers: number
  /** Places of sentences that hold for all work from now on. */
  readonly rules: readonly number[]
  /** Sentences nobody works on, with why. */
  readonly left: readonly { readonly place: number; readonly why: string }[]
  /** Sentences that newer words replaced, with the number of the request that did. */
  readonly gone: readonly { readonly place: number; readonly by: number }[]
}

/** The standing of a request nobody has looked at yet. */
export const FRESH_STANDING: RequestStanding = {
  state: 'looking',
  thing: undefined,
  folder: undefined,
  answer: undefined,
  made: undefined,
  alone: undefined,
  with: undefined,
  reason: undefined,
  managers: 0,
  rules: [],
  left: [],
  gone: [],
}

/** A request with where it stands. */
export interface StoredRequest {
  readonly request: WorkRequest
  readonly standing: RequestStanding
}

/** A request before it has a number. */
export type RequestDraft = Omit<WorkRequest, 'number' | 'said' | 'pictures' | 'line' | 'expected'> & {
  /** Left out for a request whose words alone say what has to be there. */
  readonly expected?: readonly string[] | undefined
  /** Undefined stands for the number the request gets. */
  readonly line: number | undefined
  /** Undefined stands for the sentences of `text` when `from` is `user`, and for none otherwise. */
  readonly said: readonly Said[] | undefined
}

/** A plan folder: where it is, and how its path is written in what agents and the user read. */
export interface PlanFolder {
  /** Absolute path of the folder. */
  readonly dir: string
  /** The path as it is shown, such as `plan`. */
  readonly shown: string
}

/**
 * The name of a sentence the user wrote.
 * @param said - the sentence, or its request and place alone.
 * @returns `<request>.<place>`, such as `7.2`.
 */
export function saidKey(said: { readonly request: number; readonly place: number }): string {
  return `${said.request}.${said.place}`
}

/**
 * List markers at the start of a line. A bullet with nothing after it is one too; a number with nothing after it is
 * not, because it can be the whole of what the line says.
 */
const LIST_MARKERS = /^(?:[-*+•⁃◦‣·–—](?:\s+|$)|\d{1,3}[.)]\s+)+/u

const END_MARKS = '.!?…'
const CLOSING = '"\'”’»)]}'

/** Short forms whose point ends no sentence, without that point. Forms of single letters (`e.g.`) need no entry. */
const SHORT_FORMS: ReadonlySet<string> = new Set([
  'abb', 'al', 'approx', 'bzgl', 'bzw', 'ca', 'cf', 'chap', 'cor', 'def', 'dr', 'eg', 'eq', 'eqs', 'etc', 'evtl', 'excl', 'fig', 'figs',
  'ggf', 'ie', 'incl', 'inkl', 'lem', 'max', 'min', 'mio', 'mr', 'mrd', 'mrs', 'ms', 'no', 'nos', 'nr', 'pp', 'prof', 'refs', 'resp', 'sec',
  'st', 'thm', 'usw', 'vgl', 'vol', 'vs',
])

/** Short forms that are words too: their point ends no sentence when a number follows (`Tab. 3`). */
const NUMBERED_FORMS: ReadonlySet<string> = new Set(['app', 'art', 'ch', 'prop', 'ref', 'tab'])

/** A single letter, or single letters with points between them. */
const SINGLE_LETTERS = /^\p{L}(?:\.\p{L})*$/u

/** One or two digits behind a German article or preposition: with a point they are the day of a date (`am 3. Mai`). */
const DAY = /(?:^|\s)(?:am|ab|beim|bis|das|dem|den|der|des|die|im|seit|vom|zum|zur)\s+\d{1,2}$/iu

/** A line that opens or closes a block of code, output or other material. */
const FENCE = /^\s*(?:`{3,}|~{3,})/u

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

/** Whether a sentence ends with a run of characters that stands between white space, with `before` and `after` around it. */
function endsSentence(run: string, before: string, after: string): boolean {
  let end = run.length
  while (end > 0 && CLOSING.includes(run.charAt(end - 1))) end -= 1
  const mark = run.slice(0, end).at(-1)
  if (mark === undefined || !END_MARKS.includes(mark)) return false
  if (mark !== '.') return true
  const form = run.slice(0, end - 1).replace(/^.*[^\p{L}\p{N}.'’]/su, '')
  const isShort = SHORT_FORMS.has(form.toLowerCase()) || (NUMBERED_FORMS.has(form.toLowerCase()) && /^\s+\d/u.test(after))
  return !isShort && !SINGLE_LETTERS.test(form) && !DAY.test(`${before}${form}`)
}

/** A sentence, and where it begins in the text it is from. */
interface Found {
  readonly start: number
  readonly text: string
}

/**
 * The sentences of one line that has a letter or a digit. A piece without either is no sentence of its own: it stays
 * with the one before it, or with what follows when it opens the line.
 */
function lineSentences(line: string): Found[] {
  const ends: number[] = []
  let worded = false
  for (const { 0: run, index } of line.matchAll(/\S+/gu)) {
    const end = index + run.length
    worded ||= LETTER_OR_DIGIT.test(run)
    if (end < line.length && !endsSentence(run, line.slice(0, index), line.slice(end))) continue
    if (worded) ends.push(end)
    else if (ends.length > 0) ends[ends.length - 1] = end
    worded = false
  }
  return ends.map((end, index) => {
    const text = line.slice(ends[index - 1] ?? 0, end).trim()
    return { start: end - text.length, text }
  })
}

/** The most lines in a row without an end mark or a list marker that are a sentence each: more of them were pasted in. */
const MOST_BARE_LINES = 8

/** The most sentences a request is split into: a longer text is split into its paragraphs, and one with more of those is one. */
const MOST_SENTENCES = 40

/** The paragraphs of a text, each as it stands there; the whole text as one when there are too many of them. */
function findParagraphs(text: string): Found[] {
  const found: Found[] = []
  let start = 0
  for (const part of text.split(/(\n[^\S\n]*\n\s*)/u)) {
    const words = part.trim()
    if (LETTER_OR_DIGIT.test(words)) found.push({ start: start + part.indexOf(words), text: words })
    start += part.length
  }
  return found.length > MOST_SENTENCES ? [{ start: text.indexOf(text.trim()), text: text.trim() }] : found
}

/** The sentences of a text in their order, or its paragraphs when it has too many. */
function findSentences(text: string): Found[] {
  const lines = [...text.matchAll(/[^\n\r\u2028\u2029]+/gu)].map(({ 0: line, index }) => {
    const shown = line.trim()
    const words = shown.replace(LIST_MARKERS, '')
    const [run = ''] = /\S+$/u.exec(shown) ?? []
    const isBare = words === shown && !FENCE.test(line) && !endsSentence(run, shown.slice(0, shown.length - run.length), '')
    const end = index + line.trimEnd().length
    return { line, words, isBare, start: end - words.length, end }
  })
  const isPasted = lines.map(({ isBare }, at) => {
    if (!isBare) return false
    const before = lines.slice(0, at).findLastIndex(line => !line.isBare)
    const after = lines.findIndex((line, place) => place > at && !line.isBare)
    return (after < 0 ? lines.length : after) - before - 1 > MOST_BARE_LINES
  })
  const found: Found[] = []
  let isMaterial = false
  for (const [at, { line, words, start, end }] of lines.entries()) {
    if (FENCE.test(line)) {
      isMaterial = !isMaterial
      continue
    }
    if (isMaterial || !LETTER_OR_DIGIT.test(words)) continue
    const last = found.at(-1)
    if (isPasted[at] === true && last !== undefined) found[found.length - 1] = { start: last.start, text: text.slice(last.start, end) }
    else found.push(...lineSentences(words).map(one => ({ start: start + one.start, text: one.text })))
  }
  return found.length > MOST_SENTENCES ? findParagraphs(text) : found
}

/**
 * Split what the user wrote into sentences. One ends at a line break, and after `.`, `!`, `?` or `…` followed by
 * white space, with the closing quotes and brackets behind the mark. A point after a common short form (`approx.`),
 * a single letter (`e.g.`, `J.`) or the day of a date in German (`am 3. Mai`) ends none. A line without an end mark is
 * one sentence. A line without a letter or a digit is none, and so is what stands between two lines of code fences:
 * it is material that a sentence speaks of. More than {@link MOST_BARE_LINES} lines in a row without an end mark or a
 * list marker, such as a log, belong to the sentence before them. A text of more than {@link MOST_SENTENCES} sentences is split into its
 * paragraphs instead, and one of more paragraphs than that is one piece.
 * @param text - the words of the user.
 * @returns the sentences in their order, each a piece of `text` as it stands there; none for a text that is only
 * material.
 */
export function sentences(text: string): string[] {
  return findSentences(text).map(found => found.text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Whether an error of the file system has a code, such as `ENOENT`.
 * @param error - what was thrown.
 * @param code - the code.
 * @returns true when it has.
 */
export function hasCode(error: unknown, code: string): boolean {
  return isRecord(error) && error['code'] === code
}

/** The first line of what a failure says. */
function messageOf(error: unknown): string {
  return String(error).replace(/\n.*$/su, '')
}

/**
 * The folder of a request.
 * @param number - number of the request.
 * @returns its path inside the plan folder, such as `requests/0007`.
 */
export function requestFolder(number: number): string {
  return `${REQUESTS_FOLDER}/${String(number).padStart(4, '0')}`
}

/** The name of a request's folder: its number with four digits, or with as many as it has. */
const FOLDER_NAME = /^(?:\d{4}|[1-9]\d{4,})$/

/**
 * The numbers of the requests that have a folder among the entries of the requests folder, in rising order. A name of
 * so many digits that no next number can be told from it is not the folder of a request.
 */
function numbersOf(entries: readonly string[]): number[] {
  return entries.filter(entry => FOLDER_NAME.test(entry)).map(Number).filter(Number.isSafeInteger).sort((a, b) => a - b)
}

/**
 * The number of the newest request that has a folder.
 * @param dir - absolute path of the plan folder.
 * @returns the number; 0 when there is none.
 */
export async function newestRequest(dir: string): Promise<number> {
  return numbersOf(await ifThere(readdir(join(dir, REQUESTS_FOLDER))) ?? []).at(-1) ?? 0
}

/** Make the folder of a new request. Of two calls at the same time only one can make a folder, so each gets its own number. */
async function takeNumber(dir: string): Promise<number> {
  await mkdir(join(dir, REQUESTS_FOLDER), { recursive: true })
  for (let number = await newestRequest(dir) + 1; ; number += 1) {
    try {
      await mkdir(join(dir, requestFolder(number)))
      return number
    } catch (error: unknown) {
      if (!hasCode(error, 'EEXIST')) throw error
    }
  }
}

/** Replace a file as a whole: whoever reads it meets the old or the new content, never a part. */
async function replaceFile(path: string, text: string): Promise<void> {
  await writeFile(`${path}.tmp`, text)
  await rename(`${path}.tmp`, path)
}

/** Whether a path leads to a file; false also for one that does not exist. */
async function isFile(path: string): Promise<boolean> {
  return stat(path).then(found => found.isFile(), () => false)
}

/**
 * The name under which each of some files is copied beside a request: its own file name, with a number before it
 * where that name is taken. Names that differ only in letter case, or in how an accent is encoded, are one name on
 * some volumes, so they count as one everywhere. `straße` and `STRASSE` differ only in letter case too, which
 * lower case alone does not show.
 */
function namedCopies(paths: readonly string[]): { readonly path: string; readonly name: string }[] {
  const same = (name: string): string => name.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC')
  const taken = new Set([REQUEST_FILE, STANDING_FILE].flatMap(file => [same(file), same(`${file}.tmp`)]))
  return paths.map((path) => {
    const own = basename(path)
    let name = own
    for (let count = 2; taken.has(same(name)); count += 1) name = `${count}-${own}`
    taken.add(same(name))
    return { path, name }
  })
}

/** Fail when a file that came with words is not there, naming every such file. */
async function needFiles(paths: readonly string[], what: string): Promise<void> {
  const absent = (await Promise.all(paths.map(async path => await isFile(path) ? [] : [JSON.stringify(path)]))).flat()
  if (absent.length === 0) return
  throw /* plain-error: the caller gives this text back to whoever asked. */ new Error(`${what}, because there is no file at ${absent.join(', ')}: name pictures that exist, each with its whole path, and ask again`)
}

/** Copy files into a folder, one after another, so that after a failure no other copy is still being made in it. */
async function copyFiles(folder: string, files: readonly string[]): Promise<string[]> {
  const copies = namedCopies(files)
  for (const { path, name } of copies) await copyFile(path, join(folder, name))
  return copies.map(({ name }) => name)
}

/**
 * Copy files into a new folder of the plan folder.
 * @param plan - the plan folder.
 * @param name - path of the new folder in it, to which a number is added when it is taken.
 * @param files - absolute paths of the files.
 * @param lost - what a failure means for whoever brought the files, as the beginning of its text.
 * @returns the paths of the copies, from the run folder; none when there are no files.
 * @throws Error naming every file that does not exist or is no file, and what the file system throws.
 */
export async function storeFiles(plan: PlanFolder, name: string, files: readonly string[], lost: string): Promise<string[]> {
  if (files.length === 0) return []
  await needFiles(files, lost)
  await mkdir(dirname(join(plan.dir, name)), { recursive: true })
  for (let count = 1; ; count += 1) {
    const folder = count === 1 ? name : `${name}-${count}`
    try {
      await mkdir(join(plan.dir, folder))
    } catch (error: unknown) {
      if (!hasCode(error, 'EEXIST')) throw error
      continue
    }
    return (await copyFiles(join(plan.dir, folder), files)).map(file => `${plan.shown}/${folder}/${file}`)
  }
}

/**
 * Keep a new request: give it the next number, make its folder, copy the pictures into it and write
 * {@link REQUEST_FILE} last, so that a folder with that file holds a whole request. No {@link STANDING_FILE} is
 * written; until {@link saveStanding} writes one, the request reads as one nobody has looked at. Calls may run at the
 * same time, and each gets a number of its own.
 * @param plan - the plan folder.
 * @param draft - the request without its number.
 * @param pictures - absolute paths of the files that came with it. Each is copied under its own file name, with a
 * number before it when another file of the request has that name.
 * @returns the request as it was kept.
 * @throws Error naming every picture that does not exist or is no file, and what the file system throws. No folder of
 * the request is left then.
 */
export async function storeRequest(plan: PlanFolder, draft: RequestDraft, pictures: readonly string[]): Promise<WorkRequest> {
  await needFiles(pictures, 'the request was not kept')
  const number = await takeNumber(plan.dir)
  const folder = join(plan.dir, requestFolder(number))
  try {
    const copies = await copyFiles(folder, pictures)
    const { from } = draft
    // A file cannot hold half of a surrogate pair: the request given back has the words that the file has.
    const text = draft.text.toWellFormed()
    const own = from === 'user' ? sentences(text) : []
    const fields: Omit<WorkRequest, 'text'> = {
      number,
      at: draft.at,
      from,
      by: draft.by,
      post: draft.post,
      line: draft.line ?? number,
      team: draft.team,
      about: draft.about,
      bring: draft.bring,
      expected: draft.expected ?? [],
      said: draft.said ?? own.map((sentence, index) => ({ request: number, place: index + 1, text: sentence })),
      pictures: copies.map(name => `${plan.shown}/${requestFolder(number)}/${name}`),
    }
    await replaceFile(join(folder, REQUEST_FILE), `---\n${stringifyYaml(fields, { lineWidth: 0, aliasDuplicateObjects: false })}---\n${text}`)
    return { ...fields, text }
  } catch (error: unknown) {
    await rm(folder, { recursive: true, force: true })
    throw error
  }
}

/** Saves of standings that have not ended, in one lane for each file. */
const saves = createLanes()

/**
 * Keep what has become of a request, in place of what was kept before. Whoever reads the file meets the old or the
 * new standing, never a part. Saves of one request are made in the order of the calls, so the last call is what stays.
 * @param dir - absolute path of the plan folder.
 * @param number - number of a request that has been stored.
 * @param standing - what has become of it.
 */
export async function saveStanding(dir: string, number: number, standing: RequestStanding): Promise<void> {
  const path = join(dir, requestFolder(number), STANDING_FILE)
  const text = `${JSON.stringify(standing, undefined, 2)}\n`
  await saves.run(path, () => replaceFile(path, text))
}

/** The test each field of a stored record must pass. */
type Checks<T> = { readonly [K in keyof T]-?: (value: unknown) => boolean }

/** The names of the fields of a stored record that do not pass their tests. */
function unusable(data: unknown, checks: Checks<Record<string, unknown>>): string[] {
  const fields: Record<string, unknown> = isRecord(data) ? data : {}
  return Object.entries(checks).filter(([name, passes]) => !passes(fields[name])).map(([name]) => name)
}

function fits<T>(data: unknown, checks: Checks<T>): data is T {
  return unusable(data, checks).length === 0
}

const isText = (value: unknown): boolean => typeof value === 'string'
const isTextOrAbsent = (value: unknown): boolean => value === undefined || isText(value)
const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && Number(value) >= 0
const isListOf = (passes: (value: unknown) => boolean) => (value: unknown): boolean => Array.isArray(value) && value.every(passes)

const SAID_CHECKS: Checks<Said> = { request: isCount, place: isCount, text: isText }

const REQUEST_CHECKS: Checks<Omit<WorkRequest, 'text'>> = {
  number: isCount,
  at: value => typeof value === 'string' && !Number.isNaN(Date.parse(value)),
  from: value => REQUEST_FROM.some(from => from === value),
  by: isTextOrAbsent,
  post: value => value === undefined || isCount(value),
  line: isCount,
  team: value => typeof value === 'boolean',
  about: isTextOrAbsent,
  bring: isListOf(isText),
  expected: isListOf(isText),
  said: isListOf(value => fits(value, SAID_CHECKS)),
  pictures: isListOf(isText),
}

const LEFT_CHECKS: Checks<RequestStanding['left'][number]> = { place: isCount, why: isText }
const GONE_CHECKS: Checks<RequestStanding['gone'][number]> = { place: isCount, by: isCount }

const STANDING_CHECKS: Checks<RequestStanding> = {
  state: value => REQUEST_STATES.some(state => state === value),
  thing: isTextOrAbsent,
  folder: isTextOrAbsent,
  answer: isTextOrAbsent,
  made: isTextOrAbsent,
  alone: isTextOrAbsent,
  with: isTextOrAbsent,
  reason: isTextOrAbsent,
  managers: isCount,
  rules: isListOf(isCount),
  left: isListOf(value => fits(value, LEFT_CHECKS)),
  gone: isListOf(value => fits(value, GONE_CHECKS)),
}

/** Read the content of a {@link REQUEST_FILE}; a string says what is wrong, to be read after the name of the file. */
function decodeRequest(raw: string, number: number): WorkRequest | string {
  const end = raw.indexOf('\n---\n', 3)
  if (!raw.startsWith('---\n') || end < 0) return 'does not begin with front matter between two `---` lines'
  let data: unknown
  try {
    data = parseYaml(raw.slice(4, end))
  } catch (error: unknown) {
    return `has front matter that is not valid YAML (${messageOf(error)})`
  }
  if (!fits(data, REQUEST_CHECKS)) return `has front matter in which these fields are missing or cannot be used: ${unusable(data, REQUEST_CHECKS).join(', ')}`
  if (data.number !== number) return `says \`number: ${data.number}\`, which is not the number of its folder`
  return { ...data, text: raw.slice(end + '\n---\n'.length) }
}

/** Read the content of a {@link STANDING_FILE}; a string says what is wrong, to be read after the name of the file. */
function decodeStanding(raw: string): RequestStanding | string {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error: unknown) {
    return `is not valid JSON (${messageOf(error)})`
  }
  return fits(data, STANDING_CHECKS) ? data : `has fields that are missing or cannot be used: ${unusable(data, STANDING_CHECKS).join(', ')}`
}

/**
 * Read every request of a plan folder back, as is done when a run starts. A request that is being stored meanwhile
 * can be found without its {@link REQUEST_FILE}.
 * @param plan - the plan folder.
 * @returns the requests in the order of their numbers, none for a plan folder without requests, and one sentence for
 * each folder or file that cannot be used, which names it. A request whose {@link REQUEST_FILE} is missing or cannot
 * be used is left out. One whose standing cannot be used is kept with {@link FRESH_STANDING}, as is one that has none
 * yet.
 */
export async function readRequests(plan: PlanFolder): Promise<{ readonly requests: StoredRequest[]; readonly problems: string[] }> {
  const requests: StoredRequest[] = []
  const problems: string[] = []
  const entries = await readdir(join(plan.dir, REQUESTS_FOLDER)).catch((error: unknown) => {
    if (!hasCode(error, 'ENOENT')) problems.push(`${plan.shown}/${REQUESTS_FOLDER} could not be read (${messageOf(error)}), so no request is known.`)
    return []
  })
  for (const number of numbersOf(entries)) {
    const folder = requestFolder(number)
    const request = await readFile(join(plan.dir, folder, REQUEST_FILE), 'utf8').then(
      raw => decodeRequest(raw, number),
      (error: unknown) => hasCode(error, 'ENOENT') ? 'is missing' : `could not be read (${messageOf(error)})`,
    )
    if (typeof request === 'string') {
      problems.push(`${plan.shown}/${folder} was left out: its ${REQUEST_FILE} ${request}. Mend the file or take the folder away; it is read again at the next start.`)
      continue
    }
    const standing = await readFile(join(plan.dir, folder, STANDING_FILE), 'utf8').then(
      decodeStanding,
      (error: unknown) => hasCode(error, 'ENOENT') ? FRESH_STANDING : `could not be read (${messageOf(error)})`,
    )
    if (typeof standing !== 'string') {
      requests.push({ request, standing })
      continue
    }
    problems.push(`${plan.shown}/${folder}/${STANDING_FILE} ${standing}. Request ${number} is taken as one that nobody has looked at yet; mend the file before the next start to go on from where it stood.`)
    requests.push({ request, standing: FRESH_STANDING })
  }
  return { requests, problems }
}

/**
 * What one line of the user asks the program for: something in plain words (`team`: whether the user asked for a team
 * in so many words), to stop or to accept a team, an agent or a request (`what`: as the user named it), or to take an
 * answer to a post (`post`: its number).
 */
export type UserLine =
  | { readonly kind: 'request'; readonly team: boolean; readonly text: string }
  | { readonly kind: 'stop'; readonly what: string }
  | { readonly kind: 'accept'; readonly what: string }
  | { readonly kind: 'answer'; readonly post: number; readonly text: string }

/** A command of the user. */
interface Command {
  /** What the user is told when the command stands without what it needs. */
  readonly usage: string
  /** Read what stands after the command, which is not empty; undefined when that is not what the command needs. */
  read(rest: string): UserLine | undefined
}

/** The commands of the user, by name in lower case. */
const COMMANDS: ReadonlyMap<string, Command> = new Map<string, Command>([
  ['new-team', {
    usage: 'say what the new team is to do, after the command: /new-team <what it is to make or change>',
    read: rest => ({ kind: 'request', team: true, text: rest }),
  }],
  ['stop', {
    usage: 'say what to stop, after the command: /stop <team, agent or number of a request>',
    read: rest => ({ kind: 'stop', what: rest }),
  }],
  ['accept', {
    usage: 'say what you accept as it is, after the command: /accept <team, agent or number of a request>',
    read: rest => ({ kind: 'accept', what: rest }),
  }],
  ['answer', {
    usage: 'say which post you answer and what the answer is, after the command: /answer <number of the post> <your answer>',
    read: (rest) => {
      const [, post, text] = /^#?0*([1-9]\d*)[:.,]?\s+(.+)$/su.exec(rest) ?? []
      return post === undefined || text === undefined ? undefined : { kind: 'answer', post: Number(post), text }
    },
  }],
])

/**
 * Read what the user wrote to the program: `/new-team <words>`, `/stop <team, agent or request>`,
 * `/accept <team, agent or request>`, `/answer <number of a post> <text>`, or a request in plain words. White space
 * before a command, any letter case, a colon after it and `#` before the number of a post are allowed.
 * @param text - what the user wrote.
 * @returns what is asked for. A text that begins with none of these commands is a request with the text unchanged; what
 * stands after a command loses only the white space around it.
 * @throws Error that says how to write the command, when it stands without what it needs.
 */
export function readUserLine(text: string): UserLine {
  const [, name = '', after = ''] = /^\s*\/([a-z-]+):?(?:\s+(.*))?$/isu.exec(text) ?? []
  const command = COMMANDS.get(name.toLowerCase())
  if (command === undefined) return { kind: 'request', team: false, text }
  const rest = after.trim()
  const line = rest.length === 0 ? undefined : command.read(rest)
  if (line === undefined) throw /* plain-error: the caller gives this text back to the user. */ new Error(command.usage)
  return line
}

/**
 * A moment as the user and agents read it.
 * @param at - the moment.
 * @returns the local day and time without the year, such as `21 December 14:03`.
 */
export function dayAndTime(at: Date): string {
  return `${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })} ${clock(at)}`
}

/** What is written behind a sentence of the user; empty when there is nothing to say about it. */
function marksOf(standing: RequestStanding, place: number): string {
  const gone = standing.gone.findLast(one => one.place === place)
  if (gone !== undefined) return ` [no longer holds: newer words in request ${gone.by}]`
  return [
    ...standing.rules.includes(place) ? [' [holds for all work]'] : [],
    ...standing.left.filter(one => one.place === place).map(one => ` [nobody works on this: ${one.why.replaceAll(/\s+/gu, ' ').trim()}]`),
  ].join('')
}

/**
 * The whole words of a request, each sentence followed by what is written behind it. A sentence that the words do not
 * hold, and that something is written behind, stands on a line below them.
 */
function markedText({ request, standing }: StoredRequest): string {
  const found = findSentences(request.text)
  // The sentences kept with a request differ from these when `sentences` split its words in another way at that time.
  const same = found.length === request.said.length && request.said.every((said, index) => said.text === found[index]?.text)
  const starts = same ? found.map(({ start }) => start) : []
  let text = ''
  let from = 0
  const below: string[] = []
  for (const [index, said] of request.said.entries()) {
    const marks = marksOf(standing, said.place)
    const start = starts[index] ?? request.text.indexOf(said.text, from)
    if (start >= 0) {
      const end = start + said.text.length
      text += `${request.text.slice(from, end)}${marks}`
      from = end
    } else if (marks.length > 0) {
      below.push(`${said.text}${marks}`)
    }
  }
  return [`${text}${request.text.slice(from)}`.trim(), ...below].join('\n')
}

/** The sentences of a request that hold for all work, one a line. */
function ruleText({ request, standing }: StoredRequest): string {
  return request.said
    .filter(said => standing.rules.includes(said.place))
    .map(said => `${said.text}${marksOf(standing, said.place)}`)
    .join('\n')
}

/**
 * Whether a request counts for a piece of work, as whoever makes or judges that work has to know it: one that somebody
 * else is at work on, or that nobody could do, is not in what they make. Empty for a request that counts.
 */
function countsNot({ state }: RequestStanding): string {
  if (isOpenState(state)) return ' (somebody else is at work on this, so it does not count here yet)'
  return state === 'back' ? ' (it could not be done and is back with the user, so it does not count here)' : ''
}

/**
 * The user's words that concern a team, for whoever makes or judges something of it: every request of the user that
 * is about the team or a team around it, whole, the one the work belongs to, whole too, and of every other request of
 * the user, and of one the user stopped, the sentences that hold for all work.
 * @param requests - the requests of the plan.
 * @param team - id of the team.
 * @param line - number of the user's request that the work belongs to, which can be about another team; 0 for work of
 * the plan's goal lists.
 * @param workers - names of the agents whose task it is or is a part of, which can have taken other requests along.
 * @returns one entry per request, oldest first and never cut, each sentence followed in square brackets by what has
 * become of it, and under a whole one the pictures that came with it; undefined when no words concern the team.
 */
export function wordsAbout(
  requests: readonly StoredRequest[], team: string, line: number, workers: readonly string[] = [],
): string | undefined {
  const entries = requests
    .filter(({ request }) => request.from === 'user')
    .toSorted((a, b) => a.request.number - b.request.number)
    .flatMap((stored) => {
      const { request, standing } = stored
      const { thing, state } = standing
      const isOwn = request.number === line || (state === 'given-on' && standing.with !== undefined && workers.includes(standing.with))
      const isWhole = state !== 'stopped' && (isOwn || (thing !== undefined && isWithin(team, thing)))
      const came = isWhole && request.pictures.length > 0 ? [`Came with it: ${request.pictures.map(path => `\`${path}\``).join(', ')}`] : []
      const text = [isWhole ? markedText(stored) : ruleText(stored), ...came].filter(part => part.length > 0).join('\n')
      if (text.length === 0) return []
      const about = thing === undefined ? '' : `, about ${JSON.stringify(thing)}`
      const note = isWhole && !isOwn ? countsNot(standing) : ''
      return [`- Request ${request.number}, ${dayAndTime(new Date(request.at))}${about}${note}:\n${text.replaceAll(/^(?=.)/gmu, '  ')}`]
    })
  return entries.length === 0 ? undefined : entries.join('\n')
}
