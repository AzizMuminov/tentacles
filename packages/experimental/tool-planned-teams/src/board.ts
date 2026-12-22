/**
 * Bringing posts to those they concern: a question to whoever is at work on the thing it is about or to a fresh agent
 * that looks it up, a need to the team that has the thing, and what only the user can say to the user's page.
 * @module
 */

import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'

import { managersOf, mayOpenTeam, messageOf } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { sameText } from './division.ts'
import { PlannedTeamsError } from './error.ts'
import { POST_LIST_FILE } from './posts.ts'
import type { Post, Wants } from './posts.ts'
import { hasBegun, isAtWork, isOver } from './seats.ts'
import type { Seat } from './seats.ts'
import { PLUGIN } from './settings.ts'
import type { Starts } from './starts.ts'
import { answerPromptText, answerText, bound, findingText, NOBODY_MORE_TEXT, OWN_TASK_TEXT, postedText, questionText } from './texts.ts'

/** What an agent posts. */
export interface PostArguments {
  readonly text: string
  readonly wants: Wants
  readonly about?: string | undefined
  readonly answers?: number | undefined
}

/** Takes posts and brings them to those they concern. */
export interface Board {
  /**
   * Keep an agent's post and bring it to whom it concerns.
   * @param current - the plan being worked on.
   * @param seat - the agent's place.
   * @param args - the post.
   * @returns what the agent is told.
   * @throws PlannedTeamsError `PLAN_POST_UNKNOWN` when it answers a post the list does not have.
   */
  post(current: Run, seat: Seat, args: PostArguments): Promise<string>
  /**
   * Take the user's answer to a post.
   * @param current - the plan being worked on.
   * @param number - number of the post.
   * @param text - the user's words.
   * @returns whether its writer is still at work and has been told.
   */
  userAnswers(current: Run, post: Post, text: string): boolean
}

/** The structured answer of an agent that looks something up. */
const ANSWER_FORMAT: ObjectJsonSchema = {
  type: 'object',
  properties: {
    answer: { type: 'string', description: 'What you found, with the place where it stands: the file and the words there. When it is not there, that.' },
  },
  required: ['answer'],
  additionalProperties: false,
}

/** The name an answer of the user stands under in the list of posts. */
const USER = 'the user'

/**
 * Create the board.
 * @param colony - the shared state.
 * @param starts - starts an agent that looks something up.
 * @param needed - asks the team that has a thing for it; gives the number of the request.
 * @param changed - called when the posts that wait for the user may have changed.
 * @returns the functions.
 */
export function createBoard(
  colony: Colony, starts: Starts, needed: (current: Run, seat: Seat, post: Post) => Promise<number>, changed: (current: Run) => void,
): Board {
  const { ctx, settings, tell } = colony
  const { limits } = settings
  /** Who wrote each post, by its number, for as long as the run lasts. */
  const writers = new Map<number, Seat>()
  /** Questions put to an agent at work that it has not answered, by the number of the post. */
  const put = new Map<number, { readonly to: Seat; readonly line: number; readonly current: Run }>()

  /** Whether nobody goes on with the work of a place: it is over, or the program gives it to a new manager. */
  const isGone = (seat: Seat): boolean => isOver(seat) || (seat.giver === undefined ? seat.state === 'stopped' : isGone(seat.giver))

  /** Bring an answer to whoever asked. A question back is brought as a question, by the one that posts it. */
  const deliver = (post: Post, answer: Post): void => {
    const asker = writers.get(post.number)
    put.delete(post.number)
    if (asker === undefined) return
    asker.awaits.delete(`post ${post.number}`)
    if (answer.by !== asker.name && answer.wants !== 'answer' && !isGone(asker)) tell(asker, answerText(post, answer))
  }

  /**
   * What the words an agent gave in `about` mean: the team they name, or whose folder a path lies in, or that a named
   * agent works for; and that agent.
   */
  const meant = (current: Run, words: string): { readonly team: string | undefined; readonly agent: Seat | undefined } => {
    const { teams } = current.plan
    if (teams.some(team => team.id === words)) return { team: words, agent: undefined }
    const seats = [...colony.seats.values()]
    const agent = seats.findLast(seat => seat.name === words)
    if (agent !== undefined) return { team: agent.team, agent }
    const path = words.replace(`${current.folder}/`, '').replace(/^\.\//, '')
    const isIn = (folder: string | undefined): boolean => folder !== undefined && `${path}/`.startsWith(`${folder}/`)
    const outside = seats.findLast(seat => seat.giver === undefined && isIn(seat.folder))?.team
    const inside = teams.filter(({ id, part }) => isIn(part) || isIn(`${settings.partsDir}/${id}`))
      // The innermost team: `parts/maps/harbour/1` lies in the folder of `maps` too.
      .toSorted((a, b) => b.id.length - a.id.length).at(0)?.id
    return { team: inside ?? outside, agent: undefined }
  }

  /** Have a fresh agent look a question up in the folder and the records. */
  const lookUp = (current: Run, post: Post, line: number): void => {
    put.delete(post.number)
    void starts.once(current, {
      // It gets no tool of this plugin.
      known: () => () => undefined,
      role: settings.answerer,
      label: `answer: post ${post.number}`,
      prompt: answerPromptText({
        post, project: current.plan.project, planDir: settings.planDir, partsDir: settings.partsDir, list: `${settings.planDir}/${POST_LIST_FILE}`,
      }),
      schema: ANSWER_FORMAT,
      rank: [1, line, 1],
    }).then((result) => {
      const structured: unknown = result.structured
      const said = typeof structured === 'object' && structured !== null && 'answer' in structured ? structured.answer : undefined
      return typeof said === 'string' && said.trim().length > 0 ? said.trim() : `Nobody could look this up: ${result.diagnostic ?? `the agent ended (${result.stopReason}) without an answer`}.`
    }, (error: unknown) => `Nobody could look this up: ${messageOf(error)}`).then((said) => {
      // Somebody else answered while the agent looked, or the work on the plan has ended.
      if (!current.posts.isOpen(post.number) || current.over.aborted) return
      deliver(post, current.posts.add({
        by: `answer-${post.number}`, team: post.team, about: post.about, text: bound(said, limits.accountChars), wants: 'nothing', answers: post.number,
      }))
      changed(current)
    /* v8 ignore start -- keeping a post and telling whoever asked throw nothing; without this, one that did would end the process */
    }).catch((error: unknown) => { ctx.logger.warn(`${PLUGIN}: the answer to post ${post.number} was lost: ${messageOf(error)}`) })
    /* v8 ignore stop */
  }

  /** Whoever is at work on what a post is about: the agent it names, or a manager of the team; never the writer. */
  const atWorkOn = (post: Post, agent: Seat | undefined, writer: Seat): Seat | undefined => {
    if (agent !== undefined && agent !== writer && isAtWork(agent) && hasBegun(agent)) return agent
    return post.about === undefined ? undefined : managersOf(colony, post.about).findLast(seat => seat !== writer && hasBegun(seat))
  }

  // An agent that hands over or ends without having answered: a fresh agent looks the question up.
  colony.onSettled.push((seat) => {
    for (const [number, { to, line, current }] of put) {
      const post = current.posts.get(number)
      if (to === seat && post !== undefined) lookUp(current, post, line)
    }
    // Nobody waits any more for what an agent that is done had asked.
    if (isOver(seat)) seat.awaits.clear()
  })

  // So does one whose turn ends without an answer after the question reached it: it may wait for whoever asks.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'running' || colony.outages.of(agent.id) !== undefined) return
    for (const [number, { to, line, current }] of put) {
      const post = current.posts.get(number)
      if (to.id === agent.id && to.coming === 0 && post !== undefined) lookUp(current, post, line)
    }
  })

  return {
    async post(current, seat, args) {
      const { posts } = current
      const answered = args.answers === undefined ? undefined : posts.get(args.answers)
      if (args.answers !== undefined && answered === undefined) {
        throw new PlannedTeamsError(`There is no post ${args.answers}. The list is \`${settings.planDir}/${POST_LIST_FILE}\`.`, 'PLAN_POST_UNKNOWN')
      }
      const words = args.about?.trim() ?? ''
      const { team, agent } = meant(current, words)
      // What was found out about a thing is kept under the id of its team; a path it names stays with the words.
      const isPath = team !== undefined && team !== words && agent === undefined
      if (args.wants === 'thing') {
        if (sameText(args.text, seat.task)) throw new PlannedTeamsError(OWN_TASK_TEXT, 'PLAN_REQUEST_OPEN')
        // It would be one more team.
        if (team === undefined && !mayOpenTeam(colony, current, seat.line)) throw new PlannedTeamsError(NOBODY_MORE_TEXT, 'PLAN_REQUEST_OPEN')
      }
      const post = posts.add({
        by: seat.name,
        team: seat.team ?? '',
        about: team ?? (words.length === 0 ? undefined : words),
        text: isPath ? `${args.text.trim()}\n\nThis is about \`${words}\`.` : args.text.trim(),
        wants: args.wants,
        answers: args.answers,
      })
      writers.set(post.number, seat)
      if (answered !== undefined) deliver(answered, post)
      changed(current)
      const said = { number: post.number, wants: post.wants, to: undefined, request: undefined, team: undefined }
      switch (post.wants) {
        case 'nothing': {
          // An answer is with whoever asked; a finding also goes to whoever is at work on the thing.
          const to = answered === undefined ? atWorkOn(post, agent, seat) : undefined
          if (to !== undefined) tell(to, findingText(post))
          const thing = answered === undefined ? post.about ?? post.team : undefined
          // Whoever asked and is done is told nothing any more.
          const asker = answered === undefined ? undefined : writers.get(answered.number)
          const reader = asker === undefined || asker === seat || isGone(asker) ? to : asker
          return postedText({ ...said, to: reader?.name, team: current.plan.teams.some(one => one.id === thing) ? thing : undefined })
        }
        case 'answer': {
          seat.awaits.add(`post ${post.number}`)
          // A question back goes to whoever asked.
          const asker = answered === undefined ? undefined : writers.get(answered.number)
          const to = asker !== undefined && asker !== seat && isAtWork(asker) ? asker : atWorkOn(post, agent, seat)
          if (to === undefined) lookUp(current, post, seat.line)
          else {
            put.set(post.number, { to, line: seat.line, current })
            tell(to, questionText(post, settings.tools.post))
          }
          return postedText({ ...said, to: to?.name })
        }
        case 'thing':
          return postedText({ ...said, to: post.about, request: await needed(current, seat, post) })
        case 'user':
          return postedText(said)
        /* v8 ignore next 2 -- closed Wants union exhaustiveness guard */
        default:
          return post.wants satisfies never
      }
    },
    userAnswers(current, post, text) {
      const writer = writers.get(post.number)
      deliver(post, current.posts.add({ by: USER, team: post.team, about: post.about, text, wants: 'nothing', answers: post.number }))
      changed(current)
      return writer !== undefined && !isGone(writer)
    },
  }
}
