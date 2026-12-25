/**
 * The tools of the colony's agents. Each only reads its arguments and passes them on to the colony.
 * @module
 */

import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

import { REFUSE_CODE } from './checks.ts'
import type { Colony } from './colony.ts'
import { MEASURE_FILE } from './files.ts'
import type { Settings } from './settings.ts'
import type { Team } from './teams.ts'

const textOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  },
  render: (_args: unknown, value: { text: string }): ContentBlock[] => [{ type: 'text', text: value.text }],
} as const

const TEAM_NAME = 'Name of the team, such as `first/second`.'

/** Runs what a tool asks for at once; a refusal rejects the call. */
const answer = (act: () => string): Promise<{ text: string }> => new Promise((resolve) => { resolve({ text: act() }) })

/** An argument, unless it was left out or filled in with nothing. */
const given = (text: string | undefined): string | undefined => text === undefined || text.trim().length === 0 ? undefined : text

function required(name: string, text: string): string {
  if (text.trim().length === 0) throw new ToolArgsError([`${name} may not be empty`])
  return text
}

/**
 * Create the tools of one agent.
 * @param settings - the plugin's settings.
 * @param colony - gives the colony the agent belongs to.
 * @param by - the team the agent works for, or that it is a planner.
 * @returns the tools.
 */
export function createTools(settings: Settings, colony: () => Colony, by: Team | 'planner'): ToolDefinition[] {
  const { tools } = settings
  const isPlanner = by === 'planner'

  const hire = defineTool({
    name: tools.hire,
    description: [
      `Hire for a folder or a file of the tree: for one thing, or for several that belong together. Say what it has to be when it is finished. What is a folder and what is a file in this job, \`${settings.dir}/${MEASURE_FILE}\` says by examples.`,
      'Whoever you hire is given the user\'s words and pictures, the goals above, the rules of this job and a directory, and nothing of your conversation. A file is made by one worker. A folder gets a manager who hires for what is in it; a separate agent says what that is when the work on it starts.',
      'It works on its own while you go on. You get a message when it hands in, or if it stops.',
    ].join('\n\n'),
    parameters: {
      goal: { type: 'string', required: true, description: 'The name of the thing, or a name for the folder and, in square brackets, the things in it. Then a colon, then what it has to be when it is finished.' },
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    execute: async ({ goal }) => ({ text: await colony().hire(by, required('goal', goal)) }),
    presentCall: ({ goal }) => ({ card: 'generic', title: 'Hire', rawInput: goal }),
    presentResult: () => ({ card: 'generic' }),
  })

  const judge = defineTool({
    name: tools.judge,
    description: 'Say how you found a result that was handed in to you, after you have opened it yourself, and whether you take it or send it back.',
    parameters: {
      team: { type: 'string', required: true, description: TEAM_NAME },
      found: { type: 'string', required: true, description: 'What you saw when you opened the result.' },
      verdict: { type: 'string', required: true, enum: ['taken', 'sent back'], description: '`taken` ends the work on it. `sent back` has its team go on with what is missing.' },
      missing: { type: 'string', description: 'Goes with `sent back`: what it still lacks, exactly enough to act on.' },
    },
    output: textOutput,
    execute: ({ team, found, verdict, missing }) => answer(() => {
      const lacks = given(missing)
      // Whoever lists faults in `found` alone may mean to send the result back, so neither half is guessed from the other.
      if (verdict === 'sent back' && lacks === undefined) throw new ToolArgsError(['`sent back` needs `missing`: what the result still lacks, exactly enough to act on'])
      if (verdict === 'taken' && lacks !== undefined) throw new ToolArgsError(['a result that is `taken` lacks nothing: send it back, or leave `missing` out'])
      return colony().judge(by, required('team', team), required('found', found), lacks)
    }),
    presentCall: ({ team }) => ({ card: 'generic', title: 'Judge', rawInput: team }),
    presentResult: () => ({ card: 'generic' }),
  })

  const changeTeam = defineTool({
    name: tools.changeTeam,
    description: isPlanner
      ? 'Change a team: give it another goal, also when it is done, hold its work or let it go on, or end it.'
      : 'Change a team that works for you: give it another goal, also when it is done, hold its work or let it go on, or end it.',
    parameters: {
      team: { type: 'string', required: true, description: TEAM_NAME },
      goal: { type: 'string', description: 'Its whole goal as it is from now on.' },
      paused: { type: 'boolean', description: '`true` holds the work on it and on everything below it, `false` lets it go on.' },
      end: { type: 'string', description: 'Why the work on it ends, for good, with everything below it.' },
    },
    output: textOutput,
    execute: ({ team, goal, paused, end }) => answer(() => {
      const change = { goal: given(goal), paused, end: given(end) }
      if (change.goal === undefined && paused === undefined && change.end === undefined) throw new ToolArgsError(['give goal, paused or end'])
      return colony().change(by, required('team', team), change)
    }),
    presentCall: ({ team }) => ({ card: 'generic', title: 'Change a team', rawInput: team }),
    presentResult: () => ({ card: 'generic' }),
  })

  if (by === 'planner') {
    const setCheck = defineTool({
      name: tools.setCheck,
      description: [
        'Add a check for this job, replace the one of that name, or take one out. A check is a command that looks at a result, and it runs on every result handed in by the teams it is for.',
        `It runs in the working directory and finds the directory of the result in \`$RESULT\` and the team's name in \`$TEAM\`. It ends with exit code 0 to let the result through and with ${REFUSE_CODE} to refuse it; the team is told what it printed. Any other exit code means that the check failed itself, and the result goes on without it.`,
        'It is tried first on something it has to refuse, and is added only if it refuses that.',
      ].join('\n\n'),
      parameters: {
        name: { type: 'string', required: true, description: 'A short name.' },
        command: { type: 'string', description: 'The command. Leave it out to take the check out.' },
        refuses: { type: 'string', description: 'Path of something it has to refuse, made as a result would be. It is given to the check as `$RESULT`.' },
        teams: { type: 'string', description: 'The teams it is for: their names, where `*` stands for any one name and `**` for any number of levels. Default `**`, all of them.' },
      },
      output: textOutput,
      execute: async ({ name, command, refuses, teams }) => {
        const own = required('name', name).trim()
        if (given(command) === undefined || command === undefined) return { text: colony().dropCheck(own) }
        if (given(refuses) === undefined || refuses === undefined) throw new ToolArgsError(['refuses is needed: a check is tried on something it has to refuse'])
        return { text: await colony().setCheck({ name: own, command, refuses, teams: given(teams) ?? '**' }) }
      },
      presentCall: ({ name }) => ({ card: 'generic', title: 'Set a check', rawInput: name }),
      presentResult: () => ({ card: 'generic' }),
    })
    return [hire, judge, changeTeam, setCheck]
  }

  const split = defineTool({
    name: tools.split,
    description: 'Make your file a folder, when it turns out to hold several things: it is asked again what is in it. This ends your turn, and the answer comes as a message. If it is several things, you manage the folder from then on.',
    parameters: {},
    output: textOutput,
    execute: (_args, exec) => answer(() => {
      const text = colony().split(by)
      exec.concludeTurn()
      return text
    }),
    presentCall: () => ({ card: 'generic', title: 'Ask what is in the goal' }),
    presentResult: () => ({ card: 'generic' }),
  })

  const handIn = defineTool({
    name: tools.handIn,
    description: 'Hand your result in when your goal is reached and you have looked at the result yourself. Whoever hired you opens it and takes it, or says what is missing. This ends your turn.',
    parameters: {
      account: { type: 'string', required: true, description: 'What you made, where in your directory it is, how to open it, and what is not as the goal says.' },
    },
    output: textOutput,
    execute: ({ account }, exec) => answer(() => {
      const { endsTurn, text } = colony().handIn(by, required('account', account))
      if (endsTurn) exec.concludeTurn()
      return text
    }),
    presentCall: () => ({ card: 'generic', title: 'Hand in' }),
    presentResult: () => ({ card: 'generic' }),
  })

  const waitFor = defineTool({
    name: tools.waitFor,
    description: 'Wait for the finished result of another team, when you have nothing to do without it. This ends your turn. You get a message when it is done, and your team is not taken for idle until then.',
    parameters: { team: { type: 'string', required: true, description: TEAM_NAME } },
    output: textOutput,
    execute: ({ team }, exec) => answer(() => {
      const { endsTurn, text } = colony().waitFor(by, required('team', team))
      if (endsTurn) exec.concludeTurn()
      return text
    }),
    presentCall: ({ team }) => ({ card: 'generic', title: 'Wait for a team', rawInput: team }),
    presentResult: () => ({ card: 'generic' }),
  })

  return [hire, split, handIn, judge, waitFor, changeTeam]
}
