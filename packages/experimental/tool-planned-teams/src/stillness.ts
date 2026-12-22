/**
 * Whether the work stands still: tasks are open, nobody is at work, and nothing is on its way that would bring anybody
 * back. Whoever waits is woken then, the lowest first. It stands still, too, when every place is kept by agents that
 * have a command running and only wait for others, who find no place: one of them gives up its place then.
 * @module
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

import { wholeMoved } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { PAGE_FILE } from './page.ts'
import type { Places } from './places.ts'
import { aboveOf, isAtWork } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Starts } from './starts.ts'
import { stoodStillText } from './texts.ts'

/**
 * Create the look at whether the work stands still.
 * @param colony - the shared state.
 * @param starts - starts waiting pieces and stops agents that do not go on.
 * @param places - the places for heavy commands; undefined when this run has none.
 * @param keeping - the agents that keep their place for a command while they only wait for others, each with the
 * function that ends its turn.
 * @returns the look, to be called now and then with the plan being worked on. When nobody was at work for
 * `stillMs`, it wakes the agents that wait and have nobody below them that waits.
 */
export function createStillness(
  colony: Colony, starts: Starts, places: Places | undefined, keeping: ReadonlyMap<SessionId, () => void>,
): (current: Run) => void {
  const { ctx, settings, tell } = colony
  const { divide, hire, handover } = settings.tools
  /** When nobody was found at work first; undefined while somebody is. */
  let since: number | undefined

  const isMoving = (current: Run): boolean => current.planning || current.whole.busy
    || colony.line.waiting > 0 || colony.outages.pausing > 0
    || [...colony.seats.values()].some(seat => isAtWork(seat) && (seat.coming > 0 || seat.starting))
    // Who keeps a place for a command only waits. A heavy command says nothing by itself: it is one of theirs, of an agent
    // at work, of the whole, or one the first agent left running.
    || ctx.subagents.capacityOf(current.root).running > keeping.size

  /**
   * The agent that has kept a place for a command the longest, when somebody waits for a place and nobody is at work
   * who does not wait for one or keep one; undefined otherwise.
   */
  const keeperInTheWay = (current: Run): [SessionId, () => void] | undefined => {
    const heavy = places?.waiting ?? 0
    const blocked = colony.line.waiting + heavy > 0 && ctx.subagents.capacityOf(current.root).running <= keeping.size + heavy
    return blocked ? [...keeping][0] : undefined
  }

  return (current) => {
    const open = [...colony.seats.values()].filter(isAtWork)
    const keeper = keeperInTheWay(current)
    if (open.length === 0 || (keeper === undefined && isMoving(current))) {
      since = undefined
      return
    }
    since ??= performance.now()
    if (performance.now() - since < settings.stillMs) return
    since = undefined
    if (keeper !== undefined) {
      const [id, leave] = keeper
      ctx.logger.warn(`${PLUGIN}: a command of ${colony.seats.get(id)?.name} was ended, because others wait for its place`)
      leave()
      return
    }
    // A hand-over may wait for a change of the whole that nobody makes: it looks again.
    wholeMoved(current)
    const idle = open.filter(seat => seat.state === 'working')
    const lowest = Math.max(...idle.map(seat => aboveOf(seat).length))
    const woken = idle.filter(seat => aboveOf(seat).length === lowest)
    ctx.logger.warn(`${PLUGIN}: nobody was at work, and ${open.map(seat => seat.name).join(', ')} waited`)
    for (const seat of woken) {
      if (seat.nudges >= settings.idleNudges) {
        starts.stop(seat, { reason: 'Nobody was at work on what it waited for, and it did not go on without it.' })
        continue
      }
      seat.nudges += 1
      const pieces = [...seat.given.pieces.values()].filter(piece => piece.state === 'waiting').map(piece => piece.name)
      const awaits = [...seat.awaits]
      seat.awaits.clear()
      tell(seat, stoodStillText({
        awaits, pieces, page: `${settings.planDir}/${PAGE_FILE}`, give: seat.role === 'manager' ? divide : hire, handover,
      }))
    }
  }
}
