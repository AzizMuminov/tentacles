# Agent Note: 编排行为来自上下文

Status: proposed

[English](2026-12-05-orchestration-behavior-from-context.md) | 中文

## 问题

DeepSeek Harness 主要用运行时部件来表达编排：委派工具、workflow 引擎、Agent Teams、goal 和指导节，base 组合包为每个 agent 挂载这些部件。Tentacles 计划进行最深十层、按角色分工的工作，例如由多个 agent 构建一款 3D 游戏：它们分别制作不同尺度的素材、组装场景、编写代码和测试。把每个角色和每条交接规则都表达为又一个运行时部件，会给挂载它的每个 agent 增加工具定义和提示词文本，而 base 组合包已经在向从不委派的 agent 发送委派文本（[测量](2026-12-05-role-scoped-delegation-knowledge.zh.md)）。

## 提案

agent 如何拆分、交接、评审和回报工作，由 agent 读到的文本说明：其角色的提示词、工作区文件和 skill。运行时保留文本无法保证的部分：深度与名额上限、agent 生命周期、结果投递、权限和 Session 日志。

新的编排行为先以文本形式出现。只有在某次运行表明，遵循该文本的 agent 仍然丢失结果、超出上限或越权行动之后，它才进入运行时。

有两份记录应用了这一点：[委派知识跟随 agent 的角色](2026-12-05-role-scoped-delegation-knowledge.zh.md)和 [agent 先收到索引，再加载细节](2026-12-05-index-before-detail.zh.md)。

待定问题：在 `workflow`、Agent Teams 和 goal 之中，tentacles 继续挂载哪些现有运行时部件。

## 证据

- Cursor 关于长时间自主编码的报告指出，与 harness 和模型相比，"the prompts matter more"；许多改进来自移除部件；一个集成者角色被取消。报告还指出，以平等身份相互协调的 agent 失败了，需要规划者与执行者的层级结构（[Cursor](https://cursor.com/blog/scaling-agents)）。
- mini-swe-agent 约 100 行，唯一的工具是 bash，报告在 SWE-bench Verified 上超过 74%，并将其归因于模型能力的提升（[README](https://github.com/SWE-agent/mini-swe-agent)）。
- Anthropic 把上下文描述为收益递减的有限资源，并建议使用小的工具集、在需要时才加载信息（[Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)）。
- 在本 fork 中，文本无法在结果投递上取代运行时。在[创建者等待回报子级](../../implemented/architecture/2026-11-29-creators-wait-for-reporting-children.zh.md)之前，无论提示词怎么写，管理器都会释放等待中的创建者并丢弃其子级的结果。[packages/AGENTS.md](../../../../packages/AGENTS.md) 给出了一般规则：提示词过滤不是强制执行。

外部来源是关于编码任务的自述报告，都没有使用 DeepSeek 模型、本运行时或十层深的树。

## 考虑过的替代方案

**每种编排行为对应一个运行时部件。** 角色、评审轮次和范围变更都将各自成为带工具的插件。上述报告把其收益归因于移除这类部件，而每个部件都会给挂载它的每个 agent 增加文本。

**上限和投递也用文本表达。** 模型可以忽略的上限不是上限，而且任何指令都无法防止结果丢失的缺陷。

## 验收标准

- 一项按角色分工的任务运行在这样的组合上：各角色只在提示词文本、skill 和挂载的工具上不同，并且没有为该任务增加任何编排插件。
- 录制一次该任务的真实模型运行。这需要 DeepSeek API key，项目目前还没有。

## 风险

- 模型以一定概率遵循文本，因此必须始终发生的行为不能依赖文本。
- 角色文本没有类型检查器，也没有门禁，修改它会改变 agent 的行为。
- 证据不涵盖 DeepSeek 模型或深层树。
