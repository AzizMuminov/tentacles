/**
 * Waiting in line: starts that are tried again while nothing is free, a limited number of places for heavy tool
 * calls, and the background jobs that a tool call leaves running after it has returned.
 * @module
 */

/** Place in a line: compared element by element, a missing element counts as 0; the lower one goes first. */
export type Rank = readonly number[]

/**
 * Compare two ranks, as a sort does.
 * @param a - one rank.
 * @param b - the other rank.
 * @returns a number below 0 when `a` goes first, above 0 when `b` does, 0 when they are equal.
 */
export function compareRanks(a: Rank, b: Rank): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0
    const right = b[index] ?? 0
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}

/** Somebody in line. */
interface Waiter {
  readonly rank: Rank
  /** Counted up with every arrival; the lower one goes first between equal ranks. */
  readonly arrival: number
}

/** Put somebody in line where their rank and arrival belong. */
function enter<W extends Waiter>(line: W[], waiter: W): void {
  line.push(waiter)
  line.sort((a, b) => compareRanks(a.rank, b.rank) || a.arrival - b.arrival)
}

/** Take somebody out of the line; nothing happens when they are not in it. */
function leave<W extends Waiter>(line: W[], waiter: W): void {
  const at = line.indexOf(waiter)
  if (at >= 0) line.splice(at, 1)
}

/** One timer, started again and again, that does not keep the process alive. */
interface Timer {
  /** Start it; a timer that is running goes on unchanged. */
  start(ms: number): void
  stop(): void
}

/** Create a timer that calls `elapsed` each time it runs out. */
function createTimer(elapsed: () => void): Timer {
  let running: NodeJS.Timeout | undefined
  return {
    start(ms) {
      running ??= setTimeout(() => {
        running = undefined
        elapsed()
      }, ms).unref()
    },
    stop() {
      clearTimeout(running)
      running = undefined
    },
  }
}

/** Attempts that may fail because nothing is free, made in order of rank until each has gone through. */
export interface StartLine {
  /**
   * Run `attempt` when its turn has come, again after every failure that `isFull` recognises. While nobody waits, its
   * turn is at once.
   * @param rank - place in the line; equal ranks go in the order in which `run` was called.
   * @param attempt - makes one attempt. It must settle, because nobody else in line is tried before it has, and it
   * must not call `poke` when it finds nothing free, because it would then be made again without a pause.
   * @returns settles as the attempt that went through, or failed for another reason, does; rejects with the reason of
   * the line's signal when that aborts during the wait or has aborted before.
   */
  run<T>(rank: Rank, attempt: () => Promise<T>): Promise<T>
  /**
   * Something may have become free: try the first in line now. When somebody in line is being tried already and finds
   * nothing free, the first in line is tried once more right after.
   */
  poke(): void
  /** How many are in line, the one being tried again included. */
  readonly waiting: number
}

/** How an attempt ended. After `full` its caller still waits; after the other two its caller has the outcome. */
type Ended = 'through' | 'full' | 'failed'

/** Somebody whose attempt is made when its turn comes. */
interface Starter extends Waiter {
  /** Make the attempt; never rejects. */
  readonly tryOnce: () => Promise<Ended>
  /** Reject the caller. */
  readonly reject: (reason: unknown) => void
}

/**
 * Create a line of attempts in which nobody waits.
 * @param spec - `isFull`: whether a failure says that nothing is free; `retryMs`: how long after a try the first in
 * line is tried again, at most 2147483647, because a timer that is given more runs out at once; `signal`: ends the line.
 * Its abort rejects everybody who waits; an attempt under way settles by itself, and its caller is rejected with the
 * signal's reason when it finds nothing free.
 * @returns the line.
 */
export function createStartLine(spec: {
  readonly isFull: (error: unknown) => boolean
  readonly retryMs: number
  readonly signal: AbortSignal
}): StartLine {
  const { isFull, retryMs, signal } = spec
  const line: Starter[] = []
  let arrivals = 0
  /** Counted up whenever something may have become free: an attempt that began before that may have missed it. */
  let freed = 0
  /** The one in line whose attempt is under way. */
  let trying: Starter | undefined
  /** Runs while somebody waits and nobody in line is being tried. */
  const timer = createTimer(() => { void tryLine() })

  const tryLater = (): void => {
    if (line.length > 0 && trying === undefined) timer.start(retryMs)
  }

  /** Try the first in line, then the next, until one finds nothing free or nobody waits. */
  const tryLine = async (): Promise<void> => {
    timer.stop()
    // A listener of the signal that is called before the one below may poke: nobody is tried any more then.
    if (trying !== undefined || signal.aborted) return
    for (trying = line[0]; trying !== undefined; trying = line[0]) {
      const before = freed
      const ended = await trying.tryOnce()
      if (ended !== 'full') leave(line, trying)
      // The abort has emptied the line and left this one to its attempt.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the attempt is awaited
      else if (signal.aborted) trying.reject(signal.reason)
      else if (freed === before) break
    }
    trying = undefined
    tryLater()
  }

  /** Make the first attempt of somebody who came while nobody waited; they join the line when nothing is free. */
  const tryAlone = async (starter: Starter): Promise<void> => {
    const before = freed
    const ended = await starter.tryOnce()
    if (ended === 'through') return
    if (ended === 'full') {
      // Whoever joined after the abort would wait for ever: the abort rejects those who are in line when it comes.
      if (signal.aborted) starter.reject(signal.reason)
      else enter(line, starter)
    }
    if (freed === before) tryLater()
    else void tryLine()
  }

  signal.addEventListener('abort', () => {
    timer.stop()
    for (const starter of line.splice(0)) {
      if (starter !== trying) starter.reject(signal.reason)
    }
  }, { once: true })

  return {
    async run<T>(rank: Rank, attempt: () => Promise<T>): Promise<T> {
      signal.throwIfAborted()
      const { promise, resolve, reject } = Promise.withResolvers<T>()
      arrivals += 1
      const starter: Starter = {
        rank,
        arrival: arrivals,
        async tryOnce() {
          try {
            resolve(await attempt())
            return 'through'
          } catch (error: unknown) {
            if (isFull(error)) return 'full'
            reject(error)
            // A start that failed on its way has given back what it held, and nobody else tells the line.
            freed += 1
            return 'failed'
          }
        },
        reject,
      }
      if (line.length > 0) enter(line, starter)
      else void tryAlone(starter)
      return promise
    },
    poke() {
      freed += 1
      void tryLine()
    },
    get waiting() {
      return line.length
    },
  }
}

/** Which calls of a tool are heavy. */
export interface HeavyRule {
  /** Found in the name of the tool. */
  readonly tool: RegExp
  /** Found in the call's `command` argument; undefined when every call of the tool is heavy. */
  readonly command: RegExp | undefined
}

/** Whether a pattern is found in a text; `test` would give a pattern with the flag `g` another answer at the next call. */
function found(pattern: RegExp, text: string): boolean {
  return text.search(pattern) >= 0
}

/** The `command` argument of a tool call; undefined when it has none that is a string. */
function commandOf(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || !('command' in args)) return undefined
  return typeof args.command === 'string' ? args.command : undefined
}

/**
 * Whether a tool call is one of the heavy ones: its name matches `tool`, and where the rule has `command`, the call's
 * `command` argument is a string that matches it.
 * @param rules - the rules; one that fits is enough.
 * @param call - the call, with its arguments as parsed.
 * @returns whether a rule fits the call.
 */
export function isHeavy(rules: readonly HeavyRule[], call: { readonly name: string; readonly arguments: unknown }): boolean {
  const command = commandOf(call.arguments)
  return rules.some((rule) => {
    if (!found(rule.tool, call.name)) return false
    return rule.command === undefined || (command !== undefined && found(rule.command, command))
  })
}

/** A limited number of places, given out in order of rank. */
export interface Places {
  /**
   * Wait for a place.
   * @param rank - place in the line; equal ranks go in the order in which `take` was called.
   * @param signal - ends the wait. Once the place is given, an abort does not give it back.
   * @returns resolves with the function that gives the place back (calling it again does nothing); rejects with the
   * signal's reason when that aborts first.
   */
  take(rank: Rank, signal: AbortSignal): Promise<() => void>
  /** How many places are out. */
  readonly taken: number
  /** How many wait for a place. */
  readonly waiting: number
}

/** Somebody who waits for a place. */
interface Taker extends Waiter {
  /** Its abort ends the wait. They are still in line until the listener that `take` added is called. */
  readonly signal: AbortSignal
  /** Hand over the function that gives the place back. */
  readonly resolve: (giveBack: () => void) => void
}

/**
 * Create places of which none is taken.
 * @param spec - `count`: the most places that are out at a time. `room`: asked before each grant; false while there is
 * no room for one more, such as when memory is short. It must settle, because no place is given while it is asked; a
 * failure counts as false. When it is undefined, a free place goes to the first in line at once. `pollMs`: how long
 * after `false`, and after a grant, `room` is asked again at the earliest, because what was just started has not taken
 * its memory yet; it is asked sooner when the newest place given out is given back, and after `false` when any is. It
 * must be above 0: at 0, `false` would be asked about again without a pause, and nothing else in the process would run.
 * It must be at most 2147483647, because a timer that is given more runs out at once.
 * @returns the places.
 */
export function createPlaces(spec: {
  readonly count: number
  readonly room: (() => Promise<boolean>) | undefined
  readonly pollMs: number
}): Places {
  const { count, room, pollMs } = spec
  const line: Taker[] = []
  let arrivals = 0
  let taken = 0
  let asking = false
  /** From when on `room` may be asked, on the clock of `performance.now()`; it holds while nobody waits, too. */
  let askFrom = 0
  /** The arrival of whoever was given the newest place, while `askFrom` waits for it to take its memory. */
  let newest: number | undefined
  /** Runs while somebody waits for a free place and `askFrom` has not come. */
  const timer = createTimer(() => { advance() })

  /**
   * Give a place to the first in line whose signal has not aborted, who may have come while `room` was asked; nothing
   * happens when there is nobody.
   */
  const grant = (): void => {
    const first = line.find(taker => !taker.signal.aborted)
    if (first === undefined) return
    leave(line, first)
    taken += 1
    newest = first.arrival
    askFrom = performance.now() + pollMs
    let out = true
    first.resolve(() => {
      if (!out) return
      out = false
      taken -= 1
      // Whoever has ended takes no more memory. A newer one that still runs may.
      if (newest === undefined || newest === first.arrival) askFrom = 0
      advance()
    })
  }

  /** Give out the next place when one is free and somebody waits, as soon as `room` allows it. */
  const advance = (): void => {
    if (asking || line.length === 0 || taken >= count) return
    if (room === undefined) {
      grant()
      return
    }
    const wait = askFrom - performance.now()
    if (wait > 0) timer.start(wait)
    else void ask(room)
  }

  const ask = async (question: () => Promise<boolean>): Promise<void> => {
    timer.stop()
    asking = true
    let free = false
    try {
      free = await question()
    } catch (_error: unknown) {
      // Whether there is room is not known then: it counts as none, and is asked again.
    }
    asking = false
    if (free) grant()
    else {
      newest = undefined
      askFrom = performance.now() + pollMs
    }
    advance()
  }

  return {
    async take(rank, signal) {
      signal.throwIfAborted()
      const { promise, resolve, reject } = Promise.withResolvers<() => void>()
      arrivals += 1
      const taker: Taker = { rank, arrival: arrivals, signal, resolve }
      const onAbort = (): void => {
        leave(line, taker)
        if (line.length === 0) timer.stop()
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      enter(line, taker)
      advance()
      try {
        return await promise
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    get taken() {
      return taken
    },
    get waiting() {
      return line.length
    },
  }
}

/**
 * Which background jobs a tool call has started and which of them still run. The id of a tool call comes from the
 * model's provider and is not unique among agents, so `call` must name the agent as well.
 */
export interface JobWatch {
  /**
   * A job has started.
   * @param call - the tool call that started it.
   * @param job - id of the job.
   */
  registered(call: string, job: string): void
  /**
   * A job has ended.
   * @param job - id of the job; one that was never registered is passed over.
   */
  settled(job: string): void
  /**
   * Call `done` once every job the call has started so far has settled; at once when none runs.
   * @param call - the tool call.
   * @param done - called once; it must not throw.
   */
  afterJobs(call: string, done: () => void): void
}

/**
 * Create a watch that knows of no job. It keeps a job until it settles and a `done` until it is called.
 * @returns the watch.
 */
export function createJobWatch(): JobWatch {
  /** The jobs that run, each with the call that started it. */
  const running = new Map<string, string>()
  /** Every `done` to call, with the jobs it still waits for. */
  const waits = new Set<{ readonly jobs: Set<string>; readonly done: () => void }>()
  return {
    registered(call, job) {
      running.set(job, call)
    },
    settled(job) {
      running.delete(job)
      for (const wait of waits) {
        if (!wait.jobs.delete(job) || wait.jobs.size > 0) continue
        waits.delete(wait)
        wait.done()
      }
    },
    afterJobs(call, done) {
      const jobs = new Set([...running.keys()].filter(job => running.get(job) === call))
      if (jobs.size === 0) done()
      else waits.add({ jobs, done })
    },
  }
}
