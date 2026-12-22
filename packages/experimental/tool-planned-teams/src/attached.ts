/**
 * The files of what came with a message.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
// Type-only: the optional `attachments` entry of the Context service map.
import type {} from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'

/**
 * Where the pictures and files that came with a message are.
 * @param ctx - the plugin's context.
 * @param content - the blocks of the message.
 * @returns the absolute paths, in the order of the blocks.
 * @throws Error with a text for the user when one of them is not kept as a file on this machine.
 */
export function attachedFiles(ctx: Context, content: readonly ContentBlock[]): string[] {
  const store = ctx.get('attachments')
  return content.flatMap((block) => {
    if (block.type !== 'image' && block.type !== 'file') return []
    const path = block.type === 'image' ? store?.imageHostPath(block.attachment) : store?.fileHostPath(block.attachment)
    if (path === undefined) throw /* plain-error: given back to the user as text. */ new Error('what came with these words is not kept as a file on this machine')
    return [path]
  })
}
