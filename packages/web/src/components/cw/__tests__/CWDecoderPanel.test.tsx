// @vitest-environment jsdom
/**
 * Characterization tests for the CW decoder panel, rendered inside the real
 * CWDecoderProvider. Only the REST api and the WS event bus are replaced.
 */
import React from 'react';
import { EventEmitter } from 'node:events';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorageStub } from './cwTestStorage';

const mocks = vi.hoisted(() => ({
  bus: null as unknown as import('node:events').EventEmitter,
  service: null as unknown,
  canControl: true,
  transmitting: false,
  api: {
    getCWDecoderConfig: vi.fn(),
    getCWDecoderBackends: vi.fn(),
    startCWDecoder: vi.fn(),
    stopCWDecoder: vi.fn(),
    clearCWDecoderTranscript: vi.fn(),
    updateCWDecoderConfig: vi.fn(),
    updateCWDecoderTuning: vi.fn(),
  },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@tx5dr/core', async original => ({ ...await original<object>(), api: mocks.api }));
vi.mock('../../../store/authStore', () => ({ useCan: () => mocks.canControl }));
vi.mock('../../../store/radioStore', () => ({
  useCWState: () => ({ cwKeyerStatus: { active: mocks.transmitting } }),
  useConnection: () => ({ state: { isConnected: true, radioService: mocks.service } }),
}));

import { CWDecoderPanel } from '../CWDecoderPanel';
import { CWDecoderProvider } from '../../../hooks/useCWDecoder';
import { setCWQSOHisCallsign, useCWQSODraft } from '../../../store/cwQsoDraftStore';

const LISTENING_STATUS = { enabled: true, state: 'listening', active: true, running: true, updatedAt: 1 };

const ui = () => (
  <>
    <CWDecoderProvider><CWDecoderPanel /></CWDecoderProvider>
  </>
);

function readHisCallsign() {
  const { result, unmount } = renderHook(() => useCWQSODraft());
  const value = result.current.hisCallsign;
  unmount();
  return value;
}

async function mountRunning() {
  const view = render(ui());
  await waitFor(() => expect(mocks.api.getCWDecoderConfig).toHaveBeenCalled());
  await act(async () => {});
  act(() => { mocks.bus.emit('cwDecoderStatusChanged', { ...LISTENING_STATUS, backend: 'deepcw-onnx' }); });
  return view;
}

function emitTranscript(committed: string, pending: string) {
  const timestamp = Date.now();
  act(() => {
    mocks.bus.emit('cwDecoderEvent', { type: 'transcript_reset', sessionId: 'session-1', timestamp });
    mocks.bus.emit('cwDecoderEvent', {
      type: 'transcript_commit',
      timestamp,
      segment: { id: 'seg-1', sessionId: 'session-1', sequence: 1, text: committed, updatedAt: timestamp },
    });
    mocks.bus.emit('cwDecoderEvent', {
      type: 'transcript_pending',
      timestamp: timestamp + 1,
      pending: { sessionId: 'session-1', version: 1, text: pending, updatedAt: timestamp + 1 },
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', createStorageStub());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  const bus = new EventEmitter();
  mocks.bus = bus;
  mocks.service = { isConnected: true, wsClientInstance: { onWSEvent: bus.on.bind(bus), offWSEvent: bus.off.bind(bus), send: vi.fn() } };
  mocks.canControl = true;
  mocks.transmitting = false;
  mocks.api.getCWDecoderConfig.mockResolvedValue({ success: true, config: { enabled: false, backend: 'deepcw-onnx' } });
  mocks.api.getCWDecoderBackends.mockResolvedValue({ success: true, backends: [{ id: 'deepcw-onnx', label: 'DeepCW' }] });
  // Response shapes mirror packages/core api: { success, config, status }.
  mocks.api.clearCWDecoderTranscript.mockResolvedValue({ success: true, config: {}, status: LISTENING_STATUS });
  mocks.api.startCWDecoder.mockResolvedValue({ success: true, config: {}, status: LISTENING_STATUS });
  setCWQSOHisCallsign('');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the model-free decoder and its actual runtime while preserving ONNX preferences', async () => {
  mocks.api.getCWDecoderConfig.mockResolvedValueOnce({ config: { backend: 'vail', modelSize: 'tiny', runtimeBackend: 'cuda' } });
  mocks.api.getCWDecoderBackends.mockResolvedValueOnce({ backends: [
    { id: 'vail', label: 'vail', modelSizes: [], runtime: 'wasm', runtimeBackends: ['wasm'] },
  ] });
  render(ui());
  await screen.findByText('WASM');
  expect(screen.queryByText('tiny')).toBeNull();
  expect(screen.queryByText('CUDA')).toBeNull();
});

describe('CWDecoderPanel channel selection', () => {
  const fixed = {
    rxSideband: 'USB', channelCount: 2, channelMode: 'fixed',
    channelFrequenciesHz: [600, 913], targetFreqHz: 800,
  };

  it('sets only TX to the exact fixed channel frequency and skips redundant writes', async () => {
    mocks.api.getCWDecoderConfig.mockResolvedValueOnce({ config: fixed });
    mocks.api.updateCWDecoderConfig.mockResolvedValueOnce({ config: { ...fixed, targetFreqHz: 913 } });
    await mountRunning();
    const row = screen.getByRole('button', { name: /913 Hz/ });
    await act(async () => { fireEvent.click(row); });
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledWith({ targetFreqHz: 913 });
    fireEvent.click(row);
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledTimes(1);
    expect(mocks.api.updateCWDecoderTuning).not.toHaveBeenCalled();
  });

  it('blocks a second channel write while saving and permits retry after a failed save', async () => {
    mocks.api.getCWDecoderConfig.mockResolvedValueOnce({ config: fixed });
    let failSave!: (reason: Error) => void;
    mocks.api.updateCWDecoderConfig
      .mockReturnValueOnce(new Promise((_resolve, reject) => { failSave = reject; }))
      .mockResolvedValueOnce({ config: { ...fixed, targetFreqHz: 913 } });
    await mountRunning();
    const first = screen.getByRole('button', { name: /600 Hz/ }) as HTMLButtonElement;
    const second = screen.getByRole('button', { name: /913 Hz/ }) as HTMLButtonElement;
    fireEvent.click(second);
    expect(first.disabled).toBe(true);
    fireEvent.click(first);
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledTimes(1);
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledWith({ targetFreqHz: 913 });

    await act(async () => { failSave(new Error('Tone save failed')); });
    expect(screen.getByText(/Tone save failed/)).toBeTruthy();
    expect(second.disabled).toBe(false);
    await act(async () => { fireEvent.click(second); });
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledTimes(2);
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenLastCalledWith({ targetFreqHz: 913 });
    expect(screen.queryByText(/Tone save failed/)).toBeNull();
  });

  it('uses the displayed LSB scan result only on click, not while scanning or drifting', async () => {
    const config = { ...fixed, rxSideband: 'LSB', channelMode: 'auto' };
    mocks.api.getCWDecoderConfig.mockResolvedValueOnce({ config });
    mocks.api.updateCWDecoderConfig.mockResolvedValueOnce({ config: { ...config, targetFreqHz: 1257 } });
    await mountRunning();
    const scan = (targetFreqHz: number) => act(() => {
      mocks.bus.emit('cwDecoderStatusChanged', {
        ...LISTENING_STATUS, channels: [{ channelId: 2, targetFreqHz }],
      });
    });
    scan(1256.7);
    fireEvent.click(screen.getByRole('button', { name: /scanning/ }));
    expect(mocks.api.updateCWDecoderConfig).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /1257 Hz/ })); });
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledWith({ targetFreqHz: 1257 });
    scan(1301);
    expect(mocks.api.updateCWDecoderConfig).toHaveBeenCalledTimes(1);
  });

  it.each(['transmitting', 'read-only'])('allows viewing without retuning when %s', async reason => {
    mocks.transmitting = reason === 'transmitting';
    mocks.canControl = reason !== 'read-only';
    mocks.api.getCWDecoderConfig.mockResolvedValueOnce({ config: fixed });
    await mountRunning();
    const row = screen.getByRole('button', { name: /913 Hz/ });
    fireEvent.click(row);
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(mocks.api.updateCWDecoderConfig).not.toHaveBeenCalled();
  });
});

describe('CWDecoderPanel transcript', () => {
  it('explains coded decoder errors in the user language and keeps the raw error on hover', async () => {
    render(ui());
    await waitFor(() => expect(mocks.api.getCWDecoderConfig).toHaveBeenCalled());
    await act(async () => {});
    const raw = 'DeepCW CUDA components are not installed. Original error: provider not found';
    act(() => {
      mocks.bus.emit('cwDecoderStatusChanged', {
        enabled: true, state: 'error', running: false, updatedAt: 2, lastError: raw, lastErrorCode: 'cuda_components_missing',
      });
    });

    const notice = await screen.findByText('cw.decoder.errors.cuda_components_missing');
    expect(notice.getAttribute('title')).toBe(raw);
  });

  it('shows the raw decoder error when it has no known code', async () => {
    render(ui());
    await waitFor(() => expect(mocks.api.getCWDecoderConfig).toHaveBeenCalled());
    await act(async () => {});
    act(() => {
      mocks.bus.emit('cwDecoderStatusChanged', {
        enabled: true, state: 'error', running: false, updatedAt: 2, lastError: 'model file missing', lastErrorCode: null,
      });
    });

    expect(await screen.findByText('model file missing')).toBeTruthy();
  });

  it('hides the transcript while the decoder is idle', async () => {
    render(ui());
    await waitFor(() => expect(mocks.api.getCWDecoderConfig).toHaveBeenCalled());
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('starts the decoder from the enable switch', async () => {
    render(ui());
    await waitFor(() => expect(mocks.api.getCWDecoderConfig).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.click(screen.getByRole('switch', { name: 'cw.decoder.enable' }));
    await waitFor(() => expect(mocks.api.startCWDecoder).toHaveBeenCalledTimes(1));
  });

  it('renders committed text followed by pending text', async () => {
    await mountRunning();
    expect(screen.getByRole('textbox').textContent).toBe('cw.decoder.pendingEmpty');
    emitTranscript('CQ DE JA1ABC', 'K');
    const transcript = screen.getByRole('textbox');
    expect(transcript.textContent).toBe('CQ DE JA1ABC K');
    expect(screen.getByText('CQ DE JA1ABC')).toBeTruthy();
    expect(screen.getByText(/^\s*K$/)).toBeTruthy();
  });

  it('also accepts committed/pending text carried by status updates', async () => {
    await mountRunning();
    act(() => { mocks.bus.emit('cwDecoderStatusChanged', { ...LISTENING_STATUS, committedText: 'TEST DE K1ABC', pendingText: 'AR' }); });
    expect(screen.getByRole('textbox').textContent).toBe('TEST DE K1ABC AR');
  });

  it('"use callsign" copies the first callsign from committed text into the CW QSO draft', async () => {
    await mountRunning();
    expect((screen.getByRole('button', { name: 'cw.decoder.noCallsign' }) as HTMLButtonElement).disabled).toBe(true);
    emitTranscript('CQ DE ja1abc', 'BG5');
    fireEvent.click(screen.getByRole('button', { name: 'cw.decoder.useCallsign' }));
    expect(readHisCallsign()).toBe('JA1ABC');
  });

  it('ignores pending-only text when looking for a callsign', async () => {
    await mountRunning();
    act(() => {
      mocks.bus.emit('cwDecoderEvent', {
        type: 'transcript_pending',
        timestamp: Date.now(),
        pending: { sessionId: 'session-1', version: 1, text: 'DE JA1ABC', updatedAt: Date.now() },
      });
    });
    expect(screen.getByRole('textbox').textContent).toBe('DE JA1ABC');
    expect((screen.getByRole('button', { name: 'cw.decoder.noCallsign' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('clear empties the transcript locally and calls the decoder clear endpoint', async () => {
    await mountRunning();
    emitTranscript('CQ DE JA1ABC', 'K');
    fireEvent.click(screen.getByRole('button', { name: 'cw.decoder.clear' }));
    await waitFor(() => expect(mocks.api.clearCWDecoderTranscript).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('textbox').textContent).toBe('cw.decoder.pendingEmpty');
    expect((screen.getByRole('button', { name: 'cw.decoder.clear' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables clear without decoder control permission', async () => {
    mocks.canControl = false;
    await mountRunning();
    emitTranscript('CQ DE JA1ABC', 'K');
    expect((screen.getByRole('button', { name: 'cw.decoder.clear' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
