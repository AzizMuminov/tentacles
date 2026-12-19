---
description: "The model-facing hire, hand_in and review tools: hiring agents by deployment-listed role, review of handed-in work by a fresh critic, goal lists and agents started beside the root, for users and maintainers configuring a tree of agents."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-hire

English | [中文](README.zh.md)

## Summary

`hire` starts an agent in one of the roles a deployment lists, each tied to an agent preset and optionally to a model, and returns its name without waiting. `hand_in` gives a hired agent's work to a fresh critic, whose fixes return to that agent until the goal of its task is reached or its review rounds are used up. `review` has a critic judge a result while the work is under way. Goal lists, a judgement of a hirer's whole result, and agents started beside the root are optional. The package is experimental; no shipped profile mounts it.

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

The package registers up to three tools, and the configuration decides which. `hire` exists when `roles` lists at least one role. `review` exists when `review` is set, and `hand_in` exists with it unless `review.handIn` is `false`. A configuration with neither `roles` nor `review` is rejected at load. A plugin instance serves the agents in its registration scope: every role's agent preset mounts an instance of its own when agents in that role are to hire, hand in, or ask for a review.

### When to choose it

Choose this package when a model divides work among agents of a few fixed kinds and each piece of work is judged by an agent that did not do it. For delegation without roles or review, use the [`subagent` tool](../../subagent/tool-subagent/README.md). For a fixed sequence of fresh agents on one objective, use [`ralph`](../tool-ralph/README.md).

### Hiring

The model submits `{ role, name?, task }`. The hired agent starts at once in the role's agent preset with a fresh conversation whose first message is `task`; nothing of the caller's conversation reaches it. The call returns the agent's name and role without waiting, and the agent's report later reaches the caller as a message. The tool texts tell the caller to write to a hired agent with `send_message`, which the [subagent control tools](../../subagent/tool-subagent-control/README.md) provide.

A role that sets `provider` and `model` pins the model of its agents. A role that sets `models` instead gives every model a `weight`, and the role's hires take the models in a fixed repeating order in which each model's share is its weight over the sum of the weights. A role with neither sends no model choice with the start.

Two limits can refuse or delay a hire. With `maxDirectReports` set, a caller that already has that many hired agents at work is refused with `HIRE_SPAN_FULL`. When the subagent tree is at its limit of live agents, the start is requested again every `slotWaitMs` milliseconds, and the call fails with `HIRE_TEAM_FULL` after `maxSlotWaitMs`.

### Hand-in and review rounds

A hired agent submits `{ summary, files, evidence }` to `hand_in`, and the call returns when a critic has finished. The critic is a fresh agent in `review.agentPreset` that returns a structured verdict. It is given the worker's task and every later message from the worker's hirer, word for word as the worker's conversation holds them, the worker's account, the round number, and the verdicts of earlier reviews. It writes its own points for the task, judges each from the result itself, and the goal counts as reached only when every point is. The result's `status` names the outcome:

| Status | When | What follows |
|---|---|---|
| `fix` | The goal is not reached and rounds remain. | The fixes return to the worker in the tool result. The hirer is told at once only when the critic names blockers in the task itself. |
| `accepted` | The goal is reached. | The hirer receives the hand-in and the critic's verdict in one message. |
| `not-reached` | The goal is not reached in the worker's last round. | The hirer receives the hand-in with what the critic still sees wrong. |
| `unreviewed` | Two critics in a row returned no verdict. | The hirer receives the hand-in marked as not reviewed, and no round is used. |
| `no-rounds-left` | The worker hands in after its last round. | Nothing is reviewed and nothing is sent. |

`review.maxRounds` is the number of rounds one agent has. With `review.renewRounds`, an agent has a new set of rounds when its hirer has written to it since its last hand-in was closed. One review of an agent's work runs at a time: a second request while one runs fails with `HIRE_REVIEW_RUNNING`.

`review` takes `{ summary, evidence }` and has a critic look at the caller's result as it stands. For an agent with no hired agents, the critic judges that agent's own work, and the verdict is handed to the critics of its later hand-ins without using a round. For an agent with hired agents, the critic judges the whole result that agent answers for. Only the caller reads the verdict, and it ends no goal.

With `review.judgeTeam`, every accepted hand-in is followed by a second fresh critic that judges the hirer's own whole result against the hirer's own task, and the hirer reads that verdict in the hand-in message. One such judgement runs at a time for one hirer. Hand-ins accepted while it runs are judged together by the next one.

With `review.atEnd` above 0, an agent nobody hired is judged where it would end a turn while no agent of its subagent tree is at work. A critic judges its result as it stands against its task, as `review` does, and is given the agent's closing reply in place of a summary. On "not reached" the agent reads the judgement in a user-role message with the source kind `hire-end` and the same turn continues. On "reached", or where no critic gives a verdict, the turn ends; the missing verdict is logged as a warning. `review.atEnd` is the number of such judgements that keep the agent at work, and the count starts again when the agent's user writes to it.

With `review.picturesDir`, every critic may name the pictures it took of the result and other files it made that show it, at most `review.picturesKeep`; a critic that names none is asked nothing more. After each verdict they are copied to a folder of their own under `review.picturesDir`: `<agent name>/<review number>-<reached|open>/` for an agent's own work and `<hirer name>/whole-<number>-<reached|open>/` for a hirer's whole result, each with a `PICTURES.md` that lists every copy and what it shows. The next critic of the same work is given that folder and is asked to make the same of the result as it is now and open old and new together. A named file that does not exist or is larger than `review.picturesMaxBytes` is left out, and `PICTURES.md` names it when the review keeps another file; the verdict stands. A relative path a critic names is read from the process's working directory; a picture is kept from any path, every other file only from inside that directory. With `review.userNotes`, every critic is also given the content of that file as what the user said after seeing the result: the file as it stands when the critic starts, the end of it when it is longer than `maxHandoffChars`.

### Goal lists

With `goalLists: true`, `hire` takes a required `goals` array beside `task`. The goals are reached one at a time and in order, each by a fresh agent in the hired role. That agent is given its goal, the hirer's `task`, the goals after its own, and an account of each goal reached before it. The agent for the next goal starts when a critic finds a goal reached, in one of two ways:

- The critic accepts the hand-in of the goal's agent.
- With `review.judgeTeam`, the critic judges the whole result of the goal's agent after an accepted hand-in of an agent hired under it and finds the goal reached while no other agent hired by the goal's agent is at work. The goal's agent and every agent hired under it are then stopped, except the agent whose hand-in the judgement followed.

A list stops at a goal that is not found reached, and the hirer's message says so. `goalLists` needs `roles`, and every hired role must mount this plugin with `review`: a list hired into a role without it stays at its first goal.

### Agents beside the root

`partners` lists the names of agents that are started beside an agent nobody hired. When such an agent receives its first message from its user, each partner starts as its child with that message word for word and with the same composition, so it has the same tools and instructions. Each of them, the first agent included, reads in the runtime context of every request who holds the task with it. A partner that cannot be started is named there with the reason, and the plugin logs a warning.

### Copies of the calling agent

With `clone` configured, every agent in scope has a `clone` tool: it starts a copy of the caller with one task and returns the copy's final reply when the copy has finished. The copy begins with the caller's conversation up to the message that made the call, in the caller's preset and model, so a task can be short. Several calls in one message run side by side. `clone.subagentProvider` must name a provider that passes the parent's conversation on, such as `dsh-subagent-fork-in-process` with `cut: step`; a fresh provider is refused. A copy is not hired: it has no hand-in and no review, it counts against the tree's live-agent limit while it runs, and it is disposed when the call returns.

### Counting an agent's own tool calls

`maxOwnCalls` and `ownCallsNoticeEvery` turn on a count of the tool calls an agent makes itself. The three tools of this plugin and the names in `ownCallsFree` are not counted. The count starts again when the agent receives work: a message from its hirer, a message from its user when nobody hired it, or a hand-in that returns fixes. With `maxOwnCalls`, a counted call past the limit fails with `HIRE_OWN_WORK_SPENT`. With `ownCallsNoticeEvery`, a load notice follows the result of every that-many-th counted call, and the result of `hire` carries the same load line.

### Minimal configuration

A plugin without a bundle patch mounts through `cordis.yml` rows. This row registers `hire` with two roles, `hand_in` and `review`:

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

| Field | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | Subagent provider that starts hired agents and critics. |
| `roles` | none | Roles a caller may hire. Each has `id`, `description`, `agentPreset`, and optionally `provider` with `model`, or `models`. |
| `review` | none | Review policy: `agentPreset` and `maxRounds` are required; `provider` with `model`, `judgeTeam`, `handIn`, `renewRounds`, `atEnd`, `picturesDir`, `picturesKeep`, `picturesMaxBytes` and `userNotes` are optional. |
| `review.judgeTeam` | `false` | Judge the hirer's whole result after each accepted hand-in. |
| `review.handIn` | `true` | Register `hand_in`. Set `false` in a scope whose agents nobody hired. |
| `review.renewRounds` | `false` | Give an agent new rounds when its hirer has written since its last closed hand-in. |
| `review.atEnd` | `0` | How many times a critic's "not reached" keeps an agent nobody hired at work where it would end a turn. `0` never judges there. |
| `review.picturesDir` | none | Absolute folder in which the pictures critics take of a result, and other files they make that show it, are kept for the next critic of the same work. Unset: no file is asked for or kept. |
| `review.picturesKeep` | `6` | Most files kept of one review. |
| `review.picturesMaxBytes` | `4194304` | Largest file kept, in bytes. |
| `review.userNotes` | none | Absolute path of a file with what the user said after seeing the result; every critic is given its content. |
| `goalLists` | `false` | Take an ordered `goals` array with every hire. |
| `partners` | none | Names of agents started beside an agent nobody hired. |
| `withholdReview` | `false` | Hide the `review` and `hand_in` tools of an outer instance from this instance's scope. |
| `maxDirectReports` | no limit | Most hired agents one caller has at work at once. |
| `maxOwnCalls` | no limit | Most counted tool calls an agent makes after each time it receives work. |
| `ownCallsNoticeEvery` | no notice | Show an agent its load after every this many counted calls. |
| `ownCallsFree` | none | Further tool names that are not counted. |
| `clone` | none | Register the `clone` tool. `subagentProvider` is required; `toolName` defaults to `clone`. |
| `hireToolName`, `handInToolName`, `reviewToolName` | `hire`, `hand_in`, `review` | Model-facing tool names. They must differ. |
| `maxHandoffChars` | `8192` | Maximum characters of each block handed to a critic or to the agent of a later goal. |
| `maxResultChars` | `16384` | Maximum characters of a `hand_in` or `review` result and of a message to a hirer. |
| `slotWaitMs` | `5000` | Milliseconds between two requests for a live-agent slot. |
| `maxSlotWaitMs` | `120000` | Longest wait for a live-agent slot before one start fails. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-hire) is the exhaustive source for every accepted field. Load rejects a duplicate role id, a role with `models` together with `provider` or `model`, `provider` without `model`, `goalLists` without `roles`, `ownCallsFree` without a count setting, an invalid or repeated partner name, and `withholdReview` together with `review`. `withholdReview` also needs a scoped context, such as the composition of one role's agent preset.

### Failures

Each failure below reaches the model as the error of the call that caused it.

| Code | When |
|---|---|
| `HIRE_PROVIDER_UNAVAILABLE` | The configured subagent provider is not registered. |
| `HIRE_PROVIDER_UNSUPPORTED` | The provider lacks agent preset selection or a depth limit, inherits parent context, lacks model selection for a role or review that names a model, or lacks structured output for a review. |
| `HIRE_TEAM_FULL` | The tree stayed at its limit of live agents for `maxSlotWaitMs`. |
| `HIRE_SPAN_FULL` | The caller already has `maxDirectReports` hired agents at work. |
| `HIRE_NO_HIRER` | An agent nobody hired called `hand_in`. |
| `HIRE_NO_TASK` | The caller's conversation holds no task to judge against, as after a compaction that replaced it. |
| `HIRE_REVIEW_RUNNING` | The caller asked for a review while one of its work was running. |
| `HIRE_OWN_WORK_SPENT` | The caller made `maxOwnCalls` counted calls since it last received work. |
| `HIRE_CLONE_UNFINISHED` | A copy of the caller ended without completing its turn. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the instances of the plugin cooperate, how a review runs, and where state is kept; observable behavior is covered in [Use this package](#use-this-package).

### Design concept

Every rule concerns one hirer and the agents it hired, so the same code serves a tree of any size. The plugin adds no orchestration script: a model decides when to hire, when to ask for a review and when to hand in, and the plugin starts agents, runs critics and delivers messages. A critic receives the task word for word from the worker's own conversation, so a worker cannot restate its task to the agent that judges it.

### Instances and events

Each role's agent preset mounts an instance of its own, so the instance whose `hand_in` an agent calls is often not the instance whose `hire` started that agent. Three events join the instances:

- `hire/goal` asks which goal of a list a hired agent works on. The instance that started the agent answers with the goal and with functions that record the goal as reached and stop its agent.
- `hire/stop` stops the agents one agent hired and every agent hired under them. Each instance stops the agents it started, an agent before the agents under it.
- `hire/busy` asks which of the agents one agent hired are still at work. An agent is at work until its start ends, which includes the time it waits for agents it hired itself.

An instance applies the own-call count and the start of partners only to an agent that sees a tool this instance registered.

### Review flow

`hand_in` reads the worker's task and its hirer's later messages from the worker's model-visible conversation, starts one critic as the worker's child with the verdict schema as structured output, waits for it and disposes it. A critic that ends without a verdict, or returns one outside the schema, is followed by one second critic with the same prompt. The verdict holds the critic's `points`, each with `goal`, `found` and `reached`, the overall `reached`, and the lists `fixes`, `blockers` and `evidence`. A critic that is handed earlier verdicts is told to judge by their points, so that a worker is not sent after different points in each round.

### Whole-result judgement and the end of a goal

The judgement of a hirer's whole result runs as a critic of the worker whose hand-in was accepted, or of the caller that asked for it with `review`. Its prompt carries the hirer's own task, the accepted work, the names of hired agents still at work, and the earlier judgements, which are read back from the hirer's conversation. A verdict of reached ends the goal the hirer itself was hired for only when the hirer holds an open goal of a list, the judgement followed accepted work, and no other agent the hirer hired is at work. The agent above is then told in the hirer's name, the hirer and the agents under it are stopped, the goal is recorded, the agent for the next goal starts, and the result one level up is judged in turn. A judgement an agent asked for with `review` ends nothing.

### State

Review rounds, the agents at work for each caller, running judgements, own-call counts, goal lists and each role's position in its model order are held in memory by the instance that created them. None of it is written to the Session log, so none of it survives a process restart. Tasks, later messages and earlier whole-result judgements are not stored: each review reads them from the conversation.

### Render intent

`hire`, `hand_in` and `review` present generic cards. The call card shows the role, `hand-in` or `review` as its title and the task or summary as raw input.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema and validation, the three tools, the critic prompts, the messages to hirers, goal lists, partners, the own-call count, and the three events. |
| [`src/error.ts`](src/error.ts) | `HireError` and its codes. |
| [`locale/en.json`](locale/en.json) | Plugin title. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the services this package builds on and the generated references for its tools and configuration.

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — how child agents are started, named, limited and addressed.
- [Subagent runtime](../../subagent/subagent/README.md) — the `ctx.subagents` service, its providers, and the limit of live agents.
- [Subagent control tools](../../subagent/tool-subagent-control/README.md) — `send_message`, `wait_agent` and `list_agents`, which this package's texts refer to.
- [Agent presets](../../preset/agent-preset/README.md) — how a role's `agentPreset` composes an agent, including its own instance of this plugin.
- [Tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-hire) — the generated descriptions and schemas of the three tools.
- [Configuration catalog entry](../../../docs/config-catalog.md#deepseek-aidsh-tool-hire) — every accepted configuration field.
- [Experimental status](../README.md#status) — what the experimental group promises and what it does not.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schemas

#### What the model sees

The generated [tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-hire) shows the three definitions for a boot with two example roles and three review rounds. The role list in the `hire` description, the `role` enum and the round count in the `hand_in` description come from deployment configuration, `goalLists` adds a required `goals` array and one paragraph to `hire`, and `maxOwnCalls` adds one more paragraph.

#### Token effect

A fixed schema cost on each request where a tool is visible. The `hire` description grows by one line for each configured role.

#### KV Cache effect

Prefix-stable while the configuration and tool visibility are unchanged.

### Runtime context for agents that hold the same task

#### What the model sees

With `partners` configured, the first agent and each agent started beside it read a required runtime-context contribution that names the others; agents hired later read nothing from it. For `partners: [second]`, where the runtime names the first agent `lead`:

##### First agent

```markdown
You do not hold your task alone. Started beside you with the same task from the user, word for word, and with the same tools as you: "second".
You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.
The user reads your closing message, and not theirs.
```

##### Agent started beside it

```markdown
The task in your first message is the user's, word for word: agent "lead" was given it by the user and passed it on unchanged. You do not hold it alone. Holding the same task, with the same tools as you: "lead".
You do not work for them, and they do not work for you. What one of you decides or changes, the others learn only from a message: write to them with send_message.
The user reads the closing message of "lead", and not yours.
```

#### Token effect

One short contribution joins the user-role runtime-context snapshot of these agents. Unchanged snapshots are not appended again. The contribution is marked required, so runtime-context suppression does not remove it.

#### KV Cache effect

The contribution does not alter the system prompt or the tool schemas. A changed snapshot appends after existing history, which happens when a partner fails to start.

### Tool results

#### What the model sees

`hire` returns one line such as `hired agent mapper; it is working now`, with `on goal 1 of 3` for a list of several goals and the caller's load line when the own-call count is on. `hand_in` and `review` return the critic's verdict as prose: the outcome, what the critic found on each of its points, its fixes or what it still sees wrong, any blockers in the task, what it judged from, and what the caller does next.

#### Token effect

The `hire` result is a few dozen tokens. A `hand_in` or `review` result is bounded by `maxResultChars`, and one arrives for every review round.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Messages to a hirer

#### What the model sees

A hirer reads user-role messages sent in a hired agent's name: a closed hand-in with the critic's verdict and the worker's account, a notice of blockers while the worker goes on, a hand-in marked as not reviewed, the end of a goal on a critic's judgement, and what followed that end. With `review.judgeTeam`, the message about an accepted hand-in also carries the judgement of the hirer's own whole result, and with a goal list it says which goal was reached and whether the next one has started.

#### Token effect

Each message is bounded by `maxResultChars`. A hirer receives one for each closed hand-in, one for each review round in which a critic names blockers, and two when a goal ends on a judgement.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Load notice

#### What the model sees

With `ownCallsNoticeEvery` set, a user-role message with the source kind `hire-load` follows the result of every that-many-th counted call. For an agent with roles to hire, a limit of five agents at work and no token meter:

##### Load notice after ten counted calls

```markdown
Your load now. Tool calls of your own since you last received work: 10. Hired agents at work for you: 2 of at most 5.
```

#### Token effect

About thirty tokens for each notice. A token meter in the composition adds the conversation's token count and its context window to the line.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Hired agents and critics

#### What the model sees

A hired agent's first message is the hirer's `task`, or with a goal list its own goal followed by the task, the later goals and the accounts of the goals reached before it. A critic's first message is a complete prompt: its role, the task and later messages word for word, the worker's account, the earlier verdicts, the order of work, and the rule that the goal is reached only when every one of its points is. Its reply is captured as structured output.

#### Token effect

Every hired agent and every critic pays for a fresh context in its own preset. `maxHandoffChars` bounds each block of a critic's prompt and the accounts of earlier goals; the task of a hired agent is not bounded by this package.

#### KV Cache effect

Each hired agent and each critic has an independent request cache. Nothing of their conversations enters the hirer's request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the tools do not yet support. They are current constraints, not a task backlog.

- **State is held in memory only** — review rounds, goal lists, agents at work and own-call counts are lost when the process restarts, so a resumed Session continues without them: an open list does not go on to its next goal, and an agent has its full set of rounds again.
- **A verdict is a model's judgement** — nothing checks a critic's points or its findings deterministically, and two critics can judge the same result differently.
- **The texts name `send_message`** — the tool descriptions, results and messages refer to that tool by its fixed name, and a composition without the subagent control tools leaves agents with instructions they cannot follow.
- **A compaction can remove the task** — reviews read the task from the conversation, so `hand_in` and `review` fail with `HIRE_NO_TASK` once a compaction has replaced the hiring message, and earlier whole-result judgements that a compaction replaced are not handed to the next critic.
- **A goal list needs review in every hired role** — a list hired into a role whose preset does not mount this plugin with `review` stays at its first goal without an error.
- **Stopping the agents of an ended goal cuts off running turns** — an agent stopped in the middle of a change leaves that change as it stood.
- **A copy can reply before its own hires have reported** — `clone` returns at the end of the copy's turn; agents the copy hired keep working, and their reports then reach nobody. The copy's task text asks it to wait; nothing enforces it.
- **A copy resends its original's conversation** — every request of a copy carries the whole prefix it began with, so copies of an agent with a long conversation are large from their first request.
- **No composition test or recorded Session** — the package's tests build contexts by hand; no test boots the plugin through the Loader, and no recorded-Session snapshot covers its model-visible text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above and the package code.

Open directions: keeping review rounds and goal lists in the Session log so that a resumed Session continues them; a deterministic check beside the critic where a task states one; a Loader-booted composition test with a recorded Session; and a way to end a goal's agents without cutting off a change in progress.

</details>
