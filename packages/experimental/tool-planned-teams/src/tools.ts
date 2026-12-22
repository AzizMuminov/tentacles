/**
 * The tools the agents of a plan work with, one set for each role.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'

import type { Board } from './board.ts'
import type { Colony, Run } from './colony.ts'
import { listed } from './division.ts'
import { PlannedTeamsError } from './error.ts'
import type { Lines } from './lines.ts'
import type { Pieces } from './pieces.ts'
import { WANTS } from './posts.ts'
import type { Reviews } from './reviews.ts'
import { atWorkFor } from './seats.ts'
import type { Seat, SeatState } from './seats.ts'
import {
  ACCEPTED_ALREADY_TEXT, bound, GIVEN_ON_TEXT, HANDED_OVER_TEXT, hiresAtWorkText, madeAloneText, makerAccountText,
  selfCheckOpenText, selfCheckText, wholePlanText, WITH_JUDGE_TEXT,
} from './texts.ts'
import type { Finding } from './texts.ts'
import { markOf, STANDS } from './verdict.ts'

/** What the tools of agents with a task go through. */
export interface ToolParts {
  readonly reviews: Reviews
  readonly pieces: Pieces
  readonly lines: Lines
  readonly board: Board
}

/** A role that gets tools: that of a place, a judge, or the agent that writes the plan. */
export type ToolRole = Seat | 'judge' | 'planner'

/** What the plan tool does for the agent that called it. */
export type SubmitPlan = (agent: Agent, signal: AbortSignal) => Promise<string>

const textOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args: unknown, value: { text: string }): ContentBlock[] => [{ type: 'text', text: value.text }],
} as const

const texts = (description: string): { readonly type: 'array'; readonly items: { readonly type: 'string' }; readonly description: string } =>
  ({ type: 'array', items: { type: 'string' }, description })

/**
 * What the hand-over tool answers an agent that can only wait for a message, which starts its next turn.
 * @param state - where its task stands.
 * @returns the answer; undefined for every other agent.
 */
function overText(state: SeatState): string | undefined {
  switch (state) {
    case 'replaced':
    case 'returned': return GIVEN_ON_TEXT
    case 'accepted': return ACCEPTED_ALREADY_TEXT
    case 'queued':
    case 'judging': return WITH_JUDGE_TEXT
    /* v8 ignore next -- an agent that has not been started calls nothing */
    case 'waiting':
    case 'working':
    case 'stopped': return undefined
    /* v8 ignore next -- closed SeatState union exhaustiveness guard */
    default: return assertNever(state, 'SeatState')
  }
}

/**
 * Create the tools.
 * @param colony - the shared state.
 * @param parts - what the tools go through.
 * @param submit - checks the plan folder and works the plan; ends the planner's turn with its text.
 * @returns registers the tools of one agent in a context of that agent's scope.
 */
export function createTools(colony: Colony, parts: ToolParts, submit: SubmitPlan): (scope: Context, role: ToolRole) => void {
  const { settings, note } = colony
  const { limits, tools } = settings
  const { reviews, pieces, lines, board } = parts

  const callerOf = (exec: { readonly agent?: Agent | undefined }, tool: string): Agent => {
    if (exec.agent === undefined) throw new ToolContextUnavailableError(`${tool} requires a calling Agent`)
    return exec.agent
  }

  /** The caller's place, once it is said what the caller's task is about; its turn has not gone by without a call. */
  const placeOf = (exec: { readonly agent?: Agent | undefined }, tool: string): { readonly current: Run; readonly seat: Seat } => {
    const seat = colony.seats.get(callerOf(exec, tool).id)
    if (seat === undefined || colony.run === undefined) throw new PlannedTeamsError(`${tool} is for agents that work on a task of the plan.`, 'PLAN_NO_TASK')
    if (seat.state === 'replaced' || seat.state === 'returned') throw new PlannedTeamsError(GIVEN_ON_TEXT, 'PLAN_NO_TASK')
    seat.nudges = 0
    return { current: colony.run, seat }
  }

  /** A manager of a request that has not said yet what the request is about does that first. */
  const needsThing = (seat: Seat): void => {
    if (seat.request === undefined || seat.team !== undefined || seat.giver !== undefined) return
    throw new PlannedTeamsError(`Say first with ${tools.takeOn} what your request is about.`, 'PLAN_REQUEST_OPEN')
  }

  const planTool = defineTool({
    name: tools.plan,
    description: [
      `Check the plan folder \`${settings.planDir}/\` and hand it over to be worked on. Call it when the plan's files are written.`,
      'When the check finds problems it returns each one with its file: mend them and call again. When the check passes, the teams work from the plan and there is nothing more for you to do.',
      wholePlanText(settings.partsDir),
    ].join('\n\n'),
    parameters: {},
    output: textOutput,
    execute: async (_args, exec) => {
      const text = await submit(callerOf(exec, tools.plan), exec.signal)
      exec.concludeTurn()
      return { text }
    },
    presentCall: () => ({ card: 'generic', title: 'Submit the plan' }),
    presentResult: () => ({ card: 'generic' }),
  })

  const takeOnTool = defineTool({
    name: tools.takeOn,
    description: 'Say what the words you were given are about and how you take them. Whoever asked reads it at once.',
    parameters: {
      understood: { type: 'string', required: true, description: 'How you take the words, in one or two sentences for whoever asked. Where they can be taken in several ways, which one you took.' },
      thing: { type: 'string', description: 'What the words are about: the id of a team, or a short new name for a thing nobody has yet, in lower-case letters, digits and hyphens.' },
      within: { type: 'string', description: 'For a new name: the id of the team whose thing it is a part of. Leave out for a thing that stands beside the others.' },
      with: { type: 'string', description: 'In place of `thing`: the name of an agent that is at work on just this and can take the words along. They join its task, and yours ends.' },
      answer: { type: 'string', description: 'In place of `thing`: the answer, when the words only ask something, or when nothing here can be what they are about. Your task ends with it.' },
      stops: texts('What the words say is to be stopped: ids of teams, names of agents or numbers of requests. Their work ends at once, with everything inside them.'),
      holds: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the sentences that hold for all work from now on and not only for this thing. Everybody is told of them.' },
      replaced: texts('Earlier sentences of the user that these words replace, by their numbers in the list of requests, such as `3.2`. Nobody works from them any more.'),
    },
    output: textOutput,
    execute: async (args, exec) => {
      const { current, seat } = placeOf(exec, tools.takeOn)
      const { text, ends } = await lines.takeOn(current, seat, args)
      if (ends) exec.concludeTurn()
      return { text }
    },
    presentCall: args => ({ card: 'generic', title: 'Take on a request', rawInput: args.understood }),
    presentResult: () => ({ card: 'generic' }),
  })

  const divideTool = defineTool({
    name: tools.divide,
    description: [
      'Give out your goal in pieces, or change how you gave it out.',
      'Each piece goes to somebody of its own who starts with the words of those who want it, your goal, the piece as you describe it, and nothing else you know: write it so that it stands alone. A piece with two or more things in `inside` becomes a team with its own manager; any other goes to one agent.',
      'Everything you were asked for needs a place: in `answers` of a piece, or in `rest` with why nobody works on it. Pieces you gave out before and do not name here go on as they are.',
      'Your turn ends with this call. A judge checks each piece when it is handed over, and you are called again when the pieces are in or when one does not get on.',
    ].join('\n\n'),
    parameters: {
      found: { type: 'string', required: true, description: 'What is there already, as you saw it yourself.' },
      finished: { type: 'string', required: true, description: 'What the finished thing has to be, in the terms of those who asked. Not how it is made. A number only when it came with the goal.' },
      pieces: {
        type: 'array',
        description: 'The pieces to give out now.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true, description: 'A short name: lower-case letters, digits and hyphens, starting with a letter, at most 32 characters.' },
            what: { type: 'string', required: true, description: 'What the piece has to be, complete in itself, with the paths it needs.' },
            answers: { type: 'array', items: { type: 'integer' }, description: 'Numbers of your expected results this piece answers. Whoever makes it is given them word for word.' },
            expected: texts('What it has to show besides those, one thing that can be checked per entry.'),
            inside: { ...texts('What you can already see inside this piece that could be made and checked by itself and is enough work for one agent. Leave out what you only suppose.'), required: true },
            uses: texts('Names of other pieces, and ids of teams, whose results it uses. It starts at once and puts something in their place until they are there.'),
            waits: texts('Names of pieces that have to be done before it can start at all.'),
            of: { type: 'string', description: 'Id of another team, when the piece is a change of the thing that team has: it is asked there, and you are told when it is done.' },
            replaces: { type: 'string', description: 'Name of a piece you gave out whose task this one takes over, whole or in part. The work on that piece ends, and what judges found on it goes along.' },
          },
        },
      },
      joins: { type: 'string', description: 'The name of the piece that puts the others together, or how they come together without one. Needed for two or more pieces.' },
      rest: {
        type: 'array',
        description: 'Expected results of yours that no piece answers.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            number: { type: 'integer', required: true, description: 'Its number.' },
            why: { type: 'string', required: true, description: 'Why nobody works on it.' },
            holds: { type: 'boolean', description: 'Whether it says what holds for all work from now on. Everybody is told of it then.' },
          },
        },
      },
      enough: texts('Names of pieces that are finished as they are, although a judge left something open on them.'),
    },
    output: textOutput,
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const { current, seat } = placeOf(exec, tools.divide)
      needsThing(seat)
      const { text, ends } = await pieces.divide(current, seat, args)
      if (ends) exec.concludeTurn()
      return { text }
    },
    presentCall: args => ({ card: 'generic', title: `Give out ${args.pieces?.length ?? 0} pieces`, rawInput: args.finished }),
    presentResult: () => ({ card: 'generic' }),
  })

  const hireTool = defineTool({
    name: tools.hire,
    description: [
      'Give out a part of your task that can be made and checked apart from the rest.',
      'It goes to somebody of its own who starts with the words of those who want the whole, your task, the part as you describe it, and nothing else you know: write it so that it stands alone. A part with two or more things in `inside` becomes a team with its own manager; any other goes to one agent.',
      'You go on with your own work. A judge checks the part when it is handed over, and you get a message when it is done or does not get on.',
    ].join('\n\n'),
    parameters: {
      name: { type: 'string', required: true, description: 'A short name: lower-case letters, digits and hyphens, starting with a letter, at most 32 characters.' },
      task: { type: 'string', required: true, description: 'What is to be made or found out, complete in itself, with the paths it needs.' },
      expected: { ...texts('What the result has to show, one thing that can be checked per entry. Whoever makes it and the judge both work from exactly these.'), required: true },
      inside: { ...texts('What you can already see inside this part that could be made and checked by itself and is enough work for one agent. Leave out what you only suppose.'), required: true },
      replaces: { type: 'string', description: 'Name of somebody you hired whose task this one takes over, whole or in part. That work ends, and what judges found on it goes along.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string', required: true }, text: { type: 'string', required: true } },
      },
      render: (_args, value): ContentBlock[] => [{ type: 'text', text: value.text }],
    },
    isConcurrencySafe: () => true,
    // oxlint-disable-next-line typescript/require-await -- async keeps a refused call a rejection, as the tool executor expects
    execute: async (args, exec) => {
      const { current, seat } = placeOf(exec, tools.hire)
      return pieces.hire(current, seat, args)
    },
    presentCall: args => ({ card: 'generic', title: `Give out ${args.name}`, rawInput: args.task }),
    presentResult: () => ({ card: 'generic' }),
  })

  /** The hand-over tool; only a worker can say that its task is several pieces of work, because a manager gives them out. */
  const handoverTool = (role: Seat['role']) => defineTool({
    name: tools.handover,
    description: [
      'Hand over the result of your task.',
      'The first call returns your expected results, for you to check the result against yourself. Call again with `check` to hand over: when something is not met you go on working; otherwise a judge checks the result independently, and you get a message with what it found.',
      role === 'worker'
        ? 'When the task cannot be done as asked, or turns out to be more than one piece of work, hand over that in the first call.'
        : 'When the task cannot be done as asked, hand over that in the first call.',
    ].join('\n\n'),
    parameters: {
      account: { type: 'string', required: true, description: 'What you made, and anything a stranger needs to know to check it. The judge reads it after looking at the result.' },
      where: { type: 'string', required: true, description: 'Where the result is and how it is opened, run or read: paths and commands. The judge starts from this.' },
      check: {
        type: 'array',
        description: 'Your own check, one entry for each expected result in their order. Leave out on the first call.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            found: { type: 'string', required: true, description: 'What you found on the result itself.' },
            stands: { type: 'string', required: true, enum: STANDS, description: 'How the result stands now. Words that name a fault are met once the fault is gone. `cannot be judged from here` when it shows only in a place you do not have.' },
          },
        },
      },
      ...role === 'worker'
        ? { several: texts('When the task turned out to be several pieces of work: each piece, in a sentence. Your work on it ends, and a team takes it over with what you found. Leave `check` out.') }
        : {},
      cannot: { type: 'string', description: 'When it cannot be done as asked: what stands in the way. Your work on it ends, and it goes back to whoever gave it to you with this. Leave `check` out.' },
    },
    output: textOutput,
    // oxlint-disable-next-line typescript/require-await -- async keeps a refused hand-over a rejection, as the tool executor expects
    execute: async (args, exec) => {
      const { id } = callerOf(exec, tools.handover)
      const own = colony.seats.get(id)
      const over = own === undefined ? undefined : overText(own.state)
      if (over !== undefined) {
        exec.concludeTurn()
        return { text: over }
      }
      const { current, seat } = placeOf(exec, tools.handover)
      needsThing(seat)
      const account = bound(args.account.trim(), limits.accountChars)
      const several = 'several' in args && Array.isArray(args.several) ? listed(args.several) : []
      const cannot = args.cannot?.trim() ?? ''
      if (cannot.length > 0 && several.length > 0) throw new ToolArgsError(['give either `several` or `cannot`, not both'])
      if (several.length === 1) throw new ToolArgsError(['`several` names one piece: name every piece of work you see in the task, or leave it out'])
      if (cannot.length > 0 || several.length > 0) {
        const { text, ends } = pieces.giveBack(current, seat, {
          account, several, cannot: cannot.length > 0 ? bound(cannot, limits.findingChars) : undefined,
        })
        if (ends) exec.concludeTurn()
        return { text }
      }
      const busy = atWorkFor(seat)
      if (busy.length > 0) {
        exec.concludeTurn()
        return { text: hiresAtWorkText(busy.map(piece => piece.name), seat.role) }
      }
      const where = bound(args.where.trim(), limits.accountChars)
      const handOver = (check: readonly Finding[]): { text: string } => {
        seat.handover = { account, where, check }
        note(seat, 'Handed over', `${account}\n\nWhere: ${where}`)
        reviews.enqueue(seat)
        exec.concludeTurn()
        return { text: HANDED_OVER_TEXT }
      }
      // The user takes it as it is: nobody checks it, its maker included.
      if (seat.asIs) return handOver([])
      const request = current.requests.find(one => one.request.number === seat.request)?.request
      if (request?.team === true && seat.giver === undefined && seat.given.names.size === 0) {
        if (!seat.sentBack) {
          seat.sentBack = true
          return { text: madeAloneText(tools.divide) }
        }
        lines.alone(current, request.number, 'its manager made it itself')
      }
      const given = args.check
      if (given === undefined || !seat.asked) {
        seat.asked = true
        return { text: selfCheckText(tools.handover, seat.expected, seat.last) }
      }
      if (given.length !== seat.expected.length) {
        throw new PlannedTeamsError(
          `\`check\` has ${given.length} entries and your task has ${seat.expected.length} expected results: give one entry for each, in their order.`,
          'PLAN_CHECK_MISMATCH',
        )
      }
      const check = given.map(({ found, stands }, index): Finding => {
        const mark = markOf(stands)
        const expected = seat.expected[index]
        /* v8 ignore next 3 -- the schema admits the listed values only, and the lengths were compared above */
        if (mark === undefined || expected === undefined) {
          throw new ToolArgsError([`check[${index}].stands is not one of: ${STANDS.join(', ')}`])
        }
        return { expected, found: bound(found.trim(), limits.findingChars), mark }
      })
      // The next hand-over starts with a fresh check.
      seat.asked = false
      const open = check.filter((finding, index) => finding.mark === 'open' && !seat.given.left.has(index + 1))
      if (open.length > 0) {
        seat.state = 'working'
        seat.misses += 1
        note(seat, 'Own check: open', open.map(finding => `- ${finding.expected} — ${finding.found}`).join('\n'))
        return { text: selfCheckOpenText(open, check.length, seat.role === 'manager' ? tools.divide : undefined, reviews.hintFor(seat)) }
      }
      return handOver(check)
    },
    presentCall: () => ({ card: 'generic', title: 'Hand over' }),
    presentResult: () => ({ card: 'generic' }),
  })

  const accountTool = defineTool({
    name: tools.account,
    description: [
      'Get what the maker says about the result you are checking.',
      'Give it what you have found first: it answers with the maker\'s own account, the maker\'s own check and, after an earlier review, what that one found.',
    ].join('\n\n'),
    parameters: {
      found: { ...texts('What the one who asked for the work would send back, as you saw it yourself: for each what was asked, what you found, and where. Empty when there is nothing.'), required: true },
    },
    output: textOutput,
    // oxlint-disable-next-line typescript/require-await -- async keeps a refused call a rejection, as the tool executor expects
    execute: async (args, exec) => {
      const judging = reviews.judges.get(callerOf(exec, tools.account).id)
      if (judging === undefined) throw new PlannedTeamsError(`${tools.account} is for a judge that is checking a result.`, 'PLAN_NO_TASK')
      const { seat, handover } = judging
      const found = listed(args.found)
      note(seat, 'Judge, before reading the maker\'s account', found.length === 0 ? 'Nothing to send back.' : found.map(item => `- ${bound(item, limits.findingChars)}`).join('\n'))
      return { text: makerAccountText({ account: handover.account, check: handover.check, last: seat.last }) }
    },
    presentCall: () => ({ card: 'generic', title: 'Read the maker\'s account' }),
    presentResult: () => ({ card: 'generic' }),
  })

  const postTool = defineTool({
    name: tools.post,
    description: [
      'Write to everybody who works here: ask a question, ask for something you need, or leave what you found out that others will run into.',
      'You need not know whom it concerns: it is brought to whoever works on the thing it is about. You go on working, and what comes back reaches you as a message.',
    ].join('\n\n'),
    parameters: {
      text: { type: 'string', required: true, description: 'What you ask, need or found out, complete in itself: the reader knows nothing of your work. For something you found out: what is so, and how you know.' },
      wants: {
        type: 'string',
        required: true,
        enum: WANTS,
        description: '`answer`: you need a fact. `thing`: you need something made or changed. `user`: only the user can decide it or has it. `nothing`: others should know this, or it answers a post.',
      },
      about: { type: 'string', description: 'What it is about: the id of a team, the name of an agent, or a path. Leave out when you do not know.' },
      answers: { type: 'integer', description: 'Number of the post this one answers.' },
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const { current, seat } = placeOf(exec, tools.post)
      if (args.text.trim().length === 0) throw new ToolArgsError(['`text` is empty'])
      return { text: await board.post(current, seat, { ...args, text: bound(args.text.trim(), limits.accountChars) }) }
    },
    presentCall: args => ({ card: 'generic', title: 'Post', rawInput: args.text }),
    presentResult: () => ({ card: 'generic' }),
  })

  const managerHandover = handoverTool('manager')
  const workerHandover = handoverTool('worker')

  return (scope, role) => {
    if (role === 'planner') {
      scope.tools.register(planTool)
      return
    }
    if (role === 'judge') {
      scope.tools.register(accountTool)
      return
    }
    if (role.request !== undefined && role.giver === undefined && role.team === undefined) scope.tools.register(takeOnTool)
    if (role.role === 'manager') {
      scope.tools.register(divideTool)
      scope.tools.register(managerHandover)
    } else {
      scope.tools.register(hireTool)
      scope.tools.register(workerHandover)
    }
    scope.tools.register(postTool)
  }
}
