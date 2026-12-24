/**
 * The queue for a place among the live agents of the tree. Agents that are called back go first, because they finish
 * something; after them starts go in the order of the tree, so that one branch is finished before the next one opens.
 * @module
 */

/** Something that needs a place. */
export interface Wanted<T> {
  /** Whether it brings back an agent that has begun already. */
  readonly back: boolean
  /** Place of its team in the order of hiring, from the first team down. */
  readonly order: readonly number[]
  /** Whether it is to wait although a place is free, as while its team is paused. */
  readonly held: () => boolean
  /** Take the place; rejects with an error `isFull` knows when there was none after all. */
  readonly start: () => Promise<T>
}

/** The queue. */
export interface Places {
  /**
   * Wait for a place and take it.
   * @param wanted - what needs it.
   * @returns what its start gave back; rejects with the start's error, or when the run ends first.
   */
  take<T>(wanted: Wanted<T>): Promise<T>
  /** Look at the queue again, after something that was held may go on. */
  look(): void
}

interface Entry extends Omit<Wanted<unknown>, 'start'> {
  /** Whether it started, or failed for good. */
  readonly attempt: () => Promise<'settled' | 'full'>
  readonly fail: (error: unknown) => void
}

/**
 * Which of two teams is started first: the one whose branch was hired earlier, and a team before those it hires.
 * @param a - the order of one team.
 * @param b - the order of the other.
 * @returns a negative number when `a` goes first.
 */
export function byBranch(a: readonly number[], b: readonly number[]): number {
  for (const [level, own] of a.entries()) {
    const other = b[level]
    if (other === undefined) return 1
    if (own !== other) return own - other
  }
  return a.length - b.length
}

/**
 * Create a queue.
 * @param spec - `isFree`: whether the tree has a place now; `isFull`: whether an error says that it had none; `atOnce`:
 * the most starts under way at a time; `waitMs`: how long to wait before looking again; `signal`: ends every wait.
 * @returns the queue.
 */
export function createPlaces(spec: {
  readonly isFree: () => boolean
  readonly isFull: (error: unknown) => boolean
  readonly atOnce: number
  readonly waitMs: number
  readonly signal: AbortSignal
}): Places {
  const queue: Entry[] = []
  let under = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const later = (): void => {
    if (timer !== undefined || queue.length === 0 || spec.signal.aborted) return
    timer = setTimeout(() => {
      timer = undefined
      look()
    }, spec.waitMs)
  }

  const look = (): void => {
    queue.sort((a, b) => Number(b.back) - Number(a.back) || byBranch(a.order, b.order))
    while (under < spec.atOnce) {
      // An agent called back may be resident still, and needs no place then: only its start can tell.
      const index = queue.findIndex(entry => !entry.held() && (entry.back || spec.isFree()))
      const [entry] = index < 0 ? [] : queue.splice(index, 1)
      if (entry === undefined) break
      under += 1
      void entry.attempt().then((came) => {
        under -= 1
        if (came === 'settled') look()
        else {
          queue.push(entry)
          later()
        }
      })
    }
    later()
  }

  spec.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    for (const entry of queue.splice(0)) entry.fail(spec.signal.reason)
  }, { once: true })

  return {
    look,
    take<T>(wanted: Wanted<T>) {
      const { promise, resolve, reject } = Promise.withResolvers<T>()
      queue.push({
        back: wanted.back,
        order: wanted.order,
        held: wanted.held,
        fail: reject,
        attempt: async () => {
          try {
            resolve(await wanted.start())
          } catch (error: unknown) {
            if (spec.isFull(error) && !spec.signal.aborted) return 'full'
            reject(error)
          }
          return 'settled'
        },
      })
      look()
      return promise
    },
  }
}

/**
 * Let a fixed number of tasks run at a time; further ones wait in the order they were added.
 * @param atATime - the number.
 * @returns runs a task when its turn comes, and settles as the task does.
 */
export function createTurns(atATime: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async (task) => {
    if (running >= atATime) await new Promise<void>((go) => { waiting.push(go) })
    else running += 1
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      // The turn goes straight to the next one, so the number running stays the same.
      if (next === undefined) running -= 1
      else next()
    }
  }
}
