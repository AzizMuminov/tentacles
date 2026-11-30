# Agent Note: 创建者等待回报子级

Status: implemented

[English](2026-11-29-creators-wait-for-reporting-children.md) | 中文

## 问题

本地 subagent 只要空闲且收件箱为空就会结算，即使它以父级投递方式启动的子级仍在运行。管理器释放了创建者，子级随后发出的结算通知被丢弃，因为通知不会投递给离线的父级。按照委派指导结束轮次以等待结果的创建者，会在其子级完成之前向自己的父级回报，并且永远收不到子级的答案。第一层以下的委派会丢失结果。

## 决策

只要仍有采用父级投递的驻留子级把某个本地 Activation 作为直接创建者，该 Activation 就继续驻留。`SubagentManager.staysResident()` 同时拥有这条规则和排队输入规则，自然结算与 `waitForTreeWork()` 都依据它判断。子级因结算或启动回滚离开树时，通过 `wakeCreator()` 让其驻留创建者重新检查结算条件。

三种情况下创建者不等待子级，照常结算：发生实时失败，结构化输入已暂存或已提交，以及子级采用调用方投递。失败的创建者无法使用通知，已关闭的输入会拒绝通知，调用方投递的子级不发送通知。

宿主完成检查不等待只在等待子级的成员。每个子级按自身状态被等待，因此停放子级之上的创建者继续驻留，但不延迟宿主完成，与停放子级本身一致。

驻留方式与[可继续的 subagent 对话](../../archived/feature/2026-07-28-continuable-subagent-conversations.md)一致，结果时机与[统一的 subagent activation](../../archived/simplification/2026-09-17-unified-subagent-activations.md)一致。

## 考虑过的替代方案

**释放等待中的创建者，并在子级结算时恢复它。** 等待中的创建者将不占容量名额。恢复可能在子级结果已确定之后失败，从而丢失结果。它还需要持久化与 Session query。创建者第一次结算时，仍会在子树完成之前向自己的父级发送通知。驻留消耗容量，而容量可以通过设置调高；这些失败则需要一份投递账本。

**让创建者调用 `wait_agent`。** 结果投递将依赖每个中间 agent 的模型遵从，而共享的委派指导要求 agent 在只剩等待时结束轮次。

## 后果

等待中的创建者保留其名额，因此一条委派链每层占用一个名额，深度不能超过 `maxActiveSubagents`。停放的后代会让其上方每个等待中的创建者继续驻留，直到输入送达或树被排空。

`packages/subagent/subagent` 中的 `tests/continuation.spec.ts` 覆盖了等待单个回报子级的创建者、三层委派链、结构化输入例外、调用方投递的子级，以及停放回报子级之上的宿主完成。Headless 的 `subagent-depth-two-rejection` 录制会话覆盖两层委派链：叶子的通知送达其直接创建者，而不送达根。
