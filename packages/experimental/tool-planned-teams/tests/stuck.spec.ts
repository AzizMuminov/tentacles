import { describe, expect, it } from 'vitest'

import { openRows, stillOpen, takeVerdict } from '../src/stuck.ts'
import type { Finding, Mark } from '../src/texts.ts'

const EXPECTED = ['The wall stands.', 'The wall has windows.']

const FOUND: Record<Mark, string> = { reached: 'It is there.', open: 'Missing', unseen: 'It could not be opened', left: 'Nobody works on it' }

const verdict = (...marks: Mark[]): Finding[] => marks.map((mark, index) => ({
  expected: EXPECTED[index] ?? '',
  found: mark === 'reached' ? FOUND.reached : `${FOUND[mark]}, seen in look ${index + 1}.`,
  mark,
}))

describe('takeVerdict', () => {
  it('reports an expected result when its row of open verdicts reaches the threshold, and only then', () => {
    const rows = openRows(2)
    expect(takeVerdict(rows, verdict('reached', 'open'), 3)).toEqual([])
    expect(takeVerdict(rows, verdict('reached', 'open'), 3)).toEqual([])
    expect(takeVerdict(rows, verdict('reached', 'open'), 3)).toEqual([
      { number: 2, expected: 'The wall has windows.', found: Array.from({ length: 3 }, () => 'Missing, seen in look 2.') },
    ])
    expect(takeVerdict(rows, verdict('reached', 'open'), 3)).toEqual([])
    expect(rows[1]).toHaveLength(4)
  })

  it('starts a row again when a verdict finds the result reached', () => {
    const rows = openRows(2)
    takeVerdict(rows, verdict('open', 'open'), 2)
    expect(takeVerdict(rows, verdict('reached', 'open'), 2).map(result => result.number)).toEqual([2])
    expect(rows[0]).toEqual([])
    expect(takeVerdict(rows, verdict('open', 'reached'), 2)).toEqual([])
    expect(takeVerdict(rows, verdict('open', 'reached'), 2).map(result => result.number)).toEqual([1])
  })

  it('leaves a row as it is when the judge could not tell, and could tell something else', () => {
    const rows = openRows(2)
    takeVerdict(rows, verdict('open', 'open'), 3)
    expect(takeVerdict(rows, verdict('reached', 'unseen'), 2)).toEqual([])
    expect(rows).toEqual([[], ['Missing, seen in look 2.']])
  })

  it('counts every result as left open when the judge could tell nothing at all', () => {
    const rows = openRows(2)
    takeVerdict(rows, verdict('unseen', 'unseen'), 2)
    expect(takeVerdict(rows, verdict('unseen', 'unseen'), 2).map(result => result.number)).toEqual([1, 2])
  })

  it('reports nothing without a threshold and still keeps the rows', () => {
    const rows = openRows(2)
    for (let turn = 0; turn < 4; turn += 1) expect(takeVerdict(rows, verdict('open', 'reached'), undefined)).toEqual([])
    expect(stillOpen(rows, EXPECTED)).toEqual([
      { number: 1, expected: 'The wall stands.', found: Array.from({ length: 4 }, () => 'Missing, seen in look 1.') },
    ])
  })

  it('passes over a finding on a result the task has no row for', () => {
    const rows = openRows(1)
    expect(takeVerdict(rows, verdict('open', 'open'), 1).map(result => result.number)).toEqual([1])
    expect(rows).toHaveLength(1)
  })
})

describe('stillOpen', () => {
  it('names a row without an expected result by its number alone', () => {
    expect(stillOpen([[], ['Missing.']], ['The wall stands.'])).toEqual([{ number: 2, expected: '', found: ['Missing.'] }])
  })
})
