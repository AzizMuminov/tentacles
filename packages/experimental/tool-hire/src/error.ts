/** Machine-routable hiring and hand-in failures. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link HireError} code:
 * - `HIRE_PROVIDER_UNAVAILABLE` — the configured subagent provider is not registered; load it or change `subagentProvider`.
 * - `HIRE_PROVIDER_UNSUPPORTED` — the configured provider lacks preset selection, a depth limit, model selection for a
 *   role that names a model, or structured output for reviews, or it inherits parent context; configure a fresh
 *   provider with those features. For the clone tool: `clone.subagentProvider` starts fresh agents; configure one
 *   that passes the parent's conversation on.
 * - `HIRE_TEAM_FULL` — the tree stayed at its live-agent limit for `maxSlotWaitMs`; nothing was started, so the caller
 *   repeats the call when fewer agents are running.
 * - `HIRE_SPAN_FULL` — the caller already has `maxDirectReports` hired agents at work; nothing was started, so the
 *   caller hires again when one has finished or gives a group of parts to one agent that hires for them.
 * - `HIRE_NO_HIRER` — the root agent called the hand-in tool; only a hired agent has a hirer to hand in to.
 * - `HIRE_NO_TASK` — the calling agent's conversation holds no message from the agent that hired it, as after a
 *   compaction that replaced the hiring message, so a critic has no task to judge against; the agent reports to
 *   its hirer by message instead.
 * - `HIRE_REVIEW_RUNNING` — the agent handed in again while a review of its work was still running; wait for that result.
 * - `HIRE_OWN_WORK_SPENT` — the agent has made `maxOwnCalls` counted tool calls since it last received work; the call
 *   was not run, so the agent hires for what is left or hands in.
 * - `HIRE_CLONE_UNFINISHED` — a copy of the calling agent ended without completing its turn; what it wrote to disk
 *   remains, so the agent inspects that before it gives the task out again.
 */
export const HIRE_ERROR_CODES = [
  'HIRE_PROVIDER_UNAVAILABLE',
  'HIRE_PROVIDER_UNSUPPORTED',
  'HIRE_TEAM_FULL',
  'HIRE_SPAN_FULL',
  'HIRE_NO_HIRER',
  'HIRE_NO_TASK',
  'HIRE_REVIEW_RUNNING',
  'HIRE_OWN_WORK_SPENT',
  'HIRE_CLONE_UNFINISHED',
] as const

/** One code from {@link HIRE_ERROR_CODES}. */
export type HireErrorCode = typeof HIRE_ERROR_CODES[number]

/** Hiring or hand-in failure carrying a stable {@link HireErrorCode}. */
export class HireError extends HarnessError {
  override readonly code: HireErrorCode

  /**
   * @param message - caller-facing failure text.
   * @param code - failure class.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: HireErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'HireError'
    this.code = code
  }
}
