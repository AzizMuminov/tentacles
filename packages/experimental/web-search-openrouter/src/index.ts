/**
 * OpenRouter `WebSearchProvider` plugin. One search is one chat-completions request that carries
 * OpenRouter's `web` plugin; the pages OpenRouter attaches to the reply are the search result, and the
 * reply text is discarded. It contributes to the `ctx.web` registry without owning the service.
 *
 * @module @deepseek-ai/dsh-web-search-openrouter
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

/** Stable id this provider registers under in the search registry. */
export const OPENROUTER_SEARCH_PROVIDER_ID = 'openrouter'

/** OpenRouter API base; `/chat/completions` is appended. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

/** Most pages one OpenRouter search returns at its base price. */
export const OPENROUTER_MAX_RESULTS = 10

/** Characters of an error response body repeated in a failure message. */
const ERROR_DETAIL_MAX_CHARS = 300

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-openrouter'

/** The web seam this provider registers into. */
export const inject = ['web']

/** Plugin config: the credential, the model that carries the search request, and the request bounds. */
export interface Config {
  /** Name of the environment variable that holds the OpenRouter API key. */
  apiKeyEnv: string
  /** OpenRouter model id that carries each search request. Its reply is discarded, so a small model serves. */
  model: string
  /** OpenRouter API base. */
  baseURL?: string
  /** Pages requested per search, from 1 through 10; a smaller request bound wins. */
  maxResults?: number
  /** Output tokens the carrying model may write per search. */
  maxOutputTokens?: number
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().required(),
  model: z.string().required(),
  baseURL: z.string().default(OPENROUTER_BASE_URL),
  // OpenRouter's own default result count.
  maxResults: z.number().default(5),
  maxOutputTokens: z.number().default(16),
})

/** Settings snapshotted for every search of one provider. */
export interface OpenRouterSearchOptions {
  /** Name of the environment variable that holds the API key; read at each search. */
  readonly apiKeyEnv: string
  /** Model that carries the search request. */
  readonly model: string
  /** API base without a trailing slash. */
  readonly baseURL: string
  /** Pages requested per search. */
  readonly maxResults: number
  /** Output tokens the carrying model may write. */
  readonly maxOutputTokens: number
}

/** Whether `value` is a non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Project the pages attached to an OpenRouter chat completion into search sources.
 * @param response - untrusted JSON from the chat-completions endpoint.
 * @returns one source per distinct page URL, in the order OpenRouter attached them.
 * @throws {@link WebError} `WEB_PROVIDER_ERROR` when the response reports an error or carries no reply message.
 */
export function mapSearchResponse(response: unknown): WebSearchResult {
  if (!isRecord(response)) throw new WebError('OpenRouter returned an invalid response body', 'WEB_PROVIDER_ERROR')
  if (isRecord(response.error)) {
    const message = typeof response.error.message === 'string' ? response.error.message : 'no message'
    throw new WebError(`OpenRouter refused the search: ${message.slice(0, ERROR_DETAIL_MAX_CHARS)}`, 'WEB_PROVIDER_ERROR')
  }
  const choice: unknown = Array.isArray(response.choices) ? response.choices[0] : undefined
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new WebError('OpenRouter returned an invalid response body', 'WEB_PROVIDER_ERROR')
  }
  const annotations: unknown[] = Array.isArray(choice.message.annotations) ? choice.message.annotations : []
  const seen = new Set<string>()
  const sources: WebSearchSource[] = []
  for (const annotation of annotations) {
    if (!isRecord(annotation) || !isRecord(annotation.url_citation)) continue
    const { url, title, content } = annotation.url_citation
    if (typeof url !== 'string' || url.length === 0 || seen.has(url)) continue
    seen.add(url)
    sources.push({
      url,
      ...typeof title === 'string' && title.length > 0 ? { title } : {},
      ...typeof content === 'string' && content.length > 0 ? { summary: content } : {},
    })
  }
  return { sources, truncated: false }
}

/** Search provider that asks OpenRouter's `web` plugin for pages. Every search is charged by OpenRouter. */
export class OpenRouterSearchProvider implements WebSearchProvider {
  readonly id = OPENROUTER_SEARCH_PROVIDER_ID
  readonly title = 'OpenRouter web search'

  /**
   * @param options - the credential variable, carrying model, endpoint, and request bounds of every search.
   */
  constructor(private readonly options: OpenRouterSearchOptions) {}

  /** @returns whether the configured environment variable holds a key. */
  available(): boolean {
    return (process.env[this.options.apiKeyEnv] ?? '').length > 0
  }

  /** @returns whether a search has a key to send; the same for every model route. */
  ready(): Promise<boolean> {
    return Promise.resolve(this.available())
  }

  /**
   * Run one search.
   * @param request - the query and the optional result bound.
   * @param signal - cancels the request.
   * @returns the pages OpenRouter found, each with its title and excerpt when OpenRouter gave them.
   * @throws {@link WebError} `WEB_PROVIDER_CREDENTIAL_MISSING` without a key, `WEB_ABORTED` on cancellation,
   *   and `WEB_PROVIDER_ERROR` when the request fails or the response is not a usable completion.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const { apiKeyEnv, model, baseURL, maxOutputTokens } = this.options
    const key = process.env[apiKeyEnv] ?? ''
    if (key.length === 0) {
      throw new WebError(
        `Web search needs an OpenRouter API key in the environment variable ${apiKeyEnv}, which is empty.`,
        'WEB_PROVIDER_CREDENTIAL_MISSING',
      )
    }
    const maxResults = Math.min(this.options.maxResults, request.maxResults ?? this.options.maxResults)
    let status: number
    let text: string
    try {
      const response = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          max_tokens: maxOutputTokens,
          plugins: [{ id: 'web', max_results: maxResults }],
          messages: [{ role: 'user', content: request.query }],
        }),
        ...signal === undefined ? {} : { signal },
      })
      status = response.status
      text = await response.text()
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw new WebError('OpenRouter search aborted', 'WEB_ABORTED', { cause })
      throw new WebError('The OpenRouter search request failed before a complete response arrived', 'WEB_PROVIDER_ERROR', { cause })
    }
    if (status < 200 || status > 299) {
      throw new WebError(
        `OpenRouter answered the search with HTTP ${status}: ${text.slice(0, ERROR_DETAIL_MAX_CHARS)}`,
        'WEB_PROVIDER_ERROR',
      )
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch (cause: unknown) {
      throw new WebError('OpenRouter returned an invalid response body', 'WEB_PROVIDER_ERROR', { cause })
    }
    return mapSearchResponse(json)
  }
}

/** A count must be a positive integer no greater than `max`. */
function assertCount(field: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`web-search-openrouter: ${field} must be an integer from 1 through ${max}`)
  }
}

/**
 * Register the OpenRouter search provider with `ctx.web`.
 * @param ctx - context that owns the registration.
 * @param config - credential variable, carrying model, endpoint, and request bounds.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as Required<Config>
  for (const field of ['apiKeyEnv', 'model', 'baseURL'] as const) {
    if (resolved[field].trim().length === 0) throw new Error(`web-search-openrouter: ${field} must not be empty`)
  }
  assertCount('maxResults', resolved.maxResults, OPENROUTER_MAX_RESULTS)
  assertCount('maxOutputTokens', resolved.maxOutputTokens, Number.MAX_SAFE_INTEGER)
  ctx.web.registerSearchProvider(new OpenRouterSearchProvider({
    apiKeyEnv: resolved.apiKeyEnv,
    model: resolved.model,
    baseURL: resolved.baseURL.replace(/\/+$/, ''),
    maxResults: resolved.maxResults,
    maxOutputTokens: resolved.maxOutputTokens,
  }))
}
