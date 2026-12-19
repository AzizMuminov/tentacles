import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { accept, ACCEPTED_MARK, currentOf, putIn, repair, takeOut, versionsOf } from '../src/versions.ts'

const folders: string[] = []

/** Make every folder under a folder writable again, so the test's own folder can be removed. */
async function unlock(folder: string): Promise<void> {
  await chmod(folder, 0o700)
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlock(join(folder, entry.name))
  }
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await unlock(folder)
    await rm(folder, { recursive: true, force: true })
  }
})

/** A run folder with a team's working folder `work/` holding the given files, and an empty parts folder. */
async function runFolder(files: Record<string, string>): Promise<{ from: string; parts: string }> {
  const root = await mkdtemp(join(tmpdir(), 'planned-teams-versions-'))
  folders.push(root)
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, 'work', file, '..'), { recursive: true })
    await writeFile(join(root, 'work', file), text)
  }
  return { from: join(root, 'work'), parts: join(root, 'parts') }
}

describe('versions of a part', () => {
  it('copies the working folder as version 1, read-only, and puts it in the whole', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', 'deep/b.txt': 'two' })
    const candidate = await putIn({ from, parts, team: 'render' })
    expect(candidate).toEqual({ team: 'render', version: 1, before: undefined })
    expect(await readlink(join(parts, 'render', 'current'))).toBe('1')
    expect(await readFile(join(parts, 'render', 'current', 'deep', 'b.txt'), 'utf8')).toBe('two')
    expect((await lstat(join(parts, 'render', '1', 'a.txt'))).mode & 0o222).toBe(0)
    expect((await lstat(join(parts, 'render', '1', 'deep'))).mode & 0o222).toBe(0)
    await expect(writeFile(join(parts, 'render', '1', 'new.txt'), 'x')).rejects.toThrow()
    // The team goes on working in its own folder; the version does not move with it.
    await writeFile(join(from, 'a.txt'), 'changed')
    expect(await readFile(join(parts, 'render', '1', 'a.txt'), 'utf8')).toBe('one')
  })

  it('takes a copy out again: the version before is back in the whole and the copy is gone', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    const first = await putIn({ from, parts, team: 'render' })
    await accept(parts, first, 'line 1\n', 3)
    await writeFile(join(from, 'a.txt'), 'two')
    const second = await putIn({ from, parts, team: 'render' })
    expect(second).toEqual({ team: 'render', version: 2, before: 1 })
    expect(await currentOf(parts, 'render')).toBe(2)
    await takeOut(parts, second)
    expect(await currentOf(parts, 'render')).toBe(1)
    expect(await versionsOf(parts, 'render')).toEqual([1])
  })

  it('leaves no link when the first copy of a part is taken out', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await takeOut(parts, await putIn({ from, parts, team: 'render' }))
    expect(await currentOf(parts, 'render')).toBeUndefined()
    expect(await readdir(join(parts, 'render'))).toEqual([])
  })

  it('marks an accepted version, keeps it read-only and removes the oldest beyond the number kept', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    for (let version = 1; version <= 4; version += 1) {
      const kept = await accept(parts, await putIn({ from, parts, team: 'render' }), `line ${version}\n`, 2)
      expect(kept).toEqual(version === 1 ? [1] : [version - 1, version])
    }
    expect(await versionsOf(parts, 'render')).toEqual([3, 4])
    expect(await currentOf(parts, 'render')).toBe(4)
    expect(await readFile(join(parts, 'render', '4', ACCEPTED_MARK), 'utf8')).toBe('line 4\n')
    expect((await lstat(join(parts, 'render', '4'))).mode & 0o222).toBe(0)
  })

  it('never removes the version in the whole, also when one version is kept', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await accept(parts, await putIn({ from, parts, team: 'render' }), 'line 1\n', 1)
    expect(await accept(parts, await putIn({ from, parts, team: 'render' }), 'line 2\n', 1)).toEqual([2])
    expect(await versionsOf(parts, 'render')).toEqual([2])
    expect(await currentOf(parts, 'render')).toBe(2)
  })

  it('does not take a mark of its own from the team\'s folder', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one', [ACCEPTED_MARK]: 'made up' })
    await putIn({ from, parts, team: 'render' })
    expect(await repair(parts, 'render')).toBeUndefined()
    expect(await versionsOf(parts, 'render')).toEqual([])
  })

  it('copies a link as a link and does not follow it', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await symlink('a.txt', join(from, 'link.txt'))
    await putIn({ from, parts, team: 'render' })
    expect(await readlink(join(parts, 'render', '1', 'link.txt'))).toBe('a.txt')
  })

  it('copies folders in folders, keeps what can be run runnable and leaves the working folder writable', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await mkdir(join(from, 'deep', 'er'), { recursive: true })
    await writeFile(join(from, 'deep', 'er', 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
    await putIn({ from, parts, team: 'render' })
    const copy = join(parts, 'render', '1', 'deep', 'er', 'run.sh')
    expect(await readFile(copy, 'utf8')).toBe('#!/bin/sh\n')
    expect((await lstat(copy)).mode & 0o777).toBe(0o555)
    await writeFile(join(from, 'deep', 'er', 'run.sh'), 'changed')
    expect(await readFile(copy, 'utf8')).toBe('#!/bin/sh\n')
  })

  it('refuses a working folder that is a file or a link, and leaves nothing behind', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await symlink(from, join(parts, '..', 'linked'))
    await expect(putIn({ from: join(from, 'a.txt'), parts, team: 'render' })).rejects.toThrow('it is not a folder')
    await expect(putIn({ from: join(parts, '..', 'linked'), parts, team: 'render' })).rejects.toThrow('it is not a folder')
    expect(await versionsOf(parts, 'render')).toEqual([])
    expect((await lstat(join(from, 'a.txt'))).mode & 0o222).not.toBe(0)
  })

  it('leaves nothing behind when the working folder does not exist', async () => {
    const { parts } = await runFolder({})
    await expect(putIn({ from: join(parts, '..', 'nowhere'), parts, team: 'render' })).rejects.toThrow()
    expect(await versionsOf(parts, 'render')).toEqual([])
    expect(await currentOf(parts, 'render')).toBeUndefined()
  })

  it('repairs a part after a stopped run: an undecided copy is removed and the newest accepted version is in the whole', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await accept(parts, await putIn({ from, parts, team: 'render' }), 'line 1\n', 3)
    await accept(parts, await putIn({ from, parts, team: 'render' }), 'line 2\n', 3)
    await putIn({ from, parts, team: 'render' })
    expect(await currentOf(parts, 'render')).toBe(3)
    expect(await repair(parts, 'render')).toEqual({ version: 2, line: 'line 2\n' })
    expect(await versionsOf(parts, 'render')).toEqual([1, 2])
    expect(await currentOf(parts, 'render')).toBe(2)
  })

  it('repairs a part that has no accepted version to no version at all, and a team without a folder to nothing', async () => {
    const { from, parts } = await runFolder({ 'a.txt': 'one' })
    await putIn({ from, parts, team: 'render' })
    expect(await repair(parts, 'render')).toBeUndefined()
    expect(await currentOf(parts, 'render')).toBeUndefined()
    expect(await repair(parts, 'ground')).toBeUndefined()
  })
})
