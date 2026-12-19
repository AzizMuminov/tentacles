/**
 * The texts this plugin puts in front of a model: what a hired agent starts with, the self-check, what a judge
 * is given and what it found, and the notices between agents. Every function is pure.
 * @module
 */

import type { JudgePicture, PictureFolder } from './pictures.ts'
import type { PlanNote } from './plan.ts'

/** Marker appended where a text was cut to its bound. */
export const CUT_NOTICE = '\n[… cut here; the rest was left out]'

/**
 * Cut a text to a number of characters, marking the cut.
 * @param text - the text to bound.
 * @param maxChars - the most characters the result may have, the marker included.
 * @returns the text, or its start followed by {@link CUT_NOTICE} when it was longer.
 */
export function bound(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - CUT_NOTICE.length))}${CUT_NOTICE}`
}

/** One expected result as an agent or a judge found it. */
export interface Finding {
  /** The expected result, word for word. */
  readonly expected: string
  /** What was found when checking it. */
  readonly found: string
  /** Whether the result shows it. */
  readonly reached: boolean
}

/** What a judge reported about one hand-over. */
export interface Verdict {
  /** One finding per expected result, in the order they were given. */
  readonly results: readonly Finding[]
  /** What to change for each expected result that is not reached. */
  readonly fixes: readonly string[]
  /** What the judge opened, ran or looked at. */
  readonly evidence: string
  /** The pictures the judge took of the result; none when it named none or was not asked for any. */
  readonly pictures: readonly JudgePicture[]
}

/**
 * Whether a verdict finds every expected result reached.
 * @param verdict - the judge's report.
 * @returns true when no finding is open.
 */
export function reached(verdict: Verdict): boolean {
  return verdict.results.every(result => result.reached)
}

function numbered(items: readonly string[]): string {
  return items.map((item, index) => `${index + 1}. ${item}`).join('\n')
}

function bullets(items: readonly string[]): string {
  return items.map(item => `- ${item}`).join('\n')
}

/** One expected result that judges in a row left not reached. */
export interface StuckResult {
  /** Place of the expected result in the task's list, counted from 1. */
  readonly number: number
  /** The expected result, word for word. */
  readonly expected: string
  /** What each of those judges found, oldest first. */
  readonly found: readonly string[]
}

/**
 * Expected results that stayed open, each with what the judges in a row found.
 * @param results - the expected results and their findings.
 * @returns one numbered entry per result, its findings marked first, then and last.
 */
export function stuckLines(results: readonly StuckResult[]): string {
  return results.map(result => [
    `${result.number}. ${result.expected}`,
    ...result.found.map((found, index) => `   ${findingPlace(index, result.found.length)}: ${found}`),
  ].join('\n')).join('\n')
}

/** The word before one of a row of findings: `Last` for the newest, `First` for the oldest, `Then` between. */
function findingPlace(index: number, count: number): string {
  if (index === count - 1) return 'Last'
  return index === 0 ? 'First' : 'Then'
}

function findings(results: readonly Finding[]): string {
  return results
    .map((result, index) => `${index + 1}. ${result.expected}\n   ${result.reached ? 'Reached' : 'NOT reached'}: ${result.found}`)
    .join('\n')
}

function notesSection(notes: readonly PlanNote[]): string[] {
  return notes.length === 0 ? [] : [`# Notes\n\n${notes.map(note => note.text).join('\n\n')}`]
}

/** What a hired agent's first message is built from. */
export interface Brief {
  /** What is being made, as the plan's `PROJECT.md` states it. */
  readonly project: string
  /** What the agent's team answers for, when the agent is the manager a plan goal was given to. */
  readonly team: string | undefined
  /** The plan notes meant for this agent. */
  readonly notes: readonly PlanNote[]
  /** What the agent's team has written down about the material its goals came with; undefined while it wrote nothing. */
  readonly material: string | undefined
  /**
   * Path of the file `material` is read from and the most characters of it that are passed on, when the agent is
   * the manager a plan goal was given to: it is the one asked to write the file.
   */
  readonly materialFile: { readonly path: string; readonly maxChars: number } | undefined
  /**
   * The agents this work was given to before this agent: the managers of the same plan goal (`goal`), or the hired
   * agent whose task this one takes over (`task`). `findings` holds what judges found on the expected results that
   * stayed open, and `resultsDir` is the folder their records are in. Undefined when nobody had the work before.
   */
  readonly earlier: {
    readonly kind: 'goal' | 'task'
    readonly names: readonly string[]
    readonly findings: readonly StuckResult[]
    readonly resultsDir: string
  } | undefined
  /** What the user said after seeing the result, about this team's part or the whole; undefined when nothing. */
  readonly user: string | undefined
  /** The whole and the parts the agent's team uses; undefined for a plan that declares no whole. */
  readonly whole: WholeForBrief | undefined
  /** What the agent is to do, word for word as its hirer or the plan wrote it. */
  readonly task: string
  /** What its result must show. */
  readonly expected: readonly string[]
}

/** One part an agent's team uses, as the brief lists it. */
export interface UsedPart {
  /** Id of the team whose part it is. */
  readonly team: string
  /** Path of the part's newest accepted version. */
  readonly dir: string
  /** The newest accepted version; undefined while the part has none. */
  readonly accepted: { readonly version: number; readonly at: string; readonly account: string } | undefined
  /** First line of the goal the part's team works on; undefined when its list has ended. */
  readonly worksOn: string | undefined
}

/** What a brief says about the whole and the parts. */
export interface WholeForBrief {
  /** Path of the folder the whole is opened from. */
  readonly dir: string
  /** How a person opens the whole; undefined when the plan does not say. */
  readonly open: string | undefined
  /** The folder the agent's team works in. */
  readonly part: string
  /** The parts the agent's team uses. */
  readonly uses: readonly UsedPart[]
}

function wholeSection(whole: WholeForBrief): string {
  const lines = whole.uses.map((part) => {
    const name = JSON.stringify(part.team)
    if (part.accepted !== undefined) {
      return `- ${name}: version ${part.accepted.version} at \`${part.dir}/\`, accepted ${part.accepted.at}. ${part.accepted.account}`
    }
    return `- ${name}: no accepted version yet.${part.worksOn === undefined ? '' : ` Its team works on: ${part.worksOn}`}`
  })
  const where = whole.open === undefined ? `The whole is in \`${whole.dir}/\`.` : `The whole is opened from \`${whole.dir}/\`: ${sentence(whole.open)}`
  const said = `${where} Your team works in \`${whole.part}/\`; nobody else takes anything from there.`
  return `# The whole and the parts\n\n${lines.length === 0 ? said : `${said} Parts your team uses:\n${lines.join('\n')}`}`
}

/** Heading over the user's words in a brief and in a judge's message. */
const USER_SAID = '# What the user said after seeing the result'

function earlierSection(earlier: NonNullable<Brief['earlier']>): string {
  const records = earlier.names.map(name => `\`${earlier.resultsDir}/${name}.md\`, and \`${earlier.resultsDir}/${name}/\` for the agents it hired`)
  const before = earlier.kind === 'goal'
    ? 'This goal has been worked on before you, and that work ended before a judge found the goal reached. What was made then is in the project\'s files as it was left, and some of it may be unfinished.'
    : `Your task, or the task it is a part of, was given to ${earlier.names.map(name => JSON.stringify(name)).join(', ')} before you, and that work ended before a judge found it reached. What was made then is in the project's files as it was left, and some of it may be unfinished.`
  const recorded = 'The tasks given out, what was handed over and what the judges found are recorded in:'
  return [
    `# Work on this ${earlier.kind} before you`,
    ...earlier.findings.length === 0
      ? [`${before} ${recorded}`]
      : [before, `What judges found, for each expected result that stayed open:\n${stuckLines(earlier.findings)}`, recorded],
    bullets(records),
  ].join('\n\n')
}

/**
 * The first message of a hired agent: the project, the notes meant for it, what its team wrote down about the
 * material, its task, its expected results and, for a goal that had a manager before, where that work is recorded.
 * @param brief - what the message is built from.
 * @returns the message text.
 */
export function briefText(brief: Brief): string {
  const file = brief.materialFile
  return [
    `# Project\n\n${brief.project}`,
    ...brief.team === undefined ? [] : [`# Your team\n\n${brief.team}`],
    ...notesSection(brief.notes),
    ...brief.material === undefined ? [] : [`# The material, as your team has read it\n\n${brief.material}`],
    ...brief.user === undefined ? [] : [`${USER_SAID}\n\n${brief.user}`],
    ...brief.whole === undefined ? [] : [wholeSection(brief.whole)],
    `# Your task\n\n${brief.task}`,
    `# Expected results\n\n${numbered(brief.expected)}`,
    ...brief.earlier === undefined ? [] : [earlierSection(brief.earlier)],
    ...file === undefined
      ? []
      : [`# What your team is told about the material\n\nIf the goal came with pictures, files or data, look at them yourself before you hire. Write into \`${file.path}\` what they show for your team's work: what is really there, in the detail someone needs who works from your words. Everyone hired in your team from then on is given that file, up to ${file.maxChars} characters of it. Correct it when you learn more.`],
  ].join('\n\n')
}

/**
 * What the hand-over tool answers before the caller has checked its own work.
 * @param tool - name of the hand-over tool.
 * @param expected - the caller's expected results.
 * @param last - the judge's report on the caller's previous hand-over, when there was one.
 * @returns the text asking for the caller's own check.
 */
export function selfCheckText(tool: string, expected: readonly string[], last: Verdict | undefined): string {
  return [
    'Not handed over yet. First check your result against each expected result the way someone who did not make it would: open it, run it, look at it, and note what you actually find. What you remember having done does not count.',
    `Expected results:\n${numbered(expected)}`,
    ...last === undefined ? [] : [`The last review found:\n${findings(last.results)}`],
    `Then call ${tool} again with \`check\`: one entry for each expected result, in this order, with what you found and whether it is met.`,
  ].join('\n\n')
}

/**
 * The advice added once a task has missed its expected results several times.
 * @param misses - how often the task has missed so far.
 * @param hireTool - name of the hire tool.
 * @returns the advice text.
 */
export function hintText(misses: number, hireTool: string): string {
  return `This task has now missed its expected results ${misses} times. Consider whether it is more than one agent can carry: you can take it as a manager instead, split what is still open into parts, hire a team for them with ${hireTool}, and put their results together.`
}

/** What {@link stuckText} is built from. */
export interface Stuck {
  /** Name of the hired agent. */
  readonly name: string
  /** Judge verdicts in a row that left each of `results` not reached. */
  readonly times: number
  /** The expected results that stayed open, with what those judges found. */
  readonly results: readonly StuckResult[]
  /** Name of the hire tool. */
  readonly hireTool: string
  /** Path of the hired agent's record. */
  readonly record: string
}

/**
 * The message a hirer gets when judges in a row left the same expected result of a hired agent's task not reached.
 * @param stuck - the agent, the expected results and what the judges found.
 * @returns the message text.
 */
export function stuckText(stuck: Stuck): string {
  const name = JSON.stringify(stuck.name)
  return [
    `${name} has handed over ${stuck.times} times, and each time a judge found the same expected result${stuck.results.length === 1 ? '' : 's'} not reached:`,
    stuckLines(stuck.results),
    `It is still at work on it. You can leave it to go on. You can also give the task out again in other words, or as several smaller tasks: call ${stuck.hireTool} with \`replaces: ${name}\`. That ends its work; whoever you hire starts fresh and is given what the judges found. The record is \`${stuck.record}\`.`,
  ].join('\n')
}

/** What the hire and hand-over tools answer an agent whose task was given to someone else. */
export const GIVEN_ON_TEXT = 'Your task has been given to someone else, and your work on it has ended. There is nothing more to hand over or to hire for.'

/**
 * What the hand-over tool answers when the caller's own check leaves expected results open.
 * @param open - the findings the caller marked as not met.
 * @param total - how many expected results the task has.
 * @param hint - advice to add, when the task has missed often enough.
 * @returns the text sending the caller back to work.
 */
export function selfCheckOpenText(open: readonly Finding[], total: number, hint: string | undefined): string {
  return [
    `Not handed over: by your own check ${open.length} of ${total} expected results ${open.length === 1 ? 'is' : 'are'} not met.`,
    bullets(open.map(finding => `${finding.expected} — ${finding.found}`)),
    'Work on them, then hand over again.',
    ...hint === undefined ? [] : [hint],
  ].join('\n\n')
}

/** What a hand-over returns once a judge has found every expected result reached. */
export const ACCEPTED_ALREADY_TEXT = 'A judge found every expected result of your task reached, and your result is with whoever gave you the task. There is nothing more to hand over.'

/** What the hand-over tool answers once a hand-over waits for a judge. */
export const HANDED_OVER_TEXT = 'Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.'

/** What the hand-over tool answers to a hand-over that waits for the whole's first accepted version. */
export const HANDED_OVER_NO_WHOLE_TEXT = 'Handed over. A judge looks at your result inside the whole, and the whole has no accepted version yet: your hand-over is kept in line until it has. Your turn ends here.'

/**
 * The paragraph of the plan tool's description on the whole and the parts.
 * @param partsDir - the folder the versions of the parts are kept in.
 * @returns the paragraph.
 */
export function wholePlanText(partsDir: string): string {
  return 'A plan whose parts are put together into one whole has `WHOLE.md`: front matter `owner:` (the team that makes the whole) and, where the whole has them, '
    + '`start:` (one command, run in the whole\'s folder, that ends by itself and fails when the whole does not start) and `open:` (how a person opens it), then what the whole is. '
    + 'Each `TEAM.md` names in front matter `part:` the one folder its team works in. '
    + `When a judge accepts a goal, that folder is kept as a numbered version under \`${partsDir}/<team>/\`, and \`${partsDir}/<team>/current\` is the newest accepted one. `
    + 'The whole and every team take a part from there, never from the folder its team works in.'
}

/**
 * The message to a maker whose hand-over failed the whole's start check.
 * @param check - `command`: the start command; `ended`: how it ended, as it reads after the command; `output`: the
 * end of what it printed.
 * @param back - the version of the maker's part that is in the whole again; undefined when none is.
 * @returns the message.
 */
export function startFailedText(
  check: { readonly command: string; readonly ended: string; readonly output: string }, back: number | undefined,
): string {
  return [
    'Your hand-over was not given to a judge: with your part in it, the whole did not pass its start check.',
    check.output.length === 0
      ? ` The start check \`${check.command}\` ${check.ended}; it printed nothing. `
      : ` The start check \`${check.command}\` ${check.ended}:\n${check.output}\n`,
    back === undefined ? 'No version of your part is in the whole.' : `The whole is back on version ${back} of your part.`,
    ' Mend this, then hand over again.',
  ].join('')
}

/**
 * The message to a maker whose part could not be copied for the whole.
 * @param part - the folder the maker's team works in.
 * @param reason - why the copy failed.
 * @returns the message.
 */
export function partNotKeptText(part: string, reason: string): string {
  return `Your hand-over was not given to a judge: your team's folder \`${part}/\` could not be copied as a version of its part (${reason}). Put your result there, then hand over again.`
}

/**
 * The message to a manager whose team uses a part that has a new accepted version.
 * @param part - `team`: id of the part's team; `version`: the new version; `dir`: path of the link to it;
 * `account`: what its maker handed over; `before`: the version before and its path, when it is still kept.
 * @returns the message.
 */
export function newVersionText(part: {
  readonly team: string
  readonly version: number
  readonly dir: string
  readonly account: string
  readonly before: { readonly version: number; readonly dir: string } | undefined
}): string {
  return [
    `${JSON.stringify(part.team)} has a new accepted version, ${part.version}, at \`${part.dir}/\`. What changed, in its maker's words:`,
    part.account,
    `\nIt is in the whole from now on${part.before === undefined ? '.' : `; version ${part.before.version} stays at \`${part.before.dir}/\`.`}`,
  ].join('\n')
}

/** What the hand-over tool answers to a second hand-over while a judge has the first. */
export const WITH_JUDGE_TEXT = 'A judge has your hand-over already. You get a message with what it found. Nothing more is needed from you until then: your turn ends here.'

/**
 * What the hand-over tool answers while agents the caller hired are at work.
 * @param names - names of those agents; at least one.
 * @returns the answer text.
 */
export function hiresAtWorkText(names: readonly string[]): string {
  return `Not handed over: ${names.map(name => JSON.stringify(name)).join(', ')} ${names.length === 1 ? 'is' : 'are'} still at work for you. You get a message as each one is done, and your turn ends here until the next one comes; hand over after the last.`
}

/** What a judge is given about one hand-over. */
export interface Review {
  /** What the user asked for, word for word. */
  readonly asked: string
  /** What the user said after seeing the result, about the maker's team's part or the whole; undefined when nothing. */
  readonly user: string | undefined
  readonly project: string
  /** The plan notes meant for judges of this team. */
  readonly notes: readonly PlanNote[]
  /** What the maker was asked to do, word for word. */
  readonly task: string
  readonly expected: readonly string[]
  /** What the maker's team has written down about its material; undefined while it wrote nothing. */
  readonly material: string | undefined
  /** The folder of pictures the run was given, with the picture files in it; undefined when the run names none. */
  readonly pictures: { readonly dir: string; readonly files: readonly string[] } | undefined
  /** What the maker says it made and where it is. */
  readonly account: string
  /** The maker's own findings, one per expected result. */
  readonly check: readonly Finding[]
  /** The report on the maker's previous hand-over, when there was one. */
  readonly last: Verdict | undefined
  /**
   * Pictures earlier judges kept of this part: `accepted` from the newest accepted result of the maker's team,
   * `last` from the review before this one when it left the task open. Undefined when neither kept any.
   */
  readonly before: { readonly accepted: PictureFolder | undefined; readonly last: PictureFolder | undefined } | undefined
  /** The whole the handed-over version is in while the judge looks; undefined for a hand-over that is not put in a whole. */
  readonly whole: WholeForJudge | undefined
}

/** What a judge is told about the whole a handed-over version is in. */
export interface WholeForJudge {
  /** Path of the link to the version handed over. */
  readonly part: string
  /** Path of the folder the whole is opened from. */
  readonly dir: string
  /** How a person opens the whole; undefined when the plan does not say. */
  readonly open: string | undefined
  /** What the start check printed when it passed; undefined for a whole without a start command. */
  readonly check: { readonly output: string } | undefined
  /** Path of the version of the part that was in the whole before; undefined when none was. */
  readonly before: string | undefined
}

function wholeForJudge(whole: WholeForJudge): string {
  const where = whole.open === undefined ? `The whole is in \`${whole.dir}/\`.` : `Open the whole from \`${whole.dir}/\`: ${sentence(whole.open)}`
  let check = ' '
  if (whole.check !== undefined) {
    check = whole.check.output.length === 0 ? ' The start check passed and printed nothing. ' : ` The start check passed; its output:\n${whole.check.output}\n`
  }
  const before = whole.before === undefined ? '' : ` The version before is \`${whole.before}/\`.`
  return `# The whole\n\nThe result is in the whole as you judge: \`${whole.part}\` is the version handed over. ${where}${check}`
    + `Judge each expected result in the whole, as a person meets it there, not in the part alone.${before}`
}

function shown(folder: PictureFolder): string {
  return folder.pictures.map(picture => `- ${picture.file}: ${picture.shows}`).join('\n')
}

function beforeSection(before: NonNullable<Review['before']>): string {
  return [
    '# Pictures and files of this part from before\n',
    ...before.accepted === undefined
      ? []
      : [`The last state of this part a judge accepted, as that judge saw it, in \`${before.accepted.dir}/\`:`, shown(before.accepted)],
    ...before.last === undefined ? [] : [`The review before this one, not reached, in \`${before.last.dir}/\`:`, shown(before.last)],
    'Take the same pictures, or make the same files, of the result as it is now and open old and new together, pair by pair. For each expected result they show something of, say in what you found what differs from before, and whether it is better, the same or worse.',
  ].join('\n')
}

/**
 * The message a judge starts with.
 * @param review - the hand-over to check.
 * @returns the message text.
 */
export function reviewText(review: Review): string {
  return [
    `# What the user asked for, word for word\n\n${review.asked}`,
    ...review.user === undefined ? [] : [`${USER_SAID}\n\n${review.user}`],
    `# Project\n\n${review.project}`,
    ...notesSection(review.notes),
    `# What was asked\n\n${review.task}`,
    `# Expected results\n\n${numbered(review.expected)}`,
    ...review.material === undefined ? [] : [`# The material, as the maker's team has read it\n\n${review.material}`],
    ...review.pictures === undefined || review.pictures.files.length === 0
      ? []
      : [`# The pictures\n\nThe pictures this work was given are in \`${review.pictures.dir}\`:\n${bullets(review.pictures.files)}\n\nJudge each expected result also by how the result looks beside these pictures: before you report, open those that show what the task makes and look at the result next to them.`],
    ...review.before === undefined || (review.before.accepted === undefined && review.before.last === undefined)
      ? []
      : [beforeSection(review.before)],
    ...review.whole === undefined ? [] : [wholeForJudge(review.whole)],
    `# What the maker handed over\n\n${review.account}`,
    `# The maker's own check\n\n${findings(review.check)}`,
    ...review.last === undefined ? [] : [`# The review before this one\n\n${findings(review.last.results)}`],
    'Check each expected result yourself, in the files and in the running result, not in the maker\'s words. Report for each one what you found and whether it is reached, what to change for each that is not, and what you opened, ran or looked at.',
  ].join('\n\n')
}

/**
 * The message a maker gets when a judge found expected results open.
 * @param verdict - the judge's report.
 * @param hint - advice to add, when the task has missed often enough.
 * @returns the message text.
 */
export function openVerdictText(verdict: Verdict, hint: string | undefined): string {
  return [
    'A judge checked your hand-over: not reached yet.',
    findings(verdict.results),
    ...verdict.fixes.length === 0 ? [] : [`What to change:\n${bullets(verdict.fixes)}`],
    'Work on what is not reached, then hand over again.',
    ...hint === undefined ? [] : [hint],
  ].join('\n\n')
}

/** The message a maker gets when a judge found every expected result reached. */
export const REACHED_TEXT = 'A judge checked your hand-over: every expected result is reached. Your task is done.'

/**
 * The message a hirer gets when a judge accepted the work of an agent it hired.
 * @param name - name of the hired agent.
 * @param task - what the agent was asked to do.
 * @param account - what the agent says it made and where it is.
 * @param verdict - the judge's report.
 * @param pictures - the folder the judge's pictures were kept in; undefined when none were kept.
 * @returns the message text.
 */
export function acceptedText(name: string, task: string, account: string, verdict: Verdict, pictures: string | undefined): string {
  return [
    `${JSON.stringify(name)} handed over, and a judge found every expected result reached.`,
    `Its task:\n${task}`,
    `What it handed over:\n${account}`,
    `What the judge found:\n${findings(verdict.results)}`,
    `What the judge looked at:\n${verdict.evidence}`,
    ...pictures === undefined ? [] : [`What the judge kept of it, pictures or other files, is in \`${pictures}/\`.`],
  ].join('\n\n')
}

/**
 * The message a maker gets when no judge could report on its hand-over.
 * @param reason - why the review gave no report.
 * @returns the message text.
 */
export function noReviewText(reason: string): string {
  return `Your hand-over could not be reviewed: ${reason} Nothing was decided about your work. Hand over again.`
}

/**
 * The message that keeps an agent at work when it ends a turn with its task open.
 * @param tool - name of the hand-over tool.
 * @param hirer - name of the agent that hired it, when an agent did.
 * @returns the message text.
 */
export function nudgeText(tool: string, hirer: string | undefined): string {
  return [
    `Your task is still open: nothing counts as done until ${tool} has accepted it.`,
    'Go on with it and hand over when your result meets the expected results.',
    hirer === undefined
      ? 'If something stops you that you cannot get past, say plainly what it is and end your turn.'
      : `If something stops you that you cannot get past, tell ${JSON.stringify(hirer)} what it is in one message and end your turn.`,
  ].join(' ')
}

/**
 * The message a hirer gets when an agent it hired stopped with its task open.
 * @param name - name of the hired agent.
 * @param lastWords - the last thing the agent wrote.
 * @returns the message text.
 */
export function stoppedText(name: string, lastWords: string): string {
  return [
    `${JSON.stringify(name)} stopped without handing over; its task is open.`,
    ...lastWords.length === 0 ? [] : [`The last thing it wrote:\n${lastWords}`],
    'Send it a message to go on, or give the task to someone else.',
  ].join('\n\n')
}

/** How the goal list of one plan team ended. */
export interface ListEnd {
  readonly team: string
  /** How many goals of the list were reached. */
  readonly reached: number
  /** How many goals the list has. */
  readonly goals: number
  /** Why the list ended before its last goal, when it did. */
  readonly stopped: string | undefined
}

/** An expected result of a plan goal that judges in a row left not reached while its manager went on working. */
export interface GoalStuck {
  readonly team: string
  /** The goal's number in its team's list. */
  readonly goal: number
  /** Judge verdicts in a row that left the expected result not reached. */
  readonly times: number
  /** The expected result, word for word. */
  readonly expected: string
  /** What the last of those judges found. */
  readonly found: string
}

/** A text that ends as a sentence. */
function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/**
 * The message a planner starts with when it is called back to a plan.
 * @param task - what the user asked for, word for word.
 * @param planDir - path of the plan folder.
 * @param ends - the goal lists that ended since the plan was last looked at.
 * @param tool - name of the plan tool.
 * @param stuck - expected results of goals at work that judges in a row left not reached.
 * @returns the message text.
 */
export function replanText(task: string, planDir: string, ends: readonly ListEnd[], tool: string, stuck: readonly GoalStuck[]): string {
  const lines = [
    ...ends.map(end => end.stopped === undefined
      ? `Team ${JSON.stringify(end.team)} reached all ${end.goals} of its goals.`
      : `Team ${JSON.stringify(end.team)} reached ${end.reached} of its ${end.goals} goals and then stopped: ${end.stopped}`),
    ...stuck.map(one => `Team ${JSON.stringify(one.team)}'s goal ${String(one.goal).padStart(2, '0')} was handed over ${one.times} times and a judge found the same expected result not reached each time: ${sentence(one.expected)} Last finding: ${sentence(one.found)} Its manager is still at work.`),
  ]
  return [
    `# What was asked for, word for word\n\n${task}`,
    `# Where the plan stands\n\n${bullets(lines)}`,
    `The plan is in \`${planDir}/\`. What every agent handed over and what the judges found is in \`${planDir}/results/\`. Look at what was made, as the one who asked for it would.`,
    `If it is what was asked for, change nothing. If something is missing or not good enough, add goals to a team's list or add a team; a goal that was reached stays as it is. A goal that was not reached is given to a new manager once more when you submit: rewrite it or divide it into smaller goals if it asked for too much, or delete its file to give it up. Then call ${tool}.`,
  ].join('\n\n')
}

/**
 * What the plan tool answers when the plan folder failed its check.
 * @param planDir - path of the plan folder.
 * @param problems - every problem found.
 * @returns the text listing what to mend.
 */
export function planProblemsText(planDir: string, problems: readonly string[]): string {
  return `The plan in \`${planDir}/\` cannot be used yet:\n${bullets(problems)}\nMend these files and submit again.`
}

/**
 * Why a plan folder cannot be continued from.
 * @param planDir - path of the plan folder.
 * @param problems - every problem found.
 * @returns the text listing them.
 */
export function notContinuableText(planDir: string, problems: readonly string[]): string {
  return `The plan in \`${planDir}/\` cannot be continued:\n${bullets(problems.map(problem => `${planDir}/${problem}`))}`
}

/**
 * What an agent is answered when it writes to the agent that made the plan.
 * @param root - name of that agent.
 * @param tool - name of the hand-over tool.
 * @returns the text.
 */
export function rootUnreadText(root: string, tool: string): string {
  return `Not delivered: ${JSON.stringify(root)} wrote the plan and reads no messages. Your result counts once ${tool} has accepted it; write to the agent that hired you or to the agents you hired about anything else.`
}
