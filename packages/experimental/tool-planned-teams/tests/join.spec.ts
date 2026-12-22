import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CollectedOutput, ShellExecRequest, ShellExecSpec, ShellRunResult } from '@deepseek-ai/dsh-shell'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { currentJoin, dropJoin, givenFolder, joinFolder, joinParts, keepJoin, repairJoins, WHOLE_FOLDER } from '../src/join.ts'
import type { JoinResult, JoinShell, JoinSpec } from '../src/join.ts'
import { copyIn, removeLocked } from '../src/versions.ts'

vi.mock('node:fs/promises', { spy: true })

/** Milliseconds that a case may take: it copies folders and starts commands, which is slow while the machine is busy. */
const TIME = 30_000

const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.resetAllMocks()
  for (const root of roots.splice(0)) await removeLocked(root)
}, TIME)

/** The versions that go into a join here: `city` makes the whole. */
const VERSIONS: ReadonlyMap<string, number> = new Map([['city', 1], ['sky', 2], ['town', 1]])

/** A parts folder with read-only versions of three parts, each with the file `<team>.txt`. */
async function partsFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'planned-teams-join-'))
  roots.push(root)
  const parts = join(root, 'parts')
  for (const [team, newest] of VERSIONS) {
    const from = join(root, team)
    await mkdir(from)
    for (let version = 1; version <= newest; version += 1) {
      await writeFile(join(from, `${team}.txt`), `${team} ${version}`)
      await copyIn({ from, parts, team })
    }
  }
  return parts
}

function specOf(parts: string, more: Partial<JoinSpec> = {}): JoinSpec {
  return { parts, versions: VERSIONS, owner: 'city', command: 'make whole', timeoutMs: 120_000, outputChars: 4000, signal: new AbortController().signal, ...more }
}

/** What a joining command finds in its environment. */
interface Folders {
  readonly PARTS: string
  readonly WHOLE: string
}

/** How a command ended: with code 0 and without a word, except for what is given. */
type Ending = Partial<Omit<ShellRunResult, 'stdout' | 'stderr'>> & { readonly stdout?: string | CollectedOutput; readonly stderr?: string | CollectedOutput }

/** What was printed to one stream: a text that was kept whole, or what the shell collected. */
function stream(printed: string | CollectedOutput): CollectedOutput {
  return typeof printed === 'string' ? { text: printed, truncated: false } : printed
}

function resolved(request: ShellExecRequest): ShellExecSpec {
  return { command: request.command, workdir: request.workdir ?? '', timeoutMs: request.timeoutMs ?? 0, onExpiry: 'kill', stdoutMaxBytes: 0, sandboxPolicy: undefined, env: request.env }
}

/** A shell whose every command is the given function; it keeps the requests it was given. */
function shellOf(command: (folders: Folders) => Promise<Ending>, requests: ShellExecRequest[] = []): JoinShell {
  return {
    resolve: (request) => {
      requests.push(request)
      return resolved(request)
    },
    execute: async (spec) => {
      const { PARTS = '', WHOLE = '' } = spec.env ?? {}
      const { stdout = '', stderr = '', ...ending } = await command({ PARTS, WHOLE })
      const result: ShellRunResult = {
        exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: spec.timeoutMs,
        stdout: stream(stdout), stderr: stream(stderr),
        ...ending,
      }
      // The fake holds only the field a join reads.
      return { result: async () => result } as never
    },
  }
}

/** A shell that runs its commands with the shell of the system. */
const SYSTEM_SHELL: JoinShell = {
  resolve: resolved,
  execute: async spec => ({
    result: async () => await new Promise((resolve) => {
      execFile('/bin/sh', ['-c', spec.command], { cwd: spec.workdir, env: { ...process.env, ...spec.env } }, (error, stdout, stderr) => {
        resolve({ exitCode: error === null ? 0 : 1, stdout: stream(stdout), stderr: stream(stderr) })
      })
    }),
    // The fake holds only the fields a join reads.
  }) as never,
}

/** A command that puts one file into the whole and says that every part came in. */
async function good({ WHOLE }: Folders): Promise<Ending> {
  await writeFile(join(WHOLE, 'index.html'), 'the whole')
  return { stdout: 'joined sky: 1 file\njoined town: 1 file\n' }
}

/** Make a join that ends well. */
async function joined(parts: string, command = good): Promise<Extract<JoinResult, { kind: 'joined' }>> {
  const result = await joinParts(shellOf(command), specOf(parts))
  if (result.kind === 'failed') throw new Error(result.ended)
  return result
}

/** What lies in the folder of the joins, apart from the file that holds the highest number given. */
async function namesIn(parts: string): Promise<string[]> {
  return (await readdir(join(parts, WHOLE_FOLDER))).filter(name => name !== '.last').sort()
}

/** Let the removal of one folder fail. */
async function failToRemove(folder: string): Promise<void> {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === folder) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
    await actual.rm(path, options)
  })
}

describe('a join', { timeout: TIME }, () => {
  it('runs the command in the folder of the team that makes the whole, with every part and an empty folder', async () => {
    const parts = await partsFolder()
    const requests: ShellExecRequest[] = []
    const spec = specOf(parts)
    const result = await joinParts(shellOf(async (folders) => {
      expect(await readdir(folders.WHOLE)).toEqual([])
      expect(await readdir(folders.PARTS)).toEqual(['city', 'sky', 'town'])
      expect(await readFile(join(folders.PARTS, 'sky', 'sky.txt'), 'utf8')).toBe('sky 2')
      return await good(folders)
    }, requests), spec)
    expect(result).toEqual({ kind: 'joined', number: 1, arrived: new Set(['sky', 'town']), output: 'joined sky: 1 file\njoined town: 1 file' })
    expect(requests).toEqual([{
      command: 'make whole',
      workdir: join(parts, 'city', '1'),
      timeoutMs: 120_000,
      onExpiry: 'kill',
      stdoutMaxBytes: 16 * 1024 * 1024,
      signal: spec.signal,
      env: { PARTS: join(parts, 'whole', '1.parts'), WHOLE: join(parts, 'whole', '1') },
    }])
    expect(await readFile(join(parts, joinFolder(1), 'index.html'), 'utf8')).toBe('the whole')
    expect(await readFile(join(parts, givenFolder(1), 'town', 'town.txt'), 'utf8')).toBe('town 1')
  })

  it('works with a command a shell runs, which can change what it copied', async () => {
    const parts = await partsFolder()
    const command = 'for part in "$PARTS"/*; do cp -R "$part" "$WHOLE"; echo "joined $(basename "$part"): copied"; done; cp city.txt "$WHOLE/first.txt"; echo more >> "$WHOLE/sky/sky.txt"'
    const result = await joinParts(SYSTEM_SHELL, specOf(parts, { command }))
    expect(result).toMatchObject({ kind: 'joined', arrived: new Set(['city', 'sky', 'town']) })
    expect(await readdir(join(parts, joinFolder(1)))).toEqual(['city', 'first.txt', 'sky', 'town'])
    expect(await readFile(join(parts, joinFolder(1), 'first.txt'), 'utf8')).toBe('city 1')
    expect(await readFile(join(parts, joinFolder(1), 'sky', 'sky.txt'), 'utf8')).toBe('sky 2more\n')
    await dropJoin(parts, 1)
    expect(await namesIn(parts)).toEqual([])
    expect(await readFile(join(parts, 'sky', '2', 'sky.txt'), 'utf8')).toBe('sky 2')
  })

  it('gives the command the parts as folders that a search goes through and that it may write in', async () => {
    const parts = await partsFolder()
    const command = 'find "$PARTS/sky" -name "*.txt" -exec cp {} "$WHOLE" \\; && echo changed > "$PARTS/sky/sky.txt" && echo "joined sky: $(ls "$WHOLE" | wc -l) file"'
    const result = await joinParts(SYSTEM_SHELL, specOf(parts, { command }))
    expect(result).toMatchObject({ kind: 'joined', arrived: new Set(['sky']) })
    expect(await readFile(join(parts, joinFolder(1), 'sky.txt'), 'utf8')).toBe('sky 2')
    expect(await readFile(join(parts, 'sky', '2', 'sky.txt'), 'utf8')).toBe('sky 2')
  })

  it('takes a part for arrived when a line of the output says so', async () => {
    const parts = await partsFolder()
    const versions = new Map([...VERSIONS, ['bridge', 1], ['harbour', 1], ['lights', 1], ['roads', 1], ['trees', 1]])
    for (const team of ['bridge', 'harbour', 'lights', 'roads', 'trees']) await mkdir(join(parts, team, '1'), { recursive: true })
    const shell = shellOf(async folders => ({
      ...await good(folders),
      stdout: 'reading\r\n  joined   sky : 3 files\r\nJoined town\nnot joined bridge: no files\njoined harbour at last\njoined elsewhere: 1 file\r40 %\rJOINED roads:\r',
      stderr: 'joined lights: 2 files\nwarning: trees joined',
    }))
    const result = await joinParts(shell, specOf(parts, { versions }))
    expect(result).toMatchObject({ kind: 'joined', arrived: new Set(['sky', 'town', 'roads', 'lights']) })
  })

  it('takes a part for arrived whatever characters follow its name', async () => {
    const parts = await partsFolder()
    const command = async (folders: Folders): Promise<Ending> => ({ ...await good(folders), stdout: 'joined sky: a cloud\u2028and a sun\njoined town: 家 🏠\u2029\n' })
    expect((await joined(parts, command)).arrived).toEqual(new Set(['sky', 'town']))
  })

  it('finds the line of a part in the shell\'s own file when only the end of the output was kept', async () => {
    const parts = await partsFolder()
    const spillPath = join(parts, '..', 'printed.txt')
    await writeFile(spillPath, 'joined sky: 1 file\na long log\njoined town: 1 file\n')
    const command = async (folders: Folders): Promise<Ending> => ({ ...await good(folders), stdout: '', stderr: { text: 'log\njoined town: 1 file\n', truncated: true, spillPath } })
    const whole = await joined(parts, command)
    expect(whole.arrived).toEqual(new Set(['sky', 'town']))
    expect(whole.output).toBe('log\njoined town: 1 file')
    await rm(spillPath)
    expect((await joined(parts, command)).arrived).toEqual(new Set(['town']))
    const kept = async (folders: Folders): Promise<Ending> => ({ ...await good(folders), stdout: { text: 'joined sky\n', truncated: true } })
    expect((await joined(parts, kept)).arrived).toEqual(new Set(['sky']))
  })

  it('gives back the end of a long output within the number of characters, the mark of the cut included', async () => {
    const parts = await partsFolder()
    const shell = shellOf(async folders => ({ ...await good(folders), stdout: 'a'.repeat(500), stderr: 'the end\n' }))
    const long = await joinParts(shell, specOf(parts, { outputChars: 100 }))
    expect(long.output).toHaveLength(100)
    expect(long.output).toMatch(/^\[… the start was left out\]\na+\nthe end$/)
    expect((await joinParts(shell, specOf(parts, { outputChars: 7 }))).output).toBe('the end')
  })

  it('gives back no half of a character where it cuts the output', { timeout: TIME }, async () => {
    const parts = await partsFolder()
    const line = '🚀 built 🎉 '
    const shell = shellOf(async folders => ({ ...await good(folders), stdout: line.repeat(20) }))
    for (let outputChars = 1; outputChars <= line.length; outputChars += 1) {
      const { output } = await joinParts(shell, specOf(parts, { outputChars }))
      expect(output.isWellFormed()).toBe(true)
      expect(output.length).toBeGreaterThanOrEqual(outputChars - 1)
      expect(output.length).toBeLessThanOrEqual(outputChars)
    }
  })

  it('may empty its folder and make it anew', async () => {
    const parts = await partsFolder()
    const whole = await joined(parts, async (folders) => {
      await rm(folders.WHOLE, { recursive: true })
      await mkdir(folders.WHOLE)
      return await good(folders)
    })
    expect(await readdir(join(parts, joinFolder(whole.number)))).toEqual(['index.html'])
  })
})

describe('a join that failed', { timeout: TIME }, () => {
  it.each([
    ['another code', { exitCode: 2, stdout: 'reading\n', stderr: 'no entry point\n' }, 'ended with code 2 after 1 second', 'reading\nno entry point'],
    ['a time that ran out, by what the shell allowed', { exitCode: null, signal: 'SIGKILL', timedOut: true, timeoutMs: 3000 }, 'did not end within 3 seconds and was stopped', ''],
    ['a stop from outside', { exitCode: null, signal: 'SIGTERM', aborted: true }, 'was stopped after 1 second', ''],
    ['a signal', { exitCode: null, signal: 'SIGSEGV' }, 'was ended by SIGSEGV after 1 second', ''],
    ['no word on how it was ended', { exitCode: null }, 'was ended by a signal after 1 second', ''],
  ] as const)('says how the command ended and leaves nothing behind: %s', async (_, ending, ended, output) => {
    const parts = await partsFolder()
    const result = await joinParts(shellOf(async (folders) => {
      await good(folders)
      return ending
    }), specOf(parts))
    expect(result).toEqual({ kind: 'failed', ended, output })
    expect(await namesIn(parts)).toEqual([])
  })

  it('says how long the command ran, without the time it waited for its turn', async () => {
    const parts = await partsFolder()
    vi.useFakeTimers({ toFake: ['Date'] })
    const shell: JoinShell = {
      resolve: resolved,
      execute: async () => {
        vi.setSystemTime(Date.now() + 340_000)
        return {
          result: async () => {
            vi.setSystemTime(Date.now() + 2000)
            return { exitCode: 1, stdout: stream(''), stderr: stream('') }
          },
          // The fake holds only the fields a join reads.
        } as never
      },
    }
    expect(await joinParts(shell, specOf(parts))).toMatchObject({ kind: 'failed', ended: 'ended with code 1 after 2 seconds' })
  })

  it.each([
    ['is empty', async () => {}],
    ['is gone', async ({ WHOLE }: Folders) => { await rm(WHOLE, { recursive: true }) }],
    ['became a link to another folder', async ({ PARTS, WHOLE }: Folders) => {
      await rm(WHOLE, { recursive: true })
      await symlink(join(PARTS, 'sky'), WHOLE)
    }],
  ])('put nothing into its folder: the folder %s', async (_, work) => {
    const parts = await partsFolder()
    const result = await joinParts(shellOf(async (folders) => {
      await work(folders)
      return { stdout: 'joined sky: 1 file\n' }
    }), specOf(parts))
    expect(result).toEqual({ kind: 'failed', ended: 'ended with code 0 and put nothing into the folder named in WHOLE', output: 'joined sky: 1 file' })
    expect(await namesIn(parts)).toEqual([])
    expect(await readFile(join(parts, 'sky', '2', 'sky.txt'), 'utf8')).toBe('sky 2')
  })

  it('says why the command could not be run', async () => {
    const parts = await partsFolder()
    expect(await joinParts(shellOf(async () => { throw new Error('no such shell') }), specOf(parts))).toEqual({ kind: 'failed', ended: 'could not be run: no such shell', output: '' })
    expect(await namesIn(parts)).toEqual([])
    await rm(join(parts, WHOLE_FOLDER), { recursive: true })
    await writeFile(join(parts, WHOLE_FOLDER), 'a file where the folder should be')
    expect(await joinParts(shellOf(good), specOf(parts))).toMatchObject({ kind: 'failed', ended: expect.stringContaining('could not be run: EEXIST') as string })
  })

  it('does not run the command while the team that makes the whole has no version', async () => {
    const parts = await partsFolder()
    const requests: ShellExecRequest[] = []
    const result = await joinParts(shellOf(good, requests), specOf(parts, { versions: new Map([['sky', 2]]) }))
    expect(result).toEqual({ kind: 'failed', ended: 'could not be run: "city", the team that makes the whole, has no version yet', output: '' })
    expect(requests).toEqual([])
    expect(await readdir(parts)).toEqual(['city', 'sky', 'town'])
  })

  it('leaves nothing behind that it copied from read-only versions', async () => {
    const parts = await partsFolder()
    const result = await joinParts(shellOf(async ({ WHOLE }) => {
      await mkdir(join(WHOLE, 'sky'))
      await writeFile(join(WHOLE, 'sky', 'sky.txt'), 'sky 2', { mode: 0o444 })
      await chmod(join(WHOLE, 'sky'), 0o555)
      return { exitCode: 1 }
    }), specOf(parts))
    expect(result.kind).toBe('failed')
    expect(await namesIn(parts)).toEqual([])
  })

  it('says how the command ended also when what it left cannot be removed', async () => {
    const parts = await partsFolder()
    const result = await joinParts(shellOf(async () => {
      vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }))
      return { exitCode: 1 }
    }), specOf(parts))
    expect(result).toMatchObject({ kind: 'failed', ended: 'ended with code 1 after 1 second' })
    expect(await namesIn(parts)).toEqual(['1', '1.parts'])
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual([])
  })
})

describe('the number of a join', { timeout: TIME }, () => {
  it('is its own when several are made at the same time', async () => {
    const parts = await partsFolder()
    let running = 0
    const all = Promise.withResolvers<undefined>()
    const made = await Promise.all(Array.from({ length: 6 }, async (_, index) => await joined(parts, async (folders) => {
      running += 1
      if (running === 6) all.resolve(undefined)
      await all.promise
      await writeFile(join(folders.WHOLE, 'index.html'), String(index))
      return {}
    })))
    expect(made.map(one => one.number).sort()).toEqual([1, 2, 3, 4, 5, 6])
    for (const [index, one] of made.entries()) {
      expect(await readFile(join(parts, joinFolder(one.number), 'index.html'), 'utf8')).toBe(String(index))
    }
  })

  it('is not given again, also when nothing of the join with that number is left', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await dropJoin(parts, 1)
    expect((await joined(parts)).number).toBe(2)
    // Somebody who removes his join a second time must not meet another one.
    await dropJoin(parts, 1)
    expect(await namesIn(parts)).toEqual(['2', '2.joined', '2.parts'])
    await joinParts(shellOf(async () => ({ exitCode: 1 })), specOf(parts))
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual([])
    expect((await joined(parts)).number).toBe(4)
  })

  it('is above that of everything in the folder', async () => {
    const parts = await partsFolder()
    await joined(parts)
    // What a program that outlived a join of an earlier run wrote.
    await mkdir(join(parts, 'whole', '7'))
    expect((await joined(parts)).number).toBe(8)
  })
})

describe('the newest whole', { timeout: TIME }, () => {
  it('is the join that was kept, with the parts that came into it', async () => {
    const parts = await partsFolder()
    expect(await currentJoin(parts)).toBeUndefined()
    await joined(parts)
    expect(await currentJoin(parts)).toBeUndefined()
    await keepJoin(parts, 1, new Set())
    expect(await readFile(join(parts, 'whole', 'current', 'index.html'), 'utf8')).toBe('the whole')
    expect(await currentJoin(parts)).toEqual({ number: 1, arrived: new Set(['sky', 'town']) })
    await joined(parts, async folders => ({ ...await good(folders), stdout: '' }))
    await keepJoin(parts, 2, new Set())
    expect(await currentJoin(parts)).toEqual({ number: 2, arrived: new Set() })
    expect(await namesIn(parts)).toEqual(['2', '2.kept', '2.parts', 'current'])
  })

  it('takes the place of the earlier ones, except those in use until nobody uses them any more', async () => {
    const parts = await partsFolder()
    for (const [number, inUse] of [[1, []], [2, [1]], [3, [1]]] as const) {
      await joined(parts)
      await keepJoin(parts, number, new Set(inUse))
    }
    expect(await namesIn(parts)).toEqual(['1', '1.kept', '1.parts', '3', '3.kept', '3.parts', 'current'])
    expect(await readdir(join(parts, joinFolder(1)))).toEqual(['index.html'])
    await joined(parts)
    await keepJoin(parts, 4, new Set())
    expect(await namesIn(parts)).toEqual(['4', '4.kept', '4.parts', 'current'])
  })

  it('leaves an earlier one that comes into use while the link is set', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    await joined(parts)
    const inUse = new Set<number>()
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(symlink).mockImplementationOnce(async (target, path) => {
      inUse.add(1)
      await actual.symlink(target, path)
    })
    await keepJoin(parts, 2, inUse)
    expect(await readdir(join(parts, joinFolder(1)))).toEqual(['index.html'])
  })

  it('leaves every join alone that whoever made it has not decided on, or that is still being made', async () => {
    const parts = await partsFolder()
    const started = Promise.withResolvers<undefined>()
    const go = Promise.withResolvers<undefined>()
    const making = joined(parts, async (folders) => {
      started.resolve(undefined)
      await go.promise
      return await good(folders)
    })
    await started.promise
    for (let number = 2; number <= 4; number += 1) await joined(parts)
    await keepJoin(parts, 3, new Set())
    go.resolve(undefined)
    expect((await making).number).toBe(1)
    for (const number of [1, 2, 3, 4]) expect(await readdir(join(parts, joinFolder(number)))).toEqual(['index.html'])
    // Also one that was made before the newest whole can still take its place.
    await keepJoin(parts, 2, new Set())
    expect(await currentJoin(parts)).toMatchObject({ number: 2 })
    await dropJoin(parts, 1)
    await dropJoin(parts, 4)
    expect(await namesIn(parts)).toEqual(['2', '2.kept', '2.parts', 'current'])
  })

  it('stays the same when a join is to be kept that is not there or not finished', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    await mkdir(join(parts, 'whole', '2.parts'))
    await expect(keepJoin(parts, 2, new Set())).rejects.toThrow('no such file or directory')
    await expect(keepJoin(parts, 3, new Set())).rejects.toThrow('no such file or directory')
    expect(await currentJoin(parts)).toMatchObject({ number: 1 })
  })

  it('stays the same when the link cannot be set, and the join can be kept after that', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    await joined(parts)
    vi.mocked(symlink).mockRejectedValueOnce(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))
    await expect(keepJoin(parts, 2, new Set())).rejects.toThrow('no space left on device')
    expect(await currentJoin(parts)).toEqual({ number: 1, arrived: new Set(['sky', 'town']) })
    await keepJoin(parts, 2, new Set())
    expect(await currentJoin(parts)).toEqual({ number: 2, arrived: new Set(['sky', 'town']) })
  })

  it('stays the same when the earlier ones cannot be listed, so that the join can be removed after that', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    await joined(parts)
    vi.mocked(readdir).mockRejectedValueOnce(Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }))
    await expect(keepJoin(parts, 2, new Set())).rejects.toThrow('too many open files')
    await dropJoin(parts, 2)
    expect(await currentJoin(parts)).toEqual({ number: 1, arrived: new Set(['sky', 'town']) })
  })

  it('takes the place of a folder that somebody else made under the name of the link', async () => {
    const parts = await partsFolder()
    await mkdir(join(parts, 'whole', 'current', 'assets'), { recursive: true })
    expect(await currentJoin(parts)).toBeUndefined()
    await keepJoin(parts, (await joined(parts)).number, new Set())
    expect(await readlink(join(parts, 'whole', 'current'))).toBe('1')
  })

  it('is kept also when an earlier one cannot be removed, which the next one makes up for', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    await joined(parts)
    await failToRemove(join(parts, joinFolder(1)))
    await keepJoin(parts, 2, new Set())
    expect(await currentJoin(parts)).toMatchObject({ number: 2 })
    expect(await namesIn(parts)).toContain('1')
    vi.resetAllMocks()
    await joined(parts)
    await keepJoin(parts, 3, new Set())
    expect(await namesIn(parts)).toEqual(['3', '3.kept', '3.parts', 'current'])
  })
})

describe('the joins after a run that was stopped', { timeout: TIME }, () => {
  it('are gone but for the newest whole', async () => {
    const parts = await partsFolder()
    for (let number = 1; number <= 3; number += 1) {
      await joined(parts)
      if (number < 3) await keepJoin(parts, number, new Set([1]))
    }
    // What is left when the process is stopped while a command runs and the link is set, and a file that is none of ours.
    await mkdir(join(parts, 'whole', '4.parts'))
    await mkdir(join(parts, 'whole', '4', 'half'), { recursive: true })
    await symlink('3', join(parts, 'whole', 'current.new'))
    await writeFile(join(parts, 'whole', 'notes.txt'), 'mine')
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual(['2', '2.kept', '2.parts', 'current', 'notes.txt'])
    expect(await currentJoin(parts)).toEqual({ number: 2, arrived: new Set(['sky', 'town']) })
  })

  it('do not keep it from going on when one cannot be removed, which the next call makes up for', async () => {
    const parts = await partsFolder()
    await joined(parts)
    await keepJoin(parts, 1, new Set())
    for (let time = 1; time <= 2; time += 1) await joined(parts)
    await failToRemove(join(parts, joinFolder(2)))
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual(['1', '1.kept', '1.parts', '2', 'current'])
    expect((await joined(parts)).number).toBe(4)
    vi.resetAllMocks()
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual(['1', '1.kept', '1.parts', 'current'])
  })

  it.each([
    ['a link that names none', async (current: string) => { await symlink('9', current) }],
    ['a folder where the link should be', async (current: string) => { await mkdir(join(current, 'assets'), { recursive: true }) }],
  ])('are all gone when none was kept, with %s', async (_, make) => {
    const parts = await partsFolder()
    await repairJoins(parts)
    await joined(parts)
    await make(join(parts, 'whole', 'current'))
    expect(await currentJoin(parts)).toBeUndefined()
    await repairJoins(parts)
    expect(await namesIn(parts)).toEqual([])
  })
})
