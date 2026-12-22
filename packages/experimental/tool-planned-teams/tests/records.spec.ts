import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createRecords } from '../src/records.ts'
import type { Records } from '../src/records.ts'

describe('createRecords', () => {
  let folder: string
  let failures: string[]
  let records: Records

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'records-'))
    failures = []
    records = createRecords((path) => { failures.push(path) })
  })

  afterEach(async () => {
    await records.settled()
    await rm(folder, { recursive: true, force: true })
  })

  it('makes the folders a file lies in, and adds texts in the order of the calls', async () => {
    const path = join(folder, 'results', 'maps-01', 'streets.md')
    records.append(path, 'one\n')
    records.append(path, 'two\n')
    await records.settled()
    expect(await readFile(path, 'utf8')).toBe('one\ntwo\n')
  })

  it('writes only the newest content of a file that is replaced several times, and leaves no other file behind', async () => {
    const page = join(folder, 'PAGE.md')
    records.replace(page, 'first')
    records.append(join(folder, 'log.md'), 'between')
    records.replace(page, 'second')
    await records.settled()
    expect(await readFile(page, 'utf8')).toBe('second')
    expect((await readdir(folder)).sort()).toEqual(['PAGE.md', 'log.md'])
  })

  it('writes the newest content after everything that was asked for before it', async () => {
    const page = join(folder, 'PAGE.md')
    const log = join(folder, 'log.md')
    records.replace(page, 'first')
    records.append(log, 'one\n')
    records.replace(page, 'second')
    // What is asked for after the call is not waited for.
    const before = records.settled()
    records.append(log, 'two\n')
    await before
    expect(await readFile(page, 'utf8')).toBe('second')
    expect((await readFile(log, 'utf8')).startsWith('one\n')).toBe(true)
  })

  it('replaces a file again after it was written', async () => {
    const page = join(folder, 'PAGE.md')
    records.replace(page, 'first')
    await records.settled()
    records.replace(page, 'second')
    await records.settled()
    expect(await readFile(page, 'utf8')).toBe('second')
  })

  it('reports a write that failed and makes the writes after it', async () => {
    await writeFile(join(folder, 'file'), '')
    await mkdir(join(folder, 'taken'))
    records.append(join(folder, 'file', 'inside.md'), 'nowhere')
    records.replace(join(folder, 'taken'), 'a folder has this name')
    records.append(join(folder, 'log.md'), 'after')
    await records.settled()
    expect(failures).toEqual([join(folder, 'file', 'inside.md'), join(folder, 'taken')])
    expect(await readFile(join(folder, 'log.md'), 'utf8')).toBe('after')
  })
})
