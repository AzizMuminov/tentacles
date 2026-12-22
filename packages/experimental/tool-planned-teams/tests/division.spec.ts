import { describe, expect, it } from 'vitest'

import { divisionProblems, isSeveral, listed, onlyPiece, readDivision, sameText } from '../src/division.ts'
import type { Divider, DivisionArguments } from '../src/division.ts'

const DIVIDER: Divider = {
  task: 'Make the maps of the book.',
  expected: ['Every street has its name.', 'The old town is shown larger.'],
  placed: new Set(),
  pieces: [],
  teams: ['book', 'maps'],
  taskChars: 200,
}

const PIECE = { name: 'streets', what: 'The map of the streets.', answers: [1, 2] }

const args = (more: Partial<DivisionArguments>): DivisionArguments => ({ found: 'Nothing yet.', finished: 'Two maps that can be printed.', ...more })

/** What has to be mended in a division with these pieces. */
const problems = (more: Partial<DivisionArguments>, divider: Partial<Divider> = {}): string[] =>
  divisionProblems(readDivision(args(more)), { ...DIVIDER, ...divider })

describe('isSeveral', () => {
  it('counts different things, whatever their letter case and the space around them', () => {
    expect(isSeveral([])).toBe(false)
    expect(isSeveral(['the river'])).toBe(false)
    expect(isSeveral(['the river', ' The River ', ''])).toBe(false)
    expect(isSeveral(['the river', 'the bridges'])).toBe(true)
  })
})

describe('listed', () => {
  it('drops empty entries and repetitions, and takes a list that is left out as empty', () => {
    expect(listed([' a ', 'b', '', 'a'])).toEqual(['a', 'b'])
    expect(listed(undefined)).toEqual([])
  })
})

describe('sameText', () => {
  it('passes over white space, letter case and the point at the end', () => {
    expect(sameText('Make the maps.', ' make  the\nMaps ')).toBe(true)
    expect(sameText('Make the maps.', 'Make the map.')).toBe(false)
  })
})

describe('readDivision', () => {
  it('trims every text and gives what was left out its empty form', () => {
    expect(readDivision(args({
      found: ' Nothing yet. ',
      finished: ' Two maps. ',
      pieces: [{ name: ' streets ', what: ' The streets. ', answers: [1, 1, 2], of: ' ', replaces: ' old ' }],
      joins: ' ',
      rest: [{ number: 2, why: ' Later. ' }, { number: 3, why: 'It is a rule.', holds: true }],
    }))).toEqual({
      found: 'Nothing yet.',
      finished: 'Two maps.',
      pieces: [{ name: 'streets', what: 'The streets.', answers: [1, 2], expected: [], inside: [], uses: [], waits: [], of: undefined, replaces: 'old' }],
      joins: undefined,
      rest: [{ number: 2, why: 'Later.', holds: false }, { number: 3, why: 'It is a rule.', holds: true }],
      enough: [],
    })
    expect(readDivision(args({}))).toMatchObject({ pieces: [], rest: [], enough: [] })
  })
})

describe('divisionProblems', () => {
  it('finds nothing in a division in which every expected result has a place', () => {
    expect(problems({ pieces: [{ ...PIECE, what: 'x'.repeat(DIVIDER.taskChars) }] })).toEqual([])
    expect(problems({
      pieces: [{ ...PIECE, answers: [1], uses: ['book', 'old-town'] }, { name: 'old-town', what: 'The old town.', expected: ['It is larger.'], waits: ['streets'] }],
      joins: 'streets',
      rest: [{ number: 2, why: 'It is asked of nobody.' }],
    })).toEqual([])
    expect(problems({ rest: [{ number: 1, why: 'It is there.' }, { number: 2, why: 'It is there.' }] })).toEqual([])
  })

  it('takes a result that an earlier piece answers as placed, and lets a piece wait for an earlier one', () => {
    expect(problems({ pieces: [{ ...PIECE, answers: [1], waits: ['old-town'] }] }, { placed: new Set([2]), pieces: ['old-town'] })).toEqual([])
  })

  it('asks for something to be given out', () => {
    expect(problems({})).toEqual(['nothing is given out: name the pieces, or say in `rest` for each of your expected results why nobody works on it'])
  })

  it('names every expected result without a place', () => {
    expect(problems({ pieces: [{ ...PIECE, answers: [1] }] })).toEqual([
      'these of your expected results have no place: 2 (The old town is shown larger.). Name each in `answers` of a piece, or in `rest` with why nobody works on it',
    ])
  })

  it('asks what is there, what the finished thing has to be and what joins two pieces', () => {
    expect(problems({ found: ' ', finished: '', pieces: [PIECE, { name: 'river', what: 'The river.', expected: ['It is blue.'] }] })).toEqual([
      '`found` is empty: look at what is there now, and say what you found',
      '`finished` is empty: say what the finished thing has to be',
      '`joins` is missing: say what puts the pieces together, a command or one of the pieces',
    ])
  })

  it('says what is wrong with a piece', () => {
    expect(problems({
      pieces: [
        { name: 'Old Town', what: '', answers: [1, 7, 1.5, 0], uses: ['harbour'], waits: ['harbour'], of: 'print', replaces: 'gone' },
        { name: 'river', what: 'x'.repeat(201), answers: [2] },
        { name: 'bridges', what: 'The bridges.' },
      ],
      joins: 'streets',
      rest: [{ number: 0, why: 'No such one.' }],
      enough: ['harbour'],
    })).toEqual([
      'piece "Old Town": `name` takes lower-case letters, digits and hyphens, starts with a letter and has at most 32 characters',
      'piece "Old Town": `what` is empty: say what it has to be when it is finished',
      'piece "Old Town": `answers` names 7, 1.5, 0, and your expected results are numbered 1 to 2',
      'piece "Old Town": `uses` names "harbour", which is neither a piece of yours nor a team; your pieces are "river", "bridges"',
      'piece "Old Town": `waits` names "harbour", which is no other piece of yours; those are "river", "bridges"',
      'piece "Old Town": `of` names "print", and there is no such team',
      'piece "Old Town": `replaces` names "gone", and you gave out no piece by that name; those you gave out are none',
      'piece "river": `what` has 201 characters and 200 is the most: put long material in a file and name its path',
      'piece "bridges": it answers none of your expected results and names none of its own: a judge would have nothing to check it by',
      '`rest` names 0, and your expected results are numbered 1 to 2',
      '`enough` names "harbour", and you gave out no piece by that name; those you gave out are none',
    ])
  })

  it('asks why nobody works on a result that is left out', () => {
    expect(problems({ rest: [{ number: 1, why: 'It is there.' }, { number: 2, why: ' ' }] })).toEqual([
      '`rest` gives no `why` for 2: say why nobody works on it, because whoever asked for it reads that',
    ])
  })

  it('refuses two pieces of one name and pieces that wait for each other in a circle', () => {
    const river = { name: 'river', what: 'The river.', expected: ['It is blue.'] }
    expect(problems({ pieces: [PIECE, river, river], joins: 'streets' })).toEqual(['more than one piece is called "river": give each a name of its own'])
    const crossed = { ...river, waits: ['streets', 'bridges'] }
    const bridges = { name: 'bridges', what: 'The bridges.', expected: ['They cross.'] }
    expect(problems({ pieces: [PIECE, crossed, { ...bridges, waits: ['streets'] }], joins: 'streets' })).toEqual([])
    expect(problems({ pieces: [PIECE, crossed, { ...bridges, waits: ['streets', 'river'] }], joins: 'streets' }))
      .toEqual(['the pieces "river", "bridges" wait for each other, so none of them could start'])
  })

  it('refuses the whole goal as a team of its own, also beside another piece', () => {
    const inside = ['the streets', 'the river']
    const river = { name: 'river', what: 'The river.', expected: ['It is blue.'] }
    expect(problems({ pieces: [river, { ...PIECE, what: ' make the maps\nof the book', inside }], joins: 'streets' })).toEqual([
      'piece "streets": this is your own goal again, as a team of its own: give out what is inside it as pieces of yours',
    ])
    expect(problems({ pieces: [{ ...PIECE, what: 'make the maps of the book', inside }] })).toEqual([
      'piece "streets": this is your own goal again, as a team of its own: give out what is inside it as pieces of yours',
    ])
    expect(problems({ pieces: [{ ...PIECE, inside }] })).toEqual([
      '"streets" would be a team for your whole goal: give out what is inside it as pieces of yours',
    ])
    // An agent that hires for a part names no expected results of its own.
    expect(problems({ pieces: [{ ...river, inside }] }, { expected: [] })).toEqual([])
  })
})

describe('onlyPiece', () => {
  const only = (more: Partial<DivisionArguments>, divider: Partial<Divider> = {}): string | undefined =>
    onlyPiece(readDivision(args(more)), { ...DIVIDER, ...divider })?.name

  it('is the one piece that answers everything and goes to one worker', () => {
    expect(only({ pieces: [PIECE] })).toBe('streets')
  })

  it('is no piece when the goal has more to it', () => {
    expect(only({})).toBeUndefined()
    expect(only({ pieces: [PIECE, { name: 'river', what: 'The river.', expected: ['It is blue.'] }] })).toBeUndefined()
    expect(only({ pieces: [{ ...PIECE, answers: [1] }], rest: [{ number: 2, why: 'Later.' }] })).toBeUndefined()
    expect(only({ pieces: [{ ...PIECE, of: 'book' }] })).toBeUndefined()
    expect(only({ pieces: [{ ...PIECE, inside: ['the streets', 'the river'] }] })).toBeUndefined()
    expect(only({ pieces: [PIECE] }, { pieces: ['old-town'] })).toBeUndefined()
  })
})
