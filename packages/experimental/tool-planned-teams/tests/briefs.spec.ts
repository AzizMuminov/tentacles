import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { CUT_NOTICE } from '../src/texts.ts'
import {
  call, colony, coverOf, gate, goal, handing, handingOnto, handOver, judge, PLAN, planner, started, takeDown, TASK, TIME, until,
  workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

/** Wait until the page says of the one request of the user that it is done. */
async function untilDone(run: Colony): Promise<void> {
  await until(async () => (await run.read('plan/PAGE.md')).includes('- Done'), 'the request is done')
}

/** What a manager gives out: a piece with the numbers it answers and what is inside it. */
const piece = (name: string, answers: readonly number[], ...inside: readonly string[]) => ({ name, what: `The ${name}.`, answers, inside })

/** A manager that gives its task out in pieces, and hands over what comes of them. */
const dividing = (account: string, ...pieces: readonly object[]): Part => async function* () {
  yield call('divide', { found: 'Nothing.', finished: account, joins: 'side by side', pieces })
  yield* handing(account)
}

describe('what makers and judges start with', { timeout: TIME }, () => {
  it('has the words of the user whole, their picture and what the team wrote about its material, on every level', async () => {
    const words = [
      'Draw the harbour as it is today.', '',
      '- The quay is 212 m long ("not 200").', '- Both cranes stand at its north end; the small one is rusty.', '',
      'Leave the ships out, I do not want them.',
    ].join('\n')
    const material = 'The plan of 1890 shows the old quay. The photograph shows both cranes from the north.'
    const { run, cast, index, over } = await started({ limits: { materialChars: 60 } })
    await run.write({ 'messages/harbour.png': 'a picture of the harbour', 'plan/teams/maps/MATERIAL.md': `\n${material}\n` })
    cast.play('request-1', async function* (first, tools) {
      yield call('take_on', { thing: 'maps', understood: 'The harbour of today.' })
      const pieces = [piece('quay', [1, 2, 4], 'the quay'), piece('cranes', [3], 'the big one', 'the small one')]
      yield* dividing('The harbour.', ...pieces)(first, tools)
    })
    cast.play('request-1/cranes', dividing('Both cranes.', piece('big', [1], 'the jib', 'the cabin'), piece('small', [1], 'the small one')))
    cast.play('request-1/cranes/big', dividing('The big crane.', piece('jib', [1], 'the jib'), piece('cabin', [1], 'the cabin')))
    cast.play(/^request-1\//, handOver('A part of it.'))
    expect(await run.drop({ text: `/new-team ${words}`, pictures: ['harbour.png'] })).toBe('Request 1 is taken up.')
    await untilDone(run)
    index.open()
    await over
    const asked = `${words.replaceAll(/^(?=.)/gm, '  ')}\n  Came with it: \`plan/requests/0001/harbour.png\`\n`
    const cut = `${material.slice(0, 60 - CUT_NOTICE.length)}${CUT_NOTICE}`
    for (const [below, ...finished] of [
      [''], ['/quay', 'The harbour.'], ['/cranes', 'The harbour.'], ['/cranes/small', 'Both cranes.'], ['/cranes/big', 'Both cranes.'],
      ['/cranes/big/jib', 'The big crane.'], ['/cranes/big/cabin', 'The big crane.'],
    ]) {
      const maker = `request-1${below}`
      const [first = '', ...later] = run.told(maker)
      const [made, judged] = [[first, ...later].join('\n'), run.told(`judge: ${maker}`)[0]]
      expect(made).toContain(asked)
      expect(judged).toContain(asked)
      expect(made).toContain(`# The material, as your team has read it\n\n${cut}\n`)
      expect(judged).toContain(`# The material, as the maker's team has read it\n\n${cut}\n`)
      // The picture is named with the words it came with, and of the finished thing only what the maker's own giver said.
      expect(first.match(/harbour\.png/g)).toHaveLength(1)
      expect(first.match(/(?<=What it has to be when it is finished: ).*/g) ?? []).toEqual(finished)
      expect(first).not.toContain('# What your team is told about the material')
    }
    // Only the manager of a goal of the plan writes about the material.
    expect(run.told('index-01')[0]).toContain('Write into `plan/teams/index/MATERIAL.md` what they show for your team\'s work')
    // It gave its work out, so nothing asks it once more for the team that was wanted.
    expect(run.told('request-1').join('\n')).not.toContain('nobody but you has worked on this')
  })

  it('says of each thing a piece uses whether it is there, and a message says when the rest is', async () => {
    const { run, cast, index, over } = await started()
    const told = gate()
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'harbour', understood: 'A map of the harbour.' })
      yield call('divide', {
        found: 'Nothing.', finished: 'A map of the harbour.', joins: 'the quay is drawn into the sea',
        pieces: [piece('sea', [1], 'the sea'), { ...piece('quay', [1], 'the quay'), uses: ['sea', 'maps', 'index'], waits: ['sea'] }],
      })
      yield* handingOnto('The harbour.')
    })
    cast.play('request-1/sea', handOver('The sea is 4 m deep.'))
    cast.play('request-1/quay', async function* (first) {
      expect(first).toContain([
        '# What you use from others', '',
        '- "request-1/sea": ready. The sea is 4 m deep.',
        '- "maps": ready. Version 1 in `parts/maps/current/`. Both maps.',
        '- "index": not ready yet. You get a message when it is. Until then go on with something that stands in its place.',
      ].join('\n'))
      index.open()
      yield* workUntilOpen(told)
      yield* handing('The quay.')
    })
    await run.line('Draw the harbour.')
    await until(() => run.told('request-1/quay').slice(1).join('\n').includes('`parts/index/current/`'), 'the quay hears of the index')
    told.open()
    await over
    expect(await run.read('plan/PAGE.md')).toContain('- Done')
  })

  it('has the notes for whoever reads it, and the whole that a planner has added since its giver began', async () => {
    const run = await colony()
    const maps = { 'plan/teams/maps/goals/01-maps.md': `---\nneeds: [names/01]\n---\n${PLAN['plan/teams/maps/goals/01-maps.md']}` }
    await run.write({
      ...maps,
      'plan/PROJECT.md': PLAN['plan/PROJECT.md'],
      'plan/notes/pencil.md': '---\nfor: workers\n---\nDraw with a pencil.\n',
      'plan/teams/maps/TEAM.md': 'The maps.\n',
      'plan/teams/names/TEAM.md': 'The names.\n',
      'plan/teams/names/goals/01-names.md': goal('The names.', 'Every street has its name.'),
    })
    const added = gate()
    run.cast.play('planner', planner)
    run.cast.play('names-01', handOver('The names.'))
    run.cast.play('maps-01', async function* (first, tools) {
      expect(first).not.toContain('# The whole and the parts')
      expect(first).not.toContain('# Notes')
      yield* workUntilOpen(added)
      yield* dividing('Both maps.', piece('streets', [1], 'the streets'), piece('rivers', [2], 'the rivers'))(first, tools)
    })
    run.cast.play(/^maps-01\//, handOver('A map.'))
    run.cast.play(/^planner: goal lists ended$/, async function* () {
      if (run.has('plan/WHOLE.md')) return
      await run.write({ ...PLAN, ...maps, 'plan/teams/names/TEAM.md': '---\npart: work/names\n---\nThe names.\n' })
      yield call('submit_plan')
    })
    run.cast.play('book-01', async function* (first, tools) {
      expect(first).toContain([
        'Parts your team uses:',
        '- "maps": no accepted version yet. Its team works on: The maps.',
        '- "names": no accepted version yet.', '',
      ].join('\n'))
      added.open()
      await until(() => run.told('maps-01/streets').length > 0 && run.told('maps-01/rivers').length > 0, 'the maps are given out')
      yield* coverOf(run)(first, tools)
    })
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    // What its team uses is for the manager: a piece names what it uses itself.
    const whole = '# The whole and the parts\n\nA handbook.\n\nThe whole has no accepted version yet. How it is opened: cat all.txt.\n\n# What'
    const both = `# Notes\n\nDraw with a pencil.\n\n${whole}`
    for (const who of ['maps-01/streets', 'maps-01/rivers']) expect(run.told(who)[0]).toContain(both)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('leaves out the pictures of an earlier review once their folder is gone', async () => {
    const kept = 'plan/results/pictures/maps/request-1/1-open'
    const { run, cast, index, over } = await started({ judgePictures: { keep: 2 } })
    await run.write({ 'shot.png': 'a picture of the rivers' })
    cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'Blue rivers.' })
      yield* handing('Blue rivers.')
      expect(await run.read(`${kept}/shot.png`)).toBe('a picture of the rivers')
      await rm(join(run.folder, kept), { recursive: true })
      yield* handing('Blue rivers, all of them.')
    })
    cast.play('judge: request-1', async function* () {
      yield call('maker_account', { found: ['one river is black'] })
      yield call('structured_output', {
        results: [{ found: 'One river is black.', stands: 'not met' }], nearer: false, fixes: ['Draw it in blue.'], evidence: 'I looked.',
        pictures: [{ path: 'shot.png', shows: 'the rivers' }],
      })
    })
    await run.line('Draw the rivers in blue.')
    await untilDone(run)
    index.open()
    await over
    expect(run.told('judge: request-1').join('\n')).not.toContain(kept)
  })
})
