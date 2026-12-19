/**
 * The pictures critics took of a result, and other files they made that show it, kept so that the next critic of
 * the same work can set the result beside them: one folder per review with the copies and a list of what each
 * shows.
 * @module
 */

import { copyFile, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'

/** File in a review's picture folder that lists each copy and what it shows. */
export const PICTURES_FILE = 'PICTURES.md'

const PICTURE_FILE = /\.(png|jpe?g|webp|gif)$/i

/** A picture or other file a critic names in its verdict. */
export interface JudgePicture {
  /** Path of the file; a relative one is read from the working folder. */
  readonly path: string
  /** What the picture shows and from where, in the critic's words. */
  readonly shows: string
}

/** A picture kept in a review's folder. */
export interface KeptPicture {
  /** Name of the copy in the folder. */
  readonly file: string
  readonly shows: string
}

/** One review's picture folder as a later critic is pointed to it. */
export interface PictureFolder {
  /** Absolute path of the folder. */
  readonly dir: string
  readonly pictures: readonly KeptPicture[]
}

/**
 * Whether a file lies in a folder, links followed.
 * @param folder - the folder.
 * @param file - the file.
 * @returns false also when either does not exist.
 */
async function inside(folder: string, file: string): Promise<boolean> {
  const [root, real] = await Promise.all([realpath(folder), realpath(file)].map(async found => found.catch(() => undefined)))
  return root !== undefined && real !== undefined && real.startsWith(`${root}${sep}`)
}

/**
 * Copy the files a critic named into a review's folder and list them in {@link PICTURES_FILE}. A picture is kept
 * from any path, every other file only from inside `from`: the copy is made with the host's access to files, and
 * a critic's own may be narrower. A named file that does not exist or is larger than `maxBytes` is left out, as is
 * every file after the first `keep`. No folder is made when nothing is kept.
 * @param spec - `from`: the working folder, which a relative path is read from; `to`: the review's folder;
 * `pictures`: what the critic named; `keep`: the most files kept; `maxBytes`: the largest file kept.
 * @returns the copies made, and one line per named file that was left out, saying why.
 */
export async function storePictures(spec: {
  readonly from: string
  readonly to: string
  readonly pictures: readonly JudgePicture[]
  readonly keep: number
  readonly maxBytes: number
}): Promise<{ kept: KeptPicture[]; skipped: string[] }> {
  const kept: KeptPicture[] = []
  const sources: string[] = []
  const skipped: string[] = []
  for (const picture of spec.pictures) {
    if (kept.length >= spec.keep) {
      skipped.push(`${picture.path}: more than ${spec.keep} files were named`)
      continue
    }
    const source = resolve(spec.from, picture.path)
    const size = await stat(source).then(found => found.isFile() ? found.size : undefined, () => undefined)
    if (size === undefined) {
      skipped.push(`${picture.path}: no such file`)
      continue
    }
    if (!PICTURE_FILE.test(picture.path) && !await inside(spec.from, source)) {
      skipped.push(`${picture.path}: a file that is not a picture is kept only from inside the working folder`)
      continue
    }
    if (size > spec.maxBytes) {
      skipped.push(`${picture.path}: ${size} bytes, more than the ${spec.maxBytes} a kept file may have`)
      continue
    }
    const plain = basename(source).replaceAll(/[^a-z0-9._-]/gi, '_')
    const file = kept.some(other => other.file === plain) ? `${kept.length + 1}-${plain}` : plain
    kept.push({ file, shows: picture.shows })
    sources.push(source)
  }
  if (kept.length === 0) return { kept, skipped }
  await mkdir(spec.to, { recursive: true })
  for (const [index, picture] of kept.entries()) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- one source was pushed with each kept picture
    await copyFile(sources[index]!, join(spec.to, picture.file))
  }
  await writeFile(join(spec.to, PICTURES_FILE), [
    ...kept.map(picture => `- ${picture.file}: ${picture.shows}`),
    ...skipped.map(line => `Left out: ${line}`),
    '',
  ].join('\n'))
  return { kept, skipped }
}
