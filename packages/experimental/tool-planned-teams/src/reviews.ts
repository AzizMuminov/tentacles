/**
 * What happens to a hand-over: a version is made of it and joined into the whole where the maker has a part, a fresh
 * judge looks at it, and the maker and whoever gave out the task hear what was found.
 * @module
 */

import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { SessionId } from '@deepseek-ai/dsh-session'

import type { Briefs } from './briefs.ts'
import { managersOf, messageOf, orAborted, rankOf, wholeMoved } from './colony.ts'
import type { Colony, Run, StuckGoal } from './colony.ts'
import { saveFolders } from './folders.ts'
import { joinFolder } from './join.ts'
import { short } from './page.ts'
import { clock, firstLine, INDEX_FILE, indexText, usersOf } from './parts.ts'
import type { PartEntry } from './parts.ts'
import { ACCEPTED_FILE, reviewFolder, storePictures } from './pictures.ts'
import { notesFor, outerTeam } from './plan.ts'
import { answersFor, atWorkFor, hasBegun, isAtWork, isOver, isShare, recordFile, topOf } from './seats.ts'
import type { Handover, Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Starts } from './starts.ts'
import { takeVerdict } from './stuck.ts'
import {
  acceptedText, AS_IT_IS_TEXT, changedMeanwhileText, findings, hintText, joinFailedText, madeBeforeWholeText, newVersionText,
  noReviewText, notArrivedText, openVerdictText, overtakenText, partNotKeptText, partsLostText, pieceReadyText, reached, reviewText,
  stoppedText, stuckLines, stuckText, waysText,
} from './texts.ts'
import type { Finding, StuckResult, Verdict, WholeForJudge } from './texts.ts'
import { readVerdict, verdictSchema } from './verdict.ts'
import { CURRENT } from './versions.ts'
import type { Entered, NotJoined, Tried } from './whole.ts'

/** The most characters of a hand-over's account that go with its version: every team that uses the part is shown them. */
const ACCOUNT_CHARS = 300

/** A hand-over a judge is looking at. */
export interface Judging {
  readonly seat: Seat
  readonly handover: Handover
}

/** Has hand-overs judged. */
export interface Reviews {
  /** Judges at work, by Session id, each with the hand-over it looks at. */
  readonly judges: ReadonlyMap<SessionId, Judging>
  /**
   * Put a hand-over in line for a judge.
   * @param seat - the maker's place, with its hand-over.
   */
  enqueue(seat: Seat): void
  /**
   * Advice for an agent whose task has missed its expected results several times.
   * @param seat - the agent's place.
   * @returns the advice; undefined while it has not missed often enough.
   */
  hintFor(seat: Seat): string | undefined
  /**
   * Take in what a manager has now as finished, because the user says so: no judge looks at it, and its pieces end. It
   * still has to go together with the other parts; when it does not, the manager is told and goes on.
   * @param current - the plan being worked on.
   * @param seat - the manager's place.
   */
  takeAsIs(current: Run, seat: Seat): void
  /**
   * Replace the list of parts as a whole, in plan order, with the teams that use each part now.
   * @param current - the plan being worked on.
   */
  writeIndex(current: Run): void
}

/** What {@link createReviews} is told about by others and tells others. */
export interface ReviewHooks {
  /**
   * A part does not come into the whole, and nobody works for the team that makes the joining command.
   * @returns whether somebody has been put to work on it.
   */
  ownerNeeded(current: Run, text: string, seat: Seat): boolean
  /** A team's part has a new accepted version; `line` is the number of the user's request the work belongs to. */
  versionIn(current: Run, team: string, line: number, account: string): void
  /** Judges in a row left the same expected results of a request's task not reached. */
  requestStuck(current: Run, seat: Seat, times: number, stuck: readonly StuckResult[]): void
}

/** The verdict that stands for a judge's when the user takes a result as it is. */
function takenAsIs(expected: readonly string[]): Verdict {
  const found = 'The user takes it as it is.'
  return { results: expected.map(item => ({ expected: item, found, mark: 'reached' })), fixes: [], evidence: found, nearer: true, pictures: [] }
}

/**
 * What of a hand-over's expected results nobody works on, by number, each with why. For the one piece that is its
 * giver's whole task, the giver says that.
 */
function leftOf(seat: Seat, expected: readonly string[]): Map<number, string> {
  const { given, expected: own } = answersFor(seat)
  return new Map(expected.flatMap((text, index) => {
    const why = given.left.get(own.indexOf(text) + 1)
    return why === undefined ? [] : [[index + 1, why] as const]
  }))
}

/** A verdict in which what the maker left out, with its reason, does not count as missing. */
function withoutLeft(verdict: Verdict, left: ReadonlyMap<number, string>): Verdict {
  const results = verdict.results.map((result, index): Finding =>
    result.mark !== 'reached' && left.has(index + 1) ? { ...result, mark: 'left' } : result)
  return { ...verdict, results }
}

/** A version on its way into the whole, with the folder it was copied from. */
interface Placed extends Entered {
  readonly folder: string
}

/** The judge places of the pieces of one giver, or of the places the program opened for one team. */
interface Bench {
  running: number
  readonly waiting: Seat[]
}

/**
 * Create the reviews.
 * @param colony - the shared state.
 * @param briefs - gathers what a judge is given.
 * @param starts - starts judges and waiting pieces.
 * @param hooks - what other parts of the plugin do about a part that does not arrive and a new version.
 * @returns the functions.
 */
export function createReviews(colony: Colony, briefs: Briefs, starts: Starts, hooks: ReviewHooks): Reviews {
  const { ctx, settings, life, note, tell } = colony
  const { limits, tools, partsDir, planDir } = settings
  const benches = new Map<Seat | string | undefined, Bench>()
  const judges = new Map<SessionId, Judging>()
  /** Hand-overs whose part the joining command does not bring in yet, by team id, each with the folder it is in. */
  const held = new Map<string, { readonly seat: Seat; readonly folder: string }>()

  /** Try the joining command of a new version of the team that makes the whole with the parts that wait for it. */
  const tryWaiting = async (current: Run, entered: Entered): Promise<Tried | undefined> => {
    const waiting = new Map([...held]
      .filter(([, { seat }]) => !isOver(seat))
      .map(([team, { folder }]) => [team, join(current.folder, folder)] as const))
    if (waiting.size === 0) return undefined
    return current.whole.tryWith(entered, waiting).catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: the parts that wait could not be tried: ${messageOf(error)}`)
      return undefined
    })
  }

  const hintFor = (seat: Seat): string | undefined => {
    if (seat.misses < settings.missesBeforeHint) return undefined
    return hintText(seat.misses, { divide: seat.role === 'manager' ? tools.divide : undefined, handover: tools.handover })
  }

  /** Tell whoever gave a task that judges in a row left the same expected results of it not reached. */
  const wayOut = (current: Run, seat: Seat, times: number, stuck: readonly StuckResult[]): void => {
    const { giver, planGoal, team } = seat
    if (giver !== undefined) {
      note(seat, `Stuck: told ${JSON.stringify(giver.name)}`, stuckLines(stuck))
      colony.report(giver, stuckText({
        name: seat.name, times, results: stuck, ways: waysText(giver.role === 'manager' ? tools.divide : tools.hire, giver.role), record: `${planDir}/results/${recordFile(seat)}`,
      }), false)
      return
    }
    if (planGoal === undefined || team === undefined) {
      hooks.requestStuck(current, seat, times, stuck)
      return
    }
    current.stuck.push(...stuck.map((result): StuckGoal => ({
      seat, team, goal: planGoal.number, times, expected: result.expected, found: result.found.slice(-1).join(''),
    })))
    current.changed.notify()
  }

  /** What a judge is told about a version and the whole. */
  const forJudge = (current: Run, entered: Entered, from: string | undefined, tried: Tried | undefined): WholeForJudge => {
    const { whole } = current.plan
    const { candidate: { team, version, before }, join: joined } = entered
    const part = `${partsDir}/${team}/${version}`
    // Without a joining command the version of the team that makes the whole is the whole.
    const alone = joined === undefined && whole?.owner === team
    const newest = current.whole.newest()
    const standing = newest === undefined ? undefined : `${partsDir}/${newest}`
    const unjoined = alone ? part : standing
    return {
      part,
      dir: joined === undefined ? unjoined : `${partsDir}/${joinFolder(joined.number)}`,
      text: whole?.text ?? '',
      open: whole?.open,
      joined: joined !== undefined || alone,
      output: joined?.output,
      before: before === undefined ? undefined : `${partsDir}/${team}/${before}`,
      from,
      waiting: tried === undefined ? undefined : { teams: tried.teams, output: tried.output },
    }
  }

  /** One fresh judge's report on a hand-over, for the expected results the task had when the review began. */
  const judgeOnce = async (
    current: Run, seat: Seat, handover: Handover, entered: Entered | undefined, expected: readonly string[], tried: Tried | undefined,
  ): Promise<Verdict> => {
    const { team } = seat
    const standing = answersFor(seat)
    const prompt = reviewText({
      // Read at each review, so that what the team wrote down and pictures added since are seen.
      ...await briefs.shared(current, seat),
      notes: notesFor(current.plan, 'judge', team),
      task: standing.task,
      pieceOf: briefs.pieceOf(standing),
      expected,
      shares: isShare(standing),
      left: leftOf(seat, expected),
      pictures: await briefs.pictures(),
      came: standing.pictures,
      where: handover.where,
      before: await briefs.picturesBefore(current, seat),
      whole: entered === undefined ? undefined : forJudge(current, entered, standing.folder, tried),
      accountTool: tools.account,
    })
    const result = await starts.once(current, {
      known: (id) => {
        judges.set(id, { seat, handover })
        return () => { judges.delete(id) }
      },
      role: settings.judge,
      label: `judge: ${seat.name}`,
      prompt,
      schema: verdictSchema(settings.judgePictures?.keep, entered !== undefined),
      rank: rankOf(seat, 'judge'),
    })
    const verdict = readVerdict(result.structured, expected, limits, entered !== undefined)
    if (verdict === undefined) {
      throw /* plain-error: caught by the judging loop and kept as the failure text of the review. */ new Error(result.diagnostic ?? `the judge ended (${result.stopReason}) without a report on every expected result.`)
    }
    return verdict
  }

  /**
   * Keep the pictures a judge named with its verdict, and point the team's {@link ACCEPTED_FILE} to them when the
   * result is accepted. A picture that is left out, or a copy that fails, is noted in the place's record
   * and leaves the verdict as it is.
   * @returns the folder the pictures are in, relative to the plan's `results/`; undefined when none was kept.
   */
  const keepPictures = async (current: Run, seat: Seat, verdict: Verdict, isAccepted: boolean): Promise<string | undefined> => {
    const keeping = settings.judgePictures
    if (keeping === undefined || verdict.pictures.length === 0 || seat.team === undefined) return undefined
    const folder = reviewFolder(seat.team, seat.name, seat.reviews, isAccepted)
    const results = join(current.dir, 'results')
    try {
      const stored = await storePictures({ from: current.folder, to: join(results, folder), pictures: verdict.pictures, ...keeping })
      if (stored.skipped.length > 0) note(seat, 'Files left out', stored.skipped.map(line => `- ${line}`).join('\n'))
      if (stored.kept.length === 0) return undefined
      if (isAccepted) await writeFile(join(results, 'pictures', seat.team, ACCEPTED_FILE), `${folder}\n`)
    } catch (error: unknown) {
      note(seat, 'Pictures not kept', messageOf(error))
      return undefined
    }
    return folder
  }

  const writeIndex = (current: Run): void => {
    const { plan, whole: { entries } } = current
    const order = new Set([...plan.teams.map(team => team.id), ...entries.keys()])
    colony.records.replace(
      join(current.folder, partsDir, INDEX_FILE),
      indexText([...order].flatMap((team): PartEntry[] => {
        const entry = entries.get(team)
        return entry === undefined ? [] : [{ ...entry, users: usersOf(plan, team) }]
      })),
    )
  }

  /**
   * Wait until it is settled whether the whole has an accepted version of the part of the team that makes it.
   * @returns true once it has one; false when the goal list of that team has ended without one and nobody works for it.
   */
  const wholeStands = async (current: Run): Promise<boolean> => {
    while (true) {
      const owner = current.plan.whole?.owner
      if (owner === undefined || current.whole.entries.has(owner)) return true
      if (current.teams.get(owner)?.ended === true && managersOf(colony, owner).length === 0) return false
      await orAborted(current.wholeTurn.promise, AbortSignal.any([life, current.over]))
    }
  }

  /** Send a maker whose hand-over no judge was given back to its task, with why. */
  const sendBack = (seat: Seat, heading: string, text: string, counts = true): void => {
    note(seat, heading, text)
    seat.handover = undefined
    // Its task was given to someone else meanwhile: nobody is told.
    if (isOver(seat)) return
    seat.asked = false
    seat.state = 'working'
    if (counts) seat.misses += 1
    tell(seat, seat.asIs ? `${text}\n\n${AS_IT_IS_TEXT}` : text)
  }

  /** Send a maker back to bring its folder onto a version of the same part that went in since it began. */
  const sendOvertaken = (current: Run, seat: Seat, team: string): void => {
    const standing = topOf(seat)
    const entry = current.whole.entries.get(team)
    /* v8 ignore next -- a hand-over is overtaken only by a version the whole has listed */
    if (entry === undefined || standing.folder === undefined) return
    standing.base = entry.version
    sendBack(seat, `Version ${entry.version} went in first`, overtakenText({
      version: entry.version, dir: `${partsDir}/${team}/${entry.version}`, account: entry.account, part: standing.folder,
    }), false)
  }

  /** Tell a maker why its hand-over could not be put into the whole. A part that did not arrive is not told here. */
  const sendNotJoined = (current: Run, seat: Seat, team: string, why: Exclude<NotJoined, { kind: 'not-arrived' }>): void => {
    if (why.kind === 'failed') sendBack(seat, 'The parts did not go together', joinFailedText(why))
    else sendBack(seat, 'Other parts no longer came in', partsLostText(why, why.teams, current.plan.whole?.owner === team))
  }

  /** Tell everybody whose team uses a part that it has a new version, and wake who waits for the whole. */
  const versionIn = (current: Run, seat: Seat, entry: PartEntry, before: number | undefined, account: string): void => {
    const { team, version } = entry
    writeIndex(current)
    note(seat, `Version ${version}`, `\`${partsDir}/${team}/${version}/\`, in the whole since ${entry.accepted}.`)
    const text = newVersionText({
      team, version, dir: `${partsDir}/${team}/${CURRENT}`, account,
      before: before === undefined ? undefined : { version: before, dir: `${partsDir}/${team}/${before}` },
    })
    // The team around it is told with the task of taking it in.
    for (const user of entry.users) if (user !== outerTeam(team)) for (const manager of managersOf(colony, user)) tell(manager, text)
    // So is a piece whose giver named the team among what it uses.
    for (const piece of colony.seats.values()) {
      if (piece !== seat && piece.giver !== undefined && piece.uses.includes(team)) tell(piece, text)
    }
    if (current.plan.whole?.owner === team) wholeMoved(current)
    hooks.versionIn(current, team, seat.line, account)
  }

  /**
   * Make a judged version the newest one of its part.
   * @returns the version's number; when it did not go in, why, and nothing of it is left then.
   */
  const goIn = async (
    current: Run, seat: Seat, handover: Handover, entered: Placed,
  ): Promise<number | { readonly why: 'overtaken' | 'unwanted' } | NotJoined> => {
    const { team } = entered.candidate
    let went: Awaited<ReturnType<Run['whole']['goIn']>>
    try {
      went = await current.whole.goIn(entered, {
        accepted: clock(new Date()), maker: seat.name, users: usersOf(current.plan, team),
        account: short(firstLine(handover.account), ACCOUNT_CHARS),
      }, () => !isOver(seat))
    } catch (error: unknown) {
      await current.whole.leave(entered)
      throw error
    }
    if (went.kind === 'in') {
      // Its giver may have given out more since: the folder is that of the place at the top all the same.
      topOf(seat).base = went.entry.version
      current.folders.set(entered.folder, { team, version: went.entry.version })
      saveFolders(colony, current)
      versionIn(current, seat, went.entry, went.before, handover.account)
      return went.entry.version
    }
    await current.whole.leave(entered)
    return went.kind === 'overtaken' || went.kind === 'unwanted' ? { why: went.kind } : went
  }

  /** Mark a place done and tell everybody it concerns. */
  const accepted = async (current: Run, seat: Seat, handover: Handover, verdict: Verdict): Promise<void> => {
    const { giver } = seat
    const users = [...giver?.given.pieces.values() ?? []].filter(piece => seat.piece !== undefined && piece.uses.includes(seat.piece))
    // One that starts now reads of it in its first message.
    const told = users.filter(piece => isAtWork(piece) && hasBegun(piece))
    // Up to the report nothing is awaited: another piece's report in between would say that nothing is at work any more.
    seat.state = 'accepted'
    seat.result = handover.account
    colony.settled(seat)
    const marked = colony.goals.mark(seat, { kind: 'complete' })
    if (giver === undefined) {
      seat.outcome.resolve({ kind: 'accepted', account: handover.account })
      await marked
      return
    }
    // The one piece that is the whole task of its giver: the giver is done with it, without a turn of its own. When the
    // giver took words along since, the piece is a part of its task now.
    const isWhole = giver.given.only === seat && giver.expected.every((text, index) =>
      seat.expected.includes(text) || giver.given.left.has(index + 1) || giver.given.elsewhere.has(index + 1))
    if (giver.given.only === seat && !isWhole) giver.given.only = undefined
    if (isWhole && !isOver(giver)) {
      note(giver, `Done with ${JSON.stringify(seat.name)}`, `What it handed over is the result of the whole task.\n\n${handover.account}`)
      giver.last = verdict
      giver.shown = seat.shown
      await Promise.all([marked, accepted(current, giver, handover, verdict)])
      return
    }
    for (const piece of told) tell(piece, pieceReadyText({ name: seat.name, account: handover.account }))
    const early = users.filter(piece => piece.state === 'accepted').map(piece => piece.name)
    const pictures = seat.shown === undefined ? undefined : `${planDir}/results/${seat.shown}`
    colony.report(giver, acceptedText(seat.name, seat.task, handover.account, verdict, pictures, early), true)
    await marked
  }

  /**
   * Have a hand-over judged, a second time when the first judge gave no report, and act on what was found.
   * @returns `again` when it has to be put into the whole once more.
   */
  const decide = async (
    current: Run, seat: Seat, handover: Handover, entered: Placed | undefined, tried?: Tried,
  ): Promise<'decided' | 'again'> => {
    // Words that come or go while the judge looks replace this list: the finding is on the task as it was.
    const { expected } = seat
    const left = leftOf(seat, expected)
    let verdict = seat.asIs ? takenAsIs(expected) : undefined
    let failure = 'No judge had looked at it by then.'
    for (let attempt = 0; attempt < 2 && verdict === undefined && !isOver(seat) && !seat.asIs; attempt += 1) {
      try {
        verdict = await judgeOnce(current, seat, handover, entered, expected, tried)
      } catch (error: unknown) {
        failure = messageOf(error)
      }
    }
    const leave = async (): Promise<void> => { if (entered !== undefined) await current.whole.leave(entered) }
    /** Its task was given to someone else or stopped meanwhile: the finding is kept, and nobody is told. */
    const tooLate = (): 'decided' => {
      note(seat, 'Judged after its work ended', verdict === undefined ? failure : findings(verdict.results))
      return 'decided'
    }
    if (isOver(seat)) {
      await leave()
      return tooLate()
    }
    // The user can take it as it is while the judge looks.
    if (seat.asIs) verdict = takenAsIs(expected)
    if (verdict === undefined) {
      await leave()
      sendBack(seat, 'Review failed', noReviewText(failure), false)
      return 'decided'
    }
    verdict = withoutLeft(verdict, left)
    // Something good that the version before had is not in this one.
    const isWorse = entered !== undefined && entered.candidate.before !== undefined && verdict.nearer === false
    const isNearer = verdict.nearer === true && verdict.results.some(result => result.mark === 'reached' || result.mark === 'open')
    let version: number | undefined
    if (entered !== undefined && !isWorse && (reached(verdict) || isNearer)) {
      let went: Awaited<ReturnType<typeof goIn>>
      try {
        went = await goIn(current, seat, handover, entered)
      } catch (error: unknown) {
        sendBack(seat, 'Version not kept', partNotKeptText(entered.folder, messageOf(error)), false)
        return 'decided'
      }
      if (typeof went === 'number') version = went
      else if ('why' in went) {
        if (went.why === 'unwanted') return tooLate()
        note(seat, 'Judge', findings(verdict.results))
        sendOvertaken(current, seat, entered.candidate.team)
        return 'decided'
      } else {
        note(seat, 'Judge', findings(verdict.results))
        if (went.kind === 'not-arrived') return 'again'
        sendNotJoined(current, seat, entered.candidate.team, went)
        return 'decided'
      }
    } else await leave()
    const done = reached(verdict) && !isWorse
    seat.last = verdict
    seat.result = handover.account
    seat.reviews += 1
    seat.shown = await keepPictures(current, seat, verdict, done)
    // The user can stop it, take it as it is or say more while it goes in.
    if (isOver(seat)) return tooLate()
    if (seat.asIs && entered !== undefined && version === undefined) return 'again'
    seat.handover = undefined
    seat.asked = false
    if (seat.asIs) verdict = takenAsIs(seat.expected)
    else if (seat.expected !== expected) {
      seat.state = 'working'
      note(seat, 'Judged as the task was before it changed', findings(verdict.results))
      tell(seat, changedMeanwhileText(verdict, version, seat.expected))
      return 'decided'
    }
    const stuck = takeVerdict(seat.open, verdict.results, settings.missesBeforeWayOut)
    if (seat.asIs || done) {
      note(seat, 'Judge: reached', `${findings(verdict.results)}\n\nHanded over:\n${handover.account}\n\nEvidence: ${verdict.evidence}`)
      await accepted(current, seat, handover, verdict)
      return 'decided'
    }
    seat.state = 'working'
    seat.misses += 1
    note(seat, 'Judge: not reached', `${findings(verdict.results)}\n\nTo change:\n${verdict.fixes.map(fix => `- ${fix}`).join('\n')}`)
    tell(seat, openVerdictText(verdict, {
      version, worseThan: isWorse ? `${partsDir}/${entered.candidate.team}/${entered.candidate.before}` : undefined,
    }, hintFor(seat)))
    if (stuck.length > 0 && settings.missesBeforeWayOut !== undefined) wayOut(current, seat, settings.missesBeforeWayOut, stuck)
    return 'decided'
  }

  /** End the work on a hand-over that waits for a whole nobody makes. */
  const noWhole = (seat: Seat, reason: string): void => {
    note(seat, 'Not judged', reason)
    seat.handover = undefined
    if (isOver(seat)) return
    seat.state = 'stopped'
    void colony.goals.mark(seat, { kind: 'block', message: reason })
    if (seat.giver === undefined) seat.outcome.resolve({ kind: 'stopped', reason, final: true })
    else colony.report(seat.giver, stoppedText(seat.name, { reason }, tools.divide), false)
    colony.settled(seat)
  }

  /**
   * Put a hand-over into the whole as a version of its team's part and have it judged there. A part that the joining
   * command does not bring in waits until the team that makes the command has handed over a new one.
   */
  const reviewVersion = async (current: Run, seat: Seat, handover: Handover, team: string, folder: string): Promise<void> => {
    const standing = answersFor(seat)
    while (true) {
      const { whole } = current.plan
      if (isOver(seat)) {
        note(seat, 'Not judged', 'Its task was given to someone else before a judge had its hand-over.')
        return
      }
      // A planner's change took the whole out of the plan while the hand-over waited.
      if (whole === undefined) {
        await decide(current, seat, handover, undefined)
        return
      }
      if (whole.join !== undefined && team !== whole.owner && !team.includes('/') && !current.whole.entries.has(whole.owner)) {
        // The team that makes the whole can be waiting for just this: neither would go on.
        for (const one of colony.seats.values()) {
          if (one.team !== whole.owner || !one.awaits.delete(`request ${standing.request}`)) continue
          colony.report(one, madeBeforeWholeText({ request: standing.request, folder, account: handover.account }), false)
        }
      }
      if (whole.join !== undefined && team !== whole.owner && !team.includes('/') && !await wholeStands(current)) {
        noWhole(seat, `the whole has no accepted version: the goal list of team ${JSON.stringify(whole.owner)}, which makes it, ended without one`)
        return
      }
      // It can be stopped while it waits for the whole.
      if (isOver(seat)) continue
      const newest = current.whole.entries.get(team)?.version
      if (newest !== undefined && standing.base !== newest) {
        sendOvertaken(current, seat, team)
        return
      }
      const entering = await current.whole.enter(team, join(current.folder, folder))
      if (entering.kind === 'not-copied') {
        sendBack(seat, 'Part not copied', partNotKeptText(folder, entering.reason))
        return
      }
      if (entering.kind === 'entered') {
        const entered = { ...entering.entered, folder }
        const tried = team === whole.owner ? await tryWaiting(current, entered) : undefined
        // It can be stopped while the joining command runs.
        if (isOver(seat)) {
          await current.whole.leave(entered)
          continue
        }
        if (tried !== undefined && tried.missing.length > 0) {
          await current.whole.leave(entered)
          sendNotJoined(current, seat, team, { kind: 'lost', command: tried.command, teams: tried.missing, output: tried.output })
          return
        }
        if (await decide(current, seat, handover, entered, tried) === 'decided') return
        continue
      }
      if (entering.kind !== 'not-arrived') {
        sendNotJoined(current, seat, team, entering)
        return
      }
      // A folder without a file: what was handed over is only an answer, and there is nothing to bring in.
      const inside = await readdir(join(current.folder, folder), { recursive: true, withFileTypes: true })
      if (inside.every(entry => entry.isDirectory())) {
        await decide(current, seat, handover, undefined)
        return
      }
      const turn = current.wholeTurn.promise
      const text = notArrivedText(entering, { team, dir: folder, account: handover.account })
      note(seat, 'Its part did not come into the whole', text)
      const owners = managersOf(colony, whole.owner)
      for (const owner of owners) tell(owner, text)
      if (owners.length === 0 && !hooks.ownerNeeded(current, text, seat)) {
        noWhole(seat, `its part does not come into the whole, and nobody works for team ${JSON.stringify(whole.owner)}, which makes the joining command`)
        return
      }
      held.set(team, { seat, folder })
      try {
        await orAborted(turn, AbortSignal.any([life, current.over]))
      } finally {
        held.delete(team)
      }
    }
  }

  const review = async (seat: Seat): Promise<void> => {
    const current = colony.run
    const { handover } = seat
    /* v8 ignore next -- a place is queued only with a hand-over, while a plan is worked on */
    if (current === undefined || handover === undefined) return
    const { team, folder } = answersFor(seat)
    if (current.plan.whole === undefined || team === undefined || folder === undefined) await decide(current, seat, handover, undefined)
    else await reviewVersion(current, seat, handover, team, folder)
  }

  /** Give waiting hand-overs of one bench its free judge places. */
  const pump = (bench: Bench): void => {
    while (bench.running < settings.judgeSeats) {
      const seat = bench.waiting.shift()
      if (seat === undefined) return
      // Its work was ended while it waited.
      if (seat.state !== 'queued') continue
      bench.running += 1
      seat.state = 'judging'
      void review(seat)
        .catch((error: unknown) => {
          ctx.logger.warn(`${PLUGIN}: the review of ${seat.name} failed: ${messageOf(error)}`)
          if (!life.aborted) sendBack(seat, 'Review failed', noReviewText(messageOf(error)), false)
        })
        .finally(() => {
          seat.judged?.resolve()
          seat.judged = undefined
          bench.running -= 1
          pump(bench)
        })
    }
  }

  const enqueue = (seat: Seat): void => {
    const key = seat.giver ?? seat.team
    const bench = benches.get(key) ?? { running: 0, waiting: [] }
    benches.set(key, bench)
    seat.state = 'queued'
    seat.judged = Promise.withResolvers<void>()
    bench.waiting.push(seat)
    pump(bench)
  }

  return {
    judges,
    enqueue,
    hintFor,
    takeAsIs(current, seat) {
      for (const piece of atWorkFor(seat)) starts.end(current, piece, 'The user takes the whole as it is.')
      seat.asIs = true
      note(seat, 'The user takes it as it is', 'No judge looks at it.')
      // A hand-over that is in line or with a judge goes in when its turn comes.
      if (seat.state === 'queued' || seat.state === 'judging') return
      seat.handover = { account: seat.result ?? 'What was there when the user took it as it is.', where: seat.folder ?? '', check: [] }
      enqueue(seat)
      try {
        ctx.subagents.interrupt(seat.id, { kind: 'ancestor', agent: current.root })
      } catch (error: unknown) {
        ctx.logger.warn(`${PLUGIN}: ${seat.name} could not be interrupted: ${messageOf(error)}`)
      }
    },
    writeIndex,
  }
}
