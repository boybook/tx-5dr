import path from 'node:path';
import { configureFileLogger, createLogger, getSupervisorStderrMode } from './utils/logger.js';
import { startControlServer } from './controlServer.js';
import { DesktopSupervisor } from './supervisor.js';

const logger = createLogger('SupervisorEntry');

function isParentAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function main(): Promise<void> {
  const isPackaged = process.env.TX5DR_PACKAGED === '1';
  const projectRoot = process.env.TX5DR_PROJECT_ROOT
    ? path.resolve(process.env.TX5DR_PROJECT_ROOT)
    : path.resolve(__dirname, '..', '..', '..');
  const resourcesRoot = process.env.APP_RESOURCES
    ? path.resolve(process.env.APP_RESOURCES)
    : path.join(projectRoot, 'resources');
  const externalDevServer = process.env.TX5DR_DEV_EXTERNAL_SERVER === '1';
  const locale = process.env.TX5DR_LOCALE || process.env.LANG || 'en';

  const stderrMode = getSupervisorStderrMode({
    isPackaged,
    isTTY: process.stderr.isTTY === true,
    forceStderr: process.env.TX5DR_SUPERVISOR_STDERR === '1',
  });
  configureFileLogger({ level: isPackaged ? 'info' : 'debug', stderr: stderrMode });
  logger.info('Desktop supervisor starting', {
    pid: process.pid,
    isPackaged,
    resourcesRoot,
    externalDevServer,
  });

  const supervisor = new DesktopSupervisor({
    isPackaged,
    resourcesRoot,
    projectRoot,
    externalDevServer,
    locale,
  });

  let closing = false;
  let closeControlServer: (() => Promise<void>) | null = null;

  const gracefulExit = async (reason: string) => {
    if (closing) return;
    closing = true;
    logger.info('Desktop supervisor shutting down', { reason });
    try {
      await supervisor.shutdown();
      await closeControlServer?.();
    } finally {
      process.exit(0);
    }
  };

  const control = await startControlServer(supervisor, {
    onShutdownRequested: () => {
      void gracefulExit('rpc-shutdown');
    },
  });
  closeControlServer = control.close;

  // Parent PID watchdog: clean up all child processes if the desktop shell dies unexpectedly.
  const parentPid = Number(process.env.TX5DR_SUPERVISOR_PARENT_PID || '0');
  if (Number.isInteger(parentPid) && parentPid > 1) {
    const watchdog = setInterval(() => {
      if (!isParentAlive(parentPid)) {
        clearInterval(watchdog);
        void gracefulExit('parent-exited');
      }
    }, 1500);
    watchdog.unref();
  }

  process.on('SIGINT', () => { void gracefulExit('SIGINT'); });
  process.on('SIGTERM', () => { void gracefulExit('SIGTERM'); });
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception in desktop supervisor', error);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled rejection in desktop supervisor', reason);
  });

  // Single-line stdout JSON handshake consumed by the parent Tauri shell.
  process.stdout.write(`${JSON.stringify({
    type: 'supervisor-ready',
    port: control.port,
    token: control.token,
    pid: process.pid,
  })}\n`);
}

void main().catch((error) => {
  logger.error('Desktop supervisor fatal startup error', error);
  process.exit(1);
});
