import { join } from 'node:path';
import {
  DiagnosticUploadHistoryEntrySchema,
  type DiagnosticUploadHistoryEntry,
} from '@tx5dr/contracts';
import { tx5drPaths } from '../utils/app-paths.js';
import { JsonFileStore } from '../utils/persistence/index.js';

export const DIAGNOSTIC_UPLOAD_HISTORY_LIMIT = 100;
const HISTORY_FILE_NAME = 'diagnostic-upload-history.json';

interface HistoryFile {
  version: 1;
  uploads: DiagnosticUploadHistoryEntry[];
}

function emptyHistory(): HistoryFile {
  return { version: 1, uploads: [] };
}

/** Keep every well-formed entry; one damaged record must not hide the others. */
function validateHistory(value: unknown): HistoryFile {
  const uploads = (value as { uploads?: unknown } | null)?.uploads;
  if (!Array.isArray(uploads)) return emptyHistory();
  return {
    version: 1,
    uploads: uploads.flatMap((entry) => {
      const parsed = DiagnosticUploadHistoryEntrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
  };
}

/**
 * Local record of diagnostic uploads made from this station. Uploads are
 * anonymous, so the receipt ID kept here is the only way for the user to point
 * a maintainer at a specific upload later.
 */
export class DiagnosticUploadHistory {
  private store: JsonFileStore<HistoryFile> | null = null;
  private loading: Promise<JsonFileStore<HistoryFile>> | null = null;

  constructor(
    private readonly getFilePath: () => Promise<string> = async () => join(await tx5drPaths.getDataDir(), HISTORY_FILE_NAME),
    private readonly limit = DIAGNOSTIC_UPLOAD_HISTORY_LIMIT,
  ) {}

  private async requireStore(): Promise<JsonFileStore<HistoryFile>> {
    if (this.store) return this.store;
    this.loading ??= (async () => {
      const store = new JsonFileStore<HistoryFile>(await this.getFilePath(), {
        defaultValue: emptyHistory,
        validate: validateHistory,
        mode: 0o600,
      });
      await store.load();
      this.store = store;
      return store;
    })().finally(() => { this.loading = null; });
    return this.loading;
  }

  /** Newest first. */
  async list(): Promise<DiagnosticUploadHistoryEntry[]> {
    const store = await this.requireStore();
    return [...store.get().uploads];
  }

  async record(entry: DiagnosticUploadHistoryEntry): Promise<void> {
    const store = await this.requireStore();
    const parsed = DiagnosticUploadHistoryEntrySchema.parse(entry);
    await store.update((current) => ({
      version: 1,
      uploads: [parsed, ...current.uploads.filter((item) => item.uploadId !== parsed.uploadId)].slice(0, this.limit),
    }));
  }
}
