import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { workCopy } from '../src/copies.ts'
import { removeLocked } from '../src/versions.ts'

describe('workCopy', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'planned-teams-copy-'))
  })

  afterEach(() => removeLocked(root))

  /** A read-only folder with a file and a link in a folder, as an accepted version is. */
  const locked = async (): Promise<string> => {
    const from = join(root, 'version')
    await mkdir(join(from, 'sheets'), { recursive: true })
    await writeFile(join(from, 'sheets', 'one'), 'streets')
    await symlink('one', join(from, 'sheets', 'newest'))
    await chmod(join(from, 'sheets', 'one'), 0o444)
    await chmod(join(from, 'sheets'), 0o555)
    await chmod(from, 0o555)
    return from
  }

  it('makes a folder that can be written into from one that cannot, with links as they are', async () => {
    const to = join(root, 'work', 'maps')
    await workCopy(await locked(), to)
    await writeFile(join(to, 'sheets', 'one'), 'more streets')
    await writeFile(join(to, 'sheets', 'two'), 'the river')
    expect(await readlink(join(to, 'sheets', 'newest'))).toBe('one')
    expect(await readFile(join(root, 'version', 'sheets', 'one'), 'utf8')).toBe('streets')
    expect(await readdir(join(root, 'work'))).toEqual(['maps'])
  })

  it('copies what a link to a folder names', async () => {
    await locked()
    await symlink('version', join(root, 'current'))
    await workCopy(join(root, 'current'), join(root, 'maps'))
    expect((await lstat(join(root, 'maps'))).isDirectory()).toBe(true)
    expect(await readFile(join(root, 'maps', 'sheets', 'one'), 'utf8')).toBe('streets')
  })

  it('makes an empty folder from nothing', async () => {
    await workCopy(undefined, join(root, 'work', 'maps'))
    expect(await readdir(join(root, 'work', 'maps'))).toEqual([])
  })

  it('takes nothing over from a copy that was cut off', async () => {
    await mkdir(join(root, 'maps.part'))
    await writeFile(join(root, 'maps.part', 'half'), '')
    await workCopy(await locked(), join(root, 'maps'))
    expect(await readdir(join(root, 'maps'))).toEqual(['sheets'])
    expect((await readdir(root)).sort()).toEqual(['maps', 'version'])
  })

  it('leaves a folder alone that has something in it', async () => {
    await mkdir(join(root, 'maps'))
    await writeFile(join(root, 'maps', 'mine'), 'kept')
    await expect(workCopy(await locked(), join(root, 'maps'))).rejects.toThrow()
    expect(await readdir(join(root, 'maps'))).toEqual(['mine'])
  })
})
