import { lstat, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { Said } from '../src/requests.ts'
import { withoutRules, withRules } from '../src/rules.ts'
import { call, started, takeDown, TIME, until } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const said = (request: number, place: number, text: string): Said => ({ request, place, text })

const FIRST = said(3, 2, 'Every page\n has a number.')
const SECOND = said(5, 1, 'Nothing is printed in red.')

describe('withRules', () => {
  it('writes the heading with the first sentence, and each sentence in one line that ends with where it is from', () => {
    expect(withRules('', [FIRST])).toBe('## What holds for all work\n\n- Every page has a number. [3.2]\n')
    expect(withRules('# The book\n\nMade by hand.\n\n', [FIRST]))
      .toBe('# The book\n\nMade by hand.\n\n## What holds for all work\n\n- Every page has a number. [3.2]\n')
  })

  it('adds later sentences below the earlier ones, before whatever follows them', () => {
    const one = withRules('# The book\n', [FIRST])
    expect(withRules(one, [SECOND])).toBe('# The book\n\n## What holds for all work\n\n- Every page has a number. [3.2]\n- Nothing is printed in red. [5.1]\n')
    expect(withRules(`${one}\n## Paper\n\nHeavy.\n`, [SECOND]))
      .toBe('# The book\n\n## What holds for all work\n\n- Every page has a number. [3.2]\n- Nothing is printed in red. [5.1]\n\n## Paper\n\nHeavy.\n')
  })

  it('adds nothing twice', () => {
    const one = withRules('', [FIRST])
    expect(withRules(one, [FIRST])).toBe(one)
  })

  it('writes below a heading that has no sentence yet, and ends a file that ended without a line break', () => {
    expect(withRules('## What holds for all work\n\n## Paper\n\nHeavy.', [FIRST]))
      .toBe('## What holds for all work\n\n- Every page has a number. [3.2]\n\n## Paper\n\nHeavy.\n')
    expect(withRules('## What holds for all work', [FIRST])).toBe('## What holds for all work\n\n- Every page has a number. [3.2]\n')
  })
})

describe('withoutRules', () => {
  it('takes out the sentences that are named and leaves the lines around them', () => {
    const both = withRules('# The book [5.1]\n', [FIRST, SECOND])
    expect(withoutRules(both, [{ request: 5, place: 1 }]))
      .toBe('# The book [5.1]\n\n## What holds for all work\n\n- Every page has a number. [3.2]\n')
    expect(withoutRules(both, [])).toBe(both)
  })

  it('leaves lines of the project that end like a sentence of the user, above the sentences and below them', () => {
    const own = '- Doors open inwards, see [5.1]'
    const below = `How to print:\n\n\`\`\`sh\n# twice\nlp book\n\`\`\`\n\n${own}\n`
    const text = withRules(`# The book\n\n${own}\n`, [FIRST, SECOND])
    expect(withoutRules(`${text}\n${below}`, [{ request: 5, place: 1 }]))
      .toBe(`# The book\n\n${own}\n\n## What holds for all work\n\n- Every page has a number. [3.2]\n\n${below}`)
    expect(withoutRules(`# The book\n\n${own}\n`, [{ request: 5, place: 1 }])).toBe(`# The book\n\n${own}\n`)
  })
})

describe('the file with what holds for all work', { timeout: TIME }, () => {
  it('gets the sentence where a link leads, and stays as it is when it cannot be read as text, which the page says', async () => {
    const { run, cast, index, over } = await started()
    const file = join(run.folder, 'CONTEXT.md')
    /** The user says something that holds for all work; settles once a file has a text. */
    const rule = async (number: number, path: string, text: string): Promise<void> => {
      cast.play(`request-${number}`, async function* () { yield call('take_on', { understood: 'It holds from now on.', holds: [1] }) })
      await run.line(`Rule ${number} holds from now on.`)
      await until(async () => (await run.read(path)).includes(text), `${path} has: ${text}`)
    }
    const notKept = '- What you said holds for all work is not in `CONTEXT.md`: '

    await run.write({ 'shared/CONTEXT.md': 'A page is 80 characters wide.\n' })
    await symlink('shared/CONTEXT.md', file)
    await rule(1, 'shared/CONTEXT.md', 'Rule 1')
    expect(await run.read('shared/CONTEXT.md')).toMatch(/^A page is 80 characters wide\.\n\n## .*\n\n- Rule 1 holds from now on\. \[1\.1\]\n$/)
    expect((await lstat(file)).isSymbolicLink()).toBe(true)

    await rm(file)
    const latin = Buffer.from('Regeln f\u00FCr Stra\u00DFen\n', 'latin1')
    await writeFile(file, latin)
    await rule(2, 'plan/PAGE.md', `${notKept}The encoded data was not valid`)
    expect((await readFile(file)).equals(latin)).toBe(true)

    await rm(file)
    await mkdir(file)
    await rule(3, 'plan/PAGE.md', `${notKept}EISDIR`)

    await rm(file, { recursive: true })
    await symlink('CONTEXT.md', file)
    await rule(4, 'plan/PAGE.md', `${notKept}ELOOP`)
    expect((await lstat(file)).isSymbolicLink()).toBe(true)
    index.open()
    await over
  })
})
