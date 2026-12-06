# Agent Note: agent 先收到索引，再加载细节

Status: proposed

[English](2026-12-05-index-before-detail.md) | 中文

## 问题

agent 必须先知道某项能力存在，才能使用它；但每项能力的细节不必出现在每次请求中。运行时对这一点的处理并不一致。skill 以名称和描述组成的目录披露，并通过 `skill` 加载。工作区指令在 agent 进入其所在目录时加载。`on-demand` 的 MCP 服务器列出工具名称，并在被请求时加载定义。委派则向每个 agent 完整披露（[测量](2026-12-05-role-scoped-delegation-knowledge.zh.md)）。

在创建者选择子级角色的地方，披露反而过少。`agent_preset` 参数是一个由 preset id 组成的枚举，其描述为 "Agent preset for this child"，而每个 preset 声明的 `description` 并不展示给模型。

## 提案

对于 agent 可能需要的每一类事物，其常驻文本用一行说明该事物的名称以及如何加载其余内容。这包括它可以委派的角色、skill、很少使用的工具和项目文档。细节在该 agent 加载时才进入它的上下文。

可以选择子级角色的创建者，能看到每个角色的名称和描述。只有部分 agent 需要的编排指令属于可加载材料，而不是系统提示词中的一节。

对于工具，[工具可达性与初始披露](2026-11-18-tool-reachability-and-initial-disclosure.zh.md)已经提出了 `none`、`name`、`summary` 和 `full` 四个级别。本记录把同样的级别应用于角色和指令，不再重述。

待定问题：角色描述由谁编写、可以多长；现有的哪些指导节改为可加载。

## 证据

- Agent Skills 在启动时加载每个 skill 的名称和描述，在模型判断相关时加载 skill 正文，之后再加载所链接的文件（[Anthropic](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)）。
- OpenAI 的 Codex 团队把一份庞大的指令文件替换为约 100 行、指向仓库文档的文件，并报告说大文件挤占了任务所需的空间，而且内容会过时。同一份报告指出，agent 在上下文中无法触及的内容对它而言并不存在，这正是保留索引的原因（[OpenAI](https://openai.com/index/harness-engineering/)）。
- Claude Code 依据每个 subagent 声明的描述来选择 subagent（[文档](https://code.claude.com/docs/en/sub-agents)）。
- Anthropic 报告，把工具定义延迟到搜索工具之后，可使其 token 用量减少 85%，并使其 MCP 评测的准确率在一个模型上从 49% 提高到 74%，在另一个模型上从 79.5% 提高到 88.1%（[Anthropic](https://www.anthropic.com/engineering/advanced-tool-use)）。这些评测使用的工具数量远多于被测场景中的 24 个。
- 同时给出的指令越多，指令遵循率越低；在一项基准测试中，表现最好的模型在 500 条指令下遵循了 68%（[arXiv 2507.11538](https://arxiv.org/abs/2507.11538)）。

这些是厂商报告和一项合成基准测试，都没有使用 DeepSeek 模型或本运行时。

## 考虑过的替代方案

**在每次请求中给出完整细节。** 这是当前披露委派的方式。它简单且始终可用，但会把大多数 agent 用不到的文本和工具交给每个 agent。

**不做常驻披露，只靠搜索。** agent 不会去搜索一项它没有理由相信存在的能力。

**只有名称，没有描述。** 这是当前的 `agent_preset` 枚举。像 `reviewer` 这样的 id 并不能告诉创建者何时选择它。

## 验收标准

- 创建者的工具定义说明了它可以选择的每个角色的名称和描述。
- 一次录制的运行显示，某个 agent 通过工具调用加载了编排指令，而从未加载这些指令的 agent 始终没有收到它们。
- 一次真实模型运行显示，创建者依据描述选择角色。这需要 DeepSeek API key，项目目前还没有。

## 风险

- 加载需要一次模型往返，而且 agent 可能没有加载它需要的内容。
- 索引同样是常驻文本，会随条目数量增长。
- 选择质量取决于描述，而描述没有任何检查。
