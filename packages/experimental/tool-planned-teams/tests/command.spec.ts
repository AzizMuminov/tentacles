import type { ShellRunResult } from '@deepseek-ai/dsh-shell'
import { describe, expect, it } from 'vitest'

import { runCommand } from '../src/command.ts'
import type { CommandShell } from '../src/command.ts'

const SPEC = { command: 'make check', workdir: '/run', env: { TEAM: 'maps' }, timeoutMs: 120_000, outputChars: 4000, signal: new AbortController().signal }

/** A shell that answers every command with one result, and keeps the requests it was given. */
function shell(result: Partial<ShellRunResult>, requests: unknown[] = []): CommandShell {
  const whole = {
    exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 120_000,
    stdout: { text: '', truncated: false }, stderr: { text: '', truncated: false },
    ...result,
  }
  return {
    resolve: (request) => {
      requests.push(request)
      return { command: request.command, workdir: request.workdir ?? '', timeoutMs: request.timeoutMs ?? 0, onExpiry: 'kill', stdoutMaxBytes: 0, sandboxPolicy: undefined }
    },
    // The fake holds only the fields that are read.
    execute: async () => ({ result: async () => whole }) as never,
  }
}

describe('a command that looks at a result', () => {
  it('runs with its folder, environment and time limit, and gives back its code and output', async () => {
    const requests: unknown[] = []
    const result = await runCommand(shell({ stdout: { text: 'built 12 files\n', truncated: false } }, requests), SPEC)
    expect(result).toEqual({ code: 0, ended: 'ended with code 0 after 1 second', output: 'built 12 files' })
    expect(requests).toEqual([{ command: 'make check', workdir: '/run', env: { TEAM: 'maps' }, timeoutMs: 120_000, onExpiry: 'kill', signal: SPEC.signal }])
  })

  it('shows what a failing command printed, errors last', async () => {
    const result = await runCommand(shell({ exitCode: 2, stdout: { text: 'reading\n', truncated: false }, stderr: { text: 'no entry point\n', truncated: false } }), SPEC)
    expect(result).toEqual({ code: 2, ended: 'ended with code 2 after 1 second', output: 'reading\nno entry point' })
  })

  it('says after how long a command that did not end was stopped, by the time the shell allowed', async () => {
    const result = await runCommand(shell({ exitCode: null, signal: 'SIGKILL', timedOut: true, timeoutMs: 3000 }), { ...SPEC, timeoutMs: 600_000 })
    expect(result).toEqual({ code: undefined, ended: 'did not end within 3 seconds and was stopped', output: '' })
  })

  it('says that a command was ended from outside', async () => {
    expect((await runCommand(shell({ exitCode: null, signal: 'SIGTERM' }), SPEC)).ended).toBe('was ended by SIGTERM after 1 second')
    expect((await runCommand(shell({ exitCode: null, aborted: true }), SPEC)).ended).toBe('was stopped after 1 second')
  })

  it('keeps the end of a long output within the number of characters, the mark of the cut included', async () => {
    const text = `${'a'.repeat(500)}the end`
    const result = await runCommand(shell({ stdout: { text, truncated: false } }), { ...SPEC, outputChars: 100 })
    expect(result.output).toHaveLength(100)
    expect(result.output.startsWith('[… the start was left out]\n')).toBe(true)
    expect(result.output.endsWith('the end')).toBe(true)
    expect((await runCommand(shell({ stdout: { text, truncated: false } }), { ...SPEC, outputChars: 7 })).output).toBe('the end')
  })

  it('says why a command cannot be run', async () => {
    const broken: CommandShell = { resolve: () => { throw new Error('no such folder') }, execute: async () => { throw new Error('unused') } }
    expect(await runCommand(broken, SPEC)).toEqual({ code: undefined, ended: 'could not be run: no such folder', output: '' })
  })
})
