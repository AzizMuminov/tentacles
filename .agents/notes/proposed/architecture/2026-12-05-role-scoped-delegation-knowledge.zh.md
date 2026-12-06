# Agent Note: 委派知识跟随 agent 的角色

Status: proposed

[English](2026-12-05-role-scoped-delegation-knowledge.md) | 中文

## 问题

base 组合包在 Host 上只挂载一次 `tool-subagent`（即 `subagent` 与 `subagent_fork`）、`tool-subagent-control` 和 `tool-workflow`，因此树中的每个 agent 都会收到委派工具及其指导，包括从不委派的 agent。在 `snapshots/` 下录制的提示词中，19 份子级系统提示词全部带有委派指导，120 份根系统提示词中有 112 份带有委派指导。

在 `snapshots/session/subagent-agent-preset` 中，一个处于深度上限的子级收到七个委派与 agent 控制工具（`subagent`、`subagent_fork`、`reviewer_delegate`、`workflow`、`list_agents`、`wait_agent`、`send_message`），它们占其工具定义字符数的 44%；它还收到两段指导，占其系统提示词的 28%。在 `snapshots/sdk/subagent-spawn-in-process` 中，一个全部任务只是回复一句话的子级，会先收到一段身份与消息说明、一条不要调用 `subagent` 的通知，以及一份包含三个 skill 的目录。

该指导要求每个 agent 一起启动相互独立的委派，其中关于名额上限的句子把一项 `volatile` 设置写进了每一份带有该指导的系统提示词。

## 提案

agent 是否启动并协调子级，是其角色的一部分，并在 agent 创建时确定。角色不委派的 agent 不会收到委派工具、委派指导和深度通知。每个子级都保留向创建者回报所需的内容，因为[创建者等待回报子级](../../implemented/architecture/2026-11-29-creators-wait-for-reporting-children.zh.md)。

运行时已经具备这些机制。Agent preset 为 agent 提供不同的插件列表，Web 的 `minimal` preset 不挂载任何委派工具。`ctx.tools.restrict()` 会连同 `guidance` 一起移除工具，但不会移除深度通知、身份说明中的消息行和 skill 目录（[限制](../../../../packages/core/tools/README.zh.md#known-limitations-and-deferred-work)）。base 组合包没有把这两种机制用于委派；除非委派工具设置了 `agentPreset` 或列出了 `allowedAgentPresets`，否则子级加入其创建者的 preset。

待定问题：哪些角色可以委派；由创建者、配置还是深度来选择子级的角色；`send_message` 和 `list_agents` 属于回报还是属于协调。

## 证据

- **成本不是理由。** DeepSeek 自动缓存请求前缀；`deepseek-flash` 的缓存输入按每百万 token 0.003 至 0.006 美元计费，未缓存输入为 0.15 至 0.30 美元，上下文长度为 1M token（[缓存](https://api-docs.deepseek.com/guides/kv_cache)、[价格](https://api-docs.deepseek.com/quick_start/pricing)，读取于 2026-12-05）。被测子级带有约 26,000 个字符的工具定义和系统提示词，在各 agent 共享前缀时，这部分的费用和上下文占用都很小。
- **可用的工具即使不被调用也会改变行为。** NeurIPS 2026 的一项 workshop 研究测试了六个模型：没有多余工具时合并回答率为 98.2%，有多余工具时为 63.5%，而在系统提示词中加入一句范围说明可以挽回大部分损失（[摘要](https://neurips.cc/virtual/2026/169035)）。FuncBenchGen 报告，与相关函数共享变量类型的无关函数，模型尤其难以排除（[arXiv 2509.26553](https://arxiv.org/abs/2509.26553)）。
- **其他产品按 agent 划定范围。** Claude Code 的 subagent 拥有自己的系统提示词和工具列表，不会收到主 agent 的系统提示词（[文档](https://code.claude.com/docs/en/sub-agents)）。
- **范围不得在运行期间改变。** Manus 报告，在任务进行中增删工具会使已缓存的前缀失效，并让模型对自己此前的调用产生混淆（[文章](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)）。`standard` preset 的计划模式文本出于同样的原因，在各模式之间保持工具列表不变。

这些研究都没有使用 DeepSeek 模型、编码 agent 或本运行时。

## 考虑过的替代方案

**继续为每个 agent 挂载委派，并依靠深度通知。** 这是当前行为。处于上限的 agent 先得到这些工具，再被告知不要调用它们；上述研究报告，存在但未被使用的工具也会产生影响。

**在 agent 运行期间按深度或状态移除委派工具。** agent 的请求前缀会从第一个被改动的工具定义处发生变化，其历史随后会引用已不再声明的工具。

**在委派工具上为每个子级提供 `persona` 和 `toolFilter` 选项。** 上游已移除这两个选项并改用 agent preset，`tool-subagent` 在加载时拒绝它们。

## 验收标准

- 在一棵录制的树中，角色不委派的 agent 的工具定义里没有委派工具，提示词里没有委派指导和深度通知，并且其创建者收到了它的结果。
- 没有任何 agent 的工具定义或系统提示词因角色范围而在其运行期间发生变化。
- 修改 `maxActiveSubagents` 不会改变任何不委派 agent 的提示词。
- 使用真实模型，在 Host 级委派知识和按角色划定的委派知识下分别运行同一任务，并录制两次运行。这需要 DeepSeek API key，项目目前还没有。

## 风险

- 每个角色有自己的请求前缀，因此每个角色的首次请求无法命中单一共享前缀本可命中的缓存。
- 不委派的 agent 在任务过大时无法拆分任务，只能向其创建者回报这一情况。
- `subagent_fork` 子级继承其创建者的对话，不能选择其他 preset。
- 行为方面的证据来自问答任务和合成的函数调用。
