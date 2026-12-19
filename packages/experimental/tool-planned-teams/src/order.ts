/**
 * The order in which plan goals are started.
 * @module
 */

import { needKey } from './plan.ts'
import type { PlanGoal } from './plan.ts'

/**
 * Whether every goal a goal names in `needs` is reached.
 * @param goal - the goal.
 * @param reached - keys of the goals reached so far.
 * @returns true when none of its `needs` is open.
 */
export function needsReached(goal: PlanGoal, reached: ReadonlySet<string>): boolean {
  return goal.needs.every(need => reached.has(needKey(need) ?? need))
}

/**
 * The plan goals to start now, in the order they are started: the first goal of the team that makes the whole,
 * then goals whose `needs` are all reached, then the rest; plan order within each.
 * @param open - the goals that may start, one per team, in plan order.
 * @param spec - `owner`: id of the team that makes the whole, when the plan declares one; `reached`: keys of the
 * goals reached so far; `free`: how many goals may start now.
 * @returns at most `free` goals of `open`.
 */
export function startOrder(open: readonly PlanGoal[], spec: {
  readonly owner: string | undefined
  readonly reached: ReadonlySet<string>
  readonly free: number
}): PlanGoal[] {
  const rank = (goal: PlanGoal): number => {
    if (goal.team === spec.owner && goal.number === 1) return 0
    return needsReached(goal, spec.reached) ? 1 : 2
  }
  return open
    .map((goal, index) => ({ goal, index, rank: rank(goal) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, Math.max(0, spec.free))
    .map(({ goal }) => goal)
}
