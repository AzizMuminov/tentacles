import { describe, expect, it } from 'vitest'

import { needsReached, startOrder } from '../src/order.ts'
import type { PlanGoal } from '../src/plan.ts'

function goal(team: string, number: number, needs: string[] = []): PlanGoal {
  return { team, number, file: `teams/${team}/goals/0${String(number)}-g.md`, text: 'Make it.', expected: ['It is made.'], needs }
}

const keys = (goals: readonly PlanGoal[]): string[] => goals.map(one => `${one.team}/${String(one.number)}`)

describe('needsReached', () => {
  it('holds once every goal named in needs is reached', () => {
    const one = goal('build', 1, ['shell/1', 'ground/02'])
    expect(needsReached(one, new Set(['shell/01']))).toBe(false)
    expect(needsReached(one, new Set(['shell/01', 'ground/02']))).toBe(true)
    expect(needsReached(goal('shell', 1), new Set())).toBe(true)
  })
})

describe('startOrder', () => {
  const open = [goal('build', 1, ['shell/1']), goal('ground', 1), goal('shell', 1), goal('trees', 2, ['ground/1'])]

  it('starts the first goal of the team that makes the whole, then goals whose needs are reached, then the rest', () => {
    expect(keys(startOrder(open, { owner: 'shell', reached: new Set(), free: 4 }))).toEqual(['shell/1', 'ground/1', 'build/1', 'trees/2'])
    expect(keys(startOrder(open, { owner: 'shell', reached: new Set(['ground/01']), free: 4 })))
      .toEqual(['shell/1', 'ground/1', 'trees/2', 'build/1'])
  })

  it('keeps plan order for a plan without a whole and for a later goal of the team that makes it', () => {
    expect(keys(startOrder([goal('build', 1), goal('ground', 1), goal('shell', 2)], { owner: 'shell', reached: new Set(), free: 3 })))
      .toEqual(['build/1', 'ground/1', 'shell/2'])
    expect(keys(startOrder([goal('build', 1), goal('ground', 1)], { owner: undefined, reached: new Set(), free: 2 }))).toEqual(['build/1', 'ground/1'])
  })

  it('starts no more goals than are free', () => {
    expect(keys(startOrder(open, { owner: 'shell', reached: new Set(), free: 2 }))).toEqual(['shell/1', 'ground/1'])
    expect(startOrder(open, { owner: 'shell', reached: new Set(), free: 0 })).toEqual([])
    expect(startOrder(open, { owner: 'shell', reached: new Set(), free: -1 })).toEqual([])
  })
})
