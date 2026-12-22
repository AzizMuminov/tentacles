/**
 * Giving out a task in pieces, changing how it was given out, and taking back what an agent cannot finish. Whether a
 * piece goes to one worker or becomes a team follows from what its giver can see inside it.
 * @module
 */

import { levelsBelow, mayOpenTeam } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { divisionProblems, isSeveral, listed, onlyPiece, readDivision, sameText } from './division.ts'
import type { Division, DivisionArguments, Piece } from './division.ts'
import { PlannedTeamsError } from './error.ts'
import { atWorkFor, beforeOf, isAtWork, isOver, isWaiting, recordFile } from './seats.ts'
import type { Seat } from './seats.ts'
import type { Starts } from './starts.ts'
import {
  cannotText, divisionProblemsText, doneMeanwhileText, eachToOneText, GIVEN_BACK_TEXT, givenOutText, hiredText, longWorkText,
  NOBODY_BELOW_TEXT, notATeamText, NOT_WANTED_TEXT, pieceReadyText, severalText, TEAM_TAKES_OVER_TEXT, waysText,
} from './texts.ts'
import type { GivenPiece } from './texts.ts'

/** What an agent of a task gives out with one call of the hiring tool. */
export interface HireArguments {
  readonly name: string
  readonly task: string
  readonly expected: readonly string[]
  readonly inside: readonly string[]
  readonly replaces?: string | undefined
}

/** What a tool answers, and whether the caller's turn ends with it. */
export interface Answer {
  readonly text: string
  readonly ends: boolean
}

/** What an agent says when it gives its task back. */
export interface GivenBack {
  /** What it found and made. */
  readonly account: string
  /** The pieces of work it sees in its task; empty unless it says that the task is several. */
  readonly several: readonly string[]
  /** What stands in the way; undefined unless it says that the task cannot be done as asked. */
  readonly cannot: string | undefined
}

/** Gives out pieces and takes them back. */
export interface Pieces {
  /**
   * Give out a manager's task in pieces, or change how it was given out.
   * @param current - the plan being worked on.
   * @param seat - the manager's place.
   * @param args - the arguments of the call.
   * @returns the answer.
   * @throws PlannedTeamsError `PLAN_DIVISION_INVALID` with every problem; nothing has been given out then.
   */
  divide(current: Run, seat: Seat, args: DivisionArguments): Promise<Answer>
  /**
   * Give out a part of a worker's task.
   * @param current - the plan being worked on.
   * @param seat - the worker's place.
   * @param args - the arguments of the call.
   * @returns the name of whoever has the part, and the answer.
   * @throws PlannedTeamsError `PLAN_DIVISION_INVALID` with every problem; nothing has been given out then.
   */
  hire(current: Run, seat: Seat, args: HireArguments): { readonly name: string; readonly text: string }
  /**
   * End the work of an agent that says its task is several pieces of work or cannot be done as asked.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   * @param given - what it says.
   * @returns the answer.
   */
  giveBack(current: Run, seat: Seat, given: GivenBack): Answer
  /**
   * Give a piece that one agent works on a team of its own, because the user says so.
   * @param current - the plan being worked on.
   * @param name - name of the agent.
   * @returns what the user is told; undefined when no agent of that name works alone on a piece.
   */
  asTeam(current: Run, name: string): string | undefined
  /**
   * An agent's conversation was shortened to a summary: whoever gave a worker its task looks at how it is getting on.
   * @param seat - the agent's place.
   */
  shortened(seat: Seat): void
}

/** What {@link createPieces} asks of others. */
export interface PieceHooks {
  /**
   * Ask for a change of a thing that belongs to another team.
   * @returns the number of the request.
   */
  asked(current: Run, seat: Seat, team: string, piece: Piece): Promise<number>
  /** Sentences of a request hold for all work from now on. */
  hold(current: Run, seat: Seat, numbers: readonly number[]): void
  /** An agent has said which of its expected results nobody works on: whoever asked for them can read why. */
  leftOut(current: Run, seat: Seat): void
  /** One agent makes what the user asked for a team for, with why; undefined once it is given out after all. */
  alone(current: Run, request: number, why: string | undefined): void
  /** Whether a command that an agent started goes on. */
  runsCommand(seat: Seat): boolean
}

const names = (items: readonly string[]): string => items.map(item => JSON.stringify(item)).join(', ')

/** The name its giver knows a piece by. */
const nameOf = (piece: Seat): string => {
  // oxlint-disable-next-line typescript/no-non-null-assertion -- a place that somebody gave a piece to has its name from the start
  return piece.piece!
}

/** The name a giver knows a piece by, found from that name, the full name of the agent that has it, or the last part of that. */
const calledBy = ({ given: { pieces } }: Seat, name: string): string => pieces.has(name)
  ? name
  : [...pieces].find(([, piece]) => piece.name === name || piece.name.split('/').at(-1) === name)?.[0] ?? name

/** Let the pieces that use or wait for one piece use, and wait for, others in its place. */
function redirect(pieces: Iterable<Seat>, from: string, uses: readonly string[], waits: readonly string[]): void {
  const followed = (list: readonly string[], to: readonly string[]): string[] =>
    [...new Set(list.flatMap(name => name === from ? to : [name]))]
  for (const piece of pieces) {
    piece.uses = followed(piece.uses, uses)
    piece.waits = followed(piece.waits, waits)
  }
}

/** A division in which the pieces given out before have the names their giver knows them by. */
function withOwnNames(division: Division, seat: Seat): Division {
  const fresh = new Set(division.pieces.map(piece => piece.name))
  const own = (name: string): string => fresh.has(name) ? name : calledBy(seat, name)
  return {
    ...division,
    enough: division.enough.map(name => calledBy(seat, name)),
    pieces: division.pieces.map(piece => ({
      ...piece,
      uses: piece.uses.map(own),
      waits: piece.waits.map(own),
      replaces: piece.replaces === undefined ? undefined : calledBy(seat, piece.replaces),
    })),
  }
}

/** A division as the results file of its divider keeps it. */
function recorded(division: Division, expected: readonly string[]): string {
  const { found, finished, pieces, joins, rest, enough } = division
  const lists = (piece: Piece): string[] => [
    ...piece.answers.length === 0 ? [] : [`  Answers: ${piece.answers.join(', ')}`],
    ...piece.inside.length === 0 ? [] : [`  Inside it: ${piece.inside.join('; ')}`],
    ...piece.uses.length === 0 ? [] : [`  Uses: ${piece.uses.join(', ')}`],
    ...piece.waits.length === 0 ? [] : [`  Waits for: ${piece.waits.join(', ')}`],
    ...piece.replaces === undefined ? [] : [`  In place of: ${piece.replaces}`],
    ...piece.of === undefined ? [] : [`  Asked of team: ${piece.of}`],
  ]
  return [
    `What is there: ${found}`,
    `What it has to be: ${finished}`,
    ...pieces.map(piece => [`- ${piece.name}: ${piece.what}`, ...lists(piece)].join('\n')),
    ...joins === undefined ? [] : [`Put together by: ${joins}`],
    ...rest.map(one => `- Nobody works on ${one.number} (${String(expected[one.number - 1])})${one.holds ? ', which holds for all work' : ''}: ${one.why}`),
    ...enough.length === 0 ? [] : [`Finished as it is: ${enough.join(', ')}`],
  ].join('\n')
}

/**
 * Create the giving out of pieces.
 * @param colony - the shared state.
 * @param starts - opens places, starts and ends the work of agents.
 * @param hooks - what other parts of the plugin do about a thing of another team and about what holds for all work.
 * @returns the functions.
 */
export function createPieces(colony: Colony, starts: Starts, hooks: PieceHooks): Pieces {
  const { settings, note } = colony
  const { limits, tools } = settings

  /** Whether a team below an agent has a level left for those its manager gives pieces to. */
  const hasRoomBelow = (giver: Seat): boolean => levelsBelow(colony, giver) >= 2

  const refuse = (problems: readonly string[]): void => {
    if (problems.length > 0) throw new PlannedTeamsError(divisionProblemsText(problems), 'PLAN_DIVISION_INVALID')
  }

  /** Nobody gives out pieces of a task that is done or that a judge has. */
  const needOpen = (seat: Seat): void => {
    if (isOver(seat)) refuse(['your task is over, and nothing more is given out for it'])
    if (seat.state !== 'queued' && seat.state !== 'judging') return
    refuse(['a judge has your hand-over: wait for what it finds, and give out then what is missing'])
  }

  /** Open a place for a piece. The place whose task it takes over, `old`, keeps its work until {@link settle}. */
  const openPiece = (current: Run, giver: Seat, piece: Piece, old: Seat | undefined, asked: ReadonlyMap<string, string>): Seat => {
    const several = isSeveral(piece.inside)
    const team = several && hasRoomBelow(giver) && mayOpenTeam(colony, current, giver.line)
    const seat = starts.open({
      role: team ? 'manager' : 'worker',
      giver,
      called: piece.name,
      team: giver.team,
      line: giver.line,
      task: piece.what,
      pictures: giver.pictures,
      expected: [...piece.answers.flatMap(number => giver.expected.slice(number - 1, number)), ...piece.expected],
      answers: piece.answers,
      inside: piece.inside,
      // What was asked of another team is not waited for: the piece goes on with what is there until it comes.
      uses: [...new Set(piece.uses.map(name => asked.get(name) ?? name))],
      waits: piece.waits.filter(name => !asked.has(name)),
      before: old === undefined || old.state === 'accepted' ? undefined : beforeOf(old),
      // One that was given back still has the pieces that wait for it: they wait for the new one from now on.
      takesOver: old === undefined || old.state === 'accepted' || old.state === 'replaced' ? undefined : old,
    })
    if (several && !team) note(seat, 'Several things, made by one agent', piece.inside.map(one => `- ${one}`).join('\n'))
    return seat
  }

  /** End the work of a place whose task was given out again, or drop those who were to take it over when it is done. */
  const handOn = (current: Run, giver: Seat, old: Seat): void => {
    const { pieces } = giver.given
    const heirs = [...pieces.values()].filter(piece => piece.takesOver === old)
    if (heirs.length === 0) return
    if (old.state === 'accepted') {
      for (const heir of heirs) {
        heir.takesOver = undefined
        starts.end(current, heir, `A judge found the task of ${old.name}, which it was to take over, reached.`)
        pieces.delete(nameOf(heir))
        redirect(pieces.values(), nameOf(heir), [nameOf(old)], [nameOf(old)])
      }
      pieces.set(nameOf(old), old)
      colony.report(giver, doneMeanwhileText({ done: old.name, instead: heirs.map(heir => heir.name) }), false)
    } else {
      if (!isOver(old)) starts.end(current, old, `${giver.name} gave its task to ${heirs.map(heir => heir.name).join(', ')}.`)
      for (const heir of heirs) {
        // One that has not started may have waited itself for a judge that still has the hand-over of the one before it.
        heir.takesOver = old.takesOver
        heir.before = beforeOf(old)
      }
      const names = heirs.map(nameOf)
      redirect([...pieces.values()].filter(piece => !heirs.includes(piece)), nameOf(old), names, names)
      if (pieces.get(nameOf(old)) === old) pieces.delete(nameOf(old))
    }
    starts.advance(current, giver)
  }

  /** Settle who has a task that was given out again: at once, or once the judge that has its hand-over has decided. */
  const settle = (current: Run, giver: Seat): void => {
    const olds = new Set([...giver.given.pieces.values()].flatMap(piece => piece.takesOver ?? []))
    for (const old of olds) {
      if (old.state === 'judging' && old.judged !== undefined) void old.judged.promise.then(() => { handOn(current, giver, old) })
      else handOn(current, giver, old)
    }
  }

  /** End the work on a piece that another team was asked for: those that use it use that team's thing, and nobody waits for it. */
  const passOn = (current: Run, giver: Seat, old: Seat, team: string): void => {
    const { pieces } = giver.given
    if (!isOver(old)) starts.end(current, old, `${giver.name} asked team ${team} for it.`)
    redirect(pieces.values(), nameOf(old), [team], [])
    pieces.delete(nameOf(old))
  }

  /** Open a team for the task of a piece that one agent has had until now. */
  const openTeamFor = (seat: Seat, giver: Seat, called: string, inside: readonly string[]): Seat => starts.open({
    role: 'manager',
    giver,
    called,
    team: seat.team,
    line: seat.line,
    task: seat.task,
    pictures: seat.pictures,
    // What it took along beside its task has gone back to the request it came with.
    expected: seat.expected.filter(text => ![...seat.along.values()].flat().includes(text)),
    answers: seat.answers,
    inside,
    uses: seat.uses,
    waits: seat.waits,
    before: beforeOf(seat),
    takesOver: seat.takesOver,
  })

  /** A piece counts as finished as it is, whatever a judge left open on it. */
  const letStand = (current: Run, giver: Seat, piece: Seat): void => {
    if (piece.state === 'accepted') return
    starts.end(current, piece, `${giver.name} said that it is finished as it is. What a judge left open on it stays open.`)
    piece.state = 'accepted'
    const text = pieceReadyText({ name: piece.name, account: piece.result })
    for (const user of atWorkFor(giver)) if (user.uses.some(name => giver.given.pieces.get(name) === piece)) colony.tell(user, text)
  }

  return {
    async divide(current, seat, args) {
      needOpen(seat)
      const division = withOwnNames(readDivision(args), seat)
      const { given } = seat
      const replaced = new Set(division.pieces.map(piece => piece.replaces ?? piece.name))
      const placed = new Set([
        ...given.left.keys(),
        ...given.elsewhere,
        ...[...given.pieces].flatMap(([name, piece]) =>
          replaced.has(name) || piece.state === 'stopped' || piece.state === 'returned' || piece.state === 'replaced' ? [] : piece.answers),
      ])
      const divider = {
        task: seat.task,
        expected: seat.expected,
        placed,
        pieces: [...given.pieces.keys()],
        teams: current.plan.teams.map(team => team.id),
        taskChars: limits.taskChars,
      }
      const unseen = division.enough.filter((name) => {
        const piece = given.pieces.get(name)
        return piece !== undefined && piece.last === undefined
      })
      refuse([
        ...divisionProblems(division, divider),
        ...unseen.length === 0 ? [] : [`\`enough\` names ${names(unseen)}, and no judge has looked at that yet: it has to be handed over once`],
      ])
      const only = onlyPiece(division, divider)
      const request = current.requests.find(one => one.request.number === seat.request)?.request
      if (only !== undefined && request?.team === true && !seat.sentBack) {
        seat.sentBack = true
        refuse([notATeamText(only.name)])
      }
      if (request?.team === true && division.pieces.length > 0) {
        hooks.alone(current, request.number, only === undefined ? undefined : division.found)
      }
      note(seat, 'Given out', recorded(division, seat.expected))
      given.finished = division.finished
      // A division of one piece can leave it out: what was said before holds then.
      given.joins = division.joins ?? given.joins
      for (const { number, why, holds } of division.rest) {
        if (holds) given.elsewhere.add(number)
        else {
          given.left.set(number, why)
          given.elsewhere.delete(number)
        }
      }
      // What was left out before and is given out now counts again.
      for (const number of division.pieces.flatMap(piece => piece.answers)) given.left.delete(number)
      hooks.leftOut(current, seat)
      const holds = division.rest.filter(one => one.holds).map(one => one.number)
      if (holds.length > 0) hooks.hold(current, seat, holds)
      const outside = division.pieces.flatMap(piece => piece.of === undefined ? [] : [{ piece, team: piece.of }])
      /** What is asked of other teams: the name of the piece, and the team. */
      const asked = new Map(outside.map(({ piece, team }) => [piece.name, team] as const))
      // A new piece can have the name of one before it: those that take that one over are given it, not each other.
      const had = new Map(given.pieces)
      const own: GivenPiece[] = []
      for (const piece of division.pieces) {
        if (piece.of !== undefined) {
          for (const number of piece.answers) given.elsewhere.add(number)
          continue
        }
        const opened = openPiece(current, seat, piece, had.get(piece.replaces ?? piece.name), asked)
        if (piece === only) given.only = opened
        own.push({ name: opened.name, team: opened.role === 'manager', waits: opened.waits, asked: undefined })
      }
      for (const { piece, team } of outside) {
        const name = piece.replaces ?? piece.name
        const old = had.get(name)
        const isTaken = division.pieces.some(other => other.of === undefined && (other.replaces ?? other.name) === name)
        if (old !== undefined && old.state !== 'accepted' && !isTaken) passOn(current, seat, old, team)
      }
      // After the pieces have their places, and all at once: newer words of the user can take an expected result out
      // during this wait, and the numbers of the others move then.
      const others = await Promise.all(outside.map(async ({ piece, team }): Promise<GivenPiece> => {
        const request = await hooks.asked(current, seat, team, piece)
        return { name: piece.name, team: false, waits: [], asked: { team, request } }
      }))
      const handed = [...others, ...own]
      // The user stopped it while other teams were asked.
      if (isOver(seat)) {
        // A piece whose name a new one has by now did not end with it.
        for (const piece of had.values()) if (!isOver(piece)) starts.end(current, piece, 'The task it was a part of is over.')
        return { text: NOT_WANTED_TEXT, ends: true }
      }
      if (only === undefined && division.pieces.length > 0) given.only = undefined
      for (const [name, piece] of given.pieces) if (division.enough.includes(name)) letStand(current, seat, piece)
      settle(current, seat)
      starts.advance(current, seat)
      const busy = isWaiting(seat)
      // Nobody comes in any more, so what came of the pieces before is told with this answer.
      const news = busy ? [] : given.news.splice(0)
      const text = givenOutText({ pieces: handed, enough: division.enough, busy, handover: tools.handover, runs: hooks.runsCommand(seat) })
      return { text: [...news, text].join('\n\n'), ends: busy }
    },
    hire(current, seat, args) {
      needOpen(seat)
      if (levelsBelow(colony, seat) < 1) throw new PlannedTeamsError(NOBODY_BELOW_TEXT, 'PLAN_DIVISION_INVALID')
      const { given } = seat
      const called = args.replaces?.trim()
      const named = called === undefined || called.length === 0 ? undefined : calledBy(seat, called)
      const old = named === undefined ? undefined : given.pieces.get(named)
      const piece: Piece = {
        name: args.name.trim(), what: args.task.trim(), answers: [], expected: listed(args.expected), inside: listed(args.inside),
        uses: [], waits: [], of: undefined, replaces: old === undefined ? undefined : named,
      }
      const hired = given.pieces.size === 0 ? '' : `; those you hired are ${names([...given.pieces.keys()])}`
      refuse([
        ...sameText(piece.what, seat.task) ? ['`task` is your own task again: it is with you, so give out a part of it'] : [],
        ...called !== undefined && called.length > 0 && old === undefined
          ? [`\`replaces\` names ${JSON.stringify(called)}, and you hired nobody by that name${hired}`]
          : [],
        ...piece.replaces !== piece.name && atWorkFor(seat).some(one => one.piece === piece.name)
          ? [`somebody you hired as ${JSON.stringify(piece.name)} is at work: give this one another name, or name ${JSON.stringify(piece.name)} in \`replaces\` when it takes that task over`]
          : [],
        ...divisionProblems({ found: '-', finished: '-', pieces: [piece], joins: undefined, rest: [], enough: [] }, {
          task: seat.task, expected: [], placed: new Set(), pieces: [...given.pieces.keys()], teams: [], taskChars: limits.taskChars,
        }),
      ])
      const opened = openPiece(current, seat, piece, given.pieces.get(piece.replaces ?? piece.name), new Map())
      settle(current, seat)
      starts.advance(current, seat)
      return { name: opened.name, text: hiredText({ name: opened.name, team: opened.role === 'manager', replaced: old?.name }) }
    },
    giveBack(current, seat, { account, several, cannot }) {
      const { giver } = seat
      const leave = (): void => {
        const atWork = atWorkFor(seat)
        // Before what it gave out ends: none of those that wait is started in their place.
        seat.state = 'returned'
        for (const piece of atWork) starts.end(current, piece, `${seat.name} gave the task this is a part of back.`)
      }
      if (cannot !== undefined) {
        leave()
        note(seat, 'Given back: it cannot be done as asked', `${cannot}\n\n${account}`)
        void colony.goals.mark(seat, { kind: 'block', message: cannot })
        if (giver === undefined) seat.outcome.resolve({ kind: 'stopped', reason: `its manager says that it cannot be done as asked: ${cannot}`, final: true })
        else {
          colony.report(giver, cannotText({
            name: seat.name, cannot, account, record: `${settings.planDir}/results/${recordFile(seat)}`, divide: giver.role === 'manager' ? tools.divide : undefined,
          }), false)
        }
        colony.settled(seat)
        return { text: GIVEN_BACK_TEXT, ends: true }
      }
      const pieces = several.map(piece => `- ${piece}`).join('\n')
      // The whole of a manager's task came back in pieces: the manager gives them out itself.
      if (giver !== undefined && giver.given.only === seat) {
        leave()
        giver.given.only = undefined
        note(seat, 'Given back: it is several pieces of work', `${pieces}\n\n${account}`)
        void colony.goals.mark(seat, { kind: 'block', message: 'It is several pieces of work.' })
        colony.report(giver, severalText({ name: seat.name, several, account, tool: tools.divide }), false)
        colony.settled(seat)
        return { text: GIVEN_BACK_TEXT, ends: true }
      }
      if (giver === undefined || seat.piece === undefined || !hasRoomBelow(giver) || !mayOpenTeam(colony, current, seat.line)) {
        note(seat, 'Several pieces of work, and no team for them', pieces)
        // The page names it among what one agent has although it is several things.
        seat.inside = several
        return { text: eachToOneText(levelsBelow(colony, seat) < 1 ? undefined : tools.hire), ends: false }
      }
      leave()
      note(seat, 'A team takes over: it is several pieces of work', `${pieces}\n\n${account}`)
      void colony.goals.mark(seat, { kind: 'block', message: 'It is several pieces of work, and a team takes it over.' })
      openTeamFor(seat, giver, seat.piece, several)
      starts.advance(current, giver)
      colony.settled(seat)
      return { text: TEAM_TAKES_OVER_TEXT, ends: true }
    },
    asTeam(current, name) {
      const seat = [...colony.seats.values()].findLast(one => one.name === name)
      if (seat?.giver === undefined || seat.piece === undefined || seat.role === 'manager' || !isAtWork(seat)) return undefined
      const { giver, piece } = seat
      if (!hasRoomBelow(giver)) {
        return `${name} stays with one agent, because no level of agents is left below it. Write what you want made there in words of your own, and it gets a manager of its own.`
      }
      const isWhole = giver.given.only === seat
      starts.end(current, seat, 'The user gives it a team of its own.')
      const team = openTeamFor(seat, giver, piece, seat.inside)
      if (isWhole) hooks.alone(current, giver.line, undefined)
      if (isWhole) giver.given.only = team
      starts.advance(current, giver)
      return `${name} has a team of its own now.`
    },
    shortened(seat) {
      seat.shortened += 1
      note(seat, 'Conversation shortened', `Time ${seat.shortened}.`)
      const { giver } = seat
      if (giver === undefined || seat.role !== 'worker' || seat.state !== 'working') return
      colony.report(giver, longWorkText({
        name: seat.name,
        task: seat.task,
        times: seat.shortened,
        missed: seat.misses,
        record: `${settings.planDir}/results/${recordFile(seat)}`,
        ways: waysText(giver.role === 'manager' ? tools.divide : tools.hire, giver.role),
      }), false)
    },
  }
}
