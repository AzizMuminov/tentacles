import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

import type { Config } from '../src/index.ts'
import { removeLocked } from '../src/versions.ts'
import {
  call, colony, coverOf, handing, handOver, judge, PLAN, planner, say, started, takeDown, TASK, TIME, until, workUntilOpen,
} from './colony-fixture.ts'
import type { Colony, Part } from './colony-fixture.ts'

afterEach(takeDown, TIME)

/** A run whose first agent does this, with a plan that passes its check. */
async function first(part: Part, config: Partial<Config> = {}): Promise<Colony> {
  const run = await colony(config)
  await run.write(PLAN)
  run.cast.play('planner', part)
  return run
}

describe('the settings', { timeout: TIME }, () => {
  it('are refused when they name something that is not there', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'planned-teams-none-'))
    await expect(colony({ pictures: join(folder, 'pictures') })).rejects.toThrow('which is not a folder')
    await expect(colony({ heavy: { count: 1, commands: [{ tool: '(' }] } })).rejects.toThrow('is no regular expression')
  })

  it('can end the work with the checked plan', async () => {
    const run = await first(async function* () {
      expect(yield call('submit_plan')).toContain('No team is started in this set-up')
    }, { startTeams: false })
    await run.begin(TASK)
    expect(run.has('plan/results/STATUS.md')).toBe(false)
  })

  it('name a way to start agents that has to be there', async () => {
    const run = await first(async function* () {
      expect(yield call('submit_plan')).toContain('subagent provider "nowhere" is not registered')
    }, { subagentProvider: 'nowhere' })
    await run.begin(TASK)
  })

  it('name a way to start agents that can do what the plugin needs', async () => {
    const able = { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true }
    const model = { agentPreset: 'worker', provider: 'mock', model: 'mock' }
    for (const { lacks = {}, inheritsParentContext = false, worker, says } of [
      { lacks: { agentPreset: false }, says: 'does not support agent preset selection' },
      { lacks: { depthLimit: false }, says: 'cannot enforce the delegation depth limit' },
      { lacks: { outputSchema: false }, says: 'does not support structured output, which judges report through' },
      { inheritsParentContext: true, says: 'inherits parent context; hired agents and judges start fresh' },
      { lacks: { agentOptions: false }, worker: model, says: 'does not support model selection for a child' },
    ]) {
      const run = await first(async function* () {
        expect(yield call('submit_plan')).toContain(`subagent provider "lacking" ${says}`)
      }, { subagentProvider: 'lacking', ...worker === undefined ? {} : { worker } })
      run.ctx.subagents.registerProvider({
        name: 'lacking', capabilities: { ...able, ...lacks }, inheritsParentContext, start: () => Promise.reject(new Error('it starts nobody')),
      })
      await run.begin(TASK)
    }
  })

  it('need a runtime that lets managers have agents of their own', async () => {
    const run = await first(async function* () {
      expect(yield call('submit_plan')).toContain('the subagent runtime allows 1 level of agents below the first one, and managers with their workers are 2: raise its `maxDepth`')
    })
    vi.spyOn(run.ctx.subagents, 'resolveMaxDepth').mockReturnValue(1)
    await run.begin(TASK)
    expect(run.has('plan/results/STATUS.md')).toBe(false)
  })

  it('leave the depth to the runtime: where that sets no limit, a piece with several things in it has a team', async () => {
    const run = await first(planner)
    vi.spyOn(run.ctx.subagents, 'resolveMaxDepth').mockReturnValue(undefined)
    await run.write({ 'work/maps/maps.txt': 'maps\n' })
    const toolsOfRivers: (readonly string[])[] = []
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      const pieces = [
        { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
        { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the north', 'the south'] },
      ]
      yield call('divide', { found: 'No maps.', finished: 'Two maps.', pieces, joins: 'Both files lie in the folder.' })
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', handOver('The streets.'))
    run.cast.play('maps-01/rivers', (told, tools) => {
      toolsOfRivers.push(tools)
      return handOver('The rivers.')(told, tools)
    })
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(toolsOfRivers).toEqual([expect.arrayContaining(['divide'])])
    expect(await run.read('plan/results/STATUS.md')).toContain('- maps/01: reached')
  })

  it('say how many teams may be opened, and each thing agents ask for that nobody has counts as one', async () => {
    const seen: string[] = []
    const { run, cast, index, over } = await started({ teams: { firstTask: 1 } }, {
      index: (made, end) => async function* () {
        await until(async () => made.has('parts/INDEX.md') && (await made.read('parts/INDEX.md')).includes('maps'), 'the maps are in')
        for (const thing of [{ text: 'Names on the maps.', about: 'maps' }, { text: 'A list of the ships.' }, { text: 'A list of the trees.' }]) {
          seen.push(yield call('post', { ...thing, wants: 'thing' }))
        }
        yield* workUntilOpen(end)
        yield* handing('The index.')
      },
    })
    cast.play('request-1', handOver('Maps with names.'))
    cast.play('request-2', async function* () {
      yield call('take_on', { thing: 'ships', understood: 'A list of the ships.' })
      await run.write({ 'work/ships/ships.txt': 'ships\n' })
      yield* handing('The ships.')
    })
    await until(async () => {
      const parts = await run.read('parts/INDEX.md')
      return parts.includes('Maps with names.') && parts.includes('The ships.')
    }, 'what was asked for is there')
    index.open()
    await over
    expect(seen[0]).toContain('is request 1, about "maps"')
    expect(seen[1]).toContain('is request 2')
    expect(seen[2]).toContain('Nobody more can be put to work on this now.')
  })

  it('can give the plan folder by its whole path', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'planned-teams-whole-path-'))
    const run = await colony({ planDir: join(folder, 'plan'), pictures: folder }, { folder })
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n', 'town.png': 'a picture of the town' })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', handOver('Both maps.'))
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(run.told('judge: maps-01')[0]).toContain(`are in \`${folder}\`:\n- town.png`)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
    await removeLocked(folder)
  })

  it('hide tools of others from every agent', async () => {
    const run = await first(async function* (_first, tools) {
      expect(tools).toContain('submit_plan')
      expect(tools).not.toContain('look')
      yield say('I write no plan.')
    }, { withhold: ['look'] })
    await run.begin(TASK)
  })
})

describe('the first agent', { timeout: TIME }, () => {
  it('hears what is wrong with its plan', async () => {
    const run = await first(async function* () {
      await run.write({ 'plan/WHOLE.md': '---\nowner: nobody\njoin: sh join.sh\n---\nA handbook.\n' })
      expect(yield call('submit_plan')).toContain('nobody')
    })
    await run.begin(TASK)
    expect(run.has('plan/results/STATUS.md')).toBe(false)
  })

  it('takes no step for a message that is not the user\'s task when it is there to continue a plan', async () => {
    const run = await colony({ continuePlan: true })
    run.root.followup(createUserMessage({ content: [{ type: 'text', text: 'Something ended.' }], source: { kind: 'planned-teams', form: 'notice', summary: 'something' } }))
    await until(() => run.ends().length === 1, 'its turn is over')
    expect(run.cast.heard).toEqual([])
    expect(run.has('plan')).toBe(false)
  })

  it('takes no message while the plan is worked on', async () => {
    const { index, over } = await started({}, {
      index: (made) => {
        made.ctx.tools.register(defineTool({
          name: 'send_message',
          description: 'Write to an agent.',
          parameters: { agent: { type: 'string', description: 'Whom.', required: true } },
          output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
          execute: ({ agent }) => Promise.resolve(`Sent to ${agent}.`),
        }))
        return async function* () {
          expect(yield call('send_message', { agent: 'lead' })).toContain('reads no messages')
          expect(yield call('send_message', { agent: 'maps-01' })).toContain('Sent to maps-01.')
          yield* handing('The index.')
        }
      },
    })
    index.open()
    await over
  })
})

describe('heavy commands', { timeout: TIME }, () => {
  it('wait for one of the places', async () => {
    const run = await colony({ heavy: { count: 1, commands: [{ tool: '^look$' }], freeMemoryPercent: 0 } })
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    let atOnce = 0
    let most = 0
    run.ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== 'look') return next()
      atOnce += 1
      most = Math.max(most, atOnce)
      try {
        return await next()
      } finally {
        atOnce -= 1
      }
    })
    const busy = (name: string): Part => async function* () {
      for (let step = 0; step < 10; step += 1) yield call('look')
      yield* handing(`The map of the ${name}.`)
    }
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      yield call('divide', {
        found: 'Nothing.', finished: 'Two maps.', joins: 'side by side', pieces: [
          { name: 'streets', what: 'The map of the streets.', answers: [1], inside: ['the streets'] },
          { name: 'rivers', what: 'The map of the rivers.', answers: [2], inside: ['the rivers'] },
        ],
      })
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/streets', busy('streets'))
    run.cast.play('maps-01/rivers', busy('rivers'))
    // A judge has no task of its own, and waits for a place all the same.
    run.cast.play(/^judge: /, async function* (told, tools) {
      expect(yield call('look')).toContain('Nothing new.')
      yield* judge()(told, tools)
    })
    await run.begin(TASK)
    expect(most).toBe(1)
    expect(await run.read('plan/results/STATUS.md')).toContain('maps/01: reached')
  })

  it('of a judge go before those of the agents that make something, because others wait for what it finds', async () => {
    const run = await colony({ heavy: { count: 1, commands: [{ tool: '^look$' }], freeMemoryPercent: 0 } })
    await run.write({ ...PLAN, 'work/maps/maps.txt': 'maps\n' })
    const inLine = (count: number) => async (): Promise<boolean> =>
      (await run.read('plan/PAGE.md')).includes(`1 running, ${count} waiting for their turn`)
    const order: (string | undefined)[] = []
    run.ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== 'look') return next()
      order.push(run.cast.names.get(exec.agent?.id ?? ''))
      if (order.length === 1) await until(inLine(2), 'two more are in line')
      return next()
    })
    run.cast.play('planner', planner)
    run.cast.play('book-01', coverOf(run))
    run.cast.play('maps-01', async function* () {
      // The command that puts the whole together waits for the same place.
      await until(() => run.has('parts/whole/current/all.txt'), 'the cover is in')
      const piece = (name: string, number: number) => ({ name, what: `The map of the ${name}.`, answers: [number], inside: [`the ${name}`] })
      yield call('divide', {
        found: 'Nothing.', finished: 'Two maps.', joins: 'side by side', pieces: [piece('streets', 1), piece('rivers', 2), piece('lanes', 1)],
      })
      yield* handing('Both maps.')
    })
    run.cast.play('maps-01/rivers', async function* () {
      yield call('look')
      yield* handing('The map of the rivers.')
    })
    run.cast.play('maps-01/lanes', async function* () {
      await until(() => order.length > 0, 'the rivers have the place')
      yield call('look')
      yield* handing('The map of the lanes.')
    })
    run.cast.play('maps-01/streets', handOver('The map of the streets.', () => until(inLine(1), 'the lanes are in line')))
    run.cast.play('judge: maps-01/streets', async function* (told, tools) {
      yield call('look')
      yield* judge()(told, tools)
    })
    run.cast.play(/^judge: /, judge())
    await run.begin(TASK)
    expect(order.slice(0, 3)).toEqual(['maps-01/rivers', 'judge: maps-01/streets', 'maps-01/lanes'])
  })
})
