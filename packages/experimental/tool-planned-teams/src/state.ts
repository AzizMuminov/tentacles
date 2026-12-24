/**
 * How a team stands, and the JSON file that says so to everybody.
 *
 * The program is the only writer of these files. Agents, people and other programs read them at any time; whoever wants
 * something changed says so to the program.
 * @module
 */

import { PlannedTeamsError } from './error.ts'

/**
 * The four states of a team:
 * - `planning`: it is being found out what the goal is made of and who makes each part, or what is missing;
 * - `working`: the parts, or the piece itself, are being made;
 * - `judging`: the result was handed in and is being looked at;
 * - `done`: the result was taken.
 */
export type TeamState = 'planning' | 'working' | 'judging' | 'done'

const NEXT: Record<TeamState, readonly TeamState[]> = {
  planning: ['working', 'judging'],
  working: ['planning', 'judging'],
  judging: ['planning', 'done'],
  done: ['planning'],
}

/**
 * Whether a team can go from one state to another. Whatever is missing sends it back to `planning`.
 * @param from - the state it is in.
 * @param to - the state it would go to.
 * @returns true also when both are the same.
 */
export function canGo(from: TeamState, to: TeamState): boolean {
  return from === to || NEXT[from].includes(to)
}

/** One part of a goal, as the answer to the question names it. */
export interface Part {
  readonly name: string
  /** What the part has to be when it is finished. */
  readonly finished: string
  /** Whether one person makes it, or it needs several people again. */
  readonly people: 'one' | 'several'
}

/** What a goal is made of. An answer without parts says that it is one thing. */
export interface Answer {
  readonly parts: readonly Part[]
  /** What has to be true of the whole once the parts are in; empty for one thing. */
  readonly together: string
}

/** What a check said about the newest result of a team. */
export interface CheckFound {
  readonly name: string
  readonly passed: boolean
  readonly found: string
}

/** Content of a team's JSON file. */
export interface TeamFile {
  /** Path of names from the first team down; the name other agents write to. */
  readonly team: string
  readonly goal: string
  readonly state: TeamState
  /** What this state is there to reach. */
  readonly stateGoal: string
  /** Names of the parts the goal is made of. */
  readonly parts: readonly string[]
  /** Teams it waits for. */
  readonly waitsFor: readonly string[]
  readonly checks: readonly CheckFound[]
  /** Whether the work on it is held. */
  readonly paused: boolean
  /** What the last look at its result found missing. */
  readonly missing?: string
  /** What it said about its result when it handed it in. */
  readonly result?: string
  /** The last words of an agent that stopped before handing in. */
  readonly stopped?: string
  /** Why the work on it was ended before it was done. */
  readonly ended?: string
  readonly role: 'manager' | 'worker'
  /** The team that hired it, or `planner`. */
  readonly hiredBy: string
  /** Names of the parts of its hirer's goal that it was hired for. */
  readonly makes: readonly string[]
  /** Its folder, from the working directory. */
  readonly folder: string
  /** Its place in the order of hiring, from the first team down. */
  readonly order: readonly number[]
  /** The answer to the question what it is made of; missing while it was not asked. */
  readonly answer?: Answer
  /** When something about it last changed, as an ISO time. */
  readonly changed: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText)
const isMaybeText = (value: unknown): boolean => value === undefined || isText(value)

function isPart(value: unknown): value is Part {
  return isRecord(value) && isText(value['name']) && isText(value['finished']) && (value['people'] === 'one' || value['people'] === 'several')
}

function isAnswer(value: unknown): value is Answer {
  return isRecord(value) && isText(value['together']) && Array.isArray(value['parts']) && value['parts'].every(isPart)
}

function isCheck(value: unknown): value is CheckFound {
  return isRecord(value) && isText(value['name']) && isText(value['found']) && typeof value['passed'] === 'boolean'
}

function isTeamFile(value: unknown): value is TeamFile {
  return isRecord(value)
    && ['team', 'goal', 'stateGoal', 'hiredBy', 'folder', 'changed'].every(field => isText(value[field]))
    && ['missing', 'result', 'stopped', 'ended'].every(field => isMaybeText(value[field]))
    && isText(value['state']) && Object.hasOwn(NEXT, value['state'])
    && (value['role'] === 'manager' || value['role'] === 'worker')
    && typeof value['paused'] === 'boolean'
    && isTexts(value['parts']) && isTexts(value['makes']) && isTexts(value['waitsFor'])
    && Array.isArray(value['checks']) && value['checks'].every(isCheck)
    && Array.isArray(value['order']) && value['order'].length > 0 && value['order'].every(Number.isSafeInteger)
    && (value['answer'] === undefined || isAnswer(value['answer']))
}

/**
 * Read the content of a team's JSON file.
 * @param text - the content.
 * @param file - the file it comes from, for the message of a failure.
 * @returns the team as the file has it.
 * @throws {PlannedTeamsError} `TEAM_FILE_UNREADABLE` when it is not such a file.
 */
export function parseTeam(text: string, file: string): TeamFile {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error: unknown) {
    throw new PlannedTeamsError(`${file} is not JSON`, 'TEAM_FILE_UNREADABLE', { cause: error })
  }
  if (!isTeamFile(value)) throw new PlannedTeamsError(`${file} does not hold a team as this program writes one`, 'TEAM_FILE_UNREADABLE')
  return value
}
