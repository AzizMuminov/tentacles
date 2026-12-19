import { describe, expect, it } from 'vitest'

import { createLanes } from '../src/lanes.ts'

const settle = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

describe('createLanes', () => {
  it('runs the tasks of one lane in the order they were added, each after the one before has settled', async () => {
    const lanes = createLanes()
    const log: string[] = []
    const first = Promise.withResolvers<undefined>()
    const one = lanes.run('roof', async () => {
      log.push('one starts')
      await first.promise
      log.push('one ends')
    })
    const two = lanes.run('roof', () => {
      log.push('two runs')
      return Promise.resolve()
    })
    await settle()
    expect(log).toEqual(['one starts'])

    first.resolve(undefined)
    await Promise.all([one, two])
    expect(log).toEqual(['one starts', 'one ends', 'two runs'])
  })

  it('lets a lane run while a task of another lane does not settle', async () => {
    const lanes = createLanes()
    const log: string[] = []
    const held = Promise.withResolvers<undefined>()
    const slow = lanes.run('roof', async () => {
      await held.promise
      log.push('roof')
    })
    await lanes.run('walls', () => {
      log.push('walls')
      return Promise.resolve()
    })
    expect(log).toEqual(['walls'])

    held.resolve(undefined)
    await slow
    expect(log).toEqual(['walls', 'roof'])
  })

  it('gives a rejection to the caller of that task alone and runs the next task of the lane', async () => {
    const lanes = createLanes()
    const log: string[] = []
    const failed = lanes.run('roof', () => Promise.reject(new Error('no tiles')))
    const next = lanes.run('roof', () => {
      log.push('next runs')
      return Promise.resolve()
    })

    await expect(failed).rejects.toThrow('no tiles')
    await next
    expect(log).toEqual(['next runs'])
  })

  it('is idle once every lane is empty, tasks added during the wait included', async () => {
    const lanes = createLanes()
    const log: string[] = []
    const held = Promise.withResolvers<undefined>()
    void lanes.run('roof', async () => {
      await held.promise
      void lanes.run('walls', async () => {
        await settle()
        log.push('walls')
      })
      log.push('roof')
    })
    const idle = lanes.idle().then(() => { log.push('idle') })
    await settle()
    expect(log).toEqual([])

    held.resolve(undefined)
    await idle
    expect(log).toEqual(['roof', 'walls', 'idle'])
    await lanes.idle()
  })
})
