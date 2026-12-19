import { describe, expect, it } from 'vitest'

import { readVerdict, resolve } from '../src/index.ts'
import {
  acceptedText, briefText, HANDED_OVER_NO_WHOLE_TEXT, hiresAtWorkText, newVersionText, partNotKeptText, reviewText, startFailedText,
  wholePlanText,
} from '../src/texts.ts'
import type { Review } from '../src/texts.ts'

const review = (extra: Partial<Review>): Review => ({
  asked: 'Build me a town I can walk through.',
  user: undefined,
  before: undefined,
  whole: undefined,
  material: undefined,
  pictures: undefined,
  project: 'A town.',
  notes: [],
  task: 'Make the trees.',
  expected: ['Trees stand along every street.'],
  account: 'The trees are in game/trees.js.',
  check: [],
  last: undefined,
  ...extra,
})

describe('reviewText', () => {
  it('gives a judge the team material and the run pictures to judge the result beside', () => {
    const text = reviewText(review({
      material: 'The user wants softer leaves.',
      pictures: { dir: '/run/reference', files: ['leaves-wanted.jpg', 'town-1.jpg'] },
    }))
    expect(text).toContain("# The material, as the maker's team has read it\n\nThe user wants softer leaves.")
    expect(text).toContain('The pictures this work was given are in `/run/reference`:\n- leaves-wanted.jpg\n- town-1.jpg')
    expect(text).toContain('Judge each expected result also by how the result looks beside these pictures')
    expect(text.indexOf('# The pictures')).toBeLessThan(text.indexOf('# What the maker handed over'))
  })

  it('leaves both sections out when the team wrote nothing and the folder holds no picture', () => {
    for (const pictures of [undefined, { dir: '/run/reference', files: [] }]) {
      const text = reviewText(review({ material: undefined, pictures }))
      expect(text).not.toContain('# The material')
      expect(text).not.toContain('# The pictures')
    }
  })
})

describe('reviewText', () => {
  it('opens with what the user asked for, word for word, and adds what the user said after seeing the result', () => {
    const text = reviewText(review({ user: '- 14:20, about "render": The roofs are too flat.' }))
    expect(text.startsWith('# What the user asked for, word for word\n\nBuild me a town I can walk through.\n\n# What the user said after seeing the result\n\n- 14:20, about "render": The roofs are too flat.\n\n# Project\n\nA town.')).toBe(true)
    expect(reviewText(review({}))).not.toContain('# What the user said')
  })

  it('points a judge to the pictures earlier judges kept and asks for old and new side by side', () => {
    const text = reviewText(review({
      before: {
        accepted: { dir: 'plan/results/pictures/render/render-01/1-reached', pictures: [{ file: 'street-noon.png', shows: 'the street from the start position' }] },
        last: { dir: 'plan/results/pictures/render/render-02/2-open', pictures: [{ file: 'roofs.png', shows: 'the roofs from above' }] },
      },
    }))
    expect(text).toContain([
      '# Pictures and files of this part from before',
      '',
      'The last state of this part a judge accepted, as that judge saw it, in `plan/results/pictures/render/render-01/1-reached/`:',
      '- street-noon.png: the street from the start position',
      'The review before this one, not reached, in `plan/results/pictures/render/render-02/2-open/`:',
      '- roofs.png: the roofs from above',
      'Take the same pictures, or make the same files, of the result as it is now and open old and new together, pair by pair. For each expected result they show something of, say in what you found what differs from before, and whether it is better, the same or worse.',
    ].join('\n'))
    expect(text.indexOf('# Pictures and files of this part from before')).toBeLessThan(text.indexOf('# What the maker handed over'))
  })

  it('has no section on earlier pictures when no earlier judge kept any', () => {
    for (const before of [undefined, { accepted: undefined, last: undefined }]) {
      expect(reviewText(review({ before }))).not.toContain('of this part from before')
    }
  })
})

describe('briefText', () => {
  it('gives a hired agent what the user said after seeing the result, before its task', () => {
    const text = briefText({
      project: 'A town.', team: undefined, notes: [], material: undefined, materialFile: undefined, earlier: undefined,
      user: '- 14:20, about "whole": It feels empty.', whole: undefined, task: 'Make the trees.', expected: ['Trees stand along every street.'],
    })
    expect(text).toContain('# What the user said after seeing the result\n\n- 14:20, about "whole": It feels empty.\n\n# Your task\n\nMake the trees.')
    expect(text).not.toContain('# The whole and the parts')
  })

  it('says where the whole is opened from, where the team works, and where each part it uses stands', () => {
    const text = briefText({
      project: 'A town.', team: undefined, notes: [], material: undefined, materialFile: undefined, earlier: undefined, user: undefined,
      whole: {
        dir: 'parts/shell/current',
        open: 'open index.html in a browser',
        part: 'game/render',
        uses: [
          { team: 'buildings', dir: 'parts/buildings/current', accepted: { version: 3, at: '14:02', account: 'Six house families.' }, worksOn: 'Roofs.' },
          { team: 'ground', dir: 'parts/ground/current', accepted: undefined, worksOn: 'Make the streets and the grass.' },
          { team: 'sky', dir: 'parts/sky/current', accepted: undefined, worksOn: undefined },
        ],
      },
      task: 'Make the trees.', expected: ['Trees stand along every street.'],
    })
    expect(text).toContain([
      '# The whole and the parts',
      '',
      'The whole is opened from `parts/shell/current/`: open index.html in a browser. Your team works in `game/render/`; nobody else takes anything from there. Parts your team uses:',
      '- "buildings": version 3 at `parts/buildings/current/`, accepted 14:02. Six house families.',
      '- "ground": no accepted version yet. Its team works on: Make the streets and the grass.',
      '- "sky": no accepted version yet.',
      '',
      '# Your task',
    ].join('\n'))
  })

  it('leaves the list of parts out for a team that uses none', () => {
    const text = briefText({
      project: 'A town.', team: undefined, notes: [], material: undefined, materialFile: undefined, earlier: undefined, user: undefined,
      whole: { dir: 'parts/shell/current', open: 'open index.html', part: 'game/sky', uses: [] },
      task: 'Make the sky.', expected: ['The sky is blue.'],
    })
    expect(text).toContain('nobody else takes anything from there.\n\n# Your task')
  })

  it('says only where the whole is when the plan names no way to open it', () => {
    const text = briefText({
      project: 'A paper.', team: undefined, notes: [], material: undefined, materialFile: undefined, earlier: undefined, user: undefined,
      whole: { dir: 'parts/paper/current', open: undefined, part: 'proofs', uses: [] },
      task: 'Write the proof of lemma 2.', expected: ['Every step follows.'],
    })
    expect(text).toContain('# The whole and the parts\n\nThe whole is in `parts/paper/current/`. Your team works in `proofs/`; nobody else takes anything from there.\n\n# Your task')
  })
})

describe('acceptedText', () => {
  const verdict = {
    results: [{ expected: 'Trees stand along every street.', found: 'Trees on all four streets.', reached: true }],
    fixes: [], evidence: 'Opened the game and walked each street.', pictures: [],
  }

  it('gives the hirer what the judge found and where the judge\'s pictures are', () => {
    const text = acceptedText('trees', 'Make the trees.', 'In game/trees.js.', verdict, 'plan/results/pictures/render/render-01/trees/1-reached')
    expect(text).toContain('What the judge found:\n1. Trees stand along every street.\n   Reached: Trees on all four streets.')
    expect(text.endsWith('What the judge kept of it, pictures or other files, is in `plan/results/pictures/render/render-01/trees/1-reached/`.')).toBe(true)
    expect(acceptedText('trees', 'Make the trees.', 'In game/trees.js.', verdict, undefined)).not.toContain('pictures')
  })
})

describe('readVerdict', () => {
  const limits = resolve({ planner: { agentPreset: 'p' }, manager: { agentPreset: 'm' }, worker: { agentPreset: 'w' }, judge: { agentPreset: 'j' } }).limits
  const report = { results: [{ found: 'It is there.', reached: true }], fixes: [], evidence: 'Looked.' }

  it('reads the pictures a judge named and leaves out entries outside the format', () => {
    const verdict = readVerdict({
      ...report,
      pictures: [{ path: ' shots/street.png ', shows: 'the street\n from the start' }, { path: 'x.png' }, 'y.png', { path: '', shows: 'nothing' }],
    }, ['It is made.'], limits)
    expect(verdict?.pictures).toEqual([{ path: 'shots/street.png', shows: 'the street from the start' }])
  })

  it('reads a report without pictures as before', () => {
    expect(readVerdict(report, ['It is made.'], limits)?.pictures).toEqual([])
    expect(readVerdict({ ...report, pictures: 'none' }, ['It is made.'], limits)?.results).toHaveLength(1)
  })
})

describe('resolve', () => {
  const roles = { planner: { agentPreset: 'p' }, manager: { agentPreset: 'm' }, worker: { agentPreset: 'w' }, judge: { agentPreset: 'j' } }

  it('keeps judge pictures only when a count is set, and gives the largest file its default then', () => {
    expect(resolve(roles).judgePictures).toBeUndefined()
    expect(resolve({ ...roles, judgePictures: { maxBytes: 100 } }).judgePictures).toBeUndefined()
    expect(resolve({ ...roles, judgePictures: { keep: 6 } }).judgePictures).toEqual({ keep: 6, maxBytes: 4194304 })
    expect(resolve(roles).limits.userChars).toBe(4000)
  })

  it('gates goals on their needs and bounds nothing unless set, and keeps versions under a folder of the working directory', () => {
    expect(resolve(roles)).toMatchObject({ needsGate: true, goalsAtWork: undefined, requireWhole: false, partsDir: 'parts' })
    expect(resolve({ ...roles, gating: { needs: false }, goalsAtWork: 4, requireWhole: true, partsDir: 'kept/parts/' }))
      .toMatchObject({ needsGate: false, goalsAtWork: 4, requireWhole: true, partsDir: 'kept/parts' })
    for (const partsDir of ['/abs/parts', '../parts', 'a/../../parts', '.']) {
      expect(() => resolve({ ...roles, partsDir })).toThrow('partsDir must be a folder inside the working directory')
    }
  })

  it('gives the start check two minutes and 4,000 characters, and keeps three versions, unless set', () => {
    expect(resolve(roles)).toMatchObject({ startCheck: { timeoutMs: 120_000, outputChars: 4000 }, versionsKept: 3 })
    expect(resolve({ ...roles, startCheck: { timeoutMs: 3000 }, versionsKept: 1 }))
      .toMatchObject({ startCheck: { timeoutMs: 3000, outputChars: 4000 }, versionsKept: 1 })
  })

  it('rejects a picture folder that is not an absolute path', () => {
    expect(() => resolve({ ...roles, pictures: 'reference' })).toThrow('pictures must be an absolute path')
    expect(resolve({ ...roles, pictures: '/run/reference' }).pictures).toBe('/run/reference')
  })
})

describe('hiresAtWorkText', () => {
  it('names every agent still at work and says the turn ends until a message comes', () => {
    expect(hiresAtWorkText(['trees'])).toBe('Not handed over: "trees" is still at work for you. You get a message as each one is done, and your turn ends here until the next one comes; hand over after the last.')
    expect(hiresAtWorkText(['trees', 'roads'])).toContain('"trees", "roads" are still at work for you.')
  })
})

describe('reviewText for a hand-over in the whole', () => {
  const whole = { part: 'parts/render/current', dir: 'parts/shell/current', open: 'run `make serve` and open the address it prints', check: { output: 'built 12 files' }, before: 'parts/render/3' }

  it('tells a judge where the version is, how the whole is opened, what the start check printed and where the version before is', () => {
    const text = reviewText(review({ whole }))
    expect(text).toContain([
      '# The whole',
      '',
      'The result is in the whole as you judge: `parts/render/current` is the version handed over. Open the whole from `parts/shell/current/`: run `make serve` and open the address it prints. The start check passed; its output:',
      'built 12 files',
      'Judge each expected result in the whole, as a person meets it there, not in the part alone. The version before is `parts/render/3/`.',
      '',
      '# What the maker handed over',
    ].join('\n'))
  })

  it('says nothing of a start check, of opening or of a version before for a whole that has none of them', () => {
    const text = reviewText(review({ whole: { ...whole, open: undefined, check: undefined, before: undefined } }))
    expect(text).toContain([
      '# The whole',
      '',
      'The result is in the whole as you judge: `parts/render/current` is the version handed over. The whole is in `parts/shell/current/`. Judge each expected result in the whole, as a person meets it there, not in the part alone.',
      '',
      '# What the maker handed over',
    ].join('\n'))
    expect(text).not.toContain('start check')
    expect(text).not.toContain('from before')
  })

  it('says that a start check that printed nothing passed', () => {
    expect(reviewText(review({ whole: { ...whole, check: { output: '' } } })))
      .toContain('open the address it prints. The start check passed and printed nothing. Judge each expected result in the whole')
  })

  it('has no section on the whole for a hand-over that is not put in one', () => {
    expect(reviewText(review({}))).not.toContain('# The whole')
  })
})

describe('texts on the whole and the versions', () => {
  it('tells a maker that the whole did not start, with the end of the output and the version it is back on', () => {
    expect(startFailedText({ command: 'make check', ended: 'ended with code 1 after 4 seconds', output: 'no entry point' }, 3)).toBe([
      'Your hand-over was not given to a judge: with your part in it, the whole did not pass its start check. The start check `make check` ended with code 1 after 4 seconds:',
      'no entry point',
      'The whole is back on version 3 of your part. Mend this, then hand over again.',
    ].join('\n'))
  })

  it('tells a maker of a first version that none of its part is in the whole, and of a command that printed nothing', () => {
    expect(startFailedText({ command: 'make check', ended: 'did not end within 120 seconds and was stopped', output: '' }, undefined)).toBe(
      'Your hand-over was not given to a judge: with your part in it, the whole did not pass its start check. The start check `make check` did not end within 120 seconds and was stopped; it printed nothing. No version of your part is in the whole. Mend this, then hand over again.',
    )
  })

  it('tells the users of a part of its new version in its maker\'s words', () => {
    const part = { team: 'render', version: 4, dir: 'parts/render/current', account: 'The sky is drawn in two passes now.\nSee `sky.md`.', before: { version: 3, dir: 'parts/render/3' } }
    expect(newVersionText(part)).toBe([
      '"render" has a new accepted version, 4, at `parts/render/current/`. What changed, in its maker\'s words:',
      'The sky is drawn in two passes now.',
      'See `sky.md`.',
      '',
      'It is in the whole from now on; version 3 stays at `parts/render/3/`.',
    ].join('\n'))
    expect(newVersionText({ ...part, version: 1, before: undefined }).endsWith('\nIt is in the whole from now on.')).toBe(true)
  })

  it('tells a maker whose folder could not be copied where its result belongs', () => {
    expect(partNotKeptText('proofs', 'no such folder')).toBe(
      'Your hand-over was not given to a judge: your team\'s folder `proofs/` could not be copied as a version of its part (no such folder). Put your result there, then hand over again.',
    )
  })

  it('describes the whole to a planner without a start command or a way to open it being needed, under the folder set', () => {
    const text = wholePlanText('kept/parts')
    expect(text.startsWith('A plan whose parts are put together into one whole has `WHOLE.md`: front matter `owner:` (the team that makes the whole) and, where the whole has them, `start:`')).toBe(true)
    expect(text).toContain('kept as a numbered version under `kept/parts/<team>/`, and `kept/parts/<team>/current` is the newest accepted one.')
  })

  it('names no job in what agents read about the whole', () => {
    const texts = [
      wholePlanText('parts'), HANDED_OVER_NO_WHOLE_TEXT, partNotKeptText('a', 'b'),
      startFailedText({ command: 'c', ended: 'ended with code 1 after 1 second', output: '' }, undefined),
      newVersionText({ team: 'a', version: 1, dir: 'parts/a/current', account: 'x', before: undefined }),
      reviewText(review({ asked: 'x', project: 'x', task: 'x', expected: ['x'], account: 'x', check: [], whole: { part: 'p', dir: 'd', open: undefined, check: undefined, before: undefined } })),
    ].join('\n')
    expect(texts).not.toMatch(/\b(game|town|city|building|street|scene|player|level)/i)
  })
})
