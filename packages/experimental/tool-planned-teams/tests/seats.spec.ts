import { describe, expect, it } from 'vitest'

import {
  aboveOf, answersFor, atWorkFor, beforeOf, hasBegun, heldFor, isAtWork, isOver, isWaiting, recordFile, taskText, topOf, workKey,
} from '../src/seats.ts'
import type { Seat, SeatState } from '../src/seats.ts'

import { seatOf } from './seat.ts'

const STATES: readonly SeatState[] = ['waiting', 'working', 'queued', 'judging', 'accepted', 'stopped', 'returned', 'replaced']

const statesWith = (holds: (seat: Seat) => boolean): SeatState[] => STATES.filter(state => holds(seatOf('streets', { state })))

const names = (seats: readonly Seat[]): string[] => seats.map(seat => seat.name.replace(/^.*\//, ''))

describe('how a place stands', () => {
  it('is at work until the task is done, given back or somebody else\'s, or its agent has stopped', () => {
    expect(statesWith(isAtWork)).toEqual(['waiting', 'working', 'queued', 'judging'])
  })

  it('is over when no message brings it back to its task', () => {
    expect(statesWith(isOver)).toEqual(['accepted', 'returned', 'replaced'])
  })

  it('has begun once its first message is being put together', () => {
    expect(statesWith(hasBegun)).toEqual(STATES.slice(1))
    expect(hasBegun(seatOf('streets', { briefed: true }))).toBe(true)
  })
})

describe('the pieces an agent gave out', () => {
  it('count as at work while what they wait for is done or at work', () => {
    const giver = seatOf('maps-01')
    seatOf('streets', { giver, state: 'working' })
    seatOf('river', { giver, state: 'accepted' })
    seatOf('bridges', { giver, waits: ['streets', 'river'] })
    seatOf('print', { giver, waits: ['bridges'] })
    seatOf('old-town', { giver, starting: true })
    expect(names(atWorkFor(giver))).toEqual(['streets', 'bridges', 'print', 'old-town'])
    expect(heldFor(giver)).toEqual([])
  })

  it('are held when something they wait for has stopped or is gone, and when they wait for each other', () => {
    const giver = seatOf('maps-01')
    seatOf('streets', { giver, state: 'stopped' })
    seatOf('bridges', { giver, waits: ['streets'] })
    seatOf('print', { giver, waits: ['bridges'] })
    seatOf('index', { giver, waits: ['nothing'] })
    seatOf('one', { giver, waits: ['two'] })
    seatOf('two', { giver, waits: ['one'] })
    expect(atWorkFor(giver)).toEqual([])
    expect(names(heldFor(giver))).toEqual(['bridges', 'print', 'index', 'one', 'two'])
  })
})

describe('isWaiting', () => {
  it('is true while a message is coming, a piece is at work or something asked for is open', () => {
    expect(isWaiting(seatOf('maps-01'))).toBe(false)
    expect(isWaiting(seatOf('maps-01', { coming: 1 }))).toBe(true)
    expect(isWaiting(seatOf('maps-01', { awaits: new Set(['post 3']) }))).toBe(true)
    const giver = seatOf('maps-01')
    seatOf('streets', { giver, state: 'judging' })
    expect(isWaiting(giver)).toBe(true)
  })
})

describe('beforeOf', () => {
  it('names everybody who had the task, and what judges left open', () => {
    const seat = seatOf('streets-2', {
      before: { names: ['streets'], findings: [] }, expected: ['It is made.', 'It is clean.'], open: [[], ['There are blots.']],
    })
    const findings = [{ number: 2, expected: 'It is clean.', found: ['There are blots.'] }]
    expect(beforeOf(seat)).toEqual({ names: ['streets', 'streets-2'], findings })
  })
})

describe('the places above', () => {
  const top = seatOf('maps-01')
  const middle = seatOf('streets', { giver: top })
  const low = seatOf('old', { giver: middle })

  it('are the givers, the widest first', () => {
    expect(names(aboveOf(low))).toEqual(['maps-01', 'streets'])
    expect(aboveOf(top)).toEqual([])
    expect(topOf(low)).toBe(top)
    expect(topOf(top)).toBe(top)
  })

  it('are answered by the one piece that is the whole task, and by no other', () => {
    expect(answersFor(low)).toBe(low)
    middle.given.only = low
    expect(answersFor(low)).toBe(middle)
    top.given.only = middle
    expect(answersFor(low)).toBe(top)
  })
})

describe('workKey', () => {
  it('is the goal of the plan or the request that a place is for, whichever manager has it, and for a piece its name', () => {
    const file = 'teams/maps/goals/01-maps.md'
    const planGoal = { team: 'maps', number: 1, file, text: 'The maps.', needs: [], expected: ['It is made.'] }
    const second = seatOf('maps-01-2', { planGoal })
    expect(workKey(second)).toBe('maps/01')
    expect(workKey(seatOf('request-3-2', { request: 3 }))).toBe('request 3')
    expect(workKey(seatOf('streets', { giver: second }))).toBe('maps-01-2/streets')
  })
})

describe('taskText', () => {
  it('numbers the expected results below the task', () => {
    expect(taskText('Make the map.', ['It is made.', 'It is clean.']))
      .toBe('Make the map.\n\nExpected results:\n1. It is made.\n2. It is clean.')
  })
})

describe('recordFile', () => {
  it('has a folder for each place above, and only letters a file name takes', () => {
    expect(recordFile(seatOf('old', { name: 'maps-01/streets/old' }))).toBe('maps-01/streets/old.md')
    expect(recordFile(seatOf('old', { name: 'a b/..' }))).toBe('a_b/__.md')
  })
})
