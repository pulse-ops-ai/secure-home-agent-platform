import { createLogger, redactSensitiveText } from '@secure-home/logging'

import { attachSignalHandlers, startControlPlane } from './bootstrap.js'
import { ConfigurationValidationError, parseControlPlaneConfig } from './config/index.js'

async function emitStderrError(
  eventName: string,
  meta: Readonly<Record<string, unknown>>,
): Promise<void> {
  const fallbackLogger = createLogger({
    service: 'control-plane',
    level: 'error',
    destination: process.stderr,
  })
  fallbackLogger.error(eventName, meta)
  await fallbackLogger.close()
}

async function main(): Promise<void> {
  let config
  try {
    config = parseControlPlaneConfig(process.env)
  } catch (error) {
    await emitStderrError('control_plane.config.invalid', {
      error: error instanceof Error ? error : redactSensitiveText(String(error)),
      ...(error instanceof ConfigurationValidationError ? { issues: error.issues } : {}),
    })
    process.exitCode = 1
    return
  }

  try {
    const running = await startControlPlane({
      config,
      logDestination: process.stdout,
    })
    attachSignalHandlers(running, {
      onExit: (code) => {
        process.exitCode = code
        if (code !== 0) {
          // On a failed or timed-out shutdown, logs have already been flushed
          // by running.close(); force termination so stuck handles cannot hang.
          process.exit(code)
        }
      },
    })
  } catch (error) {
    await emitStderrError('control_plane.start.aborted', {
      error: error instanceof Error ? error : redactSensitiveText(String(error)),
    })
    process.exitCode = 1
  }
}

void main()
