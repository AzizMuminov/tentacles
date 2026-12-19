/**
 * The start check of a whole: one command of the plan, run in the whole's folder after a part was put in.
 * @module
 */

import type { ShellExecRequest, ShellExecSpec, ShellExecution } from '@deepseek-ai/dsh-shell'

/** How a start check ended. */
export interface StartResult {
  readonly passed: boolean
  /** How the command ended, as it reads after "The start check `<command>` ". */
  readonly ended: string
  /** The end of what the command printed; empty when it printed nothing. */
  readonly output: string
}

/** The part of the shell service a start check runs through. */
export interface StartShell {
  /** Fill in the executor's defaults and caps. */
  resolve(request: ShellExecRequest): ShellExecSpec
  /** Start the resolved command. */
  execute(spec: ShellExecSpec): Promise<ShellExecution>
}

const CUT = '[… the start was left out]\n'

/** The end of a text within a number of characters, the mark of the cut counted in where it fits. */
function tail(text: string, chars: number): string {
  if (text.length <= chars) return text
  return chars <= CUT.length ? text.slice(text.length - chars) : `${CUT}${text.slice(text.length - (chars - CUT.length))}`
}

/** A count of seconds as a text reads it. */
function seconds(ms: number): string {
  const count = Math.max(1, Math.round(ms / 1000))
  return `${count} ${count === 1 ? 'second' : 'seconds'}`
}

/**
 * Run a start check and wait for its end.
 * @param shell - the shell service.
 * @param spec - `command`: the plan's start command; `workdir`: absolute path of the whole's folder; `timeoutMs`:
 * after how long a command that has not ended is stopped; `outputChars`: the most characters kept of what it
 * printed, the end kept; `signal`: stops the command when the run is torn down.
 * @returns how it ended; a command that could not be run, or was stopped, did not pass.
 */
export async function runStart(shell: StartShell, spec: {
  readonly command: string
  readonly workdir: string
  readonly timeoutMs: number
  readonly outputChars: number
  readonly signal: AbortSignal
}): Promise<StartResult> {
  const began = Date.now()
  try {
    const resolved = shell.resolve({ command: spec.command, workdir: spec.workdir, timeoutMs: spec.timeoutMs, onExpiry: 'kill', signal: spec.signal })
    const result = await (await shell.execute(resolved)).result()
    const printed = [result.stdout.text.trim(), result.stderr.text.trim()].filter(text => text.length > 0).join('\n')
    const output = tail(printed, spec.outputChars)
    const took = seconds(Date.now() - began)
    if (result.timedOut) return { passed: false, ended: `did not end within ${seconds(result.timeoutMs)} and was stopped`, output }
    if (result.aborted) return { passed: false, ended: `was stopped after ${took}`, output }
    if (result.exitCode === null) return { passed: false, ended: `was ended by ${result.signal ?? 'a signal'} after ${took}`, output }
    return { passed: result.exitCode === 0, ended: `ended with code ${result.exitCode} after ${took}`, output }
  } catch (error: unknown) {
    return { passed: false, ended: `could not be run: ${error instanceof Error ? error.message : String(error)}`, output: '' }
  }
}
