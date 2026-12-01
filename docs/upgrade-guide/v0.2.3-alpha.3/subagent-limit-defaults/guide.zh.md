---
kind: upgrade-guide
description: "子代理默认可嵌套十层，每棵树默认可同时驻留三十二个子代理。"
---

# 子代理深度与容量默认值

[English](guide.md) | 中文

## 变更

Host `subagent` 设置分节的 `maxDepth` 默认值从 1 增至 10，`maxActiveSubagents` 默认值从 8 增至 32。未自行配置 `maxDepth` 的委派工具读取该设置，因此子代理现在可以继续委派，最多十层。一棵 subagent 树中最多可同时驻留 32 个子代理，并发的模型请求数及其费用可能随之增加。委派说明给出新的上限，`list_agents` 报告 `limit=32`。

已保存的用户值、`@deepseek-ai/dsh-subagent` 条目上的 `config` 值以及工具显式指定的 `maxDepth` 仍然优先于这些默认值。

## 迁移

1. 如需沿用原先的上限，打开**插件 → 子智能体**页面的限制部分，把深度设为 `1`，把驻留上限设为 `8`。
2. 在没有该页面的配置中，在 `cordis.yml` 或配置补丁里找到 `@deepseek-ai/dsh-subagent` 条目，在其 `config` 下设置 `maxDepth: 1` 和 `maxActiveSubagents: 8`。
3. 新建一个 Session 并调用 `list_agents`。确认其第一行报告 `limit=8`，并确认由 `subagent` 启动的子代理收到委派深度已无剩余层级的提示。
