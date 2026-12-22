/**
 * Sentences of the user and of the plan that hold for all work: kept in the run's rules file, one line for each.
 * @module
 */

import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { messageOf } from './colony.ts'
import type { Colony, Run } from './colony.ts'
import { createLanes } from './lanes.ts'
import { hasCode, saidKey } from './requests.ts'
import type { Said } from './requests.ts'
import { PLUGIN } from './settings.ts'

/** Heading the sentences stand under. */
const HEADING = '## What holds for all work'

/** The line of a sentence as {@link lineOf} writes it. */
const RULE = /^- .* \[\d+\.\d+\]$/

/** The line of a sentence; its end names the sentence, so that newer words can take it out. */
function lineOf(said: Said): string {
  return `- ${said.text.replaceAll(/\s+/g, ' ').trim()} [${saidKey(said)}]`
}

/**
 * Where the sentences stand among the lines of the file: from the line after the heading to the one after the last of
 * them. What somebody else wrote below them does not belong to them. Undefined without the heading.
 */
function sectionIn(lines: readonly string[]): { readonly from: number; readonly to: number } | undefined {
  const from = lines.findIndex(line => line.trimEnd() === HEADING) + 1
  if (from === 0) return undefined
  const rest = lines.slice(from)
  const other = rest.findIndex(line => line.trim().length > 0 && !RULE.test(line.trimEnd()))
  const own = other < 0 ? rest : rest.slice(0, other)
  return { from, to: from + 1 + own.findLastIndex(line => RULE.test(line.trimEnd())) }
}

/**
 * Add sentences to the rules, under a heading that is written with the first of them. Every other line stays as it is.
 * @param text - content of the file.
 * @param added - the sentences to add; one that is there already is not added again.
 * @returns the new content, ending in a line break.
 */
export function withRules(text: string, added: readonly Said[]): string {
  const lines = text.split('\n')
  const own = sectionIn(lines)
  const present = new Set(own === undefined ? [] : lines.slice(own.from, own.to).map(line => line.trimEnd()))
  const fresh = added.map(lineOf).filter(line => !present.has(line))
  if (fresh.length === 0) return text
  if (own === undefined) return `${text.trim().length === 0 ? '' : `${text.trimEnd()}\n\n`}${HEADING}\n\n${fresh.join('\n')}\n`
  const changed = [...lines.slice(0, own.to), ...own.to === own.from ? [''] : [], ...fresh, ...lines.slice(own.to)].join('\n')
  return changed.endsWith('\n') ? changed : `${changed}\n`
}

/**
 * Take sentences out of the rules. Every other line stays as it is.
 * @param text - content of the file.
 * @param gone - the sentences, by request and place.
 * @returns the new content.
 */
export function withoutRules(text: string, gone: readonly { readonly request: number; readonly place: number }[]): string {
  const lines = text.split('\n')
  const own = sectionIn(lines)
  if (own === undefined) return text
  const ends = gone.map(said => ` [${saidKey(said)}]`)
  return lines.filter((line, index) => index < own.from || index >= own.to || !ends.some(end => line.trimEnd().endsWith(end))).join('\n')
}

/** Keeps the rules file. */
export interface Rules {
  /**
   * Change the file: one change after another, each from what the file holds then. A file that is no text or cannot be
   * read stays as it is, and the user is told.
   * @param current - the plan being worked on.
   * @param edit - makes the new content from the content; an empty text stands for a file that does not exist.
   */
  change(current: Run, edit: (text: string) => string): void
}

/** The content of a text file; empty when there is none. One that is no UTF-8 text or cannot be read is an error. */
async function textIn(path: string): Promise<string> {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(path))
  } catch (error: unknown) {
    if (hasCode(error, 'ENOENT')) return ''
    throw error
  }
}

/** The file a path leads to, through any link; the path itself when nothing is there. */
async function targetOf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error: unknown) {
    if (hasCode(error, 'ENOENT')) return path
    throw error
  }
}

/**
 * Create the keeper of the rules file.
 * @param colony - the shared state.
 * @returns the functions.
 */
export function createRules(colony: Colony): Rules {
  const { ctx, records, settings: { rulesFile } } = colony
  const lanes = createLanes()
  return {
    change(current, edit) {
      const path = join(current.folder, rulesFile)
      lanes.run(path, async () => {
        await records.settled()
        // A link stays one: what it leads to is changed.
        const target = await targetOf(path)
        const text = await textIn(target)
        const changed = edit(text)
        if (changed !== text) records.replace(target, changed)
      }).catch((error: unknown) => {
        ctx.logger.warn(`${PLUGIN}: ${path} was not changed: ${messageOf(error)}`)
        current.notices.push({
          text: `What you said holds for all work is not in \`${rulesFile}\`: ${messageOf(error)}`,
          how: 'The file was left as it is. Once it can be read, write down there what is to hold.',
        })
      })
    },
  }
}
