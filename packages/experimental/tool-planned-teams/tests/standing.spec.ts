import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { Plan, PlanGoal } from '../src/plan.ts'
import { managerName, readStanding, STATUS_FILE, statusText } from '../src/standing.ts'
import type { GoalMark } from '../src/standing.ts'

const folders: string[] = []
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

function goal(team: string, number: number): PlanGoal {
  return { team, number, file: `teams/${team}/goals/0${String(number)}-g.md`, text: 'Make it.', expected: ['It is made.'], needs: [] }
}

/** Two teams: `core` with three goals and `town` with one. */
const PLAN: Plan = {
  project: 'A thing.',
  teams: [
    { id: 'core', text: 'The core.', goals: [goal('core', 1), goal('core', 2), goal('core', 3)], part: undefined, request: undefined },
    { id: 'town', text: 'The town.', goals: [goal('town', 1)], part: undefined, request: undefined },
  ],
  notes: [],
  whole: undefined,
}

/** `canyon` with one goal; inside it `left-tower` with two goals and, opened by requests, `gate` without a goal and `well` with one. */
const NESTED: Plan = {
  ...PLAN,
  teams: [
    { id: 'canyon', text: 'The canyon.', goals: [goal('canyon', 1)], part: undefined, request: undefined },
    { id: 'canyon/gate', text: 'The gate.', goals: [], part: undefined, request: 7 },
    {
      id: 'canyon/left-tower', text: 'The tower.', goals: [goal('canyon/left-tower', 1), goal('canyon/left-tower', 2)], part: undefined, request: undefined,
    },
    { id: 'canyon/well', text: 'The well.', goals: [goal('canyon/well', 1)], part: undefined, request: 12 },
  ],
}

/** A plan folder holding the given status text and the given result records. */
async function planFolder(status: string | undefined, records: readonly string[] = []): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'planned-teams-standing-'))
  folders.push(root)
  await mkdir(join(root, 'results'), { recursive: true })
  if (status !== undefined) await writeFile(join(root, STATUS_FILE), status)
  for (const record of records) await writeFile(join(root, 'results', record), '## Task\n')
  return root
}

describe('statusText', () => {
  it('lists every goal on one line under its team', () => {
    const marks: Record<string, GoalMark> = {
      'core/1': { kind: 'reached' },
      'core/2': { kind: 'at-work', manager: 'core-02' },
      'core/3': { kind: 'not-started' },
      'town/1': { kind: 'stopped', reason: 'goal town/01 was not reached:\n- core/03: reached' },
    }
    expect(statusText(PLAN, one => marks[`${one.team}/${String(one.number)}`] ?? { kind: 'not-started' })).toBe([
      '# Where the plan stands',
      '',
      '## core',
      '- core/01: reached',
      '- core/02: at work (core-02)',
      '- core/03: not started',
      '',
      '## town',
      '- town/01: stopped: goal town/01 was not reached: - core/03: reached',
      '',
    ].join('\n'))
  })

  it('lists teams inside teams under their ids, and says by which request a team without goals was opened', () => {
    expect(statusText(NESTED, one => one.team === 'canyon/left-tower' && one.number === 1 ? { kind: 'reached' } : { kind: 'not-started' })).toBe([
      '# Where the plan stands',
      '',
      '## canyon',
      '- canyon/01: not started',
      '',
      '## canyon/gate',
      'No goal list: opened by request 7.',
      '',
      '## canyon/left-tower',
      '- canyon/left-tower/01: reached',
      '- canyon/left-tower/02: not started',
      '',
      '## canyon/well',
      '- canyon/well/01: not started',
      '',
    ].join('\n'))
  })
})

describe('managerName', () => {
  it('numbers every manager of a goal after its first', () => {
    expect(managerName('core', 2, 1)).toBe('core-02')
    expect(managerName('core', 2, 2)).toBe('core-02-2')
    expect(managerName('core', 12, 3)).toBe('core-12-3')
    expect(managerName('a'.repeat(24), 99, 9999)).toBe(`${'a'.repeat(24)}-99-9999`)
  })

  it('names the managers of a team inside another after both, and keeps their numbers when the id is long', () => {
    expect(managerName('canyon/left-tower', 2, 1)).toBe('canyon-left-tower-02')
    expect(managerName('north-canyon/left-tower-of-the-keep', 2, 1)).toBe('canyon-left-tower-of-the-keep-02')
    expect(managerName('north-canyon/left-tower-of-the-keep', 2, 14)).toBe('yon-left-tower-of-the-keep-02-14')
  })
})

describe('readStanding', () => {
  it('takes the reached goals from the status file and the managers from the records', async () => {
    const status = statusText(PLAN, (one) => {
      if (one.team === 'core' && one.number === 1) return { kind: 'reached' }
      if (one.team === 'core' && one.number === 2) return { kind: 'at-work', manager: 'core-02-2' }
      return { kind: 'not-started' }
    })
    const root = await planFolder(status, ['core-01.md', 'core-02.md', 'core-02-2.md', 'core-03-2.md', 'STATUS-old.md'])
    const reading = await readStanding(root, PLAN)
    expect(reading.problems).toEqual([])
    expect(reading.standing?.reached).toEqual(['core/01'])
    // A record without its predecessors is not counted: `core-03-2.md` alone names no first manager.
    expect([...reading.standing?.managers ?? []]).toEqual([['core/01', ['core-01']], ['core/02', ['core-02', 'core-02-2']]])
  })

  it('reads teams inside teams and teams without goals', async () => {
    const status = statusText(NESTED, one => one.team === 'canyon/left-tower' && one.number === 1 ? { kind: 'reached' } : { kind: 'not-started' })
    const root = await planFolder(status, ['canyon-01.md', 'canyon-01-2.md', 'canyon-left-tower-01.md', 'canyon-gate-01.md'])
    const reading = await readStanding(root, NESTED)
    expect(reading.problems).toEqual([])
    expect(reading.standing?.reached).toEqual(['canyon/left-tower/01'])
    expect([...reading.standing?.managers ?? []]).toEqual([['canyon/01', ['canyon-01', 'canyon-01-2']], ['canyon/left-tower/01', ['canyon-left-tower-01']]])
  })

  it('reports a reached goal of a team inside another that the plan does not have, and one after an open goal', async () => {
    const reading = await readStanding(await planFolder('- canyon/gate/01: reached\n- canyon/left-tower/02: reached\n'), NESTED)
    expect(reading.standing).toBeUndefined()
    expect(reading.problems).toEqual([
      'results/STATUS.md records goal canyon/gate/01 as reached, and the plan has no such goal.',
      'results/STATUS.md records goal canyon/left-tower/02 as reached and canyon/left-tower/01 not: the goals of a team are reached in their order.',
    ])
  })

  it('reads a status file that lists only teams directly under teams/, with every kind of state', async () => {
    const status = [
      '# Where the plan stands', '', '## core', '- core/01: reached', '- core/02: at work (core-02)', '- core/03: not started', '',
      '## town', '- town/01: stopped: goal town/01 was not reached.', '',
    ].join('\n')
    const reading = await readStanding(await planFolder(status, ['core-01.md', 'core-02.md', 'town-01.md']), PLAN)
    expect(reading).toEqual({
      standing: { reached: ['core/01'], managers: new Map([['core/01', ['core-01']], ['core/02', ['core-02']], ['town/01', ['town-01']]]) },
      problems: [],
    })
  })

  it('does not read a stopped goal as reached when its reason quotes another goal', async () => {
    const status = statusText(PLAN, one => one.team === 'town'
      ? { kind: 'stopped', reason: 'it waited.\n- core/03: reached' }
      : { kind: 'not-started' })
    const reading = await readStanding(await planFolder(status), PLAN)
    expect(reading.standing?.reached).toEqual([])
  })

  it('reports a missing status file', async () => {
    const reading = await readStanding(await planFolder(undefined), PLAN)
    expect(reading.standing).toBeUndefined()
    expect(reading.problems).toEqual([
      'results/STATUS.md is missing: nothing records how far work on this plan came, so there is nothing to continue.',
    ])
  })

  it('does not call a status file missing that is there and cannot be read', async () => {
    const root = await planFolder(undefined)
    await mkdir(join(root, STATUS_FILE))
    const reading = await readStanding(root, PLAN)
    expect(reading.standing).toBeUndefined()
    expect(reading.problems).toHaveLength(1)
    expect(reading.problems[0]).toMatch(/^results\/STATUS\.md could not be read \(Error: EISDIR.+\): it records how far/)
  })

  it('reports a reached goal the plan does not have, and a reached goal after an open one', async () => {
    const reading = await readStanding(await planFolder('- life/01: reached\n- core/01: reached\n- core/03: reached\n'), PLAN)
    expect(reading.standing).toBeUndefined()
    expect(reading.problems).toEqual([
      'results/STATUS.md records goal life/01 as reached, and the plan has no such goal.',
      'results/STATUS.md records goal core/03 as reached and core/02 not: the goals of a team are reached in their order.',
    ])
  })

  it('reads a plan whose every goal is reached', async () => {
    const reading = await readStanding(await planFolder(statusText(PLAN, () => ({ kind: 'reached' }))), PLAN)
    expect(reading.standing?.reached).toEqual(['core/01', 'core/02', 'core/03', 'town/01'])
    expect(reading.standing?.managers.size).toBe(0)
  })
})
