// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@tx5dr/core';
import { DecodeSettings } from '../DecodeSettings';
import { SettingsDraftProvider, type SettingsDraftScope } from '../settingsDraft';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('shows every FT8 choice on legacy settings and saves the selected decoder directly', async () => {
  vi.spyOn(api, 'getFT8Settings').mockResolvedValue({ success: true, data: {} });
  vi.spyOn(api, 'getDecodeWindowSettings').mockResolvedValue({
    success: true, data: { settings: { decodeDepth: 2 }, resolved: {} },
  });
  const save = vi.spyOn(api, 'updateDecodeWindowSettings').mockResolvedValue({
    success: true, message: '', data: { settings: {}, resolved: {} },
  });
  const scope = createRef<SettingsDraftScope>();
  await act(async () => {
    render(<SettingsDraftProvider scopeRef={scope}><DecodeSettings /></SettingsDraftProvider>);
  });

  const choices = screen.getAllByRole<HTMLInputElement>('radio');
  expect(choices.map(input => input.value)).toEqual(['wsjtx-lib', 'wsjtx', 'wsjtx-plus', 'jtdx', 'hybrid', 'dx']);
  expect(choices[0].checked).toBe(true);
  expect(screen.queryAllByRole('slider')).toHaveLength(0);
  expect(scope.current?.hasChanges).toBe(false);
  for (const choice of [...choices.slice(1), choices[0]]) {
    fireEvent.click(choice);
    if (choice.value === 'wsjtx') {
      const [quality, errors] = screen.getAllByRole('slider');
      expect((quality as HTMLInputElement).value).toBe('0.1');
      expect((errors as HTMLInputElement).value).toBe('36');
      fireEvent.change(quality, { target: { value: '0.13' } });
      fireEvent.change(errors, { target: { value: '35' } });
    }
    const dx = choice.value === 'dx';
    if (dx) {
      await expect(scope.current!.saveAll()).rejects.toThrow();
      fireEvent.change(screen.getByPlaceholderText('UA3QNA'), { target: { value: 'f5rxl' } });
    }
    await act(() => scope.current!.saveAll());
    const ft8Decoder = choice.value === 'wsjtx-lib' ? { backend: 'wsjtx-lib' }
      : { backend: 'ft8rs', profile: choice.value, ...(dx && { dxCall: 'F5RXL' }) };
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ ft8Decoder, decodeDepth: 2, ft8Protection: { enabled: true, lowQualityAt: 0.13, highErrorsAt: 35 } }));
  }
  expect(save).toHaveBeenCalledTimes(6);
});

it('disables FT8 protection without discarding the configured thresholds', async () => {
  vi.spyOn(api, 'getFT8Settings').mockResolvedValue({ success: true, data: {} });
  const ft8Protection = { enabled: true, lowQualityAt: 0.11, highErrorsAt: 36 };
  vi.spyOn(api, 'getDecodeWindowSettings').mockResolvedValue({
    success: true, data: { settings: { ft8Decoder: { backend: 'ft8rs', profile: 'hybrid' }, ft8Protection }, resolved: {} },
  });
  const save = vi.spyOn(api, 'updateDecodeWindowSettings').mockResolvedValue({
    success: true, message: '', data: { settings: {}, resolved: {} },
  });
  const scope = createRef<SettingsDraftScope>();
  await act(async () => {
    render(<SettingsDraftProvider scopeRef={scope}><DecodeSettings /></SettingsDraftProvider>);
  });
  const toggle = screen.getAllByRole('switch')[0];
  fireEvent.click(toggle);
  expect(screen.queryAllByRole('slider')).toHaveLength(0);
  await act(() => scope.current!.saveAll());
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ ft8Protection: { ...ft8Protection, enabled: false } }));
});
