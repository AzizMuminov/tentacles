/**
 * The goal lists of a plan's teams: a manager for the first goal of every list, a fresh one for the next goal once a
 * judge found the one before reached, and a fresh planner called back when lists end or a goal does not get on.
 * @module
 */

import { readdir, readFile, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Agent } from '@deepseek-ai/dsh-agent'
// Type-only: the optional `sandboxPolicy` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionId } from '@deepseek-ai/dsh-session'

import { firstOpen, managersOf, messageOf, orAborted, Pulse, teamRun, wholeMoved } from './colony.ts'
import type { Colony, Run, StuckGoal, TeamRun } from './colony.ts'
import { FOLDERS_FILE } from './folders.ts'
import type { Folders } from './folders.ts'
import type { JoinShell } from './join.ts'
import { keepEarlier, keepPlan, keepTask, readEarlier, readTask } from './kept.ts'
import type { Task } from './kept.ts'
import { AS_IT_IS_FILE, STOPPED_FILE } from './lines.ts'
import type { Lines } from './lines.ts'
import { needsReached, startOrder } from './order.ts'
import { goalKey, isWithin, readPlan } from './plan.ts'
import type { Plan, PlanGoal, PlanRules } from './plan.ts'
import { openPostBook } from './posts.ts'
import { hasCode, newestRequest, standingText } from './requests.ts'
import type { Reviews } from './reviews.ts'
import { isOver, workKey } from './seats.ts'
import type { Before, Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Showing } from './showing.ts'
import { managerName, STATUS_FILE, statusText } from './standing.ts'
import type { GoalMark, Standing } from './standing.ts'
import type { Starts } from './starts.ts'
import { openRows, stillOpen } from './stuck.ts'
import { planProblemsText, replanText, stuckLines, withPictures } from './texts.ts'
import type { ListEnd } from './texts.ts'
import { lastNumbers } from './versions.ts'
import { createWhole } from './whole.ts'

/** What the first agent was given when the work began, or began again. */
export interface Asked {
  /** The user's words, word for word. */
  readonly text: string
  /** Absolute paths of the pictures that came with them. */
  readonly pictures: readonly string[]
  /** What the user has to be told about the start. */
  readonly notices: Run['notices']
}

/** Works plans. */
export interface Lists {
  /**
   * Absolute path of the plan folder.
   * @param agent - the first agent.
   * @returns the path.
   */
  planRoot(agent: Agent): string
  /** Planners called back, by Session id. */
  readonly planners: ReadonlySet<SessionId>
  /**
   * Note that a planner that was called back has submitted the plan again.
   * @param id - its Session id.
   */
  resubmitted(id: SessionId): void
  /**
   * Work a plan until nothing is left to start.
   * @param root - the first agent, the root of every other.
   * @param plan - the plan.
   * @param dir - absolute path of the plan folder.
   * @param asked - what the first agent was given now. A run that goes on works for the words it began with, and takes
   * others up as a line of the user.
   * @param standing - what a run that was stopped had come to; undefined for a new plan.
   * @param cancel - ends the work.
   * @returns what each goal list came to, as a text.
   */
  direct(root: Agent, plan: Plan, dir: string, asked: Asked, standing: Standing | undefined, cancel: AbortSignal): Promise<string>
}

function markOf(current: Run, goal: PlanGoal): GoalMark {
  if (current.reached.has(goalKey(goal.team, goal.number))) return { kind: 'reached' }
  const state = current.teams.get(goal.team)
  if (state === undefined || state.next !== goal.number - 1) return { kind: 'not-started' }
  if (state.seat !== undefined) return { kind: 'at-work', manager: state.seat.name }
  return state.stopped === undefined ? { kind: 'not-started' } : { kind: 'stopped', reason: state.stopped }
}

/** The lines of a file in the plan's `results/`; none when it does not exist. */
async function keptLines(dir: string, file: string): Promise<string[]> {
  let text = ''
  try {
    text = await readFile(join(dir, 'results', file), 'utf8')
  } catch (error: unknown) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
  return text.split('\n').map(line => line.trim()).filter(line => line.length > 0)
}

/** Whether a goal asks for the same as before; one that is no longer in the plan does not. Line breaks and spaces do not count. */
function sameGoal(goal: PlanGoal | undefined, before: PlanGoal): boolean {
  const words = ({ text, expected }: PlanGoal): string => JSON.stringify([text, ...expected].map(one => one.replaceAll(/\s+/gu, ' ').trim()))
  return goal !== undefined && words(goal) === words(before)
}

/** The most times the end of the work is put off for a file from outside that has not been taken up. */
const LATE_LOOKS = 5

/** Whether a file from outside waits to be taken up. */
async function isLineThere(dir: string | undefined): Promise<boolean> {
  if (dir === undefined) return false
  // The folder can be missing until somebody puts the first file there.
  const names = await readdir(dir).catch(() => [])
  return names.some(name => name.endsWith('.json'))
}

/** The parts of the plugin the work on goal lists goes through. */
export interface ListParts {
  readonly starts: Starts
  readonly reviews: Reviews
  readonly folders: Folders
  readonly lines: Lines
  readonly showing: Showing
  /** Runs the joining commands. */
  readonly shell: JoinShell
  /** Looks whether the work stands still. */
  readonly look: (current: Run) => void
}

/**
 * Create the work on goal lists.
 * @param colony - the shared state.
 * @param parts - the parts of the plugin it goes through.
 * @param rules - the checks of a plan a deployment decides.
 * @returns the functions.
 */
export function createLists(colony: Colony, parts: ListParts, rules: PlanRules): Lists {
  const { starts, reviews, folders, lines, showing, shell, look } = parts
  const { ctx, settings, life, note } = colony
  const { limits, planDir, tools } = settings
  const planners = new Set<SessionId>()
  /** Planners called back that submitted the plan again and whose change has not been taken over yet. */
  const submitted = new Set<SessionId>()

  /** Replace the status file as a whole. */
  const writeStatus = (current: Run): void => {
    colony.records.replace(join(current.dir, STATUS_FILE), statusText(current.plan, goal => markOf(current, goal)))
    showing.page(current)
  }

  const endList = (current: Run, state: TeamRun, goals: number, stopped: string | undefined): void => {
    state.ended = true
    state.stopped = stopped
    current.ends.push({ team: state.id, reached: Math.min(state.next, goals), goals, stopped })
    if (current.plan.whole?.owner === state.id) wholeMoved(current)
  }

  /** Count a manager as the one at work on the goal that is next in its team's list, until its work has come to an end. */
  const follow = (current: Run, state: TeamRun, seat: Seat, key: string): void => {
    state.seat = seat
    void seat.outcome.promise.then((outcome) => {
      state.seat = undefined
      if (outcome.kind === 'accepted') {
        current.reached.add(key)
        state.next += 1
        state.attempts = 0
        state.lastStop = ''
      } else {
        state.lastStop = outcome.reason
        // What cannot be done as asked is not tried again as it is: the planner hears of it.
        if (outcome.final) state.attempts = settings.goalAttempts
      }
      current.changed.notify()
    })
  }

  // A message brought a manager back whose goal had been given up: the goal is at work again.
  colony.onBack.push((current, seat) => {
    const { planGoal } = seat
    const state = planGoal === undefined ? undefined : current.teams.get(planGoal.team)
    if (planGoal === undefined || state === undefined) return
    seat.outcome = Promise.withResolvers()
    state.ended = false
    state.stopped = undefined
    current.ends = current.ends.filter(one => one.team !== state.id)
    follow(current, state, seat, goalKey(planGoal.team, planGoal.number))
    current.changed.notify()
  })

  /** Put a fresh manager to work on the goal that is next in a team's list. */
  const startManager = (current: Run, team: Plan['teams'][number], state: TeamRun, goal: PlanGoal): void => {
    state.attempts += 1
    // A goal the planner left in place is tried again after its call-back: the count in the name never restarts.
    const key = goalKey(team.id, goal.number)
    const earlier = current.managers.get(key) ?? []
    // A manager a planner's change of the goal ended is named too, whatever number its goal had.
    const ended = current.before.get(team.id)
    current.before.delete(team.id)
    const names = ended?.names.filter(name => !earlier.includes(name)) ?? []
    const had = [...colony.seats.values()].filter(one => one.giver === undefined && earlier.includes(one.name))
    const before: Before = {
      names: [...earlier, ...names], findings: ended?.findings ?? had.flatMap(one => stillOpen(one.open, one.expected)),
    }
    const seat = starts.open({
      role: 'manager',
      giver: undefined,
      called: managerName(team.id, goal.number, earlier.length + 1),
      team: team.id,
      planGoal: goal,
      line: 0,
      task: goal.text,
      expected: goal.expected,
      before,
    })
    starts.succeed(current, had, seat)
    current.managers.set(key, [...earlier, seat.name])
    seat.asIs = current.asIs.has(workKey(seat))
    follow(current, state, seat, key)
    starts.launch(seat, async () => {
      await folders.give(current, seat, `g${goal.number}`)
      // The user stopped it while the folder was being made.
      if (!isOver(seat)) await starts.start(current, seat)
    })
  }

  /**
   * Start a manager for every goal that is next in its list and may start: with the `needs` gate, a goal whose
   * `needs` are all reached; at most `goalsAtWork` goals at work at a time.
   */
  const startReady = (current: Run): void => {
    const open = new Map<PlanGoal, { team: Plan['teams'][number]; state: TeamRun }>()
    for (const team of current.plan.teams) {
      const state = current.teams.get(team.id) ?? teamRun(team.id, firstOpen(current, team), false)
      current.teams.set(team.id, state)
      if (state.seat !== undefined || state.ended) continue
      const goal = team.goals[state.next]
      if (goal === undefined) {
        // A team that a request opened has no list, so there is nothing of it to tell a planner.
        if (team.goals.length === 0) state.ended = true
        else endList(current, state, team.goals.length, undefined)
        continue
      }
      if (settings.needsGate && !needsReached(goal, current.reached)) continue
      if (state.attempts >= settings.goalAttempts) {
        endList(current, state, team.goals.length, `goal ${goalKey(team.id, goal.number)} was not reached: ${state.lastStop}`)
        continue
      }
      open.set(goal, { team, state })
    }
    const atWork = [...current.teams.values()].filter(state => state.seat !== undefined).length
    const free = settings.goalsAtWork === undefined ? open.size : settings.goalsAtWork - atWork
    for (const goal of startOrder([...open.keys()], { owner: current.plan.whole?.owner, reached: current.reached, free })) {
      const next = open.get(goal)
      /* v8 ignore next -- the order holds goals of `open` only */
      if (next === undefined) continue
      startManager(current, next.team, next.state, goal)
    }
  }

  /** Take over what a planner that was called back has changed; `changed` receives the managers whose goal it changed. */
  const takeOver = async (current: Run, plan: Plan, stuck: readonly StuckGoal[], changed: Set<Seat>): Promise<void> => {
    // A team that a request is just opening has no file in the plan folder yet.
    const opening = current.plan.teams.filter(team => team.request !== undefined && plan.teams.every(one => one.id !== team.id)
      && managersOf(colony, team.id).length > 0)
    current.plan = { ...plan, teams: [...plan.teams, ...opening] }
    for (const team of plan.teams) {
      const state = current.teams.get(team.id)
      if (state === undefined || !state.ended || state.closed !== undefined || state.next >= team.goals.length) continue
      state.ended = false
      state.stopped = undefined
      state.attempts = 0
    }
    wholeMoved(current)
    for (const state of [...current.teams.values()]) {
      const { id, seat } = state
      const before = seat?.planGoal
      if (seat === undefined || before === undefined) continue
      // Words the manager took along since are no change of the planner.
      const isSame = sameGoal(plan.teams.find(team => team.id === id)?.goals.find(goal => goal.number === before.number), before)
      if (isSame && stuck.every(one => one.seat !== seat)) continue
      // A hand-over a judge has is decided first: a goal found reached stays reached.
      await seat.judged?.promise
      if (isSame || state.seat !== seat || seat.state === 'accepted' || seat.state === 'replaced') continue
      changed.add(seat)
      current.before.set(id, { names: [seat.name], findings: stillOpen(seat.open, seat.expected) })
      state.attempts = Math.max(0, state.attempts - 1)
      starts.end(current, seat, 'The planner changed this goal, and a new manager takes it.')
      seat.outcome.resolve({ kind: 'stopped', reason: 'the planner changed the goal', final: false })
    }
  }

  /**
   * Call a fresh planner back to the plan, then take over what it changed. A goal at work that the planner changed or
   * gave up has its manager ended, and its next manager does not count as another attempt; every other goal keeps its
   * manager, and for one the planner was told is stuck the count of verdicts in a row starts again.
   */
  const replan = async (current: Run, ends: readonly ListEnd[], stuck: readonly StuckGoal[]): Promise<void> => {
    const changed = new Set<Seat>()
    try {
      await starts.once(current, {
        known: (id) => {
          planners.add(id)
          return () => { planners.delete(id) }
        },
        role: settings.planner,
        label: 'planner: goal lists ended',
        prompt: replanText(withPictures(current.task, current.taskPictures), planDir, ends, tools.plan, stuck, {
          teams: showing.teams(current), requests: showing.requests(current, 0),
        }),
        schema: undefined,
        rank: [1, 0, 0],
      }, () => {
        for (const seat of new Set(stuck.map(one => one.seat))) {
          note(seat, 'Stuck: told the planner', stuckLines(stillOpen(seat.open, seat.expected)))
        }
      })
      // A planner that ended without submitting changed nothing: every ended list stays ended.
      if (submitted.size === 0) return
      submitted.clear()
      const reading = await readPlan(current.dir, limits, rules)
      if (reading.plan === undefined) {
        // The plan as it was before stays in force; the problems are kept for whoever reads the results.
        colony.records.append(join(current.dir, 'results', 'PLAN-PROBLEMS.md'), `${planProblemsText(planDir, reading.problems)}\n\n`)
        return
      }
      await keepPlan(current.dir)
      await takeOver(current, reading.plan, stuck, changed)
    } finally {
      for (const { seat } of stuck) {
        if (!changed.has(seat)) seat.open = openRows(seat.expected.length)
      }
    }
  }

  /** End every list that waits for a goal nobody will reach. */
  const endWaiting = (current: Run, waiting: Plan['teams']): void => {
    for (const team of waiting) {
      const state = current.teams.get(team.id)
      /* v8 ignore next -- every plan team got its state in startReady */
      if (state === undefined) continue
      const goal = team.goals[state.next]
      /* v8 ignore next -- a list that waits has a next goal */
      if (goal === undefined) continue
      endList(current, state, team.goals.length, `goal ${goalKey(team.id, goal.number)} waits for ${goal.needs.join(', ')}, which was not reached`)
    }
  }

  /**
   * What the run works for. A new one keeps what the user wrote; one that goes on works for what was kept, and
   * `isNew` says whether the user wrote something else now.
   */
  const taskOf = async (dir: string, asked: Asked, goesOn: boolean): Promise<{ readonly task: Task; readonly isNew: boolean }> => {
    const kept = goesOn ? await readTask(dir) : undefined
    if (kept !== undefined) return { task: kept, isNew: asked.text.trim() !== kept.text.trim() }
    const plan = { dir, shown: planDir }
    try {
      return { task: await keepTask(plan, asked.text, asked.pictures), isNew: false }
    } catch (error: unknown) {
      asked.notices.push({ text: `The pictures that came with your first words did not reach the teams: ${messageOf(error)}`, how: 'Send them once more with a new line.' })
      return { task: await keepTask(plan, asked.text, []), isNew: false }
    }
  }

  const planRoot = (agent: Agent): string => isAbsolute(planDir) ? planDir : join(ctx.workingDirectory.get(agent.session), planDir)

  return {
    planRoot,
    planners,
    resubmitted(id) { submitted.add(id) },
    async direct(root, plan, dir, asked, standing, cancel) {
      const signal = AbortSignal.any([cancel, life])
      const over = new AbortController()
      const folder = ctx.workingDirectory.get(root.session)
      const parts = join(folder, settings.partsDir)
      if (standing === undefined) {
        // What the user stopped or took as it was in an earlier plan of this folder is not about this one.
        for (const file of [STOPPED_FILE, AS_IT_IS_FILE, FOLDERS_FILE]) await rm(join(dir, 'results', file), { force: true })
        await keepEarlier(dir, { requests: await newestRequest(dir), versions: await lastNumbers(parts) })
      }
      const earlier = await readEarlier(dir)
      const { task, isNew } = await taskOf(dir, asked, standing !== undefined)
      await keepPlan(dir)
      // The runtime gives a name once in a conversation, which can have had a plan before this process started.
      const children = await ctx.subagents.listDescendants(root.id, signal).catch(() => [])
      for (const { depth, path } of children) if (depth === 1 && path !== undefined) colony.names.add(path)
      const { book, problems } = await openPostBook(dir, {
        now: () => new Date(),
        write: (path, text) => { colony.records.replace(path, text) },
      })
      for (const problem of problems) ctx.logger.warn(`${PLUGIN}: ${problem}`)
      const current: Run = {
        root, dir, folder, task: task.text, taskPictures: task.pictures, plan,
        teams: new Map(),
        reached: new Set(standing?.reached),
        managers: new Map(standing?.managers),
        ends: [],
        stuck: [],
        before: new Map(),
        replans: 0,
        planning: false,
        changed: new Pulse(),
        whole: createWhole({
          // Agents write the joining command: it may do what a command of the first agent may.
          shell: {
            resolve: request => shell.resolve({ ...request, sandboxPolicy: ctx.get('sandboxPolicy')?.resolve({ session: root.session }) }),
            execute: spec => shell.execute(spec),
          },
          parts,
          plan: () => current.plan,
          timeoutMs: settings.joining.timeoutMs,
          outputChars: settings.joining.outputChars,
          versionsKept: settings.versionsKept,
          signal: AbortSignal.any([life, over.signal]),
          warn: (text) => { ctx.logger.warn(`${PLUGIN}: ${text}`) },
        }),
        wholeTurn: Promise.withResolvers<void>(),
        over: over.signal,
        notices: [...asked.notices],
        asIs: new Set(await keptLines(dir, AS_IT_IS_FILE)),
        requests: [],
        posts: book,
        folders: new Map(),
        unfinished: new Map(),
        copies: new Map(),
      }
      if (standing !== undefined) {
        // A run stopped while a judge looked at a hand-over left a copy no judge decided on.
        await current.whole.restore(earlier.versions)
        if (plan.whole !== undefined) reviews.writeIndex(current)
      }
      // A list that was reached to its end before this start has been reported already: it ends without a call-back.
      for (const team of plan.teams) {
        if (firstOpen(current, team) < team.goals.length) continue
        current.teams.set(team.id, teamRun(team.id, team.goals.length, true))
      }
      for (const line of await keptLines(dir, STOPPED_FILE)) {
        const [what = '', newest] = line.split(' ')
        for (const team of plan.teams) {
          if (!isWithin(team.id, what)) continue
          current.teams.set(team.id, { ...teamRun(team.id, firstOpen(current, team), true), stopped: 'the user stopped it', closed: Number(newest) })
        }
      }
      colony.run = current
      // It also keeps the process alive while everybody waits for a place, for memory or for the user.
      const timer = setInterval(() => {
        showing.page(current)
        look(current)
      }, settings.messagesPollMs)
      let late = 0
      try {
        if (standing !== undefined) await lines.resume(current, earlier.requests)
        for (const begun of colony.onBegun) begun(current, asked.text)
        if (isNew) {
          await lines.take(current, asked.text, asked.pictures).catch((error: unknown) => {
            current.notices.push({ text: `What you wrote when the work went on was not taken up: ${messageOf(error)}`, how: 'Write it once more.' })
          })
        }
        while (true) {
          signal.throwIfAborted()
          startReady(current)
          writeStatus(current)
          const working = [...current.teams.values()].some(state => state.seat !== undefined)
          // A goal that was reached, or whose manager stopped, since judges left it open is with nobody to be stuck.
          current.stuck = current.stuck.filter(one => current.teams.get(one.team)?.seat === one.seat && one.seat.state !== 'accepted')
          if (!current.planning && current.ends.length + current.stuck.length > 0 && current.replans < settings.replans) {
            current.planning = true
            current.replans += 1
            void replan(current, current.ends.splice(0), current.stuck.splice(0))
              .catch((error: unknown) => { ctx.logger.warn(`${PLUGIN}: the planner could not be called back: ${messageOf(error)}`) })
              .finally(() => {
                current.planning = false
                current.changed.notify()
              })
          } else if (!working && !current.planning && !lines.busy(current)) {
            // Nothing is at work: a list that is still open waits for a goal nobody will reach.
            const waiting = current.plan.teams.filter(team => current.teams.get(team.id)?.ended === false)
            if (waiting.length > 0) {
              endWaiting(current, waiting)
              continue
            }
            if (!settings.stayOpen) {
              if (late >= LATE_LOOKS || !await isLineThere(settings.messagesDir)) break
              // A line of the user that has just been put there is taken up first.
              late += 1
              await sleep(settings.messagesPollMs, undefined, { signal })
              continue
            }
          }
          await orAborted(current.changed.wait(), signal)
        }
      } finally {
        clearInterval(timer)
        over.abort(/* plain-error: reason of the run's own signal, which only ends waits. */ new Error('the work on the plan has ended'))
        writeStatus(current)
        // First, so that nobody is started or told because of the ends below.
        colony.run = undefined
        for (const seat of [...colony.seats.values()]) {
          if (!isOver(seat) && (seat.giver === undefined || isOver(seat.giver))) starts.end(current, seat, 'The work on the plan has ended.')
        }
        showing.page(current)
      }
      await colony.records.settled()
      const ended = current.plan.teams.map((team) => {
        const state = current.teams.get(team.id)
        const done = team.goals.filter(goal => current.reached.has(goalKey(team.id, goal.number))).length
        return `- ${team.id}: ${done} of ${team.goals.length} goals reached${state?.stopped === undefined ? '' : `; ${state.stopped}`}`
      })
      const requests = current.requests.filter(({ request }) => request.from === 'user').map(({ request, standing }) =>
        `- request ${request.number}: ${standingText(standing)}${standing.reason === undefined ? '' : `; ${standing.reason}`}`)
      return `Every goal list has ended.\n${[...ended, ...requests].join('\n')}\nWhat was handed over and what the judges found is in \`${planDir}/results/\`.`
    },
  }
}
