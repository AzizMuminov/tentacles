/**
 * Commands agents have running in the background, as their Sessions record them.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: the `job/registered` and `job/settled` entries of the Session event map.
import type {} from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Follows the background commands of agents. */
export interface Commands {
  /**
   * Whether a command an agent started goes on.
   * @param id - the agent.
   * @returns true until every such command has ended.
   */
  running(id: SessionId): boolean
  /**
   * Wait until no command of an agent goes on, or a message has come for the agent.
   * @param id - the agent.
   * @param signal - ends the wait.
   * @returns whether a message has come; false also when `signal` ended the wait.
   */
  settled(id: SessionId, signal: AbortSignal): Promise<boolean>
}

/**
 * Create the follower.
 * @param ctx - context that sees the events of every agent.
 * @returns the functions.
 */
export function createCommands(ctx: Context): Commands {
  const jobs = new Map<SessionId, Set<string>>()
  /** The waits for a change at one agent, each called with whether a message has come. */
  const waits = new Map<SessionId, Set<(message: boolean) => void>>()
  const wake = (id: SessionId, message: boolean): void => {
    for (const wait of [...waits.get(id) ?? []]) wait(message)
  }

  ctx.on('session/event', (session, event) => {
    if (event.type === 'job/registered') {
      // An agent's copy of another Session holds events of jobs it does not own.
      if (event.data.owner !== session.id) return
      const own = jobs.get(session.id) ?? new Set<string>()
      own.add(event.data.jobId)
      jobs.set(session.id, own)
    } else if (event.type === 'job/settled') {
      const own = jobs.get(session.id)
      if (own?.delete(event.data.jobId) !== true) return
      if (own.size === 0) jobs.delete(session.id)
      wake(session.id, false)
    }
  })
  ctx.on('agent/inbox/inserted', ({ agent }) => { wake(agent.id, true) })
  ctx.on('agent/disposed', ({ agent }) => {
    jobs.delete(agent.id)
    wake(agent.id, false)
  })

  const change = (id: SessionId, signal: AbortSignal): Promise<boolean> => new Promise((resolve) => {
    const own = waits.get(id) ?? new Set()
    waits.set(id, own)
    /** The first change is followed by those of the same moment: a command that ends brings its notice with it. */
    let message = false
    const finish = (came: boolean): void => {
      message ||= came
      setImmediate(() => {
        own.delete(finish)
        if (own.size === 0) waits.delete(id)
        signal.removeEventListener('abort', aborted)
        resolve(message)
      })
    }
    const aborted = (): void => { finish(false) }
    own.add(finish)
    signal.addEventListener('abort', aborted, { once: true })
  })

  return {
    running: id => jobs.has(id),
    async settled(id, signal) {
      while (jobs.has(id) && !signal.aborted) {
        if (await change(id, signal)) return true
      }
      return false
    },
  }
}
