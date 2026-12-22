import { afterEach, describe, expect, it } from 'vitest'

import * as texts from '../src/texts.ts'
import type { Brief, Finding, Review, Verdict, WholeForBrief, WholeForJudge } from '../src/texts.ts'
import { call, gate, handing, started, takeDown, TIME, until, workUntilOpen } from './colony-fixture.ts'

afterEach(takeDown, TIME)

const met = (expected: string, found: string): Finding => ({ expected, found, mark: 'reached' })
const open = (expected: string, found: string): Finding => ({ expected, found, mark: 'open' })
const unseen = (expected: string, found: string): Finding => ({ expected, found, mark: 'unseen' })

const verdict = (results: readonly Finding[], more: Partial<Verdict> = {}): Verdict => ({
  results, fixes: [], evidence: 'Opened it and read every page.', nearer: undefined, pictures: [], ...more,
})

const brief = (more: Partial<Brief> = {}): Brief => ({
  asked: 'Write me a guide to the harbour.',
  askedPictures: [],
  given: undefined,
  words: undefined,
  user: undefined,
  project: 'A guide.',
  material: undefined,
  team: undefined,
  notes: [],
  materialFile: undefined,
  earlier: undefined,
  above: [],
  things: undefined,
  lines: undefined,
  known: undefined,
  whole: undefined,
  uses: [],
  inside: [],
  from: undefined,
  task: 'Draw the maps.',
  pictures: [],
  expected: ['Every street has its name.'],
  shares: false,
  first: undefined,
  ...more,
})

const whole = (more: Partial<WholeForBrief> = {}): WholeForBrief => ({
  dir: 'parts/whole/current', text: '', open: 'read all.txt', join: undefined, part: 'work/maps', piece: false, copyOf: undefined, newest: undefined, uses: [], ...more,
})

const review = (more: Partial<Review> = {}): Review => ({
  asked: 'Write me a guide to the harbour.',
  askedPictures: [],
  words: undefined,
  user: undefined,
  project: 'A guide.',
  notes: [],
  task: 'Draw the maps.',
  pieceOf: undefined,
  expected: ['Every street has its name.'],
  shares: false,
  left: new Map(),
  material: undefined,
  pictures: undefined,
  came: [],
  where: 'In work/maps/, open maps.pdf.',
  before: undefined,
  whole: undefined,
  accountTool: 'maker_account',
  ...more,
})

const joined = (more: Partial<WholeForJudge> = {}): WholeForJudge => ({
  part: 'parts/maps/2', dir: 'parts/whole/4', text: '', open: 'read all.txt', joined: true, output: 'joined maps: two pages', before: 'parts/maps/1', from: undefined, waiting: undefined, ...more,
})

describe('bound', () => {
  it('leaves a text that fits as it is and marks the cut of a longer one inside the limit', () => {
    expect(texts.bound('short', 5)).toBe('short')
    const cut = texts.bound('x'.repeat(200), 100)
    expect(cut).toHaveLength(100)
    expect(cut.endsWith(texts.CUT_NOTICE)).toBe(true)
  })
})

describe('reached', () => {
  it('takes what cannot be told from there for no obstacle, and for no acceptance either', () => {
    expect(texts.reached(verdict([met('a', 'yes'), unseen('b', 'no whole yet')]))).toBe(true)
    expect(texts.reached(verdict([met('a', 'yes'), open('b', 'no')]))).toBe(false)
    expect(texts.reached(verdict([unseen('a', 'nothing there'), unseen('b', 'nothing there')]))).toBe(false)
  })
})

describe('findings', () => {
  it('say for each expected result how it stands and what was found', () => {
    expect(texts.findings([met('a', 'yes'), open('b', 'no'), unseen('c', 'no whole yet')])).toBe([
      '1. a', '   Reached: yes', '2. b', '   NOT reached: no', '3. c', '   Cannot be told from where it was looked at: no whole yet',
    ].join('\n'))
  })

  it('of several judges in a row are in their order', () => {
    expect(texts.stuckLines([{ number: 2, expected: 'b', found: ['one', 'two', 'three', 'four'] }]))
      .toBe('2. b\n   First: one\n   Then: two\n   Then: three\n   Last: four')
    expect(texts.stuckLines([{ number: 2, expected: 'b', found: ['one'] }])).toBe('2. b\n   Last: one')
  })
})

describe('withPictures', () => {
  it('names the pictures below the words, without a gap for either that is missing', () => {
    expect(texts.withPictures(' Like this. ', ['old.png', 'new.png']))
      .toBe('Like this.\n\nPictures that came with it:\n- `old.png`\n- `new.png`')
    expect(texts.withPictures(' ', ['old.png'])).toBe('Pictures that came with it:\n- `old.png`')
    expect(texts.withPictures('Like this.', [])).toBe('Like this.')
  })
})

describe('briefText', () => {
  it('holds the words of the user, the project, the task and the expected results when there is nothing else', () => {
    expect(texts.briefText(brief(), 'parts')).toBe([
      '# What the user asked for, word for word', 'Write me a guide to the harbour.',
      '# Project', 'A guide.',
      '# Your task', 'Draw the maps.',
      '# Expected results', '1. Every street has its name.',
    ].join('\n\n'))
  })

  it('holds everything known about the thing before the task, and what to do first at its end', () => {
    const text = texts.briefText(brief({
      words: '- Request 2: No red.',
      user: '- 14:20: Too small.',
      team: 'The maps.',
      notes: [{ file: 'notes/ink.md', text: 'Black ink.', audiences: ['workers'], teams: undefined }],
      material: 'Two old maps.',
      known: '- post 3: The scale is wrong.',
      whole: whole(),
      things: '- maps: at work',
      lines: '- Request 1: done',
      above: [
        { name: 'maps-01', task: 'Draw both maps.', finished: undefined, record: 'plan/results/maps-01.md' },
        { name: 'maps-01/north', task: 'Draw the north.', finished: 'One sheet.\nWith names.', record: 'plan/results/maps-01/north.md' },
      ],
      from: 'Request 4. The user wrote this.',
      pictures: ['/run/plan/requests/0004/old.png'],
      inside: ['the streets', 'the names'],
      uses: [{ name: 'ink', ready: 'It is in work/ink/.' }, { name: 'paper', ready: undefined }],
      first: 'Look first.',
    }), 'parts')
    const headings = [...text.matchAll(/^# .*$/gm)].map(([heading]) => heading)
    expect(headings).toEqual([
      '# What the user asked for, word for word', '# What the user has asked for since', '# What the user said after seeing the result', '# Project',
      '# Your team', '# Notes', '# The material, as your team has read it', '# What others found out', '# The whole and the parts',
      '# The things and their teams', '# The latest requests, and what became of them', '# What your task is a part of', '# Your task',
      '# What could already be seen inside it', '# What you use from others', '# Expected results',
    ])
    expect(text).toContain('Where newer words differ from older ones, the newer hold.\n\n- Request 2: No red.')
    expect(text).toContain([
      '- "maps-01": Draw both maps. (`plan/results/maps-01.md`)',
      '- "maps-01/north": Draw the north. (`plan/results/maps-01/north.md`)',
      '  What it has to be when it is finished: One sheet.',
      '  With names.',
    ].join('\n'))
    expect(text).toContain('# Your task\n\nRequest 4. The user wrote this.\n\nDraw the maps.\n\nPictures that came with it:\n- `/run/plan/requests/0004/old.png`')
    expect(text).toContain('- the streets\n- the names\n\nThis is how it looked to whoever gave it to you.')
    expect(text).toContain('- "ink": ready. It is in work/ink/.\n- "paper": not ready yet. You get a message when it is.')
    expect(text.endsWith('\n\nLook first.')).toBe(true)
  })

  it('names the pictures the work was given, when there are any', () => {
    const given = (files: readonly string[]): string => texts.briefText(brief({ given: { dir: '/run/reference', files } }), 'parts')
    expect(given(['north.png', 'south.png']))
      .toContain('# The pictures\n\nThe pictures this work was given are in `/run/reference`:\n- north.png\n- south.png\n\n')
    expect(given([])).not.toContain('# The pictures')
  })

  it('says nothing of what is inside a task in which one thing was seen', () => {
    expect(texts.briefText(brief({ inside: ['the streets'] }), 'parts')).not.toContain('# What could already be seen inside it')
  })

  it('asks the manager of a goal of the plan to write down what the material shows', () => {
    const text = texts.briefText(brief({ materialFile: { path: 'plan/teams/maps/MATERIAL.md', maxChars: 6000 } }), 'parts')
    expect(text).toContain('Write into `plan/teams/maps/MATERIAL.md` what they show for your team\'s work')
    expect(text).toContain('up to 6000 characters of it')
  })

  it('names the records of whoever had the same goal or task before, and what judges found', () => {
    const goal = texts.briefText(brief({ earlier: { kind: 'goal', names: ['maps-01'], findings: [], resultsDir: 'plan/results' } }), 'parts')
    expect(goal).toContain('# Work on this goal before you\n\nThis goal has been worked on before you')
    expect(goal).toContain('- `plan/results/maps-01.md`, and `plan/results/maps-01/` for the agents it hired')
    expect(goal).not.toContain('What judges found')
    const task = texts.briefText(brief({
      earlier: { kind: 'task', names: ['old', 'new'], findings: [{ number: 1, expected: 'Names.', found: ['none'] }], resultsDir: 'plan/results' },
    }), 'parts')
    expect(task).toContain('# Work on this task before you\n\nYour task, or the task it is a part of, was given to "old", "new" before you')
    expect(task).toContain('What judges found, for each expected result that stayed open:\n1. Names.\n   Last: none')
  })
})

describe('the section on the whole', () => {
  const section = (more: Partial<WholeForBrief> = {}): string => {
    const text = texts.briefText(brief({ whole: whole(more) }), 'parts')
    return text.slice(text.indexOf('# The whole and the parts'), text.indexOf('# Your task')).trim()
  }

  it('says where the newest whole is, how it is opened and where the agent works', () => {
    expect(section()).toBe([
      '# The whole and the parts',
      'The newest whole is in `parts/whole/current/`. How it is opened: read all.txt.',
      'You work in `work/maps/`. What is there when you hand over is copied as the next version, and nobody else takes anything from there.',
    ].join('\n\n'))
    expect(section({ dir: undefined, open: undefined, part: undefined })).toBe('# The whole and the parts\n\nThe whole has no accepted version yet.')
    expect(section({ dir: undefined, text: 'A guide with its maps.', open: undefined, part: undefined }))
      .toBe('# The whole and the parts\n\nA guide with its maps.\n\nThe whole has no accepted version yet.')
  })

  it('tells who makes a piece that others work in the same folder, and who has a copy what it was copied from', () => {
    expect(section({ piece: true })).toContain('You work in `work/maps/`, as everybody does who makes a piece of this part.')
    expect(section({ copyOf: 'parts/maps/3' })).toContain('You work in `work/maps/`, which began as a copy of `parts/maps/3/`.')
  })

  it('names the newest version, and says when the folder does not have it', () => {
    const newest = { version: 3, dir: 'parts/maps/3' }
    expect(section({ newest: { ...newest, inFolder: true } })).toMatch(/version 3, in `parts\/maps\/3\/`\.$/)
    expect(section({ newest: { ...newest, inFolder: false } })).toContain('version 3, in `parts/maps/3/`. It was made in another folder. Bring it into yours')
  })

  it('lists the parts the team uses with their newest versions', () => {
    const text = section({ uses: [
      { team: 'ink', dir: 'parts/ink/current', accepted: { version: 2, at: '14:02', account: 'Black and blue.' }, worksOn: 'More blue.' },
      { team: 'paper', dir: 'parts/paper/current', accepted: undefined, worksOn: 'Thick paper.' },
      { team: 'glue', dir: 'parts/glue/current', accepted: undefined, worksOn: undefined },
    ] })
    expect(text).toContain([
      '- "ink": version 2 at `parts/ink/current/`, accepted 14:02. Black and blue.',
      '- "paper": no accepted version yet. Its team works on: Thick paper.',
      '- "glue": no accepted version yet.',
    ].join('\n'))
  })

  it('tells the team that makes the joining command what the command has to do', () => {
    expect(section({ join: 'sh join.sh' })).toContain(`Your team makes the command that puts the parts together, \`sh join.sh\`. ${texts.joinRules('parts')}`)
    expect(texts.joinRules('kept')).toContain('It reads nothing from `kept/` or from the folders teams work in')
  })

  it('tells the planner of the same command', () => {
    const text = texts.wholePlanText('kept')
    expect(text).toContain('`owner:`')
    expect(text).toContain('that folder is kept as a numbered version under `kept/<team>/`, and `kept/<team>/current/` is the newest one')
    expect(text).toContain(texts.joinRules('kept'))
  })
})

describe('the hand-over tool', () => {
  it('asks for the maker\'s own check first, with what the last judge found', () => {
    expect(texts.selfCheckText('handover', ['a', 'b'], undefined)).toContain('Expected results:\n1. a\n2. b\n\nThen call handover again with `check`')
    expect(texts.selfCheckText('handover', ['a'], verdict([open('a', 'no')]))).toContain('The last review found:\n1. a\n   NOT reached: no')
  })

  it('sends a maker back whose own check leaves something open', () => {
    expect(texts.selfCheckOpenText([open('a', 'no')], 2, undefined, undefined)).toContain('1 of 2 expected results is not met.\n\n- a — no\n\n')
    expect(texts.selfCheckOpenText([open('a', 'no')], 2, undefined, undefined)).toContain('hand over that instead, with `several` or `cannot`')
    const text = texts.selfCheckOpenText([open('a', 'no'), open('b', 'half')], 2, 'divide', 'Think of a team.')
    expect(text).toContain('2 of 2 expected results are not met.')
    expect(text).toContain('What cannot be done at all goes into `rest` of divide, with why')
    expect(text).not.toContain('`several`')
    expect(text.endsWith('\n\nThink of a team.')).toBe(true)
  })

  it('advises a manager to give out more and a worker to say what the pieces are', () => {
    expect(texts.hintText(3, { divide: 'divide', handover: 'handover' })).toContain('give out what is still open as pieces of its own with divide.')
    expect(texts.hintText(3, { divide: undefined, handover: 'handover' })).toContain('hand over that, with handover and `several`.')
  })

  it('names every agent that is still at work for the caller', () => {
    expect(texts.hiresAtWorkText(['old'], 'worker')).toMatch(/^Not handed over: "old" is still at work for you\. You get a message as each one is done/)
    expect(texts.hiresAtWorkText(['old', 'new'], 'manager')).toMatch(/^Not handed over: "old", "new" are still at work for you\. Your turn ends here\./)
  })
})

describe('what a maker is told of a version', () => {
  const run = { command: 'sh join.sh', output: 'no page 3' }

  it('that does not go together with the others', () => {
    const text = texts.joinFailedText({ ...run, ended: 'ended with code 1 after 4 seconds' })
    expect(text).toContain('The joining command `sh join.sh` ended with code 1 after 4 seconds.\n\nThe end of what it printed:\nno page 3')
    expect(texts.joinFailedText({ command: 'sh join.sh', output: '', ended: 'was stopped' })).toContain('It printed nothing.')
  })

  it('with which other parts no longer come in, or which its own command left out', () => {
    expect(texts.partsLostText(run, ['ink', 'paper'], false)).toContain('with your part in it, these parts no longer came into the whole: "ink", "paper".')
    expect(texts.partsLostText(run, ['ink'], true)).toContain('your joining command `sh join.sh` did not say that these parts came in: "ink".')
  })

  it('that does not come in, which whoever makes the command hears', () => {
    const text = texts.notArrivedText(run, { team: 'maps', dir: 'parts/maps/2', account: 'Two maps.' })
    expect(text).toContain('printed no line `joined maps: …`')
    expect(text).toContain('is in `parts/maps/2/`; the command finds it as `maps/` in the folder `PARTS` names. In its maker\'s words:\nTwo maps.')
  })

  it('that could not be copied, or lacks a version that went in meanwhile', () => {
    expect(texts.partNotKeptText('work/maps', 'no such folder')).toContain('the folder `work/maps/` could not be copied as a version of your team\'s part (no such folder)')
    const text = texts.overtakenText({ version: 3, dir: 'parts/maps/3', account: 'New names.', part: 'work/maps' })
    expect(text).toContain('version 3 of the same part went in since you began, and your folder `work/maps/` does not have it. In its maker\'s words: New names.')
    expect(text).toContain('Bring your work onto that version, which is in `parts/maps/3/`')
  })

  it('of a part it uses', () => {
    const part = { team: 'ink', version: 2, dir: 'parts/ink/current', account: 'Blue as well.', before: { version: 1, dir: 'parts/ink/1' } }
    const text = texts.newVersionText(part)
    expect(text).toMatch(/^"ink" has a new accepted version, 2, at `parts\/ink\/current\/`\..*\nBlue as well\.\n\n/)
    expect(text).toMatch(/version 1 stays at `parts\/ink\/1\/`\.$/)
    expect(texts.newVersionText({ ...part, before: undefined }).endsWith('\nIt is the one to use from now on.')).toBe(true)
  })
})

describe('reviewText', () => {
  it('gives a judge the words, the task and where the result is, and sends it to the maker\'s account last', () => {
    const text = texts.reviewText(review())
    const headings = [...text.matchAll(/^# .*$/gm)].map(([heading]) => heading)
    expect(headings).toEqual([
      '# What the user asked for, word for word', '# Project', '# What the maker was given to do', '# Expected results', '# Where the maker says the result is',
    ])
    expect(text).toContain('give that list to maker_account: it answers with what the maker says about its result')
    expect(text).toContain('where an expected result and their words differ, their words hold')
  })

  it('adds what the user has said since, the notes, the material and the pictures', () => {
    const text = texts.reviewText(review({
      words: '- Request 2: No red.',
      user: '- 14:20: Too small.',
      notes: [{ file: 'notes/ink.md', text: 'Black ink.', audiences: ['judges'], teams: undefined }],
      material: 'Two old maps.',
      came: ['/run/plan/requests/0002/old.png'],
      pictures: { dir: '/run/reference', files: ['north.png', 'south.png'] },
    }))
    expect(text).toContain('- Request 2: No red.')
    expect(text).toContain('# What the user said after seeing the result\n\n- 14:20: Too small.')
    expect(text).toContain('# Notes\n\nBlack ink.')
    expect(text).toContain('# The material, as the maker\'s team has read it\n\nTwo old maps.')
    expect(text).toContain('Pictures that came with it:\n- `/run/plan/requests/0002/old.png`')
    expect(text).toContain('# The pictures\n\nThe pictures this work was given are in `/run/reference`:\n- north.png\n- south.png')
    expect(texts.reviewText(review({ pictures: { dir: '/run/reference', files: [] } }))).not.toContain('# The pictures')
  })

  it('shows what a piece belongs to, what that has to be when it is finished and who makes the rest', () => {
    const pieceOf = { task: 'Draw both maps.', finished: 'Two sheets.', others: [{ name: 'maps-01/south', task: 'The south.' }] }
    expect(texts.reviewText(review({ pieceOf }))).toContain([
      '# What it is a piece of', 'Draw both maps.', 'What the finished thing has to be: Two sheets.',
      'Made by others:\n- "maps-01/south": The south.', '# Expected results',
    ].join('\n\n'))
    expect(texts.reviewText(review({ pieceOf: { ...pieceOf, finished: undefined, others: [] } })))
      .toContain('# What it is a piece of\n\nDraw both maps.\n\n# Expected results')
  })

  it('points to what earlier judges kept, to be set beside the result', () => {
    const accepted = { dir: 'plan/results/pictures/maps/maps-01/1-reached', pictures: [{ file: 'north.png', shows: 'the north sheet' }] }
    const last = { dir: 'plan/results/pictures/maps/maps-02/1-open', pictures: [{ file: 'south.png', shows: 'the south sheet' }] }
    const both = texts.reviewText(review({ before: { accepted, last } }))
    expect(both).toContain(`in \`${accepted.dir}/\`:\n- north.png: the north sheet\nThe review before this one, not reached, in \`${last.dir}/\`:\n- south.png: the south sheet\n`)
    const onlyGood = texts.reviewText(review({ before: { accepted, last: undefined } }))
    expect(onlyGood)
      .toContain(`The last state of this part a judge accepted, as that judge saw it, in \`${accepted.dir}/\`:\n- north.png: the`)
    expect(onlyGood).not.toContain('The review before this one')
    const onlyOpen = texts.reviewText(review({ before: { accepted: undefined, last } }))
    expect(onlyOpen).toContain(`The review before this one, not reached, in \`${last.dir}/\`:\n- south.png: the`)
    expect(onlyOpen).not.toContain('The last state of this part')
    expect(texts.reviewText(review({ before: { accepted: undefined, last: undefined } }))).not.toContain('from before')
  })

  it('sends a judge into the whole that was put together with this version', () => {
    const text = texts.reviewText(review({ whole: joined() }))
    expect(text).toContain('The version handed over is `parts/maps/2/`, and it is in the whole in `parts/whole/4/`, which was put together for you. How a person opens it: read all.txt.')
    expect(text).toContain('What the command that puts the parts together printed:\njoined maps: two pages')
    expect(text).toContain('The version before is `parts/maps/1/`. Look at both, and say which of the two is nearer to what was asked for.')
    const bare = texts.reviewText(review({ whole: joined({ open: undefined, output: '', before: undefined }) }))
    expect(bare).not.toContain('How a person opens it')
    expect(bare).not.toContain('What the command that puts the parts together printed')
    expect(bare).not.toContain('The version before')
  })

  it('shows what the command printed with the parts that wait for this version', () => {
    const waiting = (...teams: string[]): string =>
      texts.reviewText(review({ whole: joined({ waiting: { teams, output: 'joined all' } }) }))
    expect(waiting('ink')).toContain([
      'The part of "ink" waits for this and has no accepted version yet, so it is not in this whole.',
      'Tried with it, the command printed:\njoined all',
    ].join(' '))
    expect(waiting('ink', 'paper')).toContain([
      'The parts of "ink", "paper" wait for this and have no accepted version yet, so they are not in this whole.',
      'Tried with them, the command printed:\njoined all',
    ].join(' '))
  })

  it('lists what the maker left out with why, in the order of the expected results', () => {
    const left = new Map([[3, 'The mill burned down.'], [1, 'The user stopped the work on it.']])
    const text = texts.reviewText(review({ expected: ['Streets.', 'Rivers.', 'Mills.'], left }))
    expect(text).toContain([
      '# Expected results\n\n1. Streets.\n2. Rivers.\n3. Mills.\n',
      'Left out by the maker, with why; this does not count against the result:',
      '1. The user stopped the work on it.',
      '3. The mill burned down.\n',
    ].join('\n'))
    expect(texts.reviewText(review())).not.toContain('Left out by the maker')
  })

  it('says when the version is in no whole, or in none that has it', () => {
    expect(texts.reviewText(review({ whole: joined({ joined: false, dir: undefined, output: undefined }) }))).toContain('There is no whole yet to see it in.\n\nJudge the result by itself')
    expect(texts.reviewText(review({ whole: joined({ joined: false, output: undefined }) }))).toContain('The whole in `parts/whole/4/` does not have it yet. How a person opens it: read all.txt.')
  })
})

describe('after a review', () => {
  it('the maker\'s side is shown to the judge with the review before', () => {
    const text = texts.makerAccountText({ account: 'Two maps.', check: [met('a', 'yes')], last: verdict([open('a', 'no')]) })
    expect(text).toContain('# What the maker handed over\n\nTwo maps.\n\n# The maker\'s own check\n\n1. a\n   Reached: yes\n\n# The review before this one\n\n1. a\n   NOT reached: no')
    expect(texts.makerAccountText({ account: 'Two maps.', check: [met('a', 'yes')], last: undefined })).not.toContain('# The review before this one')
  })

  it('a maker hears what is open, what to change and whether its version went in', () => {
    const plain = texts.openVerdictText(verdict([met('a', 'yes'), open('b', 'no')]), { version: undefined, worseThan: undefined }, undefined)
    expect(plain).toBe('A judge checked your hand-over: not reached yet.\n\n1. a\n   Reached: yes\n2. b\n   NOT reached: no\n\nWork on what is not reached, then hand over again.')
    const more = texts.openVerdictText(verdict([open('b', 'no')], { fixes: ['Write the names.'] }), { version: 4, worseThan: undefined }, 'Think of a team.')
    expect(more).toContain('What to change:\n- Write the names.')
    expect(more).toContain('It went in all the same, as version 4')
    expect(more.endsWith('\n\nThink of a team.')).toBe(true)
  })

  it('a maker that lost something good is shown the version that has it', () => {
    const text = texts.openVerdictText(verdict([met('a', 'yes')]), { version: undefined, worseThan: 'parts/maps/1' }, undefined)
    expect(text).toContain('it has what was asked for, and something good that was there before is lost')
    expect(text).toContain('It did not go in: the version before, `parts/maps/1/`, is nearer to what was asked for. Look at both, and bring back what got lost.')
    expect(text.endsWith('Then hand over again.')).toBe(true)
  })

  it('a maker of which nothing could be seen is asked to make it visible', () => {
    const text = texts.openVerdictText(verdict([unseen('a', 'an empty page')]), { version: undefined, worseThan: undefined }, undefined)
    expect(text).toContain('could not tell from there whether it has what was asked for')
    expect(text).toContain('Make sure that the result can be opened and seen where you say it is')
    const half = verdict([unseen('a', 'an empty page'), open('b', 'no')])
    expect(texts.openVerdictText(half, { version: undefined, worseThan: undefined }, undefined))
      .toMatch(/^A judge checked your hand-over: not reached yet\./)
  })

  it('whoever gave the task hears what was handed over and what is left to look at', () => {
    const text = texts.acceptedText('old', 'The old streets.', 'In work/maps/.', verdict([met('a', 'yes')]), 'plan/results/pictures/x/1-reached', ['lanes'])
    expect(text).toContain('"old" handed over, and a judge found every expected result reached.\n\nIts task:\nThe old streets.\n\nWhat it handed over:\nIn work/maps/.')
    expect(text).toContain('What the judge looked at:\nOpened it and read every page.\n\nWhat the judge kept of it, pictures or other files, is in `plan/results/pictures/x/1-reached/`.\n\n"lanes" uses this and was finished before it was there: look at the two together.')
    const open = texts.acceptedText('old', 'The old streets.', 'In work/maps/.', verdict([met('a', 'yes'), unseen('b', 'no whole')]), undefined, [])
    expect(open).toContain('a judge found nothing open. What could not be told from there is yours to look at when everything is together.')
    expect(open).not.toContain('What the judge kept of it')
  })

  it('a maker whose task changed while the judge looked hears both', () => {
    const text = texts.changedMeanwhileText(verdict([open('a', 'no')]), 5, ['b'])
    expect(text).toContain('the task has changed since. The result is in the whole as version 5.')
    expect(text).toContain('1. a\n   NOT reached: no\n\nThe expected results of your task are now:\n1. b')
    expect(texts.changedMeanwhileText(verdict([open('a', 'no')]), undefined, ['b'])).not.toContain('in the whole')
  })

  it('a maker without a report is asked to hand over again', () => {
    expect(texts.noReviewText('The judge ended.')).toBe('Your hand-over could not be reviewed: The judge ended. Nothing was decided about your work. Hand over again.')
  })
})

describe('what whoever gave out a piece is told', () => {
  it('when judges in a row leave the same expected result open', () => {
    const stuck = { name: 'old', times: 3, results: [{ number: 1, expected: 'a', found: ['x', 'y', 'z'] }], ways: 'Do something.', record: 'plan/results/maps-01/old.md' }
    expect(texts.stuckText(stuck)).toBe([
      '"old" has handed over 3 times, and each time a judge found the same expected result not reached:',
      '1. a', '   First: x', '   Then: y', '   Last: z',
      'It is still at work on it. Do something. The record is `plan/results/maps-01/old.md`.',
    ].join('\n'))
    expect(texts.stuckText({ ...stuck, results: [...stuck.results, { number: 2, expected: 'b', found: ['x'] }] })).toContain('the same expected results not reached')
  })

  it('names what it can do, with its own tool', () => {
    expect(texts.waysText('divide', 'manager')).toContain('call divide with a piece whose `replaces` names it')
    expect(texts.waysText('hire', 'worker')).toContain('call hire with `replaces` naming it')
  })

  it('when the conversation of a worker was shortened', () => {
    const long = { name: 'old', task: 'The old streets.', times: 1, missed: 0, record: 'r.md', ways: 'Do something.' }
    expect(texts.longWorkText(long)).toBe('"old" has worked for so long that its conversation was shortened to a summary. It has not handed over yet.\n\nIts task:\nThe old streets.\n\nLook at what is there. Its record is `r.md`. Do something.')
    expect(texts.longWorkText({ ...long, times: 2, missed: 1 })).toContain('shortened to a summary, 2 times by now. Its result was sent back once.')
    expect(texts.longWorkText({ ...long, missed: 4 })).toContain('Its result was sent back 4 times.')
  })

  it('when a piece comes back', () => {
    expect(texts.severalText({ name: 'old', several: ['lanes', 'squares'], account: 'Too much.', tool: 'divide' }))
      .toBe('"old" gave its task back: it is several pieces of work.\n\n- lanes\n- squares\n\nWhat it found and made:\nToo much.\n\nNobody works on it now. Give it out in pieces with divide.')
    const back = { name: 'old', cannot: 'The plans burned.', account: 'Half a map.', record: 'r.md', divide: undefined }
    expect(texts.cannotText(back)).toContain('it cannot be done as asked. What stands in the way:\nThe plans burned.\n\nWhat it found and made:\nHalf a map.')
    expect(texts.cannotText(back)).toContain('or say in your own hand-over that it is missing.')
    expect(texts.cannotText({ ...back, divide: 'divide' })).toContain('or name what it answers in `rest` of divide with why it is missing')
  })

  it('when an agent stopped, could not be started, or was stopped by the user', () => {
    const text = texts.stoppedText('maps-01/old', { wrote: 'I am tired.' }, 'divide')
    expect(text).toContain('"maps-01/old" stopped without handing over; its task is open.\n\nThe last thing it wrote:\nI am tired.')
    expect(text).toContain('give it out again with divide, and name "old" in `replaces`')
    expect(texts.stoppedText('old', { wrote: '' }, 'hire')).not.toContain('The last thing it wrote')
    expect(texts.stoppedText('old', { reason: 'Its model could not be asked: 402' }, 'hire')).toContain('its task is open.\n\nIts model could not be asked: 402.\n\nNobody works on it now.')
    expect(texts.notStartedText('old', 'no such preset', 'divide'))
      .toBe('"old" could not be started: no such preset. Nobody works on its task. Give it out again, or change how you gave it out, with divide.')
    expect(texts.stoppedByUserText('old', [])).toBe('The user stopped "old". Its task is not wanted any more, so nobody is to take it over.')
    expect(texts.stoppedByUserText('old', [1, 3])).toContain('counts as left out now: 1, 3.')
  })

  it('when a judge accepted the piece it was giving out again', () => {
    expect(texts.doneMeanwhileText({ done: 'old', instead: ['lanes', 'squares'] }))
      .toBe('A judge found every expected result of "old" reached meanwhile, so nobody was started in its place: "lanes", "squares" will not come.')
  })
})

describe('an agent that uses what another one makes', () => {
  it('is told when that is done, with what was handed over if anything was', () => {
    const done = '"old", whose result you use, is done. Put it in the place of what you worked with until now.'
    expect(texts.pieceReadyText({ name: 'old', account: 'Twelve streets.' })).toBe(`${done} What it handed over:\nTwelve streets.`)
    expect(texts.pieceReadyText({ name: 'old', account: undefined })).toBe(done)
  })
})

describe('the tools that give out work', () => {
  it('say who works on each piece, what it waits for and what comes next', () => {
    const pieces = [
      { name: 'old', team: true, waits: [], asked: undefined },
      { name: 'new', team: false, waits: ['old'], asked: undefined },
      { name: 'names', team: false, waits: ['old', 'new'], asked: undefined },
      { name: 'ink', team: false, waits: [], asked: { team: 'ink', request: 7 } },
    ]
    expect(texts.givenOutText({ pieces, enough: [], busy: true, handover: 'handover', runs: false })).toBe([
      'Given out:', '- "old": a team', '- "new": one worker, once "old" is accepted', '- "names": one worker, once "old" and "new" are accepted',
      '- "ink": asked of team "ink" as request 7', '',
      'Your turn ends here. You are called again when nothing you gave out is at work any more, or when a piece does not get on.',
    ].join('\n'))
    const enough = texts.givenOutText({ pieces: [], enough: ['old'], busy: false, handover: 'handover', runs: true })
    expect(enough).toContain('Finished as it is: "old".')
    expect(enough).toContain('hand it over with handover, or give out what is missing')
    expect(enough).not.toContain('A command you started')
    const busy = texts.givenOutText({ pieces: [], enough: ['old', 'new'], busy: true, handover: 'handover', runs: true })
    expect(busy).toContain('Finished as they are: "old", "new".')
    expect(busy).toContain('A command you started still runs. While it does, you keep a place that others may need')
  })

  it('answer a worker who works on the part it gave away', () => {
    expect(texts.hiredText({ name: 'lanes', team: false, replaced: undefined })).toContain('"lanes", one worker, works on it.')
    expect(texts.hiredText({ name: 'lanes', team: true, replaced: 'paths' })).toContain('"lanes", a team, works on it in place of "paths".')
  })

  it('list what is wrong with a call', () => {
    expect(texts.divisionProblemsText(['a', 'b'])).toBe('Nothing was given out:\n- a\n- b\nMend this and call again.')
    expect(texts.takeOnProblemsText(['a'])).toBe('Nothing was taken on:\n- a')
    expect(texts.notATeamText('all')).toContain('"all" would be one worker for all of it')
    expect(texts.madeAloneText('divide')).toContain('give out what you find with divide')
    expect(texts.eachToOneText('hire')).toContain('Give each of these pieces to an agent of its own with hire')
  })
})

describe('the plan', () => {
  it('comes back to a planner with what ended, what is stuck and the user\'s words', () => {
    const text = texts.replanText('Write me a guide.', 'plan', [
      { team: 'maps', reached: 2, goals: 2, stopped: undefined },
      { team: 'ink', reached: 0, goals: 1, stopped: 'its manager stopped' },
    ], 'submit_plan', [{ team: 'book', goal: 1, times: 3, expected: 'It has a cover', found: 'None.' }], { teams: '- "maps": two maps', requests: '- Request 1: No red.' })
    expect(text).toContain('# What the user has asked for since\n\nEach of these has or had a manager of its own.\n\n- Request 1: No red.')
    expect(text).toContain('# The things and who is at work on them\n\n- "maps": two maps')
    expect(text.startsWith('# What was asked for, word for word\n\nWrite me a guide.')).toBe(true)
    expect(text).toContain([
      '- Team "maps" reached all 2 of its goals.',
      '- Team "ink" reached 0 of its 1 goals and then stopped: its manager stopped',
      '- Team "book"\'s goal 01 was handed over 3 times and a judge found the same expected result not reached each time: It has a cover. Last finding: None. Its manager is still at work.',
    ].join('\n'))
    expect(text).toContain('Then call submit_plan.')
  })

  it('comes back without a list of things or of requests when there is none', () => {
    const text = texts.replanText('Write me a guide.', 'plan', [], 'submit_plan', [], { teams: undefined, requests: undefined })
    const headings = [...text.matchAll(/^# .*$/gm)].map(([heading]) => heading)
    expect(headings).toEqual(['# What was asked for, word for word', '# Where the plan stands'])
  })

  it('comes back while a request is worked on, and names who is at work on it', { timeout: TIME }, async () => {
    const { run, cast, index, over } = await started()
    const seen = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield* workUntilOpen(seen)
      yield* handing('The harbour.')
    })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-1').length > 1, 'the harbour is being drawn')
    index.open()
    const asked = (): string => run.told('planner: goal lists ended').find(text => text.includes('- Request 1, ')) ?? ''
    await until(() => asked().length > 0, 'a planner is asked')
    seen.open()
    await over
    expect(asked()).toMatch(/- Request 1, .*, being worked on, about "harbour": 1\.1 “Draw the harbour\.” — A map of the harbour\.\n/)
    expect(asked()).toMatch(/- "harbour": A map of the harbour\. .*, no version yet\. request-1 is at work: Draw the harbour\.\n/)
  })

  it('is refused with every problem and its file', () => {
    expect(texts.planProblemsText('plan', ['WHOLE.md: no owner'])).toContain('- WHOLE.md: no owner\nMend these files and submit again.')
    expect(texts.notContinuableText('plan', ['WHOLE.md: no owner'])).toBe('The plan in `plan/` cannot be continued:\n- plan/WHOLE.md: no owner')
    expect(texts.rootUnreadText('lead', { handover: 'handover', post: 'post' })).toContain('"lead" wrote the plan and reads no messages')
  })
})

describe('requests', () => {
  it('say who asks, and what the manager does first', () => {
    const at = '22 December 14:02'
    expect(texts.requestFromText({ number: 3, at, by: undefined, user: true, team: true })).toBe(`Request 3. The user wrote this at ${at}, and asked for a team for it. The words are theirs.`)
    expect(texts.requestFromText({ number: 3, at, by: undefined, user: true, team: false })).toBe(`Request 3. The user wrote this at ${at}. The words are theirs.`)
    expect(texts.requestFromText({ number: 3, at, by: 'maps-01', user: false, team: false })).toContain('"maps-01" asked for this')
    expect(texts.requestFromText({ number: 3, at, by: undefined, user: false, team: false })).toContain('when another team\'s work went in')
    expect(texts.lookFirstText('take_on')).toContain('Say with take_on what these words are about')
  })

  it('ask their manager once more what they are about, and what to do when that is nothing here', () => {
    expect(texts.nudgeTakeOnText('take_on')).toBe([
      'Your request is still open: say with take_on what the words are about.',
      'When nothing here can be what they are about, say that in `answer`.',
    ].join(' '))
  })

  it('give their manager what is known about the thing once it is named', () => {
    const known = brief({ team: 'The maps.', whole: whole() })
    const old = texts.takenOnText(known, { team: 'maps', isNew: false, divide: 'divide' }, 'parts')
    expect(old).toContain('You work for team "maps" now, as the manager of this request.\n\n# Your team\n\nThe maps.\n\n# The whole and the parts')
    expect(old.endsWith('then give out the work with divide.')).toBe(true)
    expect(texts.takenOnText(known, { team: 'tide', isNew: true, divide: 'divide' }, 'parts')).toContain('Team "tide" is new, and you are its manager.')
  })

  it('go to somebody at work with the words and what they add to the task', () => {
    const request = { number: 3, text: ' No red. ', by: undefined, user: true, pictures: [] }
    expect(texts.alongText(request, ['No red.'], 4)).toBe([
      'The user asks for this too (request 3), and you have the thing in hand, so it belongs to your task from now on:', 'No red.',
      'Your task has these expected results more:\n4. No red.',
    ].join('\n\n'))
    expect(texts.alongText({ ...request, user: false }, [], 1)).toMatch(/^This has come up too .*\n\nNo red\.$/)
    expect(texts.alongText({ ...request, user: false, by: 'ink-01' }, [], 1)).toContain('"ink-01" asks for this too')
    expect(texts.alongText({ ...request, text: ' ', pictures: ['requests/0003/red.png'] }, [], 1))
      .toContain('to your task from now on:\n\nPictures that came with it:\n- `requests/0003/red.png`')
    expect(texts.givenAlongText('maps-01')).toContain('"maps-01" has the words now')
  })

  it('tell everybody else what the user has said since', () => {
    expect(texts.typedText('No red.', 'Request 3 is taken up.')).toContain('the user wrote:\n\nNo red.\n\nThis has been dealt with already: Request 3 is taken up.')
    expect(texts.furtherText({ number: 3, text: 'No red.', pictures: [] })).toMatch(/\(request 3\).*\n\nNo red\.$/)
    expect(texts.furtherText({ number: 3, text: 'Like this.', pictures: ['requests/0003/red.png'] })).toContain('requests/0003/red.png')
    expect(texts.alsoAskedText({ number: 3, text: ' No red. ', pictures: [] })).toMatch(/\(request 3\)\. Somebody else does it, and your task stays as it is:\n\nNo red\.$/)
    expect(texts.alsoAskedText({ number: 3, text: ' ', pictures: ['requests/0003/red.png'] }))
      .toContain('your task stays as it is:\n\nPictures that came with it:\n- `requests/0003/red.png`')
    expect(texts.holdsText({ number: 3, sentences: ['No red.', 'No green.'], file: 'CONTEXT.md' })).toContain('- No red.\n- No green.\n\nIt holds for what you are making too, wherever it applies. It is kept in `CONTEXT.md`.')
    expect(texts.holdsText({ number: undefined, sentences: ['No red.'], file: 'CONTEXT.md' })).toMatch(/^This holds for all work from now on:\n- No red\./)
    const by = { number: 3, text: ' No red. ' }
    expect(texts.replacedText({ gone: 'All red.', by, expected: ['No red.'] })).toBe([
      'This no longer holds, because the user has said something newer: All red.', 'The newer words (request 3):\nNo red.', 'The expected results of your task are now:\n1. No red.',
    ].join('\n\n'))
    expect(texts.replacedText({ gone: 'All red.', by, expected: [] })).not.toContain('expected results')
  })

  it('tell whoever they concerned that they hold no longer', () => {
    const gone = { number: 3, text: 'No red', reason: 'the user stopped it', expected: ['Names.', 'Streets.'] }
    expect(texts.notWantedText(gone)).toBe([
      'Request 3 does not belong to your task any more (the user stopped it): No red.',
      'The expected results of your task are now:\n1. Names.\n2. Streets.',
    ].join('\n\n'))
    expect(texts.ruleGoneText({ gone: 'All red.', by: { number: 4, text: ' No red. ' } })).toBe([
      'This no longer holds for all work, because the user has said something newer: All red.', 'The newer words (request 4):\nNo red.',
    ].join('\n\n'))
  })

  it('tell whoever asked for something what became of it', () => {
    const got = { number: 3, text: 'A blue ink', account: 'It is in work/ink/.' }
    expect(texts.gotText({ ...got, dir: 'parts/ink/current' })).toBe('What you asked for is there (request 3: A blue ink.) It is in `parts/ink/current/`. Its maker says:\n\nIt is in work/ink/.')
    expect(texts.gotText({ ...got, dir: undefined })).toBe('What you asked for is there (request 3: A blue ink.) Its maker says:\n\nIt is in work/ink/.')
    expect(texts.notComingText({ number: 3, text: 'A blue ink.', reason: 'there is no blue', divide: undefined }))
      .toContain('(request 3: A blue ink.) The reason: there is no blue. Go on without it, and say when you hand over what is missing')
    expect(texts.notComingText({ number: 3, text: 'A blue ink.', reason: 'there is no blue', divide: 'divide' })).toContain('goes into `rest` of divide, with this reason.')
    expect(texts.answeredText({ number: 3, text: 'A blue ink', answer: 'There is one.' }))
      .toBe('What you asked for was looked into (request 3: A blue ink.) The answer:\n\nThere is one.\n\nNothing more comes of it: go on from this.')
  })

  it('tell whoever has the work of an agent that is done what has come for it since', () => {
    const late = { by: 'maps-01/old', number: 3, text: 'A blue ink', account: 'It is in work/ink/.', dir: undefined, isBefore: false }
    expect(texts.lateText(late)).toContain('"maps-01/old" asked for something and was done before it was there')
    expect(texts.lateText({ ...late, isBefore: true })).toContain('"maps-01/old", who had this work before you, asked for something (request 3: A blue ink.)')
    expect(texts.lateText(late)).toContain('It is there now. Its maker says:\n\nIt is in work/ink/.')
    expect(texts.lateText({ ...late, dir: 'parts/ink/current' })).toContain('It is there now, in `parts/ink/current/`.')
    expect(texts.lateResult(late)).toBe('What request 3 made is used in the place of what stood in for it, and nothing else was lost by that')
  })
})

describe('a new version of a part inside another part', () => {
  const made = { team: 'maps/harbour', outer: 'maps', dir: 'parts/maps/harbour/2', account: 'The harbour.\nWith its quays.\n' }

  it('is the task of the team around it, with one expected result', () => {
    const text = texts.broughtText({ ...made, from: 'parts/maps/1' })
    expect(text).toContain('Its maker says: The harbour. With its quays. Its folder began as a copy of `parts/maps/1/`')
    expect(texts.broughtResult(made)).toMatch(/^The part of team "maps" shows what team "maps\/harbour" made/)
    expect(texts.broughtText({ ...made, from: undefined })).not.toContain('Its folder began')
  })

  it('takes the place of an earlier one, or is taken in by somebody else', () => {
    expect(texts.newerInsideText(made)).toContain('Take this version in, not the one before.')
    expect(texts.insideText(made)).toContain('It is taken into the part of team "maps" as a task of its own, by somebody else.')
  })
})

describe('an agent whose conversation was shortened', () => {
  it('is given the words it works from again', () => {
    const words = { asked: 'Write me a guide.', askedPictures: [], given: undefined, since: undefined, task: 'Draw the maps.', pictures: [], expected: ['Names.'], shares: false }
    const text = texts.wordsAgainText({ ...words, since: '- Request 2: No red.' })
    expect(text).toContain('# What the user asked for, word for word\n\nWrite me a guide.\n\n# What the user has asked for since')
    expect(text.endsWith('# Your task\n\nDraw the maps.\n\n# Expected results\n\n1. Names.')).toBe(true)
    expect(texts.wordsAgainText(words)).not.toContain('asked for since')
  })

  it('is told of every picture again, and that others make a part of what is expected', () => {
    const text = texts.wordsAgainText({
      asked: 'Write me a guide.', askedPictures: ['plan/results/task/quay.png'], given: { dir: '/run/reference', files: ['north.png'] },
      since: undefined, task: 'Draw the maps.', pictures: ['plan/requests/0002/old.png'], expected: ['Names.'], shares: true,
    })
    for (const path of ['plan/results/task/quay.png', '`/run/reference`', 'plan/requests/0002/old.png']) expect(text).toContain(path)
    expect(text.endsWith('1. Names.')).toBe(false)
  })
})

describe('an agent that waits while nobody is at work', () => {
  const still = { awaits: [], pieces: [], page: 'plan/PAGE.md', give: 'divide', handover: 'handover' }

  it('hears what it still waits for and what it can do about it', () => {
    const text = texts.stoodStillText({ ...still, awaits: ['request 3', 'post 4'], pieces: ['roof'] })
    expect(text).toContain('what you wait for will not come by itself. Where everything stands is in `plan/PAGE.md`.')
    expect(text).toContain('You still wait for request 3 and post 4. Go on without it')
    expect(text).toContain('"roof" has not started, because what it waits for is not there: change that with divide.')
    expect(texts.stoodStillText({ ...still, pieces: ['roof', 'door'] })).toContain('"roof" and "door" have not started, because what they wait for is not there')
    expect(texts.stoodStillText(still)).toContain('Go on with your task, or hand over with handover what is there')
  })
})

describe('posts', () => {
  const post = { number: 5, by: 'maps-01', about: 'ink', text: 'Is there blue?' }

  it('are answered with who has them and when the answer comes', () => {
    const posted = { number: 5, to: undefined, request: undefined, team: undefined }
    expect(texts.postedText({ ...posted, wants: 'nothing' })).toBe('Post 5 is kept.')
    expect(texts.postedText({ ...posted, wants: 'nothing', to: 'ink-01', team: 'ink' })).toBe('Post 5 is with "ink-01". Whoever starts work on "ink" from now on is given it.')
    expect(texts.postedText({ ...posted, wants: 'answer' })).toContain('Post 5: somebody looks it up.')
    expect(texts.postedText({ ...posted, wants: 'answer', to: 'ink-01' })).toContain('"ink-01", who is at work on that, has your question.')
    expect(texts.postedText({ ...posted, wants: 'thing' })).toContain('Post 5 is request 5.')
    expect(texts.postedText({ ...posted, wants: 'thing', to: 'ink', request: 6 })).toContain('Post 5 is request 6, about "ink".')
    expect(texts.postedText({ ...posted, wants: 'user' })).toContain('Post 5 is at the top of what the user reads.')
  })

  it('reach whoever is at work, and their answers whoever asked', () => {
    expect(texts.questionText(post, 'post')).toContain('"maps-01" asks (post 5, about "ink"):\n\nIs there blue?\n\nIf you know it, answer with post, `answers: 5` and `wants: "nothing"`')
    expect(texts.findingText({ ...post, about: undefined })).toContain('(post 5):\n\nIs there blue?')
    expect(texts.answerText({ ...post, text: 'Is there\nblue?\n' }, { ...post, number: 6, by: 'ink-01', text: 'Yes.' }))
      .toBe('"ink-01" answers your post 5, about "ink" (Is there blue?):\n\nYes.')
    expect(texts.answerText(post, { ...post, number: 6, by: 'the user', text: 'Yes.' })).toMatch(/^The user answers your post 5/)
  })

  it('are answered by the user for whoever has the work of the one that asked', () => {
    const asked = { ...post, about: undefined, text: 'Is there blue?\nOr green?\n' }
    expect(texts.answerForBeforeText(asked, 'Only green.'))
      .toBe('The user answers what "maps-01", who had this work before you, asked in post 5 (Is there blue? Or green?):\n\nOnly green.')
  })

  it('are looked up by a fresh agent that is told where to look', () => {
    const text = texts.answerPromptText({ post, project: 'A guide.', planDir: 'plan', partsDir: 'parts', list: 'plan/posts/LIST.md' })
    expect(text).toContain('"maps-01", who is at work, asks (post 5, about "ink"):\n\nIs there blue?')
    for (const place of ['`parts/`', '`plan/`', '`plan/posts/LIST.md`']) expect(text).toContain(place)
    expect(text).toContain('If two places disagree, give both. If it is not there, say that.')
  })
})

describe('every text', () => {
  it('names no job and no price', () => {
    const all = Object.values(texts).filter(value => typeof value === 'string').join('\n')
    const made = [
      all, texts.joinRules('parts'), texts.wholePlanText('parts'), texts.lookFirstText('take_on'), texts.waysText('divide', 'manager'), texts.waysText('hire', 'worker'),
      texts.briefText(brief({ asked: 'x', project: 'x', task: 'x', expected: ['x'], whole: whole({ join: 'x' }) }), 'parts'),
      texts.reviewText(review({ asked: 'x', project: 'x', task: 'x', expected: ['x'], whole: joined() })),
      texts.hintText(3, { divide: 'divide', handover: 'handover' }), texts.nudgeText('handover'), texts.replanText('x', 'plan', [], 'submit_plan', [], { teams: 'x', requests: 'x' }),
      texts.stoodStillText({ awaits: ['request 1'], pieces: ['x'], page: 'plan/PAGE.md', give: 'divide', handover: 'handover' }), texts.madeAloneText('divide'), texts.eachToOneText('hire'),
    ].join('\n')
    expect(made).not.toMatch(/\b(game|town|city|building|scene|player|proof|theorem|code|website)s?\b/i)
    expect(made).not.toMatch(/\b(cost|cheap|expensive|money|budget|price|token)s?\b|\$\d/i)
  })
})
