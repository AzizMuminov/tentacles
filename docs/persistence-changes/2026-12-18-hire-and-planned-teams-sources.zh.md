---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-18-hire-and-planned-teams-sources

[English](2026-12-18-hire-and-planned-teams-sources.md) | 中文

## 概述

新增 hire-load、hire-end 和 planned-teams 三种消息 source，用于 hire 与 planned-teams 工具追加到 Agent 上下文中的通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-18-hire-and-planned-teams-sources
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "0be1abd340c2d8f5f47bdd76156f1050566c0af48140490774104d8b84c4f7e0"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "7d43c627a51d51b61591bedcda1a7dbd723213d30a6314f74b28221e5f1e6b9c"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "48e441a708894e459969f6de297e927df75bf1789b77e668cc88d3982c98ca41"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "f79223ae599e1281d4b5730b812d8250f82f300e477eb160baa9bf036f4dbde4"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录仍然有效。消息 source 是开放映射；不认识这些 kind 的读取方按角色和内容处理该消息，不需要读取其元数据。每个 source 只带 kind 和 notice 上下文形式。写入方只为这些实验性工具追加的通知写出它们，不改变任何已有记录的含义。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/tool-planned-teams packages/experimental/tool-hire packages/experimental/browser-use-chrome-devtools-mcp packages/core/tools/tests/gen-tool-catalog.spec.ts：203 个测试通过；pnpm run build：11 个检查通过。

<a id="dev-note"></a>
## 开发备注

无。
