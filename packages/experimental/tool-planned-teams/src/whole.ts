/**
 * How a hand-over becomes a version of its team's part and gets into the whole: it is copied, joined with the
 * newest accepted version of every other part in a folder of its own, and goes in once a judge lets it. Several
 * hand-overs can be joined and judged at the same time; they go in one after another.
 * @module
 */

import { errorMessage } from '@deepseek-ai/dsh-error'

import { currentJoin, dropJoin, joinParts, keepJoin, repairJoins, WHOLE_FOLDER } from './join.ts'
import type { JoinShell } from './join.ts'
import { createLanes } from './lanes.ts'
import { indexText, readIndex } from './parts.ts'
import type { PartEntry } from './parts.ts'
import { outerTeam } from './plan.ts'
import type { Plan } from './plan.ts'
import { accept, copyIn, CURRENT, discard, repair } from './versions.ts'
import type { Candidate } from './versions.ts'

/** What {@link createWhole} works with. */
export interface WholeHost {
  readonly shell: JoinShell
  /** Absolute path of the parts folder. */
  readonly parts: string
  /** @returns the plan as it stands at the moment of the call. */
  readonly plan: () => Plan
  /** Milliseconds after which a joining command that has not ended is stopped. */
  readonly timeoutMs: number
  /** The most characters shown of what the joining command printed. */
  readonly outputChars: number
  /** Accepted versions kept of each part. */
  readonly versionsKept: number
  /** Ends a joining command that runs when the plugin is unloaded. */
  readonly signal: AbortSignal
  /** Reports something that went wrong and stops nothing. */
  readonly warn: (text: string) => void
}

/** One run of the joining command that put something into its folder. */
export interface Joined {
  /** Number of the join; see `joinFolder`. */
  readonly number: number
  /** The version of each part that went in, by team id. */
  readonly versions: ReadonlyMap<string, number>
  /** Ids of the teams whose parts the command said came in. */
  readonly arrived: ReadonlySet<string>
  /** The end of what the command printed. */
  readonly output: string
}

/** A hand-over's copy, ready for a judge. */
export interface Entered {
  readonly candidate: Candidate
  /** The whole with this copy in it; undefined for a plan without a joining command and for a part inside another part. */
  readonly join: Joined | undefined
}

/** Why a hand-over's copy is not in the whole; nothing of it is left. */
export type NotJoined =
  /** The joining command failed; `ended` reads after the command. */
  | { readonly kind: 'failed'; readonly command: string; readonly ended: string; readonly output: string }
  /** The command ended well, and parts that have to come in did not. */
  | { readonly kind: 'lost'; readonly command: string; readonly teams: readonly string[]; readonly output: string }
  /** The command ended well and did not say that this part came in. */
  | { readonly kind: 'not-arrived'; readonly command: string; readonly output: string }

/** What became of a hand-over on its way to a judge. */
export type Entering =
  | { readonly kind: 'entered'; readonly entered: Entered }
  | { readonly kind: 'not-copied'; readonly reason: string }
  | NotJoined

/** What became of a copy a judge has let in. */
export type GoingIn =
  /** It is the newest version. `before` is the version it follows, while that is still kept. */
  | { readonly kind: 'in'; readonly entry: PartEntry; readonly before: number | undefined; readonly join: Joined | undefined }
  /** Another version of the same part went in while the judge looked. */
  | { readonly kind: 'overtaken'; readonly version: number }
  /** It was not wanted any more before it was in. */
  | { readonly kind: 'unwanted' }
  | NotJoined

/** One run of the joining command with parts that wait for it. */
export interface Tried {
  readonly command: string
  /** The end of what it printed, after how it ended when it failed. */
  readonly output: string
  /** Ids of the teams whose waiting parts were put among the parts. */
  readonly teams: readonly string[]
  /** Those of `teams` whose part did not come in. */
  readonly missing: readonly string[]
}

/** The versions of a plan's parts and the whole they make. */
export interface Whole {
  /** The newest accepted version of each part, by team id. */
  readonly entries: ReadonlyMap<string, PartEntry>
  /** Whether a part is being copied or a joining command runs, or waits for its turn. */
  readonly busy: boolean
  /**
   * @returns the folder of the newest whole, from the parts folder: what a joining command made, or, without one, the
   * newest version of the part of the team that makes the whole. Undefined while there is none.
   */
  newest(): string | undefined
  /**
   * Copy a folder as the next version of a team's part and join it with the newest version of every other part.
   * @param team - id of the team whose part it is.
   * @param from - absolute path of the folder.
   * @returns the copy, or why there is none; never rejects for a command or a copy that fails.
   */
  enter(team: string, from: string): Promise<Entering>
  /**
   * Run the joining command of a new version of the team that makes the whole once more, with parts that wait because
   * the version before did not bring them in. Nothing that run makes is kept.
   * @param entered - the new version, as {@link Whole.enter} gave it.
   * @param waiting - the absolute folder of each part that waits, by team id.
   * @returns what the command did; undefined for a plan without a joining command.
   */
  tryWith(entered: Entered, waiting: ReadonlyMap<string, string>): Promise<Tried | undefined>
  /**
   * Make a copy the newest version of its part. When another part got a new version since the copy was joined, the
   * joining command runs once more with it.
   * @param entered - what {@link Whole.enter} gave.
   * @param about - `accepted`: the time of day; `maker`: who handed it over; `account`: one line on what it is;
   * `users`: ids of the teams that use the part.
   * @param wanted - whether it is still to go in, asked again after the joining command ran; left out when nothing can
   * stop it.
   * @returns whether it is in; a copy that is not is still there for {@link Whole.leave}. Rejects when the copy
   * could not be marked as accepted.
   */
  goIn(entered: Entered, about: Omit<PartEntry, 'team' | 'version'>, wanted?: () => boolean): Promise<GoingIn>
  /**
   * Remove a copy that does not go in, with the whole it was joined into.
   * @param entered - what {@link Whole.enter} gave.
   */
  leave(entered: Entered): Promise<void>
  /**
   * Read back what a run that was stopped has accepted, and remove what no judge decided on.
   * @param earlier - the highest number that earlier plans had come to in each place of the parts folder, by its path
   * there: their versions and wholes are not taken up.
   */
  restore(earlier: Readonly<Record<string, number>>): Promise<void>
}

/**
 * The parts and the whole of one plan.
 * @param host - the shell, the folder, the plan and the settings.
 * @returns the whole, with no version known until {@link Whole.restore} or the first {@link Whole.goIn}.
 */
export function createWhole(host: WholeHost): Whole {
  const { parts } = host
  const entries = new Map<string, PartEntry>()
  /** How many joins a judge may be looking at hold a version, by `<team>/<version>`. */
  const held = new Map<string, number>()
  /** Numbers of the joins a judge may be looking at. */
  const looking = new Set<number>()
  /** The parts that came into the newest whole; undefined while there is none. */
  let arrivedLast: ReadonlySet<string> | undefined
  const lanes = createLanes()
  /** Copies and joins that have not ended. */
  let running = 0
  const counted = async <T>(work: () => Promise<T>): Promise<T> => {
    running += 1
    try {
      return await work()
    } finally {
      running -= 1
    }
  }

  const hold = (versions: ReadonlyMap<string, number>, by: 1 | -1): void => {
    for (const [team, version] of versions) {
      const key = `${team}/${version}`
      const left = (held.get(key) ?? 0) + by
      if (left === 0) held.delete(key)
      else held.set(key, left)
    }
  }

  const versionsHeld = (team: string): Set<number> => new Set([...held.keys()]
    .filter(key => key.startsWith(`${team}/`))
    .map(key => Number(key.slice(team.length + 1)))
    .filter(Number.isInteger))

  /** The version of every part directly under `teams/` that has one, with this copy in the place of its part's newest. */
  const withNewest = (candidate: Candidate): Map<string, number> => new Map(host.plan().teams.flatMap(({ id }) => {
    if (outerTeam(id) !== undefined) return []
    const version = id === candidate.team ? candidate.version : entries.get(id)?.version
    return version === undefined ? [] : [[id, version] as const]
  }))

  /** Run a joining command over versions of the parts, in a new folder. */
  const run = (versions: ReadonlyMap<string, number>, owner: string, command: string): ReturnType<typeof joinParts> => {
    const { timeoutMs, outputChars, signal } = host
    return joinParts(host.shell, { parts, versions, owner, command, timeoutMs, outputChars, signal })
  }

  /** Join a copy with the newest of the others; a join that is given back is held until it is released. */
  const join = async (candidate: Candidate, owner: string, command: string): Promise<NotJoined | { readonly kind: 'joined'; readonly join: Joined }> => {
    const versions = withNewest(candidate)
    hold(versions, 1)
    const release = (): void => { hold(versions, -1) }
    const ran = await run(versions, owner, command)
    if (ran.kind === 'failed') {
      release()
      return { kind: 'failed', command, ended: ran.ended, output: ran.output }
    }
    const { number, arrived, output } = ran
    // The command is the owner's: a new one has to bring in every part that has a version.
    const due = candidate.team === owner ? [...versions.keys()] : [...arrivedLast ?? []].filter(team => versions.has(team))
    const teams = due.filter(team => team !== owner && team !== candidate.team && !arrived.has(team))
    if (teams.length > 0 || (candidate.team !== owner && !arrived.has(candidate.team))) {
      release()
      await dropJoin(parts, number)
      return teams.length > 0 ? { kind: 'lost', command, teams, output } : { kind: 'not-arrived', command, output }
    }
    looking.add(number)
    return { kind: 'joined', join: { number, versions, arrived, output } }
  }

  /** Let go of a join and the versions in it, and remove its folder. */
  const leaveJoin = async (joined: Joined): Promise<void> => {
    // One that was let go before is passed over.
    if (!looking.delete(joined.number)) return
    hold(joined.versions, -1)
    await dropJoin(parts, joined.number)
  }

  const goIn = async (entered: Entered, about: Omit<PartEntry, 'team' | 'version'>, wanted?: () => boolean): Promise<GoingIn> => {
    if (wanted?.() === false) return { kind: 'unwanted' }
    const { candidate } = entered
    const { team, version } = candidate
    const newest = entries.get(team)?.version
    if (newest !== undefined && newest !== candidate.before) return { kind: 'overtaken', version: newest }
    let joined = entered.join
    const whole = host.plan().whole
    if (joined !== undefined && whole?.join !== undefined) {
      const now = withNewest(candidate)
      const first = joined
      if (now.size !== first.versions.size || [...now].some(([id, number]) => first.versions.get(id) !== number)) {
        const again = await join(candidate, whole.owner, whole.join)
        if (again.kind !== 'joined') return again
        joined = again.join
        await leaveJoin(first)
        if (wanted?.() === false) {
          await leaveJoin(joined)
          return { kind: 'unwanted' }
        }
      }
    }
    const entry: PartEntry = { team, version, ...about }
    let kept: number[]
    try {
      kept = await accept(parts, candidate, indexText([entry]), { count: host.versionsKept, inUse: versionsHeld(team) })
    } catch (error: unknown) {
      if (joined !== undefined && joined !== entered.join) await leaveJoin(joined)
      throw error
    }
    entries.set(team, entry)
    if (joined !== undefined) {
      looking.delete(joined.number)
      hold(joined.versions, -1)
      try {
        await keepJoin(parts, joined.number, looking)
        arrivedLast = joined.arrived
      } catch (error: unknown) {
        // The version is accepted all the same; the whole before it stays the newest until the next join.
        host.warn(`the whole with version ${version} of ${JSON.stringify(team)} could not be kept: ${errorMessage(error)}`)
      }
    }
    return { kind: 'in', entry, before: candidate.before !== undefined && kept.includes(candidate.before) ? candidate.before : undefined, join: joined }
  }

  return {
    entries,
    get busy() { return running > 0 },
    newest() {
      if (arrivedLast !== undefined) return `${WHOLE_FOLDER}/${CURRENT}`
      const owner = host.plan().whole?.owner
      return owner !== undefined && entries.has(owner) ? `${owner}/${CURRENT}` : undefined
    },
    enter: (team, from) => counted(async () => {
      // What goes in while the folder is being copied is not in the copy.
      const before = entries.get(team)?.version
      let candidate: Candidate
      try {
        candidate = { ...await copyIn({ from, parts, team }), before }
      } catch (error: unknown) {
        return { kind: 'not-copied', reason: errorMessage(error) }
      }
      const whole = host.plan().whole
      if (whole?.join === undefined || outerTeam(team) !== undefined) return { kind: 'entered', entered: { candidate, join: undefined } }
      const ran = await join(candidate, whole.owner, whole.join)
      if (ran.kind === 'joined') return { kind: 'entered', entered: { candidate, join: ran.join } }
      await discard(parts, candidate)
      return ran
    }),
    tryWith: (entered, waiting) => counted(async () => {
      const whole = host.plan().whole
      if (whole?.join === undefined) return undefined
      const teams = [...waiting.keys()]
      const copies: Candidate[] = []
      try {
        for (const [team, from] of waiting) copies.push(await copyIn({ from, parts, team }))
        const versions = new Map([...withNewest(entered.candidate), ...copies.map(({ team, version }) => [team, version] as const)])
        hold(versions, 1)
        const ran = await run(versions, whole.owner, whole.join)
        hold(versions, -1)
        if (ran.kind === 'failed') return { command: whole.join, output: `It ${ran.ended}.\n${ran.output}`, teams, missing: teams }
        await dropJoin(parts, ran.number)
        return { command: whole.join, output: ran.output, teams, missing: teams.filter(team => !ran.arrived.has(team)) }
      } finally {
        for (const copy of copies) await discard(parts, copy)
      }
    }),
    goIn: (entered, about, wanted) => counted(() => lanes.run('in', () => goIn(entered, about, wanted))),
    async leave(entered) {
      try {
        if (entered.join !== undefined) await leaveJoin(entered.join)
      } finally {
        await discard(parts, entered.candidate)
      }
    },
    async restore(earlier) {
      const isOwn = (place: string, number: number): boolean => number > (earlier[place] ?? 0)
      for (const { id } of host.plan().teams) {
        const newest = await repair(parts, id)
        const entry = newest === undefined ? undefined : readIndex(newest.line).at(0)
        if (entry !== undefined && isOwn(id, entry.version)) entries.set(id, entry)
      }
      await repairJoins(parts)
      const newest = await currentJoin(parts)
      arrivedLast = newest !== undefined && isOwn(WHOLE_FOLDER, newest.number) ? newest.arrived : undefined
    },
  }
}
