import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ACCEPTED_FILE, PICTURES_FILE, readAccepted, readPictures, reviewFolder, storePictures } from '../src/pictures.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

/** A run folder holding the given files, each with the given number of bytes. */
async function runFolder(files: Record<string, number>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'planned-teams-pictures-'))
  folders.push(root)
  for (const [file, bytes] of Object.entries(files)) {
    await mkdir(join(root, file, '..'), { recursive: true })
    await writeFile(join(root, file), 'x'.repeat(bytes))
  }
  return root
}

describe('reviewFolder', () => {
  it('names one folder per review of a place, under its team', () => {
    expect(reviewFolder('render', 'render-01', 1, true)).toBe('pictures/render/render-01/1-reached')
    expect(reviewFolder('render', 'render-02/wall maker', 2, false)).toBe('pictures/render/render-02/wall_maker/2-open')
  })
})

describe('storePictures', () => {
  it('copies the named pictures and lists what each shows', async () => {
    const from = await runFolder({ 'shots/street-noon.png': 10, 'roofs.jpg': 10 })
    const to = join(from, 'plan/results/pictures/render/render-01/1-reached')
    const stored = await storePictures({
      from, to, keep: 6, maxBytes: 100,
      pictures: [{ path: 'shots/street-noon.png', shows: 'the street from the start position' }, { path: join(from, 'roofs.jpg'), shows: 'the roofs from above' }],
    })
    expect(stored).toEqual({
      kept: [{ file: 'street-noon.png', shows: 'the street from the start position' }, { file: 'roofs.jpg', shows: 'the roofs from above' }],
      skipped: [],
    })
    expect((await readdir(to)).sort()).toEqual([PICTURES_FILE, 'roofs.jpg', 'street-noon.png'])
    expect(await readFile(join(to, PICTURES_FILE), 'utf8')).toBe('- street-noon.png: the street from the start position\n- roofs.jpg: the roofs from above\n')
    expect(await readPictures(to)).toEqual(stored.kept)
  })

  it('leaves out a file that is missing, too large or beyond the count, and says why', async () => {
    const from = await runFolder({ 'a.png': 100, 'b.png': 10, 'c.png': 10, 'big.png': 500, 'dir.png/x': 1 })
    const to = join(from, 'out')
    const stored = await storePictures({
      from, to, keep: 2, maxBytes: 100,
      pictures: ['gone.png', 'big.png', 'dir.png', 'a.png', 'b.png', 'c.png'].map(path => ({ path, shows: path })),
    })
    expect(stored.kept.map(picture => picture.file)).toEqual(['a.png', 'b.png'])
    expect(stored.skipped).toEqual([
      'gone.png: no such file',
      'big.png: 500 bytes, more than the 100 a kept file may have',
      'dir.png: no such file',
      'c.png: more than 2 files were named',
    ])
  })

  it('keeps a file that is no picture from inside the working folder, and a picture from anywhere', async () => {
    const from = await runFolder({ 'out/residuals.csv': 10, 'proof.log': 10 })
    const elsewhere = await runFolder({ 'secret.txt': 10, 'plot.png': 10 })
    await symlink(join(elsewhere, 'secret.txt'), join(from, 'linked.txt'))
    const stored = await storePictures({
      from, to: join(from, 'kept'), keep: 6, maxBytes: 100,
      pictures: ['out/residuals.csv', join(from, 'proof.log'), join(elsewhere, 'secret.txt'), 'linked.txt', join(elsewhere, 'plot.png')]
        .map(path => ({ path, shows: 'what it shows' })),
    })
    expect(stored.kept.map(picture => picture.file)).toEqual(['residuals.csv', 'proof.log', 'plot.png'])
    expect(stored.skipped).toEqual([
      `${join(elsewhere, 'secret.txt')}: a file that is not a picture is kept only from inside the working folder`,
      'linked.txt: a file that is not a picture is kept only from inside the working folder',
    ])
  })

  it('keeps nothing but pictures when the working folder is not there', async () => {
    const elsewhere = await runFolder({ 'table.csv': 10, 'plot.png': 10 })
    const stored = await storePictures({
      from: join(elsewhere, 'gone'), to: join(elsewhere, 'kept'), keep: 6, maxBytes: 100,
      pictures: ['table.csv', 'plot.png'].map(file => ({ path: join(elsewhere, file), shows: 'what it shows' })),
    })
    expect(stored.kept.map(picture => picture.file)).toEqual(['plot.png'])
    expect(stored.skipped).toEqual([
      `${join(elsewhere, 'table.csv')}: a file that is not a picture is kept only from inside the working folder`,
    ])
  })

  it('makes no folder and leaves nothing out when a judge named no file', async () => {
    const from = await runFolder({})
    const stored = await storePictures({ from, to: join(from, 'out'), keep: 6, maxBytes: 100, pictures: [] })
    expect(stored).toEqual({ kept: [], skipped: [] })
    expect(await readdir(from)).toEqual([])
  })

  it('makes no folder when nothing is kept', async () => {
    const from = await runFolder({})
    const stored = await storePictures({ from, to: join(from, 'out'), keep: 6, maxBytes: 100, pictures: [{ path: 'gone.png', shows: 'nothing' }] })
    expect(stored.kept).toEqual([])
    expect(await readdir(from)).toEqual([])
    expect(await readPictures(join(from, 'out'))).toEqual([])
  })

  it('keeps two pictures of the same name under two names', async () => {
    const from = await runFolder({ 'one/shot.png': 1, 'two/shot.png': 2 })
    const stored = await storePictures({
      from, to: join(from, 'out'), keep: 6, maxBytes: 100,
      pictures: [{ path: 'one/shot.png', shows: 'first' }, { path: 'two/shot.png', shows: 'second' }],
    })
    expect(stored.kept.map(picture => picture.file)).toEqual(['shot.png', '2-shot.png'])
    expect(await readFile(join(from, 'out', '2-shot.png'), 'utf8')).toBe('xx')
  })
})

describe('readAccepted', () => {
  it('reads the folder a team\'s pointer names, and nothing while the team has none', async () => {
    const results = await runFolder({})
    expect(await readAccepted(results, 'render')).toBeUndefined()
    await mkdir(join(results, 'pictures/render'), { recursive: true })
    await writeFile(join(results, 'pictures/render', ACCEPTED_FILE), 'pictures/render/render-01/2-reached\n')
    expect(await readAccepted(results, 'render')).toBe('pictures/render/render-01/2-reached')
    expect(await readAccepted(results, 'core')).toBeUndefined()
  })

  it('takes a pointer that a stopped run left empty for none', async () => {
    const results = await runFolder({ [join('pictures/render', ACCEPTED_FILE)]: 0 })
    expect(await readAccepted(results, 'render')).toBeUndefined()
  })
})
