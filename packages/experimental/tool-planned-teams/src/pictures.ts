/**
 * The pictures judges took of a result, and other files they made that show it, kept under the plan's
 * `results/pictures/` so that the next judge of the same part can set the result beside them: one folder per
 * review with the copies and a list of what each shows, and one pointer per team to the newest folder of an
 * accepted result.
 * @module
 */

import { copyFile, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'

/** File in a review's picture folder that lists each copy and what it shows. */
export const PICTURES_FILE = 'PICTURES.md'

/** File in a team's picture folder that names the newest folder of an accepted result. */
export const ACCEPTED_FILE = 'ACCEPTED'

/** File names taken as pictures. */
export const PICTURE_FILE = /\.(png|jpe?g|webp|gif)$/i

/** A picture a judge names in its report. */
export interface JudgePicture {
  /** Path of the file, absolute or from the run's working directory. */
  readonly path: string
  /** What the picture shows and from where, in the judge's words. */
  readonly shows: string
}

/** A picture kept in a review's folder. */
export interface KeptPicture {
  /** Name of the copy in the folder. */
  readonly file: string
  readonly shows: string
}

/** One review's picture folder as a later judge is pointed to it. */
export interface PictureFolder {
  /** Path of the folder as agents of the run write it. */
  readonly dir: string
  readonly pictures: readonly KeptPicture[]
}

/**
 * The picture folder of one review, relative to the plan's `results/`.
 * @param team - id of the maker's team.
 * @param seat - the maker's name, a path of agent names.
 * @param review - which review of that maker this is, counted from 1.
 * @param reached - whether the judge found every expected result reached.
 * @returns the folder path with `/` separators.
 */
export function reviewFolder(team: string, seat: string, review: number, reached: boolean): string {
  const place = seat.split('/').map(part => part.replaceAll(/[^a-z0-9-]/gi, '_')).join('/')
  return `pictures/${team}/${place}/${review}-${reached ? 'reached' : 'open'}`
}

/* jscpd:ignore-start -- tool-hire keeps its critics' pictures the same way, apart from paths and the left-out lines;
 * a shared package waits for a third user. */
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
 * Copy the files a judge named into a review's folder and list them in {@link PICTURES_FILE}. A picture is kept
 * from any path, every other file only from inside `from`: the copy is made with the host's access to files, and
 * a judge's own may be narrower. A named file that does not exist or is larger than `maxBytes` is left out, as is
 * every file after the first `keep`. No folder is made when nothing is kept.
 * @param spec - `from`: the working folder, which a relative path is read from; `to`: the review's folder;
 * `pictures`: what the judge named; `keep`: the most files kept; `maxBytes`: the largest file kept.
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
    const source = isAbsolute(picture.path) ? picture.path : join(spec.from, picture.path)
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
  await writeFile(join(spec.to, PICTURES_FILE), `${kept.map(picture => `- ${picture.file}: ${picture.shows}`).join('\n')}\n`)
  return { kept, skipped }
}
/* jscpd:ignore-end */

/**
 * The pictures kept in a review's folder.
 * @param folder - path of the folder.
 * @returns the pictures its {@link PICTURES_FILE} lists; none when the folder or the file does not exist.
 */
export async function readPictures(folder: string): Promise<KeptPicture[]> {
  let text: string
  try {
    text = await readFile(join(folder, PICTURES_FILE), 'utf8')
  } catch {
    // A review that kept no picture made no folder.
    return []
  }
  return text.split('\n').flatMap((line) => {
    const match = /^- ([^:]+): (.*)$/.exec(line)
    return match?.[1] === undefined || match[2] === undefined ? [] : [{ file: match[1], shows: match[2] }]
  })
}

/**
 * The newest picture folder of an accepted result of a team.
 * @param results - path of the plan's `results/`.
 * @param team - id of the team.
 * @returns the folder, relative to `results`; undefined when no accepted result of the team kept pictures.
 */
export async function readAccepted(results: string, team: string): Promise<string | undefined> {
  let text: string
  try {
    text = await readFile(join(results, 'pictures', team, ACCEPTED_FILE), 'utf8')
  } catch {
    // The file does not exist until a judge that kept pictures found a result of the team reached.
    return undefined
  }
  const folder = text.trim()
  return folder.length === 0 ? undefined : folder
}
