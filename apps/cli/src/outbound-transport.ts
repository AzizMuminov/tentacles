/** The launch environment's HTTP/2 choice for this process's outbound requests. */

import type { DispatcherOptions } from '@deepseek-ai/dsh-http-proxy'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'

/** Launch variable that turns HTTP/2 off for every outbound request of this process. */
export const HTTP2_ENV_NAME = 'DSH_HTTP2'

/**
 * Resolve the dispatcher options the launch environment asks for.
 *
 * undici sends every request to one origin over a single HTTP/2 connection, and a server can reset
 * the streams on it while a saturated uplink delays their bodies. `off` gives each concurrent
 * request an HTTP/1.1 connection of its own.
 * @param environment - this run's launch environment.
 * @returns `{ allowH2: false }` for `off`, and no override when the variable is unset or blank.
 * @throws Error when the variable holds any other value, so a mistyped choice cannot keep HTTP/2 unnoticed.
 */
export function outboundDispatcherOptions(environment: Pick<LaunchEnvironmentSnapshot, 'get'>): DispatcherOptions {
  const value = environment.get(HTTP2_ENV_NAME)?.value.trim() ?? ''
  if (value === '') return {}
  if (value === 'off') return { allowH2: false }
  throw new Error(`dsh: ${HTTP2_ENV_NAME} accepts only "off"; unset it to keep HTTP/2`)
}
