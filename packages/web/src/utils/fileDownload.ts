export interface SaveBlobFileFilter {
  name: string;
  extensions: string[];
}

export interface SaveBlobFileOptions {
  blob: Blob;
  fileName: string;
  title?: string;
  filters?: SaveBlobFileFilter[];
}

export interface SaveBlobFileResult {
  canceled: boolean;
  filePath?: string;
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
    reader.readAsArrayBuffer(blob);
  });
  return new Uint8Array(buffer);
}

/**
 * Saves a Blob through the desktop native save dialog when available,
 * falling back to an `<a download>` trigger in regular browsers.
 */
export async function saveBlobFile({
  blob,
  fileName,
  title,
  filters,
}: SaveBlobFileOptions): Promise<SaveBlobFileResult> {
  const desktopSaveFile = window.electronAPI?.fs?.saveFile;
  if (desktopSaveFile) {
    const result = await desktopSaveFile({
      title,
      defaultName: fileName,
      filters,
      data: await blobToUint8Array(blob),
    });
    return {
      canceled: Boolean(result?.canceled),
      filePath: result?.filePath,
    };
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return { canceled: false };
}
