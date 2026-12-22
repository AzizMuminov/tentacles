import { Context, Service } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'

import { attachedFiles } from '../src/attached.ts'

const attachmentId = brandString<AttachmentId>('sha256:1')
const picture = (name: string): ContentBlock => ({ type: 'image', attachment: { attachmentId, name, mediaType: 'image/png', bytes: 9, width: 1, height: 1 } })
const file = (name: string): ContentBlock => ({ type: 'file', attachment: { attachmentId, name, bytes: 3 } })
const LOST = 'what came with these words is not kept as a file on this machine'

/** Keeps pictures and files, but none called `lost`. */
class Attachments extends Service {
  constructor(ctx: Context) {
    super(ctx, 'attachments')
  }

  imageHostPath({ name = '' }: { readonly name?: string }): string | undefined {
    return name === 'lost' ? undefined : `/pictures/${name}`
  }

  fileHostPath({ name }: { readonly name: string }): string | undefined {
    return name === 'lost' ? undefined : `/files/${name}`
  }
}

let ctx = new Context()

afterEach(async () => {
  await ctx.fiber.dispose()
  ctx = new Context()
})

describe('attachedFiles', () => {
  it('gives the path of every picture and file in the order of the message, and nothing for its words', async () => {
    await ctx.plugin(Attachments)
    expect(attachedFiles(ctx, [file('depths.csv'), { type: 'text', text: 'Like this.' }, picture('harbour.png'), picture('coast.png')]))
      .toEqual(['/files/depths.csv', '/pictures/harbour.png', '/pictures/coast.png'])
  })

  it('says so when one of them is not kept as a file here', async () => {
    await ctx.plugin(Attachments)
    expect(() => attachedFiles(ctx, [picture('harbour.png'), picture('lost')])).toThrow(LOST)
    expect(() => attachedFiles(ctx, [file('lost')])).toThrow(LOST)
  })

  it('needs no keeper of files for a message of words alone, and says so when more came with it', () => {
    expect(attachedFiles(ctx, [{ type: 'text', text: 'Draw the harbour.' }])).toEqual([])
    expect(() => attachedFiles(ctx, [picture('harbour.png')])).toThrow(LOST)
    expect(() => attachedFiles(ctx, [file('depths.csv')])).toThrow(LOST)
  })
})
