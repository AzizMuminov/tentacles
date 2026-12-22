<p align="center">
  <img src="docs/assets/tentacles/octopus.png" alt="紫色像素风章鱼，八条触手各搭在一台笔记本电脑的键盘上" width="256">
</p>
<h1 align="center">Tentacles</h1>
<p align="center"><b>基于 subagent、嵌套最多 10 层的 LLM 编排器。</b><br>Tentacles 构建于 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> 之上，后者是 DeepSeek AI 开发的开源 agent harness。</p>
<p align="center">
  <img src="https://img.shields.io/badge/status-work_in_progress-orange?style=flat-square" alt="状态：开发中">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/built_on-DeepSeek_Harness-4D6BFE?style=flat-square" alt="构建于 DeepSeek Harness 之上"></a>
  <img src="https://img.shields.io/badge/agent_tree-up_to_10_levels-7B4FD6?style=flat-square" alt="agent 树：最多 10 层">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript：strict">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2EA44F?style=flat-square" alt="许可证：MIT"></a>
</p>
<p align="center">
  <a href="#tentacles-是什么">Tentacles 是什么</a> ·
  <a href="#本仓库在-deepseek-harness-之上增加的内容">本仓库增加的内容</a> ·
  <a href="#现状">现状</a> ·
  <a href="#deepseek-harness">DeepSeek Harness</a>
</p>

## Tentacles 是什么

Tentacles 把一项大型工作交给一棵由语言模型 agent 组成的树，而不是交给单个 agent。接到工作的 agent 进行雇用：为工作的一整块雇用一个团队，或为其中一件事雇用一个 agent。团队有自己的负责人，负责人以同样的方式雇用，因此这棵树可以按工作的需要向下生长，直到深度上限；迄今的运行把这个上限设为 10。名称取自章鱼：章鱼有一个中枢大脑，每条腕中各有一个较小的神经中枢。

这棵树按三条规则工作：

- **agent 雇用 agent。** 受雇 agent 以全新的对话启动，第一条消息就是它的任务，雇用方对话中的内容不会传给它。雇用方继续工作，之后以消息的形式读到该 agent 的报告。每个角色可以绑定自己的模型，因此可以由一个模型负责管理，其他模型负责构建。
- **工作由没有做这项工作的 agent 评判。** 受雇 agent 把工作提交给一个全新的 critic（评审者）。critic 逐字读取雇用方写下的任务，并评判成果本身，而不是该 agent 对成果的陈述。它认为有问题的内容返回给做这项工作的 agent，如此进行规定的轮数，之后雇用方收到成果和裁决。
- **由模型决定，而不是脚本。** 没有脚本规定雇用谁、何时雇用、为什么雇用。每条规则只涉及一个雇用方和它雇用的 agent，因此同样的规则适用于任意规模的树。

```mermaid
flowchart TD
    job([Job]) --> root[Agent that receives the job]
    root -- hires a team --> m1[Team manager]
    root -- hires one agent --> a1[Agent]
    m1 -- hires --> a2[Agent]
    m1 -- hires a team --> m2[Team manager]
    m2 -- hires --> a3[Agent]
    a2 -. hands in .-> c{{Fresh critic}}
    c -. what is wrong .-> a2
    c -. result and verdict .-> m1
```

### 本仓库在 DeepSeek Harness 之上增加的内容

| 部分 | 增加的内容 |
|---|---|
| [`tool-hire`](packages/experimental/tool-hire/README.zh.md) | `hire`、`hand_in` 和 `review` 工具。雇用方还可以给出目标列表，各目标按顺序达成，每个目标由一个全新的 agent 负责。配置后，`clone` 工具为调用方启动一个带有一项任务的副本。 |
| [`tool-planned-teams`](packages/experimental/tool-planned-teams/README.zh.md) | 按计划文件夹工作、并在工作进行中继续开设团队的团队。分派一项工作的一方说明其中包含什么：包含两件或更多事情的，程序为它组建一个团队；其他的交给一个工作者；每一层都是如此。`/new-team <你想要的内容>` 在运行中开设一个目标。每份成果都与其他各部分的最新版本合并，并由一个全新的评判者（judge）检查。 |
| [subagent 运行时](packages/subagent/subagent/README.zh.md) | 在某个 agent 启动的 agent 仍要向它报告时保持该 agent 驻留，因此树中间的负责人能收到它们的报告（[决策依据](.agents/notes/implemented/architecture/2026-11-29-creators-wait-for-reporting-children.zh.md)）。 |
| [`web-search-openrouter`](packages/experimental/web-search-openrouter/README.zh.md) | 通过 OpenRouter 搜索 web，供通过 OpenRouter 访问模型的部署使用。 |
| [`DSH_HTTP2=off`](apps/cli/reference/README.zh.md) | 一项启动设置，让每个并发请求各用一条连接，用于几十个 agent 同时调用同一个提供方的运行。 |
| [`idleCloseMs`](packages/experimental/browser-use-playwright-mcp/README.zh.md) | 一项浏览器设置，在一段时间内没有浏览器工具调用时关闭 agent 的浏览器。 |

### 现状

Tentacles 尚未完成。雇用工具、计划团队和 web 搜索是实验性包，没有任何随附的 profile 挂载它们：一次运行要在 `cordis.yml` overlay 中手工组合，其中列出角色、各角色的 agent preset 和模型，以及各项上限。harness 的默认值是深度 1、每棵树 8 个在线 agent；迄今的运行设置 `maxDepth: 10` 和 `maxActiveSubagents: 64`。仓库中还没有用一条命令启动这种运行的 profile。迄今 Tentacles 在两类工作上运行过：根据一段简短的书面任务构建浏览器游戏，同时在工作的 agent 约为 45 个；以及根据一张照片在 Blender 中构建 3D 场景。其中一次 Blender 运行在 32 小时内用了 338 个 agent，嵌套深度最多 3 层。这些运行使用的是计划团队的更早版本；当前版本只用脚本化的 agent 运行过。

本页其余内容是 DeepSeek Harness 的 README。

# DeepSeek Harness

[English](README.md) | 中文

DeepSeek Harness（`dsh`）是由 [DeepSeek AI](https://deepseek.com) 开发的开源 agent harness（智能体框架）。

它构建于**一切皆插件**的架构之上，由 [Cordis](https://github.com/cordiverse/cordis) 驱动，其设计参见论文 [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512)。

文档：[https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## 开发者预览

DeepSeek Harness 处于 _开发者预览_ 阶段，正在快速迭代。**未来将出现破坏兼容性的变更。**

运行本项目前，请阅读[安全说明](SAFETY.zh.md)。

<a id="run"></a>

## 运行

### 通过 `npm` 运行

安装 `Node.js`，然后运行：

```sh
npx @deepseek-ai/dsh web
```

该命令默认会在 `http://127.0.0.1:3080` 启动 Web UI，本机启动时还会用默认浏览器打开页面。通过 SSH 启动时只打印宿主机 URL，因为本地转发地址由 SSH 客户端或编辑器持有。传入 `--no-open` 可仅运行服务器而不打开浏览器。详见 [Web UI 指南](docs/user/guide/index.zh.md)。

<a id="run-from-source"></a>

### 从源码运行

如需从仓库源码运行：

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` 会准备仓库产物。`pnpm dsh web` 会直接使用这些已构建产物，不会重新构建。

## 社区与支持

- 通过 [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions) 提交反馈或 bug 报告。
- 为你的插件仓库添加 [`dsh-plugin`](https://github.com/topics/dsh-plugin) 话题，便于被发现。
- 欢迎加入 DeepSeek Harness 企微群！扫描下方二维码填写入群问卷，小助手会定期发送入群邀请。

<table>
  <thead>
    <tr>
      <th align="center">入群问卷</th>
      <th align="center">微信公众号</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center"><a href="https://trtgsjkv6r.feishu.cn/share/base/form/shrcnIt5twSVdLGD52KJBckGCgg"><img src="https://cdn.deepseek.com/harness/readme/community-wecom-survey.png" alt="DeepSeek Harness 入群问卷二维码" width="180" height="180"></a></td>
      <td align="center"><img src="https://cdn.deepseek.com/harness/readme/community-wechat-official-account.png" alt="DeepSeek Harness 团队微信公众号二维码" width="180" height="180"></td>
    </tr>
  </tbody>
</table>

## 参与贡献

参见 [CONTRIBUTING.md](CONTRIBUTING.zh.md)。

## 开发

请先阅读[开发指南](docs/development.zh.md)与[架构文档](docs/architecture.zh.md)。

`pnpm run dev:web` 会在一个终端里完成构建、启动，并在源码修改时重建 client bundle；`make help` 列出 Web 与 Desktop 对应的 Make target。完整表格见开发指南的「应用命令」一节。

面向 agent：请遵循 [AGENTS.md](AGENTS.md)。

## 引用

Tentacles 构建于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 之上。请引用它所基于的 harness：

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## 许可证

[MIT](LICENSE)

第三方依赖及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
