/**
 * What the program shows of the work: the teams with who works on them, for the agents that look for the place of a
 * request, and the page for the user.
 * @module
 */

import { join } from 'node:path'

import { levelsBelow } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { isSeveral } from './division.ts'
import { PAGE_FILE, pageText, short, teamLines } from './page.ts'
import type { PageRequest, PageTeam } from './page.ts'
import { clock, firstLine } from './parts.ts'
import { goalKey } from './plan.ts'
import type { Places } from './places.ts'
import { dayAndTime, isOpenState, REQUEST_FILE, requestFolder, standingText } from './requests.ts'
import type { WorkRequest } from './requests.ts'
import { isAtWork, isOver } from './seats.ts'
import type { Seat } from './seats.ts'
import { CURRENT } from './versions.ts'

/** The most characters an agent is shown of a request's words. */
const WORDS_SHOWN = 200

/** The most sentences of a request that an agent is shown one by one. */
const SENTENCES_SHOWN = 5

/** The most goals of a team's list that are named as next. */
const NEXT_SHOWN = 2

/** The expected results of an accepted task that no judge could tell from where it looked. */
function untoldOf(seat: Seat | undefined): string[] {
  if (seat?.state !== 'accepted') return []
  return seat.last?.results.flatMap(result => result.mark === 'unseen' ? [result.expected] : []) ?? []
}

/** What a request that could not be done is called on the page. */
function titleOf({ number, from, about, bring, text }: WorkRequest): string {
  if (from === 'user') return `Request ${number}`
  if (bring.length > 0) return `Putting the part of ${bring.join(', ')} into the part of ${about ?? 'the team around it'}`
  return `Something an agent asked for (request ${number}, ${short(text, WORDS_SHOWN)})`
}

/** Shows the work. */
export interface Showing {
  /**
   * The plan's teams, one line each, as an agent is shown them.
   * @param current - the plan being worked on.
   * @returns the lines.
   */
  teams(current: Run): string
  /**
   * The latest requests of the user and what became of each, as an agent is shown them.
   * @param current - the plan being worked on.
   * @param but - number of the request that is left out.
   * @returns the lines; undefined when there is no other request.
   */
  requests(current: Run, but: number): string | undefined
  /**
   * Write the page anew.
   * @param current - the plan being worked on.
   */
  readonly page: (current: Run) => void
}

/**
 * Create the showing of the work.
 * @param colony - the shared state.
 * @param places - the places for heavy commands; undefined when this run has none.
 * @returns the functions.
 */
export function createShowing(colony: Colony, places: Places | undefined): Showing {
  const { settings, records } = colony
  const { partsDir, planDir } = settings
  /** What the page of each run says, without its time. */
  const written = new WeakMap<Run, string>()

  const pageTeams = (current: Run): PageTeam[] => current.plan.teams.map((team) => {
    const entry = current.whole.entries.get(team.id)
    const state = current.teams.get(team.id)
    const seats = [...colony.seats.values()].filter(seat => seat.team === team.id && isAtWork(seat))
    const shown = [...colony.seats.values()].findLast(seat => seat.team === team.id && seat.shown !== undefined)?.shown
    const last = [...colony.seats.values()].findLast(seat => seat.team === team.id && seat.planGoal !== undefined
      && (isAtWork(seat) || seat.state === 'accepted'))
    // Requests carry the team's thing on after its goal list ended: why the list ended is no news then.
    const goesOn = seats.length > 0 || current.requests.some(({ request, standing }) => standing.thing === team.id
      && request.line > (state?.closed ?? 0) && (isOpenState(standing.state) || standing.state === 'done'))
    const open = state?.ended === true
      ? []
      : team.goals.filter(goal => !current.reached.has(goalKey(team.id, goal.number)) && goal.number !== state?.seat?.planGoal?.number)
    const stopped = state?.closed === undefined ? state?.stopped : 'you stopped it'
    return {
      id: team.id,
      what: firstLine(team.text),
      part: team.part,
      version: entry === undefined ? undefined : { number: entry.version, at: entry.accepted, dir: `${partsDir}/${team.id}/${CURRENT}` },
      shown: shown === undefined ? undefined : `${planDir}/results/${shown}`,
      atWork: seats.filter(seat => seat.giver === undefined).map(seat => ({ name: seat.name, task: firstLine(seat.task) })),
      next: open.slice(0, NEXT_SHOWN).map(goal => firstLine(goal.text)),
      untold: [...colony.seats.values()].filter(seat => seat.team === team.id && seat.planGoal !== undefined).flatMap(untoldOf),
      left: last?.expected.flatMap((text, index) => {
        const why = last.given.left.get(index + 1)
        return why === undefined ? [] : [{ text, why }]
      }) ?? [],
      stopped: goesOn ? undefined : stopped,
    }
  })

  const pageRequests = (current: Run): PageRequest[] => current.requests.map((stored) => {
    const { number } = stored.request
    const { thing } = stored.standing
    const seats = [...colony.seats.values()].filter(seat => seat.line === number)
    const own = seats.findLast(seat => seat.request === number)
    const pieces = [...own?.given.pieces.values() ?? []]
    return {
      stored,
      agents: seats.filter(seat => isAtWork(seat) && seat.state !== 'waiting').length,
      teams: seats.filter(seat => seat.role === 'manager' && seat.giver !== undefined).length,
      pieces: { done: pieces.filter(piece => piece.state === 'accepted').length, all: pieces.length },
      untold: untoldOf(own),
      takenInto: thing === undefined
        ? undefined
        : current.requests.find(({ request, standing }) => request.bring.includes(thing) && isOpenState(standing.state))?.request.about,
    }
  })

  /** Whether an agent that is still at work asked for something: it hears itself what became of it. */
  const isHeard = ({ from, by }: WorkRequest): boolean => from === 'agent' && [...colony.seats.values()].some(seat => seat.name === by && isAtWork(seat))

  /** What becomes of the user's answer to a post. */
  const thenOf = (by: string): string => {
    const writer = [...colony.seats.values()].findLast(seat => seat.name === by)
    if (writer !== undefined && isAtWork(writer)) return 'The work goes on meanwhile.'
    return writer !== undefined && isOver(writer)
      ? 'Whoever asked is done: your answer opens a new request.'
      : 'Your answer goes to whoever has that work now.'
  }

  /** Goal lists that ended before their last goal and that no planner looks at, or is about to. */
  const endedEarly = (current: Run): { text: string; how: string }[] => {
    if (!current.over.aborted && (current.planning || (current.ends.length > 0 && current.replans < settings.replans))) return []
    return pageTeams(current).flatMap(({ id, stopped }) => stopped === undefined || current.teams.get(id)?.closed !== undefined
      ? []
      : [{ text: `The goals of ${id} ended before the last one: ${stopped}`, how: 'Say in a new line what is to be done instead.' }])
  }

  const waiting = (current: Run): { text: string; how: string }[] => {
    const outage = colony.outages.now
    return [
      ...outage === undefined ? [] : [{ text: `No model has answered since ${clock(outage.since)}: ${outage.message}`, how: 'The agents go on by themselves as soon as one answers.' }],
      ...current.notices,
      // Whoever has the task of an agent that was replaced asks again when it has to know.
      ...current.posts.open('user').filter(post => [...colony.seats.values()].findLast(seat => seat.name === post.by)?.state !== 'replaced').map(post => ({
        text: `${post.by} asks${post.about === undefined ? '' : ` about ${post.about}`}: ${post.text}`,
        how: `Answer with \`/answer ${post.number} <your answer>\`. ${thenOf(post.by)}`,
      })),
      ...current.requests.filter(({ request, standing }) => standing.state === 'back' && !isHeard(request)).map(({ request, standing }) => ({
        text: `${titleOf(request)} could not be done${standing.reason === undefined ? '' : `: ${standing.reason}`}`,
        how: 'Say in a new line what is to be done instead.',
      })),
      ...endedEarly(current),
    ]
  }

  /** The words of a request as an agent is shown them: each sentence with its number, unless there are many. */
  const saidIn = ({ number, text, said }: WorkRequest): string => {
    if (text.trim().length === 0) return '(only what came with it)'
    if (said.length === 0) return short(text, WORDS_SHOWN)
    return said.length > SENTENCES_SHOWN
      ? `${short(text, WORDS_SHOWN)} Its sentences are in \`${planDir}/${requestFolder(number)}/${REQUEST_FILE}\`.`
      : said.map(one => `${number}.${one.place} “${short(one.text, WORDS_SHOWN)}”`).join(' ')
  }

  const showing: Showing = {
    teams: current => teamLines(pageTeams(current), settings.shown.teams, `${planDir}/${PAGE_FILE}`),
    requests(current, but) {
      const others = current.requests.filter(({ request }) => request.number !== but && request.from === 'user').slice(-settings.shown.requests)
      if (others.length === 0) return undefined
      return others.map(({ request, standing }) => {
        const about = standing.thing === undefined ? '' : `, about ${JSON.stringify(standing.thing)}`
        return `- Request ${request.number}, ${dayAndTime(new Date(request.at))}, ${standingText(standing)}${about}: ${saidIn(request)}${standing.answer === undefined ? '' : ` — ${short(standing.answer, WORDS_SHOWN)}`}`
      }).join('\n')
    },
    page(current) {
      const single = [...colony.seats.values()].filter(seat => seat.role === 'worker' && isAtWork(seat) && isSeveral(seat.inside))
      const content = {
        ended: current.over.aborted,
        waiting: waiting(current),
        requests: pageRequests(current),
        teams: pageTeams(current),
        oneAgent: single.map(seat => ({ name: seat.name, things: seat.inside.length, last: levelsBelow(colony, seat) < 1 })),
        heavy: places === undefined ? undefined : { running: places.taken, waiting: places.waiting },
      }
      // The page is written when something changed, so its time says when that was.
      const made = JSON.stringify(content)
      if (written.get(current) === made) return
      written.set(current, made)
      records.replace(join(current.dir, PAGE_FILE), pageText({ at: new Date(), ...content }))
    },
  }

  colony.onSettled.push(() => { if (colony.run !== undefined) showing.page(colony.run) })
  return showing
}
