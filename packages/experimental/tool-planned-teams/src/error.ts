/** Machine-routable failures of the plan check, hiring and hand-over. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link PlannedTeamsError} code:
 * - `PLAN_PROVIDER_UNAVAILABLE` — the configured subagent provider is not registered; load it or change `subagentProvider`.
 * - `PLAN_PROVIDER_UNSUPPORTED` — the configured provider lacks preset selection, a depth limit, model selection for a
 *   role that names a model, or structured output for judges, or it inherits parent context; or the subagent runtime
 *   allows fewer levels of agents than managers and their workers need.
 * - `PLAN_INVALID` — the plan folder failed its check; the message lists every problem, so the caller mends the
 *   files and submits again.
 * - `PLAN_NOT_CONTINUABLE` — `continuePlan` is set and the plan folder's `results/` do not record a standing that
 *   fits the plan; the message lists every problem.
 * - `PLAN_NOT_PLANNER` — an agent other than the planner called the plan tool.
 * - `PLAN_RUNNING` — the planner submitted a plan while the teams of an accepted plan are at work.
 * - `PLAN_DIVISION_INVALID` — what the caller gave out has problems; the message lists every one, and nothing was
 *   given out.
 * - `PLAN_REQUEST_OPEN` — the caller was opened for a request and has not said yet what the request is about, or has
 *   said it already; or a post asks for the caller's own task, or for a new thing when no more teams may be opened.
 * - `PLAN_POST_UNKNOWN` — a post answers a post the list does not have.
 * - `PLAN_NO_TASK` — the caller of the hand-over tool was not hired through this plugin, so it has no expected
 *   results to hand over against.
 * - `PLAN_CHECK_MISMATCH` — the caller's own check does not carry one finding for each expected result.
 * - `PLAN_ROOT_UNREAD` — an agent wrote to the planner, which takes no part while its plan is worked on.
 */
export const PLANNED_TEAMS_ERROR_CODES = [
  'PLAN_PROVIDER_UNAVAILABLE',
  'PLAN_PROVIDER_UNSUPPORTED',
  'PLAN_INVALID',
  'PLAN_NOT_CONTINUABLE',
  'PLAN_NOT_PLANNER',
  'PLAN_RUNNING',
  'PLAN_DIVISION_INVALID',
  'PLAN_REQUEST_OPEN',
  'PLAN_POST_UNKNOWN',
  'PLAN_NO_TASK',
  'PLAN_CHECK_MISMATCH',
  'PLAN_ROOT_UNREAD',
] as const

/** One code from {@link PLANNED_TEAMS_ERROR_CODES}. */
export type PlannedTeamsErrorCode = typeof PLANNED_TEAMS_ERROR_CODES[number]

/** Plan, hiring or hand-over failure carrying a stable {@link PlannedTeamsErrorCode}. */
export class PlannedTeamsError extends HarnessError {
  override readonly code: PlannedTeamsErrorCode

  /**
   * @param message - caller-facing failure text.
   * @param code - failure class.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, code: PlannedTeamsErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'PlannedTeamsError'
    this.code = code
  }
}
