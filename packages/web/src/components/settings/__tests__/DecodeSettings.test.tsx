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
  expect(scope.current?.hasChanges).toBe(false);
  for (const choice of [...choices.slice(1), choices[0]]) {
    fireEvent.click(choice);
    const dx = choice.value === 'dx';
    if (dx) {
      await expect(scope.current!.saveAll()).rejects.toThrow();
      fireEvent.change(screen.getByPlaceholderText('UA3QNA'), { target: { value: 'f5rxl' } });
    }
    await act(() => scope.current!.saveAll());
    const ft8Decoder = choice.value === 'wsjtx-lib' ? { backend: 'wsjtx-lib' }
      : { backend: 'ft8rs', profile: choice.value, ...(dx && { dxCall: 'F5RXL' }) };
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ ft8Decoder, decodeDepth: 2 }));
  }
  expect(save).toHaveBeenCalledTimes(6);
});
