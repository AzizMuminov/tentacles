# Agent Note: Agents receive an index before detail

Status: proposed

English | [中文](2026-12-05-index-before-detail.zh.md)

## Problem

An agent has to know that a capability exists before it can use it, but the detail of every capability does not have to be in every request. The runtime applies this unevenly. Skills are disclosed as a catalog of names and descriptions and loaded with `skill`. Workspace instructions load as an agent reaches their directories. An `on-demand` MCP server lists tool names and loads definitions when asked. Delegation is disclosed in full to every agent ([measurement](2026-12-05-role-scoped-delegation-knowledge.md)).

Where a creator chooses a child's role, disclosure is too thin instead. The `agent_preset` parameter is an enum of preset ids described as "Agent preset for this child", and the `description` that each preset declares is not shown to the model.

## Proposal

For each kind of thing an agent may need, its standing text gives one line that names the thing and says how to load the rest. This covers roles it can delegate to, skills, rarely used tools, and project documents. Detail enters an agent's context when that agent loads it.

A creator that can choose a child's role sees each role's name and description. Orchestration instructions that only some agents need are loadable material and not a system prompt section.

For tools, [tool reachability and initial disclosure](2026-11-18-tool-reachability-and-initial-disclosure.md) already proposes the levels `none`, `name`, `summary`, and `full`. This note applies the same levels to roles and instructions and does not restate them.

Open questions: who writes role descriptions and how long they may be, and which existing guidance sections become loadable.

## Evidence

- Agent Skills load a name and description for every skill at startup, the skill body when the model judges it relevant, and linked files after that ([Anthropic](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)).
- OpenAI's Codex team replaced one large instruction file with one of about 100 lines that points to repository documents, and reports that the large file crowded out the task and went stale. The same report notes that what an agent cannot reach in context does not exist for it, which is why an index remains ([OpenAI](https://openai.com/index/harness-engineering/)).
- Claude Code selects a subagent by the description that each subagent declares ([documentation](https://code.claude.com/docs/en/sub-agents)).
- Anthropic reports that deferring tool definitions behind a search tool cut their token use by 85% and raised accuracy on its MCP evaluations from 49% to 74% for one model and from 79.5% to 88.1% for another ([Anthropic](https://www.anthropic.com/engineering/advanced-tool-use)). Those evaluations used far more tools than the 24 in the measured scenario.
- Instruction following falls as the number of simultaneous instructions rises; the best models in one benchmark follow 68% of 500 ([arXiv 2507.11538](https://arxiv.org/abs/2507.11538)).

These are vendor reports and one synthetic benchmark. None used DeepSeek models or this runtime.

## Alternatives considered

**Full detail in every request.** This is how delegation is disclosed today. It is simple and always available, and it gives every agent text and tools that most of them do not use.

**No standing disclosure, search only.** An agent does not search for a capability it has no reason to believe exists.

**Names without descriptions.** This is the current `agent_preset` enum. An id such as `reviewer` does not tell a creator when to choose it.

## Acceptance criteria

- A creator's tool definitions state the name and description of each role it may select.
- A recorded run shows an agent loading orchestration instructions with a tool call, and an agent that never loads them never receives them.
- A real-model run shows creators selecting roles by description. This needs a DeepSeek API key, which the project does not have yet.

## Risks

- Loading costs a model round trip, and an agent may fail to load what it needs.
- An index is standing text too and grows with the number of entries.
- Selection quality depends on descriptions that nothing checks.
