---
kind: upgrade-guide
description: "Subagents nest ten levels deep and thirty-two can be live in one tree by default."
---

# Subagent depth and capacity defaults

English | [中文](guide.zh.md)

## Change

The default `maxDepth` of the Host `subagent` settings section rises from 1 to 10, and the default `maxActiveSubagents` rises from 8 to 32. A delegation tool that omits its own `maxDepth` reads the setting, so a child can now delegate further, down to ten levels. Up to 32 children can be live in one subagent tree, which can raise the number of concurrent model requests and their cost. The delegation instructions state the new limit, and `list_agents` reports `limit=32`.

A saved user value, a `config` value on the `@deepseek-ai/dsh-subagent` entry, and a tool's explicit `maxDepth` still take precedence over these defaults.

## Migration

1. To keep the previous limits, open the limits section of the **Plugins → Subagent** page and set the depth to `1` and the live limit to `8`.
2. In a profile without that page, find the `@deepseek-ai/dsh-subagent` entry in your `cordis.yml` or profile patch and set `maxDepth: 1` and `maxActiveSubagents: 8` in its `config`.
3. Start a new Session and call `list_agents`. Confirm that its first line reports `limit=8`, and that a child started by `subagent` receives the notice that its delegation depth has no remaining levels.
