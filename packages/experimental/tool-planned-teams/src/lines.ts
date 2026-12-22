/**
 * What is asked for while a plan is worked on: a line of the user, a need of an agent, or something the program finds
 * to be done. Each request gets a manager of its own at once, who says first what it is about.
 * @module
 */

import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { assertNever } from '@deepseek-ai/dsh-util-values'

import type { Board } from './board.ts'
import type { Briefs } from './briefs.ts'
import { firstOpen, heirOf, managersOf, messageOf, teamRun, wholeMoved } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { listed } from './division.ts'
import type { Piece } from './division.ts'
import { PlannedTeamsError } from './error.ts'
import type { Folders } from './folders.ts'
import { keepTeam } from './kept.ts'
import { createLanes } from './lanes.ts'
import { firstLine } from './parts.ts'
import type { Answer, Pieces } from './pieces.ts'
import { isWithin, outerTeam, TAKEN_NAMES, TEAM_FOLDER, teamFileText, teamFolder } from './plan.ts'
import type { Post } from './posts.ts'
import {
  FRESH_STANDING, isOpenState, readRequests, readUserLine, saidKey, saveStanding, standingText, storeFiles, storeRequest,
} from './requests.ts'
import type { RequestDraft, RequestStanding, Said, StoredRequest, WorkRequest } from './requests.ts'
import type { Reviews } from './reviews.ts'
import { createRules, withoutRules, withRules } from './rules.ts'
import { aboveOf, answersFor, hasBegun, isAtWork, isOver, topOf, withAbove, workKey } from './seats.ts'
import type { Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Showing } from './showing.ts'
import type { Starts } from './starts.ts'
import { stillOpen } from './stuck.ts'
import {
  alongText, alsoAskedText, ANSWERED_TEXT, answeredText, answerForBeforeText, answersText, arrivesResult, askedStuckText, broughtResult,
  broughtText, furtherText, givenAlongText, gotText, holdsText, insideText, lateResult, lateText, newerInsideText, notComingText,
  NOT_WANTED_TEXT, notWantedText, replacedText, ruleGoneText, stoppedByUserText, stuckLines, takenOnText, takeOnProblemsText,
  withPictures,
} from './texts.ts'
import type { CameLate, StuckResult } from './texts.ts'
import { CURRENT } from './versions.ts'

/**
 * File in the plan's `results/` with the teams the user stopped, one on each line: its id, a space, and the number of the
 * newest request then.
 */
export const STOPPED_FILE = 'STOPPED'

/** File in the plan's `results/` with what the user took as it was, by `workKey`, one on each line. */
export const AS_IT_IS_FILE = 'TAKEN-AS-IT-IS'

/** What the manager of a request says first. */
export interface TakeOnArguments {
  /** Id of a team, or a short name for a thing nobody has yet. */
  readonly thing?: string | undefined
  /** Id of the team whose thing the new one is a part of. */
  readonly within?: string | undefined
  /** How the words are taken, for whoever asked. */
  readonly understood: string
  /** Name of an agent at work that takes the request along. */
  readonly with?: string | undefined
  /** The answer, when the words only ask something. */
  readonly answer?: string | undefined
  /** Numbers of sentences that hold for all work from now on. */
  readonly holds?: readonly number[] | undefined
  /** Earlier sentences these words replace, such as `3.2`. */
  readonly replaced?: readonly string[] | undefined
  /** What the words say is to be stopped: ids of teams, names of agents and numbers of requests. */
  readonly stops?: readonly string[] | undefined
}

/** Opens requests and follows them. */
export interface Lines {
  /**
   * Take up what the user wrote.
   * @param current - the plan being worked on.
   * @param text - the words, or a command such as `/stop canyon`.
   * @param pictures - absolute paths of the pictures that came with them.
   * @returns what was done, as a sentence for whoever brought the words.
   * @throws Error with a text for the user when nothing was done.
   */
  take(current: Run, text: string, pictures: readonly string[]): Promise<string>
  /**
   * Act on what the manager of a request says the request is about.
   * @param current - the plan being worked on.
   * @param seat - the manager's place.
   * @param args - what it says.
   * @returns the answer.
   * @throws PlannedTeamsError `PLAN_REQUEST_OPEN` with what has to be mended.
   */
  takeOn(current: Run, seat: Seat, args: TakeOnArguments): Promise<Answer>
  /**
   * An agent asks for a change of the thing another team has.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   * @param team - id of the team that has the thing.
   * @param piece - what is asked.
   * @returns the number of the request.
   */
  readonly asked: (current: Run, seat: Seat, team: string, piece: Piece) => Promise<number>
  /**
   * An agent's post asks for something to be made or changed.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   * @param post - the post.
   * @returns the number of the request.
   */
  readonly needed: (current: Run, seat: Seat, post: Post) => Promise<number>
  /**
   * Expected results of an agent hold for all work from now on: they are kept in the rules file, and everybody is told.
   * @param current - the plan being worked on.
   * @param seat - the place of the agent that says so.
   * @param numbers - numbers of its expected results: sentences of its request, or what its goal of the plan says; what
   * its giver added to a piece is passed over.
   */
  readonly hold: (current: Run, seat: Seat, numbers: readonly number[]) => void
  /**
   * An agent has said which of its expected results nobody works on: for the manager of a request, whoever asked can
   * read it.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   */
  readonly leftOut: (current: Run, seat: Seat) => void
  /**
   * One agent makes what the user asked for a team for: the page says so.
   * @param current - the plan being worked on.
   * @param number - number of the request.
   * @param why - what its manager says about it.
   */
  readonly alone: (current: Run, number: number, why: string | undefined) => void
  /**
   * A part does not come into the whole, and nobody works for the team that makes the joining command.
   * @param current - the plan being worked on.
   * @param text - what that team has to know.
   * @param seat - the place whose hand-over holds the part.
   * @returns whether somebody is put to work on it.
   */
  ownerNeeded(current: Run, text: string, seat: Seat): boolean
  /**
   * A team's part has a new accepted version. When the team lies inside another one, that one is asked to take it in:
   * a manager at work on a goal of the plan there does it with its goal, otherwise a fresh one does.
   * @param current - the plan being worked on.
   * @param team - id of the team.
   * @param line - number of the user's request the work belongs to.
   * @param account - what the maker says it is.
   */
  versionIn(current: Run, team: string, line: number, account: string): void
  /**
   * Judges in a row left the same expected results of a request's task not reached: the user reads it on the page, and
   * an agent that waits for what it asked for gets a message.
   * @param current - the plan being worked on.
   * @param seat - the place of the request's manager.
   * @param times - how many judges.
   * @param stuck - the expected results, with what was found.
   */
  requestStuck(current: Run, seat: Seat, times: number, stuck: readonly StuckResult[]): void
  /**
   * Read back every request of a run that was stopped, and give each that is open a fresh manager.
   * @param current - the plan being worked on.
   * @param earlier - number of the newest request of earlier plans in this folder: they are not taken up.
   */
  resume(current: Run, earlier: number): Promise<void>
  /**
   * Whether anything asked for is still to come.
   * @param current - the plan being worked on.
   * @returns true while somebody works on a request or is about to.
   */
  busy(current: Run): boolean
}

const isOpen = ({ standing }: StoredRequest): boolean => isOpenState(standing.state)

/** Whether a request is open or waits for whoever asked. */
const isUnsettled = (stored: StoredRequest): boolean => isOpen(stored) || stored.standing.state === 'back'

/** What a request has to show: the user's sentences; for others what was said besides the words, or else the words. */
function expectedOf({ from, said, expected, text, pictures }: WorkRequest): string[] {
  const own = from === 'user' ? said.map(one => one.text) : expected
  if (own.length > 0) return [...own]
  const words = text.trim()
  return [words.length === 0 || (from === 'user' && pictures.length > 0) ? 'It is as what came with these words shows.' : words]
}

/** What a request still has to show, without the sentences of the user that newer words replaced; empty when nothing is left. */
function openOf(requests: readonly StoredRequest[], request: WorkRequest): string[] {
  // An agent asks another team for sentences of the user's request that its work belongs to.
  const words = requests.find(one => one.request.number === request.line)
  const gone = words?.request.said.filter(said => words.standing.gone.some(one => one.place === said.place)).map(said => said.text) ?? []
  return expectedOf(request).filter(text => !gone.includes(text))
}

/** Name of the manager that is the given one in a row for a request. */
function managerOf(request: number, count: number): string {
  return count === 1 ? `request-${request}` : `request-${request}-${count}`
}

/** The number of the request that somebody names, such as `3`, `#3` or `request 3`; NaN for anything else. */
function numberIn(what: string): number {
  return Number(/^(?:request[\s-]*)?#?(\d+)$/i.exec(what)?.[1])
}

function optional(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? ''
  return trimmed.length === 0 ? undefined : trimmed
}

/**
 * Create the requests.
 * @param colony - the shared state.
 * @param briefs - gathers what a manager is told about the thing it takes on.
 * @param starts - opens places, starts and ends the work of agents.
 * @param folders - gives a manager the folder it works in.
 * @param showing - writes the page.
 * @param others - the parts of the plugin that are created after this one: the board and the reviews.
 * @returns the functions.
 */
export function createLines(
  colony: Colony, briefs: Briefs, starts: Starts, folders: Folders, showing: Showing,
  others: { readonly board: () => Board; readonly reviews: () => Reviews; readonly pieces: () => Pieces },
): Lines {
  const { ctx, settings, note, tell } = colony
  const { partsDir, planDir } = settings
  const rules = createRules(colony)
  const lanes = createLanes()
  /** For each team whose part did not come into the whole: how often the team that joins was asked about it. */
  const ownerAsked = new Map<string | undefined, number>()
  /** How many managers this process has put to work on a request. */
  const tries = new WeakMap<WorkRequest, number>()
  const triesOf = (request: WorkRequest): number => tries.get(request) ?? 0
  /** Requests that are being stored: they count as open before they have a number. */
  let coming = 0

  const planFolder = (current: Run): { dir: string; shown: string } => ({ dir: current.dir, shown: planDir })
  const find = (current: Run, number: number | undefined): StoredRequest | undefined =>
    current.requests.find(one => one.request.number === number)
  const partOf = (current: Run, team: string): string | undefined => current.plan.teams.find(one => one.id === team)?.part
  /** Agents at work that have their task or are about to get it. */
  const working = (): Seat[] => [...colony.seats.values()].filter(seat => isAtWork(seat) && hasBegun(seat))

  /** Tell an agent what its first message does not say: one that has not begun yet reads it right after that message. */
  const inform = (seat: Seat, text: string): void => {
    if (hasBegun(seat)) tell(seat, text)
    else seat.unsent.push(text)
  }

  const change = (current: Run, number: number, patch: Partial<RequestStanding>): void => {
    const index = current.requests.findIndex(one => one.request.number === number)
    const stored = current.requests[index]
    /* v8 ignore next -- a request is never taken out of the list */
    if (stored === undefined) return
    const standing = { ...stored.standing, ...patch }
    current.requests[index] = { request: stored.request, standing }
    saveStanding(current.dir, number, standing).catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: the standing of request ${number} was not kept: ${messageOf(error)}`)
    })
    showing.page(current)
    current.changed.notify()
  }

  /** What a request asks for, as its manager and whoever takes it along are given it. */
  const taskOf = (current: Run, { from, text, post }: WorkRequest): string => {
    const words = text.trim().length === 0 ? '(No words, only what came with them.)' : text
    const asked = from === 'user' && post !== undefined ? current.posts.get(post) : undefined
    return asked === undefined ? words : `${words}\n\n${answersText(asked)}`
  }

  /** The requests of the user that an agent works on: the one its work belongs to, and those it or anybody above it takes along. */
  const requestsOf = (current: Run, seat: Seat): StoredRequest[] => {
    const names = withAbove(seat).map(one => one.name)
    return current.requests.filter(({ request, standing }) => request.from === 'user'
      && (request.number === seat.line || (standing.state === 'given-on' && names.some(name => name === standing.with))))
  }

  /** Nothing comes of a request: whoever waits for it hears of it, and the post it came from is closed. */
  const notComing = (current: Run, { number, from, text, post }: WorkRequest, reason: string): void => {
    if (from === 'agent' && post !== undefined) current.posts.close(post, `not coming: ${reason}`)
    for (const seat of colony.seats.values()) {
      if (!seat.awaits.delete(`request ${number}`)) continue
      colony.report(seat, notComingText({ number, text: firstLine(text), reason, divide: seat.role === 'manager' ? settings.tools.divide : undefined }), false)
    }
  }

  /** Something came after whoever asked for it was done: whoever has that work now puts it in. */
  const putIn = (current: Run, late: CameLate, asker: Seat, line: number): void => {
    const above = aboveOf(asker).findLast(isAtWork)
    if (above !== undefined) {
      tell(above, lateText(late))
      return
    }
    ask(current, {
      from: 'program', by: undefined, post: undefined, line, about: asker.team, bring: [], text: lateText(late), expected: [lateResult(late)],
    }, undefined).catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: nobody could be asked to put in what request ${late.number} made: ${messageOf(error)}`)
    })
  }

  /** The folder with the newest version of a thing; undefined when it has none. */
  const newestOf = (current: Run, thing: string | undefined): string | undefined => thing !== undefined && current.whole.entries.has(thing)
    ? `${partsDir}/${thing}/${CURRENT}`
    : undefined

  /** What a request asks for is made; `folder` names where it is when it is in no version of the thing yet. */
  const done = (current: Run, number: number, account: string, folder?: string): void => {
    change(current, number, { state: 'done', reason: undefined, made: account })
    const stored = find(current, number)
    /* v8 ignore next -- a request is never taken out of the list */
    if (stored === undefined) return
    const { request, standing: { thing } } = stored
    if (request.from === 'agent' && request.post !== undefined) current.posts.close(request.post, `done with request ${number}`)
    const dir = folder ?? newestOf(current, thing)
    const asker = [...colony.seats.values()].findLast(seat => seat.name === request.by)
    for (const seat of colony.seats.values()) {
      const waited = seat.awaits.delete(`request ${number}`)
      // Whoever asked can have been told that it is not coming, or to go on without it.
      if (!waited && (seat !== asker || !isAtWork(seat))) continue
      colony.report(seat, gotText({ number, text: firstLine(request.text), account, dir }), false)
    }
    // What a manager gave another team to change is that team's own thing: only what a post asked for goes into the asker's.
    if (request.by !== undefined && request.post !== undefined) {
      // One from before a restart has no place, and only managers of goals and requests got somebody in theirs then.
      const heir = heirOf(colony, asker?.name ?? request.by.replace(/\/.*/su, ''))
      const late = { by: request.by, number, text: firstLine(request.text), account, dir, isBefore: heir !== undefined }
      if (heir !== undefined) inform(heir, lateText(late))
      else if (asker?.state === 'accepted' && asker.team !== undefined && asker.team !== thing
        && request.line > (current.teams.get(asker.team)?.closed ?? -1)) putIn(current, late, asker, request.line)
    }
    // A hand-over may wait for what this request was to mend in the whole.
    if (thing !== undefined && thing === current.plan.whole?.owner) wholeMoved(current)
  }

  /** A request could not be reached and waits for whoever asked. */
  const back = (current: Run, number: number, reason: string): void => {
    change(current, number, { state: 'back', reason })
    const stored = find(current, number)
    /* v8 ignore next -- a request is never taken out of the list */
    if (stored === undefined) return
    notComing(current, stored.request, reason)
    if (stored.standing.thing !== undefined && stored.standing.thing === current.plan.whole?.owner) wholeMoved(current)
  }

  /** What becomes of a request follows from what comes of its newest manager, the one with this number. */
  const follow = (current: Run, seat: Seat, number: number, managers: number): void => {
    void seat.outcome.promise.then((outcome) => {
      const now = find(current, number)
      // It has been answered, given on or stopped by the user, or another manager has it by now.
      if (now === undefined || now.standing.managers !== managers || (now.standing.state !== 'looking' && now.standing.state !== 'at-work')) return
      if (outcome.kind === 'accepted') done(current, number, outcome.account)
      else if (!outcome.final && triesOf(now.request) < settings.goalAttempts) begin(current, number)
      else back(current, number, outcome.reason)
    })
  }

  // A message brought a manager back whose request had come back to whoever asked: the request is at work again.
  colony.onBack.push((current, seat) => {
    const stored = find(current, seat.request)
    if (stored?.standing.state !== 'back') return
    const { request: { number }, standing: { managers } } = stored
    seat.outcome = Promise.withResolvers()
    change(current, number, { state: seat.team === undefined ? 'looking' : 'at-work', reason: undefined })
    follow(current, seat, number, managers)
  })

  /** Put a fresh manager to work on a request. */
  const begin = (current: Run, number: number): void => {
    const stored = find(current, number)
    if (stored === undefined || current.over.aborted) return
    const { request, standing } = stored
    const expected = openOf(current.requests, request)
    if (expected.length === 0) {
      end(current, number, 'newer words replaced all of it')
      return
    }
    const managers = standing.managers + 1
    tries.set(request, triesOf(request) + 1)
    const team = [standing.thing, request.about].find(id => id !== undefined && current.plan.teams.some(one => one.id === id))
    const had = [...colony.seats.values()].filter(one => one.request === number)
    const seat = starts.open({
      role: 'manager',
      giver: undefined,
      called: managerOf(number, managers),
      team,
      request: number,
      line: request.line,
      task: taskOf(current, request),
      pictures: request.pictures,
      expected,
      before: managers === 1
        ? undefined
        : {
          names: Array.from({ length: managers - 1 }, (_, index) => managerOf(number, index + 1)),
          findings: had.flatMap(one => stillOpen(one.open, one.expected)),
        },
    })
    starts.succeed(current, had, seat)
    seat.asIs = current.asIs.has(workKey(seat))
    for (const { place, text } of request.said) {
      if (standing.rules.includes(place) && expected.includes(text)) seat.given.elsewhere.add(expected.indexOf(text) + 1)
    }
    change(current, number, { state: team === undefined ? 'looking' : 'at-work', thing: team, managers, with: undefined, reason: undefined, left: [], made: undefined, alone: undefined })
    follow(current, seat, number, managers)
    starts.launch(seat, async () => {
      await folders.give(current, seat, `r${number}`)
      // The user stopped the request while the folder was being made.
      if (isOver(seat)) return
      change(current, number, { folder: seat.folder })
      await starts.start(current, seat)
    })
  }

  /** Keep a request. */
  const keep = async (current: Run, draft: RequestDraft, pictures: readonly string[]): Promise<WorkRequest> => {
    coming += 1
    try {
      const request = await storeRequest(planFolder(current), draft, pictures)
      current.requests.push({ request, standing: FRESH_STANDING })
      return request
    } finally {
      coming -= 1
    }
  }

  /** Words come to an agent at work besides its task: they join its expected results, except those it has already. */
  const giveAlong = (current: Run, seat: Seat, request: WorkRequest): void => {
    const asked = openOf(current.requests, request)
    const brought = [...seat.along.values()].flat()
    const added = asked.filter(text => !seat.expected.includes(text))
    const from = seat.expected.length + 1
    // Even with nothing added this is a new list: a judge at work then finds that the task has changed.
    seat.expected = [...seat.expected, ...added]
    seat.open.push(...added.map(() => []))
    // A sentence that two requests ask for belongs to both: it goes when neither asks for it any more.
    seat.along.set(request.number, asked.filter(text => added.includes(text) || brought.includes(text)))
    seat.pictures = [...seat.pictures, ...request.pictures.filter(path => !seat.pictures.includes(path))]
    seat.asked = false
    void colony.goals.mark(seat, { kind: 'edit' })
    note(seat, `Takes request ${request.number} along`, request.text)
    inform(seat, alongText({
      number: request.number, text: taskOf(current, request), by: request.by, user: request.from === 'user', pictures: request.pictures,
    }, added, from))
  }

  /**
   * Ask for something on behalf of an agent or the program. What is asked of a thing for which another such request
   * is at work is taken along there, and the part of an inner team also with a goal of the plan.
   */
  const ask = async (current: Run, draft: Omit<RequestDraft, 'at' | 'team' | 'said'>, asker: Seat | undefined): Promise<number> => {
    const request = await keep(current, { ...draft, at: new Date().toISOString(), team: false, said: undefined }, [])
    const { number, about, bring } = request
    // The user stopped the work it belongs to while it was being stored: it ends as what was asked for before does.
    if (find(current, request.line)?.standing.state === 'stopped') {
      end(current, number, 'the user stopped it')
      return number
    }
    asker?.awaits.add(`request ${number}`)
    const inner = bring.some(team => outerTeam(team) === about)
    const taker = about === undefined
      ? undefined
      // One above the asker waits for the asker: the two would wait for each other.
      : managersOf(colony, about).findLast(seat => (asker === undefined || seat !== topOf(asker))
        && (seat.request === undefined ? inner : find(current, seat.request)?.request.from !== 'user'))
    if (taker === undefined) begin(current, number)
    else {
      change(current, number, { state: 'given-on', thing: about, with: taker.name })
      giveAlong(current, taker, request)
    }
    return number
  }

  /** Take a sentence out of what an agent and everybody who works for it have to show. */
  const strike = (current: Run, seat: Seat, text: string): void => {
    const number = seat.expected.indexOf(text) + 1
    if (number === 0) return
    const shifted = (numbers: Iterable<number>): number[] =>
      [...numbers].filter(one => one !== number).map(one => one > number ? one - 1 : one)
    seat.expected = seat.expected.toSpliced(number - 1, 1)
    seat.open.splice(number - 1, 1)
    seat.asked = false
    const { left, elsewhere } = seat.given
    const whys = [...left].filter(([one]) => one !== number)
    left.clear()
    for (const [one, why] of whys) left.set(one > number ? one - 1 : one, why)
    const placed = shifted(elsewhere)
    elsewhere.clear()
    for (const one of placed) elsewhere.add(one)
    for (const piece of seat.given.pieces.values()) {
      const had = piece.answers
      piece.answers = shifted(had)
      strike(current, piece, text)
      // What it was given to show of its own was asked of it for the sentences it answered.
      const isFor = piece.expected.length > 0 && (piece.answers.length > 0 || had.length === 0 || piece.along.size > 0)
      if (!isFor && !isOver(piece)) starts.end(current, piece, 'Nothing it was asked for is wanted any more.')
    }
    if (seat.expected.length > 0) void colony.goals.mark(seat, { kind: 'edit' })
  }

  /** Earlier sentences no longer hold, because newer words replace them. */
  const replaceWords = (current: Run, by: WorkRequest, gone: readonly Said[]): void => {
    for (const { request: number, place, text } of gone) {
      const stored = find(current, number)
      /* v8 ignore next -- a request is never taken out of the list */
      if (stored === undefined) continue
      change(current, number, { gone: [...stored.standing.gone, { place, by: by.number }] })
      const isRule = stored.standing.rules.includes(place)
      /** Who takes along that request, or what its agents asked other teams for. */
      const takers = current.requests.filter(one => one.request.line === number && one.standing.state === 'given-on').map(one => one.standing.with)
      /** Whether an agent works on that request: for its manager, or for whoever takes it along. */
      const worksOnIt = (seat: Seat): boolean => isAtWork(seat)
        && (seat.line === number || withAbove(seat).some(one => takers.includes(one.name)))
      /** Whether an agent has the sentence for another request too: its own, or one it takes along. */
      const keepsIt = (seat: Seat): boolean => {
        const chain = withAbove(seat)
        return current.requests.some(({ request }) => request.line !== number
          && chain.some(one => one.request === request.number || one.along.has(request.number))
          && openOf(current.requests, request).includes(text))
      }
      for (const seat of [...colony.seats.values()]) {
        if (!worksOnIt(seat) || keepsIt(seat)) continue
        if (seat.expected.includes(text) && seat.giver?.expected.includes(text) !== true) strike(current, seat, text)
      }
      for (const seat of [...colony.seats.values()].filter(isAtWork)) {
        // The manager that says so knows.
        if (seat.request === by.number) continue
        if (!worksOnIt(seat)) {
          if (isRule) tell(seat, ruleGoneText({ gone: text, by }))
          continue
        }
        // The first message of whoever takes the words along does not say so: the words come right after it.
        const told = takers.includes(seat.name) ? inform : tell
        told(seat, replacedText({ gone: text, by, expected: seat.expected }))
      }
      // The request, and what its agents asked other teams for: nobody works on what has nothing left to show.
      for (const { request } of current.requests.filter(one => one.request.line === number)) {
        const now = find(current, request.number)
        // Its manager goes on with the words it took along since.
        const goesOn = working().some(seat => seat.request === request.number && seat.along.size > 0)
        if (now !== undefined && isUnsettled(now) && !goesOn && openOf(current.requests, request).length === 0) {
          end(current, request.number, `newer words in request ${by.number} replaced all of it`)
        }
      }
    }
    rules.change(current, text => withoutRules(text, gone))
  }

  /** End the work on a request, and on what agents asked for in that work. */
  const end = (current: Run, number: number, reason: string | undefined): void => {
    const stored = find(current, number)
    /* v8 ignore next -- a request is never taken out of the list */
    if (stored === undefined) return
    const { request, standing } = stored
    const why = reason ?? 'the user stopped it'
    change(current, number, { state: 'stopped', reason })
    for (const seat of [...colony.seats.values()]) {
      if (seat.request !== number || isOver(seat)) continue
      starts.end(current, seat, reason ?? 'The user stopped it.')
      seat.outcome.resolve({ kind: 'stopped', reason: why, final: true })
    }
    // One that still waits for a place has the words too.
    const taker = standing.state === 'given-on'
      ? [...colony.seats.values()].find(seat => seat.name === standing.with && isAtWork(seat))
      : undefined
    const added = taker?.along.get(number)
    if (taker !== undefined && added !== undefined) {
      taker.along.delete(number)
      const had = taker.expected
      const others = [...taker.along.values()].flat()
      const gone = added.filter(text => !others.includes(text))
      const isGone = (text: string): boolean => gone.includes(text)
      const below = working().filter(seat => aboveOf(seat).includes(taker) && seat.expected.some(isGone))
      for (const text of gone) strike(current, taker, text)
      const { text } = request
      const notWanted = (expected: readonly string[]): string => notWantedText({ number, text: firstLine(text), reason: why, expected })
      for (const seat of below) tell(seat, notWanted(seat.expected))
      // What these agents asked other teams for because of these words alone is not wanted either.
      for (const other of [...current.requests]) {
        const { by, from, expected } = other.request
        if (from !== 'agent' || !isUnsettled(other) || !expected.some(isGone) || expected.some(text => taker.expected.includes(text))) continue
        const asker = [...colony.seats.values()].findLast(seat => seat.name === by)
        if (asker !== undefined && withAbove(asker).includes(taker)) end(current, other.request.number, why)
      }
      if (taker.expected.length === 0 && taker.request !== undefined) end(current, taker.request, why)
      // One whose words were replaced has been told which and by what.
      if (added.length === 0 || added.some(text => had.includes(text))) inform(taker, notWanted(taker.expected))
    }
    notComing(current, request, why)
    // A hand-over may wait for what it was to mend in the whole: nobody else is asked for that now.
    if ((standing.thing ?? request.about) === current.plan.whole?.owner) {
      for (const team of request.bring) ownerAsked.set(team, settings.goalAttempts)
      wholeMoved(current)
    }
    if (request.from !== 'user') return
    for (const other of [...current.requests]) {
      if (other.request.from !== 'user' && other.request.line === number && isUnsettled(other)) end(current, other.request.number, why)
    }
  }

  /** Keep sentences in the rules file, and tell everybody at work. */
  const holdRules = (current: Run, number: number | undefined, said: readonly Said[], but: Seat): void => {
    rules.change(current, text => withRules(text, said))
    const text = holdsText({ number, sentences: said.map(one => one.text), file: settings.rulesFile })
    for (const seat of working()) if (seat !== but) tell(seat, text)
  }

  const holdPlaces = (current: Run, request: WorkRequest, places: readonly number[], but: Seat): void => {
    const stored = find(current, request.number)
    const said = request.said.filter(one => places.includes(one.place))
    if (stored === undefined || said.length === 0) return
    change(current, request.number, { rules: [...new Set([...stored.standing.rules, ...said.map(one => one.place)])] })
    holdRules(current, request.number, said, but)
  }

  /** A place of the program is done without a hand-over: its request was answered or given on. */
  const leave = (seat: Seat): void => {
    seat.state = 'accepted'
    void colony.goals.mark(seat, { kind: 'complete' })
    seat.outcome.resolve({ kind: 'accepted', account: '' })
    colony.settled(seat)
  }

  /** Put a team for a thing nobody has yet into the plan; its folder and its file are still to be made. */
  const enterTeam = (current: Run, id: string, request: WorkRequest, text: string): string | undefined => {
    const { plan } = current
    const { teams, whole } = plan
    const outer = outerTeam(id)
    const near = [outer, whole?.owner].map(team => team === undefined ? undefined : partOf(current, team)).find(path => path !== undefined)
    const beside = near === undefined ? 'work' : dirname(near)
    const wanted = join(beside, id.replaceAll('/', '-')).replaceAll('\\', '/')
    let part = whole === undefined ? undefined : wanted
    /** A team that has not started yet has no folder on disk. */
    const isTaken = (path: string): boolean => existsSync(join(current.folder, path))
      || [partsDir, ...teams.map(team => team.part)].some(folder => folder !== undefined && isWithin(folder, path))
    for (let count = 2; part !== undefined && isTaken(part); count += 1) part = `${wanted}-${count}`
    const at = outer === undefined ? teams.length : teams.findLastIndex(team => isWithin(team.id, outer)) + 1
    current.plan = { ...plan, teams: teams.toSpliced(at, 0, { id, text, goals: [], part, request: request.number }) }
    return part
  }

  /** The folder of the thing a team's own is a part of: its newest version, or its work folder while it has none. */
  const outerFolder = (current: Run, id: string): string | undefined => {
    const outer = outerTeam(id)
    if (outer === undefined) return undefined
    const newest = current.whole.entries.get(outer)?.version
    return newest === undefined ? partOf(current, outer) : `${partsDir}/${outer}/${newest}`
  }

  /** Make the folder of a new team, which starts from the thing the team's own is a part of, and the team's file. */
  const makeTeam = async (current: Run, id: string, part: string | undefined, request: WorkRequest, text: string): Promise<void> => {
    if (part !== undefined) await folders.open(current, id, part, outerFolder(current, id))
    // Once this work has ended the next one may have read the plan already, and would not know of the team.
    current.over.throwIfAborted()
    // The folder has its file as soon as it is there: a plan with a team without one could not be read again. One whose
    // name starts with a point is no team's.
    const folder = join(current.dir, teamFolder(id))
    const making = join(dirname(folder), `.${basename(folder)}`)
    await rm(making, { recursive: true, force: true })
    await mkdir(making, { recursive: true })
    await writeFile(join(making, 'TEAM.md'), teamFileText({ part, request: request.number, text }))
    await rename(making, folder)
    await keepTeam(current.dir, teamFolder(id))
  }

  /** Whether an agent's work ends too when what the user names is stopped. */
  const endsToo = (seat: Seat, what: string): boolean => {
    const { team, request, line } = topOf(seat)
    if (team !== undefined && isWithin(team, what)) return true
    const named = [...colony.seats.values()].find(one => one.name === what && isAtWork(one))
    const stopped = named === undefined ? undefined : answersFor(named)
    if (stopped !== undefined && withAbove(seat).includes(stopped)) return true
    // What agents asked for in the work on a request ends with that request.
    return [request, line].includes(stopped?.request ?? numberIn(what))
  }

  /** Read what a manager says its request is about, with everything that has to be mended. */
  const reading = (current: Run, seat: Seat, stored: StoredRequest, args: TakeOnArguments): {
    readonly problems: readonly string[]
    readonly thing: { readonly id: string; readonly isNew: boolean } | undefined
    readonly taker: Seat | undefined
    readonly gone: readonly Said[]
    readonly stops: readonly string[]
  } => {
    const { request } = stored
    const { teams } = current.plan
    const [thing, within, taken, answer] = [args.thing, args.within, args.with, args.answer].map(optional)
    const holds = args.holds ?? []
    const problems: string[] = []
    const allHold = seat.expected.length > 0 && seat.expected.every((_text, index) => holds.includes(index + 1))
    const given = [thing, taken, answer].filter(one => one !== undefined).length
    const stops = listed(args.stops)
    if (stops.length > 0 && request.from !== 'user') problems.push('`stops` is for words of the user: the work of others ends only when they say so')
    for (const what of stops) {
      const other = find(current, numberIn(what))
      const isThere = other !== undefined
        ? other.request.number < request.number && isUnsettled(other)
        : teams.some(team => isWithin(team.id, what))
          || [...colony.seats.values()].some(one => one !== seat && one.name === what && isAtWork(one))
      if (!isThere) problems.push(`\`stops\` names ${JSON.stringify(what)}, and there is no team, no earlier open request and no other agent at work of that name`)
    }
    if (given === 0 && !allHold && stops.length === 0) problems.push('name in `thing` what the words are about, or in `with` who takes them along, or give the `answer` when they only ask something')
    if (given > 1) problems.push('give only one of `thing`, `with` and `answer`')
    const { length } = args.understood.trim()
    if (length === 0) problems.push('`understood` is empty: say how you take the words')
    if (length > settings.limits.teamChars) problems.push(`\`understood\` has ${length} characters, and ${settings.limits.teamChars} is the most: say it in one or two sentences`)
    const outside = holds.filter(number => request.said.every(said => said.text !== seat.expected[number - 1]))
    if (outside.length > 0) problems.push(`\`holds\` names ${outside.join(', ')}, and the request has no such sentence`)
    // Only newer words of the user replace words of the user.
    const known = request.from !== 'user'
      ? []
      : current.requests.filter(one => one.request.from === 'user' && one.request.number < request.number).flatMap(one => one.request.said)
    const keys = listed(args.replaced)
    const unknown = keys.filter(key => known.every(said => saidKey(said) !== key))
    if (unknown.length > 0) problems.push(`\`replaced\` names ${unknown.join(', ')}, and no earlier request has such a sentence`)
    const taker = taken === undefined ? undefined : working().find(one => one.name === taken && one !== seat)
    if (taken !== undefined && taker === undefined) problems.push(`\`with\` names ${JSON.stringify(taken)}, and nobody of that name is at work`)
    if (taker !== undefined && stops.some(what => endsToo(taker, what))) problems.push(`\`stops\` ends the work of ${JSON.stringify(taken)}, which \`with\` names: name the thing in \`thing\` instead`)
    if (request.team && !seat.sentBack && thing === undefined && (taker !== undefined || answer !== undefined || allHold)) {
      seat.sentBack = true
      problems.push(taker === undefined
        ? 'you were asked for a team: look once more whether these words really ask for nothing to be made, and call again with the same if they do not'
        : 'you were asked for a team of its own: look once more whether the work under way really covers these words, and call again with the same if it does')
    }
    const gone = known.filter(said => keys.includes(saidKey(said)))
    if (thing === undefined) return { problems, thing: undefined, taker, gone, stops }
    // A thing inside another is named alone, or with everything around it, as the lists name it.
    const path = within === undefined || thing.startsWith(`${within}/`) ? thing : `${within}/${thing}`
    const id = [path, ...thing.includes('/') ? [thing] : []].find(one => teams.some(team => team.id === one))
    if (id !== undefined) return { problems, thing: { id, isNew: false }, taker, gone, stops }
    const outer = outerTeam(path)
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (outer !== undefined && teams.every(team => team.id !== outer)) problems.push(`there is no team ${JSON.stringify(outer)}, so nothing can be opened inside it`)
    if (!TEAM_FOLDER.test(name) || TAKEN_NAMES.includes(name)) {
      problems.push(`there is no team ${JSON.stringify(path)}, and a new one cannot be called ${JSON.stringify(name)}: a name takes lower-case letters, digits and hyphens, starts with a letter, has at most 24 characters and is none of ${TAKEN_NAMES.join(', ')}`)
    }
    return { problems, thing: { id: path, isNew: true }, taker, gone, stops }
  }

  const takeOn = async (current: Run, seat: Seat, args: TakeOnArguments): Promise<Answer> => {
    const stored = find(current, seat.request)
    if (stored === undefined || seat.team !== undefined || isOver(seat)) {
      throw new PlannedTeamsError(`${settings.tools.takeOn} is for the manager of a request, before it has said what the request is about.`, 'PLAN_REQUEST_OPEN')
    }
    const { request } = stored
    const { problems, thing, taker, gone, stops } = reading(current, seat, stored, args)
    if (problems.length > 0) throw new PlannedTeamsError(takeOnProblemsText(problems), 'PLAN_REQUEST_OPEN')
    const understood = args.understood.trim()
    // A manager knows the sentences by their numbers among its expected results, which change when one is replaced.
    const held = (args.holds ?? []).map(number => seat.expected[number - 1])
    const holds = request.said.filter(said => held.includes(said.text)).map(said => said.place)
    for (const what of stops) {
      try {
        stop(current, what, request.number - 1)
      } catch (_alreadyOver) {
        // `reading` found every one of them at work, so this one ended with another that is named before it.
      }
    }
    const along = taker !== undefined && !isOver(taker) ? taker : undefined
    if (along !== undefined) {
      change(current, request.number, { state: 'given-on', with: along.name, thing: along.team, answer: understood })
      giveAlong(current, along, request)
      for (const seat of working()) {
        if (seat !== along && !aboveOf(seat).includes(along)) continue
        // It would wait for an end that waits for its own work.
        const waited = seat.awaits.delete(`request ${request.number}`)
        if (seat === along) continue
        if (waited) {
          colony.report(seat, notComingText({
            number: request.number, text: firstLine(request.text), reason: `${JSON.stringify(along.name)} makes it with its own task, once yours is done`,
            divide: seat.role === 'manager' ? settings.tools.divide : undefined,
          }), false)
        } else if (request.from === 'user') tell(seat, alsoAskedText(request))
      }
    }
    if (gone.length > 0) replaceWords(current, request, gone)
    if (holds.length > 0) {
      holdPlaces(current, request, holds, seat)
      for (const { place, text } of request.said) {
        if (holds.includes(place) && seat.expected.includes(text)) seat.given.elsewhere.add(seat.expected.indexOf(text) + 1)
      }
    }
    if (along !== undefined) {
      leave(seat)
      return { text: givenAlongText(along.name), ends: true }
    }
    if (thing === undefined) {
      const answer = optional(args.answer) ?? understood
      change(current, request.number, { state: 'answered', answer })
      if (request.from === 'agent' && request.post !== undefined) current.posts.close(request.post, `answered with request ${request.number}`)
      for (const one of colony.seats.values()) {
        if (one.awaits.delete(`request ${request.number}`)) {
          colony.report(one, answeredText({ number: request.number, text: firstLine(request.text), answer }), false)
        }
      }
      leave(seat)
      return { text: ANSWERED_TEXT, ends: true }
    }
    const { id, isNew } = thing
    // Known at once, so that a stop of the thing, or of what is around it, ends this too while the folder is being made.
    const part = isNew ? enterTeam(current, id, request, understood) : undefined
    seat.team = id
    change(current, request.number, { state: 'at-work', thing: id, answer: understood })
    try {
      if (isNew) await makeTeam(current, id, part, request, understood)
      await folders.give(current, seat, `r${request.number}`)
    } catch (error: unknown) {
      if (isNew) current.plan = { ...current.plan, teams: current.plan.teams.filter(team => team.id !== id) }
      if (!isOver(seat)) {
        seat.team = undefined
        change(current, request.number, { state: 'looking', thing: undefined })
      }
      throw error
    }
    // The user stopped it while the folder was being made.
    if (isOver(seat)) return { text: NOT_WANTED_TEXT, ends: true }
    change(current, request.number, { folder: seat.folder })
    if (request.from === 'user') {
      for (const other of working()) {
        if (other !== seat && other.team !== undefined && isWithin(other.team, id)) tell(other, alsoAskedText(request))
      }
    }
    note(seat, 'Took it on', `Team: ${id}${isNew ? ' (new)' : ''}\nHow the words are taken: ${understood}`)
    const brief = await briefs.brief(current, seat)
    seat.base = brief.whole?.newest?.version
    return { text: takenOnText(brief, { team: id, isNew, divide: settings.tools.divide }, partsDir), ends: false }
  }

  // Whoever took a request along is done, or has ended with it open.
  colony.onSettled.push((seat) => {
    const current = colony.run
    if (current === undefined) return
    for (const { request, standing } of [...current.requests]) {
      if (standing.state !== 'given-on' || standing.with !== seat.name) continue
      // What the user takes as it is does not have the part of an inner team that it was to take in.
      // One that handed nothing over only answered or gave on words of its own.
      if (seat.state !== 'accepted' || seat.result === undefined || (seat.asIs && request.bring.length > 0)) begin(current, request.number)
      // The user has what they asked for once the work that a piece is a part of is there.
      else if (request.from === 'user' && seat.giver !== undefined) change(current, request.number, { with: seat.giver.name })
      // A piece makes no version: what it made is in the folder it worked in until the work it is a part of is there.
      else done(current, request.number, seat.result, seat.giver === undefined ? undefined : topOf(seat).folder)
    }
  })

  /** Why nobody works on an expected result: what its agent said, or whoever the agent has the whole task from. */
  const whyLeft = (seat: Seat, text: string): string | undefined =>
    seat.given.left.get(seat.expected.indexOf(text) + 1) ?? (seat.giver?.given.only === seat ? whyLeft(seat.giver, text) : undefined)

  /** Whether an agent has all of a request and not only a piece of it. */
  const hasAll = (seat: Seat, taker: string | undefined): boolean =>
    seat.giver === undefined || seat.name === taker || (seat.giver.given.only === seat && hasAll(seat.giver, taker))

  const leftOut = (current: Run, seat: Seat): void => {
    for (const { request: { number, said }, standing } of requestsOf(current, seat)) {
      if (hasAll(seat, standing.with)) change(current, number, {
        left: said.flatMap(({ place, text }) => {
          const why = whyLeft(seat, text)
          return why === undefined ? [] : [{ place, why }]
        }),
      })
    }
  }

  /**
   * End everything the user names: a team with the teams inside it, a request, or one agent. Of the work on a team only
   * what the user asked for up to the request `upTo` ends: newer words hold.
   */
  const stop = (current: Run, what: string, upTo: number): string => {
    const teams = current.plan.teams.filter(team => isWithin(team.id, what))
    if (teams.length > 0) {
      const within = (id: string | undefined): boolean => id !== undefined && teams.some(team => team.id === id)
      for (const team of teams) {
        // A team that was just added has no state yet, and its first goal would start all the same.
        const state = current.teams.get(team.id) ?? teamRun(team.id, firstOpen(current, team), true)
        current.teams.set(team.id, state)
        state.ended = true
        state.closed = upTo
        state.stopped = 'the user stopped it'
      }
      colony.records.append(join(current.dir, 'results', STOPPED_FILE), `${what} ${upTo}\n`)
      for (const stored of [...current.requests]) {
        const { request, standing } = stored
        if (request.line <= upTo && isUnsettled(stored) && within(standing.thing ?? request.about)) end(current, request.number, undefined)
      }
      for (const seat of [...colony.seats.values()]) {
        if (seat.giver !== undefined || isOver(seat) || seat.line > upTo || !within(seat.team)) continue
        starts.end(current, seat, 'The user stopped it.')
        seat.outcome.resolve({ kind: 'stopped', reason: 'the user stopped it', final: true })
      }
      wholeMoved(current)
      return `Stopped: ${teams.map(team => team.id).join(', ')}.`
    }
    const stored = find(current, numberIn(what))
    if (stored !== undefined) {
      const { request: { number }, standing } = stored
      if (!isUnsettled(stored)) {
        const rule = standing.rules.length === 0 ? '' : '; what it says for all work holds until newer words take it back'
        throw /* plain-error: the caller gives this text back to the user. */ new Error(`nothing was stopped: request ${number} is ${standingText(standing)}${rule}`)
      }
      end(current, number, undefined)
      return `Stopped: request ${number}.`
    }
    const named = [...colony.seats.values()].find(one => one.name === what && isAtWork(one))
    if (named === undefined) throw /* plain-error: the caller gives this text back to the user. */ new Error(`nothing was stopped: there is no team, request or agent at work called ${JSON.stringify(what)}`)
    // The one piece that is the whole task of its giver goes with that task.
    const seat = answersFor(named)
    const { giver, request } = seat
    if (giver === undefined && request !== undefined) {
      end(current, request, undefined)
      return `Stopped: request ${request}, which ${named.name} was at work on.`
    }
    starts.end(current, seat, 'The user stopped it.')
    if (giver === undefined) {
      seat.outcome.resolve({ kind: 'stopped', reason: 'the user stopped it', final: true })
      return `Stopped: ${seat.name}. A planner can give its goal to somebody else; \`/stop ${seat.team}\` ends the work on that team's thing for good.`
    }
    const others = [...giver.given.pieces.values()].filter(piece => piece !== seat && (isAtWork(piece) || piece.state === 'accepted'))
    const alone = seat.answers.filter(number => others.every(piece => !piece.answers.includes(number)))
    for (const number of alone) giver.given.left.set(number, 'the user stopped the work on it')
    leftOut(current, giver)
    colony.report(giver, stoppedByUserText(seat.name, alone), false)
    return `Stopped: ${seat.name}.`
  }

  /** The user takes what is there as finished. */
  const acceptIt = (current: Run, what: string): string => {
    const number = numberIn(what)
    const seat = [...colony.seats.values()].findLast(one => one.giver === undefined && isAtWork(one) && one.team !== undefined
      && (one.name === what || one.team === what || one.request === number || workKey(one) === what))
    if (seat === undefined) {
      const stored = find(current, number)
      throw /* plain-error: the caller gives this text back to the user. */ new Error(stored === undefined
        ? `nothing was accepted: nobody is at work on a team, goal or request called ${JSON.stringify(what)}`
        : `nothing was accepted: request ${number} is ${standingText(stored.standing)}`)
    }
    if (seat.folder !== undefined && !existsSync(join(current.folder, seat.folder))) {
      throw /* plain-error: the caller gives this text back to the user. */ new Error(`nothing was accepted: ${seat.name} has made nothing yet, there is no folder \`${seat.folder}/\``)
    }
    const key = workKey(seat)
    current.asIs.add(key)
    colony.records.append(join(current.dir, 'results', AS_IT_IS_FILE), `${key}\n`)
    others.reviews().takeAsIs(current, seat)
    return `What ${seat.name} has now is taken as it is. If it does not go together with the other parts, ${seat.name} puts that right first.`
  }

  return {
    async take(current, text, pictures) {
      const line = readUserLine(text)
      const draft: Omit<RequestDraft, 'text' | 'team'> = { at: new Date().toISOString(), from: 'user', by: undefined, post: undefined, line: undefined, about: undefined, bring: [], said: undefined }
      switch (line.kind) {
        case 'request': {
          // The page names pieces that one agent has although they are several things.
          const named = line.text.trim()
          const answer = line.team && pictures.length === 0 ? others.pieces().asTeam(current, named) : undefined
          if (answer !== undefined) return answer
          const looking = working().filter(seat => seat.request !== undefined && seat.team === undefined)
          const request = await keep(current, { ...draft, team: line.team, text: line.text }, pictures)
          for (const seat of looking) tell(seat, furtherText(request))
          begin(current, request.number)
          return `Request ${request.number} is taken up.`
        }
        case 'stop':
          return stop(current, line.what, Math.max(0, ...current.requests.map(({ request }) => request.number)))
        case 'accept':
          return acceptIt(current, line.what)
        case 'answer': {
          const asked = current.posts.get(line.post)
          if (asked === undefined) throw /* plain-error: the caller gives this text back to the user. */ new Error(`there is no post ${line.post}`)
          const folder = `posts/${String(line.post).padStart(4, '0')}-answer`
          const words = withPictures(line.text, await storeFiles(planFolder(current), folder, pictures, 'the answer was not passed on'))
          if (others.board().userAnswers(current, asked, words)) return `Your answer to post ${line.post} is with whoever asked.`
          const [before = ''] = asked.by.split('/')
          const after = heirOf(colony, asked.by) ?? heirOf(colony, before)
          if (after !== undefined) {
            inform(after, answerForBeforeText(asked, words))
            return `Your answer to post ${line.post} is with ${after.name}, who has that work now.`
          }
          // Whoever asked is done: the answer counts as a request about the thing that agent worked on.
          const about = asked.team.length === 0 ? undefined : asked.team
          const request = await keep(current, { ...draft, team: false, text: line.text, post: line.post, about }, pictures)
          begin(current, request.number)
          return `Whoever asked is done, so your answer is taken up as request ${request.number}.`
        }
        /* v8 ignore next 2 -- closed UserLine union exhaustiveness guard */
        default:
          return assertNever(line)
      }
    },
    // One after the other, so that two requests about the same new thing do not each open a team for it.
    takeOn: (current, seat, args) => lanes.run('take on', () => takeOn(current, seat, args)),
    asked: (current, seat, team, piece) => ask(current, {
      from: 'agent', by: seat.name, post: undefined, line: seat.line, about: team, bring: [],
      text: piece.what, expected: [...seat.expected.filter((_text, index) => piece.answers.includes(index + 1)), ...piece.expected],
    }, seat),
    async needed(current, seat, post) {
      // The request names the post, so the post is on disk first.
      await colony.records.settled()
      const about = current.plan.teams.some(team => team.id === post.about) ? post.about : undefined
      return ask(current, { from: 'agent', by: seat.name, post: post.number, line: seat.line, about, bring: [], text: post.text }, seat)
    },
    hold(current, seat, numbers) {
      const texts = seat.expected.filter((_text, index) => numbers.includes(index + 1))
      const own = requestsOf(current, seat)
      for (const { request } of own) {
        holdPlaces(current, request, request.said.filter(said => texts.includes(said.text)).map(said => said.place), seat)
      }
      // What a goal of the plan says is no sentence of a request.
      const goals = texts.filter(text => own.every(({ request }) => request.said.every(said => said.text !== text)))
      if (seat.line === 0 && seat.giver === undefined && goals.length > 0) {
        holdRules(current, undefined, goals.map((text, index) => ({ request: 0, place: index + 1, text })), seat)
      }
    },
    leftOut,
    alone(current, number, why) { change(current, number, { alone: why }) },
    ownerNeeded(current, text, seat) {
      const owner = current.plan.whole?.owner
      const { team, line } = answersFor(seat)
      const times = (ownerAsked.get(team) ?? 0) + 1
      if (owner === undefined || team === undefined || times > settings.goalAttempts) return false
      ownerAsked.set(team, times)
      ask(current, {
        from: 'program', by: undefined, post: undefined, line, about: owner, bring: [team], text, expected: [arrivesResult(team)],
      }, undefined).catch((error: unknown) => {
        ctx.logger.warn(`${PLUGIN}: team ${owner} could not be asked for the part of ${team}: ${messageOf(error)}`)
        wholeMoved(current)
      })
      return true
    },
    versionIn(current, team, line, account) {
      ownerAsked.delete(team)
      const outer = outerTeam(team)
      if (outer === undefined) return
      const made = { team, outer, dir: `${partsDir}/${team}/${CURRENT}`, account }
      /** Who takes an earlier version of it in and has not handed over yet: this version goes in with that work. */
      const at = current.requests.filter(stored => isOpen(stored) && stored.request.bring.includes(team))
        .flatMap(({ request: { number }, standing }) => managersOf(colony, outer)
          .filter(seat => seat.request === number || seat.name === standing.with))
        .find(seat => seat.state === 'waiting' || seat.state === 'working')
      const tellOthers = (taker: string | undefined): void => {
        for (const seat of managersOf(colony, outer)) if (seat.name !== taker) tell(seat, insideText(made))
      }
      if (at !== undefined) {
        tell(at, newerInsideText(made))
        tellOthers(at.name)
        return
      }
      /** A work folder has changed since it was copied; a version has not. */
      const from = [...current.copies].find(([folder, path]) => folder === partOf(current, team) && path.startsWith(`${partsDir}/`)
        && existsSync(join(current.folder, path)))?.[1]
      ask(current, {
        from: 'program', by: undefined, post: undefined, line, about: outer, bring: [team],
        text: broughtText({ ...made, from }), expected: [broughtResult(made)],
      }, undefined).then((number) => { tellOthers(find(current, number)?.standing.with) }).catch((error: unknown) => {
        ctx.logger.warn(`${PLUGIN}: team ${outer} could not be asked to take in the part of ${team}: ${messageOf(error)}`)
      })
    },
    requestStuck(current, seat, times, stuck) {
      const stored = find(current, seat.request)
      /* v8 ignore next -- a place that nobody gave out and that has no goal of the plan is that of a request's manager */
      if (stored === undefined) return
      const { request, standing: { thing } } = stored
      const open = stuck.map(({ expected, found }) => `${expected} (the last one found: ${found.at(-1)})`).join('; ')
      change(current, request.number, { reason: `${times === 1 ? 'A judge' : `${times} judges in a row`} did not find this met: ${open}` })
      const askers = [...colony.seats.values()].filter(one => one.awaits.has(`request ${request.number}`))
      const asked = { number: request.number, text: firstLine(request.text), dir: newestOf(current, thing) }
      for (const asker of askers) tell(asker, askedStuckText({ ...asked, times, results: stuck }))
      const told = request.from === 'user' ? 'written on the page' : askers.map(one => `told ${JSON.stringify(one.name)}`).join(', ')
      note(seat, told.length === 0 ? 'Stuck' : `Stuck: ${told}`, stuckLines(stuck))
    },
    async resume(current, earlier) {
      const read = await readRequests(planFolder(current))
      for (const problem of read.problems) ctx.logger.warn(`${PLUGIN}: ${problem}`)
      const own = read.requests.filter(({ request }) => request.number > earlier)
      current.requests.push(...own)
      await folders.restore(current)
      for (const stored of own) if (isOpen(stored)) begin(current, stored.request.number)
    },
    busy: current => coming > 0 || current.requests.some(isOpen),
  }
}
