import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime, { WebError } from '@deepseek-ai/dsh-web'
import * as searchPlugin from '@deepseek-ai/dsh-web-search-openrouter'
import { mapSearchResponse, OPENROUTER_SEARCH_PROVIDER_ID, OpenRouterSearchProvider } from '@deepseek-ai/dsh-web-search-openrouter'

const KEY_ENV = 'DSH_TEST_WEB_SEARCH_OPENROUTER_KEY'

interface Seen { url: string | undefined; authorization: string | undefined; body: unknown }

let server: Server
let base: string
let seen: Seen[]
let reply: (req: IncomingMessage, res: ServerResponse) => void

const completion = (annotations: unknown[]): string => JSON.stringify({ choices: [{ message: { content: '', annotations } }] })
const page = (url: string, title?: string, content?: string): unknown => ({ type: 'url_citation', url_citation: { url, title, content } })

beforeEach(async () => {
  seen = []
  reply = (_req, res) => { res.setHeader('content-type', 'application/json').end(completion([])) }
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({ url: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      reply(req, res)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  vi.stubEnv(KEY_ENV, 'test-key')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => { resolve() }))
})

const provider = (maxResults = 5): OpenRouterSearchProvider =>
  new OpenRouterSearchProvider({ apiKeyEnv: KEY_ENV, model: 'small/model', baseURL: base, maxResults, maxOutputTokens: 16 })

const code = async (work: Promise<unknown>): Promise<string> => {
  const error = await work.then(() => undefined, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(WebError)
  return (error as WebError).code
}

describe('OpenRouterSearchProvider', () => {
  it('sends one chat completion with the web plugin and returns the attached pages', async () => {
    reply = (_req, res) => {
      res.end(completion([
        page('https://a.example/one', 'One', 'First page text'),
        page('https://b.example/two'),
        page('https://a.example/one', 'One again', 'Repeated'),
        { type: 'other' },
        page('', 'No address'),
      ]))
    }
    const result = await provider().search({ query: 'brick texture', maxResults: 3 })
    expect(result).toEqual({
      sources: [
        { url: 'https://a.example/one', title: 'One', summary: 'First page text' },
        { url: 'https://b.example/two' },
      ],
      truncated: false,
    })
    expect(seen).toEqual([{
      url: '/api/v1/chat/completions',
      authorization: 'Bearer test-key',
      body: {
        model: 'small/model',
        max_tokens: 16,
        plugins: [{ id: 'web', max_results: 3 }],
        messages: [{ role: 'user', content: 'brick texture' }],
      },
    }])
  })

  it('asks for its own result count when the request sets none or a larger one', async () => {
    await provider(4).search({ query: 'q' })
    await provider(4).search({ query: 'q', maxResults: 10 })
    expect(seen.map(entry => (entry.body as { plugins: { max_results: number }[] }).plugins[0]?.max_results)).toEqual([4, 4])
  })

  it('reports whether the key variable holds a key, and sends nothing without one', async () => {
    expect(provider().available()).toBe(true)
    await expect(provider().ready()).resolves.toBe(true)
    vi.stubEnv(KEY_ENV, '')
    expect(provider().available()).toBe(false)
    await expect(provider().ready()).resolves.toBe(false)
    expect(await code(provider().search({ query: 'q' }))).toBe('WEB_PROVIDER_CREDENTIAL_MISSING')
    const unset = new OpenRouterSearchProvider({ apiKeyEnv: 'DSH_TEST_WEB_SEARCH_OPENROUTER_UNSET', model: 'm', baseURL: base, maxResults: 5, maxOutputTokens: 16 })
    expect(unset.available()).toBe(false)
    expect(await code(unset.search({ query: 'q' }))).toBe('WEB_PROVIDER_CREDENTIAL_MISSING')
    expect(seen).toEqual([])
  })

  it('reports an HTTP error with the start of its body', async () => {
    reply = (_req, res) => { res.statusCode = 402; res.end('{"error":{"message":"Insufficient credits"}}') }
    await expect(provider().search({ query: 'q' })).rejects.toThrow(/HTTP 402: .*Insufficient credits/)
    expect(await code(provider().search({ query: 'q' }))).toBe('WEB_PROVIDER_ERROR')
  })

  it('reports a body that is not JSON, an error in a 200 body, and a body without a reply', async () => {
    reply = (_req, res) => { res.end('<html>') }
    expect(await code(provider().search({ query: 'q' }))).toBe('WEB_PROVIDER_ERROR')
    reply = (_req, res) => { res.end('{"error":{"message":"model not found"}}') }
    await expect(provider().search({ query: 'q' })).rejects.toThrow('OpenRouter refused the search: model not found')
    reply = (_req, res) => { res.end('{"choices":[]}') }
    expect(await code(provider().search({ query: 'q' }))).toBe('WEB_PROVIDER_ERROR')
  })

  it('reports a cancelled search as aborted and a refused connection as a provider failure', async () => {
    reply = () => { /* never answers */ }
    const controller = new AbortController()
    const pending = provider().search({ query: 'q' }, controller.signal)
    while (seen.length === 0) await new Promise(resolve => setTimeout(resolve, 5))
    controller.abort()
    expect(await code(pending)).toBe('WEB_ABORTED')
    const closed = new OpenRouterSearchProvider({ apiKeyEnv: KEY_ENV, model: 'm', baseURL: 'http://127.0.0.1:1/api/v1', maxResults: 5, maxOutputTokens: 16 })
    expect(await code(closed.search({ query: 'q' }))).toBe('WEB_PROVIDER_ERROR')
  })
})

describe('mapSearchResponse', () => {
  it('rejects a body that is not an object or has no choices, and reads an error without a message', () => {
    expect(() => mapSearchResponse('text')).toThrow('OpenRouter returned an invalid response body')
    expect(() => mapSearchResponse({})).toThrow('OpenRouter returned an invalid response body')
    expect(() => mapSearchResponse({ error: {} })).toThrow('OpenRouter refused the search: no message')
  })

  it('returns no sources when the reply carries no pages', () => {
    expect(mapSearchResponse({ choices: [{ message: { content: 'text' } }] })).toEqual({ sources: [], truncated: false })
  })
})

describe('web-search-openrouter plugin registration', () => {
  it('registers the provider into ctx.web and removes it with its fiber', async () => {
    reply = (_req, res) => { res.end(completion([page('https://a.example/one', 'One')])) }
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: OPENROUTER_SEARCH_PROVIDER_ID })
    const fiber = await ctx.plugin(searchPlugin, { apiKeyEnv: KEY_ENV, model: 'small/model', baseURL: `${base}/` })
    await expect(ctx.web.searchReady('openrouter')).resolves.toBe(true)
    await expect(ctx.web.search({ query: 'q', maxResults: 5 })).resolves.toEqual({
      sources: [{ url: 'https://a.example/one', title: 'One' }],
      truncated: false,
    })
    expect(seen[0]?.url).toBe('/api/v1/chat/completions')
    await fiber.dispose()
    expect(await code(ctx.web.search({ query: 'q' }))).toBe('WEB_PROVIDER_CONFIGURED_MISSING')
  })

  it('rejects empty names and counts outside their range at load', async () => {
    const load = async (config: Partial<searchPlugin.Config>): Promise<unknown> => {
      const ctx = new Context()
      await ctx.plugin(WebRuntime, {})
      return await ctx.plugin(searchPlugin, { apiKeyEnv: KEY_ENV, model: 'm', ...config })
    }
    await expect(load({ model: ' ' })).rejects.toThrow('model must not be empty')
    await expect(load({ apiKeyEnv: '' })).rejects.toThrow('apiKeyEnv must not be empty')
    await expect(load({ maxResults: 11 })).rejects.toThrow('maxResults must be an integer from 1 through 10')
    await expect(load({ maxResults: 1.5 })).rejects.toThrow('maxResults must be an integer from 1 through 10')
    await expect(load({ maxOutputTokens: 0 })).rejects.toThrow('maxOutputTokens must be an integer from 1 through')
  })
})
