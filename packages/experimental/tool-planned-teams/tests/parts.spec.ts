import { describe, expect, it } from 'vitest'

import { clock, firstLine, indexText, readIndex, usedBy, usersOf } from '../src/parts.ts'
import type { PartEntry } from '../src/parts.ts'
import type { Plan, PlanGoal, PlanTeam } from '../src/plan.ts'

function goal(team: string, number: number, needs: string[] = []): PlanGoal {
  return { team, number, file: `teams/${team}/goals/0${String(number)}-g.md`, text: 'Make it.', expected: ['It is made.'], needs }
}

/** A team whose goals need the given goals of other teams, one list per goal. */
function team(id: string, ...needs: string[][]): PlanTeam {
  return { id, text: 'A part.', goals: needs.map((of, index) => goal(id, index + 1, of)), part: `game/${id}`, request: undefined }
}

/**
 * `shell` makes the whole. `render` needs `buildings` and `ground`, which need each other. `buildings` holds `houses`,
 * which holds `roofs`, and `doors`, which a request opened. `ground` needs `roofs`, and `houses` needs `render`.
 */
const PLAN: Plan = {
  project: 'A town.',
  teams: [
    team('buildings', ['ground/1']),
    { ...team('buildings/doors'), request: 7 },
    team('buildings/houses', ['render/1']),
    team('buildings/houses/roofs', []),
    team('ground', [], ['buildings/1', 'buildings/houses/roofs/1']),
    team('render', ['buildings/1', 'ground/2']),
    team('shell', []),
  ],
  notes: [],
  whole: { owner: 'shell', join: 'node join.mjs', open: 'open index.html', text: 'A town to walk through.' },
}

describe('usedBy and usersOf', () => {
  it('names the teams a team\'s goals need, in plan order', () => {
    expect(usedBy(PLAN, 'render')).toEqual(['buildings', 'ground'])
    expect(usedBy(PLAN, 'ground')).toEqual(['buildings', 'buildings/houses/roofs'])
  })

  it('names the teams directly inside a team beside those its goals need', () => {
    expect(usedBy(PLAN, 'buildings')).toEqual(['buildings/doors', 'buildings/houses', 'ground'])
    expect(usedBy(PLAN, 'buildings/houses')).toEqual(['buildings/houses/roofs', 'render'])
    expect(usedBy(PLAN, 'buildings/doors')).toEqual([])
  })

  it('names every other team directly under teams/ for the team that makes the whole', () => {
    expect(usedBy(PLAN, 'shell')).toEqual(['buildings', 'ground', 'render'])
    expect(usedBy({ ...PLAN, whole: undefined }, 'shell')).toEqual([])
  })

  it('names the teams that use a part', () => {
    expect(usersOf(PLAN, 'buildings')).toEqual(['ground', 'render', 'shell'])
    expect(usersOf(PLAN, 'buildings/doors')).toEqual(['buildings'])
    expect(usersOf(PLAN, 'buildings/houses/roofs')).toEqual(['buildings/houses', 'ground'])
    expect(usersOf(PLAN, 'shell')).toEqual([])
  })

  it('lists a team among the users of exactly the parts it uses', () => {
    const ids = PLAN.teams.map(one => one.id)
    for (const id of ids) expect(ids.filter(other => usersOf(PLAN, other).includes(id))).toEqual(usedBy(PLAN, id))
  })

  it('names nobody for a team the plan does not have', () => {
    expect(usedBy(PLAN, 'trees')).toEqual([])
    expect(usersOf(PLAN, 'trees')).toEqual([])
  })
})

describe('clock', () => {
  it('gives the local time with two digits each', () => {
    expect(clock(new Date(2026, 0, 5, 9, 5))).toBe('09:05')
    expect(clock(new Date(2026, 0, 5, 23, 40))).toBe('23:40')
  })
})

describe('firstLine', () => {
  it('gives the first line that holds text, without a heading or list mark', () => {
    expect(firstLine('\n\n# The streets\n\nAll of them.')).toBe('The streets')
    expect(firstLine('- Six house families.\n- Roofs.')).toBe('Six house families.')
    expect(firstLine('  \n')).toBe('')
  })

  it.each([
    ['a line feed', '\n'],
    ['a carriage return with a line feed', '\r\n'],
    ['a carriage return', '\r'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
  ])('ends a line at %s', (_name, lineBreak) => {
    expect(firstLine(`${lineBreak}* Six houses.${lineBreak}All have doors.`)).toBe('Six houses.')
  })
})

describe('indexText and readIndex', () => {
  const entries: PartEntry[] = [
    { team: 'buildings', version: 3, accepted: '14:02', maker: 'buildings-01', users: ['ground', 'render'], account: 'Six house families. All have doors.' },
    { team: 'buildings/houses', version: 12, accepted: '14:30', maker: 'buildings-houses-01', users: ['buildings', 'buildings/doors'], account: 'Red roofs.' },
    { team: 'shell', version: 1, accepted: '09:15', maker: 'shell-01-2', users: [], account: '' },
  ]

  it('writes one line per part with its version, time, maker and users', () => {
    expect(indexText(entries)).toBe([
      '- "buildings": version 3, accepted 14:02 by "buildings-01", used by "ground", "render". Six house families. All have doors.',
      '- "buildings/houses": version 12, accepted 14:30 by "buildings-houses-01", used by "buildings", "buildings/doors". Red roofs.',
      '- "shell": version 1, accepted 09:15 by "shell-01-2", used by nobody. ',
      '',
    ].join('\n'))
  })

  it('reads back what it wrote and passes over every other line', () => {
    expect(readIndex(`# Parts\n${indexText(entries)}\nsomething else\n`)).toEqual(entries)
    expect(readIndex('')).toEqual([])
  })

  it('reads back an account that holds a character which ends a line for some programs', () => {
    const accounts = ['Six houses.\rAll have doors.', 'Six houses.\u2028All have doors.', 'Six houses.\u2029', 'Used by "ground". Six houses.']
    const written = accounts.map((account, index): PartEntry => ({ team: `houses-${index}`, version: 1, accepted: '14:02', maker: 'houses-01', users: ['ground'], account }))
    expect(readIndex(indexText(written))).toEqual(written)
  })
})
