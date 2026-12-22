/**
 * The page the user reads while a plan is worked on, {@link PAGE_FILE} in the plan folder, and the list of teams an
 * agent is shown. Both are written from what the caller gathered; nothing is read or kept here.
 * @module
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'

import { dayAndTime } from './requests.ts'
import type { RequestStanding, StoredRequest } from './requests.ts'

/** File in the plan folder that holds the page. */
export const PAGE_FILE = 'PAGE.md'

/** One team as the page and the list of teams show it. */
export interface PageTeam {
  readonly id: string
  /** First line of what the team answers for. */
  readonly what: string
  /** Folder the team works in, from the run folder; undefined for a team without one. */
  readonly part: string | undefined
  /** Newest accepted version of its part: when it was accepted, as it is to be shown, and its folder from the run folder. */
  readonly version: { readonly number: number; readonly at: string; readonly dir: string } | undefined
  /** Newest folder with pictures or files a judge kept of it, from the run folder. */
  readonly shown: string | undefined
  /** Who works on it, each with the first line of its task. */
  readonly atWork: readonly { readonly name: string; readonly task: string }[]
  /** The next goals of its list that nobody works on yet, first lines. */
  readonly next: readonly string[]
  /** Expected results of its accepted goals that no judge could tell from where it looked. */
  readonly untold: readonly string[]
  /** Expected results of its goal at work, or of the one accepted last, that nobody works on, each with why. */
  readonly left: readonly { readonly text: string; readonly why: string }[]
  /** Why its goal list ended before its last goal; undefined while the list goes on and once every goal is reached. */
  readonly stopped: string | undefined
}

/** One request with what is under way for it. */
export interface PageRequest {
  readonly stored: StoredRequest
  /** Agents at work under it. */
  readonly agents: number
  /** Teams opened under it. */
  readonly teams: number
  /** Pieces its manager has accepted, and all it has given out. */
  readonly pieces: { readonly done: number; readonly all: number }
  /** Expected results that no judge could tell from where it looked, once it is done. */
  readonly untold: readonly string[]
  /** Id of the team that is taking what was made into its own part; undefined when none is. */
  readonly takenInto: string | undefined
}

/** Everything the page is written from. */
export interface Page {
  readonly at: Date
  /** Whether the work on the plan has ended. */
  readonly ended: boolean
  /** What waits for the user: a post that asks them, something that could not be done. `how` says what to write. */
  readonly waiting: readonly { readonly text: string; readonly how: string }[]
  /** The requests, in any order; the page shows those of the user. */
  readonly requests: readonly PageRequest[]
  /** The teams, in any order. */
  readonly teams: readonly PageTeam[]
  /**
   * Pieces that hold several things and were given to one agent because of the run's number of teams, or because no
   * level of agents is left below it: `last` is true for these, and a team cannot take them over.
   */
  readonly oneAgent: readonly { readonly name: string; readonly things: number; readonly last: boolean }[]
  /** Heavy commands running and waiting; undefined when the run does not count them. */
  readonly heavy: { readonly running: number; readonly waiting: number } | undefined
}

/** The most characters shown of the user's words and of what a team answers for, the mark of a cut included. */
const WORDS_CHARS = 200

/** The most characters shown of an agent's task and of a goal, the mark of a cut included. */
const TASK_CHARS = 80

/** The most characters shown of a reason and of what was handed over for a request, the mark of a cut included. */
const REASON_CHARS = 600

/**
 * A text on one line. One that is longer than `most` is cut between two words, or inside its first word when that alone
 * is too long.
 * @param text - the text.
 * @param most - the most characters, the mark of a cut included.
 * @returns the line.
 */
export function short(text: string, most: number): string {
  const line = text.replaceAll(/\s+/gu, ' ').trim()
  if (line.length <= most) return line
  // The cut can fall between the two halves of a surrogate pair: the first half is left out too then.
  return `${line.slice(0, most).replace(/ \S*$/u, '').slice(0, most - 1).replace(/[\uD800-\uDBFF]$/u, '')}…`
}

/** A number with what is counted, such as `1 team` and `3 teams`. */
function counted(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`
}

/** A phrase as a sentence: with a point, unless it ends in a mark of its own. */
function sentence(phrase: string): string {
  return /[.:!?…]$/u.test(phrase) ? phrase : `${phrase}.`
}

/**
 * A list item, with an item under it for each text of `below`. The further lines of a text are indented so that they
 * stay in its item; empty lines stay empty.
 */
function item(text: string, below: readonly string[] = []): string {
  const lines = [text.trim(), ...below.map(one => item(one))].join('\n')
  return `- ${lines.replaceAll(/\n(?!\n)/gu, '\n  ')}`
}

/** A section of the page; none when it has no items. */
function section(title: string, items: readonly string[], before: readonly string[] = []): string[] {
  return items.length === 0 ? [] : [`## ${title}`, ...before, items.join('\n')]
}

/** The number of teams a team lies inside. */
function depthOf({ id }: PageTeam): number {
  return id.split('/').length - 1
}

/** The lines of a team, indented by two spaces for each team it lies inside; empty lines stay empty. */
function nested(team: PageTeam, lines: string): string {
  return lines.replaceAll(/^(?=.)/gmu, '  '.repeat(depthOf(team)))
}

/** The teams with an outer team directly before the teams inside it, and teams side by side sorted by name. */
function inOrder(teams: readonly PageTeam[]): PageTeam[] {
  // A space sorts before every character of a name, so what lies inside `canyon` comes before `canyon-2`.
  const key = ({ id }: PageTeam): string => id.replaceAll('/', ' ')
  return teams.toSorted((a, b) => key(a) < key(b) ? -1 : 1)
}

/** What was accepted although no judge could tell whether it is there, one phrase each. */
function unseen(untold: readonly string[]): string[] {
  return untold.map(text => `No judge could see whether this is met: ${short(text, WORDS_CHARS)}`)
}

/** What there is to say of a team besides what it answers for, one phrase each. */
function facts(team: PageTeam): string[] {
  const { part, version, shown, atWork, next, untold, left, stopped } = team
  const without = version === undefined ? ', no version yet' : ''
  return [
    ...part === undefined ? [] : [`Works in \`${part}\`${without}`],
    ...version === undefined ? [] : [`Version ${version.number}, ${version.at}: \`${version.dir}/\``],
    ...shown === undefined ? [] : [`Pictures and files: \`${shown}\``],
    ...unseen(untold),
    ...left.map(({ text, why }) => `Nobody works on “${short(text, WORDS_CHARS)}”: ${short(why, REASON_CHARS)}`),
    ...stopped === undefined ? [] : [`Its goals are not worked on any more: ${short(stopped, REASON_CHARS)}`],
    ...atWork.map(({ name, task }) => `${name} is at work: ${short(task, TASK_CHARS)}`),
    ...next.map((goal, index) => `${index === 0 ? 'Next' : 'Then'}: ${short(goal, TASK_CHARS)}`),
  ]
}

/** What has become of a request, in the words of the page. */
function stateText({ state, with: taker = 'An agent', reason }: RequestStanding, takenInto: string | undefined): string {
  const why = reason === undefined ? '' : `: ${reason}`
  switch (state) {
    case 'looking': return 'Being looked into'
    case 'at-work': return `Being worked on${why}`
    case 'given-on': return `${taker} takes it along with its other work`
    case 'answered': return 'Answered'
    case 'done': return takenInto === undefined ? 'Done' : `Done, and being put into the part of ${takenInto}`
    // The user stops a request without a reason; one with a reason ended by itself, such as after newer words.
    case 'stopped': return reason === undefined ? 'You stopped it' : `Stopped${why}`
    case 'back': return `It could not be done and waits for you${why}`
    /* v8 ignore next -- closed RequestState union exhaustiveness guard */
    default: return assertNever(state, 'RequestState')
  }
}

/**
 * What there is to say of single sentences of a request: those that newer words replaced, and of the others those that
 * hold for all work and those that nobody works on, each with why.
 */
function ofSentences({ request, standing: { gone, rules, left } }: StoredRequest): string[] {
  const words = (place: number): string => {
    const said = request.said.find(one => one.place === place)
    return said === undefined ? `sentence ${place}` : `“${short(said.text, WORDS_CHARS)}”`
  }
  const holds = (place: number): boolean => gone.every(one => one.place !== place)
  return [
    ...gone.map(({ place, by }) => `No longer holds since request ${by}: ${words(place)}`),
    ...rules.filter(holds).map(place => `Holds for all work: ${words(place)}`),
    ...left.filter(({ place }) => holds(place)).map(({ place, why }) => `Nobody works on ${words(place)}: ${why}`),
  ]
}

/** One request of the user as an item of the page. */
function requestItem({ stored, agents, teams, pieces, untold, takenInto }: PageRequest): string {
  const { request, standing } = stored
  const under = [
    ...pieces.all === 0 ? [] : [`${pieces.done} of ${pieces.all} pieces done`],
    ...agents === 0 ? [] : [`${counted(agents, 'agent')} at work`],
    ...teams === 0 ? [] : [`${counted(teams, 'team')} opened for it`],
  ]
  const label = standing.state === 'answered' ? 'Answer' : 'Taken as'
  return item(`**Request ${request.number}**, ${dayAndTime(new Date(request.at))}: ${short(request.text, WORDS_CHARS)}`, [
    ...standing.thing === undefined ? [] : [`Team: ${standing.thing}`],
    ...standing.answer === undefined ? [] : [`${label}: ${standing.answer}`],
    ...standing.alone === undefined ? [] : [`You asked for a team, and one agent makes it: ${short(standing.alone, REASON_CHARS)}`],
    stateText(standing, takenInto),
    ...standing.state !== 'done' || standing.made === undefined ? [] : [`What was handed over: ${short(standing.made, REASON_CHARS)}`],
    ...under.length === 0 ? [] : [under.join(', ')],
    ...unseen(untold),
    ...ofSentences(stored),
  ])
}

/**
 * The content of {@link PAGE_FILE}: what waits for the user, what they asked for with the newest first, the teams with
 * the inner ones below their outer team, the pieces one agent makes alone, and the heavy commands. A section that has
 * nothing to say is left out.
 * @param page - what the page is written from.
 * @returns the page in Markdown, ending in a line break. The user's words, tasks and goals are shortened to one line;
 * answers and the reasons of requests are given whole.
 */
export function pageText(page: Page): string {
  const { at, ended, waiting, requests, teams, oneAgent, heavy } = page
  const asked = requests
    .filter(({ stored }) => stored.request.from === 'user')
    .toSorted((a, b) => b.stored.request.number - a.stored.request.number)
  const blocks = [
    `# Where the work stands, ${dayAndTime(at)}`,
    ...ended ? ['The work has ended. What is still open here can be continued.'] : [],
    ...section('Waits for you', waiting.map(({ text, how }) => item(text, [how]))),
    ...section('What you asked for', asked.map(requestItem)),
    ...section('The parts', inOrder(teams).map(team => nested(team, item(`**${team.id}**: ${short(team.what, WORDS_CHARS)}`, facts(team))))),
    ...section(
      'Given to one agent',
      oneAgent.map(({ name, things, last }) => item(`${name}, ${counted(things, 'thing')}: ${last ? 'no level of agents is left below it' : `\`/new-team ${name}\``}`)),
      ['One agent makes each of these alone, because no more teams could be opened. To give one a team of its own, write the line behind it.'],
    ),
    ...heavy === undefined || heavy.running + heavy.waiting === 0
      ? []
      : [`Heavy commands on this computer: ${heavy.running} running, ${heavy.waiting} waiting for their turn.`],
  ]
  return `${blocks.join('\n\n')}\n`
}

/**
 * The teams as an agent is shown them: one line each, and a team inside another indented under it.
 * @param teams - the teams, in any order.
 * @param most - the most teams that are listed. Inner teams are left out before the teams around them, and teams
 * directly under `teams/` last.
 * @param path - path of the file that lists every team, as the agent is to open it.
 * @returns the lines, without a line break at the end; when teams were left out, one line more that says how many and
 * names `path`. Empty when there is no team.
 */
export function teamLines(teams: readonly PageTeam[], most: number, path: string): string {
  const all = inOrder(teams)
  const listed = new Set(all.toSorted((a, b) => depthOf(a) - depthOf(b)).slice(0, most))
  const lines = all.filter(team => listed.has(team)).map((team) => {
    const phrases = [`${JSON.stringify(team.id)}: ${short(team.what, WORDS_CHARS)}`, ...facts(team)]
    return nested(team, `- ${phrases.map(sentence).join(' ')}`)
  })
  const left = all.length - listed.size
  return [...lines, ...left === 0 ? [] : [`- Not listed here: ${counted(left, 'more team')}. \`${path}\` lists them all.`]].join('\n')
}
