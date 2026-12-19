/**
 * The in-process fork provider: a continuable provider whose children start
 * with the parent's history, through its completed turns or, with `cut: step`,
 * through the parent's open turn up to its in-flight reply. The subagent
 * manager selects and forks that history.
 * @module @deepseek-ai/dsh-subagent-fork-in-process
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SubagentCapabilities, SubagentProvider } from '@deepseek-ai/dsh-subagent'

export const name = 'subagent-fork-in-process'
// `tools` is deliberately NOT injected — same rationale as subagent-spawn-in-process: the
// per-run structured runtime gates its capture-tool registration on `tools`
// itself, so this backend's apply timing (and the delegation tool's position
// in the model-visible tool list) is unchanged by structured output.
export const inject = ['subagents']

/** Config: the registry name to register the provider under and where the inherited history ends. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
  /**
   * Where the inherited history ends (default `turn`). `turn`: at the parent's last completed turn,
   * so a parent still inside its first turn passes nothing on. `step`: before the parent's in-flight
   * assistant message, so a child started from a tool call inherits everything the parent's model
   * had been sent when it wrote that message.
   */
  cut?: 'turn' | 'step'
}

export const Config: z<Config> = z.object({
  providerName: z.string().default('fork'),
  cut: z.union([z.const('turn'), z.const('step')]).default('turn'),
})

/**
 * The fork provider. Supports `depthLimit` and `outputSchema` (via the shared
 * in-process structured runtime), `agentOptions` (merged over the parent
 * route). The child inherits its parent's preset composition.
 */
class ForkInProcessProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = {
    agentOptions: true,
    agentPreset: false,
    outputSchema: true,
    depthLimit: true,
  }
  readonly inheritsParentContext = true
  readonly continuable = true

  constructor(readonly name: string, readonly inheritedCut: Config['cut']) {}
}

export function apply(ctx: Context, config: Config): void {
  ctx.subagents.registerProvider(new ForkInProcessProvider(config.providerName, config.cut))
}
