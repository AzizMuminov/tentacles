import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { findingsText, openPostBook, POST_LIST_FILE } from '../src/posts.ts'
import type { Post, PostBook } from '../src/posts.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

/** An empty plan folder. */
async function planFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'planned-teams-posts-'))
  folders.push(dir)
  return dir
}

/** The moment a book of {@link openBook} gives its n-th post, counted from 0: one minute apart from 14:03 on, local time. */
const moment = (index: number): Date => new Date(2026, 11, 21, 14, 3 + index)

/** The book of a plan folder that writes to the disk at once; `written` names the files it wrote, in order. */
async function openBook(dir: string): Promise<{ book: PostBook; problems: readonly string[]; written: string[] }> {
  const written: string[] = []
  let given = 0
  const { book, problems } = await openPostBook(dir, {
    now: () => moment(given++),
    write: (path, text) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      written.push(relative(dir, path).replaceAll('\\', '/'))
    },
  })
  return { book, problems, written }
}

type Draft = Parameters<PostBook['add']>[0]

/** A question of `canyon-01/crown`, an agent of team `canyon`, with `changed` laid over it. */
const question = (changed: Partial<Draft> = {}): Draft => ({
  by: 'canyon-01/crown', team: 'canyon', about: undefined, text: 'How wide is the road?', wants: 'answer', answers: undefined, ...changed,
})

/** Something the first manager of a team found out, or its answer to another post, with `changed` laid over it. */
const found = (team: string, text: string, changed: Partial<Draft> = {}): Draft => ({
  by: `${team.replaceAll('/', '-')}-01`, team, about: undefined, text, wants: 'nothing', answers: undefined, ...changed,
})

/** The lines of the list below its first lines. */
async function listed(dir: string): Promise<string[]> {
  return (await readFile(join(dir, POST_LIST_FILE), 'utf8')).split('\n').filter(line => line.startsWith('- '))
}

const numbersOf = (posts: readonly Post[]): number[] => posts.map(post => post.number)

describe('the files of a post', () => {
  it('holds what is known of a question, its text and that it is open', async () => {
    const dir = await planFolder()
    const { book, written } = await openBook(dir)
    expect(book.add(question({ about: 'canyon/left-tower' }))).toEqual({
      number: 1, at: moment(0).toISOString(), by: 'canyon-01/crown', team: 'canyon', about: 'canyon/left-tower',
      text: 'How wide is the road?', wants: 'answer', answers: undefined,
    })
    expect(written).toEqual(['posts/0001.md', 'posts/LIST.md'])
    expect(await readFile(join(dir, 'posts/0001.md'), 'utf8')).toBe([
      '---',
      'number: 1',
      `at: ${moment(0).toISOString()}`,
      'by: canyon-01/crown',
      'team: canyon',
      'about: canyon/left-tower',
      'wants: answer',
      'state: open',
      '---',
      'How wide is the road?',
      '',
      '## Answers',
      '',
      'None yet.',
      '',
    ].join('\n'))
  })

  it('keeps an answer in a file of its own and repeats it whole under the post it answers', async () => {
    const dir = await planFolder()
    const { book, written } = await openBook(dir)
    book.add(question())
    written.length = 0
    book.add(found('canyon/left-tower', '8 m.\n\nIt stands in `road.json`:\n## Width', { answers: 1 }))
    book.add(found('render', 'I measured 7.9 m.', { answers: 1 }))
    expect(written).toEqual(['posts/0002.md', 'posts/0001.md', 'posts/LIST.md', 'posts/0003.md', 'posts/0001.md', 'posts/LIST.md'])
    expect(await readFile(join(dir, 'posts/0002.md'), 'utf8')).toBe([
      '---',
      'number: 2',
      `at: ${moment(1).toISOString()}`,
      'by: canyon-left-tower-01',
      'team: canyon/left-tower',
      'wants: nothing',
      'answers: 1',
      '---',
      '8 m.',
      '',
      'It stands in `road.json`:',
      '## Width',
      '',
      '## Answers',
      '',
      'None yet.',
      '',
    ].join('\n'))
    expect((await readFile(join(dir, 'posts/0001.md'), 'utf8')).split('\n').slice(5)).toEqual([
      'wants: answer',
      'state: answered',
      '---',
      'How wide is the road?',
      '',
      '## Answers',
      '',
      '- Post 2, 14:04, "canyon-left-tower-01" answers 1: 8 m.',
      '',
      '  It stands in `road.json`:',
      '  ## Width',
      '- Post 3, 14:05, "render-01" answers 1: I measured 7.9 m.',
      '',
    ])
  })

  it('says of a post that was closed what became of it', async () => {
    const dir = await planFolder()
    const { book, written } = await openBook(dir)
    book.add(question())
    written.length = 0
    book.close(1, 'the road was taken out: see request 9')
    expect(written).toEqual(['posts/0001.md', 'posts/LIST.md'])
    expect((await readFile(join(dir, 'posts/0001.md'), 'utf8')).split('\n').slice(5, 9)).toEqual([
      'wants: answer',
      'state: closed',
      'how: "the road was taken out: see request 9"',
      '---',
    ])
  })
})

describe('the list of posts', () => {
  it('says what it is, then gives every post one line, the newest last', async () => {
    const dir = await planFolder()
    const { book } = await openBook(dir)
    book.add(question({ about: 'canyon' }))
    book.add(question({ about: 'the road', wants: 'thing', text: 'The road has to be 2 m wider.' }))
    book.add(question({ wants: 'user', text: 'Which of the two photos counts?' }))
    book.add(found('render', 'The noon light burns out the snow.', { about: 'canyon' }))
    book.add(found('canyon', 'Same at dusk.', { answers: 4 }))
    book.add(question({ answers: 4, text: 'With which exposure?' }))
    expect(await readFile(join(dir, POST_LIST_FILE), 'utf8')).toBe([
      '# Posts',
      '',
      'What agents asked, needed or found out, one line per post, the newest last. `posts/<number>.md`, the number with at least four digits, holds each post whole with its answers: post 12 is in `posts/0012.md`. A question or a need still waits for what it asks for when its line ends in `(open)`.',
      '',
      '- 1, 14:03, "canyon-01/crown" asks about "canyon": How wide is the road? (open)',
      '- 2, 14:04, "canyon-01/crown" needs something done about "the road": The road has to be 2 m wider. (open)',
      '- 3, 14:05, "canyon-01/crown" asks the user: Which of the two photos counts? (open)',
      '- 4, 14:06, "render-01" found out about "canyon": The noon light burns out the snow. (answered in 5, 6)',
      '- 5, 14:07, "canyon-01" answers 4: Same at dusk.',
      '- 6, 14:08, "canyon-01/crown" answers 4 and asks: With which exposure? (open)',
      '',
    ].join('\n'))
  })

  it('shows of each post what became of it and which posts answer it', async () => {
    const dir = await planFolder()
    const { book } = await openBook(dir)
    book.add(question())
    book.add(question())
    book.add(question())
    book.add(found('render', '8 m.', { answers: 1 }))
    book.close(2, 'given to nobody:\nthe road is gone')
    book.close(3, 'withdrawn')
    book.add(found('render', '9 m.', { answers: 3 }))
    expect((await listed(dir)).slice(0, 3).map(line => line.slice(line.indexOf('?') + 1))).toEqual([
      ' (answered in 4)', ' (given to nobody:)', ' (withdrawn; answered in 5)',
    ])
  })

  it('shows the first line of a text, at most 160 characters of it', async () => {
    const dir = await planFolder()
    const { book } = await openBook(dir)
    const line = 'w'.repeat(160)
    book.add(found('canyon', `\n## ${line}\nSecond line.`))
    book.add(found('canyon', `${line}w`))
    book.add(question({ about: 'two\nlines' }))
    // The cut falls between the two code units of the first mountain.
    book.add(found('canyon', `${'w'.repeat(158)}🏔🏔`))
    expect(await listed(dir)).toEqual([
      `- 1, 14:03, "canyon-01" found out: ${line}`,
      `- 2, 14:04, "canyon-01" found out: ${'w'.repeat(159)}…`,
      '- 3, 14:05, "canyon-01/crown" asks about "two\\nlines": How wide is the road? (open)',
      `- 4, 14:06, "canyon-01" found out: ${'w'.repeat(158)}…`,
    ])
  })

  it('shows the start of a long reason for closing a post, which the file of the post holds whole on one line', async () => {
    const dir = await planFolder()
    const { book } = await openBook(dir)
    const how = 'gone '.repeat(40).trim()
    book.add(question())
    book.close(1, how)
    expect(await listed(dir)).toEqual([`- 1, 14:03, "canyon-01/crown" asks: How wide is the road? (${how.slice(0, 159)}…)`])
    expect(await readFile(join(dir, 'posts/0001.md'), 'utf8')).toContain(`\nhow: ${how}\n`)
  })

  it('shows a post that was closed without a word as closed', async () => {
    const dir = await planFolder()
    const { book } = await openBook(dir)
    book.add(question())
    book.close(1, ' \n')
    expect(await listed(dir)).toEqual(['- 1, 14:03, "canyon-01/crown" asks: How wide is the road? (closed)'])
  })
})

describe('open posts', () => {
  it('waits for everything but something found out, until another post answers it', async () => {
    const { book } = await openBook(await planFolder())
    book.add(question())
    book.add(question({ wants: 'thing' }))
    book.add(question({ wants: 'user' }))
    book.add(found('render', 'The snow burns out.'))
    book.add(question())
    expect(numbersOf(book.open())).toEqual([1, 2, 3, 5])
    expect(numbersOf(book.open('answer'))).toEqual([1, 5])
    expect(numbersOf(book.open('user'))).toEqual([3])
    expect(book.open('nothing')).toEqual([])
    expect([1, 4, 9].map(number => book.isOpen(number))).toEqual([true, false, false])

    const answer = book.add(found('render', '8 m.', { answers: 1 }))
    expect(book.isOpen(1)).toBe(false)
    expect(numbersOf(book.open())).toEqual([2, 3, 5])
    expect(book.answersTo(1)).toEqual([answer])
  })

  it('is closed by any post that answers it, one of its own writer and a question back included', async () => {
    const { book } = await openBook(await planFolder())
    book.add(question())
    book.add(question())
    book.add(question({ answers: 1, wants: 'nothing', text: 'Found it: 8 m.' }))
    book.add(question({ answers: 2, by: 'render-01', team: 'render', text: 'Which road?' }))
    expect(numbersOf(book.open())).toEqual([4])
  })

  it('is closed once: a post that is not open, asks for nothing or does not exist stays as it is', async () => {
    const dir = await planFolder()
    const { book, written } = await openBook(dir)
    book.add(question())
    book.add(question())
    book.add(found('render', 'The snow burns out.'))
    book.add(found('render', '8 m.', { answers: 2 }))
    book.close(1, 'withdrawn')
    expect(numbersOf(book.open())).toEqual([])
    written.length = 0
    for (const number of [1, 2, 3, 9]) book.close(number, 'too late')
    expect(written).toEqual([])
    expect((await listed(dir))[0]).toContain('(withdrawn)')
  })

  it('refuses an answer to a post that does not exist, and keeps nothing of it', async () => {
    const { book, written } = await openBook(await planFolder())
    expect(() => book.add(found('render', '8 m.', { answers: 1 }))).toThrow('there is no post 1 to answer: look up the number in posts/LIST.md')
    expect(written).toEqual([])
    expect(book.get(1)).toBeUndefined()
    // The number is still free, and the question that gets it is not taken for answered.
    expect(book.add(question()).number).toBe(1)
    expect(book.isOpen(1)).toBe(true)
  })

  it('gives out lists that later posts do not change', async () => {
    const { book } = await openBook(await planFolder())
    book.add(question())
    const [open, answers] = [book.open(), book.answersTo(1)]
    book.add(question({ answers: 1 }))
    expect(numbersOf(open)).toEqual([1])
    expect(answers).toEqual([])
    expect(book.answersTo(9)).toEqual([])
  })
})

describe('findings', () => {
  it('are about the team or a team around it, by name or because its agents wrote them', async () => {
    const { book } = await openBook(await planFolder())
    book.add(found('canyon', 'Blocks are 40 cm.'))
    book.add(found('render', 'Snow burns out.', { about: 'canyon' }))
    book.add(found('canyon/left-tower', 'The roof leaks light.'))
    book.add(found('render', 'Denoising eats detail.'))
    book.add(found('canyon', 'Its sun is too low.', { about: 'render' }))
    book.add(found('canyon', 'It has no WebGL.', { about: 'the judge\'s browser' }))
    book.add(question({ about: 'canyon' }))
    book.add(found('render', '8 m.', { about: 'canyon', answers: 7 }))
    expect(numbersOf(book.findings('canyon', 9))).toEqual([6, 2, 1])
    expect(numbersOf(book.findings('canyon/left-tower', 9))).toEqual([6, 3, 2, 1])
    expect(numbersOf(book.findings('canyon/left-tower/roof', 9))).toEqual([6, 3, 2, 1])
    expect(numbersOf(book.findings('render', 9))).toEqual([5, 4])
    expect(book.findings('canyon-2', 9)).toEqual([])
  })

  it('come in the order of how many other agents answered them, then the newest first, and no more than asked for', async () => {
    const { book } = await openBook(await planFolder())
    for (const text of ['one', 'two', 'three', 'four']) book.add(found('canyon', text))
    for (const by of ['render-01', 'render-01', 'render-01']) book.add(found('render', 'Here too.', { answers: 1, by }))
    for (const by of ['render-01', 'road-01']) book.add(found('render', 'Here too.', { answers: 2, by }))
    // What the writer adds to its own post does not say that anybody else met it.
    book.add(found('canyon', 'Twice now.', { answers: 3 }))
    expect(numbersOf(book.findings('canyon', 9))).toEqual([2, 1, 4, 3])
    expect(numbersOf(book.findings('canyon', 2))).toEqual([2, 1])
  })

  it('are given whole, with their answers under them', async () => {
    const { book } = await openBook(await planFolder())
    book.add(found('canyon', 'Blocks are 40 cm.\nMeasured in picture 3.\n', { about: 'canyon' }))
    book.add(found('render', 'Snow burns out.'))
    book.add(found('render', 'Not on the left:\n\n30 cm there.', { answers: 1 }))
    book.add(found('road', 'Same here.', { answers: 1 }))
    expect(findingsText(book, [1, 2].flatMap(number => book.get(number) ?? []))).toBe([
      '- Post 1, 14:03, "canyon-01" found out about "canyon": Blocks are 40 cm.',
      '  Measured in picture 3.',
      '  - Post 3, 14:05, "render-01" answers 1: Not on the left:',
      '',
      '    30 cm there.',
      '  - Post 4, 14:06, "road-01" answers 1: Same here.',
      '- Post 2, 14:04, "render-01" found out: Snow burns out.',
    ].join('\n'))
    expect(findingsText(book, [])).toBe('')
  })
})

describe('openPostBook', () => {
  it('takes a folder without posts for an empty book and writes nothing', async () => {
    const { book, problems, written } = await openBook(await planFolder())
    expect(problems).toEqual([])
    expect(book.open()).toEqual([])
    expect(book.get(1)).toBeUndefined()
    expect(written).toEqual([])
  })

  it('reads every post back as it was, and goes on with the next number', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question({ about: 'null: "the road"\n---\n' }))
    before.add(question({ by: '12', wants: 'user' }))
    before.add(question({ wants: 'thing' }))
    before.add(found('render', '8 m.', { answers: 1 }))
    before.add(found('render', 'Snow burns out.', { about: 'canyon' }))
    before.close(2, 'nobody knows:\n- the user has left\n')
    const { book, problems, written } = await openBook(dir)
    expect(problems).toEqual([])
    for (const number of [1, 2, 3, 4, 5]) {
      expect(book.get(number)).toEqual(before.get(number))
      expect(book.isOpen(number)).toBe(before.isOpen(number))
      expect(book.answersTo(number)).toEqual(before.answersTo(number))
    }
    expect(numbersOf(book.open())).toEqual([3])
    expect(book.findings('canyon', 9)).toEqual(before.findings('canyon', 9))
    expect(written).toEqual([])

    const lines = await listed(dir)
    expect(book.add(question()).number).toBe(6)
    expect((await listed(dir)).slice(0, 5)).toEqual(lines)
  })

  it('gives back exactly the text that was written, whatever it holds', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    const texts = [
      '', ' ', '\n\n  a  \n\n\n', 'a\r\nb\r\n', '---', '---\nnumber: 9\n---\nb\n', '# Heading\n\n- item\n\t- inner 雪…\n',
      '## Answers', '\n\n## Answers\n', 'a\n\n## Answers\n\nNone yet.\n', 'a\n\n## Answers',
    ]
    for (const text of texts) {
      const { number } = before.add(question({ text }))
      before.add(question({ text, answers: number }))
    }
    const { book, problems } = await openBook(dir)
    expect(problems).toEqual([])
    for (const [index, text] of texts.entries()) {
      expect(book.get(2 * index + 1)?.text).toBe(text)
      expect(book.answersTo(2 * index + 1).map(answer => answer.text)).toEqual([text])
    }
  })

  it('gives back exactly what a post is about and who wrote it, lines that hold only blanks included', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    const names = [
      '', ' \n', '\n\n', '---\n', 'the road that request 9 took out:\n \nsee there\n ', 'the road\r\n\r\n \nand the gate that stood beside it', '\0: "a"\n...\n',
    ]
    for (const name of names) before.add(question({ about: name, by: name, team: name }))
    const { book, problems } = await openBook(dir)
    expect(problems).toEqual([])
    expect(book.open().map(({ about, by, team }) => [about, by, team])).toEqual(names.map(name => [name, name, name]))
  })

  it('makes the writes that a stopped run did not come to, and no others', async () => {
    const writes: [name: string, text: string][] = []
    let given = 0
    const { book } = await openPostBook(await planFolder(), {
      now: () => moment(given++),
      write: (path, text) => { writes.push([basename(path), text]) },
    })
    const changes = [
      () => { book.add(question()) },
      () => { book.add(question({ wants: 'thing' })) },
      () => { book.add(found('render', '8 m.', { answers: 1 })) },
      () => { book.add(found('road', '9 m.\n\n## Answers\n\nNone yet.', { answers: 1 })) },
      () => { book.close(2, 'withdrawn') },
    ]
    const files = new Map<string, string>()
    for (const change of changes) {
      writes.length = 0
      change()
      for (let made = 1; made <= writes.length; made += 1) {
        const dir = await planFolder()
        await mkdir(join(dir, 'posts'))
        for (const [name, text] of [...files, ...writes.slice(0, made)]) await writeFile(join(dir, 'posts', name), text)
        const { problems, written } = await openBook(dir)
        expect(problems).toEqual([])
        expect(written).toEqual(writes.slice(made).map(([name]) => `posts/${name}`))
        for (const [name, text] of writes) expect(await readFile(join(dir, 'posts', name), 'utf8')).toBe(text)
      }
      for (const [name, text] of writes) files.set(name, text)
    }
  })

  it('takes a question for answered when the run stopped before the answer was repeated under it', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    const unanswered = await readFile(join(dir, 'posts/0001.md'))
    before.add(found('render', '8 m.', { answers: 1 }))
    await writeFile(join(dir, 'posts/0001.md'), unanswered)
    const { book } = await openBook(dir)
    expect(book.open()).toEqual([])
    expect(numbersOf(book.answersTo(1))).toEqual([2])
  })

  it('takes over a post that a person closed or wrote by hand', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    const file = join(dir, 'posts/0001.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('state: open', 'state: closed'))
    await writeFile(join(dir, 'posts/0002.md'), '---\nnumber: 2\nat: 2026-12-21\nby: me\nteam: canyon\nwants: user\nanswers: 2\n---\nWhich photo counts?\n')
    const { book, problems, written } = await openBook(dir)
    expect(problems).toEqual([])
    expect(book.get(2)?.text).toBe('Which photo counts?\n')
    // Post 2 names itself as the post it answers, which does not answer it.
    expect(numbersOf(book.open())).toEqual([2])
    expect(written).toEqual(['posts/LIST.md'])
    expect((await listed(dir))[0]).toBe('- 1, 14:03, "canyon-01/crown" asks: How wide is the road? (closed)')
  })

  it('leaves a file as it is that shows more below the text than the book has', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    const file = join(dir, 'posts/0001.md')
    const byHand = (await readFile(file, 'utf8')).replace('None yet.', '8 m, I measured it myself.')
    await writeFile(file, byHand)
    const { book, written } = await openBook(dir)
    expect(numbersOf(book.open())).toEqual([1])
    expect(written).toEqual([])
    expect(await readFile(file, 'utf8')).toBe(byHand)
  })

  it('leaves out a file it cannot read, says which and why, and never gives its number again', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    before.add(question())
    const file = join(dir, 'posts/0002.md')
    const whole = await readFile(file, 'utf8')
    const answer = before.add(found('render', '8 m.', { answers: 2 }))
    const noFrontMatter = 'it does not begin with front matter between two `---` lines'
    const notThePost = 'its front matter is not that of post 2'
    const broken: [text: string, why: string][] = [
      ['How wide is the road?', noFrontMatter],
      ['---\nnumber: 2\n', noFrontMatter],
      ['---\nnumber: [2\n---\n', 'its front matter is not valid YAML (YAMLParseError'],
      ['---\n---\n', notThePost],
      ['---\n- 2\n---\n', notThePost],
      [whole.replace('number: 2', 'number: 3'), notThePost],
      [whole.replace(/^at: .*$/m, 'at: 2026'), notThePost],
      [whole.replace(/^at: .*$/m, 'at: this morning'), notThePost],
      [whole.replace(/^by: .*\n/m, ''), notThePost],
      [whole.replace(/^team: .*$/m, 'team: [canyon]'), notThePost],
      [whole.replace('wants: answer', 'wants: everything'), notThePost],
      [whole.replace('state: open', 'about: 7'), notThePost],
      [whole.replace('state: open', 'answers: the first'), notThePost],
    ]
    for (const [text, why] of broken) {
      await writeFile(file, text)
      const { book, problems } = await openBook(dir)
      expect(problems).toEqual([expect.stringContaining(`posts/0002.md was left out: ${why}`)])
      expect(book.get(2)).toBeUndefined()
      expect(book.get(3)).toEqual(answer)
      expect(book.answersTo(2)).toEqual([])
      expect(numbersOf(book.open())).toEqual([1])
      expect(() => book.add(question({ answers: 2 }))).toThrow('there is no post 2 to answer')
    }

    await writeFile(file, whole)
    await mkdir(join(dir, 'posts/0004.md'))
    const { book, problems } = await openBook(dir)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^posts\/0004\.md was left out: it could not be read \(.+\)\. Mend the file or take it away; /)
    expect(book.answersTo(2)).toEqual([answer])
    expect(book.add(question()).number).toBe(5)
  })

  it('reads posts beyond number 9999 in their order and passes over files that are no posts', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    const first = await readFile(join(dir, 'posts/0001.md'), 'utf8')
    await writeFile(join(dir, 'posts/9999.md'), first.replace('number: 1', 'number: 9999'))
    for (const name of ['0002.md.tmp', '00003.md', '4.md', 'notes.md']) await writeFile(join(dir, 'posts', name), first)
    const { book: between, written } = await openBook(dir)
    expect(between.add(question()).number).toBe(10_000)
    // The list did not show post 9999 yet when the book was opened.
    expect(written).toEqual(['posts/LIST.md', 'posts/10000.md', 'posts/LIST.md'])
    const { book, problems } = await openBook(dir)
    expect(problems).toEqual([])
    expect(numbersOf(book.open())).toEqual([1, 9999, 10_000])
  })

  it('goes on with the next number whatever number a file that is no post has, and leaves that file as it is', async () => {
    const dir = await planFolder()
    const { book: before } = await openBook(dir)
    before.add(question())
    const strays = ['0003.md', '0004.md', '20261221.md', '1766345000000000000.md']
    for (const name of strays) await writeFile(join(dir, 'posts', name), 'No post.')
    const { book, problems } = await openBook(dir)
    expect(problems.map(problem => problem.slice(0, problem.indexOf(' ')))).toEqual(['posts/0003.md', 'posts/0004.md', 'posts/20261221.md'])
    expect([1, 2, 3].map(() => book.add(question()).number)).toEqual([2, 5, 6])
    for (const name of strays) expect(await readFile(join(dir, 'posts', name), 'utf8')).toBe('No post.')
    expect(numbersOf((await openBook(dir)).book.open())).toEqual([1, 2, 5, 6])
  })

  it('fails when the folder of the posts is there and cannot be listed', async () => {
    const dir = await planFolder()
    await writeFile(join(dir, 'posts'), 'a file in its place')
    await expect(openBook(dir)).rejects.toThrow()
  })
})
