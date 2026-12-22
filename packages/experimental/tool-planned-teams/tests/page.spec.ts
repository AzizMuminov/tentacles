import { describe, expect, it } from 'vitest'

import { pageText, teamLines } from '../src/page.ts'
import type { Page, PageRequest, PageTeam } from '../src/page.ts'
import { FRESH_STANDING, sentences } from '../src/requests.ts'
import type { RequestStanding, WorkRequest } from '../src/requests.ts'

const at = (hours: number, minutes: number): Date => new Date(2026, 11, 21, hours, minutes)

/** A team that has nothing but a name, with what a test adds. */
function team(id: string, more: Partial<PageTeam> = {}): PageTeam {
  return { id, what: `What ${id} makes`, part: undefined, version: undefined, shown: undefined, atWork: [], next: [], untold: [], left: [], stopped: undefined, ...more }
}

/** A request of the user that came in at 13:58, with nothing under way for it unless a test says so. */
function asked(number: number, text: string, standing: Partial<RequestStanding> = {}, more: Partial<Omit<PageRequest, 'stored'>> = {}): PageRequest {
  const request: WorkRequest = {
    number,
    at: at(13, 58).toISOString(),
    from: 'user',
    by: undefined,
    post: undefined,
    line: number,
    team: false,
    about: undefined,
    bring: [],
    said: sentences(text).map((sentence, index) => ({ request: number, place: index + 1, text: sentence })),
    expected: [],
    pictures: [],
    text,
  }
  return {
    stored: { request, standing: { ...FRESH_STANDING, ...standing } },
    agents: 0, teams: 0, pieces: { done: 0, all: 0 }, untold: [], takenInto: undefined, ...more,
  }
}

/** The page at 14:03 with nothing on it, but for what a test adds. */
function page(more: Partial<Page>): string {
  return pageText({ at: at(14, 3), ended: false, waiting: [], requests: [], teams: [], oneAgent: [], heavy: undefined, ...more })
}

const HEAD = '# Where the work stands, 21 December 14:03\n'

describe('pageText', () => {
  it('holds only the heading while there is nothing to say', () => {
    expect(page({})).toBe(HEAD)
    expect(page({ heavy: { running: 0, waiting: 0 } })).toBe(HEAD)
  })

  it('shows what waits for the user, what they asked for, the parts, the pieces of one agent and the heavy commands', () => {
    expect(page({
      waiting: [
        { text: 'canyon-02 asks: should the left tower have a flag?\nThe picture shows none.', how: 'Write `/answer 12` and your answer.' },
        { text: 'Request 4 came back.', how: 'Write what you want instead.' },
      ],
      requests: [
        asked(4, 'a boat'),
        asked(9, 'make the left tower taller.\nand the bridge older, like in the second picture. and faster', {
          state: 'at-work',
          thing: 'canyon/left-tower',
          answer: 'I take the tower first.\n\nThen the bridge.',
          managers: 1,
          rules: [1, 3],
          left: [{ place: 2, why: 'there is no second picture' }, { place: 3, why: 'a bridge does not move' }, { place: 7, why: 'it is empty' }],
          gone: [{ place: 3, by: 10 }],
        }, { agents: 3, teams: 1, pieces: { done: 2, all: 5 }, untold: ['It is\nseen from the boat.'] }),
      ],
      teams: [
        team('canyon', {
          what: 'The canyon and its river',
          part: 'game/canyon',
          version: { number: 3, at: '14:02', dir: 'parts/canyon/3' },
          shown: 'plan/results/pictures/canyon-01',
          atWork: [{ name: 'canyon-02', task: 'Carve the river' }, { name: 'canyon-02-crown', task: 'The crown' }],
          next: ['The bridge', 'The boats', 'The fog'],
          untold: ['Water runs in it.'],
        }),
        team('canyon/left-tower', { what: 'The left tower', part: 'game/canyon-left-tower' }),
      ],
      oneAgent: [{ name: 'canyon-02-door', things: 5, last: false }, { name: 'canyon-02-door-lock', things: 2, last: true }],
      heavy: { running: 2, waiting: 5 },
    })).toBe(`${HEAD}
## Waits for you

- canyon-02 asks: should the left tower have a flag?
  The picture shows none.
  - Write \`/answer 12\` and your answer.
- Request 4 came back.
  - Write what you want instead.

## What you asked for

- **Request 9**, 21 December 13:58: make the left tower taller. and the bridge older, like in the second picture. and faster
  - Team: canyon/left-tower
  - Taken as: I take the tower first.

    Then the bridge.
  - Being worked on
  - 2 of 5 pieces done, 3 agents at work, 1 team opened for it
  - No judge could see whether this is met: It is seen from the boat.
  - No longer holds since request 10: “and faster”
  - Holds for all work: “make the left tower taller.”
  - Nobody works on “and the bridge older, like in the second picture.”: there is no second picture
  - Nobody works on sentence 7: it is empty
- **Request 4**, 21 December 13:58: a boat
  - Being looked into

## The parts

- **canyon**: The canyon and its river
  - Works in \`game/canyon\`
  - Version 3, 14:02: \`parts/canyon/3/\`
  - Pictures and files: \`plan/results/pictures/canyon-01\`
  - No judge could see whether this is met: Water runs in it.
  - canyon-02 is at work: Carve the river
  - canyon-02-crown is at work: The crown
  - Next: The bridge
  - Then: The boats
  - Then: The fog
  - **canyon/left-tower**: The left tower
    - Works in \`game/canyon-left-tower\`, no version yet

## Given to one agent

One agent makes each of these alone, because no more teams could be opened. To give one a team of its own, write the line behind it.

- canyon-02-door, 5 things: \`/new-team canyon-02-door\`
- canyon-02-door-lock, 2 things: no level of agents is left below it

Heavy commands on this computer: 2 running, 5 waiting for their turn.
`)
  })

  it.each<[Partial<RequestStanding>, string]>([
    [{ state: 'looking' }, 'Being looked into'],
    [{ state: 'at-work' }, 'Being worked on'],
    [{ state: 'at-work', reason: '3 judges in a row did not find this: the tower leans' }, 'Being worked on: 3 judges in a row did not find this: the tower leans'],
    [{ state: 'given-on', with: 'canyon-02' }, 'canyon-02 takes it along with its other work'],
    [{ state: 'given-on' }, 'An agent takes it along with its other work'],
    [{ state: 'answered' }, 'Answered'],
    [{ state: 'done', reason: 'every goal is reached' }, 'Done'],
    [{ state: 'stopped' }, 'You stopped it'],
    [{ state: 'stopped', reason: 'newer words in request 10 replaced all of it' }, 'Stopped: newer words in request 10 replaced all of it'],
    [{ state: 'back' }, 'It could not be done and waits for you'],
    [{ state: 'back', reason: 'the picture\nis empty' }, 'It could not be done and waits for you: the picture\n    is empty'],
  ])('says in plain words where a request stands: %j', (standing, words) => {
    expect(page({ requests: [asked(9, 'a boat', standing)] })).toBe(`${HEAD}\n## What you asked for\n\n- **Request 9**, 21 December 13:58: a boat\n  - ${words}\n`)
  })

  it('leaves out what agents and the program asked for', () => {
    const own = asked(9, 'a boat')
    const others = (['agent', 'program'] as const).map((from, index) => {
      const other = asked(10 + index, 'a hinge')
      return { ...other, stored: { ...other.stored, request: { ...other.stored.request, from } } }
    })
    expect(page({ requests: [...others, own] })).toBe(page({ requests: [own] }))
    expect(page({ requests: others })).toBe(HEAD)
  })

  it('counts one agent, several teams and pieces only where there are any', () => {
    expect(page({ requests: [asked(9, 'a boat', { state: 'at-work' }, { agents: 1, teams: 2 })] })).toContain('  - Being worked on\n  - 1 agent at work, 2 teams opened for it\n')
    expect(page({ requests: [asked(9, 'a boat', { state: 'done' }, { pieces: { done: 1, all: 1 } })] })).toContain('  - Done\n  - 1 of 1 pieces done\n')
  })

  it('shortens the words to one line of 200 characters, between two words where it can', () => {
    const lineOf = (text: string): string => {
      const line = page({ requests: [asked(9, text)] }).split('\n').find(one => one.startsWith('- **Request 9**'))
      return String(line).slice('- **Request 9**, 21 December 13:58: '.length)
    }
    const whole = `${'boat '.repeat(39)}boats`
    expect(whole).toHaveLength(200)
    expect(lineOf(` ${whole.replace(' ', '\n\n')} `)).toBe(whole)
    expect(lineOf(`${whole}s`)).toBe(`${'boat '.repeat(38)}boat…`)
    expect(lineOf(`a ${'boat '.repeat(39)}xy z`)).toBe(`a ${'boat '.repeat(39)}xy…`)
    expect(lineOf('b'.repeat(201))).toBe(`${'b'.repeat(199)}…`)
    expect(lineOf('👍'.repeat(101))).toBe(`${'👍'.repeat(99)}…`)
    expect(lineOf(`b${'👍'.repeat(100)}`)).toBe(`b${'👍'.repeat(99)}…`)
  })

  it('shows only the heavy commands when nothing else is under way', () => {
    expect(page({ heavy: { running: 0, waiting: 1 } })).toBe(`${HEAD}\nHeavy commands on this computer: 0 running, 1 waiting for their turn.\n`)
  })
})

describe('teamLines', () => {
  const teams = [
    team('river'),
    team('canyon-2'),
    team('canyon/left-tower/crown'),
    team('canyon/bridge'),
    team('canyon'),
    team('canyon/left-tower'),
  ]

  it('gives each team one line with what an agent needs to find its work', () => {
    expect(teamLines([
      team('canyon', {
        what: 'The canyon\nand its river.',
        part: 'game/canyon',
        version: { number: 3, at: '14:02', dir: 'parts/canyon/3' },
        shown: 'plan/results/pictures/canyon-01',
        atWork: [{ name: 'canyon-02', task: `Carve ${'the river '.repeat(20)}` }],
        next: ['Is the bridge old?', 'The boats'],
      }),
      team('canyon/left-tower', { what: 'The left tower', part: 'game/left' }),
      team('whole', { what: 'The whole' }),
    ], 10, 'plan/PAGE.md')).toBe([
      '- "canyon": The canyon and its river. Works in `game/canyon`. Version 3, 14:02: `parts/canyon/3/`.'
      + ' Pictures and files: `plan/results/pictures/canyon-01`.'
      + ' canyon-02 is at work: Carve the river the river the river the river the river the river the river the…'
      + ' Next: Is the bridge old? Then: The boats.',
      '  - "canyon/left-tower": The left tower. Works in `game/left`, no version yet.',
      '- "whole": The whole.',
    ].join('\n'))
  })

  it('puts inner teams under their outer team and teams side by side in the order of their names', () => {
    expect(teamLines(teams, 6, 'plan/PAGE.md')).toBe([
      '- "canyon": What canyon makes.',
      '  - "canyon/bridge": What canyon/bridge makes.',
      '  - "canyon/left-tower": What canyon/left-tower makes.',
      '    - "canyon/left-tower/crown": What canyon/left-tower/crown makes.',
      '- "canyon-2": What canyon-2 makes.',
      '- "river": What river makes.',
    ].join('\n'))
    expect(teamLines([], 6, 'plan/PAGE.md')).toBe('')
  })

  it('leaves out inner teams first and says how many are missing and where they are listed', () => {
    const idsAt = (most: number): string[] => teamLines(teams, most, 'plan/PAGE.md').split('\n').map(line => /"([^"]+)"/.exec(line)?.[1] ?? line)
    expect(idsAt(5)).toEqual(['canyon', 'canyon/bridge', 'canyon/left-tower', 'canyon-2', 'river', '- Not listed here: 1 more team. `plan/PAGE.md` lists them all.'])
    expect(idsAt(4)).toEqual(['canyon', 'canyon/bridge', 'canyon-2', 'river', '- Not listed here: 2 more teams. `plan/PAGE.md` lists them all.'])
    expect(idsAt(2)).toEqual(['canyon', 'canyon-2', '- Not listed here: 4 more teams. `plan/PAGE.md` lists them all.'])
    expect(idsAt(0)).toEqual(['- Not listed here: 6 more teams. `plan/PAGE.md` lists them all.'])
  })
})
