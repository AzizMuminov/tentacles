import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Colony, Run } from '../src/colony.ts'
import { createFolders, FOLDERS_FILE } from '../src/folders.ts'
import type { PartEntry } from '../src/parts.ts'
import { createRecords } from '../src/records.ts'
import { FRESH_STANDING, storeRequest } from '../src/requests.ts'
import type { Seat } from '../src/seats.ts'
import { resolve } from '../src/settings.ts'
import { removeLocked } from '../src/versions.ts'
import type { Whole } from '../src/whole.ts'
import {
  call, colony, coverOf, gate, goal, handing, handOver, judge, LONG_PLAN, planner, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import { seatOf } from './seat.ts'

afterEach(takeDown, TIME)

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'planned-teams-folders-'))
  await mkdir(join(root, 'plan/results'), { recursive: true })
})

afterEach(() => removeLocked(root))

/** The newest version of a team's part, made by the named manager. */
const made = (team: string, version: number, maker: string): PartEntry =>
  ({ team, version, maker, accepted: '10:00', users: [], account: 'It is there.' })

/** A plan being worked on as far as its folders go: maps and index have a part, the gate has none. */
function workshop(versions: readonly PartEntry[] = []) {
  const entries = new Map(versions.map(entry => [entry.team, entry] as const))
  const team = (id: string, part?: string) => ({ id, text: '', goals: [], part, request: undefined })
  const current = {
    dir: join(root, 'plan'), folder: root, requests: [], folders: new Map(), copies: new Map(), unfinished: new Map(),
    plan: { project: '', teams: [team('maps', 'work/maps'), team('index', 'work/index'), team('gate')], notes: [], whole: undefined },
    whole: { entries } as Partial<Whole> as Whole,
  } as Partial<Run> as Run
  const role = { agentPreset: 'any' }
  const shared = {
    settings: resolve({ planner: role, manager: role, worker: role, judge: role }),
    records: createRecords((_path, error) => { throw error }),
    seats: new Map(), onSettled: [], run: current,
  } as Partial<Colony> as Colony
  const folders = createFolders(shared)
  return {
    current,
    folders,
    entries,
    /** Let a manager of a request of its own come for the folder of the maps. */
    comes: async (request: number): Promise<Seat> => {
      const seat = seatOf(`request-${request}`, { role: 'manager', request, state: 'working' })
      shared.seats.set(seat.id, seat)
      await folders.give(current, seat, `r${request}`)
      return seat
    },
    /** Its work comes to an end. */
    ends: (seat: Seat, state: 'accepted' | 'stopped'): void => {
      seat.state = state
      for (const listener of shared.onSettled) listener(seat)
    },
  }
}

describe('the folder of a part', () => {
  it('goes to nobody else while it holds work that was not accepted, whoever had it before that', async () => {
    const { entries, comes, ends } = workshop()
    const first = await comes(1)
    ends(first, 'stopped')
    // The maps have no version yet: whoever comes next goes on with what is there.
    const second = await comes(2)
    expect([first.folder, second.folder]).toEqual(['work/maps', 'work/maps'])
    ends(second, 'stopped')
    // A message brought the first one back, and what it handed over was accepted.
    await mkdir(join(root, 'parts/maps/1'), { recursive: true })
    entries.set('maps', made('maps', 1, 'request-1'))
    ends(first, 'accepted')
    expect((await comes(3)).folder).toBe('work/maps-r3')
    expect((await comes(2)).folder).toBe('work/maps')
  })
})

describe('what is known of the folders when the work goes on', () => {
  /** Read the file with this text. */
  const restored = async (text: string | undefined, versions?: readonly PartEntry[]): Promise<Run> => {
    if (text !== undefined) await writeFile(join(root, 'plan/results', FOLDERS_FILE), text)
    const { current, folders } = workshop(versions)
    await folders.restore(current)
    return current
  }

  it('is what the file says, without what is no folder, version or work', async () => {
    const current = await restored(JSON.stringify({
      versions: {
        'work/maps': { team: 'maps', version: 2 }, 'work/a': { team: 'maps', version: '2' }, 'work/b': { version: 2 }, 'work/c': null, 'work/d': 'maps',
      },
      copies: { 'work/maps-r1': 'parts/maps/1', 'work/a': 1 },
      unfinished: { 'work/maps-r1': 'request 1', 'work/a': ['request 2'] },
    }), [made('maps', 3, 'maps-01')])
    expect([...current.folders]).toEqual([['work/maps', { team: 'maps', version: 2 }]])
    expect([...current.copies]).toEqual([['work/maps-r1', 'parts/maps/1']])
    expect([...current.unfinished]).toEqual([['work/maps-r1', 'request 1']])
  })

  it.each(['null', '7', '[]', '{}', '{ "versions": "none", "copies": null, "unfinished": 7 }'])('is nothing when the file holds %s', async (text) => {
    const current = await restored(text, [made('maps', 3, 'maps-01')])
    expect([current.folders.size, current.copies.size, current.unfinished.size]).toEqual([0, 0, 0])
  })

  it('comes from who made each version when there is no such file', async () => {
    const { current, folders } = workshop([made('maps', 3, 'request-1-2'), made('index', 1, 'index-01'), made('gate', 1, 'gate-01')])
    const request = await storeRequest({ dir: current.dir, shown: 'plan' }, {
      at: '2026-12-22T10:00:00.000Z', from: 'user', by: undefined, post: undefined, line: undefined, team: false, about: undefined, bring: [], text: 'Roads.', said: undefined,
    }, [])
    current.requests.push({ request, standing: { ...FRESH_STANDING, state: 'done', thing: 'maps', folder: 'work/maps-r1' } })
    await folders.restore(current)
    expect([...current.folders]).toEqual([['work/maps-r1', { team: 'maps', version: 3 }], ['work/index', { team: 'index', version: 1 }]])
  })
})

describe('the folder a manager works in when the work goes on after a stop', { timeout: TIME }, () => {
  it('is the one in which whoever had the same goal or request before was at work, and the manager hears which version is not in it', async () => {
    const run = await colony({ gating: { needs: true } })
    const index = gate()
    await run.write({
      ...LONG_PLAN,
      'plan/teams/maps/goals/02-names.md': `---\nneeds: [index/01]\n---\n${goal('Names on the maps.', 'Every street has its name.', 'Every river has its name.')}`,
    })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.', () => run.write({ 'work/maps/maps.txt': 'maps\n' })))
    run.cast.play('index-01', async function* () {
      yield* workUntilOpen(index)
      await run.write({ 'work/index/index.txt': 'index\n' })
      yield* handing('The index.')
    })
    run.cast.play('judge: maps-02', judge({ open: [2], nearer: true }))
    run.cast.play(/^judge: /, judge())
    run.cast.play('request-1', async function* () {
      yield call('take_on', { thing: 'maps', understood: 'The roads are drawn too.' })
      yield* workUntilOpen(gate())
    })
    run.cast.play('maps-02', async function* () {
      await run.write({ 'work/maps-g2/names.txt': 'names of streets\n' })
      yield* handing('The names of the streets.')
      yield* workUntilOpen(gate())
    })
    void run.begin(TASK)
    await until(async () => run.has('parts/INDEX.md') && (await run.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
    await run.line('Draw the roads.')
    await until(() => run.told('request-1').length > 1, 'the roads are begun')
    index.open()
    await until(() => run.told('maps-02').join('\n').includes('It is missing.'), 'the first names are in')
    await run.ctx.fiber.dispose()

    const second = await colony({ continuePlan: true, gating: { needs: true } }, { folder: run.folder })
    second.cast.play(/^(request-1|maps-02)-2$/, async function* () { yield* workUntilOpen(gate()) })
    void second.begin(TASK)
    await until(() => second.told('request-1-2').length > 0 && second.told('maps-02-2').length > 0, 'both are at work again')
    expect(second.told('request-1-2')[0]).toMatch(/You work in `work\/maps\/`\. [^]*version 2, in `parts\/maps\/2\/`\. It was made in another folder\. Bring it into yours/)
    expect(second.told('maps-02-2')[0]).toMatch(/You work in `work\/maps-g2\/`, which began as a copy of `parts\/maps\/1\/`\. [^]*version 2, in `parts\/maps\/2\/`\.\n/)
    expect(await second.read('parts/maps/current/names.txt')).toBe('names of streets\n')
  })
})
