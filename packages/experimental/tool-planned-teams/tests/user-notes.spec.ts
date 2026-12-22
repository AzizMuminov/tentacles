import { describe, expect, it } from 'vitest'

import { CUT_NOTICE } from '../src/texts.ts'
import { readOutside, userEntry, userNotes } from '../src/user-notes.ts'

const at = (hours: number, minutes: number): Date => new Date(2026, 11, 14, hours, minutes)

describe('userEntry', () => {
  it('writes the time, what the words are about and the words as they came', () => {
    expect(userEntry(at(14, 5), 'architecture', 'The roofs are too flat.')).toBe('- 14:05, about "architecture": The roofs are too flat.\n')
  })

  it('keeps later lines of the words under the first', () => {
    expect(userEntry(at(9, 30), 'whole', ' It feels empty.\n- no people\n- no sound \n')).toBe('- 09:30, about "whole": It feels empty.\n  - no people\n  - no sound\n')
  })
})

describe('userNotes', () => {
  const file = [
    userEntry(at(14, 5), 'architecture', 'The roofs are too flat.'),
    userEntry(at(14, 20), 'render', 'Too dark at noon.\nLook at picture 3.'),
    userEntry(at(15, 0), 'whole', 'It feels empty.'),
  ].join('')

  it('gives a team the entries about its part and about the whole, in the order written', () => {
    expect(userNotes(file, 'render', 4000)).toBe('- 14:20, about "render": Too dark at noon.\n  Look at picture 3.\n- 15:00, about "whole": It feels empty.')
    expect(userNotes(file, 'gameplay', 4000)).toBe('- 15:00, about "whole": It feels empty.')
    expect(userNotes(userEntry(at(14, 5), 'architecture', 'Flat.'), 'render', 4000)).toBeUndefined()
    expect(userNotes('', 'render', 4000)).toBeUndefined()
  })

  it('gives a team the entries about the teams around it, and none about a team inside it or beside it', () => {
    const entries = [
      userEntry(at(14, 5), 'canyon', 'Too narrow.'),
      userEntry(at(14, 10), 'canyon/left-tower', 'Too low.'),
      userEntry(at(14, 15), 'canyon/left-tower/crown', 'Too shiny.'),
      userEntry(at(14, 20), 'canyon-2', 'Too wide.'),
    ]
    expect(userNotes(entries.join(''), 'canyon/left-tower', 4000)).toBe('- 14:05, about "canyon": Too narrow.\n- 14:10, about "canyon/left-tower": Too low.')
    expect(userNotes(entries.join(''), 'canyon', 4000)).toBe('- 14:05, about "canyon": Too narrow.')
  })

  it('gives every entry whole when no limit is given', () => {
    const long = Array.from({ length: 50 }, (_, minute) => userEntry(at(16, minute), 'render', `${'w'.repeat(3000)}\nlast line ${minute}`)).join('')
    expect(userNotes(`${file}${long}`, 'render', undefined)).toBe(`- 14:20, about "render": Too dark at noon.\n  Look at picture 3.\n- 15:00, about "whole": It feels empty.\n${long.trimEnd()}`)
    expect(userNotes(file, 'gameplay', undefined)).toBe('- 15:00, about "whole": It feels empty.')
    expect(userNotes('', 'render', undefined)).toBeUndefined()
  })

  it('cuts nothing while all of it fits within the limit', () => {
    const all = userNotes(file, 'render', undefined) ?? ''
    expect(all.split('\n')).toHaveLength(3)
    expect(userNotes(file, 'render', all.length)).toBe(all)
    expect(userNotes(file, 'render', all.length - 1)).toBe(`${CUT_NOTICE.trimStart()}\n- 15:00, about "whole": It feels empty.`)
  })

  it('keeps the newest entries when the limit is passed and marks the cut', () => {
    const text = userNotes(file, 'render', 90)
    expect(text).toBe(`${CUT_NOTICE.trimStart()}\n- 15:00, about "whole": It feels empty.`)
    const long = userEntry(at(16, 0), 'render', 'w'.repeat(300))
    expect(userNotes(long, 'render', 100)).toBe(`${long.slice(0, 100 - CUT_NOTICE.length)}${CUT_NOTICE}`)
    expect(userNotes(`${file}${long}`, 'render', 100)?.startsWith(`${CUT_NOTICE.trimStart()}\n- 16:00, about "render": ww`)).toBe(true)
    expect(userNotes(`${file}${long}`, 'render', 100)).toHaveLength(100)
  })
})

describe('readOutside', () => {
  it('reads a message for an agent', () => {
    expect(readOutside({ to: 'render-01', text: 'Go on.' })).toEqual({ kind: 'message', to: 'render-01', text: 'Go on.', verdict: false, about: undefined })
  })

  it('reads what the user said after seeing the result and what it is about', () => {
    expect(readOutside({ to: 'render-01', text: 'Too dark.', verdict: true, about: ' whole ' }))
      .toEqual({ kind: 'message', to: 'render-01', text: 'Too dark.', verdict: true, about: 'whole' })
  })

  it('reads what the user asks for, with or without pictures', () => {
    expect(readOutside({ text: ' /new-team build a tower\n' })).toEqual({ kind: 'words', text: ' /new-team build a tower\n', pictures: [] })
    expect(readOutside({ text: 'like these', pictures: ['a.png', '/tmp/b c.png'] })).toEqual({ kind: 'words', text: 'like these', pictures: ['a.png', '/tmp/b c.png'] })
    expect(readOutside({ text: 'no pictures', pictures: [] })).toEqual({ kind: 'words', text: 'no pictures', pictures: [] })
  })

  it.each([
    null,
    [[]],
    'Go on.',
    { to: 'a' },
    { to: 'a', text: ' ' },
    { to: 3, text: 'x' },
    { to: 'a', text: 'x', verdict: 'yes' },
    { to: 'a', text: 'x', about: 3 },
    { to: 'a', text: 'x', about: '' },
    { to: 'a', text: 'x', pictures: ['a.png'] },
    {},
    { text: '\n' },
    { text: ['x'] },
    { text: 'x', verdict: false },
    { text: 'x', about: 'whole' },
    { text: 'x', pictures: 'a.png' },
    { text: 'x', pictures: ['a.png', ' '] },
    { text: 'x', pictures: [3] },
  ])('refuses %j and says what both kinds of files hold', (value) => {
    expect(() => readOutside(value)).toThrow('a message file holds { "to": "<agent name or Session id>", "text": "<message>" }')
    expect(() => readOutside(value)).toThrow('a file with what the user asks for has no "to", "verdict" or "about" and holds { "text": "<the words>" }')
  })
})
