import { describe, expect, it } from 'vitest'

import { firstLine, indexText, readIndex, usedBy, usersOf } from '../src/parts.ts'
import type { PartEntry } from '../src/parts.ts'
import type { Plan, PlanGoal } from '../src/plan.ts'

function goal(team: string, number: number, needs: string[] = []): PlanGoal {
  return { team, number, file: `teams/${team}/goals/0${String(number)}-g.md`, text: 'Make it.', expected: ['It is made.'], needs }
}

/** `shell` makes the whole and uses `render`; `render` uses `buildings` and `ground`; `buildings` and `ground` use each other. */
const PLAN: Plan = {
  project: 'A town.',
  teams: [
    { id: 'buildings', text: 'Houses.', goals: [goal('buildings', 1, ['ground/1'])], part: 'game/buildings' },
    { id: 'ground', text: 'Streets.', goals: [goal('ground', 1), goal('ground', 2, ['buildings/1'])], part: 'game/ground' },
    { id: 'render', text: 'Light.', goals: [goal('render', 1, ['buildings/1', 'ground/2'])], part: 'game/render' },
    { id: 'shell', text: 'The page.', goals: [goal('shell', 1), goal('shell', 2, ['render/1'])], part: 'game/shell' },
  ],
  notes: [],
  whole: { owner: 'shell', start: 'test -f index.html', open: 'open index.html', text: 'A town to walk through.' },
}

describe('usedBy and usersOf', () => {
  it('names the teams a team\'s goals need', () => {
    expect(usedBy(PLAN, 'render')).toEqual(['buildings', 'ground'])
    expect(usedBy(PLAN, 'ground')).toEqual(['buildings'])
    expect(usedBy(PLAN, 'shell')).toEqual(['render'])
    expect(usedBy(PLAN, 'nobody')).toEqual([])
  })

  it('names the teams that use a part', () => {
    expect(usersOf(PLAN, 'buildings')).toEqual(['ground', 'render'])
    expect(usersOf(PLAN, 'render')).toEqual(['shell'])
    expect(usersOf(PLAN, 'shell')).toEqual([])
  })
})

describe('firstLine', () => {
  it('gives the first line that holds text, without a heading or list mark', () => {
    expect(firstLine('\n\n# The streets\n\nAll of them.')).toBe('The streets')
    expect(firstLine('- Six house families.\n- Roofs.')).toBe('Six house families.')
    expect(firstLine('  \n')).toBe('')
  })
})

describe('indexText and readIndex', () => {
  const entries: PartEntry[] = [
    { team: 'buildings', version: 3, accepted: '14:02', maker: 'buildings-01', users: ['ground', 'render'], account: 'Six house families. All have doors.' },
    { team: 'shell', version: 1, accepted: '09:15', maker: 'shell-01-2', users: [], account: '' },
  ]

  it('writes one line per part with its version, time, maker and users', () => {
    expect(indexText(entries)).toBe([
      '- "buildings": version 3, accepted 14:02 by "buildings-01", used by "ground", "render". Six house families. All have doors.',
      '- "shell": version 1, accepted 09:15 by "shell-01-2", used by nobody. ',
      '',
    ].join('\n'))
  })

  it('reads back what it wrote and passes over every other line', () => {
    expect(readIndex(`# Parts\n${indexText(entries)}\nsomething else\n`)).toEqual(entries)
    expect(readIndex('')).toEqual([])
  })
})
