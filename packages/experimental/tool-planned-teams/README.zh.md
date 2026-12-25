---
description: "会雇用团队的 agent（智能体）团队：规划者写明一项工作的规则，每个团队在开始时才弄清自己的目标由什么组成，每个团队的状态都保存在一个可从外部读取和修改的 JSON 文件中，供配置深层 agent 树的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

[English](README.md) | 中文

## 概述

无人雇用的 agent（智能体）是第一个规划者：它写下每个 agent 都要知道的内容，并为整个目标雇用一个团队。各个 agent 把这些团队看作一棵文件夹树：团队是文件夹，worker 是文件。团队开始之前，会问一个全新的 agent：它的文件夹里有什么。文件由一个 agent 制作；文件夹中的内容由一个管理者为其雇用，而每个受雇者又从同一个问题开始。每个团队都有一个 JSON 文件，保存其目标和状态。本包是实验性的，没有任何随产品发布的 profile 挂载它。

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

插件只挂载一次，挂在无人雇用的 agent 的组合中，并亲自启动其他所有 agent，每个 agent 都以其角色的 agent preset 启动：规划者、回答问题者、管理者或 worker。第一个 agent 的轮次一直保持打开，直到没有团队仍在工作。

### 何时选择

当一个目标由若干部分组成、这些部分又由更小的部分组成，并且不应由任何人事先划分全部工作时，选择本包。按部署列出的角色雇用时，使用 [`tool-hire`](../tool-hire/README.zh.md)；只需一次委派时，使用 [`subagent` 工具](../../subagent/tool-subagent/README.zh.md)。

### 雇用与划分

`hire` 只有一个字段，即目标。程序会加上用户的原话和图片、上层目标、这项工作的规则、旁边的团队以及它自己的目录。程序先提出上述问题，除非目标对应的是上层回答中称为文件的一件事物，或者团队处于 subagent 运行时允许的最深一层。如果 worker 发现自己的文件包含几件事，它调用 `split`，得知是哪几件，从此管理这个团队；直接调用 `hire` 的 worker 从第一次雇用起管理它。如果为管理者设置了模型，两者都改用该模型。管理者不会变回 worker。

划分工作的 agent 都会得到同样的几句话：属于一起的内容放进同一个文件夹；文件如果包含几件事，就变成文件夹；内容过多的文件夹再分成自己的几个文件夹；这棵树随时可以改变。一项工作中什么是文件夹、什么是文件，以第一个规划者写下的例子为准；它必须先把例子写进 `TEAM-OR-WORKER.md`，然后才能雇用。对于紧接在顶层之下的文件夹，问题还说明大小也算数：占整个成果很大一部分的内容，即使只是一件事物，也是文件夹；只占很小一部分的内容是文件。本包不指明任何工作类型，也不规定 agent 的数量。如果回答把目标称为文件夹，却只说出不到两件事物，就重新提问，总共最多三次。每次提问都会重新读取这个文件，因此对它的修改从下一个问题起生效。

### 状态与交付

团队的状态是 `planning`、`working`、`judging` 或 `done`。只要有部分无人负责，或有雇用的团队尚未完成，`hand_in` 就会被拒绝，并列出名称。`wait_for` 会结束当前轮次；如果只剩下等待仍在工作的受雇团队，被拒绝的 `hand_in` 也会结束轮次；下一条消息会唤醒 agent。成果先经过这项工作的检查，再交给雇用该团队的 agent，由它调用 `judge`，明确说明是接受还是退回；最上面 `plannerLooks` 层的成果还会由一个全新的规划者查看。缺少的内容会让团队回到 `planning`，并成为它的下一个目的。agent 每次被唤醒时，都会再次得知自己的目标和状态。

### 规划者在运行中添加的内容

以下情况会召来一个全新的规划者：有成果需要它查看，某项检查反复拒绝同一个团队，某项检查自身失败，上面没有管理者的团队停下，以及用户说了话。查看某个部分时，它还要把在别处看到的问题报告给负责拼合各部分的团队。它可以修改 `JOB.md`、`TEAM-OR-WORKER.md`、某个角色的用语、某个目标以及检查。`set_check` 添加一条 shell 命令，命令会得到 `$RESULT`、`$TEAM` 和工作目录：退出码 0 放行成果，10 拒绝成果，其他退出码算作检查自身失败，不会阻挡任何工作。新检查只有在拒绝了声明它应当拒绝的示例之后才会被添加。

### colony 文件夹

| `dir` 中的路径 | 写入者 | 内容 |
|---|---|---|
| `JOB.md` | 规划者 | 每个 agent 都要知道的内容，会完整地交给每个 agent。 |
| `TEAM-OR-WORKER.md` | 规划者 | 用例子说明在这项工作中什么是文件夹，什么是文件。问题以它为准；每个 agent 都会得到它。 |
| `roles/manager.md`、`roles/worker.md` | 规划者 | 写给这项工作的管理者或 worker 的用语。 |
| `TEAMS.md` | 程序 | 每个团队及其人数，以及每个单独的 worker，各附状态和目标的第一行。 |
| `teams/<name>.json` | 程序 | 一个团队：目标、状态、下一个目的、组成部分、在等待谁、检查、缺少的内容、成果、文件夹。 |
| `records/<name>.md` | 程序 | 按顺序记录交付、发现和修改的内容。 |
| `USER.md`、`checks.json` | 程序 | 用户的原话，以及生效的检查。 |

### 来自外部的修改

设置 `messagesDir` 后，插件会执行放入该文件夹的 JSON 文件：团队的文件显示出修改后，把它移到 `delivered/`；无法执行时移到 `failed/`，并在旁边写明原因。

| 文件 | 效果 |
|---|---|
| `{"to": "<team>", "text": "…"}` | 用户对一个团队说的话；`"planner"` 会召来一个规划者并转达。 |
| `{"team": "<team>", "goal"?, "pause"?, "end"?}` | 修改目标，暂停该团队及其下所有团队或让它们继续，或者写明原因并结束其工作。 |
| `{"hire": "<goal>", "under"?: "<team>"}` | 雇用一个团队；如果指明了另一个团队，则雇在它之下。 |

### 继续停下的运行

设置 `continueRun` 后，第一个轮次不询问模型，直接从 JSON 文件中恢复各个团队：已完成的团队保持完成，其他每个团队得到一个全新的 agent，并得知工作进行到哪里。

### 最小配置

```yaml
- name: '@deepseek-ai/dsh-tool-planned-teams'
  config:
    planner: { agentPreset: planner }
    manager: { agentPreset: manager }
    worker: { agentPreset: worker }
```

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-planned-teams)列出了每个字段。以下情况会在加载时被拒绝：角色只有 `provider` 而没有 `model`，或者相反；`messagesDir` 或 `pictures` 是相对路径；`dir` 或 `workDir` 离开工作目录或包含另一个。

### 失败

每个失败都会作为相应调用的错误到达模型；如果调用来自外部，则进入 `failed/` 文件夹。错误码的说明见 [`PLANNED_TEAMS_ERROR_CODES`](src/error.ts)。

| 错误码 | 何时出现 |
|---|---|
| `TEAM_PROVIDER_UNAVAILABLE`、`TEAM_PROVIDER_UNSUPPORTED` | subagent provider 不存在，或缺少角色所需的能力。 |
| `TEAM_NO_JOB` | 规划者在写好 `JOB.md` 和 `TEAM-OR-WORKER.md` 之前雇用。 |
| `TEAM_TOO_DEEP` | 调用者处于最深一层，要自己完成目标。 |
| `TEAM_CIRCLE` | 要等待的团队正在等待调用者。 |
| `CHECK_LETS_ALL_PASS` | 新检查没有拒绝它的示例。 |
| `TEAM_FILE_UNREADABLE`、`TEAM_NOTHING_TO_CONTINUE` | `continueRun` 没有找到可以恢复的团队。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节，点击展开</summary>

### 设计概念

工作在了解它的地方划分：没有 agent 划分超出自己目标的工作，而且问题交给一个不会动手制作的 agent 回答，因此由不由自己包揽一切并不是制作者的选择。状态属于团队，而不属于 agent：消失的 agent 会被替换，新的 agent 会得知状态。

### 状态与记录

`src/colony.ts` 是唯一会修改团队的模块；agent 通过工具，人通过文件夹使用它。它把团队保存在内存中，并把每次修改写入团队的文件。Session 日志通过消息保存每个 agent 得知的内容。agent 在轮次之间被收起，由消息唤回。如果各个 agent 互相等待，没有人在工作，也没有人即将被唤醒，程序每隔 `standstillMs` 查看一次：连续两次之后，它让被 agent 暂停的团队继续，或者把留下未完成事项的团队算作停下，并告诉雇用它的 agent 或一个规划者。从外部设置的暂停会一直保持，直到从外部解除。

### 渲染意图

每个工具都呈现通用卡片：`Hire`、`Judge`、`Change a team`、`Set a check`、`Ask what is in the goal`、`Hand in`、`Wait for a team`。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 接入 agent 的钩子、各角色的工具、卸载。 |
| [`src/colony.ts`](src/colony.ts) | 对团队的所有修改，启动和唤醒 agent，召来规划者。 |
| [`src/teams.ts`](src/teams.ts)、[`src/state.ts`](src/state.ts)、[`src/files.ts`](src/files.ts) | 内存中的团队、它的 JSON 文件，以及文件夹的写入和读取。 |
| [`src/question.ts`](src/question.ts)、[`src/names.ts`](src/names.ts) | 目标由什么组成的问题，以及一个目标指的是哪个部分。 |
| [`src/checks.ts`](src/checks.ts)、[`src/command.ts`](src/command.ts) | 检查及其运行。 |
| [`src/outside.ts`](src/outside.ts) | 被监视的文件夹。 |
| [`src/places.ts`](src/places.ts)、[`src/lanes.ts`](src/lanes.ts)、[`src/outage.ts`](src/outage.ts) | 树中的空位、按顺序的消息、暂时无法询问的模型。 |
| [`src/tools.ts`](src/tools.ts)、[`src/texts.ts`](src/texts.ts)、[`src/settings.ts`](src/settings.ts)、[`src/error.ts`](src/error.ts) | 工具定义、模型可见的文字、配置、错误码。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Subagent 子系统](../../../docs/subsystems/subagent.zh.md)：子 agent 如何启动、命名、受限和寻址。
- [Agent preset](../../preset/agent-preset/README.zh.md)：每个角色的 `agentPreset` 如何组成一个 agent。
- [工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-planned-teams)：生成的工具说明和 schema。
- [实验状态](../README.zh.md#status)：实验性分组承诺什么、不承诺什么。

-----

<a id="model-experience"></a>
## 模型体验

### 工具与角色文字

#### 模型看到的内容

规划者得到 `hire`、`judge`、`change_team` 和 `set_check`；管理者和 worker 得到 `hire`、`judge`、`change_team`、`split`、`hand_in` 和 `wait_for`。每个角色的系统提示词都以一段简短的文字开头：团队中的 agent 会得知自己是众多 agent 之一，colony 是一棵文件夹树，其中团队是文件夹、worker 是文件，`TEAM-OR-WORKER.md` 用例子说明这项工作中什么是文件夹、什么是文件，以及在哪里可以看到每个团队的状态；管理者还会得知，它的文件夹中的内容由它雇用的 agent 制作。回答问题者只有用来回答的工具，它的系统提示词只有一段简短的文字：其他插件的段落和运行时上下文都被略去，因为它会去找那些文字所描述的工具。给它的问题先说明这项工作由别人来做，再把目标作为写给他们的话给出，最后是同样几句关于这棵树的话。

#### Token 影响

每次请求的固定成本。工具名称来自 `tools`，`withhold` 隐藏其他插件的工具。

#### KV Cache 影响

对同一个角色，前缀保持稳定。成为管理者的 worker 会得到一次新的角色文字；如果为管理者设置了模型，还会改用该模型。

### 消息

#### 模型看到的内容

团队的第一条消息包含用户的原话、图片的路径、这项工作的规则、其中什么是文件夹和什么是文件、上层目标、旁边的团队、它自己的目标、其中的内容和它的目录路径。之后的轮次以说明其目标和状态的通知开始；修改过的规则在下一个步骤中添加一次。成果、拒绝、停下和修改都以消息的形式到达。

#### Token 影响

每个 agent 一份说明，由 `limits` 限定长度；每个轮次一条简短的通知。

#### KV Cache 影响

只追加：通知和消息接在先前的对话之后。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **使用真实模型的运行很少**：各流程由按脚本行动的 agent 覆盖；使用真实模型的运行为数不多。
- **一项工作划分得多细并不稳定**：这取决于第一个规划者写下的例子。使用同一个模型对同一项工作重复试验时，得到的树彼此相差数倍。
- **管理者的判断是模型的判断**：除了这项工作的检查之外，没有任何机制能判断成果在被接受之前是否真的被打开过。
- **两次查看可能都没有结论**：如果连续两个规划者对一份成果什么都没说，它算作被接受，并在记录中注明。
- **中途结束的进程会失去 agent**：`continueRun` 从 JSON 文件恢复，使用全新的 agent，而不是从 agent 的对话中恢复。
- **没有录制的 Session**：没有录制的 Session 快照覆盖模型可见的文字。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>供维护者参考的工作背景，点击展开</summary>

本备注是供维护者参考的工作背景，不具有权威性。尚未决定的方向：管理者是否需要规划者的模型，规划者查看多少层的成果，以及录制一次完整 colony 的 Session。

</details>
