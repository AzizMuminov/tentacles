/**
 * The checks of a job: programs its planners write during the run. Each runs on every result handed in by the teams it
 * is meant for.
 * @module
 */

import type { CommandShell } from './command.ts'
import { runCommand } from './command.ts'

/** One check of a job. */
export interface Check {
  readonly name: string
  /** The command, run in the working directory. */
  readonly command: string
  /** The teams whose results it looks at: names with `/` between levels, where `*` is any one name and `**` any number of levels. */
  readonly teams: string
}

/**
 * The exit code with which a check refuses a result. A program that fails by itself ends with another one, most often 1,
 * so a crash is not taken for a refusal.
 */
export const REFUSE_CODE = 10

/** How a check came out: it let the result through, refused it, or could not tell because it failed itself. */
export interface CheckOutcome {
  readonly kind: 'passed' | 'refused' | 'broken'
  /** What it printed, or how it failed. */
  readonly found: string
}

/**
 * Whether a check is meant for a team.
 * @param teams - the check's pattern.
 * @param team - path of the team.
 * @returns true when the pattern fits the whole path.
 */
export function isFor(teams: string, team: string): boolean {
  const levels = teams.trim().split('/').filter(level => level.length > 0)
  const fits = (pattern: readonly string[], path: readonly string[]): boolean => {
    const [level, ...others] = pattern
    if (level === undefined) return path.length === 0
    if (level === '**') return fits(others, path) || (path.length > 0 && fits(pattern, path.slice(1)))
    const [name, ...below] = path
    return name !== undefined && (level === '*' || level === name) && fits(others, below)
  }
  return fits(levels, team.split('/'))
}

/**
 * Run a check on a result.
 * @param shell - the shell service.
 * @param check - the check.
 * @param spec - `team`: path of the team whose result it is; `result`: absolute path of the result; `workdir`: absolute
 * path of the working directory; `timeoutMs`, `outputChars` and `signal` as for any command.
 * @returns how it came out.
 */
export async function runCheck(shell: CommandShell, check: Check, spec: {
  readonly team: string
  readonly result: string
  readonly workdir: string
  readonly timeoutMs: number
  readonly outputChars: number
  readonly signal: AbortSignal
}): Promise<CheckOutcome> {
  const { team, result, ...how } = spec
  const { code, ended, output } = await runCommand(shell, { ...how, command: check.command, env: { TEAM: team, RESULT: result } })
  if (code === 0) return { kind: 'passed', found: output }
  if (code === REFUSE_CODE) return { kind: 'refused', found: output.length === 0 ? 'It says nothing about why.' : output }
  return { kind: 'broken', found: `It ${ended}.${output.length === 0 ? '' : `\n${output}`}` }
}
