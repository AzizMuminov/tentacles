---
description: "The OpenRouter-backed search provider for ctx.web: how a deployment mounts web search through OpenRouter's web plugin with an OpenRouter API key, and what one search sends and returns."
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-openrouter

English | [中文](README.zh.md)

## Summary

With `dsh-web-search-openrouter`, the harness searches the web through OpenRouter's `web` plugin with an OpenRouter API key. Choose it when a deployment reaches its models through OpenRouter and holds no DeepSeek search credential. One search is one chat-completions request to a configured model: the pages OpenRouter attaches to the reply become the sources, and the reply text is discarded. OpenRouter charges for every search. The package is experimental, and no shipped profile mounts it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider in a composition that already loads the web service; it registers as the `openrouter` search provider with the title `OpenRouter web search`. `ctx.web.search()` runs it when `searchProvider: openrouter` is configured, or when it is the only usable search provider ([provider selection](../../web/web/README.md#provider-selection)). The [base composition](../../bundle/base/cordis.patch.yml) mounts two DeepSeek search providers, so a profile built on it pins `searchProvider: openrouter`.

### When to choose it

Choose this backend when a deployment reaches its models through OpenRouter and holds an OpenRouter API key but no credential for the shipped DeepSeek search providers. One search is one chat-completions request: OpenRouter runs the search, gives the pages to the configured model, and returns that model's reply with the pages attached; the provider keeps the pages and discards the reply. Expect one model request's latency per search. OpenRouter charges for each search of its `web` plugin and for the carrying model's tokens, so configure a small model and keep `maxOutputTokens` low. With a DeepSeek credential, [`dsh-web-search-deepseek`](../../web/web-search-deepseek/README.md) is the shipped search provider.

### Minimal configuration

Load the web service and the provider, and pin the provider. The configuration holds the name of an environment variable, never the key; the provider reads that variable from the Host process environment at each search.

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: openrouter
- name: '@deepseek-ai/dsh-web-search-openrouter'
  config:
    apiKeyEnv: OPENROUTER_API_KEY
    model: qwen/qwen4-35b-a3b
```

| Field | Default | Meaning |
|---|---|---|
| `apiKeyEnv` | required | Name of the environment variable that holds the OpenRouter API key |
| `model` | required | OpenRouter model id that carries each search request. Its reply is discarded, so a small model serves |
| `baseURL` | `https://openrouter.ai/api/v1` | OpenRouter API base; trailing slashes are removed and `/chat/completions` is appended |
| `maxResults` | `5` | Pages requested per search, an integer from 1 through 10. A smaller `maxResults` on the search request wins |
| `maxOutputTokens` | `16` | Positive-integer bound on the tokens the carrying model may write per search |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-openrouter) lists every accepted field. Load fails with `web-search-openrouter: <field> must not be empty` for a blank `apiKeyEnv`, `model`, or `baseURL`, and with `web-search-openrouter: <field> must be an integer from 1 through <max>` for a count outside its range. A profile adds the two rows through its patch layer, in the form [Add another provider](../../web/web/README.md#adding-a-provider) shows.

### What a search returns

`sources[]` holds one entry per distinct page URL, in the order OpenRouter attached the pages: `url`, `title` when OpenRouter gave a non-empty one, and `summary` from the page excerpt OpenRouter attached as `url_citation.content`. `content` is always omitted, because the carrying model's reply is not used as an answer, and `snippet` and `publishedAt` are never set. The provider reports `truncated: false`; the web service cuts `sources[]` to the request's `maxResults` and sets `truncated` when OpenRouter attaches more pages than asked. A reply without page annotations is a successful search with no sources.

### Failures and recovery

Every failure is a `WebError`, which `dsh-tool-web` returns to the model as an error tool result.

| Situation | Code and message |
|---|---|
| `searchProvider: openrouter` is configured and the key variable is empty | `WEB_PROVIDER_CONFIGURED_UNAVAILABLE`, raised by the web service: `configured web provider "openrouter" is registered but unavailable` |
| The caller cancels the search | `WEB_ABORTED`: `OpenRouter search aborted` |
| The request fails before a complete response arrives | `WEB_PROVIDER_ERROR`: `The OpenRouter search request failed before a complete response arrived` |
| OpenRouter answers with a status outside 200 through 299 | `WEB_PROVIDER_ERROR`: `OpenRouter answered the search with HTTP <status>:` followed by the first 300 characters of the body |
| The body is not JSON or holds no reply message | `WEB_PROVIDER_ERROR`: `OpenRouter returned an invalid response body` |
| The body carries an `error` object | `WEB_PROVIDER_ERROR`: `OpenRouter refused the search:` followed by the first 300 characters of its message |

An empty key variable makes the provider unavailable, so provider selection leaves it out. With the provider pinned, the search fails as the first row states; without a pin, another usable provider runs or selection fails with `WEB_PROVIDER_UNAVAILABLE`. `web_search` stays offered in both cases, because the web service asks a provider about readiness only after it has selected that provider. The provider's own `WEB_PROVIDER_CREDENTIAL_MISSING` message, which names the variable, is raised only when `search()` runs without a key: when the variable is emptied between selection and the request, or when a caller invokes the provider object directly. An HTTP 402 is OpenRouter's refusal when the key's limit or the account's credit does not cover the request.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how one search maps to one OpenRouter request; observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The package is a Service Provider of the web capability seam: it registers one `WebSearchProvider` through `ctx.web.registerSearchProvider()` and owns no service, tool, or prompt text. OpenRouter offers search only as a plugin of a chat-completions request, so the provider sends the query as the single user message of a request to the configured model and reads the pages from the annotations of the reply. The reply text is written by a model, so the provider discards it.

### Request flow

1. `apply()` rejects blank strings and counts outside their range, removes trailing slashes from `baseURL`, and registers the provider; the registration is removed with the plugin's fiber.
2. `search()` reads the key from `process.env`, takes the smaller of the configured and the requested `maxResults`, and sends `POST <baseURL>/chat/completions` with `model`, `max_tokens`, `plugins: [{ id: 'web', max_results }]`, and one user message that holds the query. The headers are `authorization: Bearer <key>` and `content-type: application/json`, and the caller's `AbortSignal` cancels the request.
3. `mapSearchResponse()` validates the untrusted JSON, reports an `error` object as a failure, and maps each `url_citation` annotation of `choices[0].message` to one source. It skips an annotation without a URL and a URL it has already returned.

### Availability and readiness

`available()` and `ready()` both answer whether the variable named by `apiKeyEnv` is non-empty. Neither makes a network call, and the answer is the same for every model route.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config, provider class, response mapping, registration |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this package's description is not enough. They move from the shared vocabulary to the service, the model-facing tool, and the neighbouring provider.

- [Web subsystem](../../../docs/subsystems/web.md) — the search request and result vocabulary and the error codes.
- [Web package map](../../web/README.md) — the web package family and each role.
- [dsh-web](../../web/web/README.md) — the web service this provider registers into, with provider selection and readiness.
- [dsh-tool-web](../../web/tool-web/README.md) — the model-facing `web_search` tool that renders this provider's sources.
- [dsh-web-search-deepseek](../../web/web-search-deepseek/README.md) — the DeepSeek search provider, for deployments with a DeepSeek credential.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-web-search-openrouter) — every accepted config field and its source declaration.
- [Experimental package status](../README.md#status) — what the experimental group does and does not promise.

-----

<a id="model-experience"></a>
## Model Experience

### Auxiliary OpenRouter search request

#### What the model sees

The configured `model` receives the search query as its only user message, with OpenRouter's `web` plugin set to `max_results` pages and `max_tokens` set to `maxOutputTokens`; the request carries no system prompt and no tool definition. This request is not part of the conversation model's context, and its reply text is discarded.

#### Token effect

Each search is one separate OpenRouter request: its input is the query and the search results OpenRouter's plugin adds for the carrying model, and its output is at most `maxOutputTokens` tokens. OpenRouter also charges for the plugin's search itself.

#### KV Cache effect

Independent of the conversation request cache. The auxiliary request has no fixed prefix, so a changed query prevents reuse from its first token.

### Conversation tool result, indirectly

#### What the model sees

Through `dsh-tool-web`, the conversation model sees one entry per distinct page: its URL, its title or host name, and the excerpt OpenRouter attached, which the tool shortens to its summary cap. A failure reaches the model as an error tool result with one of this provider's messages, for example `OpenRouter answered the search with HTTP 402:` followed by the start of OpenRouter's body. Registration changes no tool schema and no prompt text, and `web_search` stays offered while the key variable is empty.

#### Token effect

Zero conversation tokens from registration. Result tokens grow with the number of pages, at most `maxResults`, and with the excerpt length that `dsh-tool-web` bounds.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the provider is expensive or incomplete. They are current package constraints.

- **Every search costs a model request and a plugin charge** — OpenRouter bills the `web` plugin's search and the carrying model's tokens, and the provider caches no result.
- **The key comes from the process environment only** — the provider does not read `ctx.credentials`, so a key held by the credential service is not found.
- **A missing key is reported by the web service** — the model reads `configured web provider "openrouter" is registered but unavailable`, which does not name the variable, and `web_search` stays offered for every request.
- **Availability checks presence, not validity** — a wrong key or an exhausted credit counts as available, and each call fails with OpenRouter's HTTP status.
- **The auxiliary request is not logged** — no session event records the request sent to OpenRouter, unlike the `web/deepseek-search-llm-request` event of `dsh-web-search-deepseek`; the Session holds only the tool call and its result.
- **Sources depend on OpenRouter's annotations** — a model route that attaches no `url_citation` annotation yields an empty result that cannot be told from a search without hits, and no source carries `snippet` or `publishedAt`.
- **At most 10 pages per search** — a `maxResults` above 10 is rejected at load.
- **No test boots the provider in a composition** — coverage is the unit suite with a stubbed `fetch`; no test loads the provider through the Loader beside `dsh-tool-web`, and no real-API test calls OpenRouter.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions that are not decided. It is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the package code.

Open directions: reading the key through `ctx.credentials`; a log-only session event for the auxiliary request; and a Loader-booted composition test with a stubbed OpenRouter endpoint.

</details>
