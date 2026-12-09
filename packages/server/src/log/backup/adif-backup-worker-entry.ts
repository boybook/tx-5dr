import { WorkerIpcSender } from '../persistence/WorkerIpcSender.js';
import { copyAndScanAdifBackup, scanAdifBackup } from './adif-backup-core.js';
import type {
  AdifBackupWorkerMessage,
  AdifBackupWorkerRequest,
} from './AdifBackupWorker.js';

const ipc = new WorkerIpcSender<AdifBackupWorkerMessage>();
let busy = false;

function serializeError(error: unknown): Extract<AdifBackupWorkerMessage, { type: 'error' }>['error'] {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      code: (error as Error & { code?: string }).code,
    };
  }
  return { name: 'Error', message: String(error) };
}

process.on('message', async (message: AdifBackupWorkerRequest) => {
  if (!message || (message.type !== 'copy-and-scan' && message.type !== 'scan') || busy) return;
  busy = true;
  try {
    const hooks = {
      onSourceOpened: () => ipc.post({ type: 'source-opened', id: message.id }),
      onProgress: (progress: Extract<AdifBackupWorkerMessage, { type: 'progress' }>['progress']) => (
        ipc.post({ type: 'progress', id: message.id, progress })
      ),
    };
    const summary = message.type === 'copy-and-scan'
      ? await copyAndScanAdifBackup(message, hooks)
      : await scanAdifBackup(message, hooks);
    await ipc.finish({ type: 'result', id: message.id, summary });
  } catch (error) {
    await ipc.finish({ type: 'error', id: message.id, error: serializeError(error) });
  }
});

ipc.post({ type: 'ready' });
