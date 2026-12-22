import { describe, expect, it } from 'vitest'

import { resolve } from '../src/settings.ts'
import { bound } from '../src/texts.ts'
import { readVerdict, STANDS, markOf, verdictSchema } from '../src/verdict.ts'

const role = { agentPreset: 'any' }
const { limits } = resolve({ planner: role, manager: role, worker: role, judge: role })
const EXPECTED = ['It is made.', 'It opens.']

const report = {
  results: [{ found: ' It is there. ', stands: 'met' }, { found: 'It does not open.', stands: 'not met' }],
  fixes: ['Mend the cover.', ' '],
  evidence: ' Looked at it. ',
}

const read = (value: unknown, versioned = false) => readVerdict(value, EXPECTED, limits, versioned)

describe('markOf', () => {
  it('knows the three ways a result can stand and nothing else', () => {
    expect(STANDS.map(markOf)).toEqual(['reached', 'open', 'unseen'])
    expect([markOf('Met'), markOf(true), markOf(undefined)]).toEqual([undefined, undefined, undefined])
  })
})

describe('verdictSchema', () => {
  it('asks for pictures only when some are kept, and whether the version is nearer only for a version', () => {
    const plain = verdictSchema(undefined, false)
    expect(Object.keys(plain.properties ?? {})).toEqual(['results', 'fixes', 'evidence'])
    expect(plain.required).toEqual(['results', 'fixes', 'evidence'])
    const full = verdictSchema(3, true)
    expect(Object.keys(full.properties ?? {})).toEqual(['results', 'nearer', 'fixes', 'evidence', 'pictures'])
    expect(full.required).toEqual(['results', 'nearer', 'fixes', 'evidence'])
    expect(JSON.stringify(full.properties?.['pictures'])).toContain('at most 3 in all')
  })
})

describe('readVerdict', () => {
  it('puts each finding beside its expected result, with white space and empty changes taken out', () => {
    expect(read(report)).toEqual({
      results: [
        { expected: 'It is made.', found: 'It is there.', mark: 'reached' },
        { expected: 'It opens.', found: 'It does not open.', mark: 'open' },
      ],
      fixes: ['Mend the cover.'],
      evidence: 'Looked at it.',
      nearer: undefined,
      pictures: [],
    })
  })

  it('needs to hear of a version whether it is nearer than the one before, and says nothing of it otherwise', () => {
    expect(read(report, true)).toBeUndefined()
    expect(read({ ...report, nearer: true }, true)?.nearer).toBe(true)
    expect(read({ ...report, nearer: false }, true)?.nearer).toBe(false)
    expect(read({ ...report, nearer: true })?.nearer).toBeUndefined()
  })

  it('takes nothing of a report that is outside the format', () => {
    const [first] = report.results
    for (const value of [
      undefined,
      [],
      'met',
      { ...report, results: 'all met' },
      { ...report, results: [first] },
      { ...report, results: [first, 'met'] },
      { ...report, results: [first, { stands: 'met' }] },
      { ...report, results: [first, { found: 'There.', stands: 'perhaps' }] },
      { ...report, fixes: 'none' },
      { ...report, fixes: [1] },
      { ...report, evidence: undefined },
    ]) expect(read(value)).toBeUndefined()
  })

  it('reads the pictures a judge named and leaves out entries outside the format', () => {
    expect(read({
      ...report,
      pictures: [
        { path: ' shots/street.png ', shows: 'the street\n from the start' }, { path: 'x.png' }, 'y.png', { path: '', shows: 'nothing' },
      ],
    })?.pictures).toEqual([{ path: 'shots/street.png', shows: 'the street from the start' }])
    expect(read({ ...report, pictures: 'none' })?.pictures).toEqual([])
  })

  it('cuts what is longer than the limits', () => {
    const long = 'x'.repeat(limits.accountChars + 1)
    const verdict = read({ results: [{ found: long, stands: 'met' }, { found: 'Yes.', stands: 'met' }], fixes: [long], evidence: long })
    const finding = bound(long, limits.findingChars)
    expect(finding).toHaveLength(limits.findingChars)
    expect(verdict).toMatchObject({ results: [{ found: finding }, { found: 'Yes.' }], fixes: [finding], evidence: bound(long, limits.accountChars) })
  })
})
