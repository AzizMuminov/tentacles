/**
 * How a goal is given out in pieces: what a manager says about each piece, whether the piece becomes a team, and
 * what has to be mended before a division is acted on. Every function is pure.
 * @module
 */

/** One piece of a goal, as the agent that divides describes it. */
export interface Piece {
  /** Short name; it becomes part of the name of whoever works on the piece. */
  readonly name: string
  /** What the piece has to be when it is finished. */
  readonly what: string
  /** Numbers of the divider's own expected results that the piece answers. */
  readonly answers: readonly number[]
  /** What the piece must show besides. */
  readonly expected: readonly string[]
  /** What can already be seen inside the piece that could be made and checked by itself. */
  readonly inside: readonly string[]
  /** Names of pieces and ids of teams whose results the piece uses. */
  readonly uses: readonly string[]
  /** Names of pieces without which this one cannot be made at all. */
  readonly waits: readonly string[]
  /** Id of the team that has the thing the piece changes; undefined for a piece of the divider's own thing. */
  readonly of: string | undefined
  /** Name of a piece given out before whose work this one takes over. */
  readonly replaces: string | undefined
}

/** An expected result of the divider that no piece answers. */
export interface LeftOut {
  /** Its number in the divider's own list. */
  readonly number: number
  readonly why: string
  /** Whether it asks for nothing to be made and holds for all work from now on. */
  readonly holds: boolean
}

/** One call that gives out a goal in pieces, or changes how it was given out. */
export interface Division {
  /** What is there already, as the divider found it. */
  readonly found: string
  /** What the finished thing has to be. */
  readonly finished: string
  readonly pieces: readonly Piece[]
  /** What puts the pieces together, and who does that. */
  readonly joins: string | undefined
  readonly rest: readonly LeftOut[]
  /** Names of pieces given out before that are finished as they are, whatever a judge left open on them. */
  readonly enough: readonly string[]
}

/** What a division is checked against. */
export interface Divider {
  /** The divider's own task. */
  readonly task: string
  readonly expected: readonly string[]
  /** Numbers of its expected results that earlier pieces still answer or that it left out before. */
  readonly placed: ReadonlySet<number>
  /** Names of the pieces it gave out before. */
  readonly pieces: readonly string[]
  /** Ids of the plan's teams. */
  readonly teams: readonly string[]
  /** The most characters of a piece's `what`. */
  readonly taskChars: number
}

/** What a division says as it comes from the tool call: every list may be left out. */
export interface DivisionArguments {
  readonly found: string
  readonly finished: string
  readonly pieces?: readonly {
    readonly name: string
    readonly what: string
    readonly answers?: readonly number[] | undefined
    readonly expected?: readonly string[] | undefined
    readonly inside?: readonly string[] | undefined
    readonly uses?: readonly string[] | undefined
    readonly waits?: readonly string[] | undefined
    readonly of?: string | undefined
    readonly replaces?: string | undefined
  }[] | undefined
  readonly joins?: string | undefined
  readonly rest?: readonly { readonly number: number; readonly why: string; readonly holds?: boolean | undefined }[] | undefined
  readonly enough?: readonly string[] | undefined
}

/** The names the subagent runtime accepts for an agent. */
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/

/**
 * The entries of a list without white space around them, empty ones and repetitions left out.
 * @param items - the list; undefined counts as empty.
 * @returns the entries in their order.
 */
export function listed(items: readonly string[] | undefined): string[] {
  return [...new Set((items ?? []).map(item => item.trim()).filter(item => item.length > 0))]
}

/**
 * Whether a piece becomes a team: it does when two or more different things can already be seen inside it.
 * @param inside - what can be seen inside the piece.
 * @returns true for a team, false for one worker.
 */
export function isSeveral(inside: readonly string[]): boolean {
  return new Set(listed(inside).map(item => item.toLowerCase())).size > 1
}

function optional(text: string | undefined): string | undefined {
  const trimmed = text?.trim() ?? ''
  return trimmed.length === 0 ? undefined : trimmed
}

/**
 * Take a division out of a tool call.
 * @param args - the call's arguments.
 * @returns the division, with every text trimmed and empty entries left out.
 */
export function readDivision(args: DivisionArguments): Division {
  return {
    found: args.found.trim(),
    finished: args.finished.trim(),
    pieces: (args.pieces ?? []).map(piece => ({
      name: piece.name.trim(),
      what: piece.what.trim(),
      answers: [...new Set(piece.answers ?? [])],
      expected: listed(piece.expected),
      inside: listed(piece.inside),
      uses: listed(piece.uses),
      waits: listed(piece.waits),
      of: optional(piece.of),
      replaces: optional(piece.replaces),
    })),
    joins: optional(args.joins),
    rest: (args.rest ?? []).map(one => ({ number: one.number, why: one.why.trim(), holds: one.holds === true })),
    enough: listed(args.enough),
  }
}

/**
 * Whether two texts say the same apart from white space, letter case and a point at the end.
 * @param a - one text.
 * @param b - the other text.
 * @returns true when they do.
 */
export function sameText(a: string, b: string): boolean {
  const plain = (text: string): string => text.trim().replaceAll(/\s+/g, ' ').replace(/[.!]+$/, '').toLowerCase()
  return plain(a) === plain(b)
}

function names(items: readonly string[]): string {
  return items.length === 0 ? 'none' : items.map(item => JSON.stringify(item)).join(', ')
}

/** Names of pieces that wait for each other in a circle; empty when none do. */
function circle(pieces: readonly Piece[]): string[] {
  const waits = new Map(pieces.map(piece => [piece.name, piece.waits] as const))
  const done = new Set<string>()
  const walk = (name: string, path: readonly string[]): string[] => {
    if (path.includes(name)) return path.slice(path.indexOf(name))
    if (done.has(name)) return []
    for (const next of waits.get(name) ?? []) {
      const found = walk(next, [...path, name])
      if (found.length > 0) return found
    }
    done.add(name)
    return []
  }
  for (const piece of pieces) {
    const found = walk(piece.name, [])
    if (found.length > 0) return found
  }
  return []
}

function pieceProblems(piece: Piece, division: Division, divider: Divider): string[] {
  const at = `piece ${JSON.stringify(piece.name)}`
  const known = [...divider.pieces, ...division.pieces.map(other => other.name)].filter(name => name !== piece.name)
  const total = divider.expected.length
  const problems: string[] = []
  if (!AGENT_NAME.test(piece.name)) {
    problems.push(`${at}: \`name\` takes lower-case letters, digits and hyphens, starts with a letter and has at most 32 characters`)
  }
  if (piece.what.length === 0) problems.push(`${at}: \`what\` is empty: say what it has to be when it is finished`)
  if (piece.what.length > divider.taskChars) {
    problems.push(`${at}: \`what\` has ${piece.what.length} characters and ${divider.taskChars} is the most: put long material in a file and name its path`)
  }
  const outside = piece.answers.filter(number => !Number.isInteger(number) || number < 1 || number > total)
  if (outside.length > 0) problems.push(`${at}: \`answers\` names ${outside.join(', ')}, and your expected results are numbered 1 to ${total}`)
  if (piece.answers.length === 0 && piece.expected.length === 0) {
    problems.push(`${at}: it answers none of your expected results and names none of its own: a judge would have nothing to check it by`)
  }
  const users = piece.uses.filter(name => !known.includes(name) && !divider.teams.includes(name))
  if (users.length > 0) problems.push(`${at}: \`uses\` names ${names(users)}, which is neither a piece of yours nor a team; your pieces are ${names(known)}`)
  const awaited = piece.waits.filter(name => !known.includes(name))
  if (awaited.length > 0) problems.push(`${at}: \`waits\` names ${names(awaited)}, which is no other piece of yours; those are ${names(known)}`)
  if (piece.of !== undefined && !divider.teams.includes(piece.of)) {
    problems.push(`${at}: \`of\` names ${names([piece.of])}, and there is no such team`)
  }
  if (piece.replaces !== undefined && !divider.pieces.includes(piece.replaces)) {
    problems.push(`${at}: \`replaces\` names ${names([piece.replaces])}, and you gave out no piece by that name; those you gave out are ${names(divider.pieces)}`)
  }
  if (isSeveral(piece.inside) && sameText(piece.what, divider.task)) {
    problems.push(`${at}: this is your own goal again, as a team of its own: give out what is inside it as pieces of yours`)
  }
  return problems
}

/**
 * What has to be mended before a division is acted on.
 * @param division - the division.
 * @param divider - the goal it divides and what was given out before.
 * @returns every problem, one line each; empty when the division can be acted on.
 */
export function divisionProblems(division: Division, divider: Divider): string[] {
  const { pieces, rest, enough } = division
  const total = divider.expected.length
  if (pieces.length + rest.length + enough.length === 0) {
    return ['nothing is given out: name the pieces, or say in `rest` for each of your expected results why nobody works on it']
  }
  const problems = pieces.flatMap(piece => pieceProblems(piece, division, divider))
  if (division.found.length === 0) problems.push('`found` is empty: look at what is there now, and say what you found')
  if (division.finished.length === 0) problems.push('`finished` is empty: say what the finished thing has to be')
  const twice = pieces.map(piece => piece.name).filter((name, index, all) => all.indexOf(name) !== index)
  if (twice.length > 0) problems.push(`more than one piece is called ${names([...new Set(twice)])}: give each a name of its own`)
  const waiting = circle(pieces)
  if (waiting.length > 0) problems.push(`the pieces ${names(waiting)} wait for each other, so none of them could start`)
  const numbers = rest.map(one => one.number).filter(number => !Number.isInteger(number) || number < 1 || number > total)
  if (numbers.length > 0) problems.push(`\`rest\` names ${numbers.join(', ')}, and your expected results are numbered 1 to ${total}`)
  const unknown = enough.filter(name => !divider.pieces.includes(name))
  if (unknown.length > 0) problems.push(`\`enough\` names ${names(unknown)}, and you gave out no piece by that name; those you gave out are ${names(divider.pieces)}`)
  const again = enough.filter(name => pieces.some(piece => (piece.replaces ?? piece.name) === name))
  if (again.length > 0) problems.push(`\`enough\` names ${names(again)}, and the same call gives that out again: say only one of the two`)
  const silent = rest.filter(one => one.why.length === 0).map(one => one.number)
  if (silent.length > 0) problems.push(`\`rest\` gives no \`why\` for ${silent.join(', ')}: say why nobody works on it, because whoever asked for it reads that`)
  const covered = new Set([...divider.placed, ...pieces.flatMap(piece => piece.answers), ...rest.map(one => one.number)])
  const open = divider.expected.flatMap((text, index) => covered.has(index + 1) ? [] : [`${index + 1} (${text})`])
  if (open.length > 0) {
    problems.push(`these of your expected results have no place: ${open.join('; ')}. Name each in \`answers\` of a piece, or in \`rest\` with why nobody works on it`)
  }
  const [only] = pieces
  if (pieces.length === 1 && only !== undefined && only.of === undefined
    && isSeveral(only.inside) && total > 0 && only.answers.length === total && !sameText(only.what, divider.task)) {
    problems.push(`${JSON.stringify(only.name)} would be a team for your whole goal: give out what is inside it as pieces of yours`)
  }
  if (pieces.length > 1 && division.joins === undefined) {
    problems.push('`joins` is missing: say what puts the pieces together, a command or one of the pieces')
  }
  return problems
}

/**
 * Whether one piece is the whole answer to a goal: it is the only piece, it answers every expected result, and
 * nothing was given out before. What its maker hands over is then the goal's own hand-over.
 * @param division - the division.
 * @param divider - the goal it divides.
 * @returns the piece; undefined when the goal has more to it.
 */
export function onlyPiece(division: Division, divider: Divider): Piece | undefined {
  const [piece] = division.pieces
  if (piece === undefined || division.pieces.length > 1 || divider.pieces.length > 0 || piece.of !== undefined) return undefined
  const open = divider.expected.some((_, index) => !piece.answers.includes(index + 1))
  return open || isSeveral(piece.inside) ? undefined : piece
}
