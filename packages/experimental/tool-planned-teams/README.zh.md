---
description: "团队按计划文件夹工作，并在工作进行中开设更多团队：分派任务的一方说明每个子任务里有什么，由程序把它交给一个团队或一个 worker；/new-team 为用户的一行话开设一个目标；所有 agent（智能体）共用一个帖子列表；成果交付给全新的评判者（judge），各个版本合并成一个整体；供配置 agent 树的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

[English](README.md) | 中文

## 概述

`submit_plan` 检查计划文件夹，并为每个团队的下一个目标启动一个管理者（manager）。管理者用 `divide` 分派它的目标，worker 用 `hire` 分派其任务的一部分：里面有两件或更多事情的子任务成为一个带有自己管理者的团队，其他子任务交给一个 worker，每一层都是如此。工作进行期间，`/new-team <what you want>` 这样的一行话会单独开设一个目标。每个成果都由一个全新的评判者（judge）检查；有合并命令时，团队的部件在整体之中接受评判。本包是实验性的；没有随附 profile 挂载它。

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

插件只挂载一次，挂在无人雇用的 agent（智能体）的组合中，并亲自启动其他所有 agent，每个 agent 都以其角色的 agent preset 启动。无人雇用的 agent 是规划者（planner）：它写出计划文件夹并调用 `submit_plan`，该调用在没有任何事情可做时返回。

| 工具 | 谁拥有它 | 它做什么 |
|---|---|---|
| `submit_plan` | 第一个 agent，以及之后被召回的每个规划者 | 检查计划文件夹，并把它交出去处理。 |
| `divide` | 管理者 | 把管理者的目标分成子任务分派出去，或改变已有的分派方式。 |
| `hire` | worker | 分派 worker 任务的一部分；worker 继续做其余部分。 |
| `handover` | 管理者和 worker | 把成果连同制作者自己的检查一起交付，或交还任务。 |
| `post` | 管理者和 worker | 提出问题、要求制作某样东西，或留下一条发现。 |
| `take_on` | 请求的管理者，直到说明该请求是关于什么的 | 指明这些话所涉及的对象，把它们转给正在做这个对象的 agent，或直接回答。 |
| `maker_account` | 评判者 | 在评判者写下自己的发现之后，给出制作者自己的说明。 |

### 何时选择

当一项大任务要在多个层级上分给许多 agent、每个子任务都要由没有制作它的 agent 来评判，并且你希望在工作进行中增加目标时，选择本包。需要按部署列出的角色雇用、且不需要计划文件夹时，使用 [`tool-hire`](../tool-hire/README.zh.md)。不需要评审的委派，使用 [`subagent` 工具](../../subagent/tool-subagent/README.zh.md)。

### 计划文件夹

计划文件夹是 `planDir`，除非是绝对路径，否则相对于规划者的工作目录。规划者用自己的文件工具写出前五行；插件读取并检查它们。

| 路径 | 内容 |
|---|---|
| `PROJECT.md` | 要制作的是什么。每个管理者、worker 和评判者，以及每个查找信息的 agent，都会完整地得到它。 |
| `teams/<name>/TEAM.md` | 团队负责什么。其目标的管理者以及关于该团队的请求的管理者会完整地得到它。计划有 `WHOLE.md` 时，front matter `part:` 必填。团队的文件夹可以包含自己的 `teams/` 文件夹，深度不限。由请求开设的团队，其文件在 `request:` 中指名该请求，且只有这样的团队可以没有目标文件。 |
| `teams/<name>/goals/NN-<slug>.md` | 一个目标：标题 `## Expected results` 之上是目标文本，之下每个列表项是一个预期结果。可选的 front matter `needs: [<team>/<NN>]` 指名其他团队的目标。 |
| `notes/*.md` | 可选的备注。front matter `for:` 指名 `everyone`、`managers`、`workers` 和 `judges` 中的一个或多个；可选的 `teams:` 只把备注给这些团队及其内部的团队。 |
| `WHOLE.md` | 可选。声明各团队部件所组合成的整体。 |
| `teams/<name>/MATERIAL.md` | 由计划目标的管理者编写：该目标附带的图片、文件或数据显示了什么。之后为该团队工作的每个 agent 及其评判者都会得到它，最多 `limits.materialChars` 个字符。 |
| `requests/<NNNN>/` | 计划处理期间提出的每件事一个文件夹：`REQUEST.md` 保存未经改动的原话，`STANDING.json` 保存它们后来怎样了，还有随附的图片。 |
| `posts/` | 每个帖子一个文件，以及每个帖子占一行的 `LIST.md`。 |
| `PAGE.md` | 供用户阅读：什么在等待用户、用户的每个请求后来怎样了、每个部件及其最新版本和正在做它的 agent，以及因为不能再开设团队而由一个 agent 单独制作的子任务。 |
| `results/` | 每个目标的状态、每个管理者和 worker 一份记录，以及评判者和用户说了什么。 |

团队的 id 由它所在的各级团队文件夹的名称用 `/` 连接而成：`teams/canyon/teams/left-tower/` 中的团队是 `canyon/left-tower`。名称由 1 到 24 个小写字母、数字或连字符组成，以字母开头，且不能是 `current`、`whole` 或 `request`。一个团队的目标文件按 `01`、`02`、… 编号，中间不留空缺。`needs` 不能指名同一团队的目标或计划中不存在的目标；`gating.needs` 开启时，彼此循环依赖的目标会被拒绝。以链接代替团队文件夹、目标文件或备注，没有团队的计划，没有目标文件的团队，直接位于另一个团队的文件夹中而不是其 `teams/` 文件夹中的团队文件夹，以及管理者会得到相同名称的两个团队，同样会被拒绝。`PROJECT.md`、每个 `TEAM.md`、每个目标和每个备注超过 `limits` 下对应字段时会被拒绝，`WHOLE.md` 对整体的说明也是如此，它适用 `limits.teamChars`；`MATERIAL.md` 超过其上限时只传递开头部分。

### 提交计划

文件写好后，规划者不带参数调用 `submit_plan`。未通过检查的计划会以 `PLAN_INVALID` 被拒绝，错误列出每个问题及其文件。通过检查的计划会启动各个团队。各团队得到的用户要求，是用户在此之前写给第一个 agent 的全部内容，逐字照录并附有图片。调用在每个目标列表都结束、且提出的事情都已处理完时返回，每个团队和用户的每个请求各一行。该结果结束规划者的轮次。对于被召回的规划者，调用在检查后立即返回，它的修改在该规划者结束后才被采用。`stayOpen: true` 时，调用在此之后继续，以便接收用户之后的各行话，直到该轮次从外部被结束。`startTeams: false` 时，调用在检查后结束轮次，计划文件夹就是结果。

无人雇用的 agent 在其计划处理期间不读取任何消息：发往它的 `messageTool` 调用以 `PLAN_ROOT_UNREAD` 失败，而用户输入给它的内容会[作为一行话被接收](#lines-of-the-user)。

### 谁会成为团队

分派子任务的一方在 `inside` 中指明，它已经能在该子任务中看到哪些可以单独制作和检查、并且足够一个 agent 做的事情。插件只根据这个列表决定：两个或更多不同的条目使该子任务成为一个带有自己管理者的团队，其他情况都交给一个 worker。没有任何参数用来要求团队或 worker，分派方会被告知它成为了哪一种。同样的规则适用于 `divide` 和 `hire`，因此适用于 subagent 运行时允许的每一层：运行时的 `maxDepth` 统计第一个 agent 之下的层数，一个团队需要一层给它的管理者、一层给从管理者那里得到工作的 agent，放不下这两层的子任务交给一个 worker。允许的层数少于两层的运行时（例如保持默认值 1 的运行时）会在提交计划时被拒绝。

`divide` 一次分派整个目标。在每个预期结果都有去处之前（要么在某个子任务的 `answers` 中，要么在 `rest` 中并说明为什么没有人做），以及在 `joins` 说明由什么把两个或更多子任务组合起来之前，它会以 `PLAN_DIVISION_INVALID` 被拒绝，并列出每个问题。把分派方自己的目标原样作为一个团队再分派出去的子任务也会被拒绝。涵盖全部预期结果、且属于一个 agent 工作量的单个子任务会被接受：它的交付就是该目标自己的交付。对于用 `/new-team` 提出的请求，这样的回答会被退回一次，让管理者再看一遍。子任务即使在 `uses` 中指名了尚未完成的子任务，也会立即启动；`waits` 则让它等到那些子任务完成。`of` 指名另一个团队的子任务会成为给该团队的请求。

用户的一个请求之下最多开设 `teams.perRequest` 个团队，第一个任务之下最多开设 `teams.firstTask` 个。此后，无论里面有什么，子任务都交给一个 worker；分派方只会被告知由一个 worker 来做。`PAGE.md` 会列出每个这样的子任务以及为它开设团队的那一行 `/new-team <name of the piece>`，也会列出因为没有剩余层数而交给一个 worker 的每个子任务。agent 在帖子中要求的、没有任何团队拥有的对象也算作一个团队，达到上限后会被拒绝。

当分派出去的工作正在进行，或所要求的东西仍未完成时，`divide` 结束管理者的轮次；两者都没有时，轮次继续，让管理者能够交付。轮次已结束的 agent 不占用在线 agent 的名额。在以下情况下，管理者会连同它的整个对话被带回：它的所有子任务都已完成；某个子任务停止、无法启动、被用户停止或无法按要求完成；作为其整个目标的那一个子任务其实是好几件工作；设置 `missesBeforeWayOut` 时，连续这么多个评判者都判某个子任务的同一个结果未达成；以及它的某个 worker 的对话每次被压缩成摘要时。然后它可以再次调用 `divide`：没有被它指名的子任务继续进行，`replaces` 把一个子任务的工作交给新的子任务，与 `of` 一起使用时交给另一个团队，`enough` 把一个子任务视为已完成，包括评判者认为仍未达成的部分；还没有评判者看过的子任务不能这样处理，会被拒绝。

任务其实是好几件工作的 worker 会把这一点交付出去，由一个团队带着该 worker 的发现接手任务。如果该任务就是管理者的整个目标，它会回到管理者那里，由管理者自己分派各件工作。在这两种情况下，以及当 worker 表示其任务无法按要求完成时，它自己分派出去、仍在进行的工作会结束。无法开设团队时，任务留在该 worker 那里，它雇用的 agent 继续工作；它会被告知用 `hire` 把每件工作各交给一个 agent，或者在它之下没有剩余层数时，逐件自己完成。雇用他人的 worker 继续做自己的部分，并就每个受雇 agent 收到一条消息。在最后一层，`hire` 会被拒绝；使用该 worker 所雇用、仍在工作的 agent 的名称时也是如此。

一个分派方同时在工作的子任务最多 `teamSize` 个，其余子任务等待。树处于在线 agent 上限时，启动和消息排成一队，每隔 `slotWaitMs` 重试队首的一个：还没有人看过的请求排在最前，然后是第一个任务的工作，然后是用户各个请求的工作，按它们到来的先后排列。在每一类之内，评判者先于被带回的 agent，被带回的 agent 先于新的子任务；新的子任务中，被最多其他子任务使用的先启动。队列中的任何内容都不会被丢弃。

<a id="lines-of-the-user"></a>
### 用户的各行话

计划处理期间，用户写给第一个 agent 的一切都会作为一行话被接收。一行话可以作为命令输入、作为普通消息输入，或作为文件写入 [`messagesDir`](#messages-from-outside)。

| 一行话 | 效果 |
|---|---|
| `/new-team <what you want>` | 立即开设一个带有自己管理者的请求。如果内容只是正在做某个子任务的 worker 的全名（如 `PAGE.md` 所示）且没有图片，则结束该 worker 的工作，改为给该子任务一个团队，即使已达到 `teams` 下的上限；没有剩余层数可以开设团队时，回答会说明这一点，且什么都不改变。 |
| 任何普通的话 | 效果相同；管理者也可以把它们转给正好在做这件事的 agent，或只作出回答。在 `/new-team` 之后，这样的处理会被退回给管理者一次，它再次这样说时就被接受。 |
| `/stop <team, agent or number of a request>` | 结束对它以及它内部一切内容的工作；对用户的请求，还会结束其 agent 向他人要求的内容。如果该请求已由一个正在工作的 agent 一并处理，它的内容会从该 agent 的任务中去掉，该 agent 继续处理其余部分。被停止团队的目标保持结束，在继续的运行中也是如此；之后关于其对象的一行话会像其他话一样被处理。指名计划目标的管理者时，其团队的目标列表在该目标处结束：之后的目标也不会启动，直到被召回的规划者再次提交计划，并由一个全新的管理者得到该目标。分派出被停止子任务的一方会被告知，只由该子任务涵盖的预期结果算作被略去；如果该子任务就是其分派方的整个目标，则该目标或请求结束。 |
| `/accept <team, goal, number of a request, or the manager of one of them>` | 不经评判者，把该管理者现有的成果视为已完成。它仍然必须能与其他部件组合在一起。目标写作 `<team>/<NN>`；有几个管理者为一个团队工作时，指最后启动的那一个。它正在工作的子任务会结束，它的轮次会被中断。单个子任务不能这样接受，没有人在做的内容也不能。 |
| `/answer <number of a post> <your answer>` | 回答一个帖子，通常是等待用户的帖子。提问的 agent 已经完成时，该回答交给现在承担这项工作的管理者；没有这样的管理者时，它会作为关于提问者所做对象的请求被处理。 |

请求的管理者名为 `request-<number>`，之后的名为 `request-<number>-<k>`；子任务名为 `<name of its giver>/<name of the piece>`，从得到该名称的第二个 agent 起后面加上 `-<k>`，例如从 worker 手中接过该子任务的团队的管理者；各行话使用这些全名。没有计划在处理时，这四个命令会被拒绝，并附上说明这一点的文本。在第一个 agent 编写计划期间输入、且没有被它读到的普通消息，会在计划开始处理后被接收。

原话保持不变，并被拆成句子，每个句子都是该请求的一个预期结果，因此每个句子都由评判者负责检查。请求的管理者开始时会得到这些话、图片、各个团队及其部件和正在做它们的 agent，以及最近的请求和它们后来怎样了。它首先调用 `take_on`：`thing` 指名一个团队或一个新名称，`with` 把这些话转给正在工作的 agent，`answer` 结束一个只是提问的请求。用户的请求被转交后，在评判者接受该 agent 的任务所属的整体之后才算完成。`stops` 中指名的团队、agent 和请求会先被结束，只有用户的话才能要求这样做；用户在更晚的话中对该团队提出的要求会继续进行。管理者在那里所说的内容会立即出现在 `PAGE.md` 上。位于另一个团队部件内部的对象（`within`）会得到该团队内部的一个团队，以及一个以外层部件最新版本的副本为起点的文件夹；外层部件还没有版本时，以外层团队工作所在文件夹的副本为起点；在没有 `WHOLE.md` 的计划中，它没有自己的文件夹。`holds` 中指名的句子会写入 `rulesFile` 的标题 `## What holds for all work` 之下，并告诉每个正在工作的 agent；如果组合配置为把该文件给 agent，之后启动的 agent 会把它作为项目指令读取。`replaced` 中指名的句子会从正在处理先前请求的每个 agent 的预期结果中移除（并告知它们），也会从 `rulesFile` 中移除，因为以较新的话为准；任务的文本保持原样。所有句子都被替代的先前请求会结束，除非其管理者还一并处理着另一个请求：此时该管理者继续处理它一并接下的话。

如果用户的一个请求的所有管理者都已停止，或者其管理者表示它无法按要求完成，该请求会连同原因在 `PAGE.md` 上回到用户那里。agent 提出的请求会回到该 agent 那里，只有当该 agent 不再工作时才会列在 `PAGE.md` 上。

### 帖子

`post` 写入一个人人都能读取的列表，插件把每个帖子带给它所涉及的一方。问题（`wants: answer`）交给正在做相关对象的 agent；没有这样的 agent，或该 agent 没有回答就结束轮次时，由一个全新的 agent 在文件和记录中查找答案并引用出处。需要的东西（`wants: thing`）会成为给拥有该对象的团队的请求，或由那里正在处理这类请求的管理者一并处理；没有团队拥有它时，该请求的管理者用 `take_on` 说明它是什么，并可以为它开设一个团队。它就绪时会告知提出者；如果提出者那时已经完成，则由现在承担这项工作的 agent 把它放进去，或由一个单独的请求来完成。只有用户才能说明的事情（`wants: user`）会一直列在 `PAGE.md` 顶部，直到用户用 `/answer` 回答、另一个 agent 回答，或提问者的工作被结束或交给了别人；其间提问者会被告知先自行决定。发现（`wants: nothing`）交给正在做该对象的 agent；最多 `shown.posts` 条发现会成为之后开始做它的每个 agent 第一条消息的一部分，其他 agent 回复最多的排在最前。发帖的 agent 继续工作；已结束轮次的 agent 由答案带回。

### 交付与评判者

第一次调用 `handover` 返回预期结果，并要求制作者自己检查成果。第二次调用加上 `check`，每个预期结果一项：`met`、`not met` 或 `cannot be judged from here`。`not met` 的一项会把制作者送回工作，并计为一次未达成，除非它对应的是制作者自己在分派时说明没有人做的结果。否则成果交给评判者，制作者的轮次结束；评判者的发现会把它带回。每次交付都要经过这两次调用，在得到评判者的发现之后也是如此；只有用户用 `/accept` 接受的成果在第一次调用时就被接受。调用者分派出去的工作仍在进行时，不接受交付。`/new-team` 请求的管理者如果没有分派任何内容，会在其交付被接受之前被要求再看一遍，仅此一次。

评判者是 `judge` 角色的全新 agent。它得到用户任务的原文以及用户此后要求的内容、项目、制作者的任务和预期结果、成果在哪里，以及之前的版本。它不会得到制作者的说明：只有当评判者交出自己列出的、用户会退回的内容之后，`maker_account` 才给出该说明。然后评判者对每个预期结果说明它是已达成、未达成，还是无法从它查看的位置评判。

- 没有任何结果未达成，至少有一个已达成，且评判者没有表示之前的版本更接近所要求的内容：任务完成。评判者无法从那里判断的内容会告诉分派任务的一方；对计划目标或用户的请求，它会一直列在 `PAGE.md` 上，直到运行结束。
- 有结果未达成：制作者根据发现继续工作。如果评判者表示该版本应当取代现有的版本（在还没有任何版本时也是如此），它仍然会进入整体。从那时起，它就是该部件最新的已接受版本，尽管任务仍未完成。
- 一切都已达成，但评判者表示之前的版本更接近所要求的内容：该版本不进入整体，计为一次未达成，并要求制作者把丢失的内容找回来。
- 从评判者查看的位置什么都无法判断：不接受任何内容，并要求制作者确保成果能在它所说的位置打开。

没有给出有效报告的评判者之后会再启动第二个；第二个也没有给出时，制作者会被告知什么都没有决定。如果评判者查看期间任务的预期结果发生了变化，制作者会被告知评判者的发现，并再次交付。

从第 `missesBeforeHint` 次未达成起，评判者的发现，以及对带有 `not met` 一项的自查的回答，会加上建议：说明该任务是好几件工作；如果制作者是管理者，则建议它重新分派任务。一个分派方的各个子任务的交付同时共享 `judgeSeats` 个评判者，为同一个团队工作的所有管理者的交付也是如此。

设置 `missesBeforeWayOut` 后，当连续这么多个评判者都判同一个预期结果未达成时，分派任务的一方也会得到通知：可以重新分派的分派方；为计划目标召回的规划者；或对请求而言，通过 `PAGE.md` 通知用户，或通知正在等待所要求东西的 agent。制作者继续工作。

### 任务未完成就停止的 agent

在任务未完成、且没有任何它所等待的内容正在到来时结束轮次的 agent，会收到一条通知被送回任务，连续最多 `idleNudges` 次。当它的某个子任务正在工作、评判者正在处理它的交付，或它在帖子中提出的问题或需要仍未解决时，agent 处于等待状态；向用户提出的问题不算在内。通知用完后，该 agent 算作已停止，无法启动的 agent 也是如此：分派方收到它最后写的内容或原因，计划目标或请求交给下一个管理者，直到已有 `goalAttempts` 个管理者处理过它。只要还没有别人承担该任务，一条消息就会把已停止的 agent 带回任务；如果它是某个计划目标或请求的管理者，该目标或请求也随之重新进入工作状态。

任务仍在自己手中、且后台命令仍在运行的 agent 会让轮次保持打开，直到命令结束或有消息发给它，因为被收起的 agent 会失去它的命令。每隔 `commandCheckMs`，它会被告知命令仍在运行，如果该命令是服务器或已不再需要就把它结束。agent 交付时，它的轮次照样结束，它的命令也随之结束。当每个名额都被这类只是在等待他人、且已被告知过一次其命令的 agent 占用，而另有 agent 在等待名额时，等待时间最长的那个 agent 的轮次会在 `stillMs` 之后被结束，它的命令也随之结束。

在提供方自己的重试之后仍无法请求到模型的 agent 会保留它的任务和对话。经过 `outage.pauseMs` 后，它会被要求继续；此后每次失败，等待时间加倍，最多为十倍，并且当没有任何模型应答时，`PAGE.md` 会说明从何时开始。在这种停顿期间到达的消息会立即尝试；如果那时模型仍无法请求，这次尝试不计入次数。它最多连续被再次要求 `outage.times` 次，在下一次失败时算作已停止；如果请求因其内容而被拒绝，例如对话过长，则立即算作已停止。对于评判者、规划者或查找信息的 agent，则在同样的停顿之后启动一个全新的来代替。

当有任务未完成、而 `stillMs` 内没有任何 agent 在工作时（因为子任务彼此循环等待，或所要求的东西永远不会到来），等待者中最底层的 agent 会被告知这一点，并在没有该内容的情况下继续。经过 `idleNudges` 条这样的消息后仍不继续的 agent 会被停止。

当某个 agent 的对话被压缩成摘要后，插件会再次逐字给出用户的原话、它的任务及其预期结果。

### 目标列表与被召回的规划者

计划团队的目标构成一个列表，按顺序处理，每个目标交给一个名为 `<team>-<NN>` 的全新管理者，团队 id 中的每个 `/` 写作 `-`，之后的管理者名为 `<team>-<NN>-<k>`，`k` 在计划的整个生命期内从 2 开始计数；超过 32 个字符的名称会失去其开头部分。计划目标按以下顺序启动：制作整体的团队的第一个目标，然后是 `needs` 全部达成的目标，然后是其余目标。`gating.needs: true`（默认值）时，目标等待它需要的每个目标；等待某个不会有人达成的目标的列表会以该原因结束。`goalsAtWork` 限制同时在工作的计划目标数。

当有列表结束，或某个目标按 `missesBeforeWayOut` 算作卡住时，会启动一个全新的规划者，并给它用户任务的原文、用户最近的请求、计划的进展情况、各个团队及正在做它们的 agent，以及计划及其记录的路径。它可以添加目标或团队，改写或拆分未达成的目标，或删除目标文件来放弃它，然后调用 `submit_plan`；没有调用就结束的规划者不改变任何东西。再次提交但未通过检查的计划会以 `PLAN_INVALID` 被拒绝，规划者可以修正后再次提交。如果文件在通过检查之后又被改动，并在规划者结束后未通过检查，这些问题会追加到 `results/PLAN-PROBLEMS.md`，现行计划保持不变。一次运行中最多召回 `replans` 个规划者。

规划者修改之后，每个在最后一个目标之前就结束的列表会以一个全新的管理者继续，用户停止的列表除外。正在工作的目标被规划者改动或删除时，其管理者结束（如果评判者正在处理它的交付，则在裁决之后），被改动的目标得到一个全新的管理者；只有空格和换行不同的目标保留其管理者。管理者表示无法完成的目标，在规划者查看之前不会再次尝试。提前结束、且不会有规划者查看的列表会作为等待用户的内容列在 `PAGE.md` 上。

### 整体及其部件

`WHOLE.md` 声明整体。front matter `owner:` 必填，指名制作整体的团队，它直接位于 `teams/` 之下。`join:` 是把所有部件组合起来的命令，`open:` 说明人如何打开该整体。正文说明整体是什么，制作或评判部件的每个 agent 都会得到它。`requireWhole: true` 会拒绝没有 `WHOLE.md` 的计划。此时每个 `TEAM.md` 都在 `part:` 中指名其团队工作所在的那一个文件夹，从运行文件夹写起；它不能是绝对路径、不能是或离开运行文件夹、不能与其他团队的部件重叠，也不能是、包含或位于 `partsDir`。制作整体的团队的第一个目标不能有 `needs`。`start:` 行会被拒绝，拒绝文本说明 `join:` 必须做什么。

团队每次交付时，其管理者工作所在的文件夹会被复制到 `<partsDir>/<team>/<n>/`，副本被设为只读。对于直接位于 `teams/` 之下的团队，合并命令随后在 owner 文件夹的最新版本中运行，所用的 shell 带有两个变量：

- `PARTS` 指名一个文件夹，其中以团队名称存放直接位于 `teams/` 之下的每个团队的部件副本：所交付的版本，以及其他每个部件最新的已接受版本；还没有已接受版本的部件尚不在其中。命令可以改动其中的内容。位于另一个团队内部的团队的部件不在其中；它随外层部件进入。
- `WHOLE` 指名一个空文件夹，命令把整体放入其中。命令的成果只写入那里。

命令为每个进入整体的部件打印一行 `joined <team>: <what came in>`，并在各部件无法组合时失败。随后评判者在 `<partsDir>/whole/<n>/` 中查看整体；文件夹中没有任何文件、且命令也没有提到的部件，在没有整体的情况下接受评判。有三种结果不会启动评判者：

- 命令失败、没有把任何内容放入 `WHOLE`、运行时间超过 `joining.timeoutMs`，或不再带入先前已进入的某个部件。制作者收到其输出的末尾部分，最多 `joining.outputChars` 个字符，并计为一次未达成。制作整体的团队的新版本必须带入每个已有版本的部件，以及每个因为命令先前没有带入而在等待的部件。
- 命令没有提到所交付的部件。制作该命令的一方会得到输出（如果那里没有 agent 在工作，则作为一个请求），该交付等待。同一部件的这类请求达到 `goalAttempts` 个之后，或用户停止这样的请求时，等待的管理者算作已停止，不再有下一次尝试。
- 工作文件夹不存在或是一个链接。制作者会被告知，并计为一次未达成。

在有 `join:` 的计划中，直接位于 `teams/` 之下的其他团队的交付要等到制作整体的团队有了已接受版本，而该团队中要求过这样一个部件的 agent 会被告知它在此之前位于何处；如果它的目标都已结束却没有这样的版本，且没有人为它工作，等待的管理者算作已停止。如果评判者查看期间另一个部件进入了整体，命令会在该版本进入之前再运行一次。如果同一部件的另一个版本先进入，制作者会被送回，把自己的工作转移到那个版本上，这不计为未达成。

该命令由 agent 编写，并以第一个 agent 的沙箱策略运行：第一个 agent 的命令可以做的，它都可以做。

`<partsDir>/<team>/current` 始终指向最新进入整体的版本，`<partsDir>/INDEX.md` 列出每个部件及其版本和使用它的团队。有 `join:` 时，`<partsDir>/whole/current` 指向它所进入的整体；没有时，不存在 `<partsDir>/whole/`，制作整体的团队的最新版本就是整体。部件中以完整路径指向同一部件内文件的链接，在副本中变为相对链接，因此版本不会随着它的来源文件夹而改变。超出最新 `versionsKept` 个的版本会被删除，但此前最新的版本和评判者正在查看的整体中的版本除外。使用某个部件的团队的管理者会得到新版本的通知，在 `uses` 中指名该团队的每个子任务也是如此。位于另一个团队内部的团队的新版本会成为给外层团队的请求，由外层团队的评判者检查它是否已被纳入；在此之前，外层部件保持原样。

管理者在团队的 `part` 中工作；当另有 agent 在那里工作，或团队已有接受的版本而别人在那里留下了未被接受的工作时，则在名为 `<part>-g<goal number>` 或 `<part>-r<request number>` 的副本中工作；已接受的成果始终是 `<partsDir>/<team>/current`。由请求开设的团队，其文件夹建在外层团队的部件旁边，或制作整体的团队的部件旁边。

### 占用大量资源的命令

`heavy` 指名需要占用机器大量资源的工具调用，例如渲染器、证明检查器或浏览器。每个这样的调用都等待 `heavy.count` 个名额中的一个；空闲内存低于 `heavy.freeMemoryPercent` 时，除第一个之外都不会启动。合并命令也占用一个名额，并且最先得到名额；之后先轮到用户较早的一行话的工作，同一行话之内评判者先于制作者。在后台继续运行的命令会保留其名额，直到结束；第一个 agent 的除外，因为它在等待计划的工作完成时无法结束自己的命令。两个这样的命令之间至少相隔 `heavy.pollMs` 启动，除非最后启动的那个已经结束，因为刚启动的命令还没有占用它的内存。只有在 macOS 和 Linux 上才能得知空闲内存有多少；在其他系统上只有数量限制起作用。未设置时，任何调用都不等待。

```yaml
heavy:
  count: 5
  commands:
    - { tool: '^bash$', command: 'blender|lake build' }
    - { tool: '^browser_' }
```

### 评判者能看到的此前内容

- 设置 `pictures`（该运行得到的图片所在的绝对路径文件夹）后，每个管理者、worker 和评判者都会得到其中图片文件的名称，评判者还被要求也按成果与这些图片放在一起时的样子来评判。
- 设置 `judgePictures.keep` 后，评判者可以指名它拍下的图片以及能展示成果的其他文件，合计最多这么多个。它们会被复制到 `results/pictures/<team>/<agent>/<review>-<reached|open>/`，同一个 agent 的下一个评判者会得到它们的位置；该团队其他 agent 的评判者只会得到该团队最新的、保存有这类文件的已接受成果的文件位置。图片可以从任何路径保存，其他文件只能从工作目录内部保存；不存在的文件或大于 `judgePictures.maxBytes` 的文件会被略过，并在该 agent 的记录中注明。
- `results/USER.md` 保存用户看到成果之后所说的话。它所涉及的团队及其内部团队中之后启动的每个 agent 和评判者都会得到它，除非设置了 `limits.userChars`，否则完整给出。

<a id="messages-from-outside"></a>
### 外部消息

设置绝对路径文件夹 `messagesDir` 后，插件每 `messagesPollMs` 毫秒查看一次该文件夹，并按名称顺序接收每个新的 `*.json` 文件。先以另一个名称写文件，写完后再重命名。

- `{ "text", "pictures"? }` 是用户的一行话。`pictures` 列出路径，可以是绝对路径，也可以从该文件夹写起。对它做了什么写在 `delivered/<file>.answer.txt` 中。在计划开始处理之前，该文件保持原位。
- `{ "to", "text" }` 是发给具有该名称或会话 id 的 agent 的消息，作为来自用户的消息投递。如果此时已由别人承担该 agent 的任务，消息会交给现在承担该任务的 agent，`delivered/<file>.answer.txt` 会说明这一点。`"verdict": true` 标记用户看到成果之后所说的话：它们还会保存在 `results/USER.md` 中，关于 `"about"` 指名的团队；`"about": "whole"` 时关于每个团队；否则关于收到消息的 agent 的团队；该 agent 没有团队时，则关于每个团队。没有计划在处理，或 `about` 指名的团队不存在时，这样的消息会移到 `failed/`，且不投递任何内容。

每个文件都会被移到 `delivered/`，或移到 `failed/` 并旁附一个说明原因的 `<file>.error.txt`。

### 继续已停止的计划

`continuePlan: true` 时，第一个 agent 不写计划，也不从本插件获得任何工具。它收到任务时，插件读取计划文件夹，从计划停下的地方接着处理，不为该 agent 发起模型请求。`results/STATUS.md` 记录为已达成的目标保持已达成；其他每个在其列表中排在下一个的目标和每个未完成的请求都得到一个全新的管理者；用户停止的团队或请求保持停止，而用户只停止了其管理者的目标会得到一个全新的管理者。没有评判者裁决过的版本会被删除。用户在开始时提出的要求从 `results/TASK.json` 读取；在继续的运行开始时给出的其他话会单独开设一个请求。当计划未通过检查时（例如在规划者修改到一半时停止），使用该修改之前的计划，未通过的文件被移到 `results/plan-unread-<n>/`，每个 `MATERIAL.md` 保持其团队所写的内容，`PAGE.md` 会说明这一点；写到一半但能通过检查的修改会按原样处理。没有这种副本且未通过检查的计划以 `PLAN_INVALID` 结束该轮次，没有相符记录的计划以 `PLAN_NOT_CONTINUABLE` 结束。没有任何事情可做时，第一个 agent 的轮次以 `blocked` 结束。

没有 `continuePlan` 时，在先前处理过的文件夹中提交的计划从每个列表的第一个目标开始。未完成的请求、用户停止或接受的内容，以及 `partsDir` 中的版本都不会被接续，之后继续新计划时也是如此；先前的帖子会被再次读取，请求、帖子和版本的编号继续递增。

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

角色可以加上 `provider` 和 `model` 来固定其模型；没有它们时，启动的 agent 沿用其父级的模型。第一个 agent 以其启动时的组合运行，因此 `planner` 作用于被召回的规划者。`answerer` 是查找答案的角色，默认与 `judge` 相同。`withhold` 指名其他插件的工具，该组合中的任何 agent（包括第一个 agent）都看不到它们；由 agent 自己的作用域注册的工具不会因此被隐藏。

本插件需要 `tools`、`subagents`、`workingDirectory`、`goals` 和 `shell` 服务。请把 subagent 运行时的 `maxDepth` 设为 3 或更大：设为 2 时，每个子任务都交给一个 worker，且没有 worker 能够雇用他人。当组合中有 [`dsh-commands`](../../interaction/commands/README.zh.md) 的命令注册表时，会注册用户的四个命令。

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-planned-teams)列出每个字段及其默认值和约束。加载会拒绝：有 `provider` 而没有 `model`（或反过来）的角色，两个同名的工具，不是绝对路径的 `messagesDir` 或 `pictures`，不是已存在文件夹的 `pictures`，是绝对路径或离开工作目录的 `partsDir` 或 `rulesFile`，以及 `heavy.commands` 下无法编译的正则表达式。

### 失败

下列每个失败都作为引发它的那次调用的错误到达模型。设置 `continuePlan` 时，`PLAN_PROVIDER_UNAVAILABLE`、`PLAN_PROVIDER_UNSUPPORTED`、`PLAN_INVALID`、`PLAN_NOT_CONTINUABLE` 和 `PLAN_RUNNING` 改为结束第一个 agent 的轮次；错误码在 `agent/error` 事件中，Session 日志中只有消息文字。

| 错误码 | 何时 |
|---|---|
| `PLAN_PROVIDER_UNAVAILABLE` | 配置的 subagent 提供方未注册。 |
| `PLAN_PROVIDER_UNSUPPORTED` | 提供方不支持 agent preset 选择、深度上限或供评判者使用的结构化输出，继承父级上下文，或在某个角色指名模型时不支持模型选择；或者 subagent 运行时允许的 agent 层数少于两层。 |
| `PLAN_INVALID` | 计划文件夹未通过检查；错误列出每个问题及其文件。 |
| `PLAN_NOT_CONTINUABLE` | 设置了 `continuePlan`，而 `results/STATUS.md` 没有记录与计划相符的进展。 |
| `PLAN_NOT_PLANNER` | 规划者以外的 agent 调用了 `submit_plan`。 |
| `PLAN_RUNNING` | 在另一个计划处理期间提交了计划，或要继续一个计划。 |
| `PLAN_DIVISION_INVALID` | `divide` 或 `hire` 要分派的内容有问题，调用者的任务已结束或正由评判者处理，或者在 `hire` 的调用者之下无法启动任何 agent；错误列出每个问题，且没有分派任何内容。 |
| `PLAN_REQUEST_OPEN` | 请求的管理者在 `take_on` 之前调用了 `divide` 或 `handover`，或调用 `take_on` 时内容有需要修正之处，或第二次调用了它；或者带有 `wants: thing` 的帖子要求的是调用者自己的任务，或在不能再开设团队时要求没有任何团队拥有的对象。 |
| `PLAN_POST_UNKNOWN` | 帖子回复了列表中不存在的帖子。 |
| `PLAN_NO_TASK` | 在计划中没有任务的 agent 调用了其中某个工具，或任务已交还或交给他人的 agent 调用了除 `handover` 之外的某个工具；`handover` 会回答该工作已经结束。 |
| `PLAN_CHECK_MISMATCH` | 交付的 `check` 不是每个预期结果恰好一项。 |
| `PLAN_ROOT_UNREAD` | 在其计划处理期间，某个 agent 通过 `messageTool` 写给了无人雇用的 agent。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释插件的各个部分如何协同工作，以及状态保存在哪里；可观察行为已在[使用本包](#use-this-package)中说明。

### 设计理念

可以在独自完成任务和分派任务之间选择的 agent 会独自完成它，因此不向任何 agent 提出这个选择。它只被问到能在每个子任务里看到什么，由程序组建团队。制作成果的 agent 从不决定它已完成，而检查成果的 agent 先查看，再阅读制作者的说法。规划者、用户或 agent 要求的一切都走同一条路：一项带有预期结果的任务、一个管理者、各个子任务、评判者。每条规则只涉及一个分派方及其子任务，或一个团队，因此同一份代码适用于任意规模的树。

### 席位与 agent

插件为每项任务保留一个*席位（seat）*：谁分派了它、它被分成了哪些子任务、它的预期结果、评判者认为其中哪些仍未达成，以及它的状态（`waiting`、`working`、`queued`、`judging`、`accepted`、`stopped`、`replaced`、`returned`）。席位的 agent 来去不定：在本插件使用的投递方式下，轮次结束的 agent 会被收起，由 `ctx.subagents.prompt` 带回。计划目标和请求的管理者、规划者、评判者以及查找信息的 agent 都作为无人雇用的 agent 的子级启动；子任务则在 `ctx.subagents.maintain` 内部作为其分派方的子级启动，它会为这次启动把已收起的分派方带回，而不运行它。

每个席位的任务同时也是其 agent 会话中 `goals` 服务的一个目标。该目标创建时为 disarmed，评判者或用户接受成果时，或请求的管理者只作出回答或转交了原话时完成，agent 停止或其任务交给另一个 agent 时被阻塞，agent 被带回时恢复；它从不处于 armed 状态，因此没有 goal-round driver 会继续该 agent。

### 主循环

`submit_plan` 在自己的调用内部处理计划。循环启动每个可以启动的计划目标，写入 `results/STATUS.md` 和 `PAGE.md`，在有列表结束或目标卡住且仍有召回次数时召回规划者，并等待到有变化为止。没有目标、请求和规划者在工作时，它就返回。其间由一个定时器让进程保持运行，因为所有 agent 可能都在等待名额、内存或用户。

### 状态与记录

各个席位、它们的计数和队列由插件实例保存在内存中，且都不写入会话日志。计划文件夹和部件文件夹保存读者或继续的运行所需要的内容：

| 路径 | 内容 |
|---|---|
| `results/STATUS.md` | 每个计划目标一行：`reached`、`at work (<manager>)`、`stopped: <reason>` 或 `not started`。 |
| `results/<agent name>.md` | 每个管理者和 worker 一份记录：其任务、任务如何分派、其交付、评判者的发现以及其工作如何结束。其子任务的记录位于 `results/<agent name>/` 下。 |
| `results/TASK.json`、`results/task/` | 用户在提交计划之前写给第一个 agent 的内容，以及随附的图片。 |
| `results/EARLIER.json` | 该文件夹中先前的计划给出过的最大请求编号，以及 `partsDir` 下每个位置的最大版本编号。继续的运行不会接续这些编号及更小编号的内容。 |
| `results/plan/` | 最近一次被采用的计划，即运行开始时的计划，或规划者最近一次通过检查的修改之后的计划，以及此后由请求开设的团队。 |
| `results/FOLDERS.json` | 每个工作文件夹保存着部件的哪个版本、它是从什么复制而来的，以及其中有谁未完成的工作。 |
| `results/STOPPED`、`results/TAKEN-AS-IT-IS` | 用户停止的团队，每个附带该停止所适用的最后一个请求的编号；以及用户不经评判者就接受的目标和请求。被停止的请求在其 `STANDING.json` 中保存这一点。 |
| `results/USER.md`、`results/pictures/`、`results/PLAN-PROBLEMS.md` | 用户看到成果之后所说的话、评判者保存的文件，以及在其规划者结束后无法使用的修改后计划的问题。 |
| `posts/<NNNN>-answer/` | 随用户的回答一起给出的图片。 |
| `<partsDir>/<team>/<n>/`、`<partsDir>/<team>/current` | 部件的只读版本，以及指向最新进入整体的版本的链接。进入整体的版本中有一个 `.accepted` 文件；各版本旁边的 `.last` 保存已给出的最大编号，因此不会有编号被给出两次。 |
| `<partsDir>/whole/<n>/`、`<partsDir>/whole/<n>.parts/`、`<partsDir>/whole/current` | 合并命令制作的内容；它所得到的各部件副本，整体可能有指向它们的链接；以及指向最新采用的整体的链接。旁边的 `<n>.joined` 或 `<n>.kept` 指名进入的部件。更早的整体会被删除。 |

整体替换的文件先以第二个名称写入再重命名，各个版本、工作文件夹、新团队的计划文件夹和保存的计划也先以第二个名称建立再重命名，因此被停止的进程不会在真实名称下留下它们写到一半的内容。直接在原处建立的有：图片的副本、供合并命令使用的部件副本、新团队文件夹在 `results/plan/` 中的副本，以及继续的运行放回原处的保存的计划。在 macOS 上，文件夹用 `/bin/cp -c -R` 复制，它在 APFS 上克隆文件；在其他系统上，Node 的 `fs.cp` 请求卷进行克隆，无法克隆时完整复制。部件内部的链接按链接复制。

### 渲染意图

每个工具都呈现通用卡片，标题指明动作，例如 `Give out 3 pieces`、`Hand over` 或 `Post`；`divide`、`hire`、`take_on` 和 `post` 以其主要文本作为原始输入显示。结果呈现通用卡片。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置及其 schema、`submit_plan`，以及下列各部分的接线。 |
| [`src/settings.ts`](src/settings.ts) | 经过检查并填入全部默认值的配置。 |
| [`src/colony.ts`](src/colony.ts)、[`src/seats.ts`](src/seats.ts) | 共享状态：席位、运行、发给 agent 的消息，以及等待空闲名额的队列。 |
| [`src/tools.ts`](src/tools.ts)、[`src/texts.ts`](src/texts.ts) | 各个工具的定义，以及模型读到的每段文本。 |
| [`src/lists.ts`](src/lists.ts)、[`src/order.ts`](src/order.ts)、[`src/standing.ts`](src/standing.ts)、[`src/kept.ts`](src/kept.ts)、[`src/plan.ts`](src/plan.ts) | 目标列表、被召回的规划者、启动顺序、已停止计划的进展、保存的任务和计划，以及读取并检查计划文件夹。 |
| [`src/pieces.ts`](src/pieces.ts)、[`src/division.ts`](src/division.ts) | 把任务分成子任务分派出去和收回任务，以及对分派内容的检查。 |
| [`src/lines.ts`](src/lines.ts)、[`src/requests.ts`](src/requests.ts)、[`src/rules.ts`](src/rules.ts)、[`src/typed-lines.ts`](src/typed-lines.ts)、[`src/attached.ts`](src/attached.ts)、[`src/outside.ts`](src/outside.ts)、[`src/user-notes.ts`](src/user-notes.ts) | 计划处理期间提出的事情、规则文件，以及一行话进入的各种途径。 |
| [`src/board.ts`](src/board.ts)、[`src/posts.ts`](src/posts.ts) | 把帖子带给它所涉及的一方，以及帖子的文件。 |
| [`src/reviews.ts`](src/reviews.ts)、[`src/verdict.ts`](src/verdict.ts)、[`src/stuck.ts`](src/stuck.ts)、[`src/pictures.ts`](src/pictures.ts) | 评判、评判者的报告、连续评判者计数，以及评判者保存的文件。 |
| [`src/whole.ts`](src/whole.ts)、[`src/join.ts`](src/join.ts)、[`src/versions.ts`](src/versions.ts)、[`src/parts.ts`](src/parts.ts)、[`src/folders.ts`](src/folders.ts)、[`src/copies.ts`](src/copies.ts) | 整体、合并命令、部件的版本、`INDEX.md`，以及各团队工作所在的文件夹。 |
| [`src/starts.ts`](src/starts.ts)、[`src/briefs.ts`](src/briefs.ts)、[`src/attending.ts`](src/attending.ts)、[`src/goals.ts`](src/goals.ts)、[`src/commands.ts`](src/commands.ts) | 启动和结束 agent、每个 agent 首先被告知的内容、跟踪它们的轮次、它们的目标，以及它们的后台命令。 |
| [`src/outage.ts`](src/outage.ts)、[`src/stillness.ts`](src/stillness.ts) | 无法请求到模型的 agent，以及检查是否还有 agent 在工作。 |
| [`src/heavy.ts`](src/heavy.ts)、[`src/places.ts`](src/places.ts)、[`src/lanes.ts`](src/lanes.ts) | 占用大量资源的命令的名额、按优先次序发放的名额，以及任务逐个运行的队列。 |
| [`src/page.ts`](src/page.ts)、[`src/showing.ts`](src/showing.ts)、[`src/records.ts`](src/records.ts) | `PAGE.md`、向 agent 展示其中的哪些内容，以及 `results/` 下的文件。 |
| [`src/error.ts`](src/error.ts) | `PlannedTeamsError` 及其错误码。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面涵盖本包所依赖的服务，以及为其工具和配置生成的参考。

- [subagent 子系统](../../../docs/subsystems/subagent.zh.md)——子 agent 如何启动、命名、受限和寻址。
- [subagent 运行时](../../subagent/subagent/README.zh.md)——`ctx.subagents` 服务、它的深度上限和在线 agent 上限。
- [agent preset](../../preset/agent-preset/README.zh.md)——每个角色的 `agentPreset` 如何组合出一个 agent。
- [shell 服务](../../shell/shell/README.zh.md)——运行合并命令的执行器。
- [`tool-hire`](../tool-hire/README.zh.md)——按部署列出的角色雇用、带评审、不需要计划文件夹。
- [工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-planned-teams)——`submit_plan` 的生成描述和 schema。
- [实验状态](../README.zh.md#status)——实验组承诺什么、不承诺什么。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

生成的[工具目录条目](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-planned-teams)展示 `submit_plan`，这是第一个 agent 看到的唯一定义；其描述指名 `planDir` 和 `partsDir`，并说明 `WHOLE.md` 和 `TEAM.md` 的 front matter。[`src/tools.ts`](src/tools.ts) 定义其他工具，它们只存在于插件启动的 agent 的作用域中：管理者有 `divide`、`handover` 和 `post`，尚无对象的请求的管理者另有 `take_on`，worker 有 `hire`、`handover` 和 `post`，评判者有 `maker_account`。名称来自 `tools`。

#### Token 影响

工具可见时，每个请求都会产生固定的 schema 开销。没有 agent 能看到全部定义。

#### KV Cache 影响

只要配置与工具可见性不变，前缀就保持稳定。

### 启动的 agent 的第一条消息

#### 模型看到什么

管理者或 worker 以一条由带标题小节组成的用户角色消息开始，顺序如下：`# What the user asked for, word for word`、`# The pictures`、`# What the user has asked for since`、`# What the user said after seeing the result`、`# Project`、`# Your team`（只有计划目标或请求的管理者才有）、`# Notes`、`# The material, as your team has read it`、`# What others found out`、`# The whole and the parts`、`# What your task is a part of`、`# Your task`、`# What could already be seen inside it`、`# What you use from others`、`# Expected results`；之前有人做过的工作还有 `# Work on this goal before you`（计划目标）或 `# Work on this task before you`（请求或子任务），其中带有评判者的发现和记录的路径；计划目标的管理者还有 `# What your team is told about the material`，它要求编写 `MATERIAL.md`。尚无团队的请求的管理者会在其任务之前得到 `# The things and their teams` 和 `# The latest requests, and what became of them`，并在末尾得到要求调用 `take_on` 的 `# First`；它随 `take_on` 的结果得到关于该对象的小节。对于用户已经接受的工作，`# First` 要求管理者交付已有的内容。没有内容的小节被省略。

#### Token 影响

用户在提交计划之前所写的内容完整给出，用户之后提出的、关于该 agent 的团队或其外层团队的每个请求，其工作所属的请求，以及其管理者一并处理的每个请求，也完整给出；对其他请求和已停止的请求，agent 只得到对所有工作有效的句子。`pictures` 中文件的名称、`WHOLE.md` 的 `open:` 和 `join:` 行，以及分派方在 `what` 之外对子任务所写的内容没有上限；制作整体的团队的管理者会为直接位于 `teams/` 之下的每个团队得到一项。其他小节受 `limits` 或 `shown` 下对应字段的约束；用户看到成果之后所说的话只有在设置了 `limits.userChars` 时才有上限。每个启动的 agent 都要在自己的 preset 中付出一个全新上下文的开销。

#### KV Cache 影响

每个启动的 agent 都有独立的请求缓存。其对话的任何内容都不会进入分派任务一方的请求前缀。

### 工具结果

#### 模型看到什么

`divide` 返回每个子任务由谁做、它成为了团队还是交给了一个 agent，以及管理者何时会再次被调用。`hire` 返回承担该部分的 agent 的名称。`take_on` 返回关于该对象的已知内容。`post` 返回帖子的编号以及它去了哪里。`submit_plan` 在运行结束时为每个团队和用户的每个请求各返回一行；被召回的规划者会立即被告知计划已通过检查并被采用。`handover` 返回带有自查要求的预期结果、该自查中未达成的结果，或结束轮次的回答之一。交给评判者的交付得到的回答是固定的：

##### 交给评判者的交付

```markdown
Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.
```

#### Token 影响

大多数结果只有几十个 token。自查要求会重复预期结果，`take_on` 会加上一次关于该对象的小节。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 发给制作者和分派方的消息

#### 模型看到什么

制作者和分派方读到作为来自用户的消息投递的用户角色消息：评判者的发现和要做的修改，也包括在评判者查看期间发生变化的任务；失败的合并命令及其输出的末尾部分；先进入整体的同一部件的版本；已完成、已停止、未能启动、卡住、被交还、被用户停止或长时间在工作的子任务，以及对它可以采取的做法；该团队所使用部件的新版本；该 agent 要一并处理的请求的原话，或由别人在同一对象上处理的请求的原话；关于该 agent 所做对象的帖子、对它自己帖子的回答，以及它所要求的某样东西：现已就绪、连续几个评判者都判其未达成、其实只是一个问题，或不会到来；对所有工作有效或已被替代的用户句子；不再有任何 agent 在工作；它的模型又可以请求了；以及外部消息的文本，逐字给出。

#### Token 影响

每条消息受它所携带的说明、发现和输出上限的约束；用户的话、外部消息以及它所重复的预期结果完整给出。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 通知

#### 模型看到什么

将要在任务未完成、且没有任何内容正在到来时结束轮次的 agent 会读到一条用户角色消息，其来源 kind 为 `planned-teams`、form 为 `notice`，轮次继续。尚未调用 `take_on` 的请求管理者得到另一条指名 `take_on` 的通知。同样的 form 也用于：关于仍在运行的后台命令的询问、对话被压缩后再次给出的任务原话，以及对第一个 agent 而言，用户输入给它的一行话后来怎样了：

##### 发给任务未完成的 agent 的通知

```markdown
Your task is still open: nothing counts as done until handover has accepted it. Go on with it and hand over when your result meets the expected results. If it cannot be done as asked, hand over that instead, with handover and `cannot`.
```

#### Token 影响

每条通知约六十个 token，连续最多 `idleNudges` 条。每次对话被压缩后，任务的原话会再给出一次。

#### KV Cache 影响

仅追加；新增可见内容位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 评判者

#### 模型看到什么

评判者的第一条消息本身是完整的：每个 agent 都会得到的用户原话、`# Project`、给评判者的备注、`# What the maker was given to do`、对子任务而言带有其他每个子任务第一行的 `# What it is a piece of`、带有制作者略去的内容及原因的 `# Expected results`、`# The material, as the maker's team has read it`、`# The pictures`、`# Pictures and files of this part from before`、对成为版本的交付而言的 `# What the whole is` 以及带有整体和之前版本的 `# Where to look`，以及 `# Where the maker says the result is`。制作者的说明、制作者的自查以及上一次评审作为 `maker_account` 的结果给出。报告以结构化输出的形式捕获，对每个预期结果给出一条发现，并给出要做的修改、依据、该版本是否比之前的更接近，以及在设置 `judgePictures.keep` 时要保存的文件。

#### Token 影响

每个评判者都要付出一个全新上下文的开销。用户的原话完整给出，任务、说明、发现和材料受 `limits` 约束。

#### KV Cache 影响

每个评判者都有独立的请求缓存，并在给出报告后被 dispose（资源释放）。

### 查找信息的 agent 与被召回的规划者

#### 模型看到什么

查找答案的 agent 以 `# The question`、`# What is being made`、`# Where to look` 和 `# Your answer` 开始，并以结构化输出的形式报告答案。被召回的规划者以 `# What was asked for, word for word` 开始，然后是带有最近 `shown.requests` 个请求（经过缩短）的 `# What the user has asked for since`、`# Where the plan stands`（每个已结束的列表，以及目标卡在其上的每个预期结果，各一行）和 `# The things and who is at work on them`，然后是计划及其记录的路径，以及它在调用 `submit_plan` 之前可以改变什么，和改动正在工作的目标的文件会带来什么结果。

#### Token 影响

每有一个问题没有得到正在工作的 agent 的回答，就付出一个全新上下文；每次召回也付出一个，一次运行中最多 `replans` 次。

#### KV Cache 影响

每个都有独立的请求缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明本包尚不支持什么，或尚未用于什么。它们是当前约束，不是任务积压。

- **尚无使用真实模型的运行用过它**——请求、帖子、程序在团队与 worker 之间的选择以及合并命令都只用脚本化的 agent 运行过。更多或更深的团队能否带来更好的结果，尚未得到证明。
- **第一次划分由规划者决定**——计划以哪些团队开始，只取决于规划者的文件；插件的规则从第一次 `divide` 起适用。
- **子任务里有什么取决于分派方的说法**——插件统计分派方指名的内容，看不到分派方遗漏了什么。只指名一件事的分派方得到一个 worker。
- **反对意见没有自己的途径**——认为某个已接受版本有误的 agent 可以在帖子中提出需要，由该团队作为请求来回应；没有任何途径把一个版本再取出来。
- **人在帖子文件中输入的内容不会被读取**——帖子从内存写出，因此手工加在 `## Answers` 之下的文本会被覆盖。应使用 `/answer`。
- **状态只保存在内存中**——继续的运行根据文件启动全新的管理者；agent 只存在于对话中而没有写下来的内容会丢失。
- **副本没有大小限制**——没有任何机制限制部件的大小；在不支持克隆的卷上，大型部件每个保留的版本，以及每个保留的整体旁边所有部件的副本，都会再次占用其完整大小。
- **`heavy` 之下的命令按调用的文本匹配**——由脚本以其他名称启动的占用大量资源的程序不会被发现。
- **裁决是模型的评判**——除合并命令外，没有任何机制检查评判者的发现，两个评判者可能对同一个成果作出不同的评判。
- **没有录制的会话**——各流程在真实运行时中以脚本化的 agent 测试；没有录制会话快照覆盖模型可见文本。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：尚未决定的开放方向。它明确不具权威性——已交付的行为、限制与既定理由以上文和包代码为准。

开放方向：在分派的每一层都有合并命令；单独可用、放在一起却失败的两个版本；另一个团队希望改变的某个团队的检查；在几分钟内给用户一个答复，说明正在进行的、关于同一对象的工作会怎样；把运行状态保存在会话日志中，以便恢复的会话能够继续它；以及一个录制的会话。

</details>
