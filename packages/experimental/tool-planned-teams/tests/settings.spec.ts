import { describe, expect, it } from 'vitest'

import type { Config } from '../src/index.ts'
import { resolve } from '../src/settings.ts'

const ROLES = { planner: { agentPreset: 'p' }, manager: { agentPreset: 'm' }, worker: { agentPreset: 'w' }, judge: { agentPreset: 'j' } }

const settings = (more: Partial<Config> = {}) => resolve({ ...ROLES, ...more })

describe('resolve', () => {
  it('fills in every default', () => {
    expect(settings()).toEqual({
      provider: 'spawn',
      planDir: 'plan',
      planner: { agentPreset: 'p', route: undefined },
      manager: { agentPreset: 'm', route: undefined },
      worker: { agentPreset: 'w', route: undefined },
      judge: { agentPreset: 'j', route: undefined },
      answerer: { agentPreset: 'j', route: undefined },
      tools: {
        plan: 'submit_plan', takeOn: 'take_on', divide: 'divide', hire: 'hire', handover: 'handover', account: 'maker_account', post: 'post',
      },
      messageTool: 'send_message',
      teamSize: 10,
      teams: { perRequest: 10, firstTask: 40 },
      judgeSeats: 2,
      missesBeforeHint: 2,
      missesBeforeWayOut: undefined,
      idleNudges: 2,
      commandCheckMs: 1_200_000,
      goalAttempts: 2,
      replans: 3,
      needsGate: true,
      goalsAtWork: undefined,
      requireWhole: false,
      partsDir: 'parts',
      joining: { timeoutMs: 120_000, outputChars: 4000 },
      versionsKept: 3,
      limits: {
        projectChars: 6000, teamChars: 3000, goalChars: 4000, noteChars: 4000, materialChars: 6000,
        taskChars: 6000, accountChars: 4000, findingChars: 1000, userChars: undefined,
      },
      judgePictures: undefined,
      messagesDir: undefined,
      messagesPollMs: 2000,
      pictures: undefined,
      withhold: [],
      startTeams: true,
      continuePlan: false,
      stayOpen: false,
      shown: { teams: 40, requests: 12, posts: 5 },
      rulesFile: 'CONTEXT.md',
      heavy: undefined,
      slotWaitMs: 5000,
      outage: { pauseMs: 30_000, times: 40 },
      stillMs: 60_000,
    })
  })

  it('keeps judge pictures only when a count is set, and gives the largest file its default then', () => {
    expect(settings({ judgePictures: { maxBytes: 100 } }).judgePictures).toBeUndefined()
    expect(settings({ judgePictures: { keep: 6 } }).judgePictures).toEqual({ keep: 6, maxBytes: 4_194_304 })
    expect(settings({ judgePictures: { keep: 6, maxBytes: 100 } }).judgePictures).toEqual({ keep: 6, maxBytes: 100 })
  })

  it('takes the folder of the parts and the rules file from inside the working directory only', () => {
    expect(settings({ partsDir: './kept/parts/', rulesFile: 'notes/RULES.md' })).toMatchObject({ partsDir: 'kept/parts', rulesFile: 'notes/RULES.md' })
    for (const path of ['/abs/parts', '../parts', 'a/../../parts', '..', '.']) {
      expect(() => settings({ partsDir: path })).toThrow('partsDir must lie inside the working directory and be written from there')
      expect(() => settings({ rulesFile: path })).toThrow('rulesFile must lie inside the working directory and be written from there')
    }
  })

  it('pins a role to a model only when the provider and the model are both named', () => {
    const judge = { agentPreset: 'j', provider: 'openrouter', model: 'some/model' }
    expect(settings({ judge })).toMatchObject({ judge: { route: { provider: 'openrouter', model: 'some/model' } }, answerer: { route: { model: 'some/model' } } })
    expect(settings({ judge, answerer: { agentPreset: 'a' } }).answerer).toEqual({ agentPreset: 'a', route: undefined })
    expect(() => settings({ worker: { agentPreset: 'w', provider: 'openrouter' } })).toThrow('worker needs provider and model together, or neither')
    expect(() => settings({ worker: { agentPreset: 'w', model: 'some/model' } })).toThrow('worker needs provider and model together, or neither')
  })

  it('takes the folders that lie outside the run as absolute paths only', () => {
    expect(settings({ messagesDir: '/run/messages', pictures: '/run/reference' })).toMatchObject({ messagesDir: '/run/messages', pictures: '/run/reference' })
    expect(() => settings({ messagesDir: 'messages' })).toThrow('messagesDir must be an absolute path')
    expect(() => settings({ pictures: 'reference' })).toThrow('pictures must be an absolute path')
  })

  it('refuses two tools of one name, whether it was given to both or is the default of one', () => {
    expect(settings({ tools: { hire: 'give_out' } }).tools).toMatchObject({ divide: 'divide', hire: 'give_out' })
    expect(() => settings({ tools: { hire: 'divide' } })).toThrow('two of its tools are called "divide"')
    expect(() => settings({ tools: { plan: 'write', post: 'write' } })).toThrow('two of its tools are called "write"')
  })

  it('reads the rules for heavy commands as regular expressions', () => {
    expect(settings({ heavy: { count: 5, commands: [{ tool: '^bash$', command: 'blender' }, { tool: '^browser_' }] } }).heavy).toEqual({
      count: 5,
      rules: [{ tool: /^bash$/, command: /blender/ }, { tool: /^browser_/, command: undefined }],
      freeMemoryPercent: 10,
      pollMs: 5000,
    })
    expect(() => settings({ heavy: { count: 5, commands: [{ tool: '(' }] } })).toThrow('heavy.commands[].tool is no regular expression: (')
    expect(() => settings({ heavy: { count: 5, commands: [{ tool: 'bash', command: '[' }] } })).toThrow('heavy.commands[].command is no regular expression: [')
  })
})
