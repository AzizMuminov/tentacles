---
description: "面向模型的 hire、hand_in 与 review 工具：按部署列出的角色雇用 agent（智能体），由全新的 critic（评审者）评审提交的工作，以及目标列表和在根 agent 旁启动的 agent，供配置 agent 树的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-hire

[English](README.md) | 中文

## 概述

`hire` 以部署列出的某个角色启动一个 agent（智能体），每个角色绑定一个 agent preset，并可选地绑定一个模型；调用返回该 agent 的名称，不等待它完成。`hand_in` 把受雇 agent 的工作交给一个全新的 critic（评审者），critic 的修正项返回给该 agent，直到其任务的目标达成或评审轮用完。`review` 让 critic 在工作进行期间评判一份成果。目标列表、对雇用方整体成果的评判，以及在根 agent 旁启动的 agent 均为可选。本包是实验性的；没有随附 profile 挂载它。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包最多注册三个工具，由配置决定注册哪些。`roles` 至少列出一个角色时存在 `hire`。设置了 `review` 时存在 `review`，`hand_in` 随之存在，除非 `review.handIn` 为 `false`。既没有 `roles` 也没有 `review` 的配置在加载时被拒绝。一个插件实例服务于其注册作用域内的 agent：某个角色的 agent 要雇用、提交或请求评审时，该角色的 agent preset 挂载自己的实例。

### 何时选择

当模型把工作分给少数几种固定类型的 agent，且每份工作由没有做这份工作的 agent 评判时，选择本包。不需要角色或评审的委派，使用 [`subagent` 工具](../../subagent/tool-subagent/README.zh.md)。针对一个目标的固定全新 agent 序列，使用 [`ralph`](../tool-ralph/README.zh.md)。

### 雇用

模型提交 `{ role, name?, task }`。受雇 agent 立即以该角色的 agent preset 启动，对话是全新的，第一条消息就是 `task`；调用方的对话内容不会传给它。调用返回该 agent 的名称和角色，不等待它完成；该 agent 的报告之后作为消息到达调用方。工具文本告诉调用方用 `send_message` 给受雇 agent 写消息，该工具由 [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md)提供。

设置了 `provider` 和 `model` 的角色固定其 agent 的模型。改为设置 `models` 的角色给每个模型一个 `weight`，该角色的雇用按固定的循环顺序取用模型，其中每个模型所占份额是它的权重除以权重之和。两者都没有的角色在启动时不发送模型选择。

两项限制可以拒绝或推迟一次雇用。设置了 `maxDirectReports` 时，已有这么多受雇 agent 在工作的调用方会以 `HIRE_SPAN_FULL` 被拒绝。subagent 树达到在线 agent 上限时，每隔 `slotWaitMs` 毫秒重新请求一次启动，超过 `maxSlotWaitMs` 后调用以 `HIRE_TEAM_FULL` 失败。

### 提交与评审轮

受雇 agent 向 `hand_in` 提交 `{ summary, files, evidence }`，critic 完成后调用返回。critic 是以 `review.agentPreset` 启动的全新 agent，返回结构化裁决。它拿到 worker 的任务和 worker 的雇用方之后发来的每条消息（均按 worker 对话中保存的原文逐字给出）、worker 的说明、评审轮的序号，以及此前各次评审的裁决。它针对任务写出自己的要点，根据成果本身评判每个要点，只有每个要点都达成，目标才算达成。结果的 `status` 指明结局：

| 状态 | 何时 | 之后发生什么 |
|---|---|---|
| `fix` | 目标未达成，且还有评审轮。 | 修正项在工具结果中返回给 worker。只有 critic 指出任务本身存在阻塞项时，才立即告知雇用方。 |
| `accepted` | 目标已达成。 | 雇用方在一条消息中收到提交和 critic 的裁决。 |
| `not-reached` | 在 worker 的最后一轮中目标未达成。 | 雇用方收到提交，以及 critic 仍认为有问题的内容。 |
| `unreviewed` | 连续两个 critic 都没有返回裁决。 | 雇用方收到标记为未评审的提交，不消耗评审轮。 |
| `no-rounds-left` | worker 在最后一轮之后提交。 | 不评审，也不发送任何内容。 |

`review.maxRounds` 是一个 agent 拥有的评审轮数量。设置了 `review.renewRounds` 时，如果雇用方在某个 agent 的上一次提交结束之后给它写过消息，该 agent 获得一组新的评审轮。对同一个 agent 的工作，同一时间只运行一次评审：评审运行期间的第二次请求以 `HIRE_REVIEW_RUNNING` 失败。

`review` 接受 `{ summary, evidence }`，让 critic 查看调用方当前的成果。对于没有受雇 agent 的 agent，critic 评判该 agent 自己的工作，裁决会交给它之后各次提交的 critic，不消耗评审轮。对于有受雇 agent 的 agent，critic 评判该 agent 负责的整体成果。只有调用方读到裁决，它不结束任何目标。

设置了 `review.judgeTeam` 时，每次提交被接受后，会有第二个全新的 critic 对照雇用方自己的任务评判雇用方自己的整体成果，雇用方在提交消息中读到该裁决。对同一个雇用方，同一时间只运行一次这样的评判。评判运行期间被接受的提交由下一次评判一并评判。

`review.atEnd` 大于 0 时，无人雇用的 agent 在即将结束一个回合、且其 subagent 树中没有 agent 在工作时接受评判。critic 像 `review` 那样对照该 agent 的任务评判其当前成果，并以该 agent 的结束回复代替摘要。裁决为“未达到”时，该 agent 在一条来源类型为 `hire-end` 的用户角色消息中读到评判，同一回合继续。裁决为“已达到”或没有 critic 给出裁决时，回合结束；缺失的裁决记录为一条警告日志。`review.atEnd` 是这类评判让该 agent 继续工作的次数，该 agent 的用户再次给它写消息后重新计数。

设置了 `review.picturesDir` 时，每个 critic 都可以列出它为成果拍下的图片以及它制作的、能展示成果的其他文件，最多 `review.picturesKeep` 个；没有列出任何文件的 critic 不会再被追问。每次裁决之后，这些图片被复制到 `review.picturesDir` 下各自的文件夹：agent 自己的工作放在 `<agent 名称>/<评审序号>-<reached|open>/`，雇用方的整体成果放在 `<雇用方名称>/whole-<序号>-<reached|open>/`，每个文件夹都有一个 `PICTURES.md`，列出每份副本及其展示的内容。同一工作的下一个 critic 会得到该文件夹，并被要求对当前成果制作同样的内容，把新旧一起打开。所列文件不存在或大于 `review.picturesMaxBytes` 时被略去，该次评审保存了其他文件时 `PICTURES.md` 会列出它；裁决不变。critic 给出的相对路径从进程的工作目录读取；图片可以来自任何路径，其他文件只能来自该目录之内。设置了 `review.userNotes` 时，每个 critic 还会得到该文件的内容，作为用户看到成果之后所说的话：critic 启动时文件的当前内容，长于 `maxHandoffChars` 时取其末尾。

### 目标列表

设置 `goalLists: true` 时，`hire` 在 `task` 之外接受一个必填的 `goals` 数组。目标按顺序逐个达成，每个目标由一个以受雇角色启动的全新 agent 负责。该 agent 拿到自己的目标、雇用方的 `task`、排在它之后的目标，以及此前每个已达成目标的说明。critic 认定一个目标已达成时，下一个目标的 agent 启动，方式有两种：

- critic 接受该目标的 agent 的提交。
- 设置了 `review.judgeTeam` 时，在该目标的 agent 之下受雇的某个 agent 的提交被接受后，critic 评判该目标的 agent 的整体成果，并在该目标的 agent 雇用的其他 agent 都不在工作时认定目标已达成。随后该目标的 agent 及其之下受雇的每个 agent 都被停止，评判所跟随的那次提交的 agent 除外。

列表停在未被认定达成的目标上，雇用方的消息会说明这一点。`goalLists` 需要 `roles`，并且每个受雇角色都必须挂载带 `review` 的本插件：雇用到没有它的角色的列表会停留在第一个目标。

### 根 agent 旁的 agent

`partners` 列出在无人雇用的 agent 旁启动的 agent 的名称。这样的 agent 收到其用户的第一条消息时，每个伙伴作为它的子级启动，带有逐字相同的消息和相同的组合，因此拥有相同的工具和指令。它们每一个（包括第一个 agent）都在每个请求的运行时上下文中读到谁与它持有同一任务。无法启动的伙伴会连同原因在那里列出，插件会记录一条警告日志。

### 调用方 agent 的副本

配置了 `clone` 时，作用域内的每个 agent 都有 `clone` 工具：它为调用方启动一个带有一项任务的副本，并在副本完成后返回其最终回复。副本以调用方截至发起调用的那条消息之前的对话开始，使用调用方的预设与模型，因此任务可以很短。同一条消息中的多次调用并行执行。`clone.subagentProvider` 必须指向会传递父级对话的提供方，例如设置了 `cut: step` 的 `dsh-subagent-fork-in-process`；从空白开始的提供方会被拒绝。副本不是受雇 agent：它没有提交与评审，运行期间计入整棵树的存活 agent 上限，调用返回时即被销毁。

### 统计 agent 自身的工具调用

`maxOwnCalls` 和 `ownCallsNoticeEvery` 开启对 agent 自己发起的工具调用的计数。本插件的三个工具和 `ownCallsFree` 中的名称不计数。agent 收到工作时计数重新开始：雇用方发来的消息，无人雇用时其用户发来的消息，或返回修正项的提交。设置了 `maxOwnCalls` 时，超过上限的计数调用以 `HIRE_OWN_WORK_SPENT` 失败。设置了 `ownCallsNoticeEvery` 时，每满这个数量的计数调用，其结果之后跟随一条负载通知，`hire` 的结果也带有同样的负载行。

### 最小配置

没有 bundle 补丁的插件通过 `cordis.yml` 行挂载。下面这一行注册带两个角色的 `hire`，以及 `hand_in` 和 `review`：

```yaml
- name: '@deepseek-ai/dsh-tool-hire'
  config:
    roles:
      - id: team
        description: A team for one part of the work, with a manager of its own.
        agentPreset: team
      - id: agent
        description: One agent, for one piece of work that it does itself.
        agentPreset: agent
    review:
      agentPreset: critic
      maxRounds: 3
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `subagentProvider` | `spawn` | 启动受雇 agent 和 critic 的 subagent 提供方。 |
| `roles` | 无 | 调用方可以雇用的角色。每个角色有 `id`、`description`、`agentPreset`，并可选地带 `provider` 与 `model`，或 `models`。 |
| `review` | 无 | 评审策略：`agentPreset` 和 `maxRounds` 必填；`provider` 与 `model`、`judgeTeam`、`handIn`、`renewRounds`、`atEnd`、`picturesDir`、`picturesKeep`、`picturesMaxBytes` 和 `userNotes` 可选。 |
| `review.judgeTeam` | `false` | 每次提交被接受后评判雇用方的整体成果。 |
| `review.handIn` | `true` | 注册 `hand_in`。在其 agent 无人雇用的作用域中设为 `false`。 |
| `review.renewRounds` | `false` | 雇用方在 agent 上一次提交结束之后写过消息时，给该 agent 新的评审轮。 |
| `review.atEnd` | `0` | 无人雇用的 agent 即将结束回合时，critic 的“未达到”让它继续工作的次数。`0` 表示不在此处评判。 |
| `review.picturesDir` | 无 | 绝对路径的文件夹，保存 critic 为成果拍下的图片以及它制作的、能展示成果的其他文件，供同一工作的下一个 critic 使用。未设置时不要求也不保存任何文件。 |
| `review.picturesKeep` | `6` | 一次评审最多保存的文件数。 |
| `review.picturesMaxBytes` | `4194304` | 保存的文件的最大字节数。 |
| `review.userNotes` | 无 | 一个文件的绝对路径，其中是用户看到成果之后所说的话；每个 critic 都会得到其内容。 |
| `goalLists` | `false` | 每次雇用都接受一个有序的 `goals` 数组。 |
| `partners` | 无 | 在无人雇用的 agent 旁启动的 agent 的名称。 |
| `withholdReview` | `false` | 在本实例的作用域内隐藏外层实例的 `review` 和 `hand_in` 工具。 |
| `maxDirectReports` | 无上限 | 一个调用方同时在工作的受雇 agent 的最大数量。 |
| `maxOwnCalls` | 无上限 | agent 每次收到工作后可发起的计数工具调用的最大数量。 |
| `ownCallsNoticeEvery` | 无通知 | 每满这么多次计数调用后向 agent 显示其负载。 |
| `ownCallsFree` | 无 | 其他不计数的工具名称。 |
| `clone` | 无 | 注册 `clone` 工具。`subagentProvider` 必填；`toolName` 默认为 `clone`。 |
| `hireToolName`、`handInToolName`、`reviewToolName` | `hire`、`hand_in`、`review` | 面向模型的工具名称。它们必须互不相同。 |
| `maxHandoffChars` | `8192` | 交给 critic 或后续目标的 agent 的每个文本块的最大字符数。 |
| `maxResultChars` | `16384` | `hand_in` 或 `review` 结果以及发给雇用方的消息的最大字符数。 |
| `slotWaitMs` | `5000` | 两次请求在线 agent 名额之间的毫秒数。 |
| `maxSlotWaitMs` | `120000` | 一次启动失败前等待在线 agent 名额的最长时间。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-hire)是每个接受字段的穷尽式真源。加载会拒绝：重复的角色 id，同时带有 `models` 与 `provider` 或 `model` 的角色，没有 `model` 的 `provider`，没有 `roles` 的 `goalLists`，没有计数设置的 `ownCallsFree`，无效或重复的伙伴名称，以及与 `review` 同时设置的 `withholdReview`。`withholdReview` 还需要一个有作用域的上下文，例如某个角色的 agent preset 的组合。

### 失败

下列每个失败都作为引发它的那次调用的错误到达模型。

| 错误码 | 何时 |
|---|---|
| `HIRE_PROVIDER_UNAVAILABLE` | 配置的 subagent 提供方未注册。 |
| `HIRE_PROVIDER_UNSUPPORTED` | 提供方不支持 agent preset 选择或深度上限，继承父级上下文，在角色或评审指名模型时不支持模型选择，或在评审时不支持结构化输出。 |
| `HIRE_TEAM_FULL` | 树在 `maxSlotWaitMs` 内一直处于在线 agent 上限。 |
| `HIRE_SPAN_FULL` | 调用方已有 `maxDirectReports` 个受雇 agent 在工作。 |
| `HIRE_NO_HIRER` | 无人雇用的 agent 调用了 `hand_in`。 |
| `HIRE_NO_TASK` | 调用方的对话中没有可供对照评判的任务，例如压缩（compaction）替换了它之后。 |
| `HIRE_REVIEW_RUNNING` | 调用方在对其工作的评审运行期间又请求了评审。 |
| `HIRE_OWN_WORK_SPENT` | 调用方自上次收到工作以来已发起 `maxOwnCalls` 次计数调用。 |
| `HIRE_CLONE_UNFINISHED` | 调用方的副本未完成其轮次就结束了。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释插件的各个实例如何协作、一次评审如何运行，以及状态保存在哪里；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

每条规则只涉及一个雇用方和它雇用的 agent，因此同一份代码适用于任意规模的树。插件不添加编排脚本：何时雇用、何时请求评审、何时提交由模型决定，插件负责启动 agent、运行 critic 和投递消息。critic 从 worker 自己的对话中逐字拿到任务，因此 worker 无法向评判它的 agent 改述自己的任务。

### 实例与事件

每个角色的 agent preset 挂载自己的实例，因此 agent 调用 `hand_in` 的那个实例往往不是用 `hire` 启动该 agent 的实例。三个事件把这些实例联系起来：

- `hire/goal` 询问受雇 agent 正在处理列表中的哪个目标。启动该 agent 的实例回答目标，并给出把目标记录为已达成和停止其 agent 的函数。
- `hire/stop` 停止某个 agent 雇用的 agent，以及在它们之下受雇的每个 agent。每个实例停止自己启动的 agent，先停止一个 agent，再停止它之下的 agent。
- `hire/busy` 询问某个 agent 雇用的 agent 中哪些仍在工作。agent 在它的那次启动结束之前都算在工作，这包括它等待自己雇用的 agent 的时间。

实例只对能看到本实例所注册工具的 agent 应用自身调用计数和伙伴启动。

### 评审流程

`hand_in` 从 worker 的模型可见对话中读取 worker 的任务及其雇用方之后的消息，启动一个 critic 作为 worker 的子级，以裁决 schema 作为结构化输出，等待它完成，然后 dispose（资源释放）它。critic 没有给出裁决就结束，或返回不符合 schema 的裁决时，会再启动一个使用相同提示词的 critic，仅此一次。裁决包含 critic 的 `points`（每项有 `goal`、`found` 和 `reached`）、总体的 `reached`，以及 `fixes`、`blockers` 和 `evidence` 三个列表。拿到此前裁决的 critic 会被告知按其中的要点评判，这样 worker 不会在每一轮被要求满足不同的要点。

### 整体成果评判与目标的结束

对雇用方整体成果的评判以 critic 的形式运行，该 critic 属于提交被接受的那个 worker，或属于用 `review` 请求评判的调用方。它的提示词带有雇用方自己的任务、已被接受的工作、仍在工作的受雇 agent 的名称，以及此前的评判；此前的评判从雇用方的对话中读回。只有当雇用方持有某个列表中未结束的目标、评判跟随的是已被接受的工作、且雇用方雇用的其他 agent 都不在工作时，已达成的裁决才会结束雇用方自身受雇去完成的那个目标。这时，上一级的 agent 会以雇用方的名义得到通知，雇用方及其之下的 agent 被停止，目标被记录，下一个目标的 agent 启动，再上一级的成果也依次得到评判。agent 用 `review` 请求的评判不结束任何目标。

### 状态

评审轮、每个调用方在工作的 agent、运行中的评判、自身调用计数、目标列表，以及每个角色在其模型顺序中的位置，都由创建它们的实例保存在内存中。它们都不写入会话日志，因此都不能在进程重启后保留。任务、之后的消息和此前的整体成果评判不另行存储：每次评审都从对话中读取它们。

### 渲染意图

`hire`、`hand_in` 和 `review` 呈现通用卡片。调用卡片以角色、`hand-in` 或 `review` 作为标题，以任务或摘要作为原始输入。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置 schema 与校验、三个工具、critic 提示词、发给雇用方的消息、目标列表、伙伴、自身调用计数，以及三个事件。 |
| [`src/error.ts`](src/error.ts) | `HireError` 及其错误码。 |
| [`locale/en.json`](locale/en.json) | 插件标题。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面涵盖本包所依赖的服务，以及为其工具和配置生成的参考。

- [subagent 子系统](../../../docs/subsystems/subagent.zh.md)——子 agent 如何启动、命名、受限和寻址。
- [subagent 运行时](../../subagent/subagent/README.zh.md)——`ctx.subagents` 服务、它的提供方，以及在线 agent 上限。
- [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md)——本包文本提到的 `send_message`、`wait_agent` 和 `list_agents`。
- [agent preset](../../preset/agent-preset/README.zh.md)——角色的 `agentPreset` 如何组合出一个 agent，包括它自己的本插件实例。
- [工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-hire)——三个工具的生成描述和 schema。
- [配置目录条目](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-hire)——每个接受的配置字段。
- [实验状态](../README.zh.md#status)——实验组承诺什么、不承诺什么。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

生成的[工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-hire)展示了以两个示例角色和三个评审轮启动时的三个定义。`hire` 描述中的角色列表、`role` 枚举和 `hand_in` 描述中的评审轮数量来自部署配置；`goalLists` 为 `hire` 增加一个必填的 `goals` 数组和一个段落，`maxOwnCalls` 再增加一个段落。

#### Token 影响

工具可见时，每个请求都会产生固定的 schema 开销。每配置一个角色，`hire` 描述增加一行。

#### KV Cache 影响

只要配置与工具可见性不变，前缀就保持稳定。

### 持有同一任务的 agent 的运行时上下文

#### 模型看到什么

配置了 `partners` 时，第一个 agent 和在它旁边启动的每个 agent 都读到一段必需的运行时上下文贡献，其中指名其他 agent；之后受雇的 agent 读不到其中任何内容。以 `partners: [second]` 为例，运行时把第一个 agent 命名为 `lead`：

##### 第一个 agent

```markdown
You do not hold your task alone. Started beside you with the same task from the user, word for word, and with the same tools as you: "second".
You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.
The user reads your closing message, and not theirs.
```

##### 在它旁边启动的 agent

```markdown
The task in your first message is the user's, word for word: agent "lead" was given it by the user and passed it on unchanged. You do not hold it alone. Holding the same task, with the same tools as you: "lead".
You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.
The user reads the closing message of "lead", and not yours.
```

#### Token 影响

一段简短的贡献加入这些 agent 的用户角色运行时上下文快照。未变化的快照不会重复追加。该贡献标记为必需，因此抑制运行时上下文不会移除它。

#### KV Cache 影响

该贡献不改变系统提示词和工具 schema。变化后的快照追加在已有历史之后，这发生在某个伙伴启动失败时。

### 工具结果

#### 模型看到什么

`hire` 返回一行文本，例如 `hired agent mapper; it is working now`；列表有多个目标时带有 `on goal 1 of 3`，开启自身调用计数时带有调用方的负载行。`hand_in` 和 `review` 以连贯文字返回 critic 的裁决：结局、critic 在它的每个要点上发现了什么、它的修正项或它仍认为有问题的内容、任务中的阻塞项、它据以评判的依据，以及调用方接下来做什么。

#### Token 影响

`hire` 结果为几十个 token。`hand_in` 或 `review` 结果受 `maxResultChars` 限制，每个评审轮到达一个。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 发给雇用方的消息

#### 模型看到什么

雇用方读到以受雇 agent 的名义发送的用户角色消息：一次已结束的提交及 critic 的裁决和 worker 的说明，worker 继续工作期间的阻塞项通知，标记为未评审的提交，某个目标因 critic 的评判而结束，以及该结束之后发生了什么。设置了 `review.judgeTeam` 时，关于已接受提交的消息还带有对雇用方自己整体成果的评判；使用目标列表时，消息说明哪个目标已达成、下一个目标是否已启动。

#### Token 影响

每条消息受 `maxResultChars` 限制。雇用方为每次已结束的提交收到一条，为 critic 指出阻塞项的每个评审轮收到一条，在某个目标因评判而结束时收到两条。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 负载通知

#### 模型看到什么

设置了 `ownCallsNoticeEvery` 时，每满这个数量的计数调用，其结果之后跟随一条来源类型为 `hire-load` 的用户角色消息。以一个有可雇用角色、同时在工作的 agent 上限为五个、且没有 token meter 的 agent 为例：

##### 十次计数调用后的负载通知

```markdown
Your load now. Tool calls of your own since you last received work: 10. Hired agents at work for you: 2 of at most 5.
```

#### Token 影响

每条通知约三十个 token。组合中有 token meter 时，该行还会加上对话的 token 数及其上下文窗口。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 受雇 agent 与 critic

#### 模型看到什么

受雇 agent 的第一条消息是雇用方的 `task`；使用目标列表时，是它自己的目标，后接任务、之后的目标，以及此前已达成目标的说明。critic 的第一条消息是一份完整的提示词：它的角色、逐字给出的任务和之后的消息、worker 的说明、此前的裁决、工作顺序，以及只有它的每个要点都达成目标才算达成的规则。它的回复作为结构化输出被捕获。

#### Token 影响

每个受雇 agent 和每个 critic 都会支付各自 preset 中全新上下文的成本。`maxHandoffChars` 限制 critic 提示词的每个文本块以及此前目标的说明；受雇 agent 的任务不受本包限制。

#### KV Cache 影响

每个受雇 agent 和每个 critic 都有独立的请求缓存。它们的对话内容不会进入雇用方的请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明这些工具尚未支持什么。它们是当前约束，不是任务积压。

- **状态只保存在内存中**——评审轮、目标列表、在工作的 agent 和自身调用计数在进程重启时丢失，因此恢复的会话在没有它们的情况下继续：未结束的列表不会进入下一个目标，agent 重新拥有完整的一组评审轮。
- **裁决是模型的评判**——没有任何机制确定性地检查 critic 的要点或它的发现，两个 critic 可能对同一份成果作出不同评判。
- **文本指名 `send_message`**——工具描述、结果和消息以固定名称提到该工具，没有 subagent 控制工具的组合会让 agent 拿到无法遵循的指令。
- **压缩可能移除任务**——评审从对话中读取任务，因此一旦压缩替换了雇用消息，`hand_in` 和 `review` 就以 `HIRE_NO_TASK` 失败；被压缩替换掉的此前整体成果评判也不会交给下一个 critic。
- **目标列表需要每个受雇角色都有评审**——雇用到某个角色的列表，如果该角色的 preset 没有挂载带 `review` 的本插件，会停留在第一个目标，且不报错。
- **停止已结束目标的 agent 会中断正在运行的轮次**——在修改中途被停止的 agent 会让该修改停留在当时的状态。
- **副本可能在它自己的受雇者报告之前就回复**——`clone` 在副本的轮次结束时返回；副本雇用的 agent 会继续工作，之后它们的报告无人接收。副本的任务文本要求它等待，但没有机制强制执行。
- **副本会重发原 agent 的对话**——副本的每个请求都携带它开始时继承的整个前缀，因此对话很长的 agent 的副本从第一个请求起就很大。
- **没有组合测试或录制的会话**——本包的测试手工构建上下文；没有测试通过 Loader 启动本插件，也没有录制会话快照覆盖其模型可见文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：尚未决定的开放方向。它明确不具权威性——已交付的行为、限制与既定理由以上文和包代码为准。

开放方向：把评审轮和目标列表保存在会话日志中，使恢复的会话能够继续它们；在任务写明检查方式时，在 critic 之外增加确定性检查；带录制会话、通过 Loader 启动的组合测试；以及在不中断进行中修改的前提下结束某个目标的 agent 的方式。

</details>
