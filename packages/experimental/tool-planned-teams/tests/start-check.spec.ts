import type { ShellRunResult } from '@deepseek-ai/dsh-shell'
import { describe, expect, it } from 'vitest'

import { runStart } from '../src/start-check.ts'
import type { StartShell } from '../src/start-check.ts'

const SPEC = { command: 'make check', workdir: '/run/parts/shell/current', timeoutMs: 120_000, outputChars: 4000, signal: new AbortController().signal }

/** A shell that answers every command with one result, and keeps the requests it was given. */
function shell(result: Partial<ShellRunResult>, requests: unknown[] = []): StartShell {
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
    // The fake holds only the fields a start check reads.
    execute: async () => ({ result: async () => whole }) as never,
  }
}

describe('the start check of a whole', () => {
  it('runs the command in the whole\'s folder with the time it may take, and passes on code 0', async () => {
    const requests: unknown[] = []
    const result = await runStart(shell({ stdout: { text: 'built 12 files\n', truncated: false } }, requests), SPEC)
    expect(result).toEqual({ passed: true, ended: 'ended with code 0 after 1 second', output: 'built 12 files' })
    expect(requests).toEqual([{ command: 'make check', workdir: '/run/parts/shell/current', timeoutMs: 120_000, onExpiry: 'kill', signal: SPEC.signal }])
  })

  it('fails on another code and shows what the command printed, errors last', async () => {
    const result = await runStart(shell({ exitCode: 2, stdout: { text: 'reading\n', truncated: false }, stderr: { text: 'no entry point\n', truncated: false } }), SPEC)
    expect(result).toEqual({ passed: false, ended: 'ended with code 2 after 1 second', output: 'reading\nno entry point' })
  })

  it('says after how long a command that did not end was stopped, by the time the shell allowed', async () => {
    const result = await runStart(shell({ exitCode: null, signal: 'SIGKILL', timedOut: true, timeoutMs: 3000 }), { ...SPEC, timeoutMs: 600_000 })
    expect(result).toEqual({ passed: false, ended: 'did not end within 3 seconds and was stopped', output: '' })
  })

  it('fails when the command was ended from outside', async () => {
    expect((await runStart(shell({ exitCode: null, signal: 'SIGTERM' }), SPEC)).ended).toBe('was ended by SIGTERM after 1 second')
    expect((await runStart(shell({ exitCode: null, aborted: true }), SPEC)).ended).toBe('was stopped after 1 second')
  })

  it('keeps the end of a long output within the number of characters, the mark of the cut included', async () => {
    const text = `${'a'.repeat(500)}the end`
    const result = await runStart(shell({ stdout: { text, truncated: false } }), { ...SPEC, outputChars: 100 })
    expect(result.output).toHaveLength(100)
    expect(result.output.startsWith('[… the start was left out]\n')).toBe(true)
    expect(result.output.endsWith('the end')).toBe(true)
    expect((await runStart(shell({ stdout: { text, truncated: false } }), { ...SPEC, outputChars: 7 })).output).toBe('the end')
  })

  it('does not pass when the command cannot be run', async () => {
    const broken: StartShell = { resolve: () => { throw new Error('no such folder') }, execute: async () => { throw new Error('unused') } }
    expect(await runStart(broken, SPEC)).toEqual({ passed: false, ended: 'could not be run: no such folder', output: '' })
  })
})
