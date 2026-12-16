# Agent Note: Creators wait for reporting children

Status: implemented

English | [中文](2026-11-29-creators-wait-for-reporting-children.zh.md)

## Problem

A local subagent settled as soon as it was idle with an empty inbox, even while a child it had started with parent delivery was still running. The manager released the creator, and the child's later settlement notice was dropped, because a notice is not delivered to an offline parent. A creator that ended its turn to wait for results, as the delegation guidance instructs, reported to its own parent before its children finished and never received their answers. Delegation below the first level lost results.

## Decision

A local Activation stays resident while any resident child with parent delivery names it as direct creator. `SubagentManager.staysResident()` owns that rule together with the queued-input rule, and both natural settlement and `waitForTreeWork()` consult it. A child that leaves the tree, through settlement or startup rollback, renews its resident creator's settlement check through `wakeCreator()`.

Three cases settle a creator regardless of its children: a live failure, structured input that is staged or committed, and children with caller delivery. A failed creator cannot use a notice, closed input rejects it, and a caller-delivered child sends none.

Host completion does not join a member that waits only for children. Each child is joined on its own state, so a creator above a parked child stays resident without delaying the host, as a parked child does.

The residency matches [continuable subagent conversations](../../archived/feature/2026-07-28-continuable-subagent-conversations.md), and the result timing matches [unified subagent activations](../../archived/simplification/2026-09-17-unified-subagent-activations.md).

## Alternatives considered

**Release the waiting creator and restore it when a child settles.** A waiting creator would hold no capacity slot. Restoration can fail after the child's result is final, which loses the result. It requires persistence and Session query. The creator's first settlement would still send its own parent a notice before the subtree finished. Residency costs capacity, which a setting raises; those failures need a delivery ledger.

**Have creators call `wait_agent`.** Result delivery would depend on model compliance in every middle agent, and the shared delegation guidance tells agents to end the turn when only waiting remains.

## Consequences

A waiting creator keeps its slot, so a delegation chain occupies one slot per level and cannot grow deeper than `maxActiveSubagents`. A parked descendant keeps each waiting creator above it resident until input reaches it or the tree drains.

`tests/continuation.spec.ts` in `packages/subagent/subagent` covers a creator that waits for one reporting child, a three-level chain, the structured-input exception, caller-delivered children, and host completion above a parked reporting child. The headless `subagent-depth-two-rejection` recorded session covers a two-level chain: the leaf's notice reaches its direct creator and not the root.
