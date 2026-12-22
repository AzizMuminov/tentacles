/**
 * Places for heavy commands: a tool call that a rule of the configuration calls heavy waits for one of a limited
 * number of places, and none starts while memory is short. A command that goes on in the background keeps its place
 * until it has ended.
 * @module
 */

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

import type { SessionId } from '@deepseek-ai/dsh-session'

import { messageOf } from './colony.ts'
import type { Colony } from './colony.ts'
import type { JoinShell } from './join.ts'
import { createJobWatch, createPlaces, isHeavy } from './places.ts'
import type { Places, Rank } from './places.ts'
import { PLUGIN } from './settings.ts'
import type { Settings } from './settings.ts'

/** The places of a run, and a shell whose commands take one. */
export interface Heavy {
  readonly places: Places
  /**
   * A shell that runs each command in a place.
   * @param shell - the shell the commands run through.
   * @returns the shell.
   */
  readonly shell: (shell: JoinShell) => JoinShell
}

/** Rank of a joining command: before every command of an agent, because a judge waits for it. */
const JOINING: Rank = [0]

/** Rank of a command of an agent that has no place in the plan. */
const OTHERS: Rank = [2]

/** How long the system may take to say how much of its memory is free. */
const MEMORY_ANSWER_MS = 10_000

/**
 * How much of the memory is free, in percent, as the system itself judges it.
 * @param platform - the operating system.
 * @returns the share; undefined on a system that does not say.
 * @throws when the system cannot be asked, or does not answer.
 */
export async function freeMemory(platform: NodeJS.Platform): Promise<number | undefined> {
  if (platform === 'darwin') {
    const { stdout } = await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { timeout: MEMORY_ANSWER_MS })
    const level = Number(stdout.trim())
    return stdout.trim().length > 0 && Number.isFinite(level) ? level : undefined
  }
  if (platform === 'linux') {
    const text = await readFile('/proc/meminfo', 'utf8')
    const amount = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1])
    const share = 100 * amount('MemAvailable') / amount('MemTotal')
    return Number.isFinite(share) ? share : undefined
  }
  return undefined
}

/**
 * Make heavy tool calls wait for a place.
 * @param colony - the shared state.
 * @param settings - how many places there are, which calls are heavy, and how much memory has to be free.
 * @param rankOfCaller - rank of an agent in the line for a place; undefined for one that has no place in the plan.
 * @param free - how much of the memory is free, in percent; undefined when that is not known.
 * @returns the places.
 */
export function createHeavy(
  colony: Pick<Colony, 'ctx' | 'life'>,
  settings: NonNullable<Settings['heavy']>,
  rankOfCaller: (id: SessionId) => Rank | undefined,
  free: () => Promise<number | undefined> = () => freeMemory(process.platform),
): Heavy {
  const { ctx, life } = colony
  const jobs = createJobWatch()
  let told = false
  const places: Places = createPlaces({
    count: settings.count,
    room: async () => {
      // One command always goes through: it is the only one that could give memory back.
      if (places.taken === 0) return true
      try {
        return (await free() ?? 100) >= settings.freeMemoryPercent
      } catch (error: unknown) {
        if (!told) ctx.logger.warn(`${PLUGIN}: how much memory is free is not known, so heavy commands run one at a time: ${messageOf(error)}`)
        told = true
        return false
      }
    },
    pollMs: settings.pollMs,
  })
  /** The id of a tool call is not unique among agents. */
  const callKey = (session: SessionId, call: string): string => `${session}/${call}`
  /** The calls that hold a place. What a program runs belongs to the call of the program when that holds one. */
  const holding = new Set<string>()

  ctx.on('session/event', (session, event) => {
    if (event.type === 'job/registered') {
      const { jobId, toolCall } = event.data
      if (toolCall === undefined) return
      const root = callKey(session.id, toolCall.rootCallId)
      jobs.registered(holding.has(root) ? root : callKey(session.id, toolCall.callId), jobId)
    } else if (event.type === 'job/settled') jobs.settled(event.data.jobId)
  })

  ctx.on('tools/execute', async (exec, next) => {
    const { agent } = exec
    if (agent === undefined || !isHeavy(settings.rules, exec) || holding.has(callKey(agent.id, exec.rootCallId))) return next()
    const giveBack = await places.take(rankOfCaller(agent.id) ?? OTHERS, exec.signal)
    const call = callKey(agent.id, exec.callId)
    holding.add(call)
    try {
      return await next()
    } finally {
      holding.delete(call)
      // The first agent cannot end what it left running while it waits for the work on its plan: that keeps no place.
      if (agent.session.header.origin === 'subagent') jobs.afterJobs(call, giveBack)
      else giveBack()
    }
  }, { prepend: true })

  return {
    places,
    shell: shell => ({
      resolve: request => shell.resolve(request),
      async execute(spec) {
        const giveBack = await places.take(JOINING, life)
        try {
          const execution = await shell.execute(spec)
          void execution.result().then(giveBack, giveBack)
          return execution
        } catch (error: unknown) {
          giveBack()
          throw error
        }
      },
    }),
  }
}
