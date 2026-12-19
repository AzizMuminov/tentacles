---
description: "The submit_plan, hire and handover tools: teams working from a plan folder, tasks with expected results, hand-over with a self-check to shared judges, and versions of parts put together in one whole, for users and maintainers configuring a planned tree of agents."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

English | [中文](README.zh.md)

## Summary

`submit_plan` checks a plan folder written by the agent nobody hired and gives the goals of each team, in order, to fresh managers. The plan names teams, their numbered goals with expected results, and the goals of other teams that a goal needs first. Managers and workers `hire` agents with a task and its expected results, and `handover` gives a result, with the maker's own check, to a fresh judge. A plan may declare one whole that takes each team's part as an accepted version, with a start check. The package is experimental; no shipped profile mounts it.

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

The package registers three tools. The agent nobody hired, and every planner called back later, gets `submit_plan`. Every manager and worker the plugin starts gets `hire` and `handover`. Judges get no tool from it. The plugin mounts once, in the composition of the agent nobody hired, and starts every other agent itself, each from the agent preset of its role: planner, manager, worker or judge.

### When to choose it

Choose this package when one agent is to write down a large task as teams and goals before work starts, and every piece of work is to be judged against stated expected results by an agent that did not make it. For hiring by roles a deployment lists, without a plan folder, use [`tool-hire`](../tool-hire/README.md). For delegation without review, use the [`subagent` tool](../../subagent/tool-subagent/README.md).

### The plan folder

The plan folder is `planDir`, relative to the planner's working directory unless it is absolute. The planner writes it with its own file tools; the plugin reads and checks it.

| Path | Content |
|---|---|
| `PROJECT.md` | What is being made. Every started agent and every judge is given it whole. |
| `teams/<id>/TEAM.md` | What the team answers for, given to the manager of each of the team's goals. Front matter `part:` is required when the plan has `WHOLE.md`. |
| `teams/<id>/goals/NN-<slug>.md` | One goal: its text above the heading `## Expected results`, and one list item per expected result under it. Optional front matter `needs: [<team>/<NN>]` names goals of other teams. |
| `notes/*.md` | Optional notes. Front matter `for:` names one or several of `everyone`, `managers`, `workers` and `judges`; optional `teams:` gives the note only to those teams. |
| `WHOLE.md` | Optional. Declares the whole that the teams' parts are put together in. |
| `teams/<id>/MATERIAL.md` | Written by the manager of a team goal, not by the planner: what the pictures, files or data its goals came with show. Every agent started for the team after it is written, and every judge of the team, is given it up to `limits.materialChars`. |
| `results/` | Written by the plugin: the state of every goal, one record per agent, and what judges and the user said. |

A team id is 1 to 24 lower-case letters, digits or hyphens, starting with a letter. The goal files of a team are numbered `01`, `02`, … without a gap. `needs` may not name a goal of the same team or a goal the plan does not have, and with `gating.needs` on, goals that need each other in a circle are refused. Each file is bounded by its field under `limits`.

### Submitting the plan

The planner calls `submit_plan` without arguments once the files are written. A plan that fails its check is refused with `PLAN_INVALID`, and the error lists every problem with its file. A plan that passes starts the teams, and the call returns only when every goal list has ended, with one line per team: how many of its goals were reached and why the list stopped early, if it did. The result ends the planner's turn. With `startTeams: false`, the call ends the turn after the check, and the plan folder is the result. One plan is worked on at a time: a plan submitted while another plan's teams work fails with `PLAN_RUNNING`.

The agent nobody hired reads no messages while its plan is worked on: a call of `messageTool` addressed to its name fails with `PLAN_ROOT_UNREAD`, and the error tells the sender to write to its hirer or to its own hires.

### Goal lists and planners called back

The goals of a team are a list, worked on in order. Each goal is given to a fresh manager named `<team>-<NN>`, whose task is the goal's text and whose expected results are the goal's list. When a judge accepts the manager's hand-over, the goal is reached and the next goal of the list can start. A goal whose manager stops gets another manager, named `<team>-<NN>-<k>`, until `goalAttempts` managers have had it; the list then counts as stopped.

When lists end, or a goal is stuck under `missesBeforeWayOut`, a fresh planner is started with the user's task word for word, where the plan stands, and the path of the records. It may add goals or teams, rewrite or divide a goal that was not reached, or delete the goal's file to give it up, and then calls `submit_plan`; a planner that ends without the call changes nothing. A list that ended is opened again when the plan submitted holds a goal of it that is not reached. A plan submitted again that fails its check is recorded in `results/PLAN-PROBLEMS.md`, and the plan in force stays. At most `replans` planners are called back in one run.

### Hiring

A manager or worker calls `hire` with `role`, an optional `name`, `task`, and `expected`, a list of checkable statements its result must show. A `worker` does the task itself; a `team` is a manager that divides the task and hires for it. The hired agent starts at once with a fresh conversation whose first message holds the project, the notes meant for its role and team, its team's `MATERIAL.md`, what the user said about its team, the whole and the parts its team uses, the task, and the expected results. Nothing of the hirer's conversation reaches it. The call returns the agent's name without waiting, and the hirer hears of the agent again when a judge accepts its result or when it stops with its task open.

A caller that already has `teamSize` hired agents at work is refused with `PLAN_SPAN_FULL`. When the tree is at its limit of live agents, a start is tried again every `slotWaitMs` milliseconds and fails with `PLAN_TEAM_FULL` after `maxSlotWaitMs`.

### Hand-over and judges

A maker calls `handover` with `account`: what it made, where it is, and how to open or start it. The first call returns the expected results and asks the maker to check its result itself. The second call adds `check`, one entry per expected result with what the maker found and whether it is met; a check with another number of entries fails with `PLAN_CHECK_MISMATCH`. A check with an open result sends the maker back to work and counts as a miss. A check without one goes to a judge: the call answers that the result is handed over and ends the maker's turn, and the judge's report arrives later as a message.

The judge is a fresh agent of the `judge` role. It is given the user's task word for word, the project, the notes for judges, the maker's task, expected results, account and own check, and the report on the maker's previous hand-over. Its report holds one finding per expected result, the changes to make, and what it opened, ran or looked at. When every expected result is reached, the task is done: a plan goal counts as reached, and a hired agent's hirer receives the account with the judge's findings. Otherwise the maker receives the findings and the changes, and the miss is counted. A judge that gives no valid report is followed by a second one; when that one gives none either, the maker is told that nothing was decided. From `missesBeforeHint` misses on, the message that sends a maker back adds the advice to take the task as a manager and hire a team for what is open.

The hand-overs of one hirer's hires share `judgeSeats` judges at a time, and the managers of one plan team's goals share `judgeSeats` of their own. A `handover` call while agents the maker hired are at work names them and ends the turn; each hire's result arrives as a message. A second hand-over while a judge has the first also ends the turn.

### Agents that stop with their task open

An agent that ends a turn while its task is open, and while none of its hires is at work, is sent back to the task with a notice, up to `idleNudges` times in a row; a call of `hire` or `handover` starts the count again. When the notices are used up and the agent goes idle, it counts as stopped. Its hirer receives the last thing it wrote, and a plan goal gets its next manager. A message to a stopped agent brings it back to its task.

### The way out of a goal

With `missesBeforeWayOut` set, the plugin counts, for each expected result of a task, the judges in a row that left it not reached; a judge that finds it reached empties the count. When a count reaches `missesBeforeWayOut`, whoever gave the task is told, and the maker goes on working:

- For a hired agent, the hirer receives the results that stayed open with what the judges found and the path of the agent's record, and `hire` gains a `replaces` parameter. A hire with `replaces` naming an agent the caller hired ends that agent and every agent under it, and starts the new hire with a section that names the agent before it, what judges found on each result that stayed open, and where the records are. When a judge has accepted the named agent's work in the meantime, nothing is started.
- For a plan goal, a planner is called back with the stuck goals. When the planner changes the goal's text or expected results, the manager at work is ended, and the goal goes to a new manager that does not count as another attempt and is given the findings. When the planner leaves the goal as it was, the counts start again.

Without `missesBeforeWayOut`, nobody else is told, and `hire` has no `replaces`.

### What judges see from before

Three sources give judges what came before the result they judge:

- With `pictures`, an absolute folder of pictures the run was given, every judge gets the names of the PNG, JPEG, WebP and GIF files in it and is asked to judge each expected result also by how the result looks beside them.
- With `judgePictures.keep`, every judge may name up to that many pictures it took of the result and other files it made that show it. After the verdict they are copied to `results/pictures/<team>/<agent>/<review>-<reached|open>/` with a `PICTURES.md` that says what each shows, and `results/pictures/<team>/ACCEPTED` names the newest folder of a result a judge accepted. The next judge is pointed to that accepted folder and to the review before its own when that one left the task open, and is asked to make the same pictures or files of the result as it is now and to say, for each expected result, whether it is better, the same or worse. A picture is kept from any path and any other file only from inside the working directory; a missing file, or one larger than `judgePictures.maxBytes`, is left out and named in the agent's record.
- `results/USER.md` holds what the user said after seeing the result, from outside messages marked as a verdict. Every later judge, and every agent later started for a team, is given the entries about its team and about the whole, the newest kept, up to `limits.userChars`.

### Messages from outside

With `messagesDir`, an absolute folder, the plugin looks into it every `messagesPollMs` milliseconds and takes up each new `*.json` file in name order. A file holds `{ "to", "text" }`, where `to` is the name of an agent the plugin started or a Session id, and its text is delivered to that agent as a message from the user that steers its current turn. The file is then moved to `delivered/`, or to `failed/` beside a `<file>.error.txt` that says why. The messages to one recipient are delivered one after another in that order, and a recipient that is slow to take a message holds back only its own later messages.

A file may add `"verdict": true` for words the user said after seeing the result. Once delivered, they are added to `results/USER.md` as an entry about the team named in `"about"`, about every team for `"about": "whole"`, or, without `about`, about the addressed agent's team. A verdict while no plan is worked on, or one whose `about` names a team the plan does not have, fails and is not delivered.

### The whole and its parts

A plan whose teams make parts of one whole declares it in `WHOLE.md`. Front matter `owner:` is required and names the team that makes the whole; that team's first goal may not have `needs`. `start:` is optional: one command, run in the whole's folder, that ends by itself and fails when the whole does not start. `open:` is optional and says how a person opens the whole. The body says what the whole is. `requireWhole: true` refuses a plan without `WHOLE.md`.

With `WHOLE.md`, every `TEAM.md` names in front matter `part:` the one folder its team works in, written from the run folder. A part may not be absolute, leave the run folder, overlap another team's part, or be, hold or lie in `partsDir`. The managers of a team's goals and the agents they hire are told where the whole is, which folder their team works in, and each part their team uses: the part of every team named in the `needs` of its goals, with its newest accepted version or, while there is none, what its team works on.

### Versions and the start check

When the manager of a plan goal hands over in a plan with a whole, the team's part folder is copied to `<partsDir>/<team>/<n>/`, the copy is made read-only, and the link `<partsDir>/<team>/current` is pointed to it. The whole is `<partsDir>/<owner>/current`, and it takes every other part from `<partsDir>/<team>/current`, never from the folder a team works in. With `start:`, the start command then runs in the whole's folder through the shell service. A command that fails, or that runs longer than `startCheck.timeoutMs`, takes the copy out, points `current` back to the version before, and sends the maker the end of what the command printed, up to `startCheck.outputChars`, without a judge. A copy that fails sends the maker back the same way.

A judge then judges the result inside the whole. When it accepts, the version is marked accepted, accepted versions beyond the newest `versionsKept` are removed, and `<partsDir>/INDEX.md` lists one line per part: its newest accepted version, when and from whom it was accepted, which teams use it, and the first line of its maker's account. The managers at work in teams that use the part are told of the new version. A verdict that leaves results open takes the copy out. One hand-over at a time is in the whole, from its copy to its verdict. Hand-overs of other teams wait until the owner's part has an accepted version, and when the owner's list ends without one they are stopped with that reason. Hand-overs of hired agents are judged on their own, outside the whole.

### Starting goals

Plan goals start in this order: the first goal of the team that makes the whole, then goals whose `needs` are all reached, then the rest, each group in plan order. With `gating.needs: true`, a goal starts only when every goal it needs is reached; once no goal is at work, a list whose next goal still waits is ended with the goals it waits for as the reason. With `gating.needs: false`, a goal starts beside the goals it needs: `needs` decides only which goals start first and whose parts a team is told about, and goals that need each other in a circle are accepted. `goalsAtWork` bounds the plan goals at work at a time; without it, only the tree's live-agent limit does.

### Continuing a stopped plan

With `continuePlan: true`, the first agent writes no plan and gets no tool from the plugin. When it receives its task, the plugin reads the plan folder and `results/STATUS.md` and takes the plan up where it stood, without a model request for that agent. A goal the status file records as reached stays reached, every other goal that is next in its list and waits for nothing gets a fresh manager under the next name, and in a plan with a whole, copies no judge decided on are removed and every `current` points to the newest accepted version. A plan that fails its check ends that turn with `PLAN_INVALID`, and one without a fitting record with `PLAN_NOT_CONTINUABLE`. The first agent's turn ends as `blocked` when every goal list has ended.

### Minimal configuration

A plugin without a bundle patch mounts through `cordis.yml` rows. This row gives each role its agent preset and keeps every other default:

```yaml
- name: '@deepseek-ai/dsh-tool-planned-teams'
  config:
    planner: { agentPreset: planner }
    manager: { agentPreset: manager }
    worker: { agentPreset: worker }
    judge: { agentPreset: judge }
```

| Field | Default | Meaning |
|---|---|---|
| `subagentProvider` | `spawn` | Subagent provider every agent is started through. |
| `planDir` | `plan` | Plan folder, relative to the planner's working directory or absolute. |
| `planner`, `manager`, `worker`, `judge` | required | Each role's `agentPreset`, and optionally `provider` with `model` to pin the role's model; without them a started agent follows its parent's model. The first agent runs in the composition it was launched with, so `planner` applies to planners called back. |
| `tools.plan`, `tools.hire`, `tools.handover` | `submit_plan`, `hire`, `handover` | Model-facing tool names. |
| `messageTool` | `send_message` | Tool whose messages to the agent nobody hired are refused while its plan is worked on. |
| `teamSize` | `10` | Most hired agents one hirer has at work at a time. |
| `judgeSeats` | `2` | Reviews that run at a time for the hires of one hirer, and for the goals of one plan team. |
| `missesBeforeHint` | `2` | Misses of one task after which the advice to hire a team is added. |
| `missesBeforeWayOut` | off | Judges in a row that leave the same expected result open before whoever gave the task is told. Unset: nobody is told, and `hire` has no `replaces`. |
| `idleNudges` | `2` | Times in a row an agent that ends its turn with its task open is sent back to it. `0` sends none. |
| `goalAttempts` | `2` | Managers one plan goal is given before its list counts as stopped. |
| `replans` | `3` | Planners called back in one run. `0` calls none. |
| `gating.needs` | `true` | Start a goal only once every goal in its `needs` is reached. |
| `goalsAtWork` | no bound | Most plan goals at work at a time. |
| `requireWhole` | `false` | Refuse a plan without `WHOLE.md`. |
| `partsDir` | `parts` | Folder, relative to the working directory, that holds the versions of the parts. |
| `startCheck.timeoutMs` | `120000` | Milliseconds after which a start command is stopped and counts as failed; at least `1000`. |
| `startCheck.outputChars` | `4000` | Most characters shown of what a start command printed; the end is kept. |
| `versionsKept` | `3` | Accepted versions kept of each part, the one in the whole included. |
| `limits.projectChars` | `6000` | Most characters of `PROJECT.md`. |
| `limits.teamChars` | `3000` | Most characters of one `TEAM.md`. |
| `limits.goalChars` | `4000` | Most characters of one goal with its expected results. |
| `limits.noteChars` | `4000` | Most characters of one note. |
| `limits.materialChars` | `6000` | Most characters passed on of a team's `MATERIAL.md`. |
| `limits.taskChars` | `6000` | Most characters of a hired agent's task. |
| `limits.accountChars` | `4000` | Most characters of a hand-over account and of a judge's evidence. |
| `limits.findingChars` | `1000` | Most characters of one finding, and of what one kept file shows. |
| `limits.userChars` | `4000` | Most characters of the user's words given to one judge or hired agent; the newest entries are kept. |
| `judgePictures.keep` | off | Most pictures and other files one judge may name for the next judge. Unset: none is asked for or kept. |
| `judgePictures.maxBytes` | `4194304` | Largest file kept, in bytes. |
| `messagesDir` | off | Absolute folder watched for messages from outside the run. |
| `messagesPollMs` | `2000` | Milliseconds between two looks into `messagesDir`. |
| `pictures` | none | Absolute folder of the pictures the run was given. |
| `withhold` | none | Names of tools no agent of the composition is shown, unless the agent's own scope registers them. |
| `startTeams` | `true` | Start the teams once the plan passes its check. `false` ends the planner's turn with the plan folder as the result. |
| `continuePlan` | `false` | Take up a plan whose work stopped part-way, as `results/STATUS.md` records it. |
| `slotWaitMs` | `5000` | Milliseconds between two tries to start an agent while the tree is at its live-agent limit. |
| `maxSlotWaitMs` | `120000` | Longest wait for a live-agent slot before a start fails. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-planned-teams) is the exhaustive source for every accepted field. Load rejects a role with `provider` but no `model` or the reverse, a `messagesDir` or `pictures` that is not absolute, a `pictures` that is not an existing folder, and a `partsDir` that is absolute or leaves the working directory.

### Failures

Each failure below reaches the model as the error of the call that caused it. With `continuePlan`, `PLAN_INVALID` and `PLAN_NOT_CONTINUABLE` end the first agent's turn instead.

| Code | When |
|---|---|
| `PLAN_PROVIDER_UNAVAILABLE` | The configured subagent provider is not registered. |
| `PLAN_PROVIDER_UNSUPPORTED` | The provider lacks agent preset selection, a depth limit, or structured output for judges, inherits parent context, or lacks model selection while a role names a model. |
| `PLAN_INVALID` | The plan folder failed its check; the error lists every problem with its file. |
| `PLAN_NOT_CONTINUABLE` | `continuePlan` is set and `results/STATUS.md` records no standing that fits the plan. |
| `PLAN_NOT_PLANNER` | An agent other than a planner called `submit_plan`. |
| `PLAN_RUNNING` | A plan was submitted while another plan's teams are at work. |
| `PLAN_TEAM_FULL` | The tree stayed at its live-agent limit for `maxSlotWaitMs`. |
| `PLAN_SPAN_FULL` | The caller already has `teamSize` hired agents at work. |
| `PLAN_NO_TASK` | An agent the plugin did not start for a task called `hire` or `handover`, or an agent whose task was given to another one did. |
| `PLAN_CHECK_MISMATCH` | The `check` of a hand-over does not have one entry per expected result. |
| `PLAN_ROOT_UNREAD` | An agent wrote to the agent nobody hired through `messageTool` while its plan is worked on. |

An empty `task` or `expected`, a task longer than `limits.taskChars`, an invalid `name`, or a `replaces` that names nobody the caller hired fails `hire` as an argument error, and nothing is started.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how a plan is worked on, how hand-overs reach judges, and where state is kept; observable behavior is covered in [Use this package](#use-this-package).

### Design concept

The plan folder is the one place where the work is divided: the planner writes it, and later planners change it only through the same check. Every task, from a plan goal to a hire several levels down, carries its expected results, and the agent that made a result never decides that it is done: a judge that did not make it does, and the maker reads that judge's findings. Every rule concerns one hirer and the agents it hired, or one plan team, so the same code serves a tree of any size. A plan with a whole adds one rule: a part reaches the whole and other teams only as a version a judge accepted.

### Working on a plan

`submit_plan` works on the plan inside its own call. A loop starts every goal that may start, rewrites `results/STATUS.md`, calls a planner back while lists ended or goals are stuck and call-backs remain, and, once no goal is at work, ends the lists that still wait; it returns when every list has ended. Plan-goal managers, planners called back and judges are started as children of the agent nobody hired, and a hired agent as a child of its hirer.

Each agent the plugin starts holds its task as a goal of the `goals` service in its own Session. The goal is created disarmed, completed when a judge accepts, blocked when the agent stops or its task is given to another agent, and resumed when the agent is brought back; it is never armed, so no goal-round driver continues the agent. A change to a child's goal is written through `ctx.subagents.maintain`, and an agent is ended through `ctx.subagents.interrupt`. Messages to makers and hirers go through the subagent runtime's host-authored prompt route with steer delivery.

### Queues

Hand-overs wait in one queue per hirer, or per plan team for plan goals, and `judgeSeats` of each queue are judged at a time. A judge starts with the verdict schema as structured output and is disposed after its report. In a plan with a whole, plan-goal hand-overs also pass one at a time through a single queue for the whole: copy, start check, judge, then the version is marked accepted or taken out. Messages from outside wait in one queue per value of `to`.

### State and records

The agents, their tasks and miss counts, the queues, the state of each goal list and the count of planner call-backs are held in memory by the plugin instance, and none of it is written to the Session log. The plan folder and the parts folder keep what a reader or a continued run needs:

| Path | Content |
|---|---|
| `results/STATUS.md` | One line per goal: `reached`, `at work (<manager>)`, `stopped: <reason>` or `not started`. Rewritten whenever a state changes. |
| `results/<agent name>.md` | One record per agent: its task, its hand-overs, the judges' findings and how its work ended. The records of an agent's hires are under `results/<agent name>/`. |
| `results/USER.md` | What the user said after seeing the result: one entry per message, `- HH:MM, about "<team>": <words>`. |
| `results/pictures/` | Files judges kept, one folder per review, and one `ACCEPTED` file per team. |
| `results/PLAN-PROBLEMS.md` | The problems of each plan a called-back planner submitted that failed its check. |
| `<partsDir>/<team>/<n>/` | Read-only versions of a part. A version a judge accepted holds a `.accepted` file. |
| `<partsDir>/<team>/current` | Link to the version of the part that is in the whole. |
| `<partsDir>/INDEX.md` | One line per part with its newest accepted version. |

On macOS a version is copied with `/bin/cp -c -R`, which clones files on APFS. Elsewhere Node's `fs.cp` asks the volume to clone and copies in full where it cannot. A link inside a part is copied as a link.

### Render intent

`submit_plan` presents a generic card titled `Submit the plan`, `hire` one titled `Hire a team` or `Hire a worker` with the task as raw input, and `handover` one titled `Hand over`. Results present generic cards.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config schema and validation, the three tools, starting agents, hand-over and review, the way out, planner call-backs, continuing a plan, and messages from outside. |
| [`src/texts.ts`](src/texts.ts) | Every model-visible text: briefs, tool answers, messages, and the judge's and planner's first messages. |
| [`src/plan.ts`](src/plan.ts) | Reading and checking the plan folder. |
| [`src/standing.ts`](src/standing.ts) | `results/STATUS.md`, manager names, and reading where a stopped plan stood. |
| [`src/order.ts`](src/order.ts) | The order in which plan goals start. |
| [`src/stuck.ts`](src/stuck.ts) | The count of judges in a row behind the way out. |
| [`src/lanes.ts`](src/lanes.ts) | Queues whose tasks run one after another, independent of each other. |
| [`src/versions.ts`](src/versions.ts) | Copying, accepting, taking out and repairing versions of a part. |
| [`src/parts.ts`](src/parts.ts) | Which teams use which part, and `INDEX.md`. |
| [`src/start-check.ts`](src/start-check.ts) | Running the start command through the shell service. |
| [`src/pictures.ts`](src/pictures.ts) | Keeping the files judges name, and the `ACCEPTED` file. |
| [`src/user-notes.ts`](src/user-notes.ts) | Message files from outside, and the user's words in `results/USER.md`. |
| [`src/error.ts`](src/error.ts) | `PlannedTeamsError` and its codes. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the services this package builds on and the generated references for its tools and configuration.

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — how child agents are started, named, limited and addressed.
- [Subagent runtime](../../subagent/subagent/README.md) — the `ctx.subagents` service, its providers, the limit of live agents, and the operations this package uses to message, change and end agents.
- [Subagent control tools](../../subagent/tool-subagent-control/README.md) — `send_message`, which agents use to write to their hirer and their hires.
- [Agent presets](../../preset/agent-preset/README.md) — how each role's `agentPreset` composes an agent.
- [Goal service](../../goal/goal/README.md) — the goal each started agent holds in its Session.
- [Shell service](../../shell/shell/README.md) — the executor that runs the start check.
- [`tool-hire`](../tool-hire/README.md) — hiring by deployment-listed roles, with review, without a plan folder.
- [Tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-planned-teams) — the generated descriptions and schemas of the three tools.
- [Configuration catalog entry](../../../docs/config-catalog.md#deepseek-aidsh-tool-planned-teams) — every accepted configuration field.
- [Experimental status](../README.md#status) — what the experimental group promises and what it does not.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schemas

#### What the model sees

The generated [tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-planned-teams) shows the three definitions. `submit_plan` takes no parameters, and its description names `planDir` and `partsDir` and states the front matter of `WHOLE.md` and `TEAM.md`. `hire` takes `role`, `name`, `task` and `expected`, its description names `teamSize`, and `missesBeforeWayOut` adds the `replaces` parameter. `handover` takes `account` and `check`. The three names come from `tools`.

#### Token effect

A fixed schema cost on each request where a tool is visible. The planner sees `submit_plan` only, and managers and workers see `hire` and `handover`.

#### KV Cache effect

Prefix-stable while the configuration and tool visibility are unchanged.

### First message of a started agent

#### What the model sees

A manager or worker starts with one user-role message of headed sections: `# Project`, `# Your team` for a plan goal's manager, `# Notes`, `# The material, as your team has read it`, `# What the user said after seeing the result`, `# The whole and the parts`, `# Your task`, `# Expected results`, and, for work that was given to someone before, `# Work on this goal before you` or `# Work on this task before you` with the judges' findings and the paths of the records. A plan goal's manager is also asked to write what the material shows into its team's `MATERIAL.md`. Sections without content are left out.

#### Token effect

Each section is bounded by its field under `limits`, so the first message is bounded by their sum. Every started agent pays for a fresh context in its own preset.

#### KV Cache effect

Each started agent has an independent request cache. Nothing of its conversation enters its hirer's request prefix.

### Tool results

#### What the model sees

`hire` returns the agent's name and says that it works on its own and when the hirer hears of it. `submit_plan` returns, at the end of the run, one line per team with the goals reached and why the list stopped. `handover` returns one of several texts: its expected results with a request for the maker's own check, the open results of that check, or one of the answers that end the turn. The answer to a hand-over that goes to a judge is fixed:

##### Hand-over that goes to a judge

```markdown
Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.
```

#### Token effect

The `hire` result is a few dozen tokens. A self-check request repeats the expected results, and an answer to an open check repeats the open findings.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Messages to makers and hirers

#### What the model sees

Makers and hirers read user-role messages delivered as from the user: a judge's findings with the changes to make; the advice to hire a team after `missesBeforeHint` misses; a failed start check with the end of the command's output; a part that could not be copied; a hirer's notice that its hire's work was accepted, with the account and what the judge looked at; a hire that stopped with its task open, with its last words; a stuck task with the `replaces` way out; a new accepted version of a part the team uses; and the text of outside messages, word for word.

#### Token effect

Each message is bounded by the account, finding and output limits it carries. A maker receives one for each verdict, and a hirer one for each accepted, stopped or stuck hire.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Notice when a turn ends with the task open

#### What the model sees

An agent that would end its turn with its task open, and with none of its hires at work, reads a user-role message with the source kind `planned-teams` and the form `notice`, and the turn goes on. For a hired agent whose hirer is `alpha-01`:

##### Notice to a hired agent

```markdown
Your task is still open: nothing counts as done until handover has accepted it. Go on with it and hand over when your result meets the expected results. If something stops you that you cannot get past, tell "alpha-01" what it is in one message and end your turn.
```

#### Token effect

About sixty tokens for each notice, at most `idleNudges` in a row.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Judges

#### What the model sees

A judge's first message is complete in itself: `# What the user asked for, word for word`, the user's later words, the project, the notes for judges, `# What was asked`, `# Expected results`, the team's material, the run's pictures, the kept pictures and files from before, `# The whole` when the result is judged inside one, the maker's account and own check, and the review before this one. It ends with the instruction to check each expected result in the files and the running result rather than in the maker's words. The reply is captured as structured output with one finding per expected result, the changes, the evidence and, with `judgePictures.keep`, the files to keep.

#### Token effect

Every judge pays for a fresh context. The task, account, findings, material and the user's words are bounded by `limits`; the user's task is given whole.

#### KV Cache effect

Each judge has an independent request cache and is disposed after its report.

### Planner called back

#### What the model sees

A planner called back starts with `# What was asked for, word for word`, then `# Where the plan stands`, one line for each list that ended and each stuck goal, then the paths of the plan and its records, and what it may change before it calls `submit_plan`.

#### Token effect

One fresh context for each call-back, at most `replans` in one run. The user's task is given whole.

#### KV Cache effect

Each called-back planner has an independent request cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the package does not yet support or has not yet been used for. They are current constraints, not a task backlog.

- **No paid run has used the newest settings** — no run with real models has yet used the way out, the kept outputs, versions of parts, or the start check.
- **Copies have no size limit** — on macOS a version is copied with `/bin/cp -c -R`, which clones files on APFS; elsewhere Node's copy clones only where the volume supports it and otherwise copies in full. Nothing bounds the size of a part, so each kept version of a large part on a volume without cloning takes its full size again.
- **`gating.order` is not implemented** — the goals of a team always start one after another; a later goal cannot start beside an earlier one of the same team.
- **State is held in memory only** — agents, miss counts, queues and list states are lost when the process ends. `continuePlan` resumes from `results/STATUS.md` with fresh managers, not from the agents' conversations.
- **`current` names an undecided copy while a judge works** — from a hand-over's copy to its verdict, `<partsDir>/<team>/current` points at a version no judge has accepted, and an agent that reads the part in that time reads it.
- **A verdict is a model's judgement** — apart from the start check, nothing checks a judge's findings deterministically, and two judges can judge the same result differently.
- **The texts ask agents to send messages** — briefs and notices tell agents to write to their hirer, which needs a message tool such as `send_message` in the role presets.
- **Outside messages reach the agent nobody hired by Session id only** — `to` resolves the names of agents the plugin started; the agent nobody hired is reached only through its Session id.
- **No composition test or recorded Session** — the tests cover the plan check, the start order, the queues, the stuck count, the start check, versions, kept files, the user's words and the texts as separate modules. No test calls `apply`, runs the tools or their flows, or boots the plugin through the Loader, and no recorded-Session snapshot covers its model-visible text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above and the package code.

Open directions: `gating.order`, so that a team's later goal may start beside an earlier one; a size limit for the copies of parts; keeping run state in the Session log so that a resumed Session continues it; and a Loader-booted composition test with a recorded Session.

</details>
