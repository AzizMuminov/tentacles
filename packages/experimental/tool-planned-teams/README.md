---
description: "Teams that work from a plan folder and open further teams while the work goes on: whoever gives out a task says what is inside each piece and the program makes a team or a worker of it, /new-team opens a goal for a line of the user, one shared list of posts, hand-over to fresh judges, and versions joined into one whole; for users and maintainers configuring a tree of agents."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-planned-teams

English | [中文](README.zh.md)

## Summary

`submit_plan` checks a plan folder and starts a manager for each team's next goal. A manager gives its goal out with `divide`, a worker a part of its task with `hire`: a piece with two or more things inside becomes a team with a manager of its own, any other goes to one worker, on every level. Meanwhile, a line such as `/new-team <what you want>` opens a goal of its own. A fresh judge checks every result; with a joining command, a team's part is judged inside the whole. The package is experimental; no shipped profile mounts it.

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

The plugin mounts once, in the composition of the agent nobody hired, and starts every other agent itself, each from the agent preset of its role. The agent nobody hired is the planner: it writes the plan folder and calls `submit_plan`, and that call returns when nothing is left to do.

| Tool | Who has it | What it does |
|---|---|---|
| `submit_plan` | The first agent, and every planner called back later | Checks the plan folder and hands it over to be worked on. |
| `divide` | Managers | Gives out the manager's goal in pieces, or changes how it was given out. |
| `hire` | Workers | Gives out a part of the worker's task; the worker goes on with the rest. |
| `handover` | Managers and workers | Hands over a result with the maker's own check, or gives the task back. |
| `post` | Managers and workers | Asks a question, asks for something to be made, or leaves a finding. |
| `take_on` | The manager of a request, until it is said what the request is about | Names the thing the words are about, passes them to an agent at work on it, or answers them. |
| `maker_account` | Judges | Gives the maker's own account once the judge has written down what it found. |

### When to choose it

Choose this package when a large task is to be divided over many agents on several levels, when every piece is to be judged by an agent that did not make it, and when you want to add goals while the work goes on. For hiring by roles a deployment lists, without a plan folder, use [`tool-hire`](../tool-hire/README.md). For delegation without review, use the [`subagent` tool](../../subagent/tool-subagent/README.md).

### The plan folder

The plan folder is `planDir`, relative to the planner's working directory unless it is absolute. The planner writes the first five rows with its own file tools; the plugin reads and checks them.

| Path | Content |
|---|---|
| `PROJECT.md` | What is being made. Every manager, worker and judge, and every agent that looks something up, is given it whole. |
| `teams/<name>/TEAM.md` | What the team answers for. The managers of its goals and of requests about it are given it whole. Front matter `part:` is required when the plan has `WHOLE.md`. A team's folder may hold a `teams/` folder of its own, to any depth. The file of a team that a request opened names that request in `request:`, and only such a team may have no goal file. |
| `teams/<name>/goals/NN-<slug>.md` | One goal: its text above the heading `## Expected results`, and one list item per expected result under it. Optional front matter `needs: [<team>/<NN>]` names goals of other teams. |
| `notes/*.md` | Optional notes. Front matter `for:` names one or several of `everyone`, `managers`, `workers` and `judges`; optional `teams:` gives the note only to those teams and the teams inside them. |
| `WHOLE.md` | Optional. Declares the whole that the teams' parts are put together in. |
| `teams/<name>/MATERIAL.md` | Written by the manager of a plan goal: what the pictures, files or data its goal came with show. Everyone who works for the team later, and its judges, are given it up to `limits.materialChars`. |
| `requests/<NNNN>/` | One folder for each thing asked for while the plan is worked on: `REQUEST.md` with the words unchanged, `STANDING.json` with what became of them, and the pictures that came with them. |
| `posts/` | One file for each post and `LIST.md` with one line for each. |
| `PAGE.md` | What the user reads: what waits for them, what became of each of their requests, every part with its newest version and who works on it, and the pieces one agent makes alone because no more teams could be opened. |
| `results/` | The state of every goal, one record for each manager and worker, and what judges and the user said. |

The id of a team is the names of the team folders it lies in, joined with `/`: the team in `teams/canyon/teams/left-tower/` is `canyon/left-tower`. A name has 1 to 24 lower-case letters, digits or hyphens, starts with a letter, and is none of `current`, `whole` and `request`. The goal files of a team are numbered `01`, `02`, … without a gap. `needs` may not name a goal of the same team or a goal the plan does not have, and with `gating.needs` on, goals that need each other in a circle are refused. A link in place of a team folder, a goal file or a note, a plan without a team, a team without a goal file, a team folder that lies directly in another team's folder instead of in its `teams/` folder, and two teams whose managers would get the same names are refused as well. `PROJECT.md`, each `TEAM.md`, each goal and each note are refused when they are longer than their field under `limits`, and so is what `WHOLE.md` says of the whole, for which `limits.teamChars` counts; of a longer `MATERIAL.md` only the start is passed on.

### Submitting the plan

The planner calls `submit_plan` without arguments once the files are written. A plan that fails its check is refused with `PLAN_INVALID`, and the error lists every problem with its file. A plan that passes starts the teams. What they are told the user asked for is everything the user wrote to the first agent until then, word for word and with its pictures. The call returns when every goal list has ended and nothing asked for is left, with one line for each team and each request of the user. The result ends the planner's turn. For a planner that was called back the call returns right after the check, and its change is taken over once that planner has ended. With `stayOpen: true` the call goes on after that, so that later lines of the user are taken up, until the turn is ended from outside. With `startTeams: false` the call ends the turn after the check, and the plan folder is the result.

The agent nobody hired reads nothing while its plan is worked on: a call of `messageTool` addressed to it fails with `PLAN_ROOT_UNREAD`, and what the user types to it is [taken up as a line](#lines-of-the-user).

### Who becomes a team

Whoever gives out a piece of work names in `inside` what it can already see in that piece that could be made and checked by itself and is enough work for one agent. The plugin decides from that list alone: two or more different entries make the piece a team with a manager of its own, anything else goes to one worker. No parameter asks for a team or a worker, and the giver is told which it became. The same rule holds for `divide` and for `hire`, and so on every level that the subagent runtime allows: its `maxDepth` counts the levels below the first agent, a team needs one level for its manager and one for those the manager gives work to, and a piece without room for both goes to one worker. A runtime that allows fewer than two levels, as one with the default of 1 does, is refused when the plan is submitted.

`divide` gives out a whole goal at once and is refused with `PLAN_DIVISION_INVALID` and every problem until each expected result has a place, either in `answers` of a piece or in `rest` with why nobody works on it, and until `joins` says what puts two or more pieces together. A piece that is the divider's own goal again as a team of its own is refused too. A single piece that answers everything and is one agent's work is accepted: its hand-over is then the goal's own hand-over. For a request made with `/new-team`, that answer comes back once so that the manager looks again. A piece starts at once also when it names in `uses` pieces that are not ready; `waits` holds it back until they are. A piece whose `of` names another team becomes a request to that team.

At most `teams.perRequest` teams are opened under one request of the user and `teams.firstTask` under the first task. After that a piece goes to one worker whatever is inside it; whoever gave it out is told only that one worker has it. `PAGE.md` lists each such piece with the line that opens a team for it, `/new-team <name of the piece>`, and each piece that went to one worker because no level was left. A thing that an agent asks for in a post and that no team has counts as a team too, and is refused once the limit is reached.

`divide` ends the manager's turn when anything it gave out is at work or something it asked for is open; when nothing is, the turn goes on so that the manager can hand over. An agent whose turn is over takes no place among the live agents. The manager is brought back with its whole conversation when all its pieces are in, when one of them stops, could not be started, was stopped by the user or cannot be done as asked, when the one piece that was its whole goal turns out to be several, with `missesBeforeWayOut` set also when that many judges in a row left the same result of a piece open, and each time the conversation of one of its workers was shortened to a summary. It can then call `divide` again: pieces it does not name go on, `replaces` gives the task of a piece to new ones or, together with `of`, to another team, and `enough` takes a piece as finished with what a judge left open; it is refused for a piece that no judge has looked at yet.

A worker whose task turns out to be several pieces of work hands over that, and a team takes the task over with what the worker found. A task that was the manager's whole goal goes back to the manager, who gives the pieces out itself. With both, and when a worker says that its task cannot be done as asked, what it had given out itself and is still at work ends. When no team can be opened, the task stays with the worker and those it hired go on; it is told to give each piece to an agent of its own with `hire`, or, where no level is left below it, to make the pieces one after the other. A worker that hires keeps working on its own part and gets a message for each hire. `hire` is refused on the last level, and for the name of somebody the worker hired who is still at work.

A divider has at most `teamSize` pieces at work at a time, and further pieces wait. When the tree is at its limit of live agents, starts and messages wait in one line, and every `slotWaitMs` the first of them is tried again: a request that nobody has looked at yet comes first, then the work for the first task, then that for each request of the user in the order they came. Within each of these, judges come before agents that are brought back and those before new pieces, and of the new pieces the one that most others use goes first. Nothing in the line is dropped.

<a id="lines-of-the-user"></a>
### Lines of the user

While a plan is worked on, everything the user writes to the first agent is taken up as a line. A line is typed as a command, as a plain message, or written as a file into [`messagesDir`](#messages-from-outside).

| Line | Effect |
|---|---|
| `/new-team <what you want>` | Opens a request with a manager of its own at once. With nothing but the full name of a worker at work on a piece, as `PAGE.md` gives it, and no pictures, it ends that worker's work and gives the piece a team instead, also when the limit under `teams` is reached; where no level is left for a team, the answer says so and nothing changes. |
| Any plain words | The same; the manager may also pass them to an agent that is at work on just this, or only answer them. After `/new-team` that comes back to the manager once, and is taken when it says it again. |
| `/stop <team, agent or number of a request>` | Ends the work on it and on everything inside it, and with a request of the user also what its agents had asked others for. When an agent at work took the request along, its words are taken out of that agent's task, and the agent goes on with the rest. The goals of a stopped team stay ended, also in a continued run; a later line about its thing is worked on like any other. With the manager of a plan goal the goal list of its team ends at that goal: the goals after it do not start either, until a planner that is called back submits the plan again and a fresh manager gets the goal. Whoever gave out a stopped piece is told, and what only that piece answered counts as left out; a piece that is its giver's whole goal ends that goal or request. |
| `/accept <team, goal, number of a request, or the manager of one of them>` | Takes what that manager has now as finished without a judge. It still has to go together with the other parts. A goal is written `<team>/<NN>`; of several managers at work for a team it is the one started last. Its pieces at work end, and its turn is interrupted. A single piece cannot be accepted this way, nor something nobody is at work on. |
| `/answer <number of a post> <your answer>` | Answers a post, as a rule one that waits for the user. When whoever asked is done, the answer goes to the manager that has that work now, and when nobody has, it is taken up as a request about the thing it worked on. |

The managers of a request are named `request-<number>` and then `request-<number>-<k>`, and a piece `<name of its giver>/<name of the piece>`, with `-<k>` behind it from the second agent on that gets this name, such as the manager of a team that takes the piece over from a worker; the lines take these full names. While no plan is worked on, the four commands are refused with a text that says so. A plain message typed while the first agent wrote the plan, and not read by it, is taken up once the plan is worked on.

The words are kept unchanged and split into sentences, and each sentence is an expected result of the request, so a judge answers for each. The manager of a request starts with the words, the pictures, the teams with their parts and who works on them, and the latest requests with what became of them. It calls `take_on` first: `thing` names a team or a new name, `with` passes the words to an agent at work, and `answer` ends a request that only asks something. A request of the user that was passed on is done when a judge has accepted the whole that this agent's task belongs to. Teams, agents and requests named in `stops` end first, which only words of the user can ask for; what the user asked of such a team in later words goes on. What the manager says there stands on `PAGE.md` at once. A thing inside another team's part (`within`) gets a team inside that team and a folder that starts as a copy of the newest version of the outer part, or of the folder the outer team works in while that part has no version; in a plan without `WHOLE.md` it has no folder of its own. Sentences named in `holds` are written into `rulesFile` under the heading `## What holds for all work` and are told to everybody at work; an agent that starts later reads the file as project instructions when the composition is set to give it that file. Sentences named in `replaced` are taken out of the expected results of everybody who works on the earlier request, who are told so, and out of `rulesFile`, because newer words hold; the text of a task stays as it was written. An earlier request of which every sentence was replaced ends, unless its manager has taken another request along: that manager then goes on with the words it took along.

A request of the user whose managers all stopped, or whose manager says that it cannot be done as asked, comes back to the user on `PAGE.md` with the reason. A request that an agent asked for comes back to that agent, and stands on `PAGE.md` only when the agent is no longer at work.

### Posts

`post` writes to one list that everybody can read, and the plugin brings each post to whom it concerns. A question (`wants: answer`) goes to the agent at work on the thing it is about; when nobody is, or that agent ends its turn without having answered, a fresh agent looks the answer up in the files and the records and quotes the place. Something needed (`wants: thing`) becomes a request to the team that has the thing, or is taken along by the manager that is at work on such a request there; when no team has it, the manager of the request says with `take_on` what it is and can open a team for it. The asker is told when it is there, and when the asker is done by then, whoever has that work now puts it in, or a request of its own does. Something only the user can say (`wants: user`) stands at the top of `PAGE.md` until the user answers it with `/answer`, another agent answers it, or the work of whoever asked was ended or given to somebody else; whoever asked is told to decide it itself meanwhile. A finding (`wants: nothing`) goes to whoever is at work on the thing, and up to `shown.posts` findings, first those that most other agents answered, are part of the first message of everyone who starts on it later. Whoever posts goes on working; an agent that has ended its turn is brought back by the answer.

### Hand-over and judges

The first call of `handover` returns the expected results and asks the maker to check its result itself. The second adds `check`, one entry for each expected result: `met`, `not met`, or `cannot be judged from here`. An entry `not met` sends the maker back to work and counts as a miss, unless it is for a result that the maker's own division left to nobody. Otherwise the result goes to a judge and the maker's turn ends; the judge's findings bring it back. Every hand-over takes these two calls, also one after a judge's findings, except that a result the user has accepted with `/accept` is taken with the first. None is taken while something the caller gave out is at work. The manager of a `/new-team` request that gave nothing out is asked once to look again before its hand-over is taken.

The judge is a fresh agent of the `judge` role. It is given the user's task word for word and what the user has asked for since, the project, the maker's task and expected results, where the result is, and the version before. It is not given the maker's account: `maker_account` hands that out only for the judge's own list of what the user would send back. The judge then says for each expected result whether it is met, not met, or cannot be judged from where it looked.

- Nothing is left not met, something was found met, and the judge does not say that the version before is nearer to what was asked: the task is done. What no judge could tell from there is told to whoever gave the task out, and for a plan goal or a request of the user it stands on `PAGE.md` until the end of the run.
- Something is not met: the maker goes on with the findings. When the judge says that the version should take the place of what is there now, also when nothing is there yet, it goes into the whole all the same. From then on it is the newest accepted version of the part, although the task is still open.
- Everything is met, but the judge says that the version before is nearer to what was asked: this version does not go into the whole, it counts as a miss, and the maker is asked to bring back what got lost.
- Nothing could be told from where the judge looked: nothing is accepted, and the maker is asked to make sure that the result can be opened where it says it is.

A judge that gives no valid report is followed by a second one; when that one gives none either, the maker is told that nothing was decided. When the expected results of a task changed while a judge looked, the maker is told what the judge found and hands over again.

From `missesBeforeHint` misses on, a judge's findings, and the answer to an own check with an entry `not met`, add the advice to say that the task is several pieces of work, or for a manager to divide it anew. The hand-overs of one divider's pieces share `judgeSeats` judges at a time, and so do those of all managers at work for one team.

With `missesBeforeWayOut` set, whoever gave a task out is told as well once that many judges in a row have left the same expected result not met: the divider, who can divide again; a planner, called back for a plan goal; or, for a request, the user on `PAGE.md` or the agents that wait for what they asked for. The maker goes on working.

### Agents that stop with their task open

An agent that ends a turn with its task open, while nothing it waits for is on its way, is sent back to the task with a notice, up to `idleNudges` times in a row. An agent waits while a piece of it is at work, while a judge has its hand-over, and while a question or a need it posted is open; a question to the user does not count. When the notices are used up the agent counts as stopped, and so does one that cannot be started: its giver receives the last thing it wrote or the reason, and a plan goal or a request gets its next manager until `goalAttempts` have had it. A message brings a stopped agent back to its task as long as nobody else has that task; when it is the manager of a plan goal or of a request, that goal or request is at work again.

An agent whose background command still runs while its task is with it keeps its turn open until the command has ended or a message comes for it, because an agent that is put away loses its commands. Every `commandCheckMs` it is told that the command still runs, and to end it when it is a server or not needed any more. When an agent hands over, its turn ends all the same, and its commands end with it. When every place is kept by such agents that only wait for others and were told of their command once already, and somebody else waits for a place, the turn of the one that has waited longest is ended after `stillMs`, and its command with it.

An agent whose model could not be asked, after the provider's own tries, keeps its task and its conversation. It is asked to go on after `outage.pauseMs`, twice as long after each further failure up to ten times as long, and `PAGE.md` says since when no model answers. A message that arrives during such a pause is tried at once, and when the model cannot be asked then either, that try is not counted. It is asked again up to `outage.times` times in a row and counts as stopped at the next failure, and at once when the request was refused for what it holds, such as a conversation that is too long. In place of a judge, a planner or an agent that looks something up, a fresh one is started after the same pauses.

When tasks are open and nobody was at work for `stillMs`, because pieces wait for each other in a circle or something asked for will never come, the lowest agents that wait are told so and go on without it. One that does not go on is stopped after `idleNudges` such messages.

When the conversation of an agent was shortened to a summary, the plugin gives it the user's words, its task and its expected results again, word for word.

### Goal lists and planners called back

The goals of a plan team are a list, worked on in order, each by a fresh manager named `<team>-<NN>`, with `-` for each `/` of the team's id, and `<team>-<NN>-<k>` for the next ones, `k` counted from 2 over the whole life of the plan; a name longer than 32 characters loses its start. Plan goals start in this order: the first goal of the team that makes the whole, then goals whose `needs` are all reached, then the rest. With `gating.needs: true`, the default, a goal waits for every goal it needs, and a list that waits for a goal nobody will reach ends with that reason. `goalsAtWork` bounds the plan goals at work at a time.

When lists end, or a goal is stuck under `missesBeforeWayOut`, a fresh planner is started with the user's task word for word, the latest requests of the user, where the plan stands, the teams and who is at work on them, and the paths of the plan and its records. It may add goals or teams, rewrite or divide a goal that was not reached, or delete a goal's file to give it up, and then calls `submit_plan`; a planner that ends without the call changes nothing. A plan submitted again that fails its check is refused with `PLAN_INVALID`, and the planner can mend it and submit once more. When the files were changed after the check that passed and fail it once the planner has ended, the problems are added to `results/PLAN-PROBLEMS.md`, and the plan in force stays. At most `replans` planners are called back in one run.

After a planner's change every list that ended before its last goal goes on with a fresh manager, except one the user stopped. The manager of a goal at work that the planner changed or deleted is ended, after the verdict when a judge has its hand-over, and a changed goal gets a fresh manager; a goal of which only spaces and line breaks differ keeps its manager. A goal whose manager says that it cannot be done is not tried again before a planner has looked. A list that ended early and that no planner will look at stands on `PAGE.md` as waiting for the user.

### The whole and its parts

`WHOLE.md` declares the whole. Front matter `owner:` is required and names the team that makes it, directly under `teams/`. `join:` is the command that puts all parts together, and `open:` says how a person opens the whole. The body says what the whole is, and everybody who makes or judges a part is given it. `requireWhole: true` refuses a plan without `WHOLE.md`. Every `TEAM.md` then names in `part:` the one folder its team works in, written from the run folder; it may not be absolute, be or leave the run folder, overlap another team's part, or be, hold or lie in `partsDir`. The first goal of the team that makes the whole may not have `needs`. A `start:` line is refused with the text that says what `join:` has to do.

At every hand-over of a team, the folder its manager works in is copied to `<partsDir>/<team>/<n>/`, and the copy is made read-only. For a team directly under `teams/`, the joining command then runs in the newest version of the owner's folder, in a shell with two variables:

- `PARTS` names a folder that holds a copy of the part of every team directly under `teams/`, under the team's name: the version that is handed over, and of every other part the newest accepted one; a part without an accepted version is not there yet. The command may change what is in it. The part of a team inside another one is not there; it comes in with the outer part.
- `WHOLE` names an empty folder that the command puts the whole into. What the command makes goes only there.

The command prints one line `joined <team>: <what came in>` for each part that came in, and fails when the parts do not go together. The judge then looks at the whole in `<partsDir>/whole/<n>/`; a part whose folder holds no file, and of which the command says nothing, is judged without the whole. Three outcomes send no judge:

- The command fails, puts nothing into `WHOLE`, runs longer than `joining.timeoutMs`, or no longer brings in a part that came in before. The maker gets the end of its output, at most `joining.outputChars` characters, and it counts as a miss. A new version of the team that makes the whole has to bring in every part that has a version, and every part that waits because the command did not bring it in before.
- The command says nothing of the part that is handed over. Whoever makes the command gets the output, as a request if nobody is at work there, and the hand-over waits. After `goalAttempts` such requests for the same part, or when the user stops such a request, the manager that waits counts as stopped, without another attempt.
- The work folder does not exist or is a link. The maker is told so, and it counts as a miss.

In a plan with `join:`, the hand-overs of other teams directly under `teams/` wait until the team that makes the whole has an accepted version, and an agent of that team that asked for such a part is told where it lies until then; when its goals have ended without one and nobody works for it, the managers that wait count as stopped. When another part went in while the judge looked, the command runs once more before the version goes in. A version of the same part that went in first sends the maker back to bring its own work onto that one, which is no miss.

The command is written by agents and runs with the sandbox policy of the first agent: it may do what a command of the first agent may.

`<partsDir>/<team>/current` always points to the newest version that went in, and `<partsDir>/INDEX.md` lists every part with its version and the teams that use it. With `join:`, `<partsDir>/whole/current` points to the whole it went in with; without it there is no `<partsDir>/whole/`, and the newest version of the team that makes the whole is the whole. A link in a part that names a file of the same part by its whole path is relative in the copy, so that a version does not change with the folder it was copied from. Versions beyond the newest `versionsKept` are removed, except the one that was the newest before and those in a whole that a judge is looking at. The managers of teams that use a part are told of a new version, and so is each piece that names the team in `uses`. A new version of a team inside another one becomes a request to the outer team, whose judge checks that it was taken in; until then the outer part stays as it was.

A manager works in the team's `part`, or in a copy named `<part>-g<goal number>` or `<part>-r<request number>` while somebody else works there, or when the team has an accepted version and somebody else left work there that was not accepted; the accepted result is always `<partsDir>/<team>/current`. The folder of a team that a request opens is made beside the part of the outer team, or of the team that makes the whole.

### Heavy commands

`heavy` names tool calls that need much of the machine, such as a renderer, a proof checker or a browser. Each waits for one of `heavy.count` places, and none but the first starts while less than `heavy.freeMemoryPercent` of the memory is free. The joining command takes a place too and is the first to get one; after it comes the work for the older line of the user, and for the same line a judge before the agents that make something. A command that goes on in the background keeps its place until it has ended, except one of the first agent, which cannot end it while it waits for the work on its plan. Two heavy commands start at least `heavy.pollMs` apart unless the one started last has ended, because what was just started has not taken its memory yet. How much memory is free is known on macOS and Linux only; elsewhere only the count holds. Unset, nothing waits.

```yaml
heavy:
  count: 5
  commands:
    - { tool: '^bash$', command: 'blender|lake build' }
    - { tool: '^browser_' }
```

### What judges see from before

- With `pictures`, an absolute folder of pictures the run was given, every manager, worker and judge gets the names of the picture files in it, and a judge is asked to judge also by how the result looks beside them.
- With `judgePictures.keep`, a judge may name that many pictures it took and other files that show the result. They are copied to `results/pictures/<team>/<agent>/<review>-<reached|open>/`, and the next judge of the same agent is told where they are; a judge of another agent of the team is told only of those kept with the newest accepted result of the team that has some. A picture is kept from any path and any other file only from inside the working directory; a missing file, or one larger than `judgePictures.maxBytes`, is left out and named in the agent's record.
- `results/USER.md` holds what the user said after seeing a result. Every later agent and judge of the team it is about, and of the teams inside that one, is given it, whole unless `limits.userChars` is set.

<a id="messages-from-outside"></a>
### Messages from outside

With `messagesDir`, an absolute folder, the plugin looks into it every `messagesPollMs` milliseconds and takes up each new `*.json` file in name order. Write a file under another name and rename it when it is complete.

- `{ "text", "pictures"? }` is a line of the user. `pictures` lists paths, absolute or from the folder. What was done stands in `delivered/<file>.answer.txt`. The file stays until a plan is worked on.
- `{ "to", "text" }` is a message to the agent with that name or Session id, delivered as from the user. When somebody else has that agent's task by now, the message goes to that one, and `delivered/<file>.answer.txt` says so. `"verdict": true` marks words the user said after seeing the result: they are also kept in `results/USER.md`, about the team named in `"about"`, about every team for `"about": "whole"`, and otherwise about the team of the agent that gets the message; for one without a team, about every team. Such a message goes to `failed/`, and nothing is delivered, while no plan is worked on or when `about` names no team.

Each file is moved to `delivered/`, or to `failed/` beside a `<file>.error.txt` that says why.

### Continuing a stopped plan

With `continuePlan: true` the first agent writes no plan and gets no tool from the plugin. When it receives its task, the plugin reads the plan folder and takes the plan up where it stood, without a model request for that agent. A goal that `results/STATUS.md` records as reached stays reached, every other goal that is next in its list and every open request gets a fresh manager, and a team or a request that the user stopped stays stopped, while a goal of which the user stopped only the manager gets a fresh one. Versions no judge decided on are removed. What the user asked for at the start is read from `results/TASK.json`; other words given at the start of the continued run open a request of their own. When the plan fails its check, as after a stop in the middle of a planner's change, the plan from before that change takes its place, the files that failed are moved to `results/plan-unread-<n>/`, each `MATERIAL.md` stays as its team wrote it, and `PAGE.md` says so; a change that was half written and passes the check is worked on as it is. A plan that fails its check without such a copy ends the turn with `PLAN_INVALID`, and one without a fitting record with `PLAN_NOT_CONTINUABLE`. The first agent's turn ends as `blocked` when nothing is left to do.

Without `continuePlan`, a plan submitted in a folder that was worked on before starts at the first goal of each list. Open requests, what the user stopped or accepted, and the versions in `partsDir` are not taken up, also when the new plan is continued later; earlier posts are read again, and the numbers of requests, posts and versions go on.

### Minimal configuration

A plugin without a bundle patch mounts through `cordis.yml` rows. This row gives each role its agent preset and keeps every default:

```yaml
- name: '@deepseek-ai/dsh-tool-planned-teams'
  config:
    planner: { agentPreset: planner }
    manager: { agentPreset: manager }
    worker: { agentPreset: worker }
    judge: { agentPreset: judge }
```

A role may add `provider` with `model` to pin its model; without them a started agent follows its parent's model. The first agent runs in the composition it was launched with, so `planner` applies to planners called back. `answerer` is the role that looks answers up, by default the same as `judge`. `withhold` names tools of other plugins that no agent of the composition is shown, the first agent included; a tool that an agent's own scope registers is not hidden by it.

The plugin needs the services `tools`, `subagents`, `workingDirectory`, `goals` and `shell`. Set `maxDepth` of the subagent runtime to 3 or more: with 2, every piece goes to one worker and no worker can hire. The four commands of the user are registered where the composition has the command registry of [`dsh-commands`](../../interaction/commands/README.md).

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-planned-teams) lists every field with its default and constraints. Load rejects a role with `provider` but no `model` or the reverse, two tools with the same name, a `messagesDir` or `pictures` that is not absolute, a `pictures` that is not an existing folder, a `partsDir` or `rulesFile` that is absolute or leaves the working directory, and a regular expression under `heavy.commands` that does not compile.

### Failures

Each failure below reaches the model as the error of the call that caused it. With `continuePlan`, `PLAN_PROVIDER_UNAVAILABLE`, `PLAN_PROVIDER_UNSUPPORTED`, `PLAN_INVALID`, `PLAN_NOT_CONTINUABLE` and `PLAN_RUNNING` end the first agent's turn instead; the `agent/error` event carries the code, and the Session log only the message.

| Code | When |
|---|---|
| `PLAN_PROVIDER_UNAVAILABLE` | The configured subagent provider is not registered. |
| `PLAN_PROVIDER_UNSUPPORTED` | The provider lacks agent preset selection, a depth limit, or structured output for judges, inherits parent context, or lacks model selection while a role names a model; or the subagent runtime allows fewer than two levels of agents. |
| `PLAN_INVALID` | The plan folder failed its check; the error lists every problem with its file. |
| `PLAN_NOT_CONTINUABLE` | `continuePlan` is set and `results/STATUS.md` records no standing that fits the plan. |
| `PLAN_NOT_PLANNER` | An agent other than a planner called `submit_plan`. |
| `PLAN_RUNNING` | A plan was submitted, or was to be continued, while another plan is worked on. |
| `PLAN_DIVISION_INVALID` | What `divide` or `hire` was to give out has problems, the caller's task is over or with a judge, or nobody can be started below a caller of `hire`; the error lists every problem, and nothing was given out. |
| `PLAN_REQUEST_OPEN` | The manager of a request called `divide` or `handover` before `take_on`, or `take_on` with something to mend or a second time; or a post with `wants: thing` asks for the caller's own task, or for a thing no team has when no more teams may be opened. |
| `PLAN_POST_UNKNOWN` | A post answers a post the list does not have. |
| `PLAN_NO_TASK` | An agent without a task of the plan called one of the tools, or one whose task was given back or given to somebody else called any of them but `handover`, which answers that the work has ended. |
| `PLAN_CHECK_MISMATCH` | The `check` of a hand-over does not have one entry for each expected result. |
| `PLAN_ROOT_UNREAD` | An agent wrote to the agent nobody hired through `messageTool` while its plan is worked on. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the parts of the plugin work together and where state is kept; observable behavior is covered in [Use this package](#use-this-package).

### Design concept

An agent that may choose between doing a task and dividing it does it alone, so no agent is asked. It is asked what it can see inside each piece, and the program makes the team. An agent that made a result never decides that it is done, and the agent that checks it looks before it reads what the maker says. Everything asked for, by the planner, the user or an agent, goes the same way: a task with expected results, a manager, pieces, judges. Every rule concerns one divider and its pieces, or one team, so the same code serves a tree of any size.

### Places and agents

The plugin keeps one *seat* for each task: who gave it, the pieces it was given out in, its expected results, what judges left open on it, and its state (`waiting`, `working`, `queued`, `judging`, `accepted`, `stopped`, `replaced`, `returned`). The agent of a seat comes and goes: with the delivery the plugin uses, an agent whose turn ends is put away and `ctx.subagents.prompt` brings it back. Managers of plan goals and requests, planners, judges and agents that look something up are started as children of the agent nobody hired; a piece is started as a child of its divider inside `ctx.subagents.maintain`, which brings a put-away divider back for the start without running it.

Each seat's task is also a goal of the `goals` service in its agent's Session. The goal is created disarmed, completed when a judge or the user accepts the result or when the manager of a request has only answered or passed on its words, blocked when the agent stops or its task goes to another agent, and resumed when the agent is brought back; it is never armed, so no goal-round driver continues the agent.

### The main loop

`submit_plan` works on the plan inside its own call. The loop starts every plan goal that may start, writes `results/STATUS.md` and `PAGE.md`, calls a planner back while lists ended or goals are stuck and call-backs remain, and waits until something has changed. It returns once no goal, no request and no planner is at work. A timer keeps the process alive meanwhile, because everybody may be waiting for a place, for memory or for the user.

### State and records

The seats, their counts and the queues are held in memory by the plugin instance, and none of it is written to the Session log. The plan folder and the parts folder keep what a reader or a continued run needs:

| Path | Content |
|---|---|
| `results/STATUS.md` | One line for each plan goal: `reached`, `at work (<manager>)`, `stopped: <reason>` or `not started`. |
| `results/<agent name>.md` | One record for each manager and worker: its task, how it was given out, its hand-overs, the judges' findings and how its work ended. The records of its pieces are under `results/<agent name>/`. |
| `results/TASK.json`, `results/task/` | What the user wrote to the first agent before the plan was submitted, and the pictures that came with it. |
| `results/EARLIER.json` | The highest number of a request, and of a version in each place under `partsDir`, that earlier plans in this folder had given. A continued run takes up nothing up to these numbers. |
| `results/plan/` | The plan as it was last taken over, when the run began or after the last change of a planner that passed its check, with the teams requests have opened since. |
| `results/FOLDERS.json` | Which version of a part each work folder holds, what it was copied from, and whose unfinished work is in it. |
| `results/STOPPED`, `results/TAKEN-AS-IT-IS` | The teams the user stopped, each with the number of the last request that the stop applies to, and the goals and requests the user accepted without a judge. A stopped request has that in its `STANDING.json`. |
| `results/USER.md`, `results/pictures/`, `results/PLAN-PROBLEMS.md` | What the user said after seeing a result, the files judges kept, and the problems of a changed plan that could not be used once its planner had ended. |
| `posts/<NNNN>-answer/` | Pictures that came with an answer of the user. |
| `<partsDir>/<team>/<n>/`, `<partsDir>/<team>/current` | Read-only versions of a part, and a link to the newest one that went in. A version that went in holds a `.accepted` file, and `.last` beside the versions holds the highest number given, so that no number is given twice. |
| `<partsDir>/whole/<n>/`, `<partsDir>/whole/<n>.parts/`, `<partsDir>/whole/current` | What the joining command made; the copies of the parts it was given, which the whole may have links to; and a link to the newest whole that went in. `<n>.joined` or `<n>.kept` beside them names the parts that came in. Earlier wholes are removed. |

Files that are replaced as a whole are written to a second name and renamed, and versions, work folders, the plan folder of a new team and the kept plan are made under a second name and renamed, so a stopped process leaves none of these half-written under its real name. Made in place are the copies of pictures, the copies of the parts for a joining command, the copy of a new team's folder in `results/plan/`, and a kept plan that a continued run puts back. On macOS a folder is copied with `/bin/cp -c -R`, which clones files on APFS; elsewhere Node's `fs.cp` asks the volume to clone and copies in full where it cannot. A link inside a part is copied as a link.

### Render intent

Every tool presents a generic card with a title that names the action, such as `Give out 3 pieces`, `Hand over` or `Post`; `divide`, `hire`, `take_on` and `post` show their main text as raw input. Results present generic cards.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config and its schema, `submit_plan`, and the wiring of the parts below. |
| [`src/settings.ts`](src/settings.ts) | The configuration checked and with every default filled in. |
| [`src/colony.ts`](src/colony.ts), [`src/seats.ts`](src/seats.ts) | The shared state: seats, the run, messages to agents, and the line for a free place. |
| [`src/tools.ts`](src/tools.ts), [`src/texts.ts`](src/texts.ts) | The definitions of the tools, and every text a model reads. |
| [`src/lists.ts`](src/lists.ts), [`src/order.ts`](src/order.ts), [`src/standing.ts`](src/standing.ts), [`src/kept.ts`](src/kept.ts), [`src/plan.ts`](src/plan.ts) | Goal lists, planners called back, the start order, where a stopped plan stood, the kept task and plan, and reading and checking the plan folder. |
| [`src/pieces.ts`](src/pieces.ts), [`src/division.ts`](src/division.ts) | Giving out a task in pieces and taking it back, and the checks of a division. |
| [`src/lines.ts`](src/lines.ts), [`src/requests.ts`](src/requests.ts), [`src/rules.ts`](src/rules.ts), [`src/typed-lines.ts`](src/typed-lines.ts), [`src/attached.ts`](src/attached.ts), [`src/outside.ts`](src/outside.ts), [`src/user-notes.ts`](src/user-notes.ts) | What is asked for while the plan is worked on, the rules file, and the ways a line comes in. |
| [`src/board.ts`](src/board.ts), [`src/posts.ts`](src/posts.ts) | Bringing posts to whom they concern, and their files. |
| [`src/reviews.ts`](src/reviews.ts), [`src/verdict.ts`](src/verdict.ts), [`src/stuck.ts`](src/stuck.ts), [`src/pictures.ts`](src/pictures.ts) | Judging, the judge's report, the count of judges in a row, and the files judges keep. |
| [`src/whole.ts`](src/whole.ts), [`src/join.ts`](src/join.ts), [`src/versions.ts`](src/versions.ts), [`src/parts.ts`](src/parts.ts), [`src/folders.ts`](src/folders.ts), [`src/copies.ts`](src/copies.ts) | The whole, the joining command, versions of a part, `INDEX.md`, and the folders teams work in. |
| [`src/starts.ts`](src/starts.ts), [`src/briefs.ts`](src/briefs.ts), [`src/attending.ts`](src/attending.ts), [`src/goals.ts`](src/goals.ts), [`src/commands.ts`](src/commands.ts) | Starting and ending agents, what each is told first, following their turns, their goals, and their background commands. |
| [`src/outage.ts`](src/outage.ts), [`src/stillness.ts`](src/stillness.ts) | Agents whose model could not be asked, and the look at whether anybody is still at work. |
| [`src/heavy.ts`](src/heavy.ts), [`src/places.ts`](src/places.ts), [`src/lanes.ts`](src/lanes.ts) | Places for heavy commands, places given out in order of rank, and queues whose tasks run one after another. |
| [`src/page.ts`](src/page.ts), [`src/showing.ts`](src/showing.ts), [`src/records.ts`](src/records.ts) | `PAGE.md`, what agents are shown of it, and the files under `results/`. |
| [`src/error.ts`](src/error.ts) | `PlannedTeamsError` and its codes. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the services this package builds on and the generated references for its tools and configuration.

- [Subagent subsystem](../../../docs/subsystems/subagent.md) — how child agents are started, named, limited and addressed.
- [Subagent runtime](../../subagent/subagent/README.md) — the `ctx.subagents` service, its depth limit and its limit of live agents.
- [Agent presets](../../preset/agent-preset/README.md) — how each role's `agentPreset` composes an agent.
- [Shell service](../../shell/shell/README.md) — the executor that runs the joining command.
- [`tool-hire`](../tool-hire/README.md) — hiring by deployment-listed roles, with review, without a plan folder.
- [Tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-planned-teams) — the generated description and schema of `submit_plan`.
- [Experimental status](../README.md#status) — what the experimental group promises and what it does not.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schemas

#### What the model sees

The generated [tool catalog entry](../../../docs/tool-catalog.md#deepseek-aidsh-tool-planned-teams) shows `submit_plan`, the only definition the first agent sees; its description names `planDir` and `partsDir` and states the front matter of `WHOLE.md` and `TEAM.md`. [`src/tools.ts`](src/tools.ts) defines the others, which exist only in the scope of the agents the plugin starts: `divide`, `handover` and `post` for a manager, `take_on` besides for the manager of a request without a thing, `hire`, `handover` and `post` for a worker, and `maker_account` for a judge. The names come from `tools`.

#### Token effect

A fixed schema cost on each request where a tool is visible. No agent sees all definitions.

#### KV Cache effect

Prefix-stable while the configuration and tool visibility are unchanged.

### First message of a started agent

#### What the model sees

A manager or worker starts with one user-role message of headed sections, in this order: `# What the user asked for, word for word`, `# The pictures`, `# What the user has asked for since`, `# What the user said after seeing the result`, `# Project`, `# Your team` (only the manager of a plan goal or a request), `# Notes`, `# The material, as your team has read it`, `# What others found out`, `# The whole and the parts`, `# What your task is a part of`, `# Your task`, `# What could already be seen inside it`, `# What you use from others`, `# Expected results`, for work somebody had before `# Work on this goal before you` (a plan goal) or `# Work on this task before you` (a request or a piece) with the judges' findings and the paths of the records, and for the manager of a plan goal `# What your team is told about the material`, which asks it to write `MATERIAL.md`. The manager of a request without a team gets `# The things and their teams` and `# The latest requests, and what became of them` before its task and `# First` at the end, which asks for `take_on`; it gets the sections about the thing with the result of `take_on`. For work that the user has accepted already, `# First` asks the manager to hand over what is there. Sections without content are left out.

#### Token effect

What the user wrote before the plan was submitted is given whole, and so is each later request of the user about the agent's team or a team around it, the one its work belongs to, and each its manager takes along; of other requests, and of stopped ones, an agent gets only the sentences that hold for all work. The names of the files in `pictures`, the `open:` and `join:` lines of `WHOLE.md`, and what a giver writes about a piece besides its `what` have no bound, and a manager of the team that makes the whole gets an entry for each team directly under `teams/`. The other sections are bounded by their fields under `limits` or `shown`; what the user said after seeing a result is bounded only when `limits.userChars` is set. Every started agent pays for a fresh context in its own preset.

#### KV Cache effect

Each started agent has an independent request cache. Nothing of its conversation enters the request prefix of whoever gave it the task.

### Tool results

#### What the model sees

`divide` returns who has each piece, whether it became a team or went to one agent, and when the manager is called again. `hire` returns the name of whoever has the part. `take_on` returns what is known about the thing. `post` returns the number of the post and where it went. `submit_plan` returns, at the end of the run, one line for each team and each request of the user; a planner that was called back is told at once that the plan passed its check and is taken over. `handover` returns the expected results with a request for the maker's own check, the open results of that check, or one of the answers that end the turn. The answer to a hand-over that goes to a judge is fixed:

##### Hand-over that goes to a judge

```markdown
Handed over. A judge will check it against the expected results, and you will get a message with what it found. Nothing more is needed from you until then: end your turn.
```

#### Token effect

A few dozen tokens for most results. A request for the maker's own check repeats the expected results, and `take_on` adds the sections about the thing once.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Messages to makers and dividers

#### What the model sees

Makers and dividers read user-role messages delivered as from the user: a judge's findings with the changes to make, also on a task that changed while the judge looked; a joining command that failed, with the end of its output; a version of the same part that went in first; a piece that is done, stopped, not started, stuck, given back, stopped by the user or long at work, with the ways to act on it; a new version of a part the team uses; words of a request the agent is to take along, or that somebody else takes up on the same thing; a post about the agent's thing, an answer to its own, and something it asked for that is there, that judges in a row left open, that was only a question, or that is not coming; sentences of the user that hold for all work or were replaced; that nobody is at work any more; that its model can be asked again; and the text of outside messages, word for word.

#### Token effect

Each message is bounded by the account, finding and output limits it carries; words of the user, messages from outside and the expected results it repeats are given whole.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Notices

#### What the model sees

An agent that would end its turn with its task open and nothing on its way reads a user-role message with the source kind `planned-teams` and the form `notice`, and the turn goes on. The manager of a request that has not called `take_on` gets another one, which names `take_on`. The same form carries the question about a background command that goes on, the words of the task after the conversation was shortened, and, for the first agent, what became of a line the user typed to it:

##### Notice to an agent whose task is open

```markdown
Your task is still open: nothing counts as done until handover has accepted it. Go on with it and hand over when your result meets the expected results. If it cannot be done as asked, hand over that instead, with handover and `cannot`.
```

#### Token effect

About sixty tokens for each notice, at most `idleNudges` in a row. The words of the task are given again once for each shortened conversation.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Judges

#### What the model sees

A judge's first message is complete in itself: the user's words as every agent gets them, `# Project`, the notes for judges, `# What the maker was given to do`, for a piece `# What it is a piece of` with the first line of each other piece, `# Expected results` with what the maker left out and why, `# The material, as the maker's team has read it`, `# The pictures`, `# Pictures and files of this part from before`, for a hand-over that became a version `# What the whole is` and `# Where to look` with the whole and the version before, and `# Where the maker says the result is`. The maker's account, the maker's own check and the review before come as the result of `maker_account`. The report is captured as structured output with one finding for each expected result, the changes to make, the evidence, whether the version is nearer than the one before, and, with `judgePictures.keep`, the files to keep.

#### Token effect

Every judge pays for a fresh context. The user's words are given whole, and the task, account, findings and material are bounded by `limits`.

#### KV Cache effect

Each judge has an independent request cache and is disposed after its report.

### Agents that look something up, and planners called back

#### What the model sees

An agent that looks an answer up starts with `# The question`, `# What is being made`, `# Where to look` and `# Your answer`, and reports the answer as structured output. A planner called back starts with `# What was asked for, word for word`, `# What the user has asked for since` with the latest `shown.requests` requests, shortened, `# Where the plan stands`, one line for each list that ended and each expected result on which a goal is stuck, and `# The things and who is at work on them`, then the paths of the plan and its records, and what it may change before it calls `submit_plan`, with what a change to the file of a goal at work does.

#### Token effect

One fresh context for each question that nobody at work answered, and one for each call-back, at most `replans` in one run.

#### KV Cache effect

Each has an independent request cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the package does not yet support or has not yet been used for. They are current constraints, not a task backlog.

- **No run with real models has used it** — requests, posts, the program's choice between team and worker, and the joining command have been run with scripted agents only. Whether more or deeper teams make better results is not shown.
- **The first division is the planner's** — which teams a plan starts with follows from the planner's files alone; the plugin's rule applies from the first `divide` on.
- **What is inside a piece is the giver's word** — the plugin counts what the giver names and cannot see what the giver leaves out. A giver that names one thing gets one worker.
- **An objection has no way of its own** — an agent that finds an accepted version wrong can post a need, which the team answers as a request; nothing takes a version out again.
- **What a person types into a post's file is not read** — posts are written from memory, so text added by hand under `## Answers` is overwritten. `/answer` is the way.
- **State is held in memory only** — a continued run starts fresh managers from the files; what an agent had in its conversation and did not write down is lost.
- **Copies have no size limit** — nothing bounds the size of a part; on a volume without cloning, each kept version of a large part and the copies of all parts beside each kept whole take their full size again.
- **The commands under `heavy` are matched by the text of the call** — a heavy program that a script starts under another name is not seen.
- **A verdict is a model's judgement** — apart from the joining command, nothing checks a judge's findings, and two judges can judge the same result differently.
- **No recorded Session** — the flows are tested in the real runtime with scripted agents; no recorded-Session snapshot covers the model-visible text.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above and the package code.

Open directions: a joining command on every level of a division; two versions that work alone and fail together; a check of one team that another team wants changed; an answer to the user within minutes that says what becomes of work under way on the same thing; keeping run state in the Session log so that a resumed Session continues it; and a recorded Session.

</details>
