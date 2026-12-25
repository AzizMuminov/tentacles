<p align="center">
  <img src="docs/assets/tentacles/octopus.png" alt="Purple pixel-art octopus with a tentacle on each of eight laptop keyboards" width="256">
</p>
<h1 align="center">Tentacles</h1>
<p align="center"><b>An LLM orchestrator built on subagents nested up to 10 levels deep.</b><br>Tentacles is built on top of <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a>, the open-source agent harness developed by DeepSeek AI.</p>
<p align="center">
  <img src="https://img.shields.io/badge/status-work_in_progress-9B5DE5?style=flat-square&labelColor=2A1045" alt="Status: work in progress">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/built_on-DeepSeek_Harness-9B5DE5?style=flat-square&labelColor=2A1045" alt="Built on DeepSeek Harness"></a>
  <img src="https://img.shields.io/badge/agent_tree-up_to_10_levels-9B5DE5?style=flat-square&labelColor=2A1045" alt="Agent tree: up to 10 levels">
  <img src="https://img.shields.io/badge/TypeScript-strict-9B5DE5?style=flat-square&labelColor=2A1045" alt="TypeScript: strict">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-9B5DE5?style=flat-square&labelColor=2A1045" alt="License: MIT"></a>
</p>
<p align="center">
  <a href="#what-tentacles-is">What Tentacles is</a> ·
  <a href="#what-this-repository-adds-to-deepseek-harness">What this repository adds</a> ·
  <a href="#state">State</a> ·
  <a href="#deepseek-harness">DeepSeek Harness</a>
</p>

## What Tentacles is

Tentacles gives one large job to a tree of language-model agents. The tree works like folders on a computer: **a team is a folder, and a worker is a file.** A folder can hold more folders, so teams hire teams, as deep as the job needs. No script decides who is hired or for what; the agents do.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tentacles/folder-tree-dark.svg">
    <img src="docs/assets/tentacles/folder-tree-light.svg" alt="Example of a folder tree held by a pixel-art octopus, the planner. A small town holds a corner house, a street and a garden. The corner house holds windows and a roof, which holds shingles and a chimney. The street holds a road and street lamps. The garden is not opened yet." width="720">
  </picture>
  <br><sub>The town is only an example. Nothing in Tentacles is made for one kind of job.</sub>
</p>

- **Nobody plans the whole tree.** The planner writes down what every agent has to know and hires one team for the whole job. Each folder is opened when its work starts.
- **A separate agent opens the folder.** It says what is in it and does none of the work itself. A worker that finds several things in its file becomes a manager.
- **Whoever hired judges the result.** By default, a fresh planner also looks at the top two levels, and planners can add checks that a result has to pass.
- **The state is in files.** Every team has a JSON file with its goal and state. From outside, you can change a goal, pause or end a team, or hire another one while the agents work.

The name comes from the octopus, which has a central brain and a smaller nerve centre in each arm.

### What this repository adds to DeepSeek Harness

| Part | What it adds |
|---|---|
| [`tool-planned-teams`](packages/experimental/tool-planned-teams/README.md) | The folder tree described above |
| [`tool-hire`](packages/experimental/tool-hire/README.md) | Hiring by fixed roles, with a fresh critic for every result, lists of goals, and `clone`, which starts a copy of the calling agent |
| [Subagent runtime](packages/subagent/subagent/README.md) | Keeps a manager loaded while agents it started still report to it ([rationale](.agents/notes/implemented/architecture/2026-11-29-creators-wait-for-reporting-children.md)) |
| [`web-search-openrouter`](packages/experimental/web-search-openrouter/README.md) | Web search through OpenRouter |
| [`DSH_HTTP2=off`](apps/cli/reference/README.md) | A connection for each request, for runs with dozens of agents on one provider |
| [`idleCloseMs`](packages/experimental/browser-use-playwright-mcp/README.md) | Closes an agent's browser after a set time without use |

### State

Tentacles is work in progress. No shipped profile starts it yet: you set up a run by hand in a `cordis.yml` overlay ([how to configure the teams](packages/experimental/tool-planned-teams/README.md#use-this-package)). The runs so far allowed 10 levels and 64 agents at once; the harness itself defaults to 1 level and 8 agents.

The folder tree has had few runs with real models. Earlier versions built browser games and, from photographs, 3D scenes in Blender. One Blender run used 338 agents over 32 hours, nested up to 3 levels deep.

The rest of this page is the DeepSeek Harness README.

# DeepSeek Harness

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
