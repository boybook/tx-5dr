// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveBlobFile } from '../fileDownload';

describe('saveBlobFile', () => {
  afterEach(() => {
    delete (window as { electronAPI?: unknown }).electronAPI;
    vi.restoreAllMocks();
  });

  it('uses window.electronAPI.fs.saveFile when running in the desktop shell', async () => {
    const saveFile = vi.fn().mockResolvedValue({ canceled: false, filePath: '/tmp/logbook.adi' });
    (window as { electronAPI?: unknown }).electronAPI = {
      fs: { saveFile },
    };

    const blob = new Blob(['<EOH>'], { type: 'text/plain' });
    const result = await saveBlobFile({
      blob,
      fileName: 'logbook.adi',
      title: 'Export ADIF',
      filters: [{ name: 'ADIF', extensions: ['adi', 'adif'] }],
    });

    expect(result).toEqual({ canceled: false, filePath: '/tmp/logbook.adi' });
    expect(saveFile).toHaveBeenCalledTimes(1);
    const [options] = saveFile.mock.calls[0];
    expect(options.title).toBe('Export ADIF');
    expect(options.defaultName).toBe('logbook.adi');
    expect(options.filters).toEqual([{ name: 'ADIF', extensions: ['adi', 'adif'] }]);
    expect(options.data).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(options.data)).toBe('<EOH>');
  });

  it('propagates cancelation from the desktop save dialog', async () => {
    const saveFile = vi.fn().mockResolvedValue({ canceled: true });
    (window as { electronAPI?: unknown }).electronAPI = {
      fs: { saveFile },
    };

    const result = await saveBlobFile({
      blob: new Blob(['col1,col2'], { type: 'text/csv' }),
      fileName: 'logbook.csv',
    });

    expect(result).toEqual({ canceled: true, filePath: undefined });
  });

  it('falls back to anchor download in a regular browser', async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const result = await saveBlobFile({
        blob: new Blob(['<EOH>'], { type: 'text/plain' }),
        fileName: 'logbook.adi',
      });

      expect(result).toEqual({ canceled: false });
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(click).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.runAllTimers();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    } finally {
      vi.useRealTimers();
    }
  });
});
