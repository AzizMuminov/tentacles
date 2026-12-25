/** Machine-routable failures of hiring, judging and the colony's files. @module */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * Every {@link PlannedTeamsError} code:
 * - `TEAM_PROVIDER_UNAVAILABLE` — the configured subagent provider is not registered; load it or change `subagentProvider`.
 * - `TEAM_PROVIDER_UNSUPPORTED` — the configured provider lacks preset selection, a depth limit, structured output, or
 *   model selection for a role that names a model, or it inherits parent context.
 * - `TEAM_NO_JOB` — the first planner hired before it wrote what everybody has to know and what is a folder in this job.
 * - `TEAM_NONE` — the caller has no team, so the tool has nothing to work on.
 * - `TEAM_OVER` — the caller's own team is done, handed in or ended.
 * - `TEAM_UNKNOWN` — no team has the name given.
 * - `TEAM_NOT_YOURS` — the team was hired by somebody else.
 * - `TEAM_NOT_HANDED_IN` — there is no result of that team to judge.
 * - `TEAM_TOO_DEEP` — the caller is at the deepest level of teams and cannot hire.
 * - `TEAM_CIRCLE` — the team waited for waits for the caller itself.
 * - `CHECK_LETS_ALL_PASS` — a new check did not refuse what it was said to refuse; it was not added.
 * - `TEAM_FILE_UNREADABLE` — a JSON file of a stopped run is not one this program wrote.
 * - `TEAM_NOTHING_TO_CONTINUE` — `continueRun` is set and the folder holds no team.
 * - `TEAM_ROOT_UNREAD` — an agent wrote to the first agent, which reads nothing while the colony works.
 */
export const PLANNED_TEAMS_ERROR_CODES = [
  'TEAM_PROVIDER_UNAVAILABLE',
  'TEAM_PROVIDER_UNSUPPORTED',
  'TEAM_NO_JOB',
  'TEAM_NONE',
  'TEAM_OVER',
  'TEAM_UNKNOWN',
  'TEAM_NOT_YOURS',
  'TEAM_NOT_HANDED_IN',
  'TEAM_TOO_DEEP',
  'TEAM_CIRCLE',
  'CHECK_LETS_ALL_PASS',
  'TEAM_FILE_UNREADABLE',
  'TEAM_NOTHING_TO_CONTINUE',
  'TEAM_ROOT_UNREAD',
] as const

/** One code from {@link PLANNED_TEAMS_ERROR_CODES}. */
export type PlannedTeamsErrorCode = typeof PLANNED_TEAMS_ERROR_CODES[number]

/** A failure carrying a stable {@link PlannedTeamsErrorCode}. */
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
