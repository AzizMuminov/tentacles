/**
 * One command run to its end through the shell service.
 * @module
 */

import type { ShellExecRequest, ShellExecSpec, ShellExecution } from '@deepseek-ai/dsh-shell'

/** How a command ended. */
export interface CommandResult {
  /** Its exit code; undefined when it did not end by itself. */
  readonly code: number | undefined
  /** How it ended, as it reads after "The command ". */
  readonly ended: string
  /** The end of what the command printed; empty when it printed nothing. */
  readonly output: string
}

/** The part of the shell service a command runs through. */
export interface CommandShell {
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
 * Run a command and wait for its end.
 * @param shell - the shell service.
 * @param spec - `command`: the command; `workdir`: absolute path of the folder it runs in; `env`: what it finds in its
 * environment besides the usual; `timeoutMs`: after how long a command that has not ended is stopped; `outputChars`: the
 * most characters kept of what it printed, the end kept; `signal`: stops the command when the run is torn down.
 * @returns how it ended; a command that could not be run, or was stopped, has no exit code.
 */
export async function runCommand(shell: CommandShell, spec: {
  readonly command: string
  readonly workdir: string
  readonly env: Readonly<Record<string, string>>
  readonly timeoutMs: number
  readonly outputChars: number
  readonly signal: AbortSignal
}): Promise<CommandResult> {
  const { outputChars, ...request } = spec
  const began = Date.now()
  try {
    const result = await (await shell.execute(shell.resolve({ ...request, onExpiry: 'kill' }))).result()
    const printed = [result.stdout.text.trim(), result.stderr.text.trim()].filter(text => text.length > 0).join('\n')
    const output = tail(printed, outputChars)
    const took = seconds(Date.now() - began)
    if (result.timedOut) return { code: undefined, ended: `did not end within ${seconds(result.timeoutMs)} and was stopped`, output }
    if (result.aborted) return { code: undefined, ended: `was stopped after ${took}`, output }
    if (result.exitCode === null) return { code: undefined, ended: `was ended by ${result.signal ?? 'a signal'} after ${took}`, output }
    return { code: result.exitCode, ended: `ended with code ${result.exitCode} after ${took}`, output }
  } catch (error: unknown) {
    return { code: undefined, ended: `could not be run: ${error instanceof Error ? error.message : String(error)}`, output: '' }
  }
}
