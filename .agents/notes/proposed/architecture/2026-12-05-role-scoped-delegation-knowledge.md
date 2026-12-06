# Agent Note: Delegation knowledge follows the agent's role

Status: proposed

English | [中文](2026-12-05-role-scoped-delegation-knowledge.zh.md)

## Problem

The base bundle mounts `tool-subagent` (as `subagent` and `subagent_fork`), `tool-subagent-control`, and `tool-workflow` once for the Host, so every agent in a tree receives the delegation tools and their guidance, including agents that never delegate. Among the recorded prompts under `snapshots/`, 19 of 19 child system prompts and 112 of 120 root system prompts carry the delegation guidance.

In `snapshots/session/subagent-agent-preset`, a child at its depth cap receives seven delegation and agent-control tools (`subagent`, `subagent_fork`, `reviewer_delegate`, `workflow`, `list_agents`, `wait_agent`, `send_message`) that take 44% of the characters of its tool definitions, and two guidance paragraphs that take 28% of its system prompt. In `snapshots/sdk/subagent-spawn-in-process`, a child whose whole task is to reply with one sentence first receives an identity and messaging statement, a notice not to call `subagent`, and a three-skill catalog.

The guidance tells every agent to start independent delegations together, and its slot-limit sentence puts a `volatile` setting into every system prompt that carries it.

## Proposal

Whether an agent starts and coordinates children is part of its role and is fixed when the agent is created. An agent whose role does not delegate receives no delegation tool, no delegation guidance, and no depth notice. Every child keeps what it needs to report to its creator, because [creators wait for reporting children](../../implemented/architecture/2026-11-29-creators-wait-for-reporting-children.md).

The runtime already has the mechanisms. Agent presets give agents different plugin lists, and the Web `minimal` preset mounts no delegation tool. `ctx.tools.restrict()` removes a tool together with its `guidance`, but not the depth notice, the messaging lines of the identity statement, or the skill catalog ([limitation](../../../../packages/core/tools/README.md#known-limitations-and-deferred-work)). The base bundle uses neither for delegation, and a child joins its creator's preset unless the delegation tool sets `agentPreset` or lists `allowedAgentPresets`.

Open questions: which roles delegate; whether the creator, the configuration, or the depth selects a child's role; and whether `send_message` and `list_agents` belong to reporting or to coordination.

## Evidence

- **Cost is not the reason.** DeepSeek caches request prefixes automatically and bills cached input at $0.003 to $0.006 per million tokens against $0.15 to $0.30 uncached for `deepseek-flash`, with a 1M-token context ([caching](https://api-docs.deepseek.com/guides/kv_cache), [pricing](https://api-docs.deepseek.com/quick_start/pricing), read 2026-12-05). The measured child carries about 26,000 characters of tool definitions and system prompt, which costs little in money or context while agents share a prefix.
- **An available tool changes behavior even when it is not called.** A NeurIPS 2026 workshop study of six models reports a pooled answer rate of 98.2% without an unnecessary tool and 63.5% with one, and that one scope sentence in the system prompt recovers most of the loss ([abstract](https://neurips.cc/virtual/2026/169035)). FuncBenchGen reports that irrelevant functions sharing variable types with relevant ones are especially hard for models to set aside ([arXiv 2509.26553](https://arxiv.org/abs/2509.26553)).
- **Other products scope by agent.** A Claude Code subagent has its own system prompt and tool list and does not receive the main agent's system prompt ([documentation](https://code.claude.com/docs/en/sub-agents)).
- **Scope must not change during a run.** Manus reports that adding or removing tools during a task invalidates the cached prefix and confuses the model about its earlier calls ([write-up](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)). The `standard` preset's plan-mode text keeps its tool list unchanged across modes for the same reason.

None of these studies used DeepSeek models, coding agents, or this runtime.

## Alternatives considered

**Keep delegation mounted for every agent and rely on the depth notice.** This is current behavior. An agent at the cap is given the tools and then told not to call them, and the studies above report an effect from tools that are present but unused.

**Remove delegation tools from an agent during its run, by depth or state.** The agent's request prefix changes at the first altered tool definition, and its history then refers to tools that are no longer declared.

**Per-child `persona` and `toolFilter` options on the delegation tool.** Upstream removed both in favor of agent presets, and `tool-subagent` rejects them at load.

## Acceptance criteria

- In a recorded tree, an agent with a non-delegating role has no delegation tool in its tool definitions and no delegation guidance or depth notice in its prompt, and its creator receives its result.
- No agent's tool definitions or system prompt change during its run because of role scoping.
- Changing `maxActiveSubagents` changes no prompt of a non-delegating agent.
- The same task is run with a real model under Host-level and role-scoped delegation knowledge, and both runs are recorded. This needs a DeepSeek API key, which the project does not have yet.

## Risks

- Each role has its own request prefix, so the first request of each role misses the cache that one shared prefix would hit.
- A non-delegating agent whose task proves too large cannot split it and has to report that to its creator.
- `subagent_fork` children inherit their creator's conversation and cannot select another preset.
- The behavioral evidence comes from question answering and synthetic function calls.
