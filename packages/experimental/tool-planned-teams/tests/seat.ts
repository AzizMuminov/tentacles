/** Places for tests of the functions that read them. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'

import type { Outcome, Seat } from '../src/seats.ts'
import { openRows } from '../src/stuck.ts'

/**
 * A worker's place that waits for its start. A place with a giver is put among the pieces of that giver.
 * @param name - its name without the names above it; also the name its giver knows it by.
 * @param more - what is different.
 * @returns the place.
 */
export function seatOf(name: string, more: Partial<Seat> = {}): Seat {
  const { giver, expected = ['It is made.'] } = more
  const seat: Seat = {
    id: brandString<SessionId>(`session of ${name}`),
    role: 'worker',
    name: giver === undefined ? name : `${giver.name}/${name}`,
    team: 'maps',
    giver,
    piece: giver === undefined ? undefined : name,
    planGoal: undefined,
    request: undefined,
    line: 0,
    task: 'Make it.',
    pictures: [],
    answers: [],
    inside: [],
    uses: [],
    waits: [],
    before: { names: [], findings: [] },
    folder: undefined,
    base: undefined,
    along: new Map(),
    given: {
      pieces: new Map(), left: new Map(), elsewhere: new Set(),
      finished: undefined, joins: undefined, only: undefined, names: new Set(), news: [],
    },
    state: 'waiting',
    misses: 0,
    nudges: 0,
    shortened: 0,
    asked: false,
    handover: undefined,
    result: undefined,
    last: undefined,
    reviews: 0,
    shown: undefined,
    judged: undefined,
    starting: false,
    briefed: false,
    unsent: [],
    coming: 0,
    awaits: new Set(),
    sentBack: false,
    asIs: false,
    takesOver: undefined,
    activation: undefined,
    agent: undefined,
    goal: undefined,
    outcome: Promise.withResolvers<Outcome>(),
    ...more,
    expected,
    open: more.open ?? openRows(expected.length),
  }
  giver?.given.pieces.set(name, seat)
  return seat
}
