---
description: "Teams of agents that hire teams: a planner states the rules of a job, each team finds out what its goal is made of when it starts, and every team keeps its state in a JSON file that can be read and changed from outside, for users and maintainers configuring a deep tree of agents."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

English | [中文](README.zh.md)

## Summary

The agent nobody hired is the first planner: it writes what every agent has to know and hires a team for the whole goal. Agents treat the teams as a folder tree: a team is a folder, a worker is a file. Before a team starts, a fresh agent is asked what is in its folder. One agent makes a file; a manager hires for what is in a folder, and each of those begins with the same question. Every team has a JSON file with its goal and state. The package is experimental; no shipped profile mounts it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The plugin mounts once, in the composition of the agent nobody hired, and starts every other agent itself, each from the agent preset of its role: planner, asker, manager or worker. The first agent's turn stays open until no team is left at work.

### When to choose it

Choose this package for a goal that is made of parts which are made of parts again, where nobody should have to divide all of it in advance. For hiring by deployment-listed roles use [`tool-hire`](../tool-hire/README.md); for a single delegation use the [`subagent` tool](../../subagent/tool-subagent/README.md).

### Hiring and dividing

`hire` takes one field, the goal. The program adds the user's words and pictures, the goals above, the rules of the job, the teams beside it and a directory of its own. It starts the question first, unless the goal is for one thing that the answer above it called a file, or the team is at the deepest level the subagent runtime allows. A worker whose file turns out to hold several things calls `split`, is told what they are, and manages the team from then on; a worker that calls `hire` manages it from its first hire on. Both go on with the model of the managers, where one is set. A manager never becomes a worker.

Whoever divides work is told the same few sentences: what belongs together goes into one folder, a file that turns out to hold several things becomes a folder, a crowded folder is grouped into folders of its own, and the tree can change at any time. What is a folder and what is a file in a job goes by examples that the first planner writes before it can hire, in `TEAM-OR-WORKER.md`. For a folder right under the top the question also says that size counts: what makes up much of the whole result is a folder even when it is one thing, and what makes up little of it is a file. The package names no kind of job and sets no number of agents. When an answer calls a goal a folder and names fewer than two things in it, the question is asked again, up to three times in all. The file is read again for every question, so a change to it holds from the next one on.

### States and hand-in

A team is `planning`, `working`, `judging` or `done`. `hand_in` is refused, with names, while a part has nobody on it or a hire is not done. A turn ends with `wait_for`, and with a refused `hand_in` when nothing is left but to wait for hires at work; the next message wakes the agent. A result goes through the checks of the job, then to whoever hired the team, who calls `judge` and says outright whether it is taken or sent back; a fresh planner also looks at the results of the upper `plannerLooks` levels. Whatever is missing sends the team back to `planning` with that as its next aim. An agent is told its goal and state again each time it wakes.

### What planners add during a run

A fresh planner is called for a result it has to look at, a check that keeps refusing a team, a check that fails itself, a stopped team without a manager above it, and words of the user. When it looks at one part, it is also asked to report what it sees wrong elsewhere to the team that joins the parts. It can change `JOB.md`, `TEAM-OR-WORKER.md`, the words for a role, a goal, and the checks. `set_check` adds a shell command that gets `$RESULT`, `$TEAM` and the working directory: exit code 0 lets a result through, 10 refuses it, and anything else counts as a failure of the check, which holds nothing up. A new check is added only after it has refused the example it is said to refuse.

### The colony folder

| Path in `dir` | Written by | Content |
|---|---|---|
| `JOB.md` | planners | What everybody has to know. Every agent gets it whole. |
| `TEAM-OR-WORKER.md` | planners | Examples of what is a folder and what is a file in this job. The question goes by it; every agent gets it. |
| `roles/manager.md`, `roles/worker.md` | planners | Words for the managers or workers of this job. |
| `TEAMS.md` | the program | Every team with its size, and every single worker, each with its state and the first line of its goal. |
| `teams/<name>.json` | the program | One team: goal, state, its next aim, parts, whom it waits for, checks, what is missing, result, folder. |
| `records/<name>.md` | the program | What was handed in, found and changed, in order. |
| `USER.md`, `checks.json` | the program | The user's words, and the checks in force. |

### Changes from outside

With `messagesDir` set, the plugin carries out JSON files put into that folder, and moves each to `delivered/` once the team's file shows the change, or to `failed/` with the reason beside it.

| File | Effect |
|---|---|
| `{"to": "<team>", "text": "…"}` | The user's words for one team; `"planner"` calls a planner with them. |
| `{"team": "<team>", "goal"?, "pause"?, "end"?}` | Changes the goal, holds the team and everybody below it or lets them go on, or ends its work with a reason. |
| `{"hire": "<goal>", "under"?: "<team>"}` | Hires a team, under another one if named. |

### Continuing a stopped run

With `continueRun`, the first turn takes the teams from their JSON files without asking a model: teams that are done stay done, and each other team gets a fresh agent that is told where the work stood.

### Minimal configuration

```yaml
- name: '@deepseek-ai/dsh-tool-planned-teams'
  config:
    planner: { agentPreset: planner }
    manager: { agentPreset: manager }
    worker: { agentPreset: worker }
```

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-planned-teams) lists every field. Load rejects a role with `provider` but no `model` or the reverse, a relative `messagesDir` or `pictures`, and a `dir` or `workDir` that leaves the working directory or holds the other.

### Failures

Each failure reaches the model as the error of its call, or the `failed/` folder when the call came from outside. The codes are documented at [`PLANNED_TEAMS_ERROR_CODES`](src/error.ts).

| Code | When |
|---|---|
| `TEAM_PROVIDER_UNAVAILABLE`, `TEAM_PROVIDER_UNSUPPORTED` | The subagent provider is missing or lacks what the roles need. |
| `TEAM_NO_JOB` | A planner hired before `JOB.md` and `TEAM-OR-WORKER.md` were written. |
| `TEAM_TOO_DEEP` | The caller is at the deepest level and makes its goal itself. |
| `TEAM_CIRCLE` | The team to wait for waits for the caller. |
| `CHECK_LETS_ALL_PASS` | A new check did not refuse its example. |
| `TEAM_FILE_UNREADABLE`, `TEAM_NOTHING_TO_CONTINUE` | `continueRun` found no team it can take up. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Work is divided where it is known: no agent divides more than its own goal, and the question is put to an agent that will not make the thing, so that taking everything on oneself is not its choice. States belong to teams, not to agents: an agent that is gone is replaced and told the state.

### State and records

`src/colony.ts` is the only module that changes a team; agents reach it through tools and people through the folder. It keeps teams in memory and writes each change to the team's file. The Session log holds what each agent was told, through its messages. Agents are put away between turns and brought back by messages. While agents wait for each other and nobody is at work or about to be woken, the program looks every `standstillMs`: after two looks it lets go on what an agent put on hold, or counts whoever left something undone as stopped, which its hirer or a planner is told. A hold set from outside stays until it is lifted from outside.

### Render intent

Every tool presents a generic card: `Hire`, `Judge`, `Change a team`, `Set a check`, `Ask what is in the goal`, `Hand in`, `Wait for a team`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Hooks into agents, tools per role, unload. |
| [`src/colony.ts`](src/colony.ts) | Every change to a team, starting and waking agents, calling planners. |
| [`src/teams.ts`](src/teams.ts), [`src/state.ts`](src/state.ts), [`src/files.ts`](src/files.ts) | A team in memory, its JSON file, and writing and reading the folder. |
| [`src/question.ts`](src/question.ts), [`src/names.ts`](src/names.ts) | The question what a goal is made of, and which part a goal means. |
| [`src/checks.ts`](src/checks.ts), [`src/command.ts`](src/command.ts) | Checks and running them. |
| [`src/outside.ts`](src/outside.ts) | The watched folder. |
| [`src/places.ts`](src/places.ts), [`src/lanes.ts`](src/lanes.ts), [`src/outage.ts`](src/outage.ts) | Free places in the tree, messages in order, models that cannot be asked. |
| [`src/tools.ts`](src/tools.ts), [`src/texts.ts`](src/texts.ts), [`src/settings.ts`](src/settings.ts), [`src/error.ts`](src/error.ts) | Tool definitions, model-visible texts, configuration, error codes. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — how child agents are started, named, limited and addressed.
- [Agent presets](../../preset/agent-preset/README.md) — how each role's `agentPreset` composes an agent.
- [Tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-planned-teams) — the generated tool descriptions and schemas.
- [Experimental status](../README.md#status) — what the experimental group promises and what it does not.

-----

<a id="model-experience"></a>
## Model Experience

### Tools and role texts

#### What the model sees

Planners get `hire`, `judge`, `change_team` and `set_check`; managers and workers get `hire`, `judge`, `change_team`, `split`, `hand_in` and `wait_for`. The system prompt of each role starts with a short text: agents in teams are told that they are one of many, that the colony is a folder tree in which a team is a folder and a worker is a file, that `TEAM-OR-WORKER.md` says by examples what is a folder and what is a file in the job, and where the state of every team is; managers also that what is in their folder is made by those they hire. The asker has only its answer tool, and its system prompt is one short text: sections and runtime context of other plugins are left out, because it looked for the tools they describe. Its question opens by saying that others do the work, gives the goal as words written to them, and ends with the same sentences about the tree.

#### Token effect

A fixed cost on each request. The tool names come from `tools`, and `withhold` hides tools of other plugins.

#### KV Cache effect

Prefix-stable for one role. A worker that becomes a manager gets another role text once, and the model of the managers where one is set.

### Messages

#### What the model sees

The first message of a team holds the user's words, their pictures' paths, the rules of the job, what is a folder and what is a file in it, the goals above, the teams beside it, its own goal, what is in it and the path of its directory. Later turns start with a notice of its goal and state, and changed rules are added once, at the next step. Results, refusals, stops and changes arrive as messages.

#### Token effect

One brief for each agent, bounded by `limits`, and a short notice for each turn.

#### KV Cache effect

Append-only: notices and messages follow the earlier conversation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Few runs with real models** — the flows are covered by scripted agents; runs with real models have been few.
- **How finely a job is divided varies** — it follows the examples the first planner writes. In repeated trials of one job with one model, the trees came out several times larger or smaller than each other.
- **A manager's judgement is a model's judgement** — besides the checks of a job, nothing tells whether a result was opened before it was taken.
- **Two looks can fall silent** — a result that two planners in a row say nothing about counts as taken, with a note in its record.
- **A process that ends in between loses agents** — `continueRun` resumes from the JSON files with fresh agents, not from the agents' conversations.
- **No recorded Session** — no recorded-Session snapshot covers the model-visible text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and non-authoritative. Open directions: whether managers need the planner's model, how many levels planners look at, and a recorded Session of a whole colony.

</details>
