/** A shell for tests that runs each command with `sh`. */

import { execFile } from 'node:child_process'
import type { ExecFileException } from 'node:child_process'

import type { ShellRunResult } from '@deepseek-ai/dsh-shell'

import type { JoinShell } from '../src/join.ts'

/** The exit code of a command; 1 for one that did not start or that a signal ended. */
function exitCodeOf(error: ExecFileException | null): number {
  if (error === null) return 0
  return typeof error.code === 'number' ? error.code : 1
}

/**
 * Runs a command in its folder with the environment it asks for, and collects all it prints. A time limit and an abort
 * are passed over.
 */
export const plainShell: JoinShell = {
  resolve: ({ command, workdir = '', timeoutMs = 0, env }) =>
    ({ command, workdir, timeoutMs, onExpiry: 'kill', stdoutMaxBytes: 0, sandboxPolicy: undefined, env }),
  execute: async ({ command, workdir, timeoutMs, env }) => {
    const result = new Promise<ShellRunResult>((resolve) => {
      execFile('sh', ['-c', command], { cwd: workdir, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
        resolve({
          exitCode: exitCodeOf(error), signal: null, timedOut: false, aborted: false,
          timeoutMs, stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false },
        })
      })
    })
    // Nothing here reads more of an execution than its result.
    return { result: () => result } as never
  },
}
