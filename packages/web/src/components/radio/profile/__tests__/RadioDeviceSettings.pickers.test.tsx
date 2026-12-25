// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HamlibConfig } from '@tx5dr/contracts';

const mocks = vi.hoisted(() => ({
  getSupportedRigs: vi.fn(),
  getSerialPorts: vi.fn(),
  getRigConfigSchema: vi.fn(),
}));

vi.mock('@tx5dr/core', () => ({
  api: mocks,
  ApiError: class ApiError extends Error {},
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));

import { RadioDeviceSettings } from '../RadioDeviceSettings';

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderSerialSettings() {
  const config = {
    type: 'serial',
    serial: { path: '/dev/ttyUSB0', rigModel: 1 },
  } as unknown as HamlibConfig;

  return render(<RadioDeviceSettings initialConfig={config} />);
}

describe('RadioDeviceSettings pickers', () => {
  it('opens the radio model list on click without opening on focus alone', async () => {
    mocks.getSupportedRigs.mockResolvedValue({
      rigs: [
        { rigModel: 1, mfgName: 'Icom', modelName: 'IC-705' },
        { rigModel: 2, mfgName: 'Yaesu', modelName: 'FT-817' },
      ],
    });
    mocks.getSerialPorts.mockResolvedValue({ ports: [{ path: '/dev/ttyUSB0' }] });
    mocks.getRigConfigSchema.mockResolvedValue({ endpointKind: 'serial-port', fields: [] });

    const user = userEvent.setup();
    renderSerialSettings();

    const input = await screen.findByPlaceholderText<HTMLInputElement>('radio.rigModelPlaceholder');
    await waitFor(() => expect(input.value).toBe('Icom IC-705'));

    // Focus alone must not mount the popover under an incoming touch tap.
    input.focus();
    expect(screen.queryByRole('listbox')).toBeNull();

    await user.click(input);
    const listbox = await screen.findByRole('listbox');
    expect(listbox.textContent).toContain('Yaesu FT-817');

    const popover = listbox.closest('.combo-box__popover');
    expect(popover?.className).toContain('w-(--trigger-width)');
    expect(popover?.className).toContain('max-w-[calc(100vw-1rem)]');
  });

  it('constrains the radio fields so long serial port details cannot widen them', async () => {
    mocks.getSupportedRigs.mockResolvedValue({
      rigs: [{ rigModel: 3085, mfgName: 'Icom', modelName: 'IC-705' }],
    });
    mocks.getSerialPorts.mockResolvedValue({
      ports: [{
        path: '/dev/ttyUSB0',
        friendlyName: '1a86 USB Dual Serial 56D5009495-if00',
        manufacturer: '1a86',
        vendorId: '1a86',
        productId: '55d2',
        serialNumber: '56D5009495',
        pnpId: 'usb-1a86 USB Dual Serial 56D5009495-if00',
      }],
    });
    mocks.getRigConfigSchema.mockResolvedValue({ endpointKind: 'serial-port', fields: [] });

    renderSerialSettings();

    const portInput = await screen.findByPlaceholderText<HTMLInputElement>('radio.serialPortPlaceholder');
    const field = portInput.closest('.combo-box');
    expect(field?.className).toContain('min-w-0');
    const grid = field?.parentElement;
    expect(grid?.className).toContain('grid-cols-1');
    expect(grid?.className).toContain('[&>*]:min-w-0');

    // Device details wrap to the available width instead of being ellipsized.
    const details = await screen.findByText(/1a86 USB Dual Serial 56D5009495-if00/);
    expect(details.className).not.toContain('truncate');
  });
});
