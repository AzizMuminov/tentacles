/**
 * Tasks in lanes: the tasks of one lane run one after another in the order they were added, and no lane waits
 * for another.
 * @module
 */

/** The lanes of one owner. */
export interface Lanes {
  /**
   * Add `task` to the lane `key`. It starts once every task added to that lane before it has settled, whether
   * those were fulfilled or rejected.
   * @param key - the lane.
   * @param task - the work to run.
   * @returns settles as `task` does.
   */
  run<T>(key: string, task: () => Promise<T>): Promise<T>
  /**
   * Wait for every lane to be empty, tasks added during the wait included.
   * @returns settles once no task is left; never rejects.
   */
  idle(): Promise<void>
}

/**
 * Create a set of lanes with no task in them.
 * @returns the lanes.
 */
export function createLanes(): Lanes {
  /** Settles with the last task added to each lane that still has one, and never rejects. */
  const last = new Map<string, Promise<void>>()
  return {
    run(key, task) {
      const before = last.get(key)
      const ran = before === undefined ? task() : before.then(task)
      const settled = ran.then(() => undefined, () => undefined)
      last.set(key, settled)
      void settled.then(() => {
        if (last.get(key) === settled) last.delete(key)
      })
      return ran
    },
    async idle() {
      while (last.size > 0) await Promise.all(last.values())
    },
  }
}
