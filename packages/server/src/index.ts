/* eslint-disable @typescript-eslint/no-explicit-any */
// Server入口 - Fastify插件和错误处理需要使用any

import { createServer, setStationDiscoveryRefreshHandler } from './server.js';
import { DigitalRadioEngine } from './DigitalRadioEngine.js';
import { initializeConsoleLogger, ConsoleLogger } from './utils/console-logger.js';
import { setGlobalInspector } from './state-machines/inspector.js';
import { createLogger, setLogLevel, getActiveLogLevel } from './utils/logger.js';
import { ConfigManager } from './config/config-manager.js';
import {
  awaitWithShutdownDeadline,
  blockNewMutations,
  markProcessShuttingDown,
} from './utils/process-shutdown.js';
import { createServerReadyState, resolveServerPortOptions, writeServerReadyFile } from './utils/server-ready.js';
import { PersistenceCoordinator } from './utils/persistence/index.js';
import { bootstrapCoordinator } from './services/BootstrapCoordinator.js';
import { TelemetryService } from './observability/TelemetryService.js';
import { AuthManager } from './auth/AuthManager.js';
import { tx5drPaths } from './utils/app-paths.js';
import { resolvePluginDistribution } from './plugin/runtime-info.js';
import { StationDiscoveryAdvertiser } from './services/StationDiscoveryAdvertiser.js';
import { getStationIdentityService } from './services/StationIdentityService.js';

const logger = createLogger('Server');

const SERVER_SHUTDOWN_DEADLINE_MS = 42_000;
const ENGINE_STOP_TIMEOUT_MS = 10_000;

function remainingShutdownBudgetMs(startedAt: number): number {
  return Math.max(1, SERVER_SHUTDOWN_DEADLINE_MS - (Date.now() - startedAt));
}

// ===== 全局错误处理器 =====
// 防止未捕获的 Promise rejection 导致进程崩溃

/**
 * 判断是否是可恢复的错误（不应该导致进程退出）
 */
function isRecoverableError(error: any): { recoverable: boolean; category: string } {
  if (!error || typeof error !== 'object') {
    return { recoverable: false, category: 'unknown' };
  }

  // 网络相关错误（通常可恢复）
  const networkErrorCodes = ['EHOSTDOWN', 'ENETDOWN', 'ENETUNREACH', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'];
  if (error.code && networkErrorCodes.includes(error.code)) {
    return { recoverable: true, category: 'network' };
  }

  // UDP/Socket 操作错误（通常可恢复）
  const recoverableSyscalls = ['send', 'connect', 'recv', 'recvfrom'];
  if (error.syscall && recoverableSyscalls.includes(error.syscall)) {
    return { recoverable: true, category: 'socket' };
  }

  // 用户主动断开连接（可恢复）
  if (error.message && error.message.includes('User disconnect')) {
    return { recoverable: true, category: 'user-disconnect' };
  }

  // 电台设备错误（可恢复）- 通过堆栈追踪识别而非关键词
  if (error.stack) {
    const isRadioError = error.stack.includes('PhysicalRadioManager') ||
                        error.stack.includes('IcomWlanConnection') ||
                        error.stack.includes('radio/');
    if (isRadioError) {
      return { recoverable: true, category: 'radio-device' };
    }
  }

  // 默认认为不可恢复
  return { recoverable: false, category: 'critical' };
}

process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  logger.error('unhandled promise rejection', { reason, promise });

  const { recoverable, category } = isRecoverableError(reason);

  if (recoverable) {
    logger.warn(`${category} error, system will continue`);
  } else {
    logger.error(`${category} error, not exiting process`);
  }

  // 不退出进程，让系统继续运行
  // process.exit(1); // 注释掉，防止崩溃
});

process.on('uncaughtException', (error: Error) => {
  logger.error('uncaught exception', error);

  const { recoverable, category } = isRecoverableError(error);

  if (recoverable) {
    logger.warn(`${category} error, server will continue`);
  } else {
    logger.error(`${category} critical error, attempting to continue`);
    // 对于真正严重的错误，可以考虑重启电台引擎而不是退出进程
  }
});


function isAddressInUseError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'EADDRINUSE');
}

async function listenWithPortNegotiation(
  server: Awaited<ReturnType<typeof createServer>>,
  options: ReturnType<typeof resolveServerPortOptions>,
): Promise<number> {
  for (let step = 0; step <= options.scanSteps; step += 1) {
    const candidatePort = options.requestedPort + step;
    try {
      await server.listen({ port: candidatePort, host: options.listenHost });
      if (candidatePort !== options.requestedPort) {
        logger.warn('server port changed after negotiation', {
          requestedPort: options.requestedPort,
          actualPort: candidatePort,
        });
      }
      return candidatePort;
    } catch (error) {
      const canRetry = options.autoPort && isAddressInUseError(error) && step < options.scanSteps;
      if (canRetry) {
        logger.warn('server port in use, trying next port', {
          port: candidatePort,
          nextPort: candidatePort + 1,
        });
        continue;
      }

      if (isAddressInUseError(error)) {
        await writeServerReadyFile(createServerReadyState({
          requestedPort: options.requestedPort,
          listenHost: options.listenHost,
          httpPort: null,
          autoPort: options.autoPort,
          error: {
            code: 'EADDRINUSE',
            message: options.autoPort
              ? `Server port range ${options.requestedPort}-${options.requestedPort + options.scanSteps} is unavailable`
              : `Server port ${candidatePort} is already in use`,
            attemptedPort: candidatePort,
            startPort: options.requestedPort,
            endPort: options.requestedPort + options.scanSteps,
          },
        }));
      }
      throw error;
    }
  }

  throw new Error(`Server port range ${options.requestedPort}-${options.requestedPort + options.scanSteps} is unavailable`);
}

let stationDiscovery: StationDiscoveryAdvertiser | null = null;

/** Announces the station on the local network while its remote access settings allow it. */
async function startStationDiscovery(): Promise<void> {
  const authManager = AuthManager.getInstance();
  const advertiser = new StationDiscoveryAdvertiser({
    getDistribution: async () => resolvePluginDistribution(await tx5drPaths.getDataDir()),
    getPreset: () => authManager.getRemoteAccessConfig().preset,
    getInstanceId: () => getStationIdentityService().getInstanceId(),
  });
  stationDiscovery = advertiser;
  setStationDiscoveryRefreshHandler(() => advertiser.refresh());
  authManager.onRemoteAccessChanged(() => { void advertiser.refresh(); });
  await advertiser.refresh();
}

async function start() {
  try {
    // 初始化 XState Inspector（必须在引擎启动前，否则状态机 actor 无法连接）。
    // Sky inspector 会把状态机事件发送到 Stately 的远程服务，连接失败时还会持续产生
    // 未捕获异常，因此只在开发者显式设置 TX5DR_XSTATE_INSPECT=1 时启用。
    if (process.env.NODE_ENV === 'development' && process.env.TX5DR_XSTATE_INSPECT === '1') {
      try {
        const { createSkyInspector } = await import('@statelyai/inspect');
        const inspector = createSkyInspector({
          onerror: (error) => {
            logger.error('XState inspect error', { message: error.message });
          },
        });
        setGlobalInspector(inspector);
        logger.info('XState visual debugging enabled');
        logger.info('XState inspect URL: https://stately.ai/inspect');
      } catch (err: any) {
        logger.warn('XState inspect initialization failed (ignorable)', { message: err.message });
      }
    }

    // 初始化Console日志系统
    const consoleLogger = await initializeConsoleLogger();
    logger.info('console logger initialized');
    logger.info('log file path', { path: consoleLogger.getLogFilePath() });
    consoleLogger.flushSync();

    const server = await createServer();
    logger.info('createServer completed');
    consoleLogger.flushSync();

    // Apply log level from config.json (overrides LOG_LEVEL env var)
    const configLogLevel = ConfigManager.getInstance().getConfig().logLevel;
    if (configLogLevel) {
      setLogLevel(configLogLevel);
      // Also propagate to core's logger which reads process.env.LOG_LEVEL dynamically
      process.env.LOG_LEVEL = configLogLevel;
      logger.info(`log level set from config: ${configLogLevel}`);
    } else {
      logger.info(`log level: ${getActiveLogLevel()} (from env/default)`);
    }

    const portOptions = resolveServerPortOptions();
    bootstrapCoordinator.startPhase('core-http', 'Starting local service');
    const actualPort = await listenWithPortNegotiation(server, portOptions);
    await writeServerReadyFile(createServerReadyState({
      requestedPort: portOptions.requestedPort,
      listenHost: portOptions.listenHost,
      httpPort: actualPort,
      autoPort: portOptions.autoPort,
    }));
    bootstrapCoordinator.completePhase('core-http');
    logger.info(`TX-5DR server listening on ${portOptions.listenHost}:${actualPort}`);

    await TelemetryService.getInstance().initialize().catch((error) => {
      logger.warn('anonymous usage statistics service could not initialize; server remains available', {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    const clockManager = DigitalRadioEngine.getInstance();

    // Logbook inventory is a post-ready maintenance concern and must not depend
    // on an active radio profile. This also covers orphan legacy artifacts when
    // no operator is currently configured.
    try {
      await clockManager.operatorManager.getLogManager().initialize();
    } catch (error) {
      logger.warn('logbook maintenance initialization failed; server remains available', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // 启动引擎（仅在有激活的 Profile 时）
    const hasActiveProfile = ConfigManager.getInstance().getActiveProfileId() !== null;
    if (hasActiveProfile) {
      logger.info('starting engine');
      try {
        await bootstrapCoordinator.runPhase(
          'active-profile-autostart',
          () => clockManager.start(),
          {
            timeoutMs: 15_000,
            pendingMessage: 'Starting radio from last configuration',
            successMessage: 'Radio auto-start completed',
            failureMessage: 'Radio auto-start failed; retry later',
          },
        );
      } catch (error) {
        logger.warn('active profile auto-start failed; server remains available', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } else {
      bootstrapCoordinator.skipPhase('active-profile-autostart', 'No active profile; auto-start skipped');
      logger.info('no active profile, engine startup deferred until profile is configured');
    }
    bootstrapCoordinator.finalizeIfSettled();
    clockManager.pluginManager.notifyStartupReady();
    logger.info('server startup complete');

    // 启动日志管理定时任务
    startLogMaintenanceTasks(consoleLogger);

    // Local network discovery is optional and must never hold up or fail startup.
    void startStationDiscovery().catch((error) => {
      logger.warn('local network discovery could not start', { error: error instanceof Error ? error.message : String(error) });
    });
  } catch (err) {
    logger.error('server startup failed', err);
    process.exit(1);
  }
}

/**
 * 启动日志维护任务
 */
function startLogMaintenanceTasks(consoleLogger: ConsoleLogger): void {
  // 每小时检查一次日志轮转（文件大小超过10MB时轮转）
  const rotationInterval = setInterval(async () => {
    try {
      await consoleLogger.rotateLogIfNeeded(10 * 1024 * 1024); // 10MB
    } catch (error) {
      logger.error('log rotation check failed', error);
    }
  }, 60 * 60 * 1000); // 1小时

  // 每天凌晨2点清理旧日志（保留7天）
  const cleanupInterval = setInterval(async () => {
    const now = new Date();
    if (now.getHours() === 2 && now.getMinutes() === 0) {
      try {
        logger.info('cleaning up old log files');
        await consoleLogger.cleanupOldLogs(7); // 保留7天
        logger.info('old log cleanup complete');
      } catch (error) {
        logger.error('log cleanup failed', error);
      }
    }
  }, 60 * 1000); // 每分钟检查一次

  // 进程退出时清理定时器
  const cleanup = () => {
    clearInterval(rotationInterval);
    clearInterval(cleanupInterval);
    consoleLogger.restore();
    // process.exit() does not wait for the async file queue; write the
    // shutdown records synchronously so they reach tx5dr-server.log.
    consoleLogger.flushSync({ beforeExit: true });
  };

  let shutdownPromise: Promise<void> | null = null;

  const handleSignal = async (signal: NodeJS.Signals | 'parent-disconnect') => {
    if (shutdownPromise) {
      logger.info(`received ${signal} during shutdown, reusing in-flight shutdown`);
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      const shutdownStartedAt = Date.now();
      const engineStopStartedAt = Date.now();
      let engineStopMs = 0;
      let fastShutdownFallback = false;
      let persistenceFailed = false;

      logger.info(`received ${signal} signal, shutting down server`);
      markProcessShuttingDown();
      blockNewMutations();
      DigitalRadioEngine.getInstance().operatorManager.qsoCompletions.stopAccepting();
      PersistenceCoordinator.getInstance().blockNewMutations();

      await stationDiscovery?.stop().catch((error) => {
        logger.debug('local network announcement was not withdrawn', {
          error: error instanceof Error ? error.message : String(error),
        });
      });

      await TelemetryService.getInstance().shutdown().catch((error) => {
        logger.debug('anonymous usage statistics shutdown was not delivered', {
          error: error instanceof Error ? error.message : String(error),
        });
      });

      try {
        const engine = DigitalRadioEngine.getInstance();
        if (engine.getStatus().isRunning) {
          logger.info('stopping digital radio engine');
          await Promise.race([
            engine.stop(),
            new Promise((_, reject) => {
              setTimeout(() => reject(new Error('engine stop timeout')), Math.min(ENGINE_STOP_TIMEOUT_MS, remainingShutdownBudgetMs(shutdownStartedAt)));
            }),
          ]);
          engineStopMs = Date.now() - engineStopStartedAt;
          logger.info('digital radio engine stopped');
        }
      } catch (error) {
        engineStopMs = Date.now() - engineStopStartedAt;
        fastShutdownFallback = true;
        logger.warn('digital radio engine stop exceeded shutdown budget, continuing to exit', {
          timeoutMs: ENGINE_STOP_TIMEOUT_MS,
          engineStopMs,
          error,
        });
      }

      try {
        const engine = DigitalRadioEngine.getInstance();
        await Promise.race([
          engine.releaseCWKeyerForShutdown(`signal:${signal}`),
          new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error('cw keyer release timeout')), Math.min(2_000, remainingShutdownBudgetMs(shutdownStartedAt)));
            timer.unref?.();
          }),
        ]);
      } catch (error) {
        logger.warn('CW keyer release during shutdown failed', { error });
      }

      try {
        const engine = DigitalRadioEngine.getInstance();
        await awaitWithShutdownDeadline(
          'logbook close',
          engine.operatorManager.qsoCompletions.drain(remainingShutdownBudgetMs(shutdownStartedAt))
            .then(() => engine.operatorManager.getLogManager().close()),
          remainingShutdownBudgetMs(shutdownStartedAt),
        );
        logger.info('logbook providers flushed');
      } catch (error) {
        persistenceFailed = true;
        logger.warn('logbook flush during shutdown failed', { error });
      }

      try {
        const result = await PersistenceCoordinator.getInstance().flushAll({
          deadlineMs: remainingShutdownBudgetMs(shutdownStartedAt),
          reason: `signal:${signal}`,
        });
        if (!result.ok) {
          persistenceFailed = true;
          logger.warn('persistence flush completed with errors', { errors: result.errors });
        }
      } catch (error) {
        persistenceFailed = true;
        logger.warn('persistence flush during shutdown failed', { error });
      }

      try {
        cleanup();
        logger.info('cleanup complete');
      } catch (error) {
        logger.error('cleanup failed', error);
      }

      logger.info('server shutdown complete', {
        signal,
        engineStopMs,
        fastShutdownFallback,
        persistenceFailed,
        totalMs: Date.now() - shutdownStartedAt,
      });
      process.exit(persistenceFailed ? 1 : 0);
    })();

    return shutdownPromise;
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  // The desktop supervisor spawns the server with an IPC channel. If the
  // supervisor dies without stopping it, the channel closes and the server
  // shuts down instead of running on as an orphan. Standalone launches
  // (Linux service, Docker, dev) have no channel and are unaffected.
  if (process.channel) {
    process.channel.unref();
    process.once('disconnect', () => {
      void handleSignal('parent-disconnect');
    });
  }
  // 'exit' 事件仅做清理，不再调用 process.exit()
  process.on('exit', () => {
    try {
      cleanup();
    } catch {}
  });

  logger.info('log maintenance tasks started');
}

start(); 
