---
description: "面向模型的 submit_plan、hire 与 handover 工具：团队按计划文件夹工作，任务带有预期结果，交付时先自查再交给共享的评判者（judge），各团队的部件以版本形式组合成一个整体，供配置按计划运行的 agent（智能体）树的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

[English](README.md) | 中文

## 概述

`submit_plan` 检查由无人雇用的 agent（智能体）写成的计划文件夹，并把每个团队的目标按顺序交给全新的管理者（manager）。计划列出各个团队、它们带有预期结果的编号目标，以及某个目标需要其他团队先达成的目标。管理者和 worker 用 `hire` 雇用 agent，并给出任务及其预期结果；`handover` 把一份成果连同制作者自己的检查交给一个全新的评判者（judge）。计划可以声明一个整体，它以已接受版本的形式接收每个团队的部件，并带有启动检查。本包是实验性的；没有随附 profile 挂载它。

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

本包注册三个工具。无人雇用的 agent，以及之后被召回的每个规划者（planner），获得 `submit_plan`。插件启动的每个管理者和 worker 获得 `hire` 和 `handover`。评判者不从本包获得任何工具。插件只挂载一次，挂在无人雇用的 agent 的组合中，并亲自启动其他所有 agent，每个 agent 都以其角色的 agent preset 启动：planner、manager、worker 或 judge。

### 何时选择

当需要由一个 agent 在工作开始前把一项大任务写成团队和目标，并且每份工作都要由没有制作它的 agent 对照明确的预期结果来评判时，选择本包。需要按部署列出的角色雇用、且不需要计划文件夹时，使用 [`tool-hire`](../tool-hire/README.zh.md)。不需要评审的委派，使用 [`subagent` 工具](../../subagent/tool-subagent/README.zh.md)。

### 计划文件夹

计划文件夹是 `planDir`，除非是绝对路径，否则相对于规划者的工作目录。规划者用自己的文件工具写它；插件读取并检查它。

| 路径 | 内容 |
|---|---|
| `PROJECT.md` | 要制作的是什么。插件启动的每个 agent 和每个评判者都会完整地得到它。 |
| `teams/<id>/TEAM.md` | 团队负责什么；该团队每个目标的管理者都会得到它。计划有 `WHOLE.md` 时，front matter `part:` 必填。 |
| `teams/<id>/goals/NN-<slug>.md` | 一个目标：标题 `## Expected results` 之上是目标文本，之下每个列表项是一个预期结果。可选的 front matter `needs: [<team>/<NN>]` 指名其他团队的目标。 |
| `notes/*.md` | 可选的备注。front matter `for:` 指名 `everyone`、`managers`、`workers` 和 `judges` 中的一个或多个；可选的 `teams:` 只把备注给这些团队。 |
| `WHOLE.md` | 可选。声明各团队部件所组合成的整体。 |
| `teams/<id>/MATERIAL.md` | 由团队目标的管理者而不是规划者编写：该团队目标附带的图片、文件或数据显示了什么。在它写成之后为该团队启动的每个 agent，以及该团队的每个评判者，都会得到它，最多 `limits.materialChars` 个字符。 |
| `results/` | 由插件写入：每个目标的状态、每个 agent 一份记录，以及评判者和用户说了什么。 |

团队 id 由 1 到 24 个小写字母、数字或连字符组成，以字母开头。一个团队的目标文件按 `01`、`02`、… 编号，中间不留空缺。`needs` 不能指名同一团队的目标或计划中不存在的目标；`gating.needs` 开启时，彼此循环依赖的目标会被拒绝。每个文件受 `limits` 下对应字段的约束。

### 提交计划

文件写好后，规划者不带参数调用 `submit_plan`。未通过检查的计划会以 `PLAN_INVALID` 被拒绝，错误列出每个问题及其文件。通过检查的计划会启动各个团队，并且调用要到每个目标列表都结束后才返回，每个团队一行：达成了多少个目标，以及列表若提前停止，原因是什么。该结果结束规划者的轮次。`startTeams: false` 时，调用在检查后结束轮次，计划文件夹就是结果。同一时间只处理一个计划：在另一个计划的团队工作期间提交的计划以 `PLAN_RUNNING` 失败。

无人雇用的 agent 在其计划处理期间不读取任何消息：发往其名称的 `messageTool` 调用以 `PLAN_ROOT_UNREAD` 失败，错误告诉发送方去写给它的雇用方或它自己雇用的 agent。

### 目标列表与被召回的规划者

一个团队的目标构成一个列表，按顺序处理。每个目标交给一个名为 `<team>-<NN>` 的全新管理者，其任务是该目标的文本，其预期结果是该目标的列表。评判者接受管理者的交付后，该目标即达成，列表中的下一个目标可以开始。管理者停止的目标会得到另一个名为 `<team>-<NN>-<k>` 的管理者，直到已有 `goalAttempts` 个管理者处理过它；此后列表算作已停止。

当有列表结束，或某个目标因 `missesBeforeWayOut` 而卡住时，会启动一个全新的规划者，并给它用户逐字的任务、计划的进展情况以及记录的路径。它可以添加目标或团队，改写或拆分未达成的目标，或删除目标文件来放弃它，然后调用 `submit_plan`；没有调用就结束的规划者不改变任何东西。提交的计划中含有某个已结束列表里未达成的目标时，该列表会重新打开。再次提交但未通过检查的计划会记录到 `results/PLAN-PROBLEMS.md`，现行计划保持不变。一次运行中最多召回 `replans` 个规划者。

### 雇用

管理者或 worker 调用 `hire`，给出 `role`、可选的 `name`、`task`，以及 `expected`——一个列出其成果必须显示的可检查陈述的列表。`worker` 自己完成任务；`team` 是一个拆分任务并为之雇用的管理者。受雇 agent 立即以全新的对话启动，第一条消息包含项目、给其角色和团队的备注、团队的 `MATERIAL.md`、用户关于其团队说过的话、整体及其团队使用的部件、任务和预期结果。雇用方对话中的任何内容都不会到达它。调用不等待即返回 agent 的名称；当评判者接受其成果，或它在任务未完成时停止，雇用方才会再次得到它的消息。

调用方已有 `teamSize` 个受雇 agent 在工作时，会以 `PLAN_SPAN_FULL` 被拒绝。树处于在线 agent 上限时，每 `slotWaitMs` 毫秒重试一次启动，`maxSlotWaitMs` 后以 `PLAN_TEAM_FULL` 失败。

### 交付与评判者

制作者用 `account` 调用 `handover`：它做了什么、在哪里、如何打开或启动。第一次调用返回预期结果，并要求制作者自己检查成果。第二次调用加上 `check`，每个预期结果一项，写明制作者发现了什么以及是否满足；项数不对的检查以 `PLAN_CHECK_MISMATCH` 失败。含有未满足结果的检查会把制作者送回工作，并计为一次未达成。没有未满足结果的检查会交给评判者：调用回答成果已交付并结束制作者的轮次，评判者的报告随后以消息形式到达。

评判者是 `judge` 角色的全新 agent。它得到用户逐字的任务、项目、给评判者的备注、制作者的任务、预期结果、说明和自查，以及对制作者上一次交付的报告。它的报告对每个预期结果给出一条发现，并给出要做的修改，以及它打开、运行或查看了什么。每个预期结果都达成时，任务完成：计划目标算作已达成，受雇 agent 的雇用方收到说明和评判者的发现。否则制作者收到发现和修改，并计为一次未达成。没有给出有效报告的评判者之后会再启动第二个；第二个也没有给出时，制作者会被告知什么都没有决定。从第 `missesBeforeHint` 次未达成起，把制作者送回工作的消息会加上建议：以管理者身份承担任务，为未完成的部分雇用一个团队。

一个雇用方的受雇 agent 的交付同时共享 `judgeSeats` 个评判者，一个计划团队的各目标管理者另外共享 `judgeSeats` 个。制作者雇用的 agent 仍在工作时调用 `handover`，会列出它们并结束轮次；每个受雇 agent 的成果以消息形式到达。评判者手中已有第一次交付时的第二次交付同样结束轮次。

### 任务未完成就停止的 agent

在任务未完成、且没有受雇 agent 在工作时结束轮次的 agent，会收到一条通知被送回任务，连续最多 `idleNudges` 次；调用 `hire` 或 `handover` 会让计数重新开始。通知用完且 agent 进入空闲后，它算作已停止。它的雇用方收到它最后写的内容，计划目标则交给下一个管理者。发给已停止 agent 的消息会把它带回任务。

### 目标的出路

设置 `missesBeforeWayOut` 后，插件对任务的每个预期结果统计连续判其未达成的评判者数；某个评判者判其达成时，计数清零。计数达到 `missesBeforeWayOut` 时，布置任务的一方会得到通知，制作者继续工作：

- 对受雇 agent，雇用方收到仍未达成的结果、评判者对它们的发现以及该 agent 记录的路径，`hire` 增加一个 `replaces` 参数。`replaces` 指名调用方雇用的某个 agent 的雇用，会结束该 agent 及其之下的每个 agent，并以一个小节启动新的受雇 agent，该小节指名之前的 agent、评判者对每个仍未达成结果的发现，以及记录所在位置。如果其间已有评判者接受了被指名 agent 的工作，则不启动任何 agent。
- 对计划目标，会召回一个规划者，并给它卡住的目标。规划者改变了目标的文本或预期结果时，正在工作的管理者被结束，该目标交给一个新的管理者，它不计为又一次尝试，并会得到这些发现。规划者让目标保持原样时，计数重新开始。

未设置 `missesBeforeWayOut` 时，不通知其他任何一方，`hire` 也没有 `replaces`。

### 评判者能看到的此前内容

有三个来源给评判者提供它所评判成果之前的内容：

- 设置 `pictures`（运行时得到的图片所在的绝对路径文件夹）后，每个评判者都会得到其中 PNG、JPEG、WebP 和 GIF 文件的名称，并被要求对每个预期结果也按成果与这些图片放在一起时的样子来评判。
- 设置 `judgePictures.keep` 后，每个评判者可以指名最多这么多张它为成果拍下的图片，以及它制作的、能展示成果的其他文件。裁决之后，它们被复制到 `results/pictures/<team>/<agent>/<review>-<reached|open>/`，并附一个说明每个文件显示什么的 `PICTURES.md`；`results/pictures/<team>/ACCEPTED` 指名最新一份被评判者接受的成果的文件夹。下一个评判者会被指向这个已接受的文件夹，以及在它之前那次留下任务未完成的评审，并被要求为当前的成果制作同样的图片或文件，并对每个预期结果说明它是更好、相同还是更差。图片可以从任何路径保存，其他文件只能从工作目录内部保存；不存在的文件或大于 `judgePictures.maxBytes` 的文件会被略过，并在该 agent 的记录中注明。
- `results/USER.md` 保存用户看到成果之后所说的话，来自标记为裁决的外部消息。之后的每个评判者，以及之后为某个团队启动的每个 agent，都会得到关于其团队和关于整体的条目，保留最新的，最多 `limits.userChars` 个字符。

### 外部消息

设置绝对路径文件夹 `messagesDir` 后，插件每 `messagesPollMs` 毫秒查看一次该文件夹，并按名称顺序取走每个新的 `*.json` 文件。一个文件包含 `{ "to", "text" }`，其中 `to` 是插件启动的某个 agent 的名称或一个会话 id，其文本作为来自用户的消息投递给该 agent，以 steering（中途引导）方式进入其当前轮次。之后该文件被移到 `delivered/`，或移到 `failed/` 并旁附一个说明原因的 `<file>.error.txt`。发给同一接收方的消息按该顺序逐条投递，接收消息慢的接收方只会延后它自己之后的消息。

文件可以加上 `"verdict": true`，表示用户看到成果之后所说的话。投递之后，这些话会作为一个条目加入 `results/USER.md`：关于 `"about"` 指名的团队；`"about": "whole"` 时关于每个团队；没有 `about` 时关于被寻址 agent 的团队。没有计划在处理时的裁决，或 `about` 指名了计划中不存在的团队的裁决，会失败且不被投递。

### 整体与部件

各团队为一个整体制作部件的计划在 `WHOLE.md` 中声明该整体。front matter `owner:` 必填，指名制作整体的团队；该团队的第一个目标不能有 `needs`。`start:` 可选：一条在整体所在文件夹中运行的命令，它会自行结束，并在整体无法启动时失败。`open:` 可选，说明人如何打开该整体。正文说明整体是什么。`requireWhole: true` 会拒绝没有 `WHOLE.md` 的计划。

有 `WHOLE.md` 时，每个 `TEAM.md` 在 front matter `part:` 中指名其团队工作所在的那一个文件夹，从运行文件夹写起。部件不能是绝对路径、不能离开运行文件夹、不能与其他团队的部件重叠，也不能是、包含或位于 `partsDir`。一个团队各目标的管理者及其雇用的 agent 会被告知整体在哪里、其团队在哪个文件夹工作，以及其团队使用的每个部件：其目标的 `needs` 中指名的每个团队的部件，附带最新的已接受版本；还没有时，附带该团队正在处理的内容。

### 版本与启动检查

在有整体的计划中，计划目标的管理者交付时，团队的部件文件夹被复制到 `<partsDir>/<team>/<n>/`，副本被设为只读，链接 `<partsDir>/<team>/current` 指向它。整体是 `<partsDir>/<owner>/current`，它从 `<partsDir>/<team>/current` 取得其他每个部件，绝不从团队工作所在的文件夹取得。有 `start:` 时，启动命令随后通过 shell 服务在整体所在文件夹中运行。命令失败，或运行时间超过 `startCheck.timeoutMs` 时，副本被移除，`current` 指回之前的版本，制作者收到命令输出的末尾部分（最多 `startCheck.outputChars` 个字符），不经过评判者。复制失败时，制作者也以同样方式被送回。

然后评判者在整体中评判成果。评判者接受时，该版本被标记为已接受，超出最新 `versionsKept` 个的已接受版本被删除，`<partsDir>/INDEX.md` 为每个部件列出一行：其最新已接受版本、何时以及从谁那里接受、哪些团队使用它，以及其制作者说明的第一行。使用该部件的团队中正在工作的管理者会得到新版本的通知。留下未达成结果的裁决会移除副本。同一时间只有一次交付在整体中，从复制到裁决。其他团队的交付要等到 owner 的部件有了已接受版本；owner 的列表在没有已接受版本的情况下结束时，这些交付以该原因被停止。受雇 agent 的交付在整体之外单独评判。

### 启动目标

计划目标按以下顺序启动：制作整体的团队的第一个目标，然后是 `needs` 全部达成的目标，然后是其余目标，每组内部按计划顺序。`gating.needs: true` 时，目标只有在它需要的每个目标都达成后才启动；当没有目标在工作时，下一个目标仍在等待的列表会被结束，并以它所等待的目标作为原因。`gating.needs: false` 时，目标与它需要的目标同时启动：`needs` 只决定哪些目标先启动、以及团队会被告知哪些部件，彼此循环依赖的目标也会被接受。`goalsAtWork` 限制同时在工作的计划目标数；未设置时，只有树的在线 agent 上限起限制作用。

### 继续已停止的计划

`continuePlan: true` 时，第一个 agent 不写计划，也不从本插件获得任何工具。它收到任务时，插件读取计划文件夹和 `results/STATUS.md`，从计划停下的地方接着处理，不为该 agent 发起模型请求。状态文件记录为已达成的目标保持已达成；其他每个在其列表中排在下一个且不等待任何目标的目标，以下一个名称得到一个全新的管理者；在有整体的计划中，没有评判者裁决过的副本被删除，每个 `current` 指向最新的已接受版本。未通过检查的计划以 `PLAN_INVALID` 结束该轮次，没有相符记录的计划以 `PLAN_NOT_CONTINUABLE` 结束。每个目标列表都结束后，第一个 agent 的轮次以 `blocked` 结束。

### 最小配置

没有 bundle 补丁的插件通过 `cordis.yml` 行挂载。下面这一行为每个角色指定其 agent preset，其他全部保持默认：

```yaml
- name: '@deepseek-ai/dsh-tool-planned-teams'
  config:
    planner: { agentPreset: planner }
    manager: { agentPreset: manager }
    worker: { agentPreset: worker }
    judge: { agentPreset: judge }
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `subagentProvider` | `spawn` | 启动每个 agent 所经由的 subagent 提供方。 |
| `planDir` | `plan` | 计划文件夹，相对于规划者的工作目录，或为绝对路径。 |
| `planner`、`manager`、`worker`、`judge` | 必填 | 每个角色的 `agentPreset`，以及可选的 `provider` 与 `model`，用于固定该角色的模型；未设置时，启动的 agent 沿用其父级的模型。第一个 agent 以其启动时的组合运行，因此 `planner` 作用于被召回的规划者。 |
| `tools.plan`、`tools.hire`、`tools.handover` | `submit_plan`、`hire`、`handover` | 面向模型的工具名称。 |
| `messageTool` | `send_message` | 在其计划处理期间，经由该工具发给无人雇用的 agent 的消息会被拒绝。 |
| `teamSize` | `10` | 一个雇用方同时在工作的受雇 agent 的最大数量。 |
| `judgeSeats` | `2` | 一个雇用方的受雇 agent，以及一个计划团队的各目标，同时运行的评审数。 |
| `missesBeforeHint` | `2` | 一个任务未达成多少次之后加上雇用团队的建议。 |
| `missesBeforeWayOut` | 关闭 | 连续多少个评判者判同一个预期结果未达成之后，通知布置任务的一方。未设置时不通知任何一方，`hire` 也没有 `replaces`。 |
| `idleNudges` | `2` | 在任务未完成时结束轮次的 agent 连续被送回任务的次数。`0` 表示一次也不送回。 |
| `goalAttempts` | `2` | 一个计划目标在其列表算作已停止之前交给的管理者数。 |
| `replans` | `3` | 一次运行中召回规划者的次数。`0` 表示不召回。 |
| `gating.needs` | `true` | 只有在 `needs` 中的每个目标都达成后才启动目标。 |
| `goalsAtWork` | 无上限 | 同时在工作的计划目标的最大数量。 |
| `requireWhole` | `false` | 拒绝没有 `WHOLE.md` 的计划。 |
| `partsDir` | `parts` | 保存各部件版本的文件夹，相对于工作目录。 |
| `startCheck.timeoutMs` | `120000` | 启动命令在多少毫秒后被停止并算作失败；至少为 `1000`。 |
| `startCheck.outputChars` | `4000` | 显示启动命令输出的最大字符数；保留末尾部分。 |
| `versionsKept` | `3` | 每个部件保留的已接受版本数，包括整体中的那一个。 |
| `limits.projectChars` | `6000` | `PROJECT.md` 的最大字符数。 |
| `limits.teamChars` | `3000` | 一个 `TEAM.md` 的最大字符数。 |
| `limits.goalChars` | `4000` | 一个目标连同其预期结果的最大字符数。 |
| `limits.noteChars` | `4000` | 一条备注的最大字符数。 |
| `limits.materialChars` | `6000` | 团队 `MATERIAL.md` 被传递的最大字符数。 |
| `limits.taskChars` | `6000` | 受雇 agent 任务的最大字符数。 |
| `limits.accountChars` | `4000` | 交付说明以及评判者证据的最大字符数。 |
| `limits.findingChars` | `1000` | 一条发现，以及对一个保存的文件所显示内容的说明的最大字符数。 |
| `limits.userChars` | `4000` | 给一个评判者或受雇 agent 的用户原话的最大字符数；保留最新的条目。 |
| `judgePictures.keep` | 关闭 | 一个评判者可以为下一个评判者指名的图片和其他文件的最大数量。未设置时不要求也不保存任何文件。 |
| `judgePictures.maxBytes` | `4194304` | 保存的文件的最大字节数。 |
| `messagesDir` | 关闭 | 监视来自运行之外的消息的绝对路径文件夹。 |
| `messagesPollMs` | `2000` | 两次查看 `messagesDir` 之间的毫秒数。 |
| `pictures` | 无 | 运行时得到的图片所在的绝对路径文件夹。 |
| `withhold` | 无 | 组合中任何 agent 都看不到的工具名称，除非 agent 自己的作用域注册了这些工具。 |
| `startTeams` | `true` | 计划通过检查后启动各团队。`false` 让规划者的轮次结束，以计划文件夹作为结果。 |
| `continuePlan` | `false` | 按 `results/STATUS.md` 的记录，接手一个工作中途停止的计划。 |
| `slotWaitMs` | `5000` | 树处于在线 agent 上限时，两次尝试启动 agent 之间的毫秒数。 |
| `maxSlotWaitMs` | `120000` | 一次启动失败前等待在线 agent 名额的最长时间。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-planned-teams)是每个接受字段的穷尽式真源。加载会拒绝：有 `provider` 而没有 `model`（或反过来）的角色，不是绝对路径的 `messagesDir` 或 `pictures`，不是已存在文件夹的 `pictures`，以及是绝对路径或离开工作目录的 `partsDir`。

### 失败

下列每个失败都作为引发它的那次调用的错误到达模型。设置 `continuePlan` 时，`PLAN_INVALID` 和 `PLAN_NOT_CONTINUABLE` 改为结束第一个 agent 的轮次。

| 错误码 | 何时 |
|---|---|
| `PLAN_PROVIDER_UNAVAILABLE` | 配置的 subagent 提供方未注册。 |
| `PLAN_PROVIDER_UNSUPPORTED` | 提供方不支持 agent preset 选择、深度上限或供评判者使用的结构化输出，继承父级上下文，或在某个角色指名模型时不支持模型选择。 |
| `PLAN_INVALID` | 计划文件夹未通过检查；错误列出每个问题及其文件。 |
| `PLAN_NOT_CONTINUABLE` | 设置了 `continuePlan`，而 `results/STATUS.md` 没有记录与计划相符的进展。 |
| `PLAN_NOT_PLANNER` | 规划者以外的 agent 调用了 `submit_plan`。 |
| `PLAN_RUNNING` | 在另一个计划的团队工作期间提交了计划。 |
| `PLAN_TEAM_FULL` | 树在 `maxSlotWaitMs` 内一直处于在线 agent 上限。 |
| `PLAN_SPAN_FULL` | 调用方已有 `teamSize` 个受雇 agent 在工作。 |
| `PLAN_NO_TASK` | 不是插件为某项任务启动的 agent 调用了 `hire` 或 `handover`，或任务已交给另一个 agent 的 agent 调用了它们。 |
| `PLAN_CHECK_MISMATCH` | 交付的 `check` 不是每个预期结果恰好一项。 |
| `PLAN_ROOT_UNREAD` | 在其计划处理期间，某个 agent 通过 `messageTool` 写给了无人雇用的 agent。 |

空的 `task` 或 `expected`、超过 `limits.taskChars` 的任务、无效的 `name`，或指名了调用方没有雇用过的 agent 的 `replaces`，都会让 `hire` 以参数错误失败，且不启动任何 agent。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释计划如何被处理、交付如何到达评判者，以及状态保存在哪里；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

计划文件夹是划分工作的唯一位置：规划者写它，之后的规划者只能通过同样的检查来改变它。从计划目标到下面若干层的受雇 agent，每项任务都带有预期结果，而制作成果的 agent 从不决定它已完成：由没有制作它的评判者决定，制作者读取该评判者的发现。每条规则只涉及一个雇用方和它雇用的 agent，或一个计划团队，因此同一份代码适用于任意规模的树。有整体的计划再增加一条规则：部件只以评判者接受的版本形式进入整体和其他团队。

### 处理计划

`submit_plan` 在自己的调用内部处理计划。一个循环启动每个可以启动的目标，重写 `results/STATUS.md`，在有列表结束或目标卡住且仍有召回次数时召回规划者，并在没有目标在工作时结束仍在等待的列表；每个列表都结束后它才返回。计划目标的管理者、被召回的规划者和评判者都作为无人雇用的 agent 的子级启动，受雇 agent 作为其雇用方的子级启动。

插件启动的每个 agent 都在自己的会话中把任务作为 `goals` 服务的一个目标持有。该目标创建时为 `disarmed`，评判者接受时完成，agent 停止或其任务交给另一个 agent 时被阻塞，agent 被带回时恢复；它从不处于 `armed` 状态，因此没有 goal-round driver 会继续该 agent。对子级目标的修改通过 `ctx.subagents.maintain` 写入，结束 agent 则通过 `ctx.subagents.interrupt`。发给制作者和雇用方的消息经由 subagent 运行时由宿主撰写的提示词路径，以 steer 方式投递。

### 队列

交付在每个雇用方一个队列中等待，计划目标则在每个计划团队一个队列中等待，每个队列同时评判 `judgeSeats` 个。评判者以裁决 schema 作为结构化输出启动，并在给出报告后被 dispose（资源释放）。在有整体的计划中，计划目标的交付还要逐个通过整体的单一队列：复制、启动检查、评判，然后该版本被标记为已接受或被移除。外部消息按 `to` 的每个取值各排一个队列。

### 状态与记录

agent、它们的任务和未达成次数、队列、每个目标列表的状态以及规划者召回次数，都由插件实例保存在内存中，且都不写入会话日志。计划文件夹和部件文件夹保存读者或继续的运行所需要的内容：

| 路径 | 内容 |
|---|---|
| `results/STATUS.md` | 每个目标一行：`reached`、`at work (<manager>)`、`stopped: <reason>` 或 `not started`。每次状态变化时重写。 |
| `results/<agent name>.md` | 每个 agent 一份记录：其任务、其交付、评判者的发现以及其工作如何结束。一个 agent 雇用的 agent 的记录位于 `results/<agent name>/` 下。 |
| `results/USER.md` | 用户看到成果之后所说的话：每条消息一个条目，格式为 `- HH:MM, about "<team>": <words>`。 |
| `results/pictures/` | 评判者保存的文件，每次评审一个文件夹，每个团队一个 `ACCEPTED` 文件。 |
| `results/PLAN-PROBLEMS.md` | 被召回的规划者提交、但未通过检查的每个计划的问题。 |
| `<partsDir>/<team>/<n>/` | 部件的只读版本。被评判者接受的版本中有一个 `.accepted` 文件。 |
| `<partsDir>/<team>/current` | 指向整体中那个部件版本的链接。 |
| `<partsDir>/INDEX.md` | 每个部件一行，列出其最新的已接受版本。 |

在 macOS 上，版本用 `/bin/cp -c -R` 复制，它在 APFS 上克隆文件。在其他系统上，Node 的 `fs.cp` 请求卷进行克隆，无法克隆时完整复制。部件内部的链接按链接复制。

### 渲染意图

`submit_plan` 呈现标题为 `Submit the plan` 的通用卡片，`hire` 呈现标题为 `Hire a team` 或 `Hire a worker`、以任务作为原始输入的通用卡片，`handover` 呈现标题为 `Hand over` 的通用卡片。结果呈现通用卡片。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置 schema 与校验、三个工具、启动 agent、交付与评审、出路、规划者召回、继续计划，以及外部消息。 |
| [`src/texts.ts`](src/texts.ts) | 每段模型可见文本：简报、工具回答、消息，以及评判者和规划者的第一条消息。 |
| [`src/plan.ts`](src/plan.ts) | 读取并检查计划文件夹。 |
| [`src/standing.ts`](src/standing.ts) | `results/STATUS.md`、管理者名称，以及读取已停止计划的进展。 |
| [`src/order.ts`](src/order.ts) | 计划目标的启动顺序。 |
| [`src/stuck.ts`](src/stuck.ts) | 出路背后的连续评判者计数。 |
| [`src/lanes.ts`](src/lanes.ts) | 任务逐个运行、彼此独立的队列。 |
| [`src/versions.ts`](src/versions.ts) | 复制、接受、移除和修复部件的版本。 |
| [`src/parts.ts`](src/parts.ts) | 哪些团队使用哪个部件，以及 `INDEX.md`。 |
| [`src/start-check.ts`](src/start-check.ts) | 通过 shell 服务运行启动命令。 |
| [`src/pictures.ts`](src/pictures.ts) | 保存评判者指名的文件，以及 `ACCEPTED` 文件。 |
| [`src/user-notes.ts`](src/user-notes.ts) | 来自外部的消息文件，以及 `results/USER.md` 中用户的原话。 |
| [`src/error.ts`](src/error.ts) | `PlannedTeamsError` 及其错误码。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面涵盖本包所依赖的服务，以及为其工具和配置生成的参考。

- [subagent 子系统](../../../docs/subsystems/subagent.zh.md)——子 agent 如何启动、命名、受限和寻址。
- [subagent 运行时](../../subagent/subagent/README.zh.md)——`ctx.subagents` 服务、它的提供方、在线 agent 上限，以及本包用来向 agent 发消息、修改和结束 agent 的操作。
- [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md)——`send_message`，agent 用它写给自己的雇用方和自己雇用的 agent。
- [agent preset](../../preset/agent-preset/README.zh.md)——每个角色的 `agentPreset` 如何组合出一个 agent。
- [goal 服务](../../goal/goal/README.zh.md)——每个启动的 agent 在其会话中持有的目标。
- [shell 服务](../../shell/shell/README.zh.md)——运行启动检查的执行器。
- [`tool-hire`](../tool-hire/README.zh.md)——按部署列出的角色雇用、带评审、不需要计划文件夹。
- [工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-planned-teams)——三个工具的生成描述和 schema。
- [配置目录条目](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-planned-teams)——每个接受的配置字段。
- [实验状态](../README.zh.md#status)——实验组承诺什么、不承诺什么。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

生成的[工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-planned-teams)展示了三个定义。`submit_plan` 不带参数，其描述指名 `planDir` 和 `partsDir`，并说明 `WHOLE.md` 和 `TEAM.md` 的 front matter。`hire` 接受 `role`、`name`、`task` 和 `expected`，其描述指名 `teamSize`，`missesBeforeWayOut` 增加 `replaces` 参数。`handover` 接受 `account` 和 `check`。三个名称来自 `tools`。

#### Token 影响

工具可见时，每个请求都会产生固定的 schema 开销。规划者只看到 `submit_plan`，管理者和 worker 看到 `hire` 和 `handover`。

#### KV Cache 影响

只要配置与工具可见性不变，前缀就保持稳定。

### 启动的 agent 的第一条消息

#### 模型看到什么

管理者或 worker 以一条由带标题小节组成的用户角色消息开始：`# Project`、计划目标的管理者才有的 `# Your team`、`# Notes`、`# The material, as your team has read it`、`# What the user said after seeing the result`、`# The whole and the parts`、`# Your task`、`# Expected results`，以及之前交给过别人的工作才有的 `# Work on this goal before you` 或 `# Work on this task before you`，其中带有评判者的发现和记录的路径。计划目标的管理者还会被要求把材料显示的内容写进其团队的 `MATERIAL.md`。没有内容的小节被省略。

#### Token 影响

每个小节受 `limits` 下对应字段的约束，因此第一条消息受它们之和的约束。每个启动的 agent 都要在自己的 preset 中付出一个全新上下文的开销。

#### KV Cache 影响

每个启动的 agent 都有独立的请求缓存。其对话的任何内容都不会进入其雇用方的请求前缀。

### 工具结果

#### 模型看到什么

`hire` 返回 agent 的名称，并说明它独立工作以及雇用方何时会得到它的消息。`submit_plan` 在运行结束时返回，每个团队一行，写明达成的目标以及列表停止的原因。`handover` 返回若干文本之一：带有自查要求的预期结果、该自查中未满足的结果，或结束轮次的回答之一。交给评判者的交付得到的回答是固定的：

##### 交给评判者的交付

```markdown
Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.
```

#### Token 影响

`hire` 的结果只有几十个 token。自查要求会重复预期结果，对未满足自查的回答会重复未满足的发现。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 发给制作者和雇用方的消息

#### 模型看到什么

制作者和雇用方读到以用户身份投递的用户角色消息：评判者的发现和要做的修改；`missesBeforeHint` 次未达成之后雇用团队的建议；失败的启动检查及命令输出的末尾；无法复制的部件；雇用方收到的受雇 agent 工作被接受的通知，附带说明以及评判者查看了什么；任务未完成就停止的受雇 agent 及其最后的话；带有 `replaces` 出路的卡住任务；团队所用部件的新已接受版本；以及外部消息的原文。

#### Token 影响

每条消息受其所携带的说明、发现和输出上限的约束。制作者每次裁决收到一条，雇用方每个被接受、停止或卡住的受雇 agent 收到一条。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 轮次在任务未完成时结束时的通知

#### 模型看到什么

即将在任务未完成、且没有受雇 agent 在工作时结束轮次的 agent，会读到一条来源类型为 `planned-teams`、形式为 `notice` 的用户角色消息，轮次继续。以雇用方为 `alpha-01` 的受雇 agent 为例：

##### 发给受雇 agent 的通知

```markdown
Your task is still open: nothing counts as done until handover has accepted it. Go on with it and hand over when your result meets the expected results. If something stops you that you cannot get past, tell "alpha-01" what it is in one message and end your turn.
```

#### Token 影响

每条通知约六十个 token，连续最多 `idleNudges` 条。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 评判者

#### 模型看到什么

评判者的第一条消息自成一体：`# What the user asked for, word for word`、用户之后的话、项目、给评判者的备注、`# What was asked`、`# Expected results`、团队的材料、运行得到的图片、此前保存的图片和文件、成果在整体中评判时的 `# The whole`、制作者的说明和自查，以及上一次评审。它以一条指示结尾：在文件和运行中的成果里检查每个预期结果，而不是在制作者的话里。回复以结构化输出捕获，包含每个预期结果一条发现、修改、证据，以及设置 `judgePictures.keep` 时要保存的文件。

#### Token 影响

每个评判者都要付出一个全新上下文的开销。任务、说明、发现、材料和用户的话受 `limits` 约束；用户的任务完整给出。

#### KV Cache 影响

每个评判者都有独立的请求缓存，并在给出报告后被 dispose。

### 被召回的规划者

#### 模型看到什么

被召回的规划者以 `# What was asked for, word for word` 开始，然后是 `# Where the plan stands`——每个已结束的列表和每个卡住的目标各一行，然后是计划及其记录的路径，以及它在调用 `submit_plan` 之前可以改变什么。

#### Token 影响

每次召回一个全新上下文，一次运行中最多 `replans` 次。用户的任务完整给出。

#### KV Cache 影响

每个被召回的规划者都有独立的请求缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本包尚未支持什么或尚未用于什么。它们是当前约束，不是任务积压。

- **还没有付费运行用过最新的设置**——还没有使用真实模型的运行用过出路、保存的输出、部件版本或启动检查。
- **副本没有大小限制**——在 macOS 上，版本用 `/bin/cp -c -R` 复制，它在 APFS 上克隆文件；在其他系统上，Node 的复制只在卷支持时克隆，否则完整复制。没有任何机制限制部件的大小，因此在不支持克隆的卷上，大部件的每个保留版本都会再次占用其完整大小。
- **`gating.order` 尚未实现**——一个团队的目标总是逐个启动；后面的目标不能与同一团队前面的目标同时启动。
- **状态只保存在内存中**——agent、未达成次数、队列和列表状态在进程结束时丢失。`continuePlan` 从 `results/STATUS.md` 以全新的管理者继续，而不是从 agent 的对话继续。
- **评判者工作期间 `current` 指向未裁决的副本**——从交付的复制到其裁决之间，`<partsDir>/<team>/current` 指向一个没有评判者接受过的版本，在这段时间读取该部件的 agent 读到的就是它。
- **裁决是模型的评判**——除了启动检查，没有任何机制确定性地检查评判者的发现，两个评判者可能对同一份成果作出不同评判。
- **文本要求 agent 发送消息**——简报和通知让 agent 写给自己的雇用方，这需要角色 preset 中有 `send_message` 这样的消息工具。
- **外部消息只能通过会话 id 到达无人雇用的 agent**——`to` 只解析插件启动的 agent 的名称；无人雇用的 agent 只能通过其会话 id 到达。
- **没有组合测试或录制的会话**——测试把计划检查、启动顺序、队列、卡住计数、启动检查、版本、保存的文件、用户的话和文本作为单独的模块覆盖。没有测试调用 `apply`、运行这些工具或其流程，或通过 Loader 启动本插件，也没有录制会话快照覆盖其模型可见文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：尚未决定的开放方向。它明确不具权威性——已交付的行为、限制与既定理由以上文和包代码为准。

开放方向：`gating.order`，使团队后面的目标可以与前面的目标同时启动；部件副本的大小限制；把运行状态保存在会话日志中，使恢复的会话能够继续它；以及带录制会话、通过 Loader 启动的组合测试。

</details>
