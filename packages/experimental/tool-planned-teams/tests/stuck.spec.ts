import { describe, expect, it } from 'vitest'

import { resolve } from '../src/index.ts'
import { openRows, stillOpen, takeVerdict } from '../src/stuck.ts'
import { briefText, replanText, stuckLines, stuckText } from '../src/texts.ts'
import type { Brief, Finding } from '../src/texts.ts'

const EXPECTED = ['The wall stands.', 'The wall has windows.']

const verdict = (...reached: boolean[]): Finding[] => reached.map((met, index) => ({
  expected: EXPECTED[index] ?? '',
  found: met ? 'It is there.' : `Missing, seen in look ${index + 1}.`,
  reached: met,
}))

describe('takeVerdict', () => {
  it('reports an expected result when its row of open verdicts reaches the threshold, and only then', () => {
    const rows = openRows(2)
    expect(takeVerdict(rows, verdict(true, false), 3)).toEqual([])
    expect(takeVerdict(rows, verdict(true, false), 3)).toEqual([])
    expect(takeVerdict(rows, verdict(true, false), 3)).toEqual([
      { number: 2, expected: 'The wall has windows.', found: Array.from({ length: 3 }, () => 'Missing, seen in look 2.') },
    ])
    expect(takeVerdict(rows, verdict(true, false), 3)).toEqual([])
    expect(rows[1]).toHaveLength(4)
  })

  it('starts a row again when a verdict finds the result reached', () => {
    const rows = openRows(2)
    takeVerdict(rows, verdict(false, false), 2)
    expect(takeVerdict(rows, verdict(true, false), 2).map(result => result.number)).toEqual([2])
    expect(rows[0]).toEqual([])
    expect(takeVerdict(rows, verdict(false, true), 2)).toEqual([])
    expect(takeVerdict(rows, verdict(false, true), 2).map(result => result.number)).toEqual([1])
  })

  it('reports nothing without a threshold and still keeps the rows', () => {
    const rows = openRows(2)
    for (let turn = 0; turn < 4; turn += 1) expect(takeVerdict(rows, verdict(false, true), undefined)).toEqual([])
    expect(stillOpen(rows, EXPECTED)).toEqual([
      { number: 1, expected: 'The wall stands.', found: Array.from({ length: 4 }, () => 'Missing, seen in look 1.') },
    ])
  })
})

describe('stuckText', () => {
  const results = [{ number: 2, expected: 'The wall has windows.', found: ['No windows.', 'Two windows, no glass.', 'Glass on one side.'] }]

  it('tells a hirer what each judge found and how to give the task out again', () => {
    expect(stuckText({ name: 'wall-maker', times: 3, results, hireTool: 'hire', record: 'plan/results/render-01/wall-maker.md' })).toBe([
      '"wall-maker" has handed over 3 times, and each time a judge found the same expected result not reached:',
      '2. The wall has windows.',
      '   First: No windows.',
      '   Then: Two windows, no glass.',
      '   Last: Glass on one side.',
      'It is still at work on it. You can leave it to go on. You can also give the task out again in other words, or as several smaller tasks: call hire with `replaces: "wall-maker"`. That ends its work; whoever you hire starts fresh and is given what the judges found. The record is `plan/results/render-01/wall-maker.md`.',
    ].join('\n'))
  })

  it('marks a single finding as the last', () => {
    expect(stuckLines([{ number: 1, expected: 'It runs.', found: ['It stops.'] }])).toBe('1. It runs.\n   Last: It stops.')
  })
})

describe('replanText', () => {
  it('tells a planner of a goal judges left open while its manager is still at work', () => {
    const text = replanText('Make a town.', 'plan', [], 'submit_plan', [
      { team: 'render', goal: 2, times: 3, expected: 'The wall has windows', found: 'Glass on one side.' },
    ])
    expect(text).toContain('- Team "render"\'s goal 02 was handed over 3 times and a judge found the same expected result not reached each time: The wall has windows. Last finding: Glass on one side. Its manager is still at work.')
  })

  it('reads as before when no goal is stuck', () => {
    const text = replanText('Make a town.', 'plan', [{ team: 'core', reached: 2, goals: 2, stopped: undefined }], 'submit_plan', [])
    expect(text).toContain('# Where the plan stands\n\n- Team "core" reached all 2 of its goals.\n\n')
  })
})

describe('briefText', () => {
  const brief = (earlier: Brief['earlier']): Brief => ({
    project: 'A town.', team: 'The render team.', notes: [], material: undefined, materialFile: undefined,
    earlier, user: undefined, whole: undefined, task: 'Make the wall front.', expected: EXPECTED,
  })

  it('gives an agent hired in place of another what the judges found on the open results', () => {
    const text = briefText(brief({
      kind: 'task', names: ['render-01/wall-maker'], resultsDir: 'plan/results',
      findings: [{ number: 2, expected: 'The wall has windows.', found: ['No windows.', 'Glass on one side.'] }],
    }))
    expect(text).toContain('# Work on this task before you\n\nYour task, or the task it is a part of, was given to "render-01/wall-maker" before you')
    expect(text).toContain('What judges found, for each expected result that stayed open:\n2. The wall has windows.\n   First: No windows.\n   Last: Glass on one side.')
    expect(text).toContain('- `plan/results/render-01/wall-maker.md`, and `plan/results/render-01/wall-maker/` for the agents it hired')
  })

  it('keeps the words a later manager of a plan goal read before', () => {
    const text = briefText(brief({ kind: 'goal', names: ['render-01'], resultsDir: 'plan/results', findings: [] }))
    expect(text).toContain('# Work on this goal before you\n\nThis goal has been worked on before you, and that work ended before a judge found the goal reached. What was made then is in the project\'s files as it was left, and some of it may be unfinished. The tasks given out, what was handed over and what the judges found are recorded in:\n\n- `plan/results/render-01.md`')
  })
})

describe('resolve', () => {
  const roles = { planner: { agentPreset: 'p' }, manager: { agentPreset: 'm' }, worker: { agentPreset: 'w' }, judge: { agentPreset: 'j' } }

  it('leaves the way out off unless a count is set', () => {
    expect(resolve(roles).missesBeforeWayOut).toBeUndefined()
    expect(resolve({ ...roles, missesBeforeWayOut: 3 }).missesBeforeWayOut).toBe(3)
  })
})
