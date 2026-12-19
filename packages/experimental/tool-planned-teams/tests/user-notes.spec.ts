import { describe, expect, it } from 'vitest'

import { CUT_NOTICE } from '../src/texts.ts'
import { readOutsideMessage, userEntry, userNotes } from '../src/user-notes.ts'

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

  it('keeps the newest entries when the limit is passed and marks the cut', () => {
    const text = userNotes(file, 'render', 90)
    expect(text).toBe(`${CUT_NOTICE.trimStart()}\n- 15:00, about "whole": It feels empty.`)
    const long = userEntry(at(16, 0), 'render', 'w'.repeat(300))
    expect(userNotes(long, 'render', 100)).toBe(`${long.slice(0, 100 - CUT_NOTICE.length)}${CUT_NOTICE}`)
    expect(userNotes(`${file}${long}`, 'render', 100)?.startsWith(`${CUT_NOTICE.trimStart()}\n- 16:00, about "render": ww`)).toBe(true)
    expect(userNotes(`${file}${long}`, 'render', 100)).toHaveLength(100)
  })
})

describe('readOutsideMessage', () => {
  it('reads a plain message as before', () => {
    expect(readOutsideMessage({ to: 'render-01', text: 'Go on.' })).toEqual({ to: 'render-01', text: 'Go on.', verdict: false, about: undefined })
  })

  it('reads what the user said after seeing the result and what it is about', () => {
    expect(readOutsideMessage({ to: 'render-01', text: 'Too dark.', verdict: true, about: ' whole ' }))
      .toEqual({ to: 'render-01', text: 'Too dark.', verdict: true, about: 'whole' })
  })

  it('refuses a file that is no message', () => {
    for (const value of [null, [], { to: 'a' }, { to: 'a', text: ' ' }, { to: 'a', text: 'x', verdict: 'yes' }, { to: 'a', text: 'x', about: 3 }, { to: 'a', text: 'x', about: '' }]) {
      expect(() => readOutsideMessage(value)).toThrow('a message file holds')
    }
  })
})
