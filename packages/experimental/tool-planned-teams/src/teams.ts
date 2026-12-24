/**
 * The teams of a colony as the program holds them while it runs, and what follows from how they stand.
 * @module
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'

import type { Rules } from './files.ts'
import { PLANNER } from './names.ts'
import type { Answer, CheckFound, TeamFile, TeamState } from './state.ts'
import type { AboveLine, PartLine, TeamLine } from './texts.ts'

/** A team while the program runs; its JSON file is written from it. */
export interface Team {
  /** Path of names from the first team down. */
  readonly name: string
  /** Its place in the order of hiring, from the first team down. */
  readonly order: readonly number[]
  /** The team that hired it; undefined when a planner did. */
  readonly hirer: Team | undefined
  /** Its folder, from the working directory. */
  readonly folder: string
  readonly hires: Team[]
  readonly waitsFor: Set<Team>
  goal: string
  /** Names of the parts of its hirer's goal that it was hired for. */
  makes: readonly string[]
  role: 'manager' | 'worker'
  state: TeamState
  stateGoal: string
  answer: Answer | undefined
  checks: readonly CheckFound[]
  paused: boolean
  missing: string | undefined
  result: string | undefined
  stopped: string | undefined
  ended: string | undefined
  /** Session id of its agent; undefined until one is started in this run. */
  id: SessionId | undefined
  /** The live instance of that agent. */
  agent: Agent | undefined
  /** Whose turn it is with its result: undefined while it has handed nothing in. */
  lies: 'checks' | 'hirer' | 'planner' | undefined
  /** What its hirer found when it took the result, while a planner still has to look. */
  taken: string | undefined
  /** Times in a row its agent was sent back to something left to do. */
  nudges: number
  handIns: number
  /** What planners found missing in it, in order. */
  readonly looks: string[]
  /** How often in a row each check refused it. */
  readonly refusals: Map<string, number>
  /** The rules its agent was given last. */
  rules: Rules | undefined
}

/** What a team still has to do or to wait for before its own result can be handed in. */
export interface Left {
  /** Hires whose result waits for it. */
  readonly toJudge: readonly Team[]
  /** Hires that are not done and that it can do nothing about now. */
  readonly atWork: readonly Team[]
  /** Hires that stopped before handing in. */
  readonly stopped: readonly Team[]
  /** Named parts nobody was hired for. */
  readonly toHire: readonly string[]
}

/**
 * Create a team that was just hired.
 * @param spec - what the hire settles.
 * @returns the team, in state `planning`.
 */
export function newTeam(spec: Pick<Team, 'name' | 'order' | 'hirer' | 'folder' | 'makes' | 'goal' | 'stateGoal'>): Team {
  return {
    ...spec,
    hires: [],
    waitsFor: new Set(),
    role: 'worker',
    state: 'planning',
    answer: undefined,
    checks: [],
    paused: false,
    missing: undefined,
    result: undefined,
    stopped: undefined,
    ended: undefined,
    id: undefined,
    agent: undefined,
    lies: undefined,
    taken: undefined,
    nudges: 0,
    handIns: 0,
    looks: [],
    refusals: new Map(),
    rules: undefined,
  }
}

/**
 * Whether no work on a team is left.
 * @param team - the team.
 * @returns true when its result was taken or it was ended.
 */
export function isOver(team: Team): boolean {
  return team.state === 'done' || team.ended !== undefined
}

/**
 * Whether the work on a team is held.
 * @param team - the team.
 * @returns true when it, or a team above it, is paused.
 */
export function isHeld(team: Team): boolean {
  return team.paused || (team.hirer !== undefined && isHeld(team.hirer))
}

/**
 * How a team stands, in one word.
 * @param team - the team.
 * @returns its state, or `ended`, `stopped` or `paused` where that says more.
 */
export function standingOf(team: Team): string {
  if (team.ended !== undefined) return 'ended'
  if (team.state === 'done') return 'done'
  if (team.stopped !== undefined) return 'stopped'
  return isHeld(team) ? 'paused' : team.state
}

/**
 * Who hired a team.
 * @param team - the team.
 * @returns the name of the team, or of the planner.
 */
export function hirerOf(team: Team): string {
  return team.hirer?.name ?? PLANNER
}

/**
 * The hires of a team that count for one of its parts.
 * @param team - the team.
 * @param part - name of the part.
 * @returns the hires for it that were not ended.
 */
export function hiredFor(team: Team, part: string): Team[] {
  return team.hires.filter(hire => hire.ended === undefined && hire.makes.includes(part))
}

/**
 * What a team still has to do or to wait for.
 * @param team - the team.
 * @returns the hires and parts that keep its result from being handed in.
 */
export function leftOf(team: Team): Left {
  const open = team.hires.filter(hire => !isOver(hire))
  const toJudge = open.filter(hire => hire.lies === 'hirer')
  const stopped = open.filter(hire => hire.stopped !== undefined)
  return {
    toJudge,
    stopped,
    atWork: open.filter(hire => !toJudge.includes(hire) && !stopped.includes(hire)),
    toHire: (team.answer?.parts ?? []).filter(part => hiredFor(team, part.name).length === 0).map(part => part.name),
  }
}

/**
 * The teams above one.
 * @param team - the team.
 * @returns them from the top.
 */
export function above(team: Team): Team[] {
  return team.hirer === undefined ? [] : [...above(team.hirer), team.hirer]
}

/**
 * Whether one team cannot be done before another one is.
 * @param team - the team.
 * @param other - the other one.
 * @returns true when it hired the other or waits for it, itself or through teams in between, and when both are the same.
 */
export function needs(team: Team, other: Team): boolean {
  const seen = new Set<Team>()
  const reaches = (from: Team): boolean => {
    if (from === other) return true
    if (seen.has(from) || isOver(from)) return false
    seen.add(from)
    return [...from.hires, ...from.waitsFor].some(reaches)
  }
  return reaches(team)
}

/**
 * A team as others are told about it.
 * @param team - the team.
 * @returns its line.
 */
export function lineOf(team: Team): TeamLine {
  return { team: team.name, goal: team.goal, standing: standingOf(team) }
}

/**
 * The goals above a team as it is told about them.
 * @param team - the team.
 * @returns them from the top, each with its parts.
 */
export function aboveLines(team: Team): AboveLine[] {
  return above(team).map(one => ({ ...lineOf(one), parts: (one.answer?.parts ?? []).map(part => part.name) }))
}

/**
 * The parts of a team's goal, each with who makes it.
 * @param team - the team.
 * @returns the parts in the order the answer names them.
 */
export function partLines(team: Team): PartLine[] {
  return (team.answer?.parts ?? []).map((part) => {
    const hired = hiredFor(team, part.name)
    return { ...part, standing: hired.length === 0 ? undefined : hired.map(hire => `\`${hire.name}\` ${standingOf(hire)}`).join(', ') }
  })
}

/**
 * Content of a team's JSON file.
 * @param team - the team.
 * @param now - the time of the change.
 * @returns the content; a field that says nothing is left out where the file may go without it.
 */
export function toFile(team: Team, now: Date): TeamFile {
  const { missing, result, stopped, ended, answer } = team
  return {
    team: team.name,
    goal: team.goal,
    state: team.state,
    stateGoal: team.stateGoal,
    parts: (answer?.parts ?? []).map(part => part.name),
    waitsFor: [...team.waitsFor].map(other => other.name),
    checks: team.checks,
    paused: team.paused,
    ...missing === undefined ? {} : { missing },
    ...result === undefined ? {} : { result },
    ...stopped === undefined ? {} : { stopped },
    ...ended === undefined ? {} : { ended },
    role: team.role,
    hiredBy: hirerOf(team),
    makes: team.makes,
    folder: team.folder,
    order: team.order,
    ...answer === undefined ? {} : { answer },
    changed: now.toISOString(),
  }
}

/**
 * Take the teams of a stopped run up from their JSON files. A team that was not done has no agent any more; one whose
 * result was being looked at has to hand it in again.
 * @param files - the files, in any order.
 * @returns the teams in the order of hiring, a team before those it hired.
 */
export function fromFiles(files: readonly TeamFile[]): Team[] {
  const teams = new Map<string, Team>()
  for (const file of files.toSorted((a, b) => a.order.length - b.order.length || (a.order.at(-1) ?? 0) - (b.order.at(-1) ?? 0))) {
    const hirer = teams.get(file.hiredBy)
    const { order, folder, makes, goal, stateGoal } = file
    const team = newTeam({ name: file.team, order, hirer, folder, makes, goal, stateGoal })
    Object.assign(team, {
      role: file.role,
      state: file.state === 'judging' ? 'planning' : file.state,
      answer: file.answer,
      checks: file.checks,
      paused: file.paused,
      missing: file.missing,
      result: file.result,
      ended: file.ended,
    } satisfies Partial<Team>)
    hirer?.hires.push(team)
    teams.set(team.name, team)
  }
  for (const file of files) {
    for (const name of file.waitsFor) {
      const other = teams.get(name)
      if (other !== undefined && !isOver(other)) teams.get(file.team)?.waitsFor.add(other)
    }
  }
  return [...teams.values()]
}
