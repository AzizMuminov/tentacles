import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { isFor, runCheck } from '../src/checks.ts'
import { createFiles, parseSaid, readTeams, userText } from '../src/files.ts'
import { nameFrom, partsMeant } from '../src/names.ts'
import { readOrder, watchOutside } from '../src/outside.ts'
import type { Order } from '../src/outside.ts'
import { createPlaces, createTurns } from '../src/places.ts'
import { readAnswer } from '../src/question.ts'
import { canGo } from '../src/state.ts'
import type { Part, TeamFile } from '../src/state.ts'
import { plainShell, until } from './colony-fixture.ts'

const folders: string[] = []
const folder = async (): Promise<string> => {
  const made = await mkdtemp(join(tmpdir(), 'pieces-'))
  folders.push(made)
  return made
}
afterEach(async () => { for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true }) })

const part = (name: string): Part => ({ name, finished: '', kind: 'file' })

describe('the name of a team', () => {
  it('is the short name before the colon, plain, free and no other agent\'s', () => {
    expect(nameFrom('Stone house on the corner: two floors.', new Set())).toBe('stone-house-corner')
    expect(nameFrom('Build the Façade: red.', new Set(['facade']))).toBe('facade-2')
    expect(nameFrom('Lead: a pipe.', new Set())).toBe('lead-2')
    expect(nameFrom('2nd street', new Set())).toBe('no-2nd-street')
    expect(nameFrom('屋根', new Set())).toBe('team')
  })

  it('finds the parts of the hirer\'s goal that are meant', () => {
    const parts = [part('Roof'), part('Roof tiles'), part('Front porch'), part('Windows')]
    expect(partsMeant('Roof tiles: slate.', parts, 'house')).toEqual(['Roof tiles'])
    expect(partsMeant('Build the front porch, with three steps', parts, 'house')).toEqual(['Front porch'])
    expect(partsMeant('Roof and windows: both.', parts, 'house')).toEqual(['Roof'])
    expect(partsMeant('All windows and the front porch: white.', parts, 'house')).toEqual(['Front porch', 'Windows'])
    expect(partsMeant('Garden: green.', parts, 'house')).toEqual([])
    const stone = [part('Materials'), part('Stone, pale'), part('Window glass'), part('Roof')]
    expect(partsMeant('Materials [Stone, pale; Window glass]: all of them.', stone, 'house')).toEqual(['Materials', 'Stone, pale', 'Window glass'])
    expect(partsMeant('Materials (stone, pale; window glass): all of them.', stone, 'house')).toEqual(['Materials', 'Stone, pale', 'Window glass'])
    expect(partsMeant('Materials (without the roof): all of them.', stone, 'house')).toEqual(['Materials'])
    const ground = [part('Mid-ground blocks'), part('Foreground blocks')]
    expect(partsMeant('midground: Mid-ground blocks one to nine.', ground, 'skyline')).toEqual(['Mid-ground blocks'])
    expect(partsMeant('blocks: all.', ground, 'skyline')).toEqual(['Mid-ground blocks', 'Foreground blocks'])
  })

  it('knows a part by the short name it gives itself, and by quotes and brackets in the title', () => {
    const finishes = [part('Material: tan siding ("Siding_Tan")'), part('Material: moist soil/mulch (Soil_Mulch)'), part('Conifers (near)'), part('Lawn / terrain')]
    const inFinishes = (goal: string): string[] => partsMeant(goal, finishes, 'materials')
    expect(inFinishes('Folder "Materials: outside" [Siding_Tan, Soil_Mulch]: one module.')).toEqual([finishes[0]?.name, finishes[1]?.name])
    expect(inFinishes('File "Material: tan siding (Siding_Tan)": one module.')).toEqual([finishes[0]?.name])
    expect(inFinishes('scripts/ground.py [lawn/terrain, Soil_Mulch] (a file): one module.')).toEqual([finishes[1]?.name, finishes[3]?.name])
    // A word that only says more is no short name, and what stands behind the title does not count.
    expect(inFinishes('scripts/fence.py (near): one module.')).toEqual([])
    expect(inFinishes('Fence: stands on "Soil_Mulch" and [lawn/terrain].')).toEqual([])
  })

  it('finds the part a goal is about that is put in other words or begins with the hirer\'s own name', () => {
    const row = [part('White neighbour house behind the main house'), part('White picket fence at the neighbour house'), part('Row of houses across the street')]
    const inRow = (goal: string): string[] => partsMeant(goal, row, 'back-houses')
    expect(inRow('back-houses-fence: The white picket fence beside the neighbour house, from scratch.')).toEqual([row[1]?.name])
    expect(inRow('back-houses-neighbour: The complete white neighbour house behind the main house.')).toEqual([row[0]?.name])
    expect(inRow('back-houses-across: The row of five houses across the street.')).toEqual([row[2]?.name])
    expect(inRow('back-houses: Everything green around them.')).toEqual([])
    const leaves = [part('Leaf kit'), part('Density map & scatter'), part('Wind')]
    expect(partsMeant('leaf-carpet: The density-map scatter system of the leaf carpet.', leaves, 'leaf-carpet')).toEqual(['Density map & scatter'])
    expect(partsMeant('leaf-carpet: What the wind does.', leaves, 'leaf-carpet')).toEqual(['Wind'])
    expect(partsMeant('leaf-meshes: Eight of them.', [part('Eight-leaf mesh kit'), part('Leaf material')], 'leaf-carpet-3')).toEqual(['Eight-leaf mesh kit'])
  })
})

describe('the answer to what a goal is made of', () => {
  it('is several things only with two different parts', () => {
    const answer = (names: string[], one = false): unknown => ({ is_file: one, parts: names.map(part), together: 'They fit.' })
    expect(readAnswer(answer(['Roof', ' roof ', 'Walls']))).toEqual({ parts: [part('Roof'), part('Walls')], together: 'They fit.' })
    expect(readAnswer(answer(['Roof', 'Walls'], true))).toEqual({ parts: [], together: '' })
    // One name for all of a kind says that there are several things and leaves out which.
    for (const value of [answer(['Roof', 'roof']), answer(['Each house']), answer([])]) expect(readAnswer(value)).toBeUndefined()
    expect(readAnswer(undefined)).toBeUndefined()
  })
})

describe('a check', () => {
  it('is for the teams its pattern names', () => {
    const teams = ['town', 'town/houses', 'town/houses/stone', 'park']
    const fits = (pattern: string): string[] => teams.filter(team => isFor(pattern, team))
    expect(fits('**')).toEqual(teams)
    expect(fits('*')).toEqual(['town', 'park'])
    expect(fits('town/**')).toEqual(['town', 'town/houses', 'town/houses/stone'])
    expect(fits('**/houses/*')).toEqual(['town/houses/stone'])
  })

  it('lets through with 0, refuses with 10, and has failed itself with anything else', async () => {
    const workdir = await folder()
    const run = (command: string) => runCheck(plainShell, { name: 'size', command, teams: '**' }, { team: 'town', result: '/made', workdir, timeoutMs: 1000, outputChars: 200, signal: new AbortController().signal })
    expect(await run('echo "$TEAM $RESULT"')).toEqual({ kind: 'passed', found: 'town /made' })
    expect(await run('exit 10')).toEqual({ kind: 'refused', found: 'It says nothing about why.' })
    expect(await run('echo oops >&2; exit 1')).toEqual({ kind: 'broken', found: 'It ended with code 1 after 1 second.\noops' })
  })
})

describe('the states of a team', () => {
  it('follow each other only as they may', () => {
    expect([canGo('planning', 'working'), canGo('judging', 'planning'), canGo('done', 'planning')]).toEqual([true, true, true])
    expect([canGo('planning', 'done'), canGo('working', 'done'), canGo('done', 'judging')]).toEqual([false, false, false])
  })
})

describe('the colony\'s files', () => {
  const file = (team: string, goal: string): TeamFile => ({
    team, goal, state: 'working', stateGoal: '', parts: [], waitsFor: [], checks: [], paused: false,
    role: 'worker', hiredBy: 'planner', makes: [], folder: `work/${team}`, order: [1], changed: '2026-01-01T00:00:00.000Z',
  })

  it('hold what was written last, are never half written, and are read back whole', async () => {
    const dir = await folder()
    const files = createFiles(dir, (path, error) => { throw new Error(path, { cause: error }) })
    for (let times = 0; times < 50; times += 1) files.team(file('town', `goal ${times}`))
    files.team(file('town/houses', 'forty'))
    await files.written()
    expect((await readTeams(dir)).map(({ team, goal }) => [team, goal]).sort()).toEqual([['town', 'goal 49'], ['town/houses', 'forty']])
  })

  it('say which file cannot be read and why', async () => {
    const dir = await folder()
    const files = createFiles(dir, () => undefined)
    files.team({ ...file('town', 'goal'), state: 'resting' as never })
    await files.written()
    await expect(readTeams(dir)).rejects.toThrow(/town\.json/)
  })

  it('give the user\'s words back as they were', () => {
    const said = [{ at: '10:05', to: 'town', text: 'Two\nlines.' }, { at: '10:06', to: undefined, text: '- a dash' }]
    expect(parseSaid(userText('The task.\n\n- 10:00, to all: not said', said))).toEqual(said)
  })
})

describe('the queue for places', () => {
  it('serves agents that are called back first, then one branch after the other, and passes over what is held', async () => {
    let free = false
    let isHeld = true
    const came: string[] = []
    const life = new AbortController()
    const places = createPlaces({ isFree: () => free, isFull: error => error === 'full', atOnce: 1, waitMs: 5, signal: life.signal })
    const wanted = (name: string, order: number[], back = false, held = (): boolean => false) => places.take({
      back, order, held,
      start: async () => {
        if (!free) throw 'full'
        came.push(name)
      },
    })
    const all = [wanted('b', [2]), wanted('a/2', [1, 2]), wanted('held', [1], false, () => isHeld), wanted('a/1', [1, 1]), wanted('back', [3], true)]
    await new Promise(resolve => setTimeout(resolve, 20))
    free = true
    places.look()
    await until(() => came.length === 4, 'four came')
    expect(came).toEqual(['back', 'a/1', 'a/2', 'b'])
    isHeld = false
    places.look()
    await Promise.all(all)
    expect(came.at(-1)).toBe('held')
    free = false
    const late = wanted('late', [1])
    life.abort('over')
    await expect(late).rejects.toBe('over')
  })

  it('lets no more than so many tasks run at a time', async () => {
    const turns = createTurns(2)
    let running = 0
    let most = 0
    await Promise.all(Array.from({ length: 6 }, () => turns(async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 2))
      running -= 1
    })))
    expect(most).toBe(2)
  })
})

describe('the folder for changes from outside', () => {
  it('reads three forms and says what is wrong with anything else', () => {
    expect(readOrder('{"to": "town", "text": "Red."}')).toEqual({ kind: 'say', to: 'town', text: 'Red.' })
    expect(readOrder('{"team": "town", "pause": true}')).toEqual({ kind: 'change', team: 'town', change: { goal: undefined, paused: true, end: undefined } })
    expect(readOrder('{"hire": "A mill: it turns."}')).toEqual({ kind: 'hire', goal: 'A mill: it turns.', under: undefined })
    for (const text of ['{', '[]', '{"team": "town"}', '{"team": "town", "pause": "yes"}', '{"to": "town"}']) expect(readOrder(text)).toMatchObject({ kind: 'unreadable' })
  })

  it('carries out what concerns one team in order, holds up nobody else, and puts each file aside once', async () => {
    const dir = await folder()
    const drop = async (name: string, order: object): Promise<void> => {
      await writeFile(join(dir, `${name}.part`), JSON.stringify(order))
      await rename(join(dir, `${name}.part`), join(dir, name))
    }
    await drop('1.json', { team: 'town', goal: 'first' })
    await drop('2.json', { team: 'town', goal: 'second' })
    await drop('3.json', { team: 'park', end: 'not wanted' })
    const done: string[] = []
    let goOn = (): void => undefined
    const held = new Promise<void>((resolve) => { goOn = resolve })
    const life = new AbortController()
    const watching = watchOutside({
      dir, pollMs: 5, signal: life.signal, warn: () => undefined,
      carryOut: async (order: Order) => {
        if (order.kind !== 'change') return
        if (order.change.goal === 'first') await held
        if (order.team === 'park') throw new Error('no such team')
        done.push(order.change.goal ?? '')
      },
    })
    await until(async () => (await readdir(dir)).includes('failed'), 'the park was put aside')
    expect(done).toEqual([])
    goOn()
    await until(async () => (await readdir(join(dir, 'delivered')).catch(() => [])).length === 2, 'the town was changed twice')
    life.abort()
    await watching
    expect(done).toEqual(['first', 'second'])
    expect(await readFile(join(dir, 'failed', '3.json.error.txt'), 'utf8')).toBe('no such team\n')
  })
})
