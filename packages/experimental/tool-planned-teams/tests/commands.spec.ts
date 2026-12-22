import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { beforeEach, describe, expect, it } from 'vitest'

import { createCommands } from '../src/commands.ts'
import type { Commands } from '../src/commands.ts'

const ONE = brandString<SessionId>('one')
const OTHER = brandString<SessionId>('other')

describe('createCommands', () => {
  let ctx: Context
  let commands: Commands

  beforeEach(() => {
    ctx = new Context()
    commands = createCommands(ctx)
  })

  /** What an agent's Session records of a command; only the fields that are read are there. */
  const record = (id: SessionId, type: 'job/registered' | 'job/settled', jobId: string, owner = id): void => {
    ctx.emit('session/event', { id } as never, { type, data: { jobId, owner } } as never)
  }
  const message = (id: SessionId): void => { ctx.emit('agent/inbox/inserted', { agent: { id } } as never) }
  const never = new AbortController().signal

  it('knows the commands of each agent until the last one has ended', () => {
    record(ONE, 'job/registered', 'a')
    record(ONE, 'job/registered', 'b')
    expect([commands.running(ONE), commands.running(OTHER)]).toEqual([true, false])
    record(ONE, 'job/settled', 'a')
    expect(commands.running(ONE)).toBe(true)
    record(ONE, 'job/settled', 'b')
    expect(commands.running(ONE)).toBe(false)
  })

  it('passes over commands of another agent in a copied Session, and other events', () => {
    record(ONE, 'job/registered', 'a', OTHER)
    ctx.emit('session/event', { id: ONE } as never, { type: 'turn/end', data: {} } as never)
    record(ONE, 'job/settled', 'a')
    expect(commands.running(ONE)).toBe(false)
  })

  it('waits until every command has ended', async () => {
    record(ONE, 'job/registered', 'a')
    record(ONE, 'job/registered', 'b')
    let ended = false
    const wait = commands.settled(ONE, never).then((came) => {
      ended = true
      return came
    })
    record(ONE, 'job/settled', 'a')
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(ended).toBe(false)
    record(ONE, 'job/settled', 'b')
    expect(await wait).toBe(false)
    expect(await commands.settled(ONE, never)).toBe(false)
  })

  it('stops waiting when a message comes, also one that comes in the moment a command ends', async () => {
    record(ONE, 'job/registered', 'a')
    const first = commands.settled(ONE, never)
    message(OTHER)
    message(ONE)
    expect(await first).toBe(true)
    const second = commands.settled(ONE, never)
    record(ONE, 'job/settled', 'a')
    message(ONE)
    expect(await second).toBe(true)
  })

  it('lets several wait for the same agent', async () => {
    record(ONE, 'job/registered', 'a')
    const waits = [commands.settled(ONE, never), commands.settled(ONE, never)]
    record(ONE, 'job/settled', 'a')
    expect(await Promise.all(waits)).toEqual([false, false])
  })

  it('stops waiting when the agent is gone or the wait is ended', async () => {
    record(ONE, 'job/registered', 'a')
    const gone = commands.settled(ONE, never)
    ctx.emit('agent/disposed', { agent: { id: ONE } } as never)
    expect(await gone).toBe(false)
    expect(commands.running(ONE)).toBe(false)

    record(OTHER, 'job/registered', 'b')
    const controller = new AbortController()
    const ended = commands.settled(OTHER, controller.signal)
    controller.abort()
    expect(await ended).toBe(false)
    expect(await commands.settled(OTHER, controller.signal)).toBe(false)
    expect(commands.running(OTHER)).toBe(true)
  })
})
