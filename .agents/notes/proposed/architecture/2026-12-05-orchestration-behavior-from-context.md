# Agent Note: Orchestration behavior comes from context

Status: proposed

English | [中文](2026-12-05-orchestration-behavior-from-context.zh.md)

## Problem

DeepSeek Harness expresses orchestration mostly as runtime parts: delegation tools, a workflow engine, Agent Teams, goals, and guidance sections, which the base bundle mounts for every agent. Tentacles plans role-divided work up to ten levels deep, for example a 3D game built by agents that make assets at several scales, assemble the scene, write code, and test. Expressing each role and hand-off rule as another runtime part adds tool definitions and prompt text to every agent that mounts it, and the base bundle already sends delegation text to agents that never delegate ([measurement](2026-12-05-role-scoped-delegation-knowledge.md)).

## Proposal

How agents divide, hand off, review, and report work is stated in text that an agent reads: its role's prompt, workspace files, and skills. The runtime keeps what text cannot guarantee: depth and slot limits, agent lifetime, result delivery, permissions, and the Session log.

A new orchestration behavior starts as text. It moves into the runtime only after a run shows that agents following the text still lose a result, exceed a limit, or act outside their permissions.

Two notes apply this: [delegation knowledge follows the agent's role](2026-12-05-role-scoped-delegation-knowledge.md) and [agents receive an index before detail](2026-12-05-index-before-detail.md).

Open question: which existing runtime parts tentacles keeps mounted, among `workflow`, Agent Teams, and goals.

## Evidence

- Cursor's report on long-running autonomous coding states that "the prompts matter more" than the harness and the model, that many improvements came from removing parts, and that an integrator role was dropped. It also reports that agents coordinating as equals failed and that a planner and worker hierarchy was needed ([Cursor](https://cursor.com/blog/scaling-agents)).
- mini-swe-agent, about 100 lines with bash as its only tool, reports more than 74% on SWE-bench Verified and attributes this to more capable models ([README](https://github.com/SWE-agent/mini-swe-agent)).
- Anthropic describes context as a finite resource with diminishing returns and recommends small tool sets and loading information when it is needed ([Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
- In this fork, text could not replace the runtime for result delivery. Before [creators wait for reporting children](../../implemented/architecture/2026-11-29-creators-wait-for-reporting-children.md), the manager released a waiting creator and dropped its children's results whatever the prompt said. [packages/AGENTS.md](../../../../packages/AGENTS.md) states the general rule: prompt filtering is not enforcement.

The outside sources are self-reports about coding tasks. None used DeepSeek models, this runtime, or trees ten levels deep.

## Alternatives considered

**One runtime part per orchestration behavior.** Roles, review rounds, and scope changes would each become a plugin with tools. The reports above attribute their gains to removing such parts, and each part adds text to every agent that mounts it.

**Text for limits and delivery as well.** A limit that a model can ignore is not a limit, and no instruction could have prevented the lost-result defect.

## Acceptance criteria

- A role-divided task runs on a composition whose roles differ only in prompt text, skills, and mounted tools, with no orchestration plugin added for the task.
- A real-model run of the task is recorded. This needs a DeepSeek API key, which the project does not have yet.

## Risks

- A model follows text with some probability, so a behavior that must always happen cannot rely on it.
- Role text has no type checker and no gate, and editing it changes agent behavior.
- The evidence does not cover DeepSeek models or deep trees.
