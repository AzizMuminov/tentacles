/**
 * Requests to a model that failed for good: how often in a row each agent has met that, and the pause after which it
 * is asked again.
 * @module
 */

import { setTimeout as sleep } from 'node:timers/promises'

import type { Context } from '@deepseek-ai/cordis'
import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'

import type { Settings } from './settings.ts'

/** The longest pause, as a multiple of the first one. */
const LONGEST = 10

/** The longest time a timer of Node takes, in milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Codes and HTTP statuses that refuse a request for what it holds: the same conversation is refused again. */
const OWN_FAULT: readonly (string | number)[] = [CONTEXT_WINDOW_EXCEEDED_CODE, 'INVALID_REQUEST', 'CONTENT_REFUSED', 400, 404, 413, 422]

/** Turns of one agent in a row that ended because its model could not be asked, with no request answered in between. */
export interface Failures {
  readonly times: number
  /** What the last one said. */
  readonly message: string
  /** Whether the same conversation can be answered later: false when it was refused for what it holds. */
  readonly canPass: boolean
}

/** Follows the requests that fail. */
export interface Outages {
  /**
   * Why an agent's last turn ended.
   * @param id - Session id of the agent.
   * @returns the failures up to that turn; undefined when it ended otherwise.
   */
  of(id: SessionId): Failures | undefined
  /**
   * Wait until an agent is to be asked again: twice as long with every failure in a row. Its turns that fail meanwhile,
   * because a message brought it back, are not counted.
   * @param id - Session id of the agent.
   * @param times - how often in a row it has failed.
   * @param signal - ends the wait.
   * @returns settles after the pause, and rejects when the signal aborts or a request of the agent is answered first.
   */
  pause(id: SessionId, times: number, signal: AbortSignal): Promise<void>
  /**
   * Whether an agent waits to be asked again.
   * @param id - Session id of the agent.
   * @returns true until its pause has passed or a request of it is answered.
   */
  isPausing(id: SessionId): boolean
  /** How many agents wait to be asked again. */
  readonly pausing: number
  /** The last failure that can pass, and since when requests fail; undefined once a request was answered. */
  readonly now: { readonly since: Date; readonly message: string } | undefined
}

/**
 * Follow the requests of every agent below the first one.
 * @param ctx - the plugin's context.
 * @param pauseMs - the first pause, in milliseconds.
 * @returns the functions.
 */
export function createOutages(ctx: Context, pauseMs: Settings['outage']['pauseMs']): Outages {
  const failed = new Map<SessionId, Failures>()
  /** The agents that wait to be asked again, each with what ends its pause. */
  const pauses = new Map<SessionId, AbortController>()
  let now: Outages['now']

  ctx.on('session/event', (session, event) => {
    if (event.type === 'assistant/message') {
      failed.delete(session.id)
      // At once, before `pause` settles: the turn can end with this answer, and an agent that waits is not sent back to its task.
      pauses.get(session.id)?.abort()
      pauses.delete(session.id)
      now = undefined
      return
    }
    if (event.type !== 'turn/end') return
    const { reason } = event.data
    if (reason.kind !== 'error') {
      failed.delete(session.id)
      return
    }
    const { message, code, status } = reason.error
    const canPass = !OWN_FAULT.includes(code) && (status === undefined || !OWN_FAULT.includes(status))
    failed.set(session.id, { times: (failed.get(session.id)?.times ?? 0) + (pauses.has(session.id) ? 0 : 1), message, canPass })
    if (canPass) now = { since: now?.since ?? new Date(), message }
  })

  return {
    of: id => failed.get(id),
    async pause(id, times, signal) {
      const answered = new AbortController()
      pauses.set(id, answered)
      const ms = Math.min(pauseMs * Math.min(2 ** (times - 1), LONGEST), MAX_TIMER_MS)
      try {
        await sleep(ms, undefined, { signal: AbortSignal.any([signal, answered.signal]) })
      } finally {
        if (pauses.get(id) === answered) pauses.delete(id)
      }
    },
    isPausing: id => pauses.has(id),
    get pausing() { return pauses.size },
    get now() { return now },
  }
}
