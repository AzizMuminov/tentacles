/**
 * The count behind the way out of a task: for each expected result, what the judges in a row that left it not
 * reached found. A row's length is the count; a verdict that finds the result reached empties the row, as does one on
 * a task whose maker left the result out. A verdict that could not tell leaves the row as it is, unless it could tell
 * nothing at all: then every result counts as left open.
 * @module
 */

import type { Finding, StuckResult } from './texts.ts'

/**
 * Empty rows for a task.
 * @param expected - how many expected results the task has.
 * @returns one empty row per expected result.
 */
export function openRows(expected: number): string[][] {
  return Array.from({ length: expected }, () => [])
}

/**
 * Take one judge's verdict into the rows of its task.
 * @param rows - one row per expected result; changed in place.
 * @param results - the verdict's findings, one per expected result, in their order.
 * @param threshold - the row length at which a result is reported; undefined reports none.
 * @returns the expected results whose row reached exactly `threshold` with this verdict.
 */
export function takeVerdict(rows: string[][], results: readonly Finding[], threshold: number | undefined): StuckResult[] {
  const stuck: StuckResult[] = []
  const nothingSeen = results.every(result => result.mark === 'unseen' || result.mark === 'left')
  for (const [index, result] of results.entries()) {
    const row = rows[index]
    if (row === undefined) continue
    if (result.mark === 'reached' || result.mark === 'left') row.length = 0
    if (result.mark === 'left' || (result.mark !== 'open' && !nothingSeen)) continue
    row.push(result.found)
    if (row.length === threshold) stuck.push({ number: index + 1, expected: result.expected, found: [...row] })
  }
  return stuck
}

/**
 * The expected results a task's last verdicts left open.
 * @param rows - one row per expected result.
 * @param expected - the expected results, in the order of `rows`.
 * @returns every result whose row is not empty, with the findings of that row.
 */
export function stillOpen(rows: readonly (readonly string[])[], expected: readonly string[]): StuckResult[] {
  return rows.flatMap((row, index) => row.length === 0 ? [] : [{ number: index + 1, expected: expected[index] ?? '', found: [...row] }])
}
