import { describe, expect, it } from 'vitest'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { HTTP2_ENV_NAME, outboundDispatcherOptions } from '../src/outbound-transport.ts'

/** A launch environment whose process layer exports `value` under the HTTP/2 variable. */
function exported(value: string): ReturnType<typeof createLaunchEnvironmentSnapshot> {
  return createLaunchEnvironmentSnapshot([{ source: 'process', values: { [HTTP2_ENV_NAME]: value } }])
}

describe('outboundDispatcherOptions', () => {
  it('makes no transport choice when the variable is unset or blank', () => {
    expect(outboundDispatcherOptions(createLaunchEnvironmentSnapshot([]))).toEqual({})
    expect(outboundDispatcherOptions(exported('  '))).toEqual({})
  })

  it('turns HTTP/2 off for the value off', () => {
    expect(outboundDispatcherOptions(exported('off'))).toEqual({ allowH2: false })
    expect(outboundDispatcherOptions(exported(' off\n'))).toEqual({ allowH2: false })
  })

  it('refuses any other value and names the variable', () => {
    for (const value of ['false', '0', 'OFF', 'on']) {
      expect(() => outboundDispatcherOptions(exported(value))).toThrow('dsh: DSH_HTTP2 accepts only "off"; unset it to keep HTTP/2')
    }
  })
})
