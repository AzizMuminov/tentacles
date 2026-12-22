import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  dayAndTime, FRESH_STANDING, readRequests, readUserLine, requestFolder, saidKey, saveStanding, sentences, storeFiles, storeRequest,
  wordsAbout,
} from '../src/requests.ts'
import type { RequestDraft, RequestStanding, StoredRequest } from '../src/requests.ts'

// The functions of the file system stay as they are; one test lets a single call of `mkdir` fail.
vi.mock('node:fs/promises', { spy: true })

const AT = '2026-12-21T13:03:00.000Z'

/** A request of the user as it is before it has a number, with what a test wants different. */
function draft(text: string, more: Partial<RequestDraft> = {}): RequestDraft {
  return {
    at: AT, from: 'user', by: undefined, post: undefined, line: undefined, team: false, about: undefined, bring: [], expected: [], said: undefined, text, ...more,
  }
}

const folders: string[] = []
let plan = { dir: '', shown: 'plan' }

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'planned-teams-requests-'))
  folders.push(dir)
  plan = { dir, shown: 'plan' }
})

afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

/** Write a file below the plan folder and the folders it lies in. */
async function put(path: string, content: string): Promise<string> {
  const file = join(plan.dir, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
  return file
}

describe('sentences', () => {
  it('ends a sentence at a line break and at an end mark with white space behind it', () => {
    expect(sentences('make the left tower taller. does it need a flag?  yes! and wait… then the bridge\r\nthe river is too blue\n\n  more fog  ')).toEqual([
      'make the left tower taller.', 'does it need a flag?', 'yes!', 'and wait…', 'then the bridge', 'the river is too blue', 'more fog',
    ])
    expect(sentences(' \n\t\n')).toEqual([])
  })

  it('takes a line without an end mark as one sentence', () => {
    expect(sentences('build this building on the left, it should look old and have a door')).toEqual(['build this building on the left, it should look old and have a door'])
  })

  it('drops the list marker at the start of a line', () => {
    expect(sentences('i want:\n- a tower\n  * a bridge\n3. a river\n12) the sky\n– 5 trees\n- - 2. a road\n-\n-5 degrees')).toEqual([
      'i want:', 'a tower', 'a bridge', 'a river', 'the sky', '5 trees', 'a road', '-5 degrees',
    ])
    expect(sentences('how many trees?\n5.')).toEqual(['how many trees?', '5.'])
  })

  it('keeps closing quotes and brackets with their sentence', () => {
    expect(sentences('it says "keep out." on the door (is that right?) and “more.”) then a wall')).toEqual([
      'it says "keep out."', 'on the door (is that right?)', 'and “more.”)', 'then a wall',
    ])
  })

  it.each([
    'use a warm light, e.g. a lamp, i.e. no neon etc. and so on',
    'approx. 5.3 m high (cf. fig. 2 and no. 7) vs. the old one of v4.1',
    'ask Mr. Brown, Dr. Green or J. R. Smith at 5 p.m. today',
    'use a warm light, EG. a lamp',
  ])('does not end a sentence after a short form, a single letter or inside a number: %s', (text) => {
    expect(sentences(text)).toEqual([text])
  })

  it('ends a sentence after a number and after several points', () => {
    expect(sentences('make it 5. then wait... go to v4.1. done etc... next')).toEqual(['make it 5.', 'then wait...', 'go to v4.1.', 'done etc...', 'next'])
  })

  it('leaves marks without words with the words beside them', () => {
    expect(sentences('no way ! ! !  really')).toEqual(['no way ! ! !', 'really'])
    expect(sentences('it works 👍! ??')).toEqual(['it works 👍! ??'])
    expect(sentences('... and then a wall')).toEqual(['... and then a wall'])
    expect(sentences('???\n:)')).toEqual([])
  })

  it('does not end a sentence at the day of a date in German, and does after a number that ends one', () => {
    expect(sentences('it opens am 3. Mai at noon')).toEqual(['it opens am 3. Mai at noon'])
    expect(sentences('make it 5. Then wait')).toEqual(['make it 5.', 'Then wait'])
  })

  it.each([
    'apply Thm. 3 and Lem. 2 as in Sec. 4 of the paper',
    'copy Tab. 2 and Ch. 5 of it',
    'see p. 12 and pp. 3 to 9, resp. the refs. at its end',
  ])('does not end a sentence after the short form of a numbered thing: %s', (text) => {
    expect(sentences(text)).toEqual([text])
  })

  it('takes what stands between code fences for material of the sentence before it', () => {
    expect(sentences('it says this:\n```\nError: no such file.\nAt line 3.\n```\nmend it.')).toEqual(['it says this:', 'mend it.'])
  })

  it('takes a long run of lines without an end mark, such as a log, for a part of the sentence before it', () => {
    const log = Array.from({ length: 30 }, (_, index) => `12:00:${String(index).padStart(2, '0')} loaded part ${index}`).join('\n')
    const found = sentences(`why does it stop here?\n${log}\n\nmend that.`)
    expect(found).toHaveLength(2)
    expect(found[0]).toContain('loaded part 29')
    expect(found[1]).toBe('mend that.')
  })

  it('splits a text of very many sentences into its paragraphs, and one of very many paragraphs not at all', () => {
    const many = Array.from({ length: 50 }, (_, index) => `Door ${index + 1} is red.`)
    expect(sentences(`${many.slice(0, 25).join(' ')}\n\n${many.slice(25).join(' ')}`)).toEqual([many.slice(0, 25).join(' '), many.slice(25).join(' ')])
    expect(sentences(many.join('\n\n'))).toEqual([many.join('\n\n')])
  })

  it('loses nothing but white space and list markers', () => {
    const text = 'Look: "a.b" , c.d. ( e ) !? “x” . . y… 7. z\u2028ß. é? 塔 . 1.5.\n#1 <b>!</b> \u00a0 * no list'
    expect(sentences(text).join('').replaceAll(/\s/gu, '')).toBe(text.replaceAll(/\s/gu, ''))
  })
})

describe('saidKey', () => {
  it('names a sentence by its request and its place', () => {
    expect(saidKey({ request: 7, place: 2 })).toBe('7.2')
  })
})

describe('dayAndTime', () => {
  it('writes the local day and time without the year', () => {
    expect(dayAndTime(new Date(2026, 11, 21, 14, 3))).toBe('21 December 14:03')
    expect(dayAndTime(new Date(2027, 0, 2, 9, 30))).toBe('2 January 09:30')
  })
})

describe('storeRequest', () => {
  it('gives the next number and keeps the request in a folder of its own', async () => {
    const first = await storeRequest(plan, draft('make it taller. and older\n'), [])
    expect(first).toEqual({
      number: 1,
      at: AT,
      from: 'user',
      by: undefined,
      post: undefined,
      line: 1,
      team: false,
      about: undefined,
      bring: [],
      expected: [],
      said: [{ request: 1, place: 1, text: 'make it taller.' }, { request: 1, place: 2, text: 'and older' }],
      pictures: [],
      text: 'make it taller. and older\n',
    })
    expect(requestFolder(1)).toBe('requests/0001')
    expect(await readdir(join(plan.dir, 'requests/0001'))).toEqual(['REQUEST.md'])
    expect(await readFile(join(plan.dir, 'requests/0001/REQUEST.md'), 'utf8')).toBe([
      '---', 'number: 1', `at: ${AT}`, 'from: user', 'line: 1', 'team: false', 'bring: []', 'expected: []', 'said:', '  - request: 1', '    place: 1',
      '    text: make it taller.', '  - request: 1', '    place: 2', '    text: and older', 'pictures: []', '---', 'make it taller. and older', '',
    ].join('\n'))
    expect((await storeRequest(plan, draft('a bridge'), [])).number).toBe(2)
  })

  it.each([
    '', ' ', '\n', '---\nnumber: 9\n---\n', '\n---\n', 'two\n\n---\n\nparts', 'spaces at the end  \n  \n', 'a\r\nb\rc\u2028d', '\tkey: [value', 'ein Turm für Zoë 👩‍🚀',
  ])('gives back exactly the words %j', async (text) => {
    const request = await storeRequest(plan, draft(text), [])
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: FRESH_STANDING }], problems: [] })
    expect(request.text).toBe(text)
  })

  it('gives back the words that the file holds when they have half of a surrogate pair, which no file can hold', async () => {
    const request = await storeRequest(plan, draft('a tower \uD83D. and a bridge'), [])
    expect(request).toMatchObject({ text: 'a tower \uFFFD. and a bridge', said: [{ text: 'a tower \uFFFD.' }, { text: 'and a bridge' }] })
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: FRESH_STANDING }], problems: [] })
  })

  it('keeps who asked and what the request belongs to', async () => {
    const asked = await storeRequest(plan, draft('The gate needs a hinge. Now.', { from: 'agent', by: 'canyon-02', post: 12, line: 0, about: 'canyon/gate' }), [])
    expect(asked).toMatchObject({ from: 'agent', by: 'canyon-02', post: 12, line: 0, about: 'canyon/gate', said: [] })
    const sentence = { request: 7, place: 2, text: 'make "it": taller' }
    const own = await storeRequest(plan, draft('Bring it in.', { from: 'program', line: 7, bring: ['canyon', 'canyon/gate'], said: [sentence, sentence] }), [])
    expect(own).toMatchObject({ from: 'program', line: 7, bring: ['canyon', 'canyon/gate'], said: [sentence, sentence] })
    expect((await readFile(join(plan.dir, 'requests/0002/REQUEST.md'), 'utf8')).match(/text: 'make "it": taller'/g)).toHaveLength(2)
    const given = await storeRequest(plan, draft('Build it.', { team: true, said: [] }), [])
    expect(given).toMatchObject({ team: true, said: [] })
    expect((await readRequests(plan)).requests.map(({ request }) => request)).toEqual([asked, own, given])
  })

  it('copies the pictures under their own names and never two under one name', async () => {
    const pictures = await Promise.all(['a/tower.png', 'b/tower.png', 'c/Tower.PNG', 'd/request.md', 'e/left side.jpg'].map(path => put(path, path)))
    const request = await storeRequest(plan, draft('like these'), pictures)
    expect(request.pictures).toEqual(['tower.png', '2-tower.png', '3-Tower.PNG', '2-request.md', 'left side.jpg'].map(name => `plan/requests/0001/${name}`))
    const kept = await Promise.all(request.pictures.map(path => readFile(join(plan.dir, path.slice('plan/'.length)), 'utf8')))
    expect(kept).toEqual(['a/tower.png', 'b/tower.png', 'c/Tower.PNG', 'd/request.md', 'e/left side.jpg'])
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: FRESH_STANDING }], problems: [] })
  })

  it.each([
    ['Straße.png', 'STRASSE.png'],
    ['οδός.png', 'ΟΔΌΣ.png'],
    ['Zoe\u0308.png', 'ZO\u00CB.png'],
    ['ΐ.png', 'Ϊ\u0301.png'],
  ])('takes %j and %j as one name, as some volumes do', async (first, second) => {
    const pictures = [await put(`a/${first}`, 'first'), await put(`b/${second}`, 'second')]
    const request = await storeRequest(plan, draft('like these'), pictures)
    expect(request.pictures).toEqual([first, `2-${second}`].map(name => `plan/requests/0001/${name}`))
    expect(await Promise.all(request.pictures.map(path => readFile(join(plan.dir, path.slice('plan/'.length)), 'utf8')))).toEqual(['first', 'second'])
  })

  it('names every picture that is not there and keeps nothing', async () => {
    const there = await put('a/tower.png', 'x')
    const missing = join(plan.dir, 'a/bridge.png')
    await expect(storeRequest(plan, draft('like these'), [there, missing, join(plan.dir, 'a')]))
      .rejects.toThrow(`there is no file at ${JSON.stringify(missing)}, ${JSON.stringify(join(plan.dir, 'a'))}`)
    expect(await readdir(plan.dir)).toEqual(['a'])
  })

  it('leaves no folder behind when a picture cannot be copied', async () => {
    // The number put before the second of two equal names makes it longer than a file name may be.
    const name = `${'n'.repeat(251)}.png`
    const pictures = await Promise.all([`a/${name}`, `b/${name}`].map(path => put(path, path)))
    await expect(storeRequest(plan, draft('like these'), pictures)).rejects.toThrow(name)
    expect(await readdir(join(plan.dir, 'requests'))).toEqual([])
    expect((await storeRequest(plan, draft('without pictures'), [])).number).toBe(1)
  })

  it('never gives two calls the same number', async () => {
    const texts = Array.from({ length: 24 }, (_, index) => `request ${index}`)
    const stored = await Promise.all(texts.map(text => storeRequest(plan, draft(text), [])))
    expect(new Set(stored.map(({ number }) => number))).toEqual(new Set(texts.map((_, index) => index + 1)))
    const { requests, problems } = await readRequests(plan)
    expect(problems).toEqual([])
    expect(requests.map(({ request }) => request)).toEqual(stored.toSorted((a, b) => a.number - b.number))
  })

  it('goes on counting past four digits and passes over other names', async () => {
    await mkdir(join(plan.dir, 'requests/9999'), { recursive: true })
    await mkdir(join(plan.dir, 'requests/00012000'))
    expect((await storeRequest(plan, draft('one more'), [])).pictures).toEqual([])
    const last = await storeRequest(plan, draft('and one more'), [])
    expect(last.number).toBe(10_001)
    expect((await readRequests(plan)).requests.map(({ request }) => request.number)).toEqual([10_000, 10_001])
  })

  it('does not count on from a name of more digits than a number is exact for', async () => {
    await mkdir(join(plan.dir, 'requests/90071992547409930'), { recursive: true })
    const request = await storeRequest(plan, draft('a tower'), [])
    expect(request.number).toBe(1)
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: FRESH_STANDING }], problems: [] })
  })

  it('passes on what the file system says when no folder can be made', async () => {
    await mkdir(join(plan.dir, 'requests'))
    vi.mocked(mkdir).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error('no space left'), { code: 'ENOSPC' }))
    await expect(storeRequest(plan, draft('make it taller'), [])).rejects.toThrow('no space left')
    expect(await readdir(join(plan.dir, 'requests'))).toEqual([])
  })
})

describe('storeFiles', () => {
  it('copies files into a new folder of the plan folder, never into one that is there', async () => {
    const files = await Promise.all(['a/tower.png', 'b/tower.png'].map(path => put(path, path)))
    expect(await storeFiles(plan, 'posts/0003-answer', files, 'the answer was not passed on'))
      .toEqual(['plan/posts/0003-answer/tower.png', 'plan/posts/0003-answer/2-tower.png'])
    expect(await storeFiles(plan, 'posts/0003-answer', files.slice(1), 'the answer was not passed on')).toEqual(['plan/posts/0003-answer-2/tower.png'])
    expect(await readFile(join(plan.dir, 'posts/0003-answer/tower.png'), 'utf8')).toBe('a/tower.png')
    expect(await readFile(join(plan.dir, 'posts/0003-answer-2/tower.png'), 'utf8')).toBe('b/tower.png')
  })

  it('makes no folder when there is nothing to copy or a file is not there, and names each that is not', async () => {
    expect(await storeFiles(plan, 'posts/0003-answer', [], 'the answer was not passed on')).toEqual([])
    const there = await put('a/tower.png', 'x')
    const missing = join(plan.dir, 'a/bridge.png')
    await expect(storeFiles(plan, 'posts/0003-answer', [there, missing], 'the answer was not passed on'))
      .rejects.toThrow(`the answer was not passed on, because there is no file at ${JSON.stringify(missing)}: name pictures that exist`)
    expect(await readdir(plan.dir)).toEqual(['a'])
  })

  it('passes on what the file system says when the folder cannot be made', async () => {
    const there = await put('a/tower.png', 'x')
    await expect(storeFiles(plan, `posts/${'n'.repeat(300)}`, [there], 'the answer was not passed on')).rejects.toThrow('ENAMETOOLONG')
  })
})

describe('saveStanding', () => {
  const working: RequestStanding = {
    state: 'given-on',
    thing: 'canyon/left-tower',
    folder: 'game/left-tower-r1',
    answer: 'The crown first.\nThen the door.',
    made: 'A crown of brass.',
    alone: 'it is one door',
    with: 'canyon-02',
    reason: 'waits',
    managers: 2,
    rules: [1],
    left: [{ place: 2, why: 'there is no picture' }],
    gone: [{ place: 3, by: 9 }],
  }

  it('replaces where a request stands as a whole', async () => {
    const request = await storeRequest(plan, draft('make it taller'), [])
    await saveStanding(plan.dir, 1, working)
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: working }], problems: [] })
    await saveStanding(plan.dir, 1, { ...FRESH_STANDING, state: 'done', managers: 3 })
    expect(await readRequests(plan)).toEqual({ requests: [{ request, standing: { ...FRESH_STANDING, state: 'done', managers: 3 } }], problems: [] })
    expect((await readdir(join(plan.dir, 'requests/0001'))).sort()).toEqual(['REQUEST.md', 'STANDING.json'])
  })

  it('keeps what the last of several calls at the same time gave it', async () => {
    await storeRequest(plan, draft('make it taller'), [])
    await Promise.all(Array.from({ length: 12 }, (_, managers) => saveStanding(plan.dir, 1, { ...working, managers })))
    expect((await readRequests(plan)).requests[0]?.standing.managers).toBe(11)
  })

  it('rejects for a request that was never stored', async () => {
    await expect(saveStanding(plan.dir, 4, working)).rejects.toThrow('ENOENT')
  })
})

describe('readRequests', () => {
  it('gives nothing for a plan folder without requests', async () => {
    expect(await readRequests(plan)).toEqual({ requests: [], problems: [] })
  })

  it('says so when the folder of the requests cannot be read', async () => {
    await put('requests', 'a file')
    const { requests, problems } = await readRequests(plan)
    expect(requests).toEqual([])
    expect(problems).toEqual([expect.stringMatching(/^plan\/requests could not be read \(Error: ENOTDIR.*\), so no request is known\.$/)])
  })

  it('names each folder whose request cannot be used and gives the others', async () => {
    const kept = await storeRequest(plan, draft('make it taller'), [])
    const stored = await readFile(join(plan.dir, 'requests/0001/REQUEST.md'), 'utf8')
    await put('requests/0002/tower.png', 'x')
    await mkdir(join(plan.dir, 'requests/0003/REQUEST.md'), { recursive: true })
    await put('requests/0004/REQUEST.md', 'make it taller')
    await put('requests/0005/REQUEST.md', '---\nnumber: 5\nmake it taller')
    await put('requests/0006/REQUEST.md', '---\nnumber: [6\n---\nmake it taller')
    await put('requests/0007/REQUEST.md', '---\njust words\n---\nmake it taller')
    await put('requests/0008/REQUEST.md', stored)
    const wrong = 'number: 9\nat: yesterday\nfrom: nobody\nby: 3\npost: -1\nline: 0.5\nteam: maybe\nabout: [canyon]\nbring: canyon\nsaid: [{ request: 9, place: 1 }]\npictures: [1]'
    await put('requests/0009/REQUEST.md', `---\n${wrong}\n---\nmake it taller`)
    await put('requests/README.md', 'not a request')
    const { requests, problems } = await readRequests(plan)
    expect(requests).toEqual([{ request: kept, standing: FRESH_STANDING }])
    const mend = '. Mend the file or take the folder away; it is read again at the next start.'
    expect(problems).toEqual([
      `plan/requests/0002 was left out: its REQUEST.md is missing${mend}`,
      expect.stringContaining('plan/requests/0003 was left out: its REQUEST.md could not be read (Error: EISDIR'),
      `plan/requests/0004 was left out: its REQUEST.md does not begin with front matter between two \`---\` lines${mend}`,
      `plan/requests/0005 was left out: its REQUEST.md does not begin with front matter between two \`---\` lines${mend}`,
      expect.stringContaining('plan/requests/0006 was left out: its REQUEST.md has front matter that is not valid YAML (YAMLParseError: '),
      `plan/requests/0007 was left out: its REQUEST.md has front matter in which these fields are missing or cannot be used: number, at, from, line, team, bring, expected, said, pictures${mend}`,
      `plan/requests/0008 was left out: its REQUEST.md says \`number: 1\`, which is not the number of its folder${mend}`,
      `plan/requests/0009 was left out: its REQUEST.md has front matter in which these fields are missing or cannot be used: at, from, by, post, line, team, about, bring, expected, said, pictures${mend}`,
    ])
    expect(problems.filter(problem => problem.includes('\n') || !problem.endsWith(mend))).toEqual([])
  })

  it('takes a request as one nobody has looked at when where it stood cannot be read', async () => {
    const stored = [await storeRequest(plan, draft('a tower'), []), await storeRequest(plan, draft('a bridge'), []), await storeRequest(plan, draft('a river'), [])]
    await put('requests/0001/STANDING.json', '{ "state": "done"')
    await put('requests/0002/STANDING.json', '{ "state": "lost", "folder": 2, "with": 1, "managers": "2", "rules": [1], "left": [{ "place": 1 }], "gone": [null] }')
    await mkdir(join(plan.dir, 'requests/0003/STANDING.json'))
    const { requests, problems } = await readRequests(plan)
    expect(requests).toEqual(stored.map(request => ({ request, standing: FRESH_STANDING })))
    expect(problems).toEqual([
      expect.stringContaining('plan/requests/0001/STANDING.json is not valid JSON (SyntaxError: '),
      'plan/requests/0002/STANDING.json has fields that are missing or cannot be used: state, folder, with, managers, left, gone. Request 2 is taken as one that nobody has looked at yet; mend the file before the next start to go on from where it stood.',
      expect.stringContaining('plan/requests/0003/STANDING.json could not be read (Error: EISDIR'),
    ])
  })
})

describe('readUserLine', () => {
  it.each([
    'build this building on the left',
    '  make it taller\n\n- and older \n',
    '',
    '/',
    '/etc/hosts is wrong',
    '/help me',
    '/new-teams build a tower',
    '/stopped working',
    '/constructor of the tower',
    'please /stop canyon',
    '// stop canyon',
  ])('takes %j as a request with the words unchanged', (text) => {
    expect(readUserLine(text)).toEqual({ kind: 'request', team: false, text })
  })

  it('reads a request for a team, with line breaks and spacing inside the words as they were', () => {
    expect(readUserLine('/new-team build this building on the left')).toEqual({ kind: 'request', team: true, text: 'build this building on the left' })
    expect(readUserLine(' \n/New-Team:\n  a tower\n\n    with  a door  \n')).toEqual({ kind: 'request', team: true, text: 'a tower\n\n    with  a door' })
  })

  it('reads what is to be stopped and what is accepted', () => {
    expect(readUserLine('/stop canyon/left-tower')).toEqual({ kind: 'stop', what: 'canyon/left-tower' })
    expect(readUserLine('  /STOP  request 7 ')).toEqual({ kind: 'stop', what: 'request 7' })
    expect(readUserLine('/accept canyon-02')).toEqual({ kind: 'accept', what: 'canyon-02' })
  })

  it.each(['/answer 12 yes, with\na flag', '/answer #12 yes, with\na flag', '/Answer: 0012: yes, with\na flag ', '/answer\n#12, \n yes, with\na flag'])('reads the answer to a post in %j', (text) => {
    expect(readUserLine(text)).toEqual({ kind: 'answer', post: 12, text: 'yes, with\na flag' })
  })

  it.each([
    ['/new-team', '/new-team <what it is to make or change>'],
    ['/new-team: \n ', '/new-team <what it is to make or change>'],
    ['/stop ', '/stop <team, agent or number of a request>'],
    ['/ACCEPT', '/accept <team, agent or number of a request>'],
    ['/answer', '/answer <number of the post> <your answer>'],
    ['/answer 12', '/answer <number of the post> <your answer>'],
    ['/answer yes, with a flag', '/answer <number of the post> <your answer>'],
    ['/answer 0 yes', '/answer <number of the post> <your answer>'],
  ])('says how to write the command when %j lacks what it needs', (text, usage) => {
    expect(() => readUserLine(text)).toThrow(usage)
  })
})

describe('wordsAbout', () => {
  /** A stored request of the user that came in at 14:03 local time, with its sentences. */
  function asked(number: number, text: string, standing: Partial<RequestStanding>, more: Partial<StoredRequest['request']> = {}): StoredRequest {
    const said = sentences(text).map((sentence, index) => ({ request: number, place: index + 1, text: sentence }))
    const at = new Date(2026, 11, 21, 14, 3).toISOString()
    const request = { ...draft(text), number, at, line: number, pictures: [], expected: [], said, ...more }
    return { request, standing: { ...FRESH_STANDING, ...standing } }
  }

  it('gives a team the words about it and about the teams around it, oldest first', () => {
    const requests = [
      asked(12, 'the crown is too small', { thing: 'canyon/left-tower', state: 'done' }),
      asked(7, 'make the towers taller\n\n  and older. ok?\n', { thing: 'canyon', state: 'done' }),
      asked(8, 'more windows', { thing: 'canyon/left-tower/crown' }),
      asked(9, 'a longer bridge', { thing: 'can' }),
      asked(10, 'what is this', {}),
      asked(11, 'The hinge is missing.', { thing: 'canyon', state: 'done' }, { from: 'agent', by: 'gate-01' }),
    ]
    expect(wordsAbout(requests, 'canyon/left-tower', 0)).toBe([
      '- Request 7, 21 December 14:03, about "canyon":',
      '  make the towers taller',
      '',
      '    and older. ok?',
      '- Request 12, 21 December 14:03, about "canyon/left-tower":',
      '  the crown is too small',
    ].join('\n'))
    expect(wordsAbout(requests, 'canyon', 0)).toBe('- Request 7, 21 December 14:03, about "canyon":\n  make the towers taller\n\n    and older. ok?')
    expect(wordsAbout(requests, 'river', 0)).toBeUndefined()
    expect(wordsAbout([], 'canyon', 0)).toBeUndefined()
  })

  it('gives the words the work belongs to, also when they are about a thing inside that of the team', () => {
    const requests = [
      asked(7, 'more windows', { thing: 'canyon/left-tower' }),
      asked(8, 'a longer bridge', { thing: 'bridge' }),
    ]
    expect(wordsAbout(requests, 'canyon', 7)).toBe('- Request 7, 21 December 14:03, about "canyon/left-tower":\n  more windows')
  })

  it('says of words about the thing whether they count for this work', () => {
    const requests = [
      asked(7, 'taller', { thing: 'canyon', state: 'at-work' }),
      asked(8, 'a gate', { thing: 'canyon', state: 'back' }),
      asked(9, 'no gate', { thing: 'canyon', state: 'stopped' }),
      asked(10, 'a red door', { thing: 'canyon', state: 'given-on', with: 'canyon-01' }),
    ]
    expect(wordsAbout(requests, 'canyon', 7, ['canyon-01'])).toBe([
      '- Request 7, 21 December 14:03, about "canyon":',
      '  taller',
      '- Request 8, 21 December 14:03, about "canyon" (it could not be done and is back with the user, so it does not count here):',
      '  a gate',
      '- Request 10, 21 December 14:03, about "canyon":',
      '  a red door',
    ].join('\n'))
    expect(wordsAbout(requests, 'canyon', 0)).toContain('about "canyon" (somebody else is at work on this, so it does not count here yet):\n  taller')
  })

  it('names the pictures that came with the words', () => {
    const request = asked(7, 'like this', { thing: 'canyon', state: 'done' }, { pictures: ['plan/requests/0007/crown.png'] })
    expect(wordsAbout([request], 'canyon', 0)).toBe('- Request 7, 21 December 14:03, about "canyon":\n  like this\n  Came with it: `plan/requests/0007/crown.png`')
  })

  it('never cuts the words', () => {
    const long = `make it ${'very '.repeat(20_000)}tall`
    expect(wordsAbout([asked(7, long, { thing: 'canyon' })], 'canyon', 0)).toContain(long)
  })

  it('gives every team the sentences that hold for all work, and only those', () => {
    const requests = [
      asked(7, 'make the tower taller. no neon anywhere! and\n- all doors are 2 m high', { thing: 'canyon', rules: [2, 4] }),
      asked(9, 'never use blue', { state: 'answered', rules: [1] }),
      asked(10, 'a longer bridge', { thing: 'bridge', rules: [5] }),
    ]
    expect(wordsAbout(requests, 'river', 0)).toBe([
      '- Request 7, 21 December 14:03, about "canyon":',
      '  no neon anywhere! [holds for all work]',
      '  all doors are 2 m high [holds for all work]',
      '- Request 9, 21 December 14:03:',
      '  never use blue [holds for all work]',
    ].join('\n'))
    expect(wordsAbout(requests, 'canyon', 0)).toContain([
      '  make the tower taller. no neon anywhere! [holds for all work] and',
      '  - all doors are 2 m high [holds for all work]',
    ].join('\n'))
  })

  it('says behind a sentence what has become of it', () => {
    const request = asked(7, 'taller. taller. a flag? like the picture', {
      thing: 'canyon',
      state: 'done',
      rules: [2, 3],
      left: [{ place: 1, why: 'n' }, { place: 3, why: ' a tower has\n no flag ' }, { place: 4, why: 'there is no picture' }],
      gone: [{ place: 1, by: 8 }, { place: 4, by: 9 }, { place: 1, by: 10 }],
    })
    expect(wordsAbout([request], 'canyon', 0)).toBe([
      '- Request 7, 21 December 14:03, about "canyon":',
      '  taller. [no longer holds: newer words in request 10] taller. [holds for all work]'
      + ' a flag? [holds for all work] [nobody works on this: a tower has no flag]'
      + ' like the picture [no longer holds: newer words in request 9]',
    ].join('\n'))
  })

  it('says it behind the sentence itself when the number before it on its line has the same characters', () => {
    const request = asked(7, 'how many of each?\n1. 1\n  12) 2\n3. 3 doors. 3', { thing: 'canyon', state: 'done', rules: [2, 3], left: [{ place: 5, why: 'of what' }] })
    expect(wordsAbout([request], 'canyon', 0)).toBe([
      '- Request 7, 21 December 14:03, about "canyon":',
      '  how many of each?',
      '  1. 1 [holds for all work]',
      '    12) 2 [holds for all work]',
      '  3. 3 doors. 3 [nobody works on this: of what]',
    ].join('\n'))
  })

  it('adds a sentence below the words when something is said about it and the words do not hold it', () => {
    const request = asked(7, 'make it taller', { thing: 'canyon', state: 'done', rules: [2] }, {
      said: [{ request: 7, place: 1, text: 'gone from the file' }, { request: 7, place: 2, text: 'no neon' }, { request: 7, place: 3, text: 'make it taller' }],
    })
    expect(wordsAbout([request], 'canyon', 0)).toBe('- Request 7, 21 December 14:03, about "canyon":\n  make it taller\n  no neon [holds for all work]')
  })
})
