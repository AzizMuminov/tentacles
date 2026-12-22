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

/**
 * How an expected result stands: the result shows it, does not show it, or it cannot be told from where the result
 * was looked at, such as how a part fits into a whole that is not there yet. `left`: the maker said, with a reason, that
 * nobody works on it.
 */
export type Mark = 'reached' | 'open' | 'unseen' | 'left'

/** One expected result as an agent or a judge found it. */
export interface Finding {
  /** The expected result, word for word. */
  readonly expected: string
  /** What was found when checking it. */
  readonly found: string
  readonly mark: Mark
}

/** What a judge reported about one hand-over. */
export interface Verdict {
  /** One finding per expected result, in the order they were given. */
  readonly results: readonly Finding[]
  /** What to change for each expected result that is not reached. */
  readonly fixes: readonly string[]
  /** What the judge opened, ran or looked at. */
  readonly evidence: string
  /**
   * Whether this version is to take the place of the one before although something is still open: it is nearer to
   * what was asked for, and nothing the one before had got lost. Undefined for a hand-over that has no version.
   */
  readonly nearer: boolean | undefined
  /** The pictures the judge took of the result; none when it named none or was not asked for any. */
  readonly pictures: readonly JudgePicture[]
}

/**
 * Whether a verdict finds a task done.
 * @param verdict - the judge's report.
 * @returns true when no expected result is open and at least one was found reached: a judge that could tell
 * nothing from where it looked has accepted nothing.
 */
export function reached(verdict: Verdict): boolean {
  return verdict.results.every(result => result.mark !== 'open') && verdict.results.some(result => result.mark === 'reached')
}

/** Items with their numbers; the further lines of an item are indented. */
function numbered(items: readonly string[], from = 1): string {
  return items.map((item, index) => `${from + index}. ${item.replaceAll('\n', '\n   ')}`).join('\n')
}

function bullets(items: readonly string[]): string {
  return items.map(item => `- ${item}`).join('\n')
}

/** The pictures that came with something, one path on each line; nothing when none did. */
function cameWith(pictures: readonly string[]): string[] {
  return pictures.length === 0 ? [] : [`Pictures that came with it:\n${bullets(pictures.map(path => `\`${path}\``))}`]
}

/**
 * Words with the pictures that came with them.
 * @param text - the words.
 * @param pictures - paths of the pictures.
 * @returns the words, and below them the paths, one on each line.
 */
export function withPictures(text: string, pictures: readonly string[]): string {
  return [text.trim(), ...cameWith(pictures)].filter(one => one.length > 0).join('\n\n')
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

const MARK_WORDS: Record<Mark, string> = {
  reached: 'Reached', open: 'NOT reached', unseen: 'Cannot be told from where it was looked at', left: 'Left out by the maker',
}

/**
 * Findings as a numbered list.
 * @param results - the findings, in the order of the expected results.
 * @returns two lines for each: the expected result, then its mark and what was found.
 */
export function findings(results: readonly Finding[]): string {
  return results
    .map((result, index) => `${index + 1}. ${result.expected}\n   ${MARK_WORDS[result.mark]}: ${result.found}`)
    .join('\n')
}

function notesSection(notes: readonly PlanNote[]): string[] {
  return notes.length === 0 ? [] : [`# Notes\n\n${notes.map(note => note.text).join('\n\n')}`]
}

/** A goal that a task is a part of. */
export interface GoalAbove {
  /** Name of the agent that answers for it. */
  readonly name: string
  /** First line of what it was asked to do. */
  readonly task: string
  /** What it says the finished thing has to be; undefined for all but the one that gave the task out. */
  readonly finished: string | undefined
  /** Path of its record. */
  readonly record: string
}

/** Another piece of the same goal, or another team's part, that a piece uses. */
export interface UsedPiece {
  readonly name: string
  /** What was handed over when it was accepted, or where its newest version is; undefined while it has none. */
  readonly ready: string | undefined
}

/** A folder of pictures with the picture files in it. */
export interface PicturesGiven {
  readonly dir: string
  readonly files: readonly string[]
}

/** What a hired agent's first message is built from. */
export interface Brief {
  /** What the user asked for first, word for word. */
  readonly asked: string
  /** Paths of the pictures that came with those words. */
  readonly askedPictures: readonly string[]
  /** The folder of pictures the run was given; undefined when the run names none. */
  readonly given: PicturesGiven | undefined
  /** What the user has asked for since that is about this agent's thing, word for word; undefined when nothing. */
  readonly words: string | undefined
  /** What is being made, as the plan's `PROJECT.md` states it. */
  readonly project: string
  /** What the agent's team answers for, when the agent was given a goal of that team. */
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
   * The agents this work was given to before this agent: the managers of the same goal (`goal`), or the hired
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
  /** The goals the task is a part of, the widest first. */
  readonly above: readonly GoalAbove[]
  /** The plan's teams, one line each; undefined for an agent that is not shown them. */
  readonly things: string | undefined
  /** The user's latest lines and what became of each; undefined for an agent that is not shown them. */
  readonly lines: string | undefined
  /** What agents found out that whoever works here will run into; undefined when nothing. */
  readonly known: string | undefined
  /** The whole and the parts the agent's team uses; undefined for a plan that declares no whole. */
  readonly whole: WholeForBrief | undefined
  /** The other pieces and parts this piece uses. */
  readonly uses: readonly UsedPiece[]
  /** What whoever gave the task could already see inside it. */
  readonly inside: readonly string[]
  /** Who asked for it and how, as a sentence before the task; undefined for a goal of the plan and a hired piece. */
  readonly from: string | undefined
  /** What the agent is to do, word for word as its hirer, the plan or whoever asked wrote it. */
  readonly task: string
  /** Paths of the pictures that came with the task. */
  readonly pictures: readonly string[]
  /** What its result must show. */
  readonly expected: readonly string[]
  /** Whether others make other pieces of what the expected results ask for. */
  readonly shares: boolean
  /** What the agent does first; undefined for an agent whose task says all. */
  readonly first: string | undefined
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
  /** Path of the newest whole; undefined while there is none. */
  readonly dir: string | undefined
  /** What the whole is, as the plan states it; empty when it does not. */
  readonly text: string
  /** How a person opens the whole; undefined when the plan does not say. */
  readonly open: string | undefined
  /** The command that puts the parts together, for an agent of the team that makes it; undefined for every other agent. */
  readonly join: string | undefined
  /** The folder the agent works in; undefined for one that has no part of the whole. */
  readonly part: string | undefined
  /** Whether the agent makes a piece of that part, and somebody else hands the part over. */
  readonly piece: boolean
  /** What the folder was a copy of when it was made; undefined when it was empty then, or is no copy. */
  readonly copyOf: string | undefined
  /**
   * The newest accepted version of the part the agent works on; undefined while there is none. `inFolder` is false for
   * a manager whose folder was last handed over before that version.
   */
  readonly newest: { readonly version: number; readonly dir: string; readonly inFolder: boolean } | undefined
  /** The parts the agent's team uses. */
  readonly uses: readonly UsedPart[]
}

/**
 * What the command that puts the parts together has to do.
 * @param partsDir - the folder the versions of the parts are kept in.
 * @returns the sentences, without the name of the command.
 */
export function joinRules(partsDir: string): string {
  return 'It is run each time a team hands over, in the newest version of the folder of the team that makes the whole. '
    + 'The variable `PARTS` names a folder that holds a copy of every part under its team\'s name, and `WHOLE` an empty folder that the command puts the whole into. '
    + 'It writes only there: the folder it runs in can only be read. '
    + 'It prints one line `joined <team>: <what came in>` for each part that came in, puts something in the place of a part that is not there yet, takes in a part it has not seen before, ends by itself, and fails when the parts do not go together. '
    + `It reads nothing from \`${partsDir}/\` or from the folders teams work in: only what is under \`PARTS\` is what a judge sees.`
}

/** Where an agent works, and what becomes of what lies there. */
function workplace(part: string, piece: boolean, copyOf: string | undefined): string {
  if (piece) {
    return `You work in \`${part}/\`, as everybody does who makes a piece of this part. What is there when the part is handed over is copied as its next version, and nobody else takes anything from there.`
  }
  const began = copyOf === undefined ? '' : `, which began as a copy of \`${copyOf}/\``
  return `You work in \`${part}/\`${began}. What is there when you hand over is copied as the next version, and nobody else takes anything from there.`
}

/** The newest accepted version of what an agent works on, and whether its folder has that version. */
function newestVersion({ version, dir, inFolder }: NonNullable<WholeForBrief['newest']>): string {
  const elsewhere = inFolder ? '' : ' It was made in another folder. Bring it into yours before you change anything else.'
  return `The newest accepted version of what you work on is version ${version}, in \`${dir}/\`.${elsewhere}`
}

function wholeSection(whole: WholeForBrief, partsDir: string): string {
  const lines = whole.uses.map((part) => {
    const name = JSON.stringify(part.team)
    if (part.accepted !== undefined) {
      return `- ${name}: version ${part.accepted.version} at \`${part.dir}/\`, accepted ${part.accepted.at}. ${part.accepted.account}`
    }
    return `- ${name}: no accepted version yet.${part.worksOn === undefined ? '' : ` Its team works on: ${part.worksOn}`}`
  })
  const open = whole.open === undefined ? '' : ` How it is opened: ${sentence(whole.open)}`
  const said = [
    ...whole.text.length === 0 ? [] : [whole.text],
    whole.dir === undefined ? `The whole has no accepted version yet.${open}` : `The newest whole is in \`${whole.dir}/\`.${open}`,
    ...whole.part === undefined ? [] : [workplace(whole.part, whole.piece, whole.copyOf)],
    ...whole.newest === undefined ? [] : [newestVersion(whole.newest)],
    ...lines.length === 0 ? [] : [`Parts your team uses:\n${lines.join('\n')}`],
    ...whole.join === undefined ? [] : [`Your team makes the command that puts the parts together, \`${whole.join}\`. ${joinRules(partsDir)}`],
  ]
  return `# The whole and the parts\n\n${said.join('\n\n')}`
}

/** What an agent whose result the user takes as it is hears when that result could not be kept or put into the whole. */
export const AS_IT_IS_TEXT = 'The user takes your result as it is: put right only what is named here, then hand over again. No judge looks at it.'

/** Heading over the user's first task in a brief and in a judge's message. */
const USER_ASKED = '# What the user asked for, word for word'
/** What a piece's maker and its judge are told about expected results that are asked of the whole. */
const SHARED_RESULTS = 'An expected result can ask for more than this piece. What counts here is what this piece has to do for it; the rest is made by the others.'
/** Heading over what the user asked for later. */
const USER_ASKED_SINCE = '# What the user has asked for since\n\nWhere newer words differ from older ones, the newer hold.'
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

function usesSection(uses: readonly UsedPiece[]): string {
  const lines = uses.map(({ name, ready }) => ready === undefined
    ? `- ${JSON.stringify(name)}: not ready yet. You get a message when it is. Until then go on with something that stands in its place.`
    : `- ${JSON.stringify(name)}: ready. ${ready}`.trimEnd())
  return `# What you use from others\n\n${lines.join('\n')}`
}

/** What an agent is told about the thing it works on: what the user said about it, its team, what is known, and its parts. */
function aboutThing(brief: Brief, partsDir: string, project: string | undefined): string[] {
  return [
    ...brief.words === undefined ? [] : [`${USER_ASKED_SINCE}\n\n${brief.words}`],
    ...brief.user === undefined ? [] : [`${USER_SAID}\n\n${brief.user}`],
    ...project === undefined ? [] : [project],
    ...brief.team === undefined ? [] : [`# Your team\n\n${brief.team}`],
    ...notesSection(brief.notes),
    ...brief.material === undefined ? [] : [`# The material, as your team has read it\n\n${brief.material}`],
    ...brief.known === undefined ? [] : [`# What others found out\n\n${brief.known}`],
    ...brief.whole === undefined ? [] : [wholeSection(brief.whole, partsDir)],
  ]
}

/**
 * The first message of a hired agent: what the user asked for, the project, the notes meant for it, what its team
 * wrote down about the material, the goals above, its task, its expected results and, for work that somebody had
 * before, where that is recorded.
 * @param brief - what the message is built from.
 * @param partsDir - the folder the versions of the parts are kept in.
 * @returns the message text.
 */
export function briefText(brief: Brief, partsDir: string): string {
  const file = brief.materialFile
  const above = brief.above.map(goal => [
    `- ${JSON.stringify(goal.name)}: ${goal.task} (\`${goal.record}\`)`,
    ...goal.finished === undefined ? [] : [`  What it has to be when it is finished: ${goal.finished.replaceAll('\n', '\n  ')}`],
  ].join('\n'))
  return [
    `${USER_ASKED}\n\n${brief.asked}`,
    ...cameWith(brief.askedPictures),
    ...brief.given === undefined || brief.given.files.length === 0
      ? []
      : [`# The pictures\n\nThe pictures this work was given are in \`${brief.given.dir}\`:\n${bullets(brief.given.files)}\n\nOpen those that show what you make before you begin, and look at them again beside your result.`],
    ...aboutThing(brief, partsDir, `# Project\n\n${brief.project}`),
    ...brief.things === undefined ? [] : [`# The things and their teams\n\n${brief.things}`],
    ...brief.lines === undefined ? [] : [`# The latest requests, and what became of them\n\n${brief.lines}`],
    ...above.length === 0 ? [] : [`# What your task is a part of\n\n${above.join('\n')}`],
    `# Your task\n\n${brief.from === undefined ? '' : `${brief.from}\n\n`}${brief.task}`,
    ...cameWith(brief.pictures),
    ...brief.inside.length < 2 ? [] : [`# What could already be seen inside it\n\n${bullets(brief.inside)}\n\nThis is how it looked to whoever gave it to you. What the pieces are is yours to decide.`],
    ...brief.uses.length === 0 ? [] : [usesSection(brief.uses)],
    `# Expected results\n\n${numbered(brief.expected)}`,
    ...brief.shares ? [SHARED_RESULTS] : [],
    ...brief.earlier === undefined ? [] : [earlierSection(brief.earlier)],
    ...file === undefined
      ? []
      : [`# What your team is told about the material\n\nIf the goal came with pictures, files or data, look at them yourself before you give anything out. Write into \`${file.path}\` what they show for your team's work: what is really there, in the detail someone needs who works from your words. Everyone hired in your team from then on is given that file, up to ${file.maxChars} characters of it. Correct it when you learn more.`],
    ...brief.first === undefined ? [] : [brief.first],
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
    'Not handed over yet. First check your result against each expected result the way someone who did not make it would: open it, run it, look at it where it will be used, and note what you actually find. What you remember having done does not count.',
    `Expected results:\n${numbered(expected)}`,
    ...last === undefined ? [] : [`The last review found:\n${findings(last.results)}`],
    `Then call ${tool} again with \`check\`: one entry for each expected result, in this order, with what you found and how it stands.`,
  ].join('\n\n')
}

/**
 * The advice added once a task has missed its expected results several times.
 * @param misses - how often the task has missed so far.
 * @param tools - `divide`: name of the tool the caller gives out pieces with, when it is a manager; `handover`:
 * name of the hand-over tool.
 * @returns the advice text.
 */
export function hintText(misses: number, tools: { readonly divide: string | undefined; readonly handover: string }): string {
  const seen = `This task has now missed its expected results ${misses} times. Consider whether it is more than one agent can carry`
  return tools.divide === undefined
    ? `${seen}: when it is several pieces of work, hand over that, with ${tools.handover} and \`several\`.`
    : `${seen}: give out what is still open as pieces of its own with ${tools.divide}.`
}

/** What {@link stuckText} is built from. */
export interface Stuck {
  /** Name of the hired agent. */
  readonly name: string
  /** Judge verdicts in a row that left each of `results` not reached. */
  readonly times: number
  /** The expected results that stayed open, with what those judges found. */
  readonly results: readonly StuckResult[]
  /** What the hirer can do about it. */
  readonly ways: string
  /** Path of the hired agent's record. */
  readonly record: string
}

/** How often something was handed over, and that each time the same was found not reached. */
function stuckAgain({ times, results }: Pick<Stuck, 'times' | 'results'>): string {
  if (times === 1) return 'once, and a judge found this not reached:'
  return `${times} times, and each time a judge found ${results.length === 1 ? 'the same expected result' : 'the same expected results'} not reached:`
}

/**
 * The message a hirer gets when judges in a row left the same expected result of a hired agent's task not reached.
 * @param stuck - the agent, the expected results and what the judges found.
 * @returns the message text.
 */
export function stuckText(stuck: Stuck): string {
  return [
    `${JSON.stringify(stuck.name)} has handed over ${stuckAgain(stuck)}`,
    stuckLines(stuck.results),
    `It is still at work on it. ${stuck.ways} The record is \`${stuck.record}\`.`,
  ].join('\n')
}

/** What {@link askedStuckText} is built from. */
export interface AskedStuck extends Pick<Stuck, 'times' | 'results'> {
  /** Number of the request. */
  readonly number: number
  /** First line of what was asked. */
  readonly text: string
  /** Path of the newest version of the thing, when it has one. */
  readonly dir: string | undefined
}

/**
 * What an agent is told when judges in a row left the same expected result of something it asked for not reached.
 * @param stuck - the request, the expected results and what the judges found.
 * @returns the message text.
 */
export function askedStuckText(stuck: AskedStuck): string {
  const { number, text, dir } = stuck
  return [
    `What you asked for is not there yet (request ${number}: ${sentence(text)}) It was handed over ${stuckAgain(stuck)}`,
    stuckLines(stuck.results),
    `It is still being worked on, and you get a message when it is there or is not coming.${dir === undefined
      ? ''
      : ` The newest version is in \`${dir}/\`.`} When you can do without it, or with what is there, go on with your task.`,
  ].join('\n')
}

/** What the tools answer an agent whose task was given to someone else or has ended. */
export const GIVEN_ON_TEXT = 'Your work on this task has ended: it was given to someone else or is no longer wanted. There is nothing more to hand over or to give out.'

/**
 * What the hand-over tool answers when the caller's own check leaves expected results open.
 * @param open - the findings the caller marked as not met.
 * @param total - how many expected results the task has.
 * @param divide - name of the tool the caller gives out pieces with, when it is a manager.
 * @param hint - advice to add, when the task has missed often enough.
 * @returns the text sending the caller back to work.
 */
export function selfCheckOpenText(open: readonly Finding[], total: number, divide: string | undefined, hint: string | undefined): string {
  return [
    `Not handed over: by your own check ${open.length} of ${total} expected results ${open.length === 1 ? 'is' : 'are'} not met.`,
    bullets(open.map(finding => `${finding.expected} — ${finding.found}`)),
    divide === undefined
      ? 'Work on them, then hand over again. When the task turns out to be several pieces of work, or cannot be done as asked, hand over that instead, with `several` or `cannot`.'
      : `See to it that they are met, then hand over again. What cannot be done at all goes into \`rest\` of ${divide}, with why; then it does not hold up the others. When nothing of the task can be done as asked, hand over that instead, with \`cannot\`.`,
    ...hint === undefined ? [] : [hint],
  ].join('\n\n')
}

/** What a hand-over returns once a judge has found every expected result reached. */
export const ACCEPTED_ALREADY_TEXT = 'A judge found every expected result of your task reached, and your result is with whoever gave you the task. There is nothing more to hand over.'

/** What the hand-over tool answers once a hand-over waits for a judge. */
export const HANDED_OVER_TEXT = 'Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.'

/**
 * The paragraphs of the plan tool's description on the whole and the parts.
 * @param partsDir - the folder the versions of the parts are kept in.
 * @returns the paragraphs.
 */
export function wholePlanText(partsDir: string): string {
  return 'A plan whose parts are put together into one whole has `WHOLE.md`: front matter `owner:` (the team that makes the whole) and, where the whole has them, '
    + '`join:` (one command that puts the parts together) and `open:` (how a person opens the whole), then what the whole is, which everybody who makes or judges a part is given. '
    + 'Each `TEAM.md` names in front matter `part:` the one folder its team works in. '
    + `When a judge lets a team's result in, that folder is kept as a numbered version under \`${partsDir}/<team>/\`, and \`${partsDir}/<team>/current/\` is the newest one.\n\n`
    + `The team that makes the whole makes the joining command. ${joinRules(partsDir)}`
}

/** One run of the command that puts the parts together. */
export interface JoinRun {
  readonly command: string
  /** The end of what it printed. */
  readonly output: string
}

function printed(output: string): string {
  return output.length === 0 ? 'It printed nothing.' : `The end of what it printed:\n${output}`
}

/**
 * The message to a maker with whose part the whole could not be put together.
 * @param run - the joining command, what it printed, and how it ended, as it reads after the command.
 * @returns the message.
 */
export function joinFailedText(run: JoinRun & { readonly ended: string }): string {
  return [
    `Your hand-over was not given to a judge: with your part in it, the parts did not go together. The joining command \`${run.command}\` ${run.ended}.`,
    printed(run.output),
    'The whole stays as it was. Mend this, then hand over again.',
  ].join('\n\n')
}

/**
 * The message to a maker with whose part in the whole other parts no longer came in.
 * @param run - the joining command and what it printed.
 * @param teams - ids of the teams whose parts did not come in.
 * @param owner - whether the maker's team makes the joining command.
 * @returns the message.
 */
export function partsLostText(run: JoinRun, teams: readonly string[], owner: boolean): string {
  const names = teams.map(team => JSON.stringify(team)).join(', ')
  return [
    owner
      ? `Your hand-over was not given to a judge: your joining command \`${run.command}\` did not say that these parts came in: ${names}. Every part that has a version, or waits to get its first, has to come in with a line \`joined <team>: <what came in>\`.`
      : `Your hand-over was not given to a judge: with your part in it, these parts no longer came into the whole: ${names}. They did before. The joining command is \`${run.command}\`.`,
    printed(run.output),
    'The whole stays as it was. Mend this, then hand over again.',
  ].join('\n\n')
}

/**
 * The message to whoever makes the joining command when a part did not come into the whole.
 * @param run - the joining command and what it printed.
 * @param part - `team`: id of the team that handed over; `dir`: the folder it works in; `account`: what it says it made.
 * @returns the message.
 */
export function notArrivedText(run: JoinRun, part: { readonly team: string; readonly dir: string; readonly account: string }): string {
  return [
    `${JSON.stringify(part.team)} handed over, and its part did not come into the whole: the joining command \`${run.command}\` ended well and printed no line \`joined ${part.team}: …\`.`,
    printed(run.output),
    `What ${JSON.stringify(part.team)} handed over is in \`${part.dir}/\`; the command finds it as \`${part.team}/\` in the folder \`PARTS\` names. In its maker's words:\n${part.account}`,
    'It waits until the command brings it in. Mend the command and hand over.',
  ].join('\n\n')
}

/**
 * The message to a maker whose part could not be copied for the whole.
 * @param part - the folder the maker's team works in.
 * @param reason - why the copy failed.
 * @returns the message.
 */
export function partNotKeptText(part: string, reason: string): string {
  return `Your hand-over was not given to a judge: the folder \`${part}/\` could not be copied as a version of your team's part (${reason}). Put your result there, then hand over again.`
}

/**
 * The message to a maker whose folder does not hold a version of the same part that went in meanwhile.
 * @param newest - `version`: that version; `dir`: its path; `account`: what its maker handed over; `part`: the
 * folder the addressed maker works in.
 * @returns the message.
 */
export function overtakenText(
  newest: { readonly version: number; readonly dir: string; readonly account: string; readonly part: string },
): string {
  return [
    `Nothing is wrong with your result, but version ${newest.version} of the same part went in since you began, and your folder \`${newest.part}/\` does not have it. In its maker's words: ${newest.account}`,
    `Bring your work onto that version, which is in \`${newest.dir}/\`, so that nothing of it gets lost. Then hand over again.`,
  ].join('\n\n')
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
    `\nIt is the one to use from now on${part.before === undefined ? '.' : `; version ${part.before.version} stays at \`${part.before.dir}/\`.`}`,
  ].join('\n')
}

/** What the hand-over tool answers to a second hand-over while a judge has the first. */
export const WITH_JUDGE_TEXT = 'A judge has your hand-over already. You get a message with what it found. Nothing more is needed from you until then: your turn ends here.'

/**
 * What the hand-over tool answers while agents the caller hired are at work.
 * @param names - names of those agents; at least one.
 * @param role - the caller's role: a worker is told of each that is done, a manager when none is at work any more.
 * @returns the answer text.
 */
export function hiresAtWorkText(names: readonly string[], role: 'manager' | 'worker'): string {
  return `Not handed over: ${names.map(name => JSON.stringify(name)).join(', ')} ${names.length === 1 ? 'is' : 'are'} still at work for you. ${role === 'manager'
    ? 'Your turn ends here. You are called again when nothing you gave out is at work any more, or when a piece does not get on.'
    : 'You get a message as each one is done, and your turn ends here until the next one comes; hand over after the last.'}`
}

/** The goal of which a judged hand-over is one piece. */
export interface PieceOf {
  /** What whoever gave the piece out was asked to do. */
  readonly task: string
  /** What the finished thing has to be, as whoever gave the piece out said it; undefined when it did not. */
  readonly finished: string | undefined
  /** The other pieces, each with the first line of its task. */
  readonly others: readonly { readonly name: string; readonly task: string }[]
}

/** What a judge is given about one hand-over before it has written down what it found. */
export interface Review {
  /** What the user asked for first, word for word. */
  readonly asked: string
  /** Paths of the pictures that came with those words. */
  readonly askedPictures: readonly string[]
  /** What the user has asked for since that is about the maker's thing, word for word; undefined when nothing. */
  readonly words: string | undefined
  /** What the user said after seeing the result, about the maker's team's part or the whole; undefined when nothing. */
  readonly user: string | undefined
  readonly project: string
  /** The plan notes meant for judges of this team. */
  readonly notes: readonly PlanNote[]
  /** What the maker was asked to do, word for word. */
  readonly task: string
  /** The goal the hand-over is one piece of; undefined for a hand-over that is somebody's whole task. */
  readonly pieceOf: PieceOf | undefined
  readonly expected: readonly string[]
  /** Whether others make other pieces of what the expected results ask for. */
  readonly shares: boolean
  /** Expected results nobody works on, by number, each with why. */
  readonly left: ReadonlyMap<number, string>
  /** What the maker's team has written down about its material; undefined while it wrote nothing. */
  readonly material: string | undefined
  /** The folder of pictures the run was given; undefined when the run names none. */
  readonly pictures: PicturesGiven | undefined
  /** Paths of the pictures that came with the maker's goal. */
  readonly came: readonly string[]
  /** Where the maker says the result is and how it is opened, run or read. */
  readonly where: string
  /**
   * Pictures earlier judges kept of this part: `accepted` from the newest accepted result of the maker's team,
   * `last` from the review before this one when it left the task open. Undefined when neither kept any.
   */
  readonly before: { readonly accepted: PictureFolder | undefined; readonly last: PictureFolder | undefined } | undefined
  /** The version handed over and the whole it is in; undefined for a hand-over that has no version. */
  readonly whole: WholeForJudge | undefined
  /** Name of the tool that takes the judge's own list and gives back what the maker says. */
  readonly accountTool: string
}

/** What a judge is told about a handed-over version and the whole. */
export interface WholeForJudge {
  /** Path of the version handed over. */
  readonly part: string
  /** Path of the folder of the whole; undefined when there is no whole yet. */
  readonly dir: string | undefined
  /** What the whole is, as the plan states it; empty when it does not. */
  readonly text: string
  /** How a person opens the whole; undefined when the plan does not say. */
  readonly open: string | undefined
  /** Whether the version handed over is in that whole. */
  readonly joined: boolean
  /** What the joining command printed; undefined when none ran. */
  readonly output: string | undefined
  /** Path of the newest accepted version of the same part; undefined when there is none. */
  readonly before: string | undefined
  /** Folder the maker works in, which this version is a copy of; undefined when it is not known. */
  readonly from: string | undefined
  /**
   * The parts that wait for this version, because the joining command of the version before did not bring them in, and
   * what the command printed when it was tried with them; undefined when none waits.
   */
  readonly waiting: { readonly teams: readonly string[]; readonly output: string } | undefined
}

/** Where a judge finds the version handed over, and whether it sees it in the whole or by itself. */
function placeForJudge({ part, dir, open, joined, output }: WholeForJudge): string[] {
  const opened = open === undefined ? '' : ` How a person opens it: ${sentence(open)}`
  if (joined && dir !== undefined) {
    return [
      `The version handed over is \`${part}/\`, and it is in the whole in \`${dir}/\`, which was put together for you.${opened}`,
      ...output === undefined || output.length === 0 ? [] : [`What the command that puts the parts together printed:\n${output}`],
      'Judge the result there, as a person meets it, not in the part alone. What stands in that whole for a part that is not there yet does not count against this one.',
    ]
  }
  const seen = dir === undefined ? 'There is no whole yet to see it in.' : `The whole in \`${dir}/\` does not have it yet.${opened}`
  return [`The version handed over is \`${part}/\`. ${seen}`, 'Judge the result by itself, and with a view to where it will be used.']
}

function wholeForJudge(whole: WholeForJudge): string {
  const said = placeForJudge(whole)
  if (whole.before !== undefined) {
    said.push(`The version before is \`${whole.before}/\`. Look at both, and say which of the two is nearer to what was asked for.`)
  }
  if (whole.waiting !== undefined) {
    const names = whole.waiting.teams.map(team => JSON.stringify(team)).join(', ')
    said.push(`${whole.waiting.teams.length === 1 ? `The part of ${names} waits` : `The parts of ${names} wait`} for this and ${whole.waiting.teams.length === 1 ? 'has' : 'have'} no accepted version yet, so ${whole.waiting.teams.length === 1 ? 'it is' : 'they are'} not in this whole. Tried with ${whole.waiting.teams.length === 1 ? 'it' : 'them'}, the command printed:\n${whole.waiting.output}`)
  }
  return `# Where to look\n\n${said.join('\n\n')}`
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

/** What the thing handed over is a piece of, and who makes the other pieces. */
function pieceOfSection({ task, finished, others }: NonNullable<Review['pieceOf']>): string {
  return [
    `# What it is a piece of\n\n${task}`,
    ...finished === undefined ? [] : [`What the finished thing has to be: ${finished}`],
    ...others.length === 0 ? [] : [`Made by others:\n${bullets(others.map(other => `${JSON.stringify(other.name)}: ${other.task}`))}`],
  ].join('\n\n')
}

/**
 * The message a judge starts with. What the maker says about its result is left out: the judge gets it from its
 * own tool once it has written down what it found.
 * @param review - the hand-over to check.
 * @returns the message text.
 */
export function reviewText(review: Review): string {
  const { pieceOf, whole } = review
  return [
    `${USER_ASKED}\n\n${review.asked}`,
    ...cameWith(review.askedPictures),
    ...review.words === undefined ? [] : [`${USER_ASKED_SINCE}\n\n${review.words}`],
    ...review.user === undefined ? [] : [`${USER_SAID}\n\n${review.user}`],
    `# Project\n\n${review.project}`,
    ...notesSection(review.notes),
    `# What the maker was given to do\n\n${review.task}`,
    ...cameWith(review.came),
    ...pieceOf === undefined ? [] : [pieceOfSection(pieceOf)],
    `# Expected results\n\n${numbered(review.expected)}`,
    ...review.shares ? [SHARED_RESULTS] : [],
    ...review.left.size === 0
      ? []
      : [`Left out by the maker, with why; this does not count against the result:\n${[...review.left].toSorted(([a], [b]) => a - b).map(([number, why]) => `${number}. ${why}`).join('\n')}`],
    ...review.material === undefined ? [] : [`# The material, as the maker's team has read it\n\n${review.material}`],
    ...review.pictures === undefined || review.pictures.files.length === 0
      ? []
      : [`# The pictures\n\nThe pictures this work was given are in \`${review.pictures.dir}\`:\n${bullets(review.pictures.files)}\n\nJudge each expected result also by how the result looks beside these pictures: before you report, open those that show what the task makes and look at the result next to them.`],
    ...review.before === undefined || (review.before.accepted === undefined && review.before.last === undefined)
      ? []
      : [beforeSection(review.before)],
    ...whole === undefined || whole.text.length === 0 ? [] : [`# What the whole is\n\n${whole.text}`],
    ...whole === undefined ? [] : [wholeForJudge(whole)],
    `# Where the maker says the result is\n\n${review.where}`,
    ...whole?.from === undefined ? [] : [`What this names in \`${whole.from}/\` lies in \`${whole.part}/\` as it was handed over.`],
    `Look at the result yourself first, in the files and as it runs or is read. Write down what the one who asked for all this would send back, and give that list to ${review.accountTool}: it answers with what the maker says about its result. Then report for each expected result what you found and how it stands, what to change for each that is open, and what you opened, ran or looked at. The user's words are the measure: where an expected result and their words differ, their words hold.`,
  ].join('\n\n')
}

/**
 * What a judge is given about the maker's side once it has written down its own list.
 * @param side - `account`: what the maker says it made; `check`: its own findings, one per expected result;
 * `last`: the report on its previous hand-over, when there was one.
 * @returns the text.
 */
export function makerAccountText(side: {
  readonly account: string
  readonly check: readonly Finding[]
  readonly last: Verdict | undefined
}): string {
  return [
    `# What the maker handed over\n\n${side.account}`,
    `# The maker's own check\n\n${findings(side.check)}`,
    ...side.last === undefined ? [] : [`# The review before this one\n\n${findings(side.last.results)}`],
    'Your own list stands unless the result itself shows otherwise. Now report.',
  ].join('\n\n')
}

/** What a judge's look came to, and what the maker does next. */
function outcomeWords(verdict: Verdict): { readonly found: string; readonly next: string } {
  if (verdict.results.every(result => result.mark === 'unseen' || result.mark === 'left')) {
    return {
      found: 'A judge looked at your hand-over and could not tell from there whether it has what was asked for.',
      next: 'Make sure that the result can be opened and seen where you say it is, then hand over again.',
    }
  }
  if (reached(verdict)) {
    return {
      found: 'A judge checked your hand-over: it has what was asked for, and something good that was there before is lost.',
      next: 'Then hand over again.',
    }
  }
  return { found: 'A judge checked your hand-over: not reached yet.', next: 'Work on what is not reached, then hand over again.' }
}

/**
 * The message a maker gets when a judge found expected results open.
 * @param verdict - the judge's report.
 * @param went - `version`: number of the version when it went in all the same, being nearer than the one before;
 * `worseThan`: folder of the version before when that one is nearer.
 * @param hint - advice to add, when the task has missed often enough.
 * @returns the message text.
 */
export function openVerdictText(
  verdict: Verdict, went: { readonly version: number | undefined; readonly worseThan: string | undefined }, hint: string | undefined,
): string {
  const { version, worseThan } = went
  const { found, next } = outcomeWords(verdict)
  return [
    found,
    findings(verdict.results),
    ...verdict.fixes.length === 0 ? [] : [`What to change:\n${bullets(verdict.fixes)}`],
    ...version === undefined ? [] : [`It went in all the same, as version ${version}: it is nearer to what was asked for than what was there before.`],
    ...worseThan === undefined
      ? []
      : [`It did not go in: the version before, \`${worseThan}/\`, is nearer to what was asked for. Look at both, and bring back what got lost.`],
    next,
    ...hint === undefined ? [] : [hint],
  ].join('\n\n')
}

/**
 * The message a hirer gets when a judge accepted the work of an agent it hired.
 * @param name - name of the hired agent.
 * @param task - what the agent was asked to do.
 * @param account - what the agent says it made and where it is.
 * @param verdict - the judge's report.
 * @param pictures - the folder the judge's pictures were kept in; undefined when none were kept.
 * @param early - names of pieces that use it and were accepted before it was there.
 * @returns the message text.
 */
export function acceptedText(
  name: string, task: string, account: string, verdict: Verdict, pictures: string | undefined, early: readonly string[],
): string {
  const unseen = verdict.results.some(result => result.mark === 'unseen')
  return [
    unseen
      ? `${JSON.stringify(name)} handed over, and a judge found nothing open. What could not be told from there is yours to look at when everything is together.`
      : `${JSON.stringify(name)} handed over, and a judge found every expected result reached.`,
    `Its task:\n${task}`,
    `What it handed over:\n${account}`,
    `What the judge found:\n${findings(verdict.results)}`,
    `What the judge looked at:\n${verdict.evidence}`,
    ...pictures === undefined ? [] : [`What the judge kept of it, pictures or other files, is in \`${pictures}/\`.`],
    ...early.map(one => `${JSON.stringify(one)} uses this and was finished before it was there: look at the two together.`),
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

/** What an agent is told whose turn ended a while ago while a command it started goes on. */
export const COMMAND_RUNS_TEXT = 'A command you started is still running. If your work depends on it, end your turn again: its output comes to you as a message. If it is a server, or you do not need it any more, end the command and go on with your task. While you only wait for others, it may be ended to make a place for them: start it again when you are called.'

/**
 * The message that keeps the manager of a request at work that has not said yet what the request is about.
 * @param tool - name of the tool it says that with.
 * @returns the message text.
 */
export function nudgeTakeOnText(tool: string): string {
  return `Your request is still open: say with ${tool} what the words are about. When nothing here can be what they are about, say that in \`answer\`.`
}

/**
 * The message that keeps an agent at work when it ends a turn with its task open.
 * @param tool - name of the hand-over tool.
 * @returns the message text.
 */
export function nudgeText(tool: string): string {
  return [
    `Your task is still open: nothing counts as done until ${tool} has accepted it.`,
    'Go on with it and hand over when your result meets the expected results.',
    `If it cannot be done as asked, hand over that instead, with ${tool} and \`cannot\`.`,
  ].join(' ')
}

/** Why an agent stopped with its task open: what happened to it, or else the last thing it wrote. */
export type Stopped = { readonly reason: string } | { readonly wrote: string }

/** What is said of why an agent stopped; nothing of one that wrote nothing. */
function whyStopped(why: Stopped): string[] {
  if ('reason' in why) return [sentence(why.reason)]
  return why.wrote.length === 0 ? [] : [`The last thing it wrote:\n${why.wrote}`]
}

/**
 * The message a hirer gets when an agent it hired stopped with its task open.
 * @param name - name of the hired agent.
 * @param why - why it stopped.
 * @param tool - name of the tool the hirer gives out tasks with.
 * @returns the message text.
 */
export function stoppedText(name: string, why: Stopped, tool: string): string {
  return [
    `${JSON.stringify(name)} stopped without handing over; its task is open.`,
    ...whyStopped(why),
    `Nobody works on it now. If it is still needed, give it out again with ${tool}, and name ${JSON.stringify(name.slice(name.lastIndexOf('/') + 1))} in \`replaces\`.`,
  ].join('\n\n')
}

/**
 * The message to whoever gave out a piece whose agent could not be started.
 * @param name - name of the agent.
 * @param reason - why it was not started.
 * @param tool - name of the tool the piece was given out with.
 * @returns the message text.
 */
export function notStartedText(name: string, reason: string, tool: string): string {
  return `${JSON.stringify(name)} could not be started: ${sentence(reason)} Nobody works on its task. Give it out again, or change how you gave it out, with ${tool}.`
}

/**
 * The message to an agent whose piece uses another piece that has been accepted.
 * @param piece - `name`: name of whoever made it; `account`: what was handed over; undefined when nothing is known of it.
 * @returns the message text.
 */
export function pieceReadyText(piece: { readonly name: string; readonly account: string | undefined }): string {
  const made = piece.account === undefined ? '' : ` What it handed over:\n${piece.account}`
  return `${JSON.stringify(piece.name)}, whose result you use, is done. Put it in the place of what you worked with until now.${made}`
}

/**
 * What an agent can do about a piece it gave out that does not get on.
 * @param tool - name of the tool it gives out pieces with.
 * @param role - its role.
 * @returns the sentences.
 */
export function waysText(tool: string, role: 'manager' | 'worker'): string {
  return role === 'manager'
    ? `If it gets nearer, leave it at work: end your turn. If it is several pieces of work, or was asked for wrongly, call ${tool} with a piece whose \`replaces\` names it. If what it has is enough, name it in \`enough\`.`
    : `If it gets nearer, leave it at work. If it is several pieces of work, or was asked for wrongly, call ${tool} with \`replaces\` naming it.`
}

/**
 * The message to whoever gave out a piece when its worker's conversation was shortened to a summary.
 * @param piece - `name`: name of the worker; `task`: what it was asked to do; `times`: how often that has happened;
 * `missed`: how often its result was sent back; `record`: path of its record; `ways`: what can be done about it.
 * @returns the message text.
 */
export function longWorkText(piece: {
  readonly name: string
  readonly task: string
  readonly times: number
  readonly missed: number
  readonly record: string
  readonly ways: string
}): string {
  const { times, missed } = piece
  const again = times === 1 ? '' : `, ${times} times by now`
  const often = missed === 1 ? 'once' : `${missed} times`
  const handed = missed === 0 ? 'It has not handed over yet.' : `Its result was sent back ${often}.`
  return [
    `${JSON.stringify(piece.name)} has worked for so long that its conversation was shortened to a summary${again}. ${handed}`,
    `Its task:\n${piece.task}`,
    `Look at what is there. Its record is \`${piece.record}\`. ${piece.ways}`,
  ].join('\n\n')
}

/**
 * The message to whoever gave out a piece when its agent says that it is several pieces of work.
 * @param piece - `name`: name of the agent; `several`: the pieces it sees; `account`: what it found; `tool`: name of
 * the tool to give it out again with.
 * @returns the message text.
 */
export function severalText(piece: {
  readonly name: string
  readonly several: readonly string[]
  readonly account: string
  readonly tool: string
}): string {
  return [
    `${JSON.stringify(piece.name)} gave its task back: it is several pieces of work.`,
    bullets(piece.several),
    `What it found and made:\n${piece.account}`,
    `Nobody works on it now. Give it out in pieces with ${piece.tool}.`,
  ].join('\n\n')
}

/**
 * The message to whoever gave out a piece when its agent says that it cannot be done as asked.
 * @param piece - `name`: name of the agent; `cannot`: what stands in the way; `account`: what it found and made;
 * `record`: path of its record; `divide`: name of the tool whoever gave it out gives out pieces with, when that is a
 * manager.
 * @returns the message text.
 */
export function cannotText(piece: {
  readonly name: string
  readonly cannot: string
  readonly account: string
  readonly record: string
  readonly divide: string | undefined
}): string {
  return [
    `${JSON.stringify(piece.name)} gave its task back: it cannot be done as asked. What stands in the way:\n${piece.cannot}`,
    `What it found and made:\n${piece.account}`,
    `Nobody works on it now. Its record is \`${piece.record}\`. Ask for something that can be done, have it tried in another way, or ${piece.divide === undefined
      ? 'say in your own hand-over that it is missing.'
      : `name what it answers in \`rest\` of ${piece.divide} with why it is missing, and hand over the others.`}`,
  ].join('\n\n')
}

/** What the hand-over tool answers an agent that gave its task back. */
export const GIVEN_BACK_TEXT = 'Your task goes back to whoever gave it to you, with what you found. There is nothing more for you to do.'

/** What the hand-over tool answers an agent whose task goes to a team with the pieces it named. */
export const TEAM_TAKES_OVER_TEXT = 'A team takes the task over from you, with the pieces you named and what you found. There is nothing more for you to do.'

/** What the hiring tool answers an agent on the last level. */
export const NOBODY_BELOW_TEXT = 'Nobody can be put to work below you, so nothing was given out: make this part yourself.'

/**
 * What the hand-over tool answers an agent that calls its task several pieces of work when no team can take it over.
 * @param tool - name of the tool it gives pieces out with; undefined for an agent that can put nobody to work.
 * @returns the answer text.
 */
export function eachToOneText(tool: string | undefined): string {
  if (tool === undefined) return 'The task stays with you, because nobody can be put to work below you. Make these pieces one after the other, put them together, and hand over when the task is done.'
  return `The task stays with you. Give each of these pieces to an agent of its own with ${tool}, put together what they hand over, and hand over when the task is done.`
}

/** One piece as the answer to a division lists it. */
export interface GivenPiece {
  readonly name: string
  readonly team: boolean
  /** Names of the pieces that have to be accepted before it starts. */
  readonly waits: readonly string[]
  /** The team it was asked of and the number of that request; undefined for a piece of the giver's own thing. */
  readonly asked: { readonly team: string; readonly request: number } | undefined
}

/**
 * What the tool of a manager answers to a division that is acted on.
 * @param given - `pieces`: what was given out; `enough`: names of pieces that count as finished from now on; `busy`:
 * whether anything given out is at work; `handover`: name of the hand-over tool; `runs`: whether a command the giver
 * started goes on.
 * @returns the answer text.
 */
export function givenOutText(given: {
  readonly pieces: readonly GivenPiece[]
  readonly enough: readonly string[]
  readonly busy: boolean
  readonly handover: string
  readonly runs: boolean
}): string {
  const lines = given.pieces.map(({ name, team, waits, asked }) => {
    const maker = team ? 'a team' : 'one worker'
    const who = asked === undefined ? maker : `asked of team ${JSON.stringify(asked.team)} as request ${asked.request}`
    const are = waits.length === 1 ? 'is' : 'are'
    const start = waits.length === 0 ? '' : `, once ${waits.map(one => JSON.stringify(one)).join(' and ')} ${are} accepted`
    return `- ${JSON.stringify(name)}: ${who}${start}`
  })
  const theyAre = given.enough.length === 1 ? 'it is' : 'they are'
  return [
    ...lines.length === 0 ? [] : [`Given out:\n${lines.join('\n')}`],
    ...given.enough.length === 0 ? [] : [`Finished as ${theyAre}: ${given.enough.map(name => JSON.stringify(name)).join(', ')}. What a judge left open there stays recorded as open.`],
    given.busy
      ? 'Your turn ends here. You are called again when nothing you gave out is at work any more, or when a piece does not get on.'
      : `Nothing you gave out is at work. Look at the whole as the one who asked will use it, then hand it over with ${given.handover}, or give out what is missing.`,
    ...given.busy && given.runs ? ['A command you started still runs. While it does, you keep a place that others may need: end it if you do not need it.'] : [],
  ].join('\n\n')
}

/**
 * What the tool of a worker answers when a part of its task is given out.
 * @param hired - `name`: name of the agent; `team`: whether it is a team; `replaced`: name of the agent whose work it
 * takes over, when it does.
 * @returns the answer text.
 */
export function hiredText(hired: { readonly name: string; readonly team: boolean; readonly replaced: string | undefined }): string {
  const place = hired.replaced === undefined ? '' : ` in place of ${JSON.stringify(hired.replaced)}`
  return `${JSON.stringify(hired.name)}, ${hired.team ? 'a team' : 'one worker'}, works on it${place}. You get a message when a judge has accepted the result, or when the work stops. Go on with the rest of your task meanwhile.`
}

/**
 * The message to an agent that gave a piece out again while a judge was accepting it.
 * @param piece - `done`: name of whoever made it; `instead`: names of the agents that were to take it over.
 * @returns the message text.
 */
export function doneMeanwhileText(piece: { readonly done: string; readonly instead: readonly string[] }): string {
  return `A judge found every expected result of ${JSON.stringify(piece.done)} reached meanwhile, so nobody was started in its place: ${piece.instead.map(name => JSON.stringify(name)).join(', ')} will not come.`
}

/**
 * The problem of a division that gives the whole of a request for a team to one worker.
 * @param name - name of the piece.
 * @returns the problem, as one line of the list.
 */
export function notATeamText(name: string): string {
  return `you were asked for a team, and ${JSON.stringify(name)} would be one worker for all of it: look once more at what is inside it, and give out what you find; if it is one agent's work after all, call again with the same and say why at the beginning of \`found\`: whoever asked reads that`
}

/**
 * What a division that cannot be acted on is answered with.
 * @param problems - every problem found.
 * @returns the text listing what to mend.
 */
export function divisionProblemsText(problems: readonly string[]): string {
  return `Nothing was given out:\n${bullets(problems)}\nMend this and call again.`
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

/** A text that ends as a sentence; one that was cut before a list still ends in a colon. */
function sentence(text: string): string {
  const said = text.replace(/[\s:;,]+$/, '')
  return /[.!?…]$/.test(said) ? said : `${said}.`
}

/**
 * The message a planner starts with when it is called back to a plan.
 * @param task - what the user asked for, word for word.
 * @param planDir - path of the plan folder.
 * @param ends - the goal lists that ended since the plan was last looked at.
 * @param tool - name of the plan tool.
 * @param stuck - expected results of goals at work that judges in a row left not reached.
 * @param now - `teams`: the teams and who is at work, one line each; `requests`: what the user has asked for since;
 * each undefined when there is none.
 * @returns the message text.
 */
export function replanText(
  task: string, planDir: string, ends: readonly ListEnd[], tool: string, stuck: readonly GoalStuck[],
  now: { readonly teams: string | undefined; readonly requests: string | undefined },
): string {
  const lines = [
    ...ends.map(end => end.stopped === undefined
      ? `Team ${JSON.stringify(end.team)} reached all ${end.goals} of its goals.`
      : `Team ${JSON.stringify(end.team)} reached ${end.reached} of its ${end.goals} goals and then stopped: ${end.stopped}`),
    ...stuck.map(one => `Team ${JSON.stringify(one.team)}'s goal ${String(one.goal).padStart(2, '0')} was handed over ${one.times} times and a judge found the same expected result not reached each time: ${sentence(one.expected)} Last finding: ${sentence(one.found)} Its manager is still at work.`),
  ]
  return [
    `# What was asked for, word for word\n\n${task}`,
    ...now.requests === undefined ? [] : [`# What the user has asked for since\n\nEach of these has or had a manager of its own.\n\n${now.requests}`],
    `# Where the plan stands\n\n${bullets(lines)}`,
    ...now.teams === undefined ? [] : [`# The things and who is at work on them\n\n${now.teams}`],
    `The plan is in \`${planDir}/\`. What every agent handed over and what the judges found is in \`${planDir}/results/\`. Look at what was made, as the one who asked for it would.`,
    `If it is what was asked for, change nothing. If something is missing or not good enough and nobody is at work on it, add goals to a team's list or add a team; a goal that was reached stays as it is. A goal that was not reached is given to a new manager once more when you submit: rewrite it or divide it into smaller goals if it asked for too much, or delete its file to give it up. A goal somebody is at work on stays with them for as long as you leave its file as it is; once you change it, a new manager takes it over. Then call ${tool}.`,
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
 * @param tools - names of the hand-over tool and of the tool that asks and tells.
 * @returns the text.
 */
export function rootUnreadText(root: string, tools: { readonly handover: string; readonly post: string }): string {
  return `Not delivered: ${JSON.stringify(root)} wrote the plan and reads no messages. Your result counts once ${tools.handover} has accepted it. What you want to know, what you need and what you found out goes into ${tools.post}.`
}

/**
 * The first lines of a request for its manager: who asks, and when.
 * @param request - `number`; `at`: day and time; `by`: name of the agent that asks, undefined for the user and the
 * program; `user`: whether the user asks; `team`: whether the user asked for a team.
 * @returns the sentences before the words of the request.
 */
export function requestFromText(request: {
  readonly number: number
  readonly at: string
  readonly by: string | undefined
  readonly user: boolean
  readonly team: boolean
}): string {
  const { number, at, by } = request
  if (request.user) return `Request ${number}. The user wrote this at ${at}${request.team ? ', and asked for a team for it' : ''}. The words are theirs.`
  if (by === undefined) return `Request ${number}. This came up at ${at} when another team's work went in.`
  return `Request ${number}. ${JSON.stringify(by)} asked for this at ${at} and goes on with its own work meanwhile.`
}

/**
 * What the manager of a request does first.
 * @param tool - name of the tool it says what the request is about with.
 * @returns the text.
 */
export function lookFirstText(tool: string): string {
  return `# First\n\nSay with ${tool} what these words are about and how you take them: whoever asked reads that within minutes and goes on from it. The lists above say which things there are and who is at work on them; look at a thing itself where they leave it open. After that you are given what is known about the thing, and the work begins.`
}

/**
 * What a manager does first when the user took what was there as it is before it began.
 * @param tool - name of the hand-over tool.
 * @returns the text.
 */
export function handOnAsItIsText(tool: string): string {
  return `# First\n\nThe user takes what is there as it is. Hand it over with ${tool} as it stands now. No judge looks at it.`
}

/**
 * What the tool answers the manager of a request that has said what the request is about.
 * @param brief - what is known about the thing, as it stands now.
 * @param thing - `team`: id of its team; `isNew`: whether the team was opened with this call; `divide`: name of the
 * tool pieces are given out with.
 * @param partsDir - the folder the versions of the parts are kept in.
 * @returns the text.
 */
export function takenOnText(
  brief: Brief, thing: { readonly team: string; readonly isNew: boolean; readonly divide: string }, partsDir: string,
): string {
  return [
    thing.isNew
      ? `Team ${JSON.stringify(thing.team)} is new, and you are its manager.`
      : `You work for team ${JSON.stringify(thing.team)} now, as the manager of this request.`,
    ...aboutThing(brief, partsDir, undefined),
    `Look at the thing as it is now, then give out the work with ${thing.divide}.`,
  ].join('\n\n')
}

/**
 * What the tool answers when nothing was taken on.
 * @param problems - one line for each thing to mend.
 * @returns the text.
 */
export function takeOnProblemsText(problems: readonly string[]): string {
  return `Nothing was taken on:\n${bullets(problems)}`
}

/** What the tool answers the manager of a request that only asked something, or only said what holds for all work. */
export const ANSWERED_TEXT = 'Whoever asked has your answer. There is nothing more for you to do.'

/** What the tool answers the manager of a request that the user stopped while the request was being taken on. */
export const NOT_WANTED_TEXT = 'The user has stopped this work. There is nothing more for you to do.'

/**
 * What the tool answers the manager of a request that somebody at work takes along.
 * @param name - name of that agent.
 * @returns the text.
 */
export function givenAlongText(name: string): string {
  return `${JSON.stringify(name)} has the words now, beside its own task. There is nothing more for you to do.`
}

/** Who asks for the same thing as well. */
function whoAsksToo(user: boolean, by: string | undefined): string {
  if (user) return 'The user asks for this too'
  return by === undefined ? 'This has come up too' : `${JSON.stringify(by)} asks for this too`
}

/**
 * What an agent at work is told when it is to take a request along.
 * @param request - `number`; `text`: the words; `by`: name of the agent that asks, undefined for the user and the
 * program; `user`: whether the user asks; `pictures`: paths of the pictures that came with it.
 * @param expected - the expected results that come to its task; none when it has them already.
 * @param from - number of the first of them in its task.
 * @returns the message text.
 */
export function alongText(
  request: {
    readonly number: number
    readonly text: string
    readonly by: string | undefined
    readonly user: boolean
    readonly pictures: readonly string[]
  },
  expected: readonly string[], from: number,
): string {
  return [
    `${whoAsksToo(request.user, request.by)} (request ${request.number}), and you have the thing in hand, so it belongs to your task from now on:`,
    ...request.text.trim().length === 0 ? [] : [request.text.trim()],
    ...cameWith(request.pictures),
    ...expected.length === 0 ? [] : [`Your task has these expected results more:\n${numbered(expected, from)}`],
  ].join('\n\n')
}

/**
 * What the managers at work on a thing are told when the user asks for something more about it and somebody else takes
 * that up.
 * @param request - `number`; `text`: the words; `pictures`: paths of the pictures that came with it.
 * @returns the message text.
 */
export function alsoAskedText(request: { readonly number: number; readonly text: string; readonly pictures: readonly string[] }): string {
  return [
    `The user has asked for something more about what you work on (request ${request.number}). Somebody else does it, and your task stays as it is:`,
    ...request.text.trim().length === 0 ? [] : [request.text.trim()],
    ...cameWith(request.pictures),
  ].join('\n\n')
}

/**
 * What an agent is told when something that was taken along beside its task, by itself or by whoever it works for, is no
 * longer wanted.
 * @param gone - `number`: number of the request; `text`: first line of what was asked; `reason`: why; `expected`: the
 * expected results of the agent's task as they are now.
 * @returns the message text.
 */
export function notWantedText(
  gone: { readonly number: number; readonly text: string; readonly reason: string; readonly expected: readonly string[] },
): string {
  return [
    `Request ${gone.number} does not belong to your task any more (${gone.reason}): ${sentence(gone.text)}`,
    `The expected results of your task are now:\n${numbered(gone.expected)}`,
  ].join('\n\n')
}

/**
 * What everybody at work is told when newer words of the user take back what held for all work.
 * @param change - `gone`: the sentence that no longer holds; `by`: the newer request.
 * @returns the message text.
 */
export function ruleGoneText(change: { readonly gone: string; readonly by: { readonly number: number; readonly text: string } }): string {
  return `This no longer holds for all work, because the user has said something newer: ${change.gone}\n\nThe newer words (request ${change.by.number}):\n${change.by.text.trim()}`
}

/**
 * What the task of a request says besides the user's words when these answer a question an agent had asked.
 * @param question - the question.
 * @returns the sentences.
 */
export function answersText(question: ShownPost): string {
  return `With this the user answers what ${JSON.stringify(question.by)} asked in ${postName(question)}:\n${question.text}`
}

/**
 * What the agent that has the work of an earlier one now is told when the user answers a question of that one.
 * @param question - the question.
 * @param answer - the answer.
 * @returns the message text.
 */
export function answerForBeforeText(question: ShownPost, answer: string): string {
  return `The user answers what ${JSON.stringify(question.by)}, who had this work before you, asked in ${postName(question)} (${question.text.replaceAll(/\s+/g, ' ').trim()}):\n\n${answer}`
}

/**
 * What the agent that wrote the plan is told of a message the user typed while the plan was worked on.
 * @param words - the user's words.
 * @param answer - what the user was answered.
 * @returns the message text.
 */
export function typedText(words: string, answer: string): string {
  return `While the teams were at work, the user wrote:\n\n${words}\n\nThis has been dealt with already: ${answer}`
}

/**
 * What a manager that has not said yet what its request is about is told when the user writes more.
 * @param request - the newer request.
 * @returns the message text.
 */
export function furtherText(request: { readonly number: number; readonly text: string; readonly pictures: readonly string[] }): string {
  return `The user has written more since (request ${request.number}). Somebody else takes it up; it may still change how the words you have are meant:\n\n${withPictures(request.text, request.pictures)}`
}

/**
 * What everybody at work is told when something holds for all work from now on.
 * @param said - `number`: number of the request the user said it in; undefined for what a goal of the plan says;
 * `sentences`: the sentences; `file`: path of the file they are
 * kept in.
 * @returns the message text.
 */
export function holdsText(said: {
  readonly number: number | undefined
  readonly sentences: readonly string[]
  readonly file: string
}): string {
  const who = said.number === undefined ? 'This holds for all work from now on' : `The user has said what holds for all work from now on (request ${said.number})`
  return `${who}:\n${bullets(said.sentences)}\n\nIt holds for what you are making too, wherever it applies. It is kept in \`${said.file}\`.`
}

/**
 * What an agent is told when newer words of the user replace a sentence it works from.
 * @param change - `gone`: the sentence that no longer holds; `by`: the newer request; `expected`: the expected results
 * of the agent's task as they are now.
 * @returns the message text.
 */
export function replacedText(change: {
  readonly gone: string
  readonly by: { readonly number: number; readonly text: string }
  readonly expected: readonly string[]
}): string {
  return [
    `This no longer holds, because the user has said something newer: ${change.gone}`,
    `The newer words (request ${change.by.number}):\n${change.by.text.trim()}`,
    ...change.expected.length === 0 ? [] : [`The expected results of your task are now:\n${numbered(change.expected)}`],
  ].join('\n\n')
}

/** A new accepted version of the part of a team that lies inside another one. */
export interface InnerVersion {
  /** Id of the team that made it. */
  readonly team: string
  /** Id of the team around it. */
  readonly outer: string
  /** Path of the version. */
  readonly dir: string
  /** What its maker says it is. */
  readonly account: string
}

function innerVersion({ team, dir, account }: InnerVersion): string {
  return `Team ${JSON.stringify(team)} has a new accepted version of what it makes, in \`${dir}/\`. Its maker says: ${account.replaceAll(/\s+/g, ' ').trim()}`
}

/**
 * The task of the team around a team whose part has a new accepted version.
 * @param made - the version; `from`: path of the version its folder was copied from, while that is still there.
 * @returns the text.
 */
export function broughtText(made: InnerVersion & { readonly from: string | undefined }): string {
  const began = made.from === undefined ? '' : ` Its folder began as a copy of \`${made.from}/\`, so what differs from that is its work.`
  return `${innerVersion(made)}${began}`
}

/**
 * The expected result of the task {@link broughtText} gives.
 * @param made - the version.
 * @returns the expected result.
 */
export function broughtResult(made: Pick<InnerVersion, 'team' | 'outer'>): string {
  return `The part of team ${JSON.stringify(made.outer)} shows what team ${JSON.stringify(made.team)} made, in the place of what was there before, and has lost nothing else by it`
}

/**
 * The expected result of the task to mend a joining command that does not bring a part in.
 * @param team - id of the team whose part it is.
 * @returns the expected result.
 */
export function arrivesResult(team: string): string {
  return `The joining command brings in the part of team ${JSON.stringify(team)} and prints \`joined ${team}: <what came in>\` for it, and everything that came in before still comes in`
}

/**
 * What a manager is told that takes an earlier version of an inner team's part in.
 * @param made - the version.
 * @returns the message text.
 */
export function newerInsideText(made: InnerVersion): string {
  return `${innerVersion(made)}\n\nTake this version in, not the one before.`
}

/**
 * What a manager is told whose team has an inner team with a new version that somebody else takes in.
 * @param made - the version.
 * @returns the message text.
 */
export function insideText(made: InnerVersion): string {
  return `${innerVersion(made)}\n\nIt is taken into the part of team ${JSON.stringify(made.outer)} as a task of its own, by somebody else.`
}

/**
 * What an agent is told when something it asked for is there.
 * @param got - `number`: number of the request; `text`: first line of what was asked; `account`: what the maker says it
 * is; `dir`: path of the newest version of the thing, when it has one.
 * @returns the message text.
 */
export function gotText(
  got: { readonly number: number; readonly text: string; readonly account: string; readonly dir: string | undefined },
): string {
  return `What you asked for is there (request ${got.number}: ${sentence(got.text)})${got.dir === undefined ? '' : ` It is in \`${got.dir}/\`.`} Its maker says:\n\n${got.account}`
}

/**
 * What an agent of the team that makes the whole is told when something it asked for is made and waits for the whole.
 * @param made - `request`: number of the request; `folder`: where it lies, from the run folder; `account`: what its
 * maker says.
 * @returns the message text.
 */
export function madeBeforeWholeText(
  made: { readonly request: number | undefined; readonly folder: string; readonly account: string },
): string {
  return `What you asked for (request ${made.request}) is made and lies in \`${made.folder}/\`. It goes in once the whole has a first version, which your team makes: go on with what is there. Its maker says:\n\n${made.account}`
}

/**
 * What an agent is told when something it asked for will not come.
 * @param missing - `number`: number of the request; `text`: first line of what was asked; `reason`: why; `divide`: name
 * of the tool the agent gives out pieces with, when it is a manager.
 * @returns the message text.
 */
export function notComingText(
  missing: { readonly number: number; readonly text: string; readonly reason: string; readonly divide: string | undefined },
): string {
  return `What you asked for is not coming (request ${missing.number}: ${sentence(missing.text)}) The reason: ${sentence(missing.reason)} Go on without it${missing.divide === undefined
    ? ', and say when you hand over what is missing because of that.'
    : `. What cannot be reached because of that goes into \`rest\` of ${missing.divide}, with this reason.`}`
}

/**
 * What whoever gave out a piece is told when the user stopped it.
 * @param name - name of the agent whose work ended.
 * @param left - numbers of the giver's expected results that only this piece answered.
 * @returns the message text.
 */
export function stoppedByUserText(name: string, left: readonly number[]): string {
  return `The user stopped ${JSON.stringify(name)}. Its task is not wanted any more, so nobody is to take it over.${left.length === 0
    ? ''
    : ` What only it answered of your expected results counts as left out now: ${left.join(', ')}.`}`
}

/**
 * What a maker is told when a judge reported on a hand-over whose task changed while the judge looked.
 * @param verdict - what the judge found.
 * @param version - number of the version of the part that went in; undefined when none did.
 * @param expected - the expected results of the task as they are now.
 * @returns the message text.
 */
export function changedMeanwhileText(verdict: Verdict, version: number | undefined, expected: readonly string[]): string {
  return [
    `A judge looked at your result as your task was when you handed over; the task has changed since.${version === undefined ? '' : ` The result is in the whole as version ${version}.`}`,
    `What the judge found:\n${findings(verdict.results)}`,
    `The expected results of your task are now:\n${numbered(expected)}`,
  ].join('\n\n')
}

/**
 * What an agent is told after its conversation was shortened to a summary: the words it works from, unchanged.
 * @param words - what of its first message is given again, as it stands now.
 * @returns the message text.
 */
export function wordsAgainText(
  words: Pick<Brief, 'asked' | 'askedPictures' | 'given' | 'task' | 'pictures' | 'expected' | 'shares'> & {
    /** What the user has asked for since about its thing; undefined when nothing. */
    readonly since: string | undefined
  },
): string {
  return [
    'Your conversation was shortened to a summary. These are the words you work from, unchanged.',
    `${USER_ASKED}\n\n${words.asked}`,
    ...cameWith(words.askedPictures),
    ...words.given === undefined || words.given.files.length === 0 ? [] : [`The pictures this work was given are in \`${words.given.dir}\`.`],
    ...words.since === undefined ? [] : [`${USER_ASKED_SINCE}\n\n${words.since}`],
    `# Your task\n\n${words.task}`,
    ...cameWith(words.pictures),
    `# Expected results\n\n${numbered(words.expected)}`,
    ...words.shares ? [SHARED_RESULTS] : [],
  ].join('\n\n')
}

/** A post as an agent is shown it. */
export interface ShownPost {
  readonly number: number
  /** Name of whoever wrote it. */
  readonly by: string
  /** Id of a team, a path, or whatever else it is about; undefined when the writer left it open. */
  readonly about: string | undefined
  readonly text: string
}

const postName = (post: ShownPost): string => `post ${post.number}${post.about === undefined ? '' : `, about ${JSON.stringify(post.about)}`}`

/**
 * What the tool answers whoever posted something.
 * @param posted - `number`: number of the post; `wants`: what its writer waits for; `to`: name of the agent or id of the
 * team it was brought to; `request`: number of the request that was opened for it; `team`: id of the team whose agents
 * are given what was found out from now on, undefined for an answer.
 * @returns the text.
 */
export function postedText(posted: {
  readonly number: number
  readonly wants: 'nothing' | 'answer' | 'thing' | 'user'
  readonly to: string | undefined
  readonly request: number | undefined
  readonly team: string | undefined
}): string {
  const { number, wants, to, request, team } = posted
  switch (wants) {
    case 'nothing':
      return [
        `Post ${number} is ${to === undefined ? 'kept' : `with ${JSON.stringify(to)}`}.`,
        ...team === undefined ? [] : [`Whoever starts work on ${JSON.stringify(team)} from now on is given it.`],
      ].join(' ')
    case 'answer':
      return `Post ${number}: ${to === undefined ? 'somebody looks it up' : `${JSON.stringify(to)}, who is at work on that, has your question`}. The answer comes to you as a message. Go on meanwhile with what does not depend on it.`
    case 'thing':
      return `Post ${number} is request ${request ?? number}${to === undefined ? '' : `, about ${JSON.stringify(to)}`}. You get a message when it is there. Go on meanwhile with something that stands in its place.`
    case 'user':
      return `Post ${number} is at the top of what the user reads. An answer comes to you as a message, if there is one. Decide it yourself meanwhile, and say what you took.`
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default:
      return wants satisfies never
  }
}

/**
 * What an agent at work is told when somebody has a question about the thing it works on.
 * @param post - the question.
 * @param tool - name of the tool posts are written with.
 * @returns the message text.
 */
export function questionText(post: ShownPost, tool: string): string {
  return `${JSON.stringify(post.by)} asks (${postName(post)}):\n\n${post.text}\n\nIf you know it, answer with ${tool}, \`answers: ${post.number}\` and \`wants: "nothing"\`, then go on with your work. If you do not, leave it: somebody else looks it up.`
}

/**
 * What an agent at work is told when somebody found something out about the thing it works on.
 * @param post - what was found out.
 * @returns the message text.
 */
export function findingText(post: ShownPost): string {
  return `${JSON.stringify(post.by)} found something out that concerns your work (${postName(post)}):\n\n${post.text}`
}

/**
 * What the writer of a post is told when it was answered.
 * @param question - the post.
 * @param answer - the answer.
 * @returns the message text.
 */
export function answerText(question: ShownPost, answer: ShownPost): string {
  return `${answer.by === 'the user' ? 'The user' : JSON.stringify(answer.by)} answers your ${postName(question)} (${question.text.replaceAll(/\s+/g, ' ').trim()}):\n\n${answer.text}`
}

/**
 * The prompt of a fresh agent that looks a question up.
 * @param question - `post`: the question; `project`: what is being made; `planDir`, `partsDir` and `list`: paths of the
 * plan folder, of the folder with the versions of the parts, and of the list of posts.
 * @returns the prompt text.
 */
export function answerPromptText(question: {
  readonly post: ShownPost
  readonly project: string
  readonly planDir: string
  readonly partsDir: string
  readonly list: string
}): string {
  const { post, project, planDir, partsDir, list } = question
  return [
    `# The question\n\n${JSON.stringify(post.by)}, who is at work, asks (${postName(post)}):\n\n${post.text}`,
    `# What is being made\n\n${project}`,
    `# Where to look\n\n${bullets([
      'The working directory: what is there now, some of it unfinished',
      `\`${partsDir}/\`: the accepted versions, newest under \`current\``,
      `\`${planDir}/\`: the goals, and in \`results/\` what each agent did and what judges found`,
      `\`${list}\`: what was asked, answered and found out before`,
    ])}`,
    '# Your answer\n\nSay what you found, and quote the place where it stands: the file, and the words there. If two places disagree, give both. If it is not there, say that. Change nothing.',
  ].join('\n\n')
}

/** The message for an agent whose last turn ended because its model could not be asked. */
export const MODEL_BACK_TEXT = 'Your last turn ended early because the model could not be asked. Go on with your task.'

/** What brings an agent back once more whose model could not be asked after {@link MODEL_BACK_TEXT} either. */
export const GO_ON_TEXT = 'Go on.'

/** What an agent that asks others for its own task is told. */
export const OWN_TASK_TEXT = 'That is your own task, and it is with you. Ask only for what you need from others for it.'

/** What an agent that needs a thing nobody has is told when no more teams may be opened. */
export const NOBODY_MORE_TEXT = 'Nobody more can be put to work on this now. Go on with something that stands in its place, and say when you hand over what is missing.'

/**
 * The message for an agent that waits while nobody is at work any more.
 * @param still - `awaits`: what it asked for and has not got, such as `request 3` or `post 4`; `pieces`: names of what
 * it gave out that has not started; `page`: path of the page that says where everything stands; `give`: name of the
 * tool it gives pieces out with; `handover`: name of the tool that hands a result over.
 * @returns the message text.
 */
export function stoodStillText(still: {
  readonly awaits: readonly string[]
  readonly pieces: readonly string[]
  readonly page: string
  readonly give: string
  readonly handover: string
}): string {
  const { awaits, pieces, page, give, handover } = still
  const [have, wait] = pieces.length === 1 ? ['has', 'it waits'] : ['have', 'they wait']
  return [
    `Nobody is at work on anything any more, so what you wait for will not come by itself. Where everything stands is in \`${page}\`.`,
    ...awaits.length === 0 ? [] : [`You still wait for ${awaits.join(' and ')}. Go on without it as far as that is possible, and say when you hand over with ${handover} what is missing.`],
    ...pieces.length === 0 ? [] : [`${pieces.map(name => JSON.stringify(name)).join(' and ')} ${have} not started, because what ${wait} for is not there: change that with ${give}.`],
    ...awaits.length + pieces.length > 0 ? [] : [`Go on with your task, or hand over with ${handover} what is there and what stands in the way.`],
  ].join('\n\n')
}

/**
 * The message to an agent whose request turned out to be a question.
 * @param request - `number` and `text`: the request; `answer`: the answer.
 * @returns the message text.
 */
export function answeredText(request: { readonly number: number; readonly text: string; readonly answer: string }): string {
  return `What you asked for was looked into (request ${request.number}: ${sentence(request.text)}) The answer:\n\n${request.answer}\n\nNothing more comes of it: go on from this.`
}

/** Something an agent asked for that came after the agent was done or had left its task to somebody else. */
export interface CameLate {
  /** Name of the agent that asked. */
  readonly by: string
  readonly number: number
  readonly text: string
  readonly account: string
  /** Folder with its newest version, from the run folder; undefined for a thing without one. */
  readonly dir: string | undefined
  /** Whether the reader has the task of the agent that asked, which did not finish it. */
  readonly isBefore: boolean
}

/**
 * What whoever has the work of an agent by now is told when something that agent asked for has come.
 * @param late - what came.
 * @returns the text.
 */
export function lateText(late: CameLate): string {
  const asker = JSON.stringify(late.by)
  const asked = late.isBefore
    ? `${asker}, who had this work before you, asked for something`
    : `${asker} asked for something and was done before it was there, so what it made has something else in its place`
  return [
    `${asked} (request ${late.number}: ${sentence(late.text)})`,
    `It is there now${late.dir === undefined ? '' : `, in \`${late.dir}/\``}. Its maker says:\n\n${late.account}`,
    'Put it in where it belongs.',
  ].join('\n\n')
}

/**
 * The expected result of the request that puts in what came late.
 * @param late - what came.
 * @returns the expected result.
 */
export function lateResult(late: CameLate): string {
  return `What request ${late.number} made is used in the place of what stood in for it, and nothing else was lost by that`
}

/**
 * What the hand-over tool answers the first time a manager hands over the result of a request for a team that nobody
 * else has worked on.
 * @param tool - name of the tool that gives pieces out.
 * @returns the answer text.
 */
export function madeAloneText(tool: string): string {
  return `You were asked for a team, and nobody but you has worked on this. Look once more at what is inside it, and give out what you find with ${tool}. If it is one agent's work after all, hand over again and say in \`account\` why: whoever asked reads it.`
}
