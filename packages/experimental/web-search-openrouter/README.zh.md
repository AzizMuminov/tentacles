---
description: "ctx.web 的 OpenRouter 搜索提供方：部署方如何凭 OpenRouter API 密钥通过 OpenRouter 的 web 插件挂载 web 搜索，以及一次搜索发送什么、返回什么。"
kind: "package-reference"
---

# @deepseek-ai/dsh-web-search-openrouter

[English](README.md) | 中文

## 概述

有了 `dsh-web-search-openrouter`，harness 可以凭 OpenRouter API 密钥，通过 OpenRouter 的 `web` 插件搜索 web。当部署通过 OpenRouter 访问模型、且没有 DeepSeek 搜索凭据时选择它。一次搜索是发给所配置模型的一次 chat-completions 请求：OpenRouter 附在回复上的页面成为来源，回复文本被丢弃。OpenRouter 对每次搜索收费。本包是实验性的，没有随附 profile 挂载它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已加载 web 服务的组合中挂载本提供方；它以 `openrouter` 搜索提供方身份注册，标题为 `OpenRouter web search`。配置了 `searchProvider: openrouter` 时，或它是唯一可用的搜索提供方时，`ctx.web.search()` 运行它（[提供方选择](../../web/web/README.zh.md#provider-selection)）。[基础组合](../../bundle/base/cordis.patch.yml)挂载两个 DeepSeek 搜索提供方，因此基于它构建的 profile 要固定 `searchProvider: openrouter`。

### 何时选择

当部署通过 OpenRouter 访问模型，持有 OpenRouter API 密钥，却没有随附 DeepSeek 搜索提供方所需的凭据时，选择此后端。一次搜索是一次 chat-completions 请求：OpenRouter 执行搜索，把页面交给所配置的模型，并返回该模型的回复和附带的页面；提供方保留页面，丢弃回复。每次搜索的延迟相当于一次模型请求。OpenRouter 对其 `web` 插件的每次搜索收费，也对承载请求的模型的 token 收费，因此应配置小模型，并把 `maxOutputTokens` 保持在较低值。持有 DeepSeek 凭据时，[`dsh-web-search-deepseek`](../../web/web-search-deepseek/README.zh.md) 是随附的搜索提供方。

### 最小配置

加载 web 服务和本提供方，并固定本提供方。配置保存的是环境变量的名称，从不保存密钥；提供方在每次搜索时从 Host 进程环境读取该变量。

```yaml
- name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: openrouter
- name: '@deepseek-ai/dsh-web-search-openrouter'
  config:
    apiKeyEnv: OPENROUTER_API_KEY
    model: qwen/qwen4-35b-a3b
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `apiKeyEnv` | 必填 | 保存 OpenRouter API 密钥的环境变量名称 |
| `model` | 必填 | 承载每次搜索请求的 OpenRouter 模型 id。它的回复被丢弃，因此小模型即可 |
| `baseURL` | `https://openrouter.ai/api/v1` | OpenRouter API 基址；去掉末尾斜杠后追加 `/chat/completions` |
| `maxResults` | `5` | 每次搜索请求的页面数，1 到 10 的整数。搜索请求中更小的 `maxResults` 优先 |
| `maxOutputTokens` | `16` | 承载请求的模型每次搜索可写出的 token 上限，正整数 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-openrouter)列出每个接受的字段。`apiKeyEnv`、`model` 或 `baseURL` 为空白时，加载以 `web-search-openrouter: <field> must not be empty` 失败；数量超出范围时，加载以 `web-search-openrouter: <field> must be an integer from 1 through <max>` 失败。profile 通过其补丁层添加这两行，形式见[添加其他提供方](../../web/web/README.zh.md#adding-a-provider)。

### 搜索返回什么

`sources[]` 为每个不同的页面 URL 保存一个条目，顺序与 OpenRouter 附加页面的顺序一致：`url`，OpenRouter 给出非空标题时的 `title`，以及取自 OpenRouter 以 `url_citation.content` 附加的页面摘录的 `summary`。`content` 始终省略，因为承载请求的模型的回复不作为答案使用；`snippet` 和 `publishedAt` 从不设置。提供方报告 `truncated: false`；OpenRouter 附加的页面多于请求数量时，web 服务把 `sources[]` 截断到请求的 `maxResults` 并设置 `truncated`。没有页面注解的回复是一次没有来源的成功搜索。

### 失败与恢复

每个失败都是 `WebError`，`dsh-tool-web` 把它作为错误工具结果返回给模型。

| 情形 | 错误码与消息 |
|---|---|
| 配置了 `searchProvider: openrouter` 而密钥变量为空 | `WEB_PROVIDER_CONFIGURED_UNAVAILABLE`，由 web 服务抛出：`configured web provider "openrouter" is registered but unavailable` |
| 调用方取消搜索 | `WEB_ABORTED`：`OpenRouter search aborted` |
| 请求在完整响应到达前失败 | `WEB_PROVIDER_ERROR`：`The OpenRouter search request failed before a complete response arrived` |
| OpenRouter 以 200 到 299 之外的状态码应答 | `WEB_PROVIDER_ERROR`：`OpenRouter answered the search with HTTP <status>:` 后接响应体的前 300 个字符 |
| 响应体不是 JSON，或不含回复消息 | `WEB_PROVIDER_ERROR`：`OpenRouter returned an invalid response body` |
| 响应体带有 `error` 对象 | `WEB_PROVIDER_ERROR`：`OpenRouter refused the search:` 后接其消息的前 300 个字符 |

密钥变量为空时提供方不可用，因此提供方选择会略过它。提供方被固定时，搜索按第一行所述失败；没有固定时，由另一个可用的提供方运行，或者选择以 `WEB_PROVIDER_UNAVAILABLE` 失败。两种情况下 `web_search` 都继续提供，因为 web 服务只在选中某个提供方之后才向它询问就绪状态。提供方自身的 `WEB_PROVIDER_CREDENTIAL_MISSING` 消息会指明变量名，但只在 `search()` 没有密钥就运行时抛出：变量在选择与请求之间被清空，或调用方直接调用提供方对象。HTTP 402 是密钥的限额或账户的余额不足以支付请求时 OpenRouter 的拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释一次搜索如何对应一次 OpenRouter 请求；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

本包是 web 能力 seam 的 Service Provider：它通过 `ctx.web.registerSearchProvider()` 注册一个 `WebSearchProvider`，不拥有任何服务、工具或提示词文本。OpenRouter 只把搜索作为 chat-completions 请求的插件提供，因此提供方把查询作为唯一一条用户消息发给所配置的模型，并从回复的注解中读取页面。回复文本由模型写成，因此提供方丢弃它。

### 请求流程

1. `apply()` 拒绝空白字符串和超出范围的数量，去掉 `baseURL` 末尾的斜杠，并注册提供方；注册随插件的 fiber 一起移除。
2. `search()` 从 `process.env` 读取密钥，取配置值与请求值中较小的 `maxResults`，并发送 `POST <baseURL>/chat/completions`，带有 `model`、`max_tokens`、`plugins: [{ id: 'web', max_results }]` 和一条保存查询的用户消息。请求头为 `authorization: Bearer <key>` 和 `content-type: application/json`，调用方的 `AbortSignal` 可取消请求。
3. `mapSearchResponse()` 校验不受信任的 JSON，把 `error` 对象报告为失败，并把 `choices[0].message` 的每个 `url_citation` 注解映射为一个来源。它跳过没有 URL 的注解和已经返回过的 URL。

### 可用性与就绪状态

`available()` 和 `ready()` 回答的都是 `apiKeyEnv` 指名的变量是否非空。两者都不发起网络调用，答案对每条模型路由都相同。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：配置、提供方类、响应映射、注册 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当本包的说明不够用时阅读以下页面。它们从共享词汇逐步进入服务、面向模型的工具与相邻的提供方。

- [web 子系统](../../../docs/subsystems/web.zh.md)——搜索请求与结果词汇，以及错误码。
- [web 包映射](../../web/README.zh.md)——web 包家族与各角色。
- [dsh-web](../../web/web/README.zh.md)——本提供方注册进入的 web 服务，包含提供方选择与就绪状态。
- [dsh-tool-web](../../web/tool-web/README.zh.md)——渲染本提供方来源的面向模型 `web_search` 工具。
- [dsh-web-search-deepseek](../../web/web-search-deepseek/README.zh.md)——DeepSeek 搜索提供方，适用于持有 DeepSeek 凭据的部署。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-web-search-openrouter)——每个接受的配置字段及其源声明。
- [实验包状态](../README.zh.md#status)——实验组承诺什么、不承诺什么。

-----

<a id="model-experience"></a>
## 模型体验

### 辅助 OpenRouter 搜索请求

#### 模型看到的内容

所配置的 `model` 收到搜索查询作为它唯一的用户消息，OpenRouter 的 `web` 插件设为 `max_results` 个页面，`max_tokens` 设为 `maxOutputTokens`；请求不带系统提示词，也不带工具定义。这个请求不属于对话模型的上下文，它的回复文本被丢弃。

#### Token 影响

每次搜索是一次独立的 OpenRouter 请求：输入是查询，以及 OpenRouter 的插件为承载请求的模型添加的搜索结果；输出最多 `maxOutputTokens` 个 token。OpenRouter 还对插件的搜索本身收费。

#### KV Cache 影响

独立于对话请求缓存。辅助请求没有固定前缀，因此查询一变，从第一个 token 起就无法复用。

### 间接的对话工具结果

#### 模型看到的内容

通过 `dsh-tool-web`，对话模型为每个不同的页面看到一个条目：它的 URL、标题或主机名，以及 OpenRouter 附加的摘录，工具会把摘录缩短到自己的摘要上限。失败作为错误工具结果到达模型，带有本提供方的某条消息，例如 `OpenRouter answered the search with HTTP 402:` 后接 OpenRouter 响应体的开头。注册不改变任何工具 schema 和提示词文本，密钥变量为空时 `web_search` 仍继续提供。

#### Token 影响

注册不产生对话 token。结果 token 随页面数量增长，最多 `maxResults` 个页面，也随 `dsh-tool-web` 限定的摘录长度增长。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明提供方在哪些情况下昂贵或不完整。它们是当前包约束。

- **每次搜索消耗一次模型请求和一次插件收费**——OpenRouter 对 `web` 插件的搜索和承载请求的模型的 token 计费，提供方不缓存任何结果。
- **密钥只来自进程环境**——提供方不读取 `ctx.credentials`，因此找不到由凭据服务保存的密钥。
- **缺失的密钥由 web 服务报告**——模型读到 `configured web provider "openrouter" is registered but unavailable`，其中不指明变量名，而且 `web_search` 对每个请求都继续提供。
- **可用性只检查密钥是否存在，不检查是否有效**——错误的密钥或用尽的余额都视为可用，每次调用以 OpenRouter 的 HTTP 状态码失败。
- **辅助请求不记入日志**——没有会话事件记录发给 OpenRouter 的请求，这与 `dsh-web-search-deepseek` 的 `web/deepseek-search-llm-request` 事件不同；Session 只保存工具调用及其结果。
- **来源取决于 OpenRouter 的注解**——不附加 `url_citation` 注解的模型路由产生空结果，无法与没有命中的搜索区分，而且没有来源带有 `snippet` 或 `publishedAt`。
- **每次搜索最多 10 个页面**——大于 10 的 `maxResults` 在加载时被拒绝。
- **没有测试在组合中启动本提供方**——覆盖范围是使用 `fetch` 桩的单元测试；没有测试通过 Loader 把本提供方与 `dsh-tool-web` 一起加载，也没有真实 API 测试调用 OpenRouter。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：尚未决定的开放方向。它明确不具权威性——已交付的行为与限制以上文和包代码为准。

开放方向：通过 `ctx.credentials` 读取密钥；为辅助请求增加仅用于日志的会话事件；以及使用 OpenRouter 端点桩、通过 Loader 启动的组合测试。

</details>
