/**
 * Putting the whole together: the joining command of the plan runs in one version of the folder of the team that
 * makes the whole, finds every part under `PARTS`, and puts the whole into the empty folder `WHOLE`.
 *
 * One run of the command is a join. It has a number, and three entries of `<parts>/whole/` belong to it: `<n>/` is
 * what the command put there, `<n>.parts/` holds a copy of every part that went in, and a file names the parts that
 * came in. That file is `<n>.joined` as long as whoever made the join has not decided on it, and
 * `<n>.kept` once the join was made the newest whole. The link `current` names the newest whole.
 * @module
 */

import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { errorMessage } from '@deepseek-ai/dsh-error'
import type { CollectedOutput, ShellExecRequest, ShellExecSpec, ShellExecution, ShellRunResult } from '@deepseek-ai/dsh-shell'

import { openCopy } from './copies.ts'
import { CURRENT, currentOf, ifThere, numbered, pointCurrent, removeLocked, takeNumber } from './versions.ts'

/** Folder inside the parts folder that the joined wholes lie in. */
export const WHOLE_FOLDER = 'whole'

/** The part of the shell service a joining command runs through. */
export interface JoinShell {
  /** Fill in the executor's defaults and caps. */
  resolve(request: ShellExecRequest): ShellExecSpec
  /** Start the resolved command. */
  execute(spec: ShellExecSpec): Promise<ShellExecution>
}

/** What goes into a join, and how its command is run. */
export interface JoinSpec {
  /** Absolute path of the parts folder. */
  readonly parts: string
  /** Version of each part that goes in, by team id; the team that makes the whole is among them. */
  readonly versions: ReadonlyMap<string, number>
  /** Id of the team that makes the whole: the command runs in this version of its folder. */
  readonly owner: string
  /** The plan's joining command. */
  readonly command: string
  /** Milliseconds after which a command that has not ended is stopped. */
  readonly timeoutMs: number
  /** The most characters given back of what the command printed; its end is kept. */
  readonly outputChars: number
  /** Stops the command. */
  readonly signal: AbortSignal
}

/** What became of a join. */
export type JoinResult =
  | {
    readonly kind: 'joined'
    /** Number of the join. */
    readonly number: number
    /** Ids of the teams whose parts came in, as the command said. */
    readonly arrived: ReadonlySet<string>
    /** The end of what the command printed. */
    readonly output: string
  }
  | {
    readonly kind: 'failed'
    /** How it ended, as it reads after "The joining command `<command>` ". */
    readonly ended: string
    /** The end of what the command printed; empty when it printed nothing. */
    readonly output: string
  }

/** Ending of the folder with the parts that went into a join. */
const GIVEN = '.parts'

/** Ending of the file that names the parts that came into a join, until somebody decides on the join. */
const MADE = '.joined'

/** Ending of that file once the join was made the newest whole. */
const KEPT = '.kept'

/**
 * The most bytes kept of what the command prints. Only the end of a longer output is kept, and the line for a part
 * can come before the log of a long build, so this is far more than a build prints.
 */
const PRINTED_BYTES = 16 * 1024 * 1024

/** A line that says that a part came in; its group is the id of the part's team. */
const JOINED_LINE = /^\s*joined\s+([^\s:]+)\s*(?::.*)?$/is

const CUT = '[… the start was left out]\n'

/**
 * Where a join lies.
 * @param number - number of the join.
 * @returns path of its folder from the parts folder, such as `whole/7`.
 */
export function joinFolder(number: number): string {
  return `${WHOLE_FOLDER}/${number}`
}

/**
 * Where the copies of the parts that went into a join lie. The joined whole may have links to them.
 * @param number - number of the join.
 * @returns path of their folder from the parts folder, such as `whole/7.parts`.
 */
export function givenFolder(number: number): string {
  return `${joinFolder(number)}${GIVEN}`
}

/** Where the file that names the parts that came into a join lies, from the parts folder. */
function listFile(number: number, ending: typeof MADE | typeof KEPT): string {
  return `${joinFolder(number)}${ending}`
}

/** The end of a text within a number of characters, the mark of the cut counted in where it fits. */
function tail(text: string, chars: number): string {
  if (text.length <= chars) return text
  // The cut can fall between the two halves of a surrogate pair: the second half is left out too then.
  const end = (count: number): string => text.slice(text.length - count).replace(/^[\uDC00-\uDFFF]/u, '')
  return chars <= CUT.length ? end(chars) : `${CUT}${end(chars - CUT.length)}`
}

/** A count of seconds as a text reads it. */
function seconds(ms: number): string {
  const count = Math.max(1, Math.round(ms / 1000))
  return `${count} ${count === 1 ? 'second' : 'seconds'}`
}

/** How a command that did not end with code 0 ended; undefined for one that did. */
function failureOf(result: ShellRunResult, ranMs: number): string | undefined {
  const took = seconds(ranMs)
  if (result.timedOut) return `did not end within ${seconds(result.timeoutMs)} and was stopped`
  if (result.aborted) return `was stopped after ${took}`
  if (result.exitCode === null) return `was ended by ${result.signal ?? 'a signal'} after ${took}`
  return result.exitCode === 0 ? undefined : `ended with code ${result.exitCode} after ${took}`
}

/** Whether a path is a folder that holds something; a link to one is not. */
async function holdsSomething(folder: string): Promise<boolean> {
  const found = await ifThere(lstat(folder))
  return found?.isDirectory() === true && (await readdir(folder)).length > 0
}

/** All that a command printed to one of its streams, read back from the executor's file where only the end was kept. */
async function allOf(printed: CollectedOutput): Promise<string> {
  if (!printed.truncated || printed.spillPath === undefined) return printed.text
  // The file may be gone by now; the end that was kept is what there is then.
  return await readFile(printed.spillPath, 'utf8').catch(() => printed.text)
}

/** The ids on the lines of a text that say that a part came in. */
function joinedIn(text: string): string[] {
  return text.split(/[\r\n]+/).flatMap(line => JOINED_LINE.exec(line)?.[1] ?? [])
}

/** Run the command of a join whose number is taken, and write down what came in when it ended well. */
async function runJoin(shell: JoinShell, spec: JoinSpec, number: number, workdir: string): Promise<JoinResult> {
  const { parts, versions, command, timeoutMs, signal } = spec
  const whole = join(parts, joinFolder(number))
  const given = join(parts, givenFolder(number))
  await mkdir(whole)
  // Copies, not links: a search such as `find "$PARTS/town"` does not go through a link and would find nothing. They
  // can be written to, because what a command copies from a read-only folder into the whole would be read-only too.
  for (const [team, version] of versions) await openCopy(join(parts, team, String(version)), join(given, team))
  const execution = await shell.execute(shell.resolve({
    command, workdir, timeoutMs, onExpiry: 'kill', stdoutMaxBytes: PRINTED_BYTES, signal, env: { PARTS: given, WHOLE: whole },
  }))
  // Counted from the start of the command: before that it may have waited for its turn.
  const began = Date.now()
  const result = await execution.result()
  const failure = failureOf(result, Date.now() - began)
  const printed = [result.stdout.text.trim(), result.stderr.text.trim()].filter(text => text.length > 0).join('\n')
  const output = tail(printed, spec.outputChars)
  if (failure !== undefined) return { kind: 'failed', ended: failure, output }
  if (!await holdsSomething(whole)) {
    return { kind: 'failed', ended: 'ended with code 0 and put nothing into the folder named in WHOLE', output }
  }
  const said = [...joinedIn(await allOf(result.stdout)), ...joinedIn(await allOf(result.stderr))]
  const arrived = new Set(said.filter(team => versions.has(team)))
  await writeFile(join(parts, listFile(number, MADE)), [...arrived].map(team => `joined ${team}\n`).join(''))
  return { kind: 'joined', number, arrived, output }
}

/**
 * Put the whole together in a new folder of its own. Several joins can be made at the same time.
 *
 * A join belongs to whoever made it: it stays until they call {@link keepJoin} or {@link dropJoin} for it, whatever
 * is kept or dropped beside it.
 * @param shell - the shell service.
 * @param spec - what goes in, and how the command is run.
 * @returns the join, or how it failed; nothing is left of one that failed. Never rejects.
 */
export async function joinParts(shell: JoinShell, spec: JoinSpec): Promise<JoinResult> {
  const { parts, owner, versions } = spec
  const version = versions.get(owner)
  if (version === undefined) {
    return { kind: 'failed', ended: `could not be run: ${JSON.stringify(owner)}, the team that makes the whole, has no version yet`, output: '' }
  }
  let number: number | undefined
  let failed: JoinResult
  try {
    number = await takeNumber(join(parts, WHOLE_FOLDER), GIVEN)
    const result = await runJoin(shell, spec, number, join(parts, owner, String(version)))
    if (result.kind === 'joined') return result
    failed = result
  } catch (error: unknown) {
    failed = { kind: 'failed', ended: `could not be run: ${errorMessage(error)}`, output: '' }
  }
  if (number !== undefined) {
    try {
      await dropJoin(parts, number)
    } catch (_notRemoved) {
      // How the command failed is what the caller has to know. Nobody reads what is left; `repairJoins` removes it.
    }
  }
  return failed
}

/**
 * Remove a join. One that is not there is passed over, and no other join ever gets its number.
 * @param parts - absolute path of the parts folder.
 * @param number - number of the join.
 */
export async function dropJoin(parts: string, number: number): Promise<void> {
  // The folder with the parts goes last, because it is what takes the number. The mark of an earlier whole goes after
  // the folder of the whole, so that the next `keepJoin` tries again when that folder could not be removed.
  for (const path of [listFile(number, MADE), joinFolder(number), listFile(number, KEPT), givenFolder(number)]) {
    await removeLocked(join(parts, path))
  }
}

/**
 * Make a join the newest whole: `whole/current` points at it, and every earlier whole that is not in use is removed.
 * A join that was never the newest whole stays, because whoever made it has not decided on it. Calls must come one
 * after another.
 * @param parts - absolute path of the parts folder.
 * @param number - number of the join.
 * @param inUse - numbers of the earlier wholes that stay, until a call that does not name them; it is read once the
 * link is set.
 * @throws when there is no such join, or the link could not be set; the join can be kept or dropped after that. An
 * earlier whole that cannot be removed now is no reason to throw: the next call tries again.
 */
export async function keepJoin(parts: string, number: number, inUse: ReadonlySet<number>): Promise<void> {
  const folder = join(parts, WHOLE_FOLDER)
  const list = join(parts, listFile(number, KEPT))
  // A join that a call before this one could not make the newest whole has its list under this name already.
  await ifThere(rename(join(parts, listFile(number, MADE)), list))
  await lstat(list)
  const wholes = (await numbered(folder)).filter(name => name.endsWith(KEPT)).map(name => Number.parseInt(name, 10))
  await pointCurrent(folder, number)
  // Nothing from here on may throw: the link names this join, and a caller told of a failure may remove it.
  const gone = wholes.filter(other => other !== number && !inUse.has(other))
  await Promise.allSettled(gone.map(other => dropJoin(parts, other)))
}

/**
 * The newest whole.
 * @param parts - absolute path of the parts folder.
 * @returns its number and the ids of the teams whose parts came into it; undefined when no join was kept.
 */
export async function currentJoin(parts: string): Promise<{ readonly number: number; readonly arrived: ReadonlySet<string> } | undefined> {
  const number = await currentOf(parts, WHOLE_FOLDER)
  if (number === undefined) return undefined
  const list = await ifThere(readFile(join(parts, listFile(number, KEPT)), 'utf8'))
  return list === undefined ? undefined : { number, arrived: new Set(joinedIn(list)) }
}

/**
 * Put the joins back in order after a run that was stopped: every join but the newest whole is removed, and so is a
 * `current` that names none. A join that cannot be removed now does not stop the run from going on: the next call
 * tries again. No join may be under way meanwhile.
 * @param parts - absolute path of the parts folder.
 */
export async function repairJoins(parts: string): Promise<void> {
  const folder = join(parts, WHOLE_FOLDER)
  const kept = (await currentJoin(parts))?.number
  if (kept === undefined) await pointCurrent(folder, undefined)
  const gone = (await numbered(folder)).filter(name => Number.parseInt(name, 10) !== kept)
  // A run that is stopped while the link is set can leave the new link beside it.
  await Promise.allSettled([...gone, `${CURRENT}.new`].map(name => removeLocked(join(folder, name))))
}
