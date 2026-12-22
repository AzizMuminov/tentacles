/**
 * The user's lines typed into a session: as commands, and as plain messages to the first agent, which reads nothing
 * while the plan is worked on.
 * @module
 */

// Type-only: the optional `commands` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

import { attachedFiles } from './attached.ts'
import { messageOf, textOf } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import type { Lines } from './lines.ts'
import { short } from './page.ts'
import { clock } from './parts.ts'
import { PLUGIN } from './settings.ts'
import { typedText } from './texts.ts'

/** The most characters of a line that is named to the user. */
const LINE_CHARS = 200

/** Each command with what it is for and what follows it; `files`: whether pictures and files can come with it. */
const COMMANDS = [
  { name: 'new-team', description: 'Open a team for what you want', hint: '<what you want>', files: true },
  { name: 'stop', description: 'End the work on something', hint: '<team, agent or number of a request>', files: false },
  { name: 'accept', description: 'Take something as it is', hint: '<team, agent or number of a request>', files: false },
  { name: 'answer', description: 'Answer a question of the teams', hint: '<number of the post> <your answer>', files: true },
] as const

/**
 * Take up what the user types into a session. The commands are registered wherever the composition has a command
 * registry; they need no turn of the first agent, so they work while the plan is worked on. A plain message to the
 * first agent that comes while a plan is worked on, or came while that agent wrote the plan, is taken out of its inbox
 * and taken up as a line; the agent is told of it for the time after the plan. The page names one that was not taken up.
 * @param colony - the shared state.
 * @param lines - takes up the user's words.
 */
export function takeTypedLines(colony: Colony, lines: Lines): void {
  const { ctx } = colony

  ctx.inject(['commands'], (scope) => {
    for (const { name, description, hint, files } of COMMANDS) {
      scope.effect(() => scope.commands.register({
        name,
        description,
        input: { hint, attachments: files },
        handler: async ({ rawInput, attachments }) => {
          const current = colony.run
          if (current === undefined) return { kind: 'error', text: 'No plan is being worked on. Write what you want as a message first.' }
          try {
            return { kind: 'success', text: await lines.take(current, `/${name} ${rawInput.trim()}`, attachedFiles(ctx, attachments)) }
          } catch (error: unknown) {
            return { kind: 'error', text: messageOf(error) }
          }
        },
      }), `${PLUGIN}.command.${name}`)
    }
  })

  const takeUp = (current: Run, message: UserMessage): void => {
    const { root } = current
    const words = textOf(message.content).trim()
    const take = async (): Promise<void> => {
      // The agent may have read it in the meantime, when its turn went on.
      if (!root.inbox.remove(message.id)) return
      let answer: string
      try {
        answer = await lines.take(current, words, attachedFiles(ctx, message.content))
      } catch (error: unknown) {
        answer = `It was not taken up: ${messageOf(error)}`
        current.notices.push({
          text: `What you wrote at ${clock(new Date())} was not taken up: ${messageOf(error)}`, how: `Write it once more: “${short(words, LINE_CHARS)}”`,
        })
      }
      root.inject(createUserMessage({
        content: [{ type: 'text', text: typedText(words, answer) }], source: { kind: 'planned-teams', form: 'notice', summary: answer },
      }))
    }
    // The inbox announces the message while it is still being changed.
    void Promise.resolve().then(take).catch((error: unknown) => {
      ctx.logger.warn(`${PLUGIN}: a message of the user could not be taken up: ${messageOf(error)}`)
    })
  }

  const isUsers = (message: UserMessage): boolean => message.source.kind === 'user'

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const current = colony.run
    if (current !== undefined && agent === current.root && isUsers(message)) takeUp(current, message)
  })
  colony.onBegun.push((current, begun) => {
    const { inbox } = current.root
    for (const message of [...inbox.nextStep, ...inbox.nextTurn].filter(isUsers)) {
      // The words that began the work, written once more after a turn that failed, ask for nothing new.
      if (textOf(message.content).trim() === begun.trim()) inbox.remove(message.id)
      else takeUp(current, message)
    }
  })
}
