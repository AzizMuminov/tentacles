<p align="center">
  <img src="docs/assets/tentacles/octopus.png" alt="Purple pixel-art octopus with a tentacle on each of eight laptop keyboards" width="256">
</p>
<h1 align="center">Tentacles</h1>
<p align="center"><b>An LLM orchestrator built on subagents nested up to 10 levels deep.</b><br>Tentacles is built on top of <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a>, the open-source agent harness developed by DeepSeek AI.</p>
<p align="center">
  <img src="https://img.shields.io/badge/status-work_in_progress-orange?style=flat-square" alt="Status: work in progress">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/built_on-DeepSeek_Harness-4D6BFE?style=flat-square" alt="Built on DeepSeek Harness"></a>
  <img src="https://img.shields.io/badge/agent_tree-up_to_10_levels-7B4FD6?style=flat-square" alt="Agent tree: up to 10 levels">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript: strict">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2EA44F?style=flat-square" alt="License: MIT"></a>
</p>
<p align="center">
  <a href="#what-tentacles-is">What Tentacles is</a> ·
  <a href="#what-this-repository-adds-to-deepseek-harness">What this repository adds</a> ·
  <a href="#state">State</a> ·
  <a href="#deepseek-harness">DeepSeek Harness</a>
</p>

## What Tentacles is

Tentacles gives one large job to a tree of language-model agents instead of to a single agent. The agent that receives the job hires: a team for a whole part of the job, or one agent for one piece of it. A team has a manager of its own, and that manager hires in the same way, so the tree grows as deep as the job needs, up to a depth limit that the runs so far set to 10. The name comes from the octopus, which has a central brain and a smaller nerve centre in each arm.

The tree works by three rules:

- **Agents hire agents.** A hired agent starts with a fresh conversation whose first message is its task, and nothing of its hirer's conversation reaches it. The hirer goes on working and later reads the agent's report as a message. Each role can be tied to a model of its own, so one model can manage while others build.
- **Work is judged by an agent that did not do it.** A hired agent hands its work in to a fresh critic. The critic reads the task word for word as the hirer wrote it and judges the result, not the agent's account of it. What it finds wrong returns to the agent that did the work, for a set number of rounds, and the hirer then receives the result together with the verdict.
- **Models decide, not a script.** No script lays out who is hired, when, or for what. Every rule concerns one hirer and the agents it hired, so the same rules apply to a tree of any size.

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

### What this repository adds to DeepSeek Harness

| Part | What it adds |
|---|---|
| [`tool-hire`](packages/experimental/tool-hire/README.md) | The `hire`, `hand_in` and `review` tools. A hirer can also give a list of goals, which are reached in order, each by a fresh agent. When configured, a `clone` tool starts a copy of the caller with one task. |
| [`tool-planned-teams`](packages/experimental/tool-planned-teams/README.md) | Teams that work from a plan folder and open further teams while the work goes on. Whoever gives out a piece of work says what is inside it: the program makes a team of a piece with two or more things inside and gives any other to one worker, on every level. `/new-team <what you want>` opens a goal during a run. Each result is joined with the newest version of every other part and checked by a fresh judge. |
| [Subagent runtime](packages/subagent/subagent/README.md) | Keeps an agent loaded while agents it started still report to it, so a manager in the middle of the tree receives their reports ([rationale](.agents/notes/implemented/architecture/2026-11-29-creators-wait-for-reporting-children.md)). |
| [`web-search-openrouter`](packages/experimental/web-search-openrouter/README.md) | Web search through OpenRouter, for deployments that reach their models there. |
| [`DSH_HTTP2=off`](apps/cli/reference/README.md) | A launch setting that gives every concurrent request a connection of its own, for runs in which dozens of agents call one provider at once. |
| [`idleCloseMs`](packages/experimental/browser-use-playwright-mcp/README.md) | A browser setting that closes an agent's browser after a set time without a browser tool call. |

### State

Tentacles is unfinished. The hire tool, the planned teams and the web search are experimental packages that no shipped profile mounts: a run is composed by hand in a `cordis.yml` overlay that lists the roles, their agent presets and models, and the limits. The harness defaults to a depth of 1 and 8 live agents in a tree; the runs so far set `maxDepth: 10` and `maxActiveSubagents: 64`. A profile that starts such a run with one command is not in the repository yet. So far Tentacles has been run on two kinds of job: building a browser game from a short written task, with about 45 agents at work at once, and building a 3D scene in Blender from a photograph. One Blender run used 338 agents over 32 hours, nested up to 3 levels deep. These runs used earlier versions of the planned teams; the current one has been run with scripted agents only.

The rest of this page is the DeepSeek Harness README.

# DeepSeek Harness

English | [中文](README.zh.md)

DeepSeek Harness (`dsh`) is an open-source agent harness developed by [DeepSeek AI](https://deepseek.com).

It is built on an **everything-is-a-plugin** architecture and powered by [Cordis](https://github.com/cordiverse/cordis), whose design is described in [_A Programming Paradigm for Spatiotemporal Composability_](https://arxiv.org/abs/2608.25512).

Documentation: [https://deepseek-harness.github.io/deepseek-harness/](https://deepseek-harness.github.io/deepseek-harness/)

## Developer preview

DeepSeek Harness is in _developer preview_ and iterating rapidly. **THERE WILL BE COMPATIBILITY-BREAKING CHANGES.**

Review the [safety notice](SAFETY.md) before running the project.

## Run

### Run from `npm`

Install `Node.js`, then run:

```sh
npx @deepseek-ai/dsh web
```

The command starts the Web UI at `http://127.0.0.1:3080` by default and opens it in the default browser for a local launch. An SSH launch only prints the host URL because the SSH client or editor owns the local forwarded address. Pass `--no-open` to run the server without opening a browser. See [Web UI guide](docs/user/guide/index.md).

### Run from source

To run from a repository checkout:

```sh
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` prepares the repository artifacts. `pnpm dsh web` uses those built artifacts without rebuilding.

## Community and support

- Submit feedback or bug reports through [GitHub Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions).
- Add the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic to your plugin repository for discoverability.
- Join <a href="https://discord.gg/4MrtZUhpxg">DeepSeek Harness Discord community</a>.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Start with the [development guide](docs/development.md) and [architecture documentation](docs/architecture.md).

`pnpm run dev:web` builds, serves, and rebuilds client bundles on source edits in one terminal, and `make help` lists the matching Make targets for Web and Desktop; the guide's application commands section owns the full table.

For agents, follow [AGENTS.md](AGENTS.md).

## Citation

Tentacles is built on top of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Cite the harness it builds on:

```bibtex
@misc{deepseek-harness2026,
  title={DeepSeek Harness: Everything is a Plugin},
  author={DeepSeek-AI},
  year={2026},
  publisher={GitHub},
  howpublished={\url{https://github.com/deepseek-ai/deepseek-harness}},
}
```

## License

[MIT](LICENSE)

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
