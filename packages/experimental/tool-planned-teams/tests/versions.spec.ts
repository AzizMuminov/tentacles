import { execFile } from 'node:child_process'
import type { ExecFileException } from 'node:child_process'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { accept, ACCEPTED_MARK, copyIn, currentOf, discard, lastNumbers, removeLocked, repair, takeNumber, versionsOf } from '../src/versions.ts'

vi.mock('node:child_process', { spy: true })
vi.mock('node:fs/promises', { spy: true })

/** Milliseconds that a case may take: it copies folders and starts commands, which is slow while the machine is busy. */
const TIME = 30_000

const folders: string[] = []

/** Make every folder under a folder writable again, so the test's own folder can be removed. */
async function unlock(folder: string): Promise<void> {
  await chmod(folder, 0o700)
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlock(join(folder, entry.name))
  }
}

afterEach(async () => {
  vi.resetAllMocks()
  for (const folder of folders.splice(0)) {
    await unlock(folder)
    await rm(folder, { recursive: true, force: true })
  }
}, TIME)

/** Write files under a folder, with the folders they lie in. */
async function fill(folder: string, files: Record<string, string>): Promise<void> {
  await mkdir(folder, { recursive: true })
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, file)), { recursive: true })
    await writeFile(join(folder, file), text)
  }
}

/** A run folder with a team's working folder `work/` holding the given files, and a parts folder that does not exist yet. */
async function runFolder(files: Record<string, string>): Promise<{ root: string; from: string; parts: string }> {
  const root = await mkdtemp(join(tmpdir(), 'planned-teams-versions-'))
  folders.push(root)
  await fill(join(root, 'work'), files)
  return { root, from: join(root, 'work'), parts: join(root, 'parts') }
}

/** What an accepted version is kept by where a test does not look at it. */
const PLENTY = { count: 9, inUse: new Set<number>() }

/** Copy the working folder and accept the copy, a number of times. */
async function acceptTimes(times: number, spec: { from: string; parts: string; team: string }): Promise<void> {
  for (let time = 1; time <= times; time += 1) await accept(spec.parts, await copyIn(spec), `line ${time}\n`, PLENTY)
}

async function writable(path: string): Promise<boolean> {
  return ((await lstat(path)).mode & 0o222) !== 0
}

/** What lies in the folder of a team's part, apart from the file that holds the highest number given. */
async function namesIn(parts: string, team: string): Promise<string[]> {
  return (await readdir(join(parts, team))).filter(name => name !== '.last')
}

/** An error of the file system. */
function failure(code: string, words: string): Error {
  return Object.assign(new Error(`${code}: ${words}`), { code })
}

/** Let the removal of a folder, and of whatever its name is the beginning of, fail after some work of the test's own. */
async function failToRemove(folder: string, before: (path: string) => Promise<void> = async () => {}): Promise<void> {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (!String(path).startsWith(folder)) {
      await actual.rm(path, options)
      return
    }
    await before(String(path))
    throw failure('EBUSY', 'resource busy')
  })
}

describe('a copy of a part', { timeout: TIME }, () => {
  it('is the next version, read-only, and leaves the newest accepted one where it is', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two' })
    expect(await copyIn({ from, parts, team: 'render' })).toEqual({ team: 'render', version: 1, before: undefined })
    expect(await currentOf(parts, 'render')).toBeUndefined()
    expect(await namesIn(parts, 'render')).toEqual(['1'])
    expect(await readFile(join(parts, 'render', '1', 'deep', 'b.txt'), 'utf8')).toBe('two')
    for (const path of ['', 'a.txt', 'deep', 'deep/b.txt']) expect(await writable(join(parts, 'render', '1', path))).toBe(false)
    await expect(writeFile(join(parts, 'render', '1', 'new.txt'), 'x')).rejects.toThrow()
    // The team goes on working in its own folder; the version does not change with it.
    await writeFile(join(from, 'a.txt'), 'changed')
    expect(await readFile(join(parts, 'render', '1', 'a.txt'), 'utf8')).toBe('one')
  })

  it('names the version that was the newest accepted one when it was made', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    expect(await copyIn({ from, parts, team: 'render' })).toEqual({ team: 'render', version: 2, before: 1 })
    expect(await copyIn({ from, parts, team: 'render' })).toEqual({ team: 'render', version: 3, before: 1 })
    expect(await currentOf(parts, 'render')).toBe(1)
  })

  it('gets a number of its own when several are made at the same time', async () => {
    const { root, parts } = await runFolder({})
    const texts = ['a', 'b', 'c', 'd', 'e', 'f']
    for (const text of texts) await fill(join(root, text), { 'text.txt': text, 'deep/text.txt': text })
    const made = await Promise.all(texts.map(text => copyIn({ from: join(root, text), parts, team: 'render' })))
    expect(made.map(one => one.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6])
    for (const [index, text] of texts.entries()) {
      const copy = join(parts, 'render', String(made[index]?.version))
      expect(await readdir(copy)).toEqual(['deep', 'text.txt'])
      expect(await readFile(join(copy, 'deep', 'text.txt'), 'utf8')).toBe(text)
    }
  })

  it('never gets a number that another copy had, also when that one was removed or the run was stopped', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const first = await copyIn({ from, parts, team: 'render' })
    await copyIn({ from, parts, team: 'render' })
    await discard(parts, first)
    const third = await copyIn({ from, parts, team: 'render' })
    expect(third.version).toBe(3)
    await discard(parts, third)
    expect((await copyIn({ from, parts, team: 'render' })).version).toBe(4)
    await repair(parts, 'render')
    expect(await namesIn(parts, 'render')).toEqual([])
    expect((await copyIn({ from, parts, team: 'render' })).version).toBe(5)
  })

  it('gets the number after the highest one it finds when the file with the last number is of no use', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    for (const [last, version] of [['', 1], ['many', 2], ['9'.repeat(30), 3], ['1', 4]] as const) {
      await fill(join(parts, 'render'), { '.last': last })
      expect((await copyIn({ from, parts, team: 'render' })).version).toBe(version)
    }
  })

  it('is made beside a folder that somebody else named by a number too long to count on from', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await mkdir(join(parts, 'render', '20261221233000124'), { recursive: true })
    expect((await copyIn({ from, parts, team: 'render' })).version).toBe(1)
    expect(await versionsOf(parts, 'render')).toEqual([1])
    await repair(parts, 'render')
    expect(await namesIn(parts, 'render')).toEqual(['20261221233000124'])
  })

  it('does not take the mark of an accepted version from the team\'s folder', async () => {
    const { root, from, parts } = await runFolder({ 'a.txt': 'one', [ACCEPTED_MARK]: 'made up' })
    await fill(join(root, 'other'), { [`${ACCEPTED_MARK}/a.txt`]: 'made up' })
    await copyIn({ from, parts, team: 'render' })
    await copyIn({ from: join(root, 'other'), parts, team: 'render' })
    expect(await readdir(join(parts, 'render', '1'))).toEqual(['a.txt'])
    expect(await readdir(join(parts, 'render', '2'))).toEqual([])
    expect(await repair(parts, 'render')).toBeUndefined()
  })

  it('can be made of a read-only copy of an older version', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    const candidate = await copyIn({ from: join(parts, 'render', '1'), parts, team: 'render' })
    expect(await readdir(join(parts, 'render', String(candidate.version)))).toEqual(['a.txt'])
    expect(await repair(parts, 'render')).toEqual({ version: 1, line: 'line 1\n' })
  })

  it('holds links as links, and what they name outside of it stays writable', async () => {
    const { root, from, parts } = await runFolder({ 'a.txt': 'one' })
    await fill(join(root, 'shared'), { 'deep/s.txt': 'shared' })
    await symlink('a.txt', join(from, 'link.txt'))
    await symlink(join(root, 'shared'), join(from, 'shared'))
    const candidate = await copyIn({ from, parts, team: 'render' })
    expect(await readlink(join(parts, 'render', '1', 'link.txt'))).toBe('a.txt')
    expect(await readlink(join(parts, 'render', '1', 'shared'))).toBe(join(root, 'shared'))
    for (const path of ['', 'deep', 'deep/s.txt']) expect(await writable(join(root, 'shared', path))).toBe(true)
    await discard(parts, candidate)
    expect(await readFile(join(root, 'shared', 'deep', 's.txt'), 'utf8')).toBe('shared')
  })

  it('names its own files where a link names those of the working folder by their whole path', async () => {
    const { root, from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two' })
    const real = await realpath(from)
    await symlink(join(from, 'a.txt'), join(from, 'deep', 'newest.txt'))
    await symlink(join(real, 'deep'), join(from, 'folder'))
    await symlink(from, join(from, 'deep', 'all'))
    await symlink(from, join(from, 'all'))
    // A folder whose name begins like that of the working folder is another one.
    await symlink(`${from}-other`, join(from, 'other'))
    await copyIn({ from, parts, team: 'render' })
    const copy = join(parts, 'render', '1')
    expect(await readlink(join(copy, 'deep', 'newest.txt'))).toBe(join('..', 'a.txt'))
    expect(await readlink(join(copy, 'folder'))).toBe('deep')
    expect(await readlink(join(copy, 'deep', 'all'))).toBe('..')
    expect(await readlink(join(copy, 'all'))).toBe('.')
    expect(await readlink(join(copy, 'other'))).toBe(`${from}-other`)
    await writeFile(join(from, 'a.txt'), 'changed later')
    expect(await readFile(join(copy, 'deep', 'newest.txt'), 'utf8')).toBe('one')
    expect(await readFile(join(copy, 'folder', 'b.txt'), 'utf8')).toBe('two')
    // The working folder keeps its links.
    expect(await readlink(join(from, 'deep', 'newest.txt'))).toBe(join(from, 'a.txt'))
    expect(root).not.toBe(real)
  })

  it('keeps folders in folders, hidden files and what can be run', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', '.hidden': 'h', 'deep/er/run.sh': '#!/bin/sh\n' })
    await chmod(join(from, 'deep', 'er', 'run.sh'), 0o755)
    await mkdir(join(from, 'empty'))
    await copyIn({ from, parts, team: 'render' })
    expect(await readdir(join(parts, 'render', '1'))).toEqual(['.hidden', 'a.txt', 'deep', 'empty'])
    expect((await lstat(join(parts, 'render', '1', 'deep', 'er', 'run.sh'))).mode & 0o777).toBe(0o555)
  })

  it('is the same where the copy is made without the copy command of macOS', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two', [ACCEPTED_MARK]: 'made up' })
    await symlink('deep', join(from, 'link'))
    const platform = { ...Object.getOwnPropertyDescriptor(process, 'platform') }
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
    try {
      await copyIn({ from, parts, team: 'render' })
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
    expect(await readdir(join(parts, 'render', '1'))).toEqual(['a.txt', 'deep', 'link'])
    expect(await readlink(join(parts, 'render', '1', 'link'))).toBe('deep')
    expect(await readFile(join(parts, 'render', '1', 'deep', 'b.txt'), 'utf8')).toBe('two')
    expect(await writable(join(parts, 'render', '1', 'deep', 'b.txt'))).toBe(false)
  })

  it('is not made of a file or a link, and leaves nothing behind then', async () => {
    const { root, from, parts } = await runFolder({ 'a.txt': 'one' })
    await symlink(from, join(root, 'linked'))
    await expect(copyIn({ from: join(from, 'a.txt'), parts, team: 'render' })).rejects.toThrow('it is not a folder')
    await expect(copyIn({ from: join(root, 'linked'), parts, team: 'render' })).rejects.toThrow('it is not a folder')
    await expect(copyIn({ from: join(root, 'nowhere'), parts, team: 'render' })).rejects.toThrow('it does not exist')
    expect(await versionsOf(parts, 'render')).toEqual([])
    expect(await writable(join(from, 'a.txt'))).toBe(true)
  })

  it('is not made while the folder of its versions leads into the team\'s own folder', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two' })
    await mkdir(parts)
    for (const own of [from, join(from, 'deep')]) {
      await symlink(own, join(parts, 'render'))
      await expect(copyIn({ from, parts, team: 'render' })).rejects.toThrow(`${join(parts, 'render')}, the folder of its versions, leads into it`)
      await unlink(join(parts, 'render'))
    }
    expect(await readdir(from)).toEqual(['a.txt', 'deep'])
    expect(await readdir(join(from, 'deep'))).toEqual(['b.txt'])
    // A folder beside it whose name begins with the same letters is another one.
    await mkdir(`${from}-shop`)
    await symlink(`${from}-shop`, join(parts, 'render'))
    expect((await copyIn({ from, parts, team: 'render' })).version).toBe(1)
  })

  it.skipIf(process.getuid?.() === 0)('that fails says why and leaves nothing behind', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'secret.txt': 'two' })
    await chmod(join(from, 'secret.txt'), 0o000)
    await expect(copyIn({ from, parts, team: 'render' })).rejects.toThrow(/permission denied/i)
    expect(await namesIn(parts, 'render')).toEqual([])
  })

  it.skipIf(process.getuid?.() === 0)('that fails says why in one line, however many files could not be copied', async () => {
    const secrets = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`secret-${index}.txt`, 'x']))
    const { from, parts } = await runFolder(secrets)
    for (const name of Object.keys(secrets)) await chmod(join(from, name), 0o000)
    await expect(copyIn({ from, parts, team: 'render' })).rejects.toThrow(/^[^\n]*permission denied[^\n]*$/i)
  })

  it.runIf(process.platform === 'darwin').each([
    ['cannot be started', { message: 'spawn /bin/cp EAGAIN', code: 'EAGAIN' }, 'the copy command failed: spawn /bin/cp EAGAIN'],
    ['is ended by a signal', { message: 'Command failed: /bin/cp', signal: 'SIGKILL' }, 'the copy command failed: it was ended by SIGKILL'],
  ] as const)('that fails says why also when the copy command %s and prints nothing', async (_, { message, ...more }, reason) => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const failing = (_file: string, _args: string[], done: (error: ExecFileException, stdout: string, stderr: string) => void): void => {
      done(Object.assign(new Error(message), more), '', '')
    }
    // The copy makes no use of the process that `execFile` gives back.
    vi.mocked(execFile).mockImplementationOnce(failing as never)
    await expect(copyIn({ from, parts, team: 'render' })).rejects.toThrow(new Error(reason))
    expect(await namesIn(parts, 'render')).toEqual([])
  })

  it('that fails says why also when what it left cannot be removed', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    vi.mocked(rename).mockRejectedValueOnce(failure('ENOSPC', 'no space left on device'))
    vi.mocked(rm).mockRejectedValueOnce(failure('EBUSY', 'resource busy'))
    await expect(copyIn({ from, parts, team: 'render' })).rejects.toThrow('no space left on device')
    expect((await copyIn({ from, parts, team: 'render' })).version).toBe(3)
    expect(await repair(parts, 'render')).toEqual({ version: 1, line: 'line 1\n' })
    expect(await namesIn(parts, 'render')).toEqual(['1', 'current'])
  })
})

describe('an accepted version', { timeout: TIME }, () => {
  it('is marked, read-only and the newest one', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    expect(await accept(parts, await copyIn({ from, parts, team: 'render' }), 'line 1\n', PLENTY)).toEqual([1])
    expect(await readlink(join(parts, 'render', 'current'))).toBe('1')
    expect(await readFile(join(parts, 'render', 'current', ACCEPTED_MARK), 'utf8')).toBe('line 1\n')
    expect(await readdir(join(parts, 'render', '1'))).toEqual([ACCEPTED_MARK, 'a.txt'])
    for (const path of ['', ACCEPTED_MARK]) expect(await writable(join(parts, 'render', '1', path))).toBe(false)
  })

  it('is marked also when the team\'s own folder holds something under the names that marking uses', async () => {
    const { from, root, parts } = await runFolder({ 'a.txt': 'one', [ACCEPTED_MARK]: 'made up', [`${ACCEPTED_MARK}.new`]: 'made up' })
    await fill(join(root, 'other'), { [`${ACCEPTED_MARK}.new/a.txt`]: 'made up' })
    await accept(parts, await copyIn({ from, parts, team: 'render' }), 'line 1\n', PLENTY)
    await accept(parts, await copyIn({ from: join(root, 'other'), parts, team: 'render' }), 'line 2\n', PLENTY)
    expect(await readdir(join(parts, 'render', '1'))).toEqual([ACCEPTED_MARK, 'a.txt'])
    expect(await readdir(join(parts, 'render', '2'))).toEqual([ACCEPTED_MARK])
    expect(await repair(parts, 'render')).toEqual({ version: 2, line: 'line 2\n' })
  })

  it('takes the place of the oldest one beyond the number kept', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const kept: number[][] = []
    for (let version = 1; version <= 4; version += 1) {
      kept.push(await accept(parts, await copyIn({ from, parts, team: 'render' }), 'line\n', { count: 2, inUse: new Set() }))
    }
    expect(kept).toEqual([[1], [1, 2], [2, 3], [3, 4]])
    expect(await namesIn(parts, 'render')).toEqual(['3', '4', 'current'])
    expect(await currentOf(parts, 'render')).toBe(4)
  })

  it('leaves an older one that is in use until nobody uses it any more', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(4, { from, parts, team: 'render' })
    const fifth = await copyIn({ from, parts, team: 'render' })
    expect(await accept(parts, fifth, 'line\n', { count: 2, inUse: new Set([1]) })).toEqual([1, 4, 5])
    expect(await versionsOf(parts, 'render')).toEqual([1, 4, 5])
    const sixth = await copyIn({ from, parts, team: 'render' })
    expect(await accept(parts, sixth, 'line\n', { count: 2, inUse: new Set() })).toEqual([5, 6])
    expect(await versionsOf(parts, 'render')).toEqual([5, 6])
  })

  it('leaves the one that was the newest until then, even when only one is to be kept', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const kept: number[][] = []
    for (let version = 1; version <= 3; version += 1) {
      kept.push(await accept(parts, await copyIn({ from, parts, team: 'render' }), 'line\n', { count: 1, inUse: new Set() }))
    }
    expect(kept).toEqual([[1], [1, 2], [2, 3]])
    expect(await versionsOf(parts, 'render')).toEqual([2, 3])
  })

  it('does not count or remove a copy that nobody has decided on', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(3, { from, parts, team: 'render' })
    const judged = await copyIn({ from, parts, team: 'render' })
    const fifth = await copyIn({ from, parts, team: 'render' })
    expect(await accept(parts, fifth, 'line\n', { count: 3, inUse: new Set() })).toEqual([2, 3, 5])
    expect(await versionsOf(parts, 'render')).toEqual([2, 3, 4, 5])
    expect(await readFile(join(parts, 'render', String(judged.version), 'a.txt'), 'utf8')).toBe('one')
  })

  it('stays behind a newer one that was accepted before it', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const older = await copyIn({ from, parts, team: 'render' })
    const newer = await copyIn({ from, parts, team: 'render' })
    await accept(parts, newer, 'line 2\n', { count: 1, inUse: new Set() })
    expect(await accept(parts, older, 'line 1\n', { count: 1, inUse: new Set() })).toEqual([1, 2])
    expect(await currentOf(parts, 'render')).toBe(2)
    expect(await repair(parts, 'render')).toEqual({ version: 2, line: 'line 2\n' })
  })

  it('is accepted also when an older one cannot be removed, which the next one makes up for', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(2, { from, parts, team: 'render' })
    const third = await copyIn({ from, parts, team: 'render' })
    await failToRemove(join(parts, 'render', '1'))
    expect(await accept(parts, third, 'line\n', { count: 2, inUse: new Set() })).toEqual([2, 3])
    expect(await currentOf(parts, 'render')).toBe(3)
    vi.resetAllMocks()
    expect(await accept(parts, await copyIn({ from, parts, team: 'render' }), 'line\n', { count: 3, inUse: new Set() })).toEqual([2, 3, 4])
    expect(await namesIn(parts, 'render')).toEqual(['2', '3', '4', 'current'])
  })

  it('is no accepted version any more once some of its files are removed', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'b.txt': 'two' })
    await acceptTimes(2, { from, parts, team: 'render' })
    const third = await copyIn({ from, parts, team: 'render' })
    // What is left when the run is stopped while the oldest one is removed.
    await failToRemove(join(parts, 'render', '1'), async (path) => { await unlink(join(path, 'a.txt')) })
    await accept(parts, third, 'line 3\n', { count: 2, inUse: new Set() })
    expect(await versionsOf(parts, 'render')).toEqual([2, 3])
    vi.resetAllMocks()
    expect(await repair(parts, 'render')).toEqual({ version: 3, line: 'line 3\n' })
    expect(await namesIn(parts, 'render')).toEqual(['2', '3', 'current'])
  })

  it('takes the place of what somebody else made under the name of the link', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await fill(parts, { 'render/current/a.txt': 'a stand-in', 'ground/current': 'a stand-in' })
    for (const team of ['render', 'ground']) {
      const candidate = await copyIn({ from, parts, team })
      expect(candidate).toEqual({ team, version: 1, before: undefined })
      await accept(parts, candidate, 'line\n', PLENTY)
      expect(await readlink(join(parts, team, 'current'))).toBe('1')
      expect(await namesIn(parts, team)).toEqual(['1', 'current'])
    }
  })

  it('is not accepted when its mark cannot be written: the newest one stays, and the copy stays read-only', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    const second = await copyIn({ from, parts, team: 'render' })
    vi.mocked(writeFile).mockRejectedValueOnce(failure('ENOSPC', 'no space left on device'))
    await expect(accept(parts, second, 'line\n', PLENTY)).rejects.toThrow('no space left on device')
    expect(await currentOf(parts, 'render')).toBe(1)
    expect(await writable(join(parts, 'render', '2'))).toBe(false)
    expect(await repair(parts, 'render')).toEqual({ version: 1, line: 'line 1\n' })
  })
})

describe('a copy no judge accepted', { timeout: TIME }, () => {
  it('is removed, and the newest accepted one stays where it is', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two' })
    const first = await copyIn({ from, parts, team: 'render' })
    await discard(parts, first)
    expect(await namesIn(parts, 'render')).toEqual([])
    await acceptTimes(1, { from, parts, team: 'render' })
    await discard(parts, await copyIn({ from, parts, team: 'render' }))
    expect(await namesIn(parts, 'render')).toEqual(['2', 'current'])
    expect(await currentOf(parts, 'render')).toBe(2)
  })

  it('is removed also when another call is faster by a moment, whatever the system answers the slower one', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const candidate = await copyIn({ from, parts, team: 'render' })
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(rename).mockImplementationOnce(async (path, to) => {
      await actual.rename(path, to)
      throw failure('EACCES', 'permission denied')
    })
    await discard(parts, candidate)
    expect(await namesIn(parts, 'render')).toEqual([])
  })

  it('stays where it is when it cannot be removed, with the reason', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const candidate = await copyIn({ from, parts, team: 'render' })
    vi.mocked(rename).mockRejectedValueOnce(failure('EACCES', 'permission denied'))
    await expect(discard(parts, candidate)).rejects.toThrow('permission denied')
    expect(await namesIn(parts, 'render')).toEqual(['1'])
  })
})

describe('a part after a run that was stopped', { timeout: TIME }, () => {
  it('has only its accepted versions, and the newest of them is the current one', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(2, { from, parts, team: 'render' })
    await copyIn({ from, parts, team: 'render' })
    // What is left when the run is stopped while one copy is made and the link is set to another.
    await fill(join(parts, 'render', '4.new'), { [ACCEPTED_MARK]: 'made up' })
    await mkdir(join(parts, 'render', '4'))
    await rm(join(parts, 'render', 'current'))
    await symlink('1', join(parts, 'render', 'current'))
    await symlink('2', join(parts, 'render', 'current.new'))
    expect(await repair(parts, 'render')).toEqual({ version: 2, line: 'line 2\n' })
    expect(await namesIn(parts, 'render')).toEqual(['1', '2', 'current'])
    expect(await currentOf(parts, 'render')).toBe(2)
  })

  it('has only read-only versions, also when the run was stopped while the newest was marked', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(2, { from, parts, team: 'render' })
    await chmod(join(parts, 'render', '2'), 0o755)
    await repair(parts, 'render')
    for (const version of ['1', '2']) expect(await writable(join(parts, 'render', version))).toBe(false)
  })

  it('can be worked on again when a copy of the stopped run cannot be removed, which the next call makes up for', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    for (let time = 1; time <= 2; time += 1) await copyIn({ from, parts, team: 'render' })
    await failToRemove(join(parts, 'render', '2'))
    expect(await repair(parts, 'render')).toEqual({ version: 1, line: 'line 1\n' })
    expect(await namesIn(parts, 'render')).toEqual(['1', '2', 'current'])
    expect(await copyIn({ from, parts, team: 'render' })).toEqual({ team: 'render', version: 4, before: 1 })
    vi.resetAllMocks()
    await repair(parts, 'render')
    expect(await namesIn(parts, 'render')).toEqual(['1', 'current'])
  })

  it('has no version and no link when none was accepted', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await copyIn({ from, parts, team: 'render' })
    await symlink('1', join(parts, 'render', 'current'))
    expect(await repair(parts, 'render')).toBeUndefined()
    expect(await namesIn(parts, 'render')).toEqual([])
    expect(await repair(parts, 'ground')).toBeUndefined()
  })
})

describe('the part of a team with teams inside it', { timeout: TIME }, () => {
  it('has versions of its own beside the folders of those teams', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(2, { from, parts, team: 'canyon/left-tower' })
    expect(await versionsOf(parts, 'canyon')).toEqual([])
    expect(await repair(parts, 'canyon')).toBeUndefined()
    expect(await copyIn({ from, parts, team: 'canyon' })).toEqual({ team: 'canyon', version: 1, before: undefined })
    expect(await copyIn({ from, parts, team: 'canyon/left-tower' })).toEqual({ team: 'canyon/left-tower', version: 3, before: 2 })
    expect(await namesIn(parts, 'canyon')).toEqual(['1', 'left-tower'])
  })

  it('is accepted, discarded and repaired without a change to those teams\' folders', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'canyon/left-tower' })
    const inner = await copyIn({ from, parts, team: 'canyon/left-tower' })
    for (let time = 1; time <= 3; time += 1) {
      await accept(parts, await copyIn({ from, parts, team: 'canyon' }), `line ${time}\n`, { count: 2, inUse: new Set() })
    }
    await discard(parts, await copyIn({ from, parts, team: 'canyon' }))
    await copyIn({ from, parts, team: 'canyon' })
    expect(await repair(parts, 'canyon')).toEqual({ version: 3, line: 'line 3\n' })
    expect(await namesIn(parts, 'canyon')).toEqual(['2', '3', 'current', 'left-tower'])
    expect(await namesIn(parts, 'canyon/left-tower')).toEqual(['1', '2', 'current'])
    expect(await accept(parts, inner, 'line\n', PLENTY)).toEqual([1, 2])
  })
})

describe('reading a parts folder', { timeout: TIME }, () => {
  it('finds no version where there is none', async () => {
    const { parts } = await runFolder({})
    expect(await versionsOf(parts, 'render')).toEqual([])
    expect(await currentOf(parts, 'render')).toBeUndefined()
    await fill(join(parts, 'render'), { '7': 'a file', '08/a.txt': 'no number of ours' })
    await symlink('elsewhere', join(parts, 'render', 'current'))
    expect(await versionsOf(parts, 'render')).toEqual([])
    expect(await currentOf(parts, 'render')).toBeUndefined()
    await fill(join(parts, 'ground'), { 'current/a.txt': 'a folder where the link should be' })
    expect(await currentOf(parts, 'ground')).toBeUndefined()
    expect(await repair(parts, 'ground')).toBeUndefined()
  })

  it('finds the newest accepted version also in the moment in which another one takes its place', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await acceptTimes(1, { from, parts, team: 'render' })
    // What macOS answers for a link that is being replaced.
    const replaced = failure('EINVAL', 'invalid argument, readlink')
    vi.mocked(readlink).mockRejectedValueOnce(replaced).mockRejectedValueOnce(replaced).mockRejectedValueOnce(replaced)
    expect(await copyIn({ from, parts, team: 'render' })).toEqual({ team: 'render', version: 2, before: 1 })
  })

  it('tells the highest number that was given in each place, also in those inside another and where nothing went in', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    expect(await lastNumbers(parts)).toEqual({})
    await acceptTimes(2, { from, parts, team: 'maps' })
    await copyIn({ from, parts, team: 'maps/streets' })
    // The third one came to nothing and is gone, but its number was given.
    await discard(parts, await copyIn({ from, parts, team: 'maps' }))
    await mkdir(join(parts, 'whole', '7'), { recursive: true })
    await fill(join(parts, 'cover'), { 'notes/a.txt': 'a folder without a version' })
    await writeFile(join(parts, 'INDEX.md'), 'maps')
    expect(await lastNumbers(parts)).toEqual({ 'maps': 3, 'maps/streets': 1, 'whole': 7 })
  })

  it('reports what keeps it from reading instead of finding nothing', async () => {
    const { parts } = await runFolder({})
    await fill(parts, { render: 'a file where the folder should be' })
    await expect(versionsOf(parts, 'render')).rejects.toThrow('ENOTDIR')
    await expect(currentOf(parts, 'render')).rejects.toThrow('ENOTDIR')
    await expect(takeNumber(parts, '.a/b')).rejects.toThrow('ENOENT')
    // A number that came to nothing is passed over.
    expect(await takeNumber(parts, '.a')).toBe(2)
  })
})

describe('removing what may be read-only', { timeout: TIME }, () => {
  it('removes folders without write permission and folders that cannot even be read', async () => {
    const { root } = await runFolder({ 'deep/er/a.txt': 'one', 'closed/b.txt': 'two' })
    await chmod(join(root, 'work', 'deep', 'er'), 0o555)
    await chmod(join(root, 'work', 'deep'), 0o555)
    await chmod(join(root, 'work', 'closed'), 0o000)
    await removeLocked(join(root, 'work'))
    expect(await readdir(root)).toEqual([])
  })

  it('removes a link and not what it names, and passes over what does not exist', async () => {
    const { root, from } = await runFolder({ 'a.txt': 'one' })
    await chmod(from, 0o500)
    await symlink(from, join(root, 'link'))
    await removeLocked(join(root, 'link'))
    await removeLocked(join(root, 'nowhere'))
    expect(await readdir(root)).toEqual(['work'])
    expect(await readdir(from)).toEqual(['a.txt'])
    expect((await lstat(from)).mode & 0o777).toBe(0o500)
  })

  it('goes on with the other folders when somebody removes one of them meanwhile', async () => {
    const { root } = await runFolder({ 'one/a.txt': 'one', 'two/b.txt': 'two' })
    for (const name of ['one', 'two']) await chmod(join(root, 'work', name), 0o555)
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    // The first call is for the folder itself, the second for whichever of the two is listed first.
    vi.mocked(chmod).mockImplementationOnce(actual.chmod).mockImplementationOnce(async (path, mode) => {
      await actual.chmod(path, 0o700)
      await actual.rm(path, { recursive: true })
      await actual.chmod(path, mode)
    })
    await removeLocked(join(root, 'work'))
    expect(await readdir(root)).toEqual([])
  })

  it('can be asked for the same folder twice at the same time', async () => {
    const files = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`${index % 4}/${index % 5}/${index}.txt`, 'x']))
    const { from, parts } = await runFolder(files)
    const candidate = await copyIn({ from, parts, team: 'render' })
    await Promise.all([discard(parts, candidate), discard(parts, candidate), discard(parts, candidate)])
    expect(await namesIn(parts, 'render')).toEqual([])
  })
})
