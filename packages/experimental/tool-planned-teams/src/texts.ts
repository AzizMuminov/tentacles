/**
 * Every text an agent of the colony is given. None of them names a kind of work: what belongs to one job is written by
 * its planners, into the colony's folder.
 * @module
 */

import { MEASURE_FILE } from './files.ts'
import type { Rules, Said } from './files.ts'
import type { Settings } from './settings.ts'
import type { Part } from './state.ts'

const CUT = '\n[… the rest was left out]'

/**
 * Cut a text to a number of characters.
 * @param text - the text.
 * @param chars - the most characters, the mark of the cut included.
 * @returns the text, or its start with a mark that something was left out.
 */
export function bound(text: string, chars: number): string {
  return text.length <= chars ? text : `${text.slice(0, Math.max(0, chars - CUT.length))}${CUT}`
}

/**
 * The first line of a text, cut to a number of characters.
 * @param text - the text.
 * @param chars - the most characters.
 * @returns the line.
 */
export function firstLine(text: string, chars = 160): string {
  const line = text.trim().split('\n', 1)[0] ?? ''
  return line.length <= chars ? line : `${line.slice(0, chars - 1)}…`
}

/** A team as others are told about it. */
export interface TeamLine {
  readonly team: string
  readonly goal: string
  /** Its state, or `paused`, `stopped` or `ended`. */
  readonly standing: string
}

/** A named part, and who makes it. */
export interface PartLine extends Part {
  /** How the teams hired for it stand; `undefined` while nobody was hired for it. */
  readonly standing: string | undefined
}

/** A goal above a team's own. */
export interface AboveLine extends TeamLine {
  readonly parts: readonly string[]
}

const list = (items: readonly string[]): string => items.map(item => `- ${item}`).join('\n')
const named = (teams: readonly string[]): string => teams.map(team => `\`${team}\``).join(', ')
const section = (title: string, body: string | undefined): string[] => body === undefined || body.length === 0 ? [] : [`# ${title}\n\n${body}`]

/** What everybody in the colony knows about it. */
export const everyoneText = ({ dir }: Settings): string => `You are one of many agents in a colony. Someone hired you for this piece. You can hire too, and so can everyone you hire. Think of teams as folders: the workers of a team are the files in it, and the teams it hires are folders in it, as deep as the work goes. A piece that holds several separate things comes out better when each of them has someone's whole attention, so share it. A piece that hangs closely together is best made by one. Whenever you hire, go by \`${dir}/${MEASURE_FILE}\`: it says with examples what is worth a team in this job, and what is worth one worker. Something tiny is never worth a team. What every team is doing, the goals above yours and the rules of this job are in \`${dir}/\`. If you need something another team has, ask that team.`

/** What a manager is there for. */
export const MANAGER_TEXT = 'You manage this team. The goal is yours, and the parts are made by those you hire. Hire for every part, say what the finished part has to be, and open what comes back before you take it. If it falls short, say what is missing or hire again. Join the parts and mend small things yourself. When you notice that you are making a part, hire for it instead.'

/** What a planner is there for. */
export const plannerText = ({ dir, tools }: Settings): string => `You are a planner of a colony of agents. You make no part of the work yourself, and you do not plan it out: teams do the work, and each finds out what its own piece is made of when it starts.

Think of teams as folders. A team is a folder, and its workers are the files in it. A file is a piece that the user would notice if it were poor, and one worker makes it with everything small that is in it. Whatever holds several such pieces is a folder again: a team with workers and teams of its own. The pieces of one thing lie in the folder of that thing. The whole colony should look like a well-ordered project, with folders in folders as deep as the work goes, and no folder that is one long list of files.

Yours is what all of them need to know. It is in \`${dir}/\`:

- \`${dir}/JOB.md\`, about half a page: what is being made and for whom, what holds for everybody whatever they make, and where files go. Every agent is given it whole. How the work is divided, and where a part goes or how large it is, belongs neither in it nor in a file beside it: a team that has parts made settles that.
- \`${dir}/${MEASURE_FILE}\`: examples from this job of what is worth a team and what is worth one worker. Write them as a tree of folders and open only one folder on each level: follow one thing of this job from the whole of it down to a folder that holds only files, and name all of these; one name on each line, with \`team\` or \`worker\` behind it. Do the same with one thing of another kind, and leave the rest out. Judge by the size and the detail of what the user asks for. The small pieces of a thing are one worker's all together, never one each, and something tiny is never a folder. The colony can hold thousands of agents, so do not save on them: many things get many teams, and a thing with many pieces gets many workers. Where the user says who makes what, go by their words. These are examples and not a list of what to hire for: a team still finds out itself what its piece is made of.
- \`${dir}/roles/manager.md\` and \`${dir}/roles/worker.md\`: words for the managers or the workers of this job, once you know something that makes them better at it.
- checks, which you add with \`${tools.setCheck}\`: programs that look at every result that is handed in.

The program writes everything else in there.

With \`${tools.hire}\` you hire a team for what has to be made. Say what it has to be when it is finished, not how to make it, and use the user's own words where they state it. What has to work or be seen together is one goal for one team, however much it is: that team hires for the parts and joins them, and those it hires do the same with theirs. When the user asks for many teams, they come about this way, below the one you hire. If you hired for the parts one by one, nobody would join them.`

/** What the agent is there for that says what a goal is made of. */
export const ASKER_TEXT = 'You are asked what a goal is made of. Others make it. Answer the question from what you are given.'

/** How the pictures of the user are named to an agent. */
export function picturesText(pictures: readonly string[]): string | undefined {
  return pictures.length === 0 ? undefined : `The user gave these pictures: ${pictures.map(file => `\`${file}\``).join(', ')}. Open the ones your piece appears in before you begin, and again when you compare.`
}

/** What the user said later that concerns a team, the newest words kept. */
export function saidText(said: readonly Said[], team: string | undefined, chars: number): string | undefined {
  const own = said.filter(({ to }) => to === undefined || team === undefined || `${team}/`.startsWith(`${to}/`) || `${to}/`.startsWith(`${team}/`))
  const kept: string[] = []
  let size = 0
  for (const { at, to, text } of own.toReversed()) {
    const line = `${at}${to === undefined ? '' : `, to \`${to}\``}: ${text}`
    size += line.length
    if (kept.length > 0 && size > chars) return list(['(earlier words were left out)', ...kept])
    kept.unshift(bound(line, chars))
  }
  return kept.length === 0 ? undefined : list(kept)
}

const partLine = ({ name, finished, people, standing }: PartLine): string =>
  `${name} (${people === 'one' ? 'one person' : 'several people'}${standing === undefined ? '' : `; ${standing}`}): ${finished}`

const teamLine = ({ team, goal, standing }: TeamLine): string => `\`${team}\` (${standing}): ${firstLine(goal)}`

/**
 * A list of teams, one line each.
 * @param teams - the teams.
 * @param most - the most lines.
 * @returns the lines; undefined when there is no team.
 */
export function teamsText(teams: readonly TeamLine[], most: number): string | undefined {
  if (teams.length === 0) return undefined
  const more = teams.length - most
  return list([...teams.slice(0, most).map(teamLine), ...more > 0 ? [`and ${more} more`] : []])
}

const hireForParts = (settings: Settings, together: string): string => `Call \`${settings.tools.hire}\` once for each of them. Begin the goal with the name of the part, then a colon, then what it has to be when it is finished; more than is said here, where you know more.${together.length === 0 ? '' : ` When they are in: ${together}`}`

/** What a manager is told about the parts of its goal. */
export function partsText(settings: Settings, parts: readonly PartLine[], together: string): string {
  return `If several people made this together, each would make one of these:\n\n${list(parts.map(partLine))}\n\n${hireForParts(settings, together)}`
}

/** The first message of an agent that works on a team's goal. */
export function briefText(settings: Settings, brief: {
  readonly task: string
  readonly pictures: readonly string[]
  readonly said: string | undefined
  readonly rules: Rules
  readonly above: readonly AboveLine[]
  readonly others: string | undefined
  readonly team: string
  readonly hiredBy: string
  readonly goal: string
  readonly role: 'manager' | 'worker'
  readonly parts: readonly PartLine[]
  readonly together: string
  /** Whether it can hire: false on the deepest level of teams. */
  readonly hires: boolean
  readonly folder: string
  /** What an agent that had this goal before it left behind; undefined for the first. */
  readonly before: string | undefined
}): string {
  const { tools, limits, dir } = settings
  const above = brief.above.map(({ parts, ...line }) => `${teamLine(line)}${parts.length === 0 ? '' : `\n  Its parts: ${parts.join('; ')}`}`)
  const working = [
    `Your folder is \`${brief.folder}\`. Those you hire each get a folder of their own inside it.`,
    `When your goal is reached, look at the result itself: run it, open it, hold it beside what the user gave. Then call \`${tools.handIn}\`. Whoever hired you opens it as well and takes it, or says what is missing.`,
    ...brief.hires ? [] : ['You are at the deepest level of teams, so you make it yourself.'],
    ...brief.hires && brief.role === 'worker' ? [`If your piece turns out to hold several separate things, call \`${tools.split}\`: you are told what they are, and you manage them from then on.`] : [],
  ]
  return [
    ...section('What the user asked for', brief.task),
    ...section('Their pictures', picturesText(brief.pictures)),
    ...section('What the user said since', brief.said),
    ...section('This job', bound(brief.rules.job, limits.jobChars)),
    ...section('What is worth a team in this job, and what is worth one worker', bound(brief.rules.measure, limits.jobChars)),
    ...section(`For the ${brief.role}s of this job`, bound(brief.rules[brief.role], limits.jobChars)),
    ...section('The goals above yours, from the top', list(above)),
    ...section('Teams beside yours', brief.others),
    ...section('Your goal', `You are \`${brief.team}\`, hired by ${brief.hiredBy === 'planner' ? 'the planner' : `\`${brief.hiredBy}\``}.\n\n${brief.goal}`),
    ...section('What it is made of', brief.parts.length === 0 ? undefined : partsText(settings, brief.parts, brief.together)),
    ...section('What was done before you', brief.before),
    ...section('Working here', `${list(working)}\n- The state of every team is in \`${dir}/TEAMS.md\`, and in full in \`${dir}/teams/\`.`),
  ].join('\n\n')
}

/** What an agent that takes over from one that is gone is told. */
export function beforeText(settings: Settings, before: {
  readonly team: string
  readonly standing: string
  readonly missing: string | undefined
  readonly result: string | undefined
}): string {
  return [
    `Another agent worked on this goal and is gone; the state was \`${before.standing}\`. Go on from what is in the folder. What was handed in and found is in \`${settings.dir}/records/${before.team}.md\`.`,
    ...before.missing === undefined ? [] : [`Still missing: ${before.missing}`],
    ...before.result === undefined ? [] : [`It had said about its result: ${before.result}`],
  ].join('\n\n')
}

/** What an agent is told each time it wakes: its goal and how its team stands. */
export function reminderText(settings: Settings, view: {
  readonly team: string
  readonly goal: string
  readonly state: string
  readonly stateGoal: string
  readonly role: 'manager' | 'worker'
  readonly missing: string | undefined
  readonly parts: readonly PartLine[]
  readonly hires: readonly TeamLine[]
  readonly waitsFor: readonly string[]
}): string {
  const open = view.parts.filter(part => part.standing === undefined).map(part => part.name)
  return [
    `Where \`${view.team}\` stands. The goal: ${view.goal}`,
    `State: ${view.state}. ${view.stateGoal}`,
    ...view.missing === undefined || view.stateGoal.includes(view.missing) ? [] : [`Missing: ${view.missing}`],
    ...view.role === 'manager' ? ['You manage this team: the parts are made by those you hire.'] : [],
    ...view.hires.length === 0 ? [] : [`Those you hired:\n${list(view.hires.map(({ team, standing }) => `\`${team}\`: ${standing}`))}`],
    ...open.length === 0 ? [] : [`Nobody was hired yet for: ${open.join('; ')}. Call \`${settings.tools.hire}\` for each.`],
    ...view.waitsFor.length === 0 ? [] : [`You wait for ${named(view.waitsFor)}.`],
  ].join('\n\n')
}

/** What an agent at work is told when a planner changed what everybody has to know. */
export function changedRulesText(settings: Settings, role: 'manager' | 'worker', old: Rules, rules: Rules): string {
  const { dir, limits } = settings
  return [
    'A planner changed what this job\'s agents have to know. It holds from now on:',
    ...old.job === rules.job ? [] : [`# \`${dir}/JOB.md\`\n\n${bound(rules.job, limits.jobChars)}`],
    ...old.measure === rules.measure ? [] : [`# \`${dir}/${MEASURE_FILE}\`\n\n${bound(rules.measure, limits.jobChars)}`],
    ...old[role] === rules[role] ? [] : [`# \`${dir}/roles/${role}.md\`\n\n${bound(rules[role], limits.jobChars)}`],
  ].join('\n\n')
}

/** The answer to a hire. */
export function hiredText(hired: {
  readonly team: string
  readonly parts: readonly string[]
  readonly asked: boolean
  /** Parts that still need somebody, when the goal begins with none of them. */
  readonly unknown: readonly string[]
}): string {
  const { team, parts, asked, unknown } = hired
  return [
    `Hired \`${team}\`${parts.length === 0 ? '' : ` for: ${parts.join('; ')}`}.`,
    asked ? 'It is asked first what it is made of; then one agent makes it, or a manager hires for its parts.' : 'One agent makes it.',
    'You get a message when it hands in, or if it stops.',
    ...unknown.length === 0 ? [] : [`This goal does not begin with one of the parts named to you that still need somebody: ${unknown.join('; ')}.`],
  ].join(' ')
}

/** What an agent is told that asked again what its goal is made of. */
export function splitText(settings: Settings, parts: readonly PartLine[], together: string): string {
  if (parts.length === 0) return 'It is one thing: make it yourself.'
  return `${MANAGER_TEXT}\n\n${partsText(settings, parts, together)}`
}

/** What a hirer is told when a team it hired hands in. */
export function handedInText(settings: Settings, given: {
  readonly team: string
  readonly goal: string
  readonly account: string
  readonly folder: string
  readonly checks: readonly string[]
  readonly times: number
}): string {
  return [
    `\`${given.team}\` has handed in${given.times > 1 ? `, for the ${given.times}. time` : ''}: ${given.account}`,
    `It is in \`${given.folder}\`.${given.checks.length === 0 ? '' : ` These checks let it through: ${given.checks.join(', ')}.`}`,
    `Its goal: ${given.goal}`,
    `Open it and hold it against its goal and against what the user wants. Then call \`${settings.tools.judge}\`: take it, or say what is missing. What you see wrong outside this piece, tell the team that makes it, or whoever hired you.`,
  ].join('\n\n')
}

/** What a team is told when its result was not taken. */
export function refusedText(settings: Settings, refused: {
  readonly by: string
  readonly found: string
  readonly missing: string
  readonly role: 'manager' | 'worker'
}): string {
  const { tools } = settings
  return [
    `Your result was not taken yet. ${refused.by} found: ${refused.found}`,
    ...refused.missing === refused.found ? [] : [`Missing: ${refused.missing}`],
    `${refused.role === 'manager' ? `Hire for what is missing, send the part back with \`${tools.changeTeam}\`, or mend it yourself where it is small.` : 'Get in what is missing.'} Then call \`${tools.handIn}\` again.`,
  ].join('\n\n')
}

/** What a hirer is told when a planner looked at a result it had taken. */
export function lookedText(team: string, found: string, missing: string | undefined, allDone: boolean): string {
  if (missing !== undefined) return `A planner looked at \`${team}\` as well and sent it back. It found: ${found}\n\nMissing: ${missing}\n\nYou get a message when it hands in again.`
  return `A planner looked at \`${team}\` as well and took it. It found: ${found}${allDone ? '\n\nEverything you hired for is done.' : ''}`
}

/** What a hirer is told when a team stopped before handing in. */
export function stoppedText(settings: Settings, team: string, words: string): string {
  return `\`${team}\` stopped before it handed in. ${words.length === 0 ? 'It wrote nothing.' : `The last it wrote: ${words}`}\n\nWrite to it with \`${settings.messageTool}\` if it is to go on. Or end it with \`${settings.tools.changeTeam}\` and hire again.`
}

/** Names of what a team has left to do before it can hand in. */
export interface LeftNames {
  /** Hires whose result waits to be judged. */
  readonly toJudge: readonly string[]
  /** Hires at work, or judged by somebody else. */
  readonly atWork: readonly string[]
  /** Hires that stopped before handing in. */
  readonly stopped: readonly string[]
  /** Parts nobody was hired for. */
  readonly toHire: readonly string[]
}

/** What an agent is told that would end its turn with something left to do. */
export function nudgeText(settings: Settings, left: Omit<LeftNames, 'atWork'>): string {
  const { tools } = settings
  if (left.toJudge.length > 0) return `${named(left.toJudge)} handed in and ${left.toJudge.length === 1 ? 'waits' : 'wait'} for you. Open the result, then call \`${tools.judge}\`.`
  if (left.stopped.length > 0) return `${named(left.stopped)} stopped before handing in, and nobody works on that now. Write to it, or end it with \`${tools.changeTeam}\` and hire again.`
  if (left.toHire.length > 0) return `Nobody was hired yet for: ${left.toHire.join('; ')}. Call \`${tools.hire}\` for each.`
  return `Your goal is still open and nobody works for you. Go on, or call \`${tools.handIn}\` when it is reached.`
}

/** Why a result cannot be handed in yet. */
export function notYetText(settings: Settings, left: LeftNames): string {
  const { tools } = settings
  if (left.toJudge.length + left.stopped.length > 0) return `Not handed in: ${nudgeText(settings, left)}`
  if (left.toHire.length > 0) return `Not handed in: nobody was hired for ${left.toHire.join('; ')}. Call \`${tools.hire}\` for each. If your goal is no longer made of these, call \`${tools.split}\` to have it asked again.`
  return `Not handed in: ${named(left.atWork)} ${left.atWork.length === 1 ? 'is' : 'are'} not done. You get a message about each.`
}

/** What a team is told whose goal somebody changed. */
export function changedGoalText(settings: Settings, by: string, old: string, goal: string): string {
  return `${by} changed your goal. It was: ${old}\n\nIt is now: ${goal}\n\nSee what that changes in what is there. If it is made of other things now, call \`${settings.tools.split}\`.`
}

/** What a team is told when one below it is opened again. */
export function reopenedText(settings: Settings, team: string, by: string): string {
  return `${by} changed the goal of \`${team}\`, which was done. You get a message when it hands in again. Then join it anew and call \`${settings.tools.handIn}\`.`
}

/** What everybody who waited for a team is told. */
export function waitedForText(team: string, folder: string, ended: string | undefined): string {
  return ended === undefined ? `\`${team}\`, which you waited for, is done. It is in \`${folder}\`.` : `\`${team}\`, which you waited for, was ended: ${ended}`
}

/** What a hirer is told when somebody else ended a team it hired. */
export function endedText(settings: Settings, team: string, by: string, why: string): string {
  return `${by} ended \`${team}\`: ${why}\n\nHire again with \`${settings.tools.hire}\` if its part is still needed.`
}

/** What a hirer is told that took a result. */
export function takenText(team: string, looks: boolean, left: LeftNames): string {
  if (looks) return `You took \`${team}\`. A planner looks at it as well; you get a message.`
  const open = [
    ...left.toJudge.length === 0 ? [] : [`Waiting for you: ${named(left.toJudge)}.`],
    ...left.stopped.length === 0 ? [] : [`Stopped: ${named(left.stopped)}.`],
    ...left.atWork.length === 0 ? [] : [`Still at work: ${named(left.atWork)}.`],
    ...left.toHire.length === 0 ? [] : [`Nobody was hired yet for: ${left.toHire.join('; ')}.`],
  ]
  return `You took \`${team}\`. ${open.length === 0 ? 'Everything you hired for is done.' : open.join(' ')}`
}

/** What each state of a team is there to reach. */
export const stateGoals = {
  asked: 'Find out what it is made of.',
  hiring: (parts: readonly string[]): string => `Hire for every part: ${parts.join('; ')}.`,
  joining: (together: string): string => together.length === 0 ? 'Get every part made and join them.' : `Get every part made and join them. ${together}`,
  making: (finished: string | undefined): string => finished === undefined || finished.length === 0 ? 'Make it, and hold it beside the goal and what the user gave.' : `Make it. ${finished}`,
  missing: (missing: string): string => `Get in what is missing: ${missing}`,
  changed: 'See what the changed goal changes in what is there.',
  reopened: (team: string): string => `Join \`${team}\` anew when it has handed in again.`,
  checking: 'The checks of this job look at the result.',
  opening: (hirer: string): string => `\`${hirer}\` opens the result and holds it against the goal.`,
  looking: 'A planner looks at the result as the user would.',
  taken: 'It was taken.',
} as const

/**
 * The state of every team and worker, as the file says it that everybody reads: one line each, a team's hires below it.
 * @param teams - the teams from the top; `people`: how many a manager has hired, `worker` for one agent that makes the goal
 * itself, undefined while it is not known which it will be.
 * @returns the content of the file.
 */
export function overviewText(teams: readonly (TeamLine & { readonly level: number; readonly people: number | 'worker' | undefined })[]): string {
  const lines = teams.map(({ level, people, team, goal, standing }) => {
    const who = people === undefined ? [] : [people === 'worker' ? 'one worker' : people === 0 ? 'team' : `team of ${people}`]
    return `${'  '.repeat(level - 1)}- \`${team}\` (${[...who, standing].join(', ')}): ${firstLine(goal)}`
  })
  return `# Teams and workers\n\n${lines.join('\n')}\n`
}

/** What the sender of a message to the first agent is told. */
export function rootUnreadText(root: string, hiredBy: string | undefined): string {
  return `\`${root}\` reads no messages while the colony works. ${hiredBy === undefined || hiredBy === 'planner' ? 'Decide yourself, and say in your result what you decided.' : `Write to \`${hiredBy}\`, who hired you.`}`
}

/** What the first planner is told beside the user's task. */
export function firstCallText(settings: Settings, pictures: readonly string[]): string {
  const { dir, tools } = settings
  return [
    `Look at what the user asks for and at what came with it.${pictures.length === 0 ? '' : ` Their pictures: ${pictures.map(file => `\`${file}\``).join(', ')}.`}`,
    `Write \`${dir}/JOB.md\` and \`${dir}/${MEASURE_FILE}\`. Then call \`${tools.hire}\`, and end your turn.`,
    'A fresh planner is called when a result is in that it has to look at, when a check refuses the same team again, when a team stops, and when the user says something. It knows only what the files say.',
  ].join('\n\n')
}

/** What the first planner is told when it ends its turn and nobody was hired. */
export function nobodyHiredText(settings: Settings): string {
  return `Nobody is hired yet, so nothing is being made. Call \`${settings.tools.hire}\`.`
}

/** Why a planner is called. */
export type Call =
  | {
    readonly kind: 'look'
    readonly team: string
    readonly goal: string
    readonly folder: string
    readonly account: string
    readonly checks: readonly string[]
    /** Who took it already, and what they found; undefined when its hirer was a planner. */
    readonly taken: { readonly by: string; readonly found: string } | undefined
    /** What earlier looks found missing. */
    readonly earlier: readonly string[]
  }
  | { readonly kind: 'refused'; readonly team: string; readonly check: string; readonly times: number; readonly found: string }
  | { readonly kind: 'broken'; readonly team: string; readonly check: string; readonly command: string; readonly found: string }
  | { readonly kind: 'stopped'; readonly team: string; readonly goal: string; readonly words: string }
  | { readonly kind: 'said'; readonly text: string }

function callText(settings: Settings, call: Call): string {
  const { dir, tools } = settings
  switch (call.kind) {
    case 'look':
      return [
        `\`${call.team}\` handed in its result: ${call.account}`,
        `It is in \`${call.folder}\`.${call.checks.length === 0 ? '' : ` These checks let it through: ${call.checks.join(', ')}.`}`,
        `Its goal: ${call.goal}`,
        ...call.taken === undefined ? [] : [`\`${call.taken.by}\` opened it and took it. It found: ${call.taken.found}`],
        `Open the result yourself and look at it as the user would, beside what they said and the pictures they gave. Then call \`${tools.judge}\` with what you saw, and with what is missing if something is. The team gets your words.`,
        ...call.taken === undefined ? [] : [`Report what you see wrong outside this piece as well. Write it to \`${call.taken.by}\`, who joins the pieces, with \`${settings.messageTool}\`: what is wrong, and what the user said or gave that shows it.`],
        ...call.earlier.length === 0
          ? []
          : [`Earlier looks sent it back for:\n${list(call.earlier)}\n\nIf it does not get further, sending it back once more will not help. Then change what it is asked for with \`${tools.changeTeam}\`, or take it and say what stays open.`],
        `After that, think of the teams still to come. What did this one show that they should know? A rule goes into \`${dir}/JOB.md\`, words for a role into \`${dir}/roles/\`, and what a program can tell into a check. Leave out what only this team needed. \`${dir}/JOB.md\` stays about a page. If there is nothing, change nothing.`,
      ].join('\n\n')
    case 'refused':
      return `The check \`${call.check}\` has refused the result of \`${call.team}\` ${call.times} times in a row. The last time it said:\n\n${call.found}\n\nThe team goes on working on it. Look at the result and at the check. If the check is wrong, replace it with \`${tools.setCheck}\`. If the team does not know something, write it where it belongs: \`${dir}/JOB.md\`, \`${dir}/roles/\`, or the team's goal with \`${tools.changeTeam}\`.`
    case 'broken':
      return `The check \`${call.check}\` could not tell anything about the result of \`${call.team}\`, because it failed itself. The result went on without it. Its command: \`${call.command}\`\n\n${call.found}\n\nMend it with \`${tools.setCheck}\`, or take it out.`
    case 'stopped':
      return `\`${call.team}\`, which a planner hired, stopped before it handed in. ${call.words.length === 0 ? 'It wrote nothing.' : `The last it wrote: ${call.words}`}\n\nIts goal: ${call.goal}\n\nWrite to it with \`${settings.messageTool}\` if it is to go on. Or end it with \`${tools.changeTeam}\` and hire again. If you do neither, it is ended when you are done.`
    case 'said':
      return `The user says: ${call.text}\n\nDecide what this changes, and see that it reaches everybody it concerns, in the user's own words: with \`${tools.changeTeam}\` where it changes the goal of a team, in \`${dir}/JOB.md\` where all have to keep to it, with \`${tools.hire}\` where something new is to be made. A result the user is not content with goes back by a changed goal, also when it was done.`
  }
}

/** The whole message a called planner starts with. */
export function plannerCallText(settings: Settings, state: {
  readonly task: string
  readonly pictures: readonly string[]
  readonly said: string | undefined
  readonly rules: Rules
  readonly teams: string | undefined
  readonly checks: readonly string[]
}, call: Call): string {
  const { dir } = settings
  return [
    ...section('What the user asked for', state.task),
    ...section('Their pictures', picturesText(state.pictures)),
    ...section('What the user said since', state.said),
    ...section(`\`${dir}/JOB.md\` as it stands`, state.rules.job),
    ...section(`\`${dir}/${MEASURE_FILE}\` as it stands`, state.rules.measure),
    ...section(`\`${dir}/roles/manager.md\` as it stands`, state.rules.manager),
    ...section(`\`${dir}/roles/worker.md\` as it stands`, state.rules.worker),
    ...section('The checks', list(state.checks)),
    ...section('The teams', state.teams),
    ...section('What you are called for', callText(settings, call)),
    'Other planners may be at work beside you: read a file again right before you change it. End your turn when this is done.',
  ].join('\n\n')
}

/** What a planner is told that would end its turn without having judged the result it was called for. */
export function notJudgedText(settings: Settings, team: string): string {
  return `\`${team}\` still waits. Call \`${settings.tools.judge}\` with what you saw, and with what is missing if something is.`
}

/** What an agent is told whose last request to its model failed. */
export const GO_ON_TEXT = 'Your last request was not answered, for a reason outside of you. Go on where you were.'
