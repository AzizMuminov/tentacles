/**
 * Posts: what the agents of a plan ask, need and find out, in one list that all of them can read.
 *
 * Every post is one file of the plan folder, `posts/<number>.md`: front matter, the text as its writer gave it, and
 * below it, under `## Answers`, the posts that answer it. {@link POST_LIST_FILE} holds one line per post. A book
 * keeps the posts in memory and writes the files from there. It is read back from the front matter and the texts
 * alone: the list, and the answers repeated under the post they answer, are only for whoever opens the files.
 * @module
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml, stringify as toYaml } from 'yaml'

import { clock, firstLine } from './parts.ts'
import { isWithin } from './plan.ts'

/** Folder of the posts inside the plan folder. */
const FOLDER = 'posts'

/** Path of the list of posts inside the plan folder. */
export const POST_LIST_FILE = `${FOLDER}/LIST.md`

/** What a post can ask for. */
export const WANTS = ['nothing', 'answer', 'thing', 'user'] as const

/** One entry of {@link WANTS}. */
export type Wants = typeof WANTS[number]

/** One entry of the list agents share: a question, a need, something found out, or an answer to another entry. */
export interface Post {
  /** Its place in the order in which the posts came in, counted from 1. */
  readonly number: number
  /** When it came in, ISO 8601. */
  readonly at: string
  /** Name of the agent that wrote it. */
  readonly by: string
  /** Id of the team that agent works for. */
  readonly team: string
  /** What it is about: a team id, an agent's name, or words; undefined when the writer did not know. */
  readonly about: string | undefined
  /** The words, unchanged. */
  readonly text: string
  /** `nothing`: something found out; `answer`: a question; `thing`: something to be made or changed; `user`: only the user can say. */
  readonly wants: Wants
  /** Number of the post this one answers; undefined when it answers none. */
  readonly answers: number | undefined
}

/** The posts of one plan folder. A list it returns stays as it is when posts are added later. */
export interface PostBook {
  /**
   * Keep a post under the next number. An answer to an open post closes that post, whoever wrote the answer and
   * also when the answer asks for something itself.
   * @param draft - the post without its number and its time.
   * @returns the post as it was kept.
   * @throws Error when `draft.answers` is the number of no post of the book; nothing is kept then.
   */
  add(draft: Omit<Post, 'number' | 'at'>): Post
  /**
   * Look up one post.
   * @param number - number of the post.
   * @returns the post; undefined when the book has none of that number.
   */
  get(number: number): Post | undefined
  /**
   * Whether a post still waits for what it asked for.
   * @param number - number of the post.
   * @returns false once it was answered or closed, for a post that asks for nothing, and for a number the book does not have.
   */
  isOpen(number: number): boolean
  /**
   * Close an open post without an answer of another agent. A post that is not open stays as it is, and a number the
   * book does not have changes nothing.
   * @param number - number of the post.
   * @param how - what became of it, as agents read it in brackets at the end of the post's line in the list; when it
   * is blank they read `closed` there.
   */
  close(number: number, how: string): void
  /**
   * The posts that answer a post.
   * @param number - number of the post they answer.
   * @returns the answers, oldest first; none for a number the book does not have.
   */
  answersTo(number: number): readonly Post[]
  /**
   * The posts that still wait for what they asked for.
   * @param wants - what the posts ask for; left out, posts that ask for anything are returned.
   * @returns the open posts, oldest first.
   */
  open(wants?: Wants): readonly Post[]
  /**
   * What was found out that concerns a team: the posts that ask for nothing and answer no other post, and are about
   * the team or a team around it. A post whose `about` is left out, or cannot be the id of a team, is taken to be
   * about the team its writer works for.
   * @param team - id of the team.
   * @param most - the most posts returned.
   * @returns the posts, first those that most agents besides the writer answered, then the newest.
   */
  findings(team: string, most: number): readonly Post[]
}

/** A post with what has come of it since it was kept. */
interface Entry {
  readonly post: Post
  /** The posts that answer it, oldest first. */
  readonly answers: Post[]
  /** What became of it when it was closed without an answer; undefined for every other post. */
  closed: string | undefined
}

/** A file whose name is the number of a post: at least four digits, and at most fifteen, because not every longer number is exact. */
const POST_FILE = /^(?:\d{4}|[1-9]\d{4,14})\.md$/

/** The form of a team id. An agent's name can have it too; words with a space or a capital letter do not. */
const TEAM_ID = /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/

/** The most characters the list shows of a post's first line, the mark of a cut included. */
const LINE_CHARS = 160

/**
 * The heading between a post's text and its answers, with the empty line before it. The further lines of an answer
 * are indented, so the last place of this heading in a file is always the end of the post's text, whatever the text
 * and the answers hold.
 */
const ANSWERS = '\n\n## Answers\n'

/** The first lines of the list, for an agent that comes upon the file in a search. */
const LIST_HEAD = [
  '# Posts',
  '',
  'What agents asked, needed or found out, one line per post, the newest last. '
  + '`posts/<number>.md`, the number with at least four digits, holds each post whole with its answers: post 12 is in `posts/0012.md`. '
  + 'A question or a need still waits for what it asks for when its line ends in `(open)`.',
  '',
  '',
].join('\n')

/** What a post does, as it reads after its writer's name. */
const DOES: Record<Wants, string> = {
  nothing: 'found out',
  answer: 'asks',
  thing: 'needs something done',
  user: 'asks the user',
}

/** Path of a post's file inside the plan folder. */
function postFile(number: number): string {
  return `${FOLDER}/${String(number).padStart(4, '0')}.md`
}

/** Whether a post waits for what it asked for, or how that ended; undefined for a post that asks for nothing. */
function stateOf(entry: Entry): 'open' | 'answered' | 'closed' | undefined {
  if (entry.post.wants === 'nothing') return undefined
  if (entry.closed !== undefined) return 'closed'
  return entry.answers.length > 0 ? 'answered' : 'open'
}

/** Id of the team something found out is about: the one it names, or its writer's when it names none. */
function teamOf(post: Post): string {
  return post.about !== undefined && TEAM_ID.test(post.about) ? post.about : post.team
}

/** What a post does, the number of the post it answers included. */
function does(post: Post): string {
  if (post.answers === undefined) return DOES[post.wants]
  return post.wants === 'nothing' ? `answers ${post.answers}` : `answers ${post.answers} and ${DOES[post.wants]}`
}

/** A post's number, time and writer, what it does and what it is about, on one line. */
function head(post: Post): string {
  const about = post.about === undefined ? '' : ` about ${JSON.stringify(post.about)}`
  return `${post.number}, ${clock(new Date(post.at))}, ${JSON.stringify(post.by)} ${does(post)}${about}`
}

/** A text whose lines after the first are indented by two spaces; empty lines stay empty. */
function indented(text: string): string {
  return text.replaceAll(/\n(?!\n)/g, '\n  ')
}

/** A post with its whole text as one item of a list. */
function item(post: Post): string {
  return `- Post ${head(post)}: ${indented(post.text.trim())}`
}

/** The first line of a text, cut to what the list shows of it. */
function short(text: string): string {
  const line = firstLine(text)
  if (line.length <= LINE_CHARS) return line
  // A character of two code units that the cut would halve is left out whole.
  return `${line.slice(0, LINE_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** A post's line of the list. In brackets: that it is open, or what became of it, and the numbers of its answers. */
function listLine(entry: Entry): string {
  const marks: string[] = []
  if (stateOf(entry) === 'open') marks.push('open')
  if (entry.closed !== undefined) marks.push(short(entry.closed) || 'closed')
  if (entry.answers.length > 0) marks.push(`answered in ${entry.answers.map(answer => answer.number).join(', ')}`)
  const line = `- ${head(entry.post)}: ${short(entry.post.text)}`
  return marks.length === 0 ? `${line}\n` : `${line} (${marks.join('; ')})\n`
}

/** The content of a post's file; {@link readPost} reads it back. */
function fileText(entry: Entry): string {
  const { number, at, by, team, about, text, wants, answers } = entry.post
  // Every value stands on one line: a text that the library has spread over several does not always come back unchanged.
  const front = toYaml(
    { number, at, by, team, about, wants, answers, state: stateOf(entry), how: entry.closed },
    { lineWidth: 0, blockQuote: false, doubleQuotedAsJSON: true },
  )
  const below = entry.answers.length === 0 ? 'None yet.' : entry.answers.map(item).join('\n')
  return `---\n${front}---\n${text}${ANSWERS}\n${below}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** What a post's file holds. */
interface PostFile extends Pick<Entry, 'post' | 'closed'> {
  /** The part below the post's text, which shows the answers; empty when the file has none. */
  readonly below: string
}

/**
 * Read the content of a post's file.
 * @param raw - the content.
 * @param number - the number in the file's name.
 * @returns what the file holds; a string says what is wrong with it.
 */
function readPost(raw: string, number: number): PostFile | string {
  const end = raw.indexOf('\n---\n', 3)
  if (!raw.startsWith('---\n') || end < 0) return 'it does not begin with front matter between two `---` lines'
  let data: unknown
  try {
    data = parseYaml(raw.slice(4, end))
  } catch (error: unknown) {
    return `its front matter is not valid YAML (${String(error).split('\n')[0]})`
  }
  const { number: own, at, by, team, about, wants, answers, state, how } = isRecord(data) ? data : {}
  const wanted = WANTS.find(one => one === wants)
  if (
    own !== number
    || typeof at !== 'string' || Number.isNaN(Date.parse(at))
    || typeof by !== 'string' || typeof team !== 'string'
    || wanted === undefined
    || (about !== undefined && typeof about !== 'string')
    || (answers !== undefined && typeof answers !== 'number')
  ) {
    return `its front matter is not that of post ${number}, which has \`number: ${number}\`, \`at\` (a time in ISO 8601), \`by\`, \`team\`, `
      + `\`wants\` (one of ${WANTS.join(', ')}) and, where they apply, \`about\` (text) and \`answers\` (the number of an earlier post)`
  }
  const body = raw.slice(end + '\n---\n'.length)
  const heading = body.lastIndexOf(ANSWERS)
  const [text, below] = heading < 0 ? [body, ''] : [body.slice(0, heading), body.slice(heading)]
  const post: Post = { number, at, by, team, about, text, wants: wanted, answers }
  if (state !== 'closed') return { post, closed: undefined, below }
  return { post, closed: typeof how === 'string' ? how : 'closed', below }
}

/** The numbers of the posts in a folder, in rising order; none when the folder does not exist. */
async function numbersIn(folder: string): Promise<number[]> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') return []
    throw error
  })
  return names.filter(name => POST_FILE.test(name)).map(name => Number.parseInt(name, 10)).sort((a, b) => a - b)
}

/**
 * Read the posts of a plan folder back and keep new ones there. When a post's file does not show each of its answers or
 * the list does not agree with the posts, as after a run that was stopped between two writes, `write` is called for
 * that file before the book is returned; it is called for no other file then.
 * @param dir - absolute path of the plan folder.
 * @param options - the clock, and how the book writes its files.
 * @returns the book, empty when the plan folder holds no posts, and one sentence for each file that was left out of it. The
 * number of a file that was left out is not given again, so the file stays as it is.
 * @throws when the folder of the posts exists and cannot be listed.
 */
export async function openPostBook(dir: string, options: {
  /** The time a new post came in. */
  readonly now: () => Date
  /**
   * Write a file as a whole and make its folder when that is missing; called in order with the file's absolute
   * path, and a later call for the same path replaces the earlier one. The later text must keep its own place in that
   * order: an answer whose own file is not written yet when the run is stopped is lost, even if other files show it.
   */
  readonly write: (path: string, text: string) => void
}): Promise<{ readonly book: PostBook; readonly problems: readonly string[] }> {
  const entries = new Map<number, Entry>()
  const problems: string[] = []
  /** The numbers of the files that were left out. */
  const leftOut = new Set<number>()

  /** Take a post in; the post it answers has a lower number, so it is there already unless its file was left out. */
  const keep = (post: Post, closed: string | undefined): Entry => {
    const entry: Entry = { post, answers: [], closed }
    if (post.answers !== undefined) entries.get(post.answers)?.answers.push(post)
    entries.set(post.number, entry)
    return entry
  }
  const save = (entry: Entry): void => { options.write(join(dir, postFile(entry.post.number)), fileText(entry)) }
  const listText = (): string => `${LIST_HEAD}${[...entries.values()].map(listLine).join('')}`
  const saveList = (): void => { options.write(join(dir, POST_LIST_FILE), listText()) }

  /** For each post, what its file shows below the text. */
  const shown = new Map<Entry, string>()
  for (const number of await numbersIn(join(dir, FOLDER))) {
    const file = postFile(number)
    const read = await readFile(join(dir, file), 'utf8').then(
      raw => readPost(raw, number),
      (error: unknown) => `it could not be read (${String(error)})`,
    )
    if (typeof read === 'string') {
      problems.push(`${file} was left out: ${read}. Mend the file or take it away; it is read again at the next start.`)
      leftOut.add(number)
    } else {
      shown.set(keep(read.post, read.closed), read.below)
    }
  }
  for (const [entry, below] of shown) {
    if (entry.answers.some(answer => !below.includes(item(answer)))) save(entry)
  }
  // A list that is missing or cannot be read is taken for one without posts.
  const list = await readFile(join(dir, POST_LIST_FILE), 'utf8').catch(() => LIST_HEAD)
  if (list !== listText()) saveList()
  let last = [...entries.keys()].at(-1) ?? 0

  const book: PostBook = {
    add(draft) {
      const asked = draft.answers === undefined ? undefined : entries.get(draft.answers)
      if (draft.answers !== undefined && asked === undefined) {
        throw /* plain-error: the caller gives this text back to whoever wrote the answer. */ new Error(`there is no post ${draft.answers} to answer: look up the number in ${POST_LIST_FILE}`)
      }
      do last += 1
      while (leftOut.has(last))
      const entry = keep({ ...draft, number: last, at: options.now().toISOString() }, undefined)
      // The answer is written before the post it answers: a run stopped in between has it when the book is read back.
      save(entry)
      if (asked !== undefined) save(asked)
      saveList()
      return entry.post
    },
    get: number => entries.get(number)?.post,
    isOpen(number) {
      const entry = entries.get(number)
      return entry !== undefined && stateOf(entry) === 'open'
    },
    close(number, how) {
      const entry = entries.get(number)
      if (entry === undefined || stateOf(entry) !== 'open') return
      entry.closed = how
      save(entry)
      saveList()
    },
    answersTo: number => [...entries.get(number)?.answers ?? []],
    open: wants => [...entries.values()]
      .filter(entry => stateOf(entry) === 'open' && (wants === undefined || entry.post.wants === wants))
      .map(entry => entry.post),
    findings: (team, most) => [...entries.values()]
      .filter(({ post }) => post.wants === 'nothing' && post.answers === undefined && isWithin(team, teamOf(post)))
      .map(({ post, answers }) => ({ post, others: new Set(answers.map(answer => answer.by).filter(by => by !== post.by)).size }))
      .sort((a, b) => b.others - a.others || b.post.number - a.post.number)
      .slice(0, most)
      .map(({ post }) => post),
  }
  return { book, problems }
}

/**
 * Posts as an agent is given them in its first message: each whole, with its number, its writer and what it is
 * about, and the answers to it indented under it.
 * @param book - the book the posts are from.
 * @param posts - the posts, in the order they are to be read.
 * @returns one list item per post; empty when there is no post.
 */
export function findingsText(book: PostBook, posts: readonly Post[]): string {
  return posts
    .flatMap(post => [item(post), ...book.answersTo(post.number).map(answer => `  ${indented(item(answer))}`)])
    .join('\n')
}
