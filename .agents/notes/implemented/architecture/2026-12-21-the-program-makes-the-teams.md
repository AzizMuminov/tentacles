# Agent Note: The program makes the teams

Status: implemented

English | [中文](2026-12-21-the-program-makes-the-teams.zh.md)

## Problem

In the first version of [`tool-planned-teams`](../../../../packages/experimental/tool-planned-teams/README.md) a manager chose at each hire between one worker and a team with a manager of its own, and a worker chose between making its task itself and hiring for it. In four runs with models, 79 managers of goals took on 351 workers and 16 teams, those teams took on 28 workers and no team, and in the last of the runs 2 of 108 workers hired anybody. The tree stayed flat whatever the job was, and the manager that stayed longest had a conversation of 839,000 tokens.

Three more things kept a line of the user from becoming a team while the work went on. Only a planner called back at the end of a goal list could add a team beside the others. An agent could write to those it had hired and to whoever had hired it, so nobody could ask another team for anything. A team whose last goal was reached could hand nothing over, so everything new went to the manager that was still there.

## Decision

**The giver says what is inside a piece, and the program makes the team.** `divide` and `hire` take `inside`: what the giver can already see in the piece that could be made and checked by itself and is enough work for one agent. Two or more entries make a team, and anything else goes to one worker, on every level. No parameter asks for a team or a worker. How many teams one line of the user may open is a setting that no agent is told of; the page the user reads names each piece that went to one agent because of it.

**Every line of the user opens a goal of its own.** Its manager was hired by nobody, starts from the user's words, and says first which thing they are about. The goal runs beside all others, also when somebody else is at work on the same thing.

**A post names a thing, not an agent.** The program takes it to whoever has that thing, to a fresh agent that looks the answer up, or to the user, or opens a request for it.

**Giving out ends the manager's turn.** The manager is put away with its conversation and brought back when there is something to decide. While it waits it takes no place among the live agents and reads nothing of what its pieces do.

**A version is joined before it is judged.** The joining command runs at each hand-over in a folder in which only that version is new, and a version of which nothing arrived in the whole gets no judge. Before, judges were pointed to the last accepted whole; in one run 27 of them were sent to one in which nothing stood yet.

## Alternatives considered

**A planner that can be hired and turns itself into a manager or a worker.** Whoever may choose to be the only worker is the agent whose choice kept the tree flat, so it would make the whole task alone.

**Stronger words in the role texts.** The texts told every worker to hire when its task was more than one agent can do well, and 2 of 108 did.

**A role list with a team in it, as before.** The giver has read and divided everything by the time it chooses, and a team then looks like one level too many.

**Writing to other agents by name.** Names change whenever a goal goes to its next manager, and in a large tree nobody knows who has what.

## Consequences

What is inside a piece is the giver's word: a giver that names one thing gets one worker, and one that names too much opens a team that was not needed. Plan goals, requests and pieces all go the same way, as a task with expected results, a manager or worker, pieces and judges, so one implementation serves them all.

The rules have been run with scripted agents only. That deeper trees or more teams make better results is not shown.

`tests/pieces.spec.ts` covers who becomes a team, `tests/lines.spec.ts` the lines of the user, `tests/board.spec.ts` and `tests/posts.spec.ts` the posts, and `tests/reviews.spec.ts` and `tests/join.spec.ts` joining and judging.
