import { getEventListeners } from 'node:events'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { compareRanks, createJobWatch, createPlaces, createStartLine, isHeavy } from '../src/places.ts'
import type { HeavyRule, Rank, StartLine } from '../src/places.ts'

const RETRY_MS = 5000
const POLL_MS = 2000

beforeEach(() => { vi.useFakeTimers() })

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Let everything run that waits for no time to pass. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

/** The name or the failure a promise settles with; reading it keeps a rejection from being unhandled. */
function outcomeOf<T>(promise: Promise<T>): Promise<unknown> {
  return promise.catch((error: unknown) => error)
}

/** Remove everything from memory that nothing refers to any more. */
async function collectGarbage(): Promise<void> {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  for (let pass = 0; pass < 5; pass += 1) {
    collect()
    // What a WeakRef was made of or read from stays until the event loop has turned.
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  }
}

describe('compareRanks', () => {
  it('compares element by element, the lower one first', () => {
    const ranks: Rank[] = [[2], [1, 5], [1, 2, 9], [1, 2, 3], [0, 9]]
    expect(ranks.sort(compareRanks)).toEqual([[0, 9], [1, 2, 3], [1, 2, 9], [1, 5], [2]])
  })

  it('counts a missing element as 0', () => {
    expect(compareRanks([1], [1, 0])).toBe(0)
    expect(compareRanks([], [])).toBe(0)
    expect(compareRanks([1], [1, 1])).toBeLessThan(0)
    expect(compareRanks([1, 1], [1])).toBeGreaterThan(0)
    expect(compareRanks([1, -1], [1])).toBeLessThan(0)
  })

  it('compares what comes after an endless element that both have', () => {
    expect(compareRanks([Infinity, 1], [Infinity, 2])).toBeLessThan(0)
    expect(compareRanks([Infinity], [7])).toBeGreaterThan(0)
  })
})

/** The failure of an attempt that found nothing free. */
class Full extends Error {}

/** Starts against a number of free places; `made` names every attempt in the order in which they were made. */
class Tree {
  readonly made: string[] = []

  constructor(public free: number) {}

  start(name: string): () => Promise<string> {
    return async () => {
      this.made.push(name)
      if (this.free === 0) throw new Full('nothing is free')
      this.free -= 1
      return name
    }
  }
}

/** Calls that end when the test says so, in the order in which they were made. */
class Held<T> {
  readonly made: PromiseWithResolvers<T>[] = []

  readonly call = (): Promise<T> => {
    const one = Promise.withResolvers<T>()
    this.made.push(one)
    return one.promise
  }

  /** End one of the calls as an attempt that found nothing free. */
  refuse(index: number): void {
    this.made[index]!.reject(new Full('nothing is free'))
  }
}

describe('createStartLine', () => {
  const reason = new Error('the run is over')
  let ending: AbortController
  let line: StartLine

  beforeEach(() => {
    ending = new AbortController()
    line = createStartLine({ isFull: error => error instanceof Full, retryMs: RETRY_MS, signal: ending.signal })
  })

  it('makes an attempt at once while nobody waits, several at the same time', async () => {
    const held = new Held<string>()
    const one = line.run([2], held.call)
    const two = line.run([1], held.call)
    expect(held.made).toHaveLength(2)
    expect(line.waiting).toBe(0)

    held.made[1]!.resolve('two')
    await expect(two).resolves.toBe('two')
    held.made[0]!.resolve('one')
    await expect(one).resolves.toBe('one')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('makes a refused attempt again every retryMs until it goes through', async () => {
    const tree = new Tree(0)
    const one = line.run([1], tree.start('one'))
    await settle()
    expect(line.waiting).toBe(1)

    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    expect(tree.made).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(tree.made).toHaveLength(2)

    tree.free = 1
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await expect(one).resolves.toBe('one')
    expect(tree.made).toHaveLength(3)
    expect(line.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tries only the first in line, and the next right after it went through', async () => {
    const tree = new Tree(0)
    const first = line.run([1], tree.start('first'))
    await settle()
    const second = line.run([1], tree.start('second'))
    const third = line.run([1], tree.start('third'))
    await vi.advanceTimersByTimeAsync(2 * RETRY_MS)
    expect(tree.made).toEqual(['first', 'first', 'first'])
    expect(line.waiting).toBe(3)

    tree.free = 2
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second'])
    expect(tree.made.slice(3)).toEqual(['first', 'second', 'third'])
    expect(line.waiting).toBe(1)

    tree.free = 1
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await expect(third).resolves.toBe('third')
  })

  it('puts a new attempt in line while somebody waits, also when something is free by then', async () => {
    const tree = new Tree(0)
    void line.run([5], tree.start('first'))
    await settle()
    tree.free = 2
    void line.run([5], tree.start('later'))
    await settle()
    expect(tree.made).toEqual(['first'])

    line.poke()
    await settle()
    expect(tree.made).toEqual(['first', 'first', 'later'])
  })

  it('goes by rank, and by the order of the calls between equal ranks, whoever was refused first', async () => {
    const tree = new Tree(0)
    const slow = new Held<string>()
    let begun = false
    void line.run([2], () => {
      if (begun) return tree.start('slow')()
      begun = true
      return slow.call()
    })
    void line.run([2], tree.start('quick'))
    await settle()
    slow.refuse(0)
    await settle()
    for (const [name, rank] of [['last', [2, 1]], ['equal', [2, 0]], ['best', [1, 9]]] as const) {
      void line.run(rank, tree.start(name))
    }

    tree.free = 5
    line.poke()
    await settle()
    expect(tree.made).toEqual(['quick', 'best', 'slow', 'quick', 'equal', 'last'])
  })

  it('goes through a long line without a pause', async () => {
    const tree = new Tree(0)
    void line.run([0], tree.start('0'))
    await settle()
    const names = Array.from({ length: 300 }, (_, index) => String(index))
    const rest = Promise.all(names.slice(1).toReversed().map(name => line.run([Number(name)], tree.start(name))))

    tree.free = names.length
    line.poke()
    await rest
    expect(tree.made.slice(1)).toEqual(names)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tries the first in line at a poke, and counts retryMs from there', async () => {
    const tree = new Tree(0)
    const one = line.run([1], tree.start('one'))
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    line.poke()
    await settle()
    expect(tree.made).toHaveLength(2)

    tree.free = 1
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    expect(tree.made).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    await expect(one).resolves.toBe('one')
  })

  it('does nothing at a poke while nobody waits', () => {
    line.poke()
    expect(line.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tries again at once when something became free while the attempt that was refused was under way', async () => {
    const held = new Held<string>()
    void line.run([1], held.call)
    // The first attempt is made before anybody waits.
    line.poke()
    held.refuse(0)
    await settle()
    expect(held.made).toHaveLength(2)

    // The second one is made from the line.
    line.poke()
    expect(held.made).toHaveLength(2)
    held.refuse(1)
    await settle()
    expect(held.made).toHaveLength(3)

    held.refuse(2)
    await settle()
    expect(held.made).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('tries nobody else while one in line is being tried, whatever is refused beside the line', async () => {
    const held = new Held<string>()
    void line.run([1], held.call)
    void line.run([2], held.call)
    void line.run([3], held.call)
    held.refuse(0)
    await settle()
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(held.made).toHaveLength(4)

    // One is refused before something became free and one after it.
    held.refuse(1)
    await settle()
    expect([line.waiting, vi.getTimerCount()]).toEqual([2, 0])
    line.poke()
    held.refuse(2)
    await settle()
    expect([line.waiting, vi.getTimerCount()]).toEqual([3, 0])
    expect(held.made).toHaveLength(4)
  })

  it('counts retryMs from the last try, also when an attempt beside the line was refused during it', async () => {
    const held = new Held<string>()
    void line.run([1], held.call)
    void line.run([2], held.call)
    held.refuse(0)
    await settle()
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    held.refuse(1)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    held.refuse(2)
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1)
    expect(held.made).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(held.made).toHaveLength(4)
  })

  it('does not try the line because an attempt beside it went through', async () => {
    const tree = new Tree(0)
    const held = new Held<string>()
    const beside = line.run([1], held.call)
    void line.run([1], tree.start('waiting'))
    await settle()
    line.poke()
    await settle()
    expect(tree.made).toHaveLength(2)

    held.made[0]!.resolve('beside')
    await beside
    await settle()
    expect(tree.made).toHaveLength(2)
  })

  it('tries a better rank next that came while the first in line was being tried', async () => {
    const tree = new Tree(0)
    const held = new Held<string>()
    void line.run([5], held.call)
    held.refuse(0)
    await settle()
    line.poke()
    void line.run([9], tree.start('worse'))
    void line.run([1], tree.start('better'))
    tree.free = 2
    held.made[1]!.resolve('first')
    await settle()
    expect(tree.made).toEqual(['better', 'worse'])
  })

  it('rejects only the caller whose attempt failed for another reason, and tries the next', async () => {
    const tree = new Tree(0)
    const held = new Held<string>()
    const broken = outcomeOf(line.run([1], held.call))
    const next = line.run([2], tree.start('next'))
    held.refuse(0)
    await settle()
    line.poke()
    tree.free = 1
    const failure = new Error('no such model')
    held.made[1]!.reject(failure)
    await expect(broken).resolves.toBe(failure)
    await expect(next).resolves.toBe('next')
  })

  it('tries the first in line when an attempt made beside the line failed for another reason', async () => {
    const tree = new Tree(0)
    const held = new Held<string>()
    const broken = outcomeOf(line.run([1], held.call))
    const waiting = line.run([2], tree.start('waiting'))
    await settle()
    expect(line.waiting).toBe(1)

    // What the broken start held is free again.
    tree.free = 1
    const failure = new Error('no such model')
    held.made[0]!.reject(failure)
    await expect(broken).resolves.toBe(failure)
    await expect(waiting).resolves.toBe('waiting')
  })

  it('rejects the caller of an attempt that throws before it returns a promise', async () => {
    await expect(line.run([1], () => { throw new Error('no such preset') })).rejects.toThrow('no such preset')
    expect(line.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects everybody who waits when the signal aborts, stops the timer and makes no further attempt', async () => {
    const tree = new Tree(0)
    const waiting = ['a', 'b', 'c'].map(name => outcomeOf(line.run([1], tree.start(name))))
    await settle()
    expect(line.waiting).toBe(3)
    ending.abort(reason)
    expect(line.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    await expect(Promise.all(waiting)).resolves.toEqual([reason, reason, reason])

    tree.free = 9
    await expect(line.run([1], tree.start('late'))).rejects.toBe(reason)
    line.poke()
    await settle()
    expect(tree.made).toEqual(['a', 'b', 'c'])
  })

  it('makes no attempt at a poke by a listener of the signal that is called before the line knows of the abort', async () => {
    const over = new AbortController()
    let poke = (): void => undefined
    over.signal.addEventListener('abort', () => { poke() })
    const own = createStartLine({ isFull: error => error instanceof Full, retryMs: RETRY_MS, signal: over.signal })
    poke = () => { own.poke() }
    const tree = new Tree(0)
    const waiting = outcomeOf(own.run([1], tree.start('one')))
    await settle()
    tree.free = 1
    over.abort(reason)
    await expect(waiting).resolves.toBe(reason)
    expect(tree.made).toEqual(['one'])
  })

  it('leaves an attempt under way to settle by itself when the signal aborts', async () => {
    const held = new Held<string>()
    const beside = line.run([1], held.call)
    const inLine = line.run([1], held.call)
    held.refuse(1)
    await settle()
    line.poke()
    ending.abort(reason)

    held.made[0]!.resolve('beside')
    held.made[2]!.resolve('in line')
    await expect(Promise.all([beside, inLine])).resolves.toEqual(['beside', 'in line'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers every caller whenever the signal aborts around a refusal', async () => {
    for (let count = 0; count < 8; count += 1) {
      const over = new AbortController()
      const own = createStartLine({ isFull: error => error instanceof Full, retryMs: RETRY_MS, signal: over.signal })
      const held = new Held<string>()
      const first = outcomeOf(own.run([1], held.call))
      const second = outcomeOf(own.run([2], held.call))
      held.refuse(0)
      await settle()
      own.poke()
      // One attempt from the line and one beside it are refused as the signal aborts.
      held.refuse(1)
      held.refuse(2)
      for (let tick = 0; tick < count; tick += 1) await Promise.resolve()
      over.abort(reason)
      await expect(Promise.all([first, second])).resolves.toEqual([reason, reason])
      expect(own.waiting).toBe(0)
      expect(held.made).toHaveLength(3)
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('does not keep the process alive with its timer', async () => {
    const started = vi.spyOn(globalThis, 'setTimeout')
    void line.run([1], new Tree(0).start('one'))
    await settle()
    expect(vi.getTimerCount()).toBe(1)
    expect(started.mock.results.map(result => (result.value as NodeJS.Timeout).hasRef())).toEqual([false])
  })
})

describe('isHeavy', () => {
  const rules: HeavyRule[] = [
    { tool: /^browser_/, command: undefined },
    { tool: /^bash$/, command: /\b(?:vite build|playwright)\b/ },
  ]

  it('takes every call of a tool whose rule names no command', () => {
    expect(isHeavy(rules, { name: 'browser_open', arguments: { url: 'http://localhost' } })).toBe(true)
    expect(isHeavy(rules, { name: 'browser_open', arguments: undefined })).toBe(true)
    expect(isHeavy(rules, { name: 'open_browser_', arguments: {} })).toBe(false)
  })

  it('takes the calls whose command the rule names', () => {
    expect(isHeavy(rules, { name: 'bash', arguments: { command: 'cd game && npx playwright test' } })).toBe(true)
    expect(isHeavy(rules, { name: 'bash', arguments: { command: 'ls' } })).toBe(false)
    expect(isHeavy(rules, { name: 'read', arguments: { command: 'npx playwright test' } })).toBe(false)
  })

  it('does not take a call without a command that is a string', () => {
    for (const args of [undefined, null, 'npx playwright test', {}, { command: 7 }, { command: ['playwright'] }]) {
      expect(isHeavy(rules, { name: 'bash', arguments: args })).toBe(false)
    }
    expect(isHeavy([], { name: 'bash', arguments: { command: 'npx playwright test' } })).toBe(false)
  })

  it('gives the same call the same answer every time, also for a pattern with the flag g', () => {
    const global: HeavyRule[] = [{ tool: /bash/g, command: /playwright/g }]
    const call = { name: 'bash', arguments: { command: 'npx playwright test' } }
    expect([1, 2, 3].map(() => isHeavy(global, call))).toEqual([true, true, true])
  })
})

describe('createPlaces', () => {
  const never = new AbortController().signal

  it('gives out a number of places at once, and a place that is given back to the first in line', async () => {
    const places = createPlaces({ count: 2, room: undefined, pollMs: POLL_MS })
    const given: string[] = []
    const take = async (name: string, rank: Rank): Promise<() => void> => {
      const giveBack = await places.take(rank, never)
      given.push(name)
      return giveBack
    }
    const [one, two] = await Promise.all([take('one', [5]), take('two', [5])])
    const rest = [take('late', [2]), take('equal', [1]), take('equal, later', [1, 0]), take('first', [0, 3])]
    await settle()
    expect(given).toEqual(['one', 'two'])
    expect([places.taken, places.waiting]).toEqual([2, 4])

    one()
    two()
    await settle()
    expect(given.slice(2)).toEqual(['first', 'equal'])
    expect([places.taken, places.waiting]).toEqual([2, 2])

    ;(await rest[3]!)()
    ;(await rest[1]!)()
    for (const giveBack of await Promise.all(rest)) giveBack()
    expect(given.slice(4)).toEqual(['equal, later', 'late'])
    expect([places.taken, places.waiting]).toEqual([0, 0])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('takes a place back once, however often it is given back', async () => {
    const places = createPlaces({ count: 1, room: undefined, pollMs: POLL_MS })
    const giveBack = await places.take([1], never)
    const second = places.take([1], never)
    const third = places.take([1], never)
    giveBack()
    giveBack()
    expect([places.taken, places.waiting]).toEqual([1, 1])
    ;(await second)()
    giveBack()
    await third
    expect([places.taken, places.waiting]).toEqual([1, 0])
  })

  it('lets somebody whose signal aborts leave the line with the signal\'s reason', async () => {
    const places = createPlaces({ count: 1, room: undefined, pollMs: POLL_MS })
    const giveBack = await places.take([1], never)
    const gone = new AbortController()
    const leaving = outcomeOf(places.take([1], gone.signal))
    const staying = places.take([2], never)
    const reason = new Error('the call was cancelled')
    gone.abort(reason)
    await expect(leaving).resolves.toBe(reason)
    expect([places.taken, places.waiting]).toEqual([1, 1])

    giveBack()
    await staying
    expect(places.taken).toBe(1)
    await expect(places.take([1], gone.signal)).rejects.toBe(reason)
    expect([places.taken, places.waiting]).toEqual([1, 0])
  })

  it('gives a place that comes back during an abort to nobody who waits under the same signal', async () => {
    const places = createPlaces({ count: 1, room: undefined, pollMs: POLL_MS })
    const turn = new AbortController()
    const giveBack = await places.take([1], turn.signal)
    // This listener is called before the one that ends the wait of the second call.
    turn.signal.addEventListener('abort', giveBack)
    const sameTurn = outcomeOf(places.take([1], turn.signal))
    const other = places.take([2], never)
    const reason = new Error('the turn was stopped')
    turn.abort(reason)
    await expect(sameTurn).resolves.toBe(reason)
    await other
    expect([places.taken, places.waiting]).toEqual([1, 0])
  })

  it('keeps a place out after an abort until it is given back, and listens to the signal no longer', async () => {
    const places = createPlaces({ count: 1, room: undefined, pollMs: POLL_MS })
    const holding = new AbortController()
    const giveBack = await places.take([1], holding.signal)
    expect(getEventListeners(holding.signal, 'abort')).toEqual([])
    holding.abort(new Error('the call was cancelled'))
    expect(places.taken).toBe(1)
    giveBack()
    expect(places.taken).toBe(0)
  })

  it('leaves the others in line when the signal of somebody who was just given a place aborts', async () => {
    const places = createPlaces({ count: 1, room: undefined, pollMs: POLL_MS })
    const caller = new AbortController()
    const given = places.take([1], caller.signal)
    const waiting = places.take([1], never)
    // The place is out already, and the caller has not been told yet.
    caller.abort(new Error('the call was cancelled'))
    expect([places.taken, places.waiting]).toEqual([1, 1])
    ;(await given)()
    await waiting
    expect([places.taken, places.waiting]).toEqual([1, 0])
  })

  it('asks for room before each grant, and again after pollMs when there is none or the question fails', async () => {
    const answers = [
      () => Promise.resolve(false),
      () => Promise.reject(new Error('no figures')),
      () => { throw new Error('no such command') },
      () => Promise.resolve(true),
    ]
    let asked = 0
    const places = createPlaces({ count: 1, room: () => answers[asked++]!(), pollMs: POLL_MS })
    const waiting = places.take([1], never)
    for (const before of [1, 2, 3]) {
      await settle()
      expect([asked, places.taken, places.waiting]).toEqual([before, 0, 1])
      await vi.advanceTimersByTimeAsync(POLL_MS - 1)
      expect(asked).toBe(before)
      await vi.advanceTimersByTimeAsync(1)
    }
    await waiting
    expect([asked, places.taken, places.waiting]).toEqual([4, 1, 0])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives the next place pollMs after a grant at the earliest, also when nobody waited in between', async () => {
    const room = vi.fn(() => Promise.resolve(true))
    const places = createPlaces({ count: 9, room, pollMs: POLL_MS })
    await places.take([1], never)
    const second = places.take([1], never)
    await vi.advanceTimersByTimeAsync(POLL_MS - 1)
    expect([room.mock.calls.length, places.taken]).toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(1)
    await second
    expect(vi.getTimerCount()).toBe(0)

    await vi.advanceTimersByTimeAsync(POLL_MS / 2)
    const third = places.take([1], never)
    await vi.advanceTimersByTimeAsync(POLL_MS / 2 - 1)
    expect(places.taken).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    await third

    await vi.advanceTimersByTimeAsync(POLL_MS)
    await places.take([1], never)
    expect([room.mock.calls.length, places.taken]).toEqual([4, 4])
  })

  it('keeps to pollMs on the clock when the timer runs out a little early', async () => {
    const room = vi.fn(() => Promise.resolve(true))
    // A timer counts whole milliseconds, so this one runs out half a millisecond before the time has come.
    const places = createPlaces({ count: 2, room, pollMs: POLL_MS + 0.5 })
    await places.take([1], never)
    const second = places.take([1], never)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect([room.mock.calls.length, vi.getTimerCount()]).toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(1)
    await second
    expect(room).toHaveBeenCalledTimes(2)
  })

  it('runs no timer while every place is out, and asks for room when one is given back', async () => {
    const room = vi.fn(() => Promise.resolve(true))
    const places = createPlaces({ count: 1, room, pollMs: POLL_MS })
    const giveBack = await places.take([1], never)
    const next = places.take([1], never)
    await vi.advanceTimersByTimeAsync(3 * POLL_MS)
    expect([room.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0])
    giveBack()
    await next
    expect(room).toHaveBeenCalledTimes(2)
  })

  it('chooses the first in line at the grant and asks one question at a time', async () => {
    const asked = new Held<boolean>()
    const places = createPlaces({ count: 2, room: asked.call, pollMs: POLL_MS })
    const given: string[] = []
    void places.take([5], never).then(() => { given.push('came first') })
    void places.take([1], never).then(() => { given.push('better rank') })
    expect(asked.made).toHaveLength(1)
    asked.made[0]!.resolve(true)
    await settle()
    expect(given).toEqual(['better rank'])
    expect(places.waiting).toBe(1)
  })

  it('gives nothing out when nobody waits any more as the answer comes, and asks the next one at once', async () => {
    const asked = new Held<boolean>()
    const places = createPlaces({ count: 1, room: asked.call, pollMs: POLL_MS })
    const gone = new AbortController()
    const leaving = outcomeOf(places.take([1], gone.signal))
    gone.abort()
    await leaving
    asked.made[0]!.resolve(true)
    await settle()
    expect([places.taken, vi.getTimerCount()]).toEqual([0, 0])

    const next = places.take([1], never)
    expect(asked.made).toHaveLength(2)
    asked.made[1]!.resolve(true)
    await next
    expect(places.taken).toBe(1)
  })

  it('runs its timer only while somebody waits, and does not keep the process alive with it', async () => {
    const started = vi.spyOn(globalThis, 'setTimeout')
    const room = vi.fn(() => Promise.resolve(false))
    const places = createPlaces({ count: 1, room, pollMs: POLL_MS })
    const [one, two] = [new AbortController(), new AbortController()]
    const leaving = [one, two].map(({ signal }) => outcomeOf(places.take([1], signal)))
    await settle()
    expect(vi.getTimerCount()).toBe(1)
    expect(started.mock.results.map(result => (result.value as NodeJS.Timeout).hasRef())).toEqual([false])
    one.abort()
    expect(vi.getTimerCount()).toBe(1)
    two.abort()
    expect(vi.getTimerCount()).toBe(0)
    await Promise.all(leaving)

    // Somebody who comes later is still held to the time since the last answer.
    void outcomeOf(places.take([1], never))
    await vi.advanceTimersByTimeAsync(POLL_MS - 1)
    expect(room).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(room).toHaveBeenCalledTimes(2)
  })

  it('leaves no timer running when somebody comes at the moment it is due', async () => {
    const places = createPlaces({ count: 2, room: () => Promise.resolve(true), pollMs: POLL_MS })
    const gone = new AbortController()
    await places.take([1], never)
    // This timer was started first, so it runs before the one of the places that is due at the same time.
    const came = Promise.withResolvers<unknown>()
    setTimeout(() => {
      came.resolve(outcomeOf(places.take([0], never)))
      expect(vi.getTimerCount()).toBe(0)
    }, POLL_MS)
    const waiting = outcomeOf(places.take([1], gone.signal))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await came.promise
    expect([places.taken, places.waiting, vi.getTimerCount()]).toEqual([2, 1, 0])
    gone.abort()
    await waiting
  })

  it('either gives a place or rejects, whenever the signal aborts around the answer', async () => {
    const reason = new Error('the call was cancelled')
    const seen = new Set<unknown>()
    for (let count = 0; count < 10; count += 1) {
      const places = createPlaces({ count: 1, room: () => Promise.resolve(true), pollMs: POLL_MS })
      const caller = new AbortController()
      const outcome = outcomeOf(places.take([1], caller.signal).then((giveBack) => {
        giveBack()
        return 'given'
      }))
      for (let tick = 0; tick < count; tick += 1) await Promise.resolve()
      caller.abort(reason)
      seen.add(await outcome)
      expect([places.taken, places.waiting, vi.getTimerCount()]).toEqual([0, 0, 0])
    }
    expect(seen).toEqual(new Set([reason, 'given']))
  })
})

describe('createJobWatch', () => {
  it('calls back at once for a call that has started no job or whose jobs have all settled', () => {
    const watch = createJobWatch()
    const done = vi.fn()
    watch.afterJobs('call-1', done)
    expect(done).toHaveBeenCalledTimes(1)

    watch.registered('call-1', 'bash-1')
    watch.settled('bash-1')
    watch.afterJobs('call-1', done)
    expect(done).toHaveBeenCalledTimes(2)
  })

  it('calls back once when the last job of the call has settled, whatever other calls have running', () => {
    const watch = createJobWatch()
    const done = vi.fn()
    watch.registered('call-1', 'bash-1')
    watch.registered('call-1', 'bash-2')
    watch.registered('call-2', 'bash-3')
    watch.registered('call-2', 'bash-4')
    watch.afterJobs('call-1', done)
    watch.settled('bash-3')
    watch.settled('bash-1')
    expect(done).not.toHaveBeenCalled()
    watch.settled('bash-2')
    expect(done).toHaveBeenCalledTimes(1)
    watch.settled('bash-2')
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('does not wait for a job the call starts later', () => {
    const watch = createJobWatch()
    const [first, second] = [vi.fn(), vi.fn()]
    watch.registered('call-1', 'bash-1')
    watch.afterJobs('call-1', first)
    watch.registered('call-1', 'bash-2')
    watch.afterJobs('call-1', second)
    watch.settled('bash-1')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    watch.settled('bash-2')
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('passes over a job it was never told of', () => {
    const watch = createJobWatch()
    const done = vi.fn()
    watch.registered('call-1', 'bash-1')
    watch.afterJobs('call-1', done)
    watch.settled('bash-9')
    expect(done).not.toHaveBeenCalled()
  })

  it('keeps nothing of a call whose jobs have settled', async () => {
    vi.useRealTimers()
    const watch = createJobWatch()
    const calls = Array.from({ length: 20 }, (_, index) => String(index)).map((name) => {
      const done = (): void => undefined
      watch.registered(name, `bash-${name}`)
      watch.afterJobs(name, done)
      return { job: `bash-${name}`, done: new WeakRef(done) }
    })
    for (const { job } of calls.slice(0, 15)) watch.settled(job)
    await collectGarbage()
    expect(calls.filter(({ done }) => done.deref() !== undefined).map(({ job }) => job))
      .toEqual(calls.slice(15).map(({ job }) => job))
  })
})
