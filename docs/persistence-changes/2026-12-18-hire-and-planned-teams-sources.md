---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-18-hire-and-planned-teams-sources

English | [中文](2026-12-18-hire-and-planned-teams-sources.zh.md)

## Summary

Adds the hire-load, hire-end and planned-teams message source kinds for notices the hire and planned-teams tools append to an agent's context.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Existing records remain valid. Message sources are an open map; readers that do not know these kinds treat the message by role and content and do not need its metadata. Each source carries only its kind and the notice context form. Writers emit them only for notices these experimental tools append, and no existing record changes meaning.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/tool-planned-teams packages/experimental/tool-hire packages/experimental/browser-use-chrome-devtools-mcp packages/core/tools/tests/gen-tool-catalog.spec.ts: 203 tests passed; pnpm run build: 11 gates passed.

<a id="dev-note"></a>
## Dev Note

None.
