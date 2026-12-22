import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { freeMemory } from '../src/heavy.ts'

const system = vi.hoisted(() => ({ sysctl: vi.fn<() => Promise<{ stdout: string }>>(), meminfo: vi.fn<() => Promise<string>>() }))

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const { promisify: { custom } } = await import('node:util')
  return { ...real, execFile: Object.assign(() => undefined, { [custom]: system.sysctl }) }
})

vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:fs/promises')>(), readFile: system.meminfo }))

afterEach(() => { vi.resetAllMocks() })

describe('freeMemory', () => {
  it('is what macOS says of itself', async () => {
    expect(promisify(execFile)).toBe(system.sysctl)
    system.sysctl.mockResolvedValueOnce({ stdout: '41\n' })
    expect(await freeMemory('darwin')).toBe(41)
    system.sysctl.mockResolvedValueOnce({ stdout: '\n' })
    expect(await freeMemory('darwin')).toBeUndefined()
    system.sysctl.mockResolvedValueOnce({ stdout: 'unknown oid\n' })
    expect(await freeMemory('darwin')).toBeUndefined()
    system.sysctl.mockRejectedValueOnce(new Error('timed out'))
    await expect(freeMemory('darwin')).rejects.toThrow('timed out')
  })

  it('is the share of the memory that Linux can still give away', async () => {
    expect(readFile).toBe(system.meminfo)
    system.meminfo.mockResolvedValueOnce('MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:    4000000 kB\n')
    expect(await freeMemory('linux')).toBe(25)
    system.meminfo.mockResolvedValueOnce('MemTotal:       16000000 kB\n')
    expect(await freeMemory('linux')).toBeUndefined()
  })

  it('is not known elsewhere', async () => {
    expect(await freeMemory('win32')).toBeUndefined()
  })
})
