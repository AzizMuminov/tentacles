/**
 * The task of each place as the goal of its agent's Session (`ctx.goals`): complete only when a judge found the task
 * done, and blocked while the agent has stopped with the task open. Every such goal is kept disarmed, so no
 * goal-round driver continues an agent of the plan.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalView } from '@deepseek-ai/dsh-goal/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'

import { taskText } from './seats.ts'
import type { Seat } from './seats.ts'

/** A change of the goal a place keeps in its agent's Session. `edit` writes the task as the place has it now. */
export type GoalChange =
  | { readonly kind: 'open' }
  | { readonly kind: 'edit' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'complete' }
  | { readonly kind: 'block'; readonly message: string }

/** Writes the goals of places. A change that fails is reported, and the place goes on without it. */
export interface GoalRecords {
  /**
   * Change the goal of a place. It is written before this returns while the agent is live. For an agent that was put
   * away, the subagent runtime brings it back from its saved Session for this one change, without a turn, and puts it
   * away again.
   * @param seat - the place; nothing happens while it has no agent and no goal.
   * @param change - what to write.
   * @returns settles when the change is written or has been reported as failed.
   */
  mark(seat: Seat, change: GoalChange): Promise<void>
}

/**
 * Create the writer of goals.
 * @param ctx - context with the goal and subagent services.
 * @param life - aborts when the plugin is unloaded.
 * @param root - the root of the tree, an ancestor of every place and so the authority for a change of an agent that
 * was put away; undefined while no plan is being worked on.
 * @param failed - called with a change that could not be written.
 * @returns the writer.
 */
export function createGoalRecords(
  ctx: Context, life: AbortSignal, root: () => Agent | undefined, failed: (seat: Seat, change: GoalChange, error: unknown) => void,
): GoalRecords {
  /**
   * Write a change through the place's live agent. The record never continues the agent: a goal that is created,
   * edited or resumed is disarmed at once.
   * @throws what the goal service throws, such as for a revision another write has replaced.
   */
  const write = (seat: Seat, agent: Agent, change: GoalChange): void => {
    const ref = seat.goal
    let view: GoalView | undefined
    if (change.kind === 'open') {
      // An agent brought back from its saved Session keeps the goal it was given at its first start.
      if (ctx.goals.get(agent) === undefined) ctx.goals.create(agent, { objective: taskText(seat.task, seat.expected) })
      view = ctx.goals.disarm(agent)
    } else {
      if (ref === undefined) return
      switch (change.kind) {
        case 'edit':
          ctx.goals.edit(agent, ref, { objective: taskText(seat.task, seat.expected) })
          view = ctx.goals.disarm(agent)
          break
        case 'resume':
          ctx.goals.resume(agent, ref)
          view = ctx.goals.disarm(agent)
          break
        case 'complete':
          view = ctx.goals.complete(agent, ref)
          break
        case 'block':
          view = ctx.goals.block(agent, ref, { code: 'stopped-with-task-open', message: change.message })
          break
        /* v8 ignore next 2 -- closed GoalChange union exhaustiveness guard */
        default:
          assertNever(change)
      }
    }
    /* v8 ignore next -- disarm returns undefined only when no goal is current, and one was just written */
    seat.goal = view === undefined ? undefined : { id: view.id, revision: view.revision }
  }

  return {
    async mark(seat, change) {
      const authority = root()
      try {
        if (seat.agent !== undefined) write(seat, seat.agent, change)
        else if (seat.goal !== undefined && authority !== undefined) {
          await ctx.subagents.maintain(seat.id, { kind: 'ancestor', agent: authority }, life, (agent) => { write(seat, agent, change) })
        }
      } catch (error: unknown) {
        failed(seat, change, error)
      }
    },
  }
}
