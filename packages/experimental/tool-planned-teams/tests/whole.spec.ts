import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Plan, PlanTeam } from '../src/plan.ts'
import { removeLocked } from '../src/versions.ts'
import { createWhole } from '../src/whole.ts'
import type { Entered, Entering, GoingIn, Whole } from '../src/whole.ts'

import { plainShell } from './plain-shell.ts'

vi.mock('node:fs/promises', { spy: true })

/** Milliseconds that a case may take: it copies folders and starts commands, which is slow while the machine is busy. */
const TIME = 30_000

/** Puts the text of every part into one file, and says of each part that it came in. */
const ALL = 'for part in "$PARTS"/*; do cat "$part/text" >> "$WHOLE/book"; echo "joined $(basename "$part"): its text"; done'

/** Puts only the text of the team that makes the whole into the file. */
const COVER_ONLY = 'cat "$PARTS/cover/text" > "$WHOLE/book"; echo "joined cover: its text"'

const team = (id: string): PlanTeam => ({ id, text: `The ${id}.`, goals: [], part: `work/${id}`, request: undefined })

const planWith = (command: string | undefined): Plan => ({
  project: 'A book.', teams: ['cover', 'index', 'maps', 'maps/old-town'].map(team), notes: [],
  whole: { owner: 'cover', join: command, open: undefined, text: 'The book.' },
})

describe('createWhole', { timeout: TIME }, () => {
  let root: string
  let parts: string
  let plan: Plan
  let warnings: string[]
  let whole: Whole

  const create = (versionsKept = 3): Whole => createWhole({
    shell: plainShell, parts, plan: () => plan, timeoutMs: 20_000, outputChars: 4000, versionsKept, signal: new AbortController().signal,
    warn: (text) => { warnings.push(text) },
  })

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'planned-teams-whole-'))
    parts = join(root, 'parts')
    plan = planWith(ALL)
    warnings = []
    whole = create()
  }, TIME)

  afterEach(async () => {
    vi.resetAllMocks()
    await removeLocked(root)
  }, TIME)

  /** Write this text into the folder a team works in; gives back the folder. */
  const make = async (id: string, text: string): Promise<string> => {
    const folder = join(root, 'work', id.replaceAll('/', '-'))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'text'), `${text}\n`)
    return folder
  }

  /** Hand over the folder of a team with this text in it. */
  const tryEnter = async (id: string, text: string): Promise<Entering> => whole.enter(id, await make(id, text))

  const enter = async (id: string, text: string): Promise<Entered> => {
    const entering = await tryEnter(id, text)
    if (entering.kind !== 'entered') throw new Error(JSON.stringify(entering))
    return entering.entered
  }

  const goIn = (entered: Entered, wanted?: () => boolean): Promise<GoingIn> =>
    whole.goIn(entered, { accepted: '14:02', maker: 'somebody', users: [], account: 'A part.' }, wanted)

  /** Hand over a part that no judge finds anything wrong with. */
  const add = async (id: string, text: string): Promise<Entered> => {
    const entered = await enter(id, text)
    expect((await goIn(entered)).kind).toBe('in')
    return entered
  }

  const read = (path: string): Promise<string> => readFile(join(parts, path), 'utf8')

  /** The folders of joins that are there. */
  const joins = async (): Promise<string[]> => (await readdir(join(parts, 'whole'))).filter(name => /^\d+$/.test(name)).sort()

  /** The functions of the file system as they are, for a test that lets one of them wait or fail. */
  const actual = (): Promise<typeof import('node:fs/promises')> => vi.importActual('node:fs/promises')

  /** A place where a function waits until the test lets it go on. */
  const pauseOf = (): { readonly here: () => Promise<undefined>; readonly reached: Promise<undefined>; readonly end: () => void } => {
    const [reached, end] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()]
    return {
      here: () => {
        reached.resolve(undefined)
        return end.promise
      },
      reached: reached.promise,
      end: () => { end.resolve(undefined) },
    }
  }

  it('joins a version with the newest of every other part, and makes that the newest whole once it goes in', async () => {
    expect(whole.newest()).toBeUndefined()
    const cover = await enter('cover', 'cover 1')
    expect(await read(`whole/${cover.join?.number}/book`)).toBe('cover 1\n')
    expect(whole.newest()).toBeUndefined()
    expect(await goIn(cover)).toMatchObject({ kind: 'in', entry: { team: 'cover', version: 1, account: 'A part.' }, before: undefined })
    expect(whole.newest()).toBe('whole/current')

    const maps = await enter('maps', 'maps 1')
    expect(maps.join?.arrived).toEqual(new Set(['cover', 'maps']))
    // Until it goes in, the newest whole is the one before.
    expect(await read('whole/current/book')).toBe('cover 1\n')
    await goIn(maps)
    expect(await read('whole/current/book')).toBe('cover 1\nmaps 1\n')
    expect(await joins()).toEqual([String(maps.join?.number)])

    expect(await goIn(await enter('maps', 'maps 2'))).toMatchObject({ kind: 'in', entry: { version: 2 }, before: 1 })
  })

  it('leaves nothing of a version that does not go in', async () => {
    await add('cover', 'cover 1')
    const maps = await enter('maps', 'maps 1')
    await whole.leave(maps)
    // Letting go of it again changes nothing: another join could have its number by then.
    await whole.leave(maps)
    expect(existsSync(join(parts, 'maps', '1'))).toBe(false)
    expect(await joins()).toEqual(['1'])
    expect(whole.entries.has('maps')).toBe(false)
  })

  it('runs the command once more when another part got a new version in the meantime', async () => {
    await add('cover', 'cover 1')
    const maps = await enter('maps', 'maps 1')
    await add('index', 'index 1')
    const went = await goIn(maps)
    expect(went).toMatchObject({ kind: 'in' })
    expect(await read('whole/current/book')).toBe('cover 1\nindex 1\nmaps 1\n')
    expect(await joins()).toEqual([String(went.kind === 'in' ? went.join?.number : undefined)])
    expect(await joins()).not.toEqual([String(maps.join?.number)])
  })

  it('does not take a version in when the parts do not go together any more', async () => {
    await add('cover', 'cover 1')
    const maps = await enter('maps', 'maps 1')
    await add('index', 'index 1')
    plan = planWith('echo "two parts have the same page"; exit 3')
    expect(await goIn(maps)).toMatchObject({
      kind: 'failed', command: 'echo "two parts have the same page"; exit 3', output: 'two parts have the same page',
    })
    expect(existsSync(join(parts, 'maps', '1'))).toBe(true)
    await whole.leave(maps)
    expect(existsSync(join(parts, 'maps'))).toBe(true)
    expect(await read('whole/current/book')).toBe('cover 1\nindex 1\n')
    expect(await joins()).toHaveLength(1)
  })

  it('says of a version that another one of the same part went in first', async () => {
    await add('cover', 'cover 1')
    const [first, second] = [await enter('maps', 'maps by one'), await enter('maps', 'maps by another')]
    await goIn(second)
    expect(await goIn(first)).toEqual({ kind: 'overtaken', version: 2 })
    await whole.leave(first)
    expect(await read('maps/current/text')).toBe('maps by another\n')
  })

  it('says so of a version that was still being copied when the other one went in', async () => {
    await add('cover', 'cover 1')
    const { mkdir: makeFolder } = await actual()
    const pause = pauseOf()
    vi.mocked(mkdir).mockImplementation(async (path, options) => {
      if (path === join(parts, 'maps', '1.new')) await pause.here()
      return makeFolder(path, options)
    })
    const copying = enter('maps', 'maps by one')
    await pause.reached
    await add('maps', 'maps by another')
    pause.end()
    expect(await goIn(await copying)).toEqual({ kind: 'overtaken', version: 2 })
  })

  it('says so of a version that was copied while the other one was going in', async () => {
    whole = create(1)
    await add('cover', 'cover 1')
    await add('maps', 'maps 1')
    await add('maps', 'maps 2')
    const [first, { rename: move }, pause] = [await enter('maps', 'maps by one'), await actual(), pauseOf()]
    vi.mocked(rename).mockImplementation(async (from, to) => {
      // The oldest version is removed: `current` names the new one by then.
      if (from === join(parts, 'maps', '1')) await pause.here()
      await move(from, to)
    })
    const going = goIn(first)
    await pause.reached
    expect(await read('maps/current/text')).toBe('maps by one\n')
    const second = await enter('maps', 'maps by another')
    pause.end()
    expect((await going).kind).toBe('in')
    expect(await goIn(second)).toEqual({ kind: 'overtaken', version: 3 })
  })

  it('does not take a version in that is not wanted any more, also when that is so only after the command ran once more', async () => {
    await add('cover', 'cover 1')
    const maps = await enter('maps', 'maps 1')
    expect(await goIn(maps, () => false)).toEqual({ kind: 'unwanted' })
    await add('index', 'index 1')
    const wanted = [true, false]
    expect(await goIn(maps, () => wanted.shift() === true)).toEqual({ kind: 'unwanted' })
    // Nothing is left of either join it was in.
    expect(await joins()).toHaveLength(1)
    await whole.leave(maps)
    expect(existsSync(join(parts, 'maps', '1'))).toBe(false)
    expect(whole.entries.has('maps')).toBe(false)
    expect(await read('whole/current/book')).toBe('cover 1\nindex 1\n')
  })

  it('gives a judge nothing when the command does not say that the part came in', async () => {
    await add('cover', 'cover 1')
    plan = planWith(COVER_ONLY)
    expect(await tryEnter('maps', 'maps 1')).toEqual({ kind: 'not-arrived', command: COVER_ONLY, output: 'joined cover: its text' })
    expect(existsSync(join(parts, 'maps', '1'))).toBe(false)
    expect(await joins()).toEqual(['1'])
  })

  it('gives a judge nothing when parts that came in before no longer do', async () => {
    await add('cover', 'cover 1')
    await add('maps', 'maps 1')
    plan = planWith(`${COVER_ONLY}; echo "joined index"`)
    // The command is the owner's own: a new one has to bring in every part.
    expect(await tryEnter('cover', 'cover 2')).toMatchObject({ kind: 'lost', teams: ['maps'] })
    // For anybody else's part, only what came into the newest whole counts.
    expect(await tryEnter('index', 'index 1')).toMatchObject({ kind: 'lost', teams: ['maps'] })
    expect(await joins()).toHaveLength(1)
  })

  it('says how a command failed, and why a folder could not be copied', async () => {
    plan = planWith('echo "no paper" >&2; exit 2')
    const failed = await tryEnter('cover', 'cover 1')
    expect(failed).toMatchObject({ kind: 'failed', output: 'no paper' })
    expect(JSON.stringify(failed)).toContain('ended with code 2')
    expect(await whole.enter('maps', join(root, 'work', 'nowhere'))).toEqual({ kind: 'not-copied', reason: 'it does not exist' })
  })

  it('takes the newest version of the team that makes the whole as the whole when the plan names no command', async () => {
    plan = planWith(undefined)
    expect((await add('maps', 'maps 1')).join).toBeUndefined()
    expect(whole.newest()).toBeUndefined()
    await add('cover', 'cover 1')
    expect(whole.newest()).toBe('cover/current')
    await whole.leave(await enter('cover', 'cover 2'))
    expect(existsSync(join(parts, 'cover', '2'))).toBe(false)
    expect(await read('cover/current/text')).toBe('cover 1\n')
    plan = { ...plan, whole: undefined }
    expect(whole.newest()).toBeUndefined()
  })

  it('keeps the part of a team inside another one out of the whole: it comes in with the part around it', async () => {
    await add('cover', 'cover 1')
    expect((await add('maps/old-town', 'old town 1')).join).toBeUndefined()
    await add('maps', 'maps 1')
    expect(await read('whole/current/book')).toBe('cover 1\nmaps 1\n')
  })

  it('keeps a version for as long as a judge looks at a whole that holds it', async () => {
    whole = create(1)
    await add('cover', 'cover 1')
    await add('maps', 'maps 1')
    const index = await enter('index', 'index 1')
    await add('maps', 'maps 2')
    expect(await read('maps/1/text')).toBe('maps 1\n')
    await whole.leave(index)
    await add('maps', 'maps 3')
    // The one that was the newest until now stays for one more version.
    expect((await readdir(join(parts, 'maps'))).filter(name => /^\d+$/.test(name)).sort()).toEqual(['2', '3'])
  })

  it('takes a version in although the whole it made cannot be kept, and says so', async () => {
    // A folder under the name of the file that marks a whole as kept.
    plan = planWith(`${ALL}; mkdir -p "$WHOLE.kept/something"`)
    await add('cover', 'cover 1')
    expect(warnings).toEqual([expect.stringContaining('the whole with version 1 of "cover" could not be kept: ')])
    expect(await read('cover/current/text')).toBe('cover 1\n')
    expect(whole.newest()).toBe('cover/current')
    // The next version makes the first whole.
    plan = planWith(ALL)
    await add('maps', 'maps 1')
    expect(whole.newest()).toBe('whole/current')
    expect(await read('whole/current/book')).toBe('cover 1\nmaps 1\n')
  })

  it('leaves the whole before it the newest when the link to the new one cannot be set, and the next version brings both in', async () => {
    await add('cover', 'cover 1')
    const { symlink: link } = await actual()
    vi.mocked(symlink).mockImplementation(async (target, path) => {
      if (path === join(parts, 'whole', 'current.new')) throw new Error('ENOSPC: no space left on device')
      await link(target, path)
    })
    await add('maps', 'maps 1')
    expect(warnings).toEqual(['the whole with version 1 of "maps" could not be kept: ENOSPC: no space left on device'])
    expect(await read('maps/current/text')).toBe('maps 1\n')
    expect(await read('whole/current/book')).toBe('cover 1\n')
    vi.resetAllMocks()
    await add('index', 'index 1')
    expect(await read('whole/current/book')).toBe('cover 1\nindex 1\nmaps 1\n')
    expect(await joins()).toHaveLength(1)
  })

  it('takes nothing in when the version cannot be marked as accepted, and leaves no join of the second run', async () => {
    await add('cover', 'cover 1')
    const maps = await enter('maps', 'maps 1')
    await add('index', 'index 1')
    // The command itself takes the version away, after it has been copied for it.
    const gone = '"$WHOLE/../../maps/1"'
    plan = planWith(`chmod -R u+w ${gone}; rm -r ${gone}; ${ALL}`)
    await expect(goIn(maps)).rejects.toThrow('ENOENT')
    expect(whole.entries.has('maps')).toBe(false)
    expect(await read('whole/current/book')).toBe('cover 1\nindex 1\n')
    expect(await joins()).toHaveLength(1)

    plan = planWith(ALL)
    const again = await enter('maps', 'maps 2')
    await removeLocked(join(parts, 'maps', '2'))
    await expect(goIn(again)).rejects.toThrow('ENOENT')
    // The join it was judged in is the caller's to leave.
    expect(await joins()).toHaveLength(2)
    await whole.leave(again)
    expect(await joins()).toHaveLength(1)
  })

  it('tries a new command with the parts that wait for it, says which of them it leaves out, and keeps nothing of that', async () => {
    await add('cover', 'cover 1')
    const cover = await enter('cover', 'cover 2')
    const waiting = new Map([['index', await make('index', 'index 1')], ['maps', await make('maps', 'maps 1')]])
    const teams = ['index', 'maps']
    expect(await whole.tryWith(cover, waiting)).toEqual({
      command: ALL, output: 'joined cover: its text\njoined index: its text\njoined maps: its text', teams, missing: [],
    })
    plan = planWith(`${COVER_ONLY}; echo "joined maps"`)
    expect(await whole.tryWith(cover, waiting)).toMatchObject({ output: 'joined cover: its text\njoined maps', teams, missing: ['index'] })
    plan = planWith('echo "no paper"; exit 3')
    const failed = await whole.tryWith(cover, waiting)
    expect(failed).toMatchObject({ command: 'echo "no paper"; exit 3', teams, missing: teams })
    expect(failed?.output).toMatch(/^It ended with code 3 after \d+ seconds?\.\nno paper$/)
    plan = planWith(undefined)
    expect(await whole.tryWith(cover, waiting)).toBeUndefined()
    for (const team of teams) expect((await readdir(join(parts, team))).filter(name => name !== '.last')).toEqual([])
    // What is there is the newest whole and the one the new version was judged in.
    expect(await joins()).toEqual(['1', '2'])
    expect([...whole.entries.keys()]).toEqual(['cover'])
  })

  it('tries nothing when the folder of a part that waits is gone, and leaves no copy of the others', async () => {
    await add('cover', 'cover 1')
    const cover = await enter('cover', 'cover 2')
    const waiting = new Map([['index', await make('index', 'index 1')], ['maps', join(root, 'work', 'nowhere')]])
    await expect(whole.tryWith(cover, waiting)).rejects.toThrow('it does not exist')
    expect(existsSync(join(parts, 'index', '1'))).toBe(false)
    expect(whole.busy).toBe(false)
    expect((await goIn(cover)).kind).toBe('in')
  })

  it('reads back what was accepted before the run was stopped, and removes what no judge decided on', async () => {
    await add('cover', 'cover 1')
    await add('maps', 'maps 1')
    await enter('index', 'index 1')
    whole = create()
    expect(whole.entries.size).toBe(0)
    await whole.restore({})
    expect([...whole.entries.values()].map(({ team: id, version, account }) => [id, version, account]))
      .toEqual([['cover', 1, 'A part.'], ['maps', 1, 'A part.']])
    expect(whole.newest()).toBe('whole/current')
    expect(existsSync(join(parts, 'index', '1'))).toBe(false)
    expect(await joins()).toHaveLength(1)
    // What came into the whole before still has to.
    plan = planWith(`${COVER_ONLY}; echo "joined index"`)
    expect(await tryEnter('index', 'index 1')).toMatchObject({ kind: 'lost', teams: ['maps'] })
  })
})
