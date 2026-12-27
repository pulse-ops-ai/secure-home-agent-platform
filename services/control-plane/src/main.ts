import { createLogger } from '@secure-home/logging'

import { attachSignalHandlers, startControlPlane } from './bootstrap.js'
import { ConfigurationValidationError, parseControlPlaneConfig } from './config/index.js'

async function main(): Promise<void> {
  let config
  try {
    config = parseControlPlaneConfig(process.env)
  } catch (error) {
    const fallbackLogger = createLogger({
      service: 'control-plane',
      level: 'error',
      destination: process.stderr,
    })
    fallbackLogger.error('control_plane.config.invalid', {
      error: error instanceof Error ? error : String(error),
      ...(error instanceof ConfigurationValidationError ? { issues: error.issues } : {}),
    })
    await fallbackLogger.close()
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
      },
    })
  } catch {
    process.exitCode = 1
  }
}

void main()
