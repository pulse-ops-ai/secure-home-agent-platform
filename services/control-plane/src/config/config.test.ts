import { describe, expect, it } from 'vitest'

import { ConfigurationValidationError, parseControlPlaneConfig } from './config.schema.js'

describe('parseControlPlaneConfig', () => {
  it('returns safe loopback defaults when environment is empty', () => {
    const config = parseControlPlaneConfig({})
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 3000,
      environment: 'development',
      logLevel: 'info',
      shutdownTimeoutMs: 10000,
      serviceName: 'control-plane',
    })
  })

  it('parses valid overrides including ephemeral port 0 and ignores unrelated ambient env vars', () => {
    const config = parseControlPlaneConfig({
      PATH: '/usr/bin',
      HOME: '/home/example',
      CONTROL_PLANE_HOST: '::1',
      CONTROL_PLANE_PORT: '0',
      CONTROL_PLANE_ENV: 'test',
      CONTROL_PLANE_LOG_LEVEL: 'debug',
      CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS: '2500',
      CONTROL_PLANE_SERVICE_NAME: 'control-plane-local',
    })
    expect(config).toEqual({
      host: '::1',
      port: 0,
      environment: 'test',
      logLevel: 'debug',
      shutdownTimeoutMs: 2500,
      serviceName: 'control-plane-local',
    })
  })

  it.each(['-1', '65536', '3000.5', 'not-a-port', '', '   '])(
    'rejects invalid CONTROL_PLANE_PORT value %j',
    (badPort) => {
      expect(() => parseControlPlaneConfig({ CONTROL_PLANE_PORT: badPort })).toThrow(
        ConfigurationValidationError,
      )
    },
  )

  it('rejects invalid environment, log level, shutdown timeout, and empty host or service name', () => {
    let caught: unknown
    try {
      parseControlPlaneConfig({
        CONTROL_PLANE_HOST: '   ',
        CONTROL_PLANE_ENV: 'staging',
        CONTROL_PLANE_LOG_LEVEL: 'verbose',
        CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS: '10',
        CONTROL_PLANE_SERVICE_NAME: '',
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ConfigurationValidationError)
    const err = caught as ConfigurationValidationError
    const paths = err.issues.map((i) => i.path)
    expect(paths).toContain('CONTROL_PLANE_HOST')
    expect(paths).toContain('CONTROL_PLANE_ENV')
    expect(paths).toContain('CONTROL_PLANE_LOG_LEVEL')
    expect(paths).toContain('CONTROL_PLANE_SHUTDOWN_TIMEOUT_MS')
    expect(paths).toContain('CONTROL_PLANE_SERVICE_NAME')
  })

  it('rejects unrecognized CONTROL_PLANE_* keys without echoing secret values', () => {
    const fakeSecret = 'ha-token-must-never-appear-in-error-output'
    let caught: unknown
    try {
      parseControlPlaneConfig({
        CONTROL_PLANE_HOME_ASSISTANT_TOKEN: fakeSecret,
        CONTROL_PLANE_SECRET_KEY: 'another-secret-value',
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ConfigurationValidationError)
    const err = caught as ConfigurationValidationError
    expect(err.message).toContain('CONTROL_PLANE_HOME_ASSISTANT_TOKEN')
    expect(err.message).toContain('CONTROL_PLANE_SECRET_KEY')
    expect(err.message).not.toContain(fakeSecret)
    expect(err.message).not.toContain('another-secret-value')
  })
})
