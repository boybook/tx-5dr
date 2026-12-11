// @vitest-environment jsdom
// Guards the react-aria useId fix (react-aria 3.51 and later). Before it, the hook
// registered a FinalizationRegistry cell on every render, so a mounted control
// re-rendering with live data leaked memory until it unmounted. HeroUI pins some
// packages to a @react-aria/utils without the fix; the root `resolutions` maps
// them to a fixed version. Select goes through one of those pinned packages.
import { cleanup, render } from '@testing-library/react';
import { Input, Select, SelectItem } from '@heroui/react';
import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The web tsconfig targets ES2020, which predates the FinalizationRegistry typings.
const registryPrototype = (globalThis as unknown as {
  FinalizationRegistry: { prototype: { register(target: object, held: unknown, token?: object): void } };
}).FinalizationRegistry.prototype;

function expectStableRegistrations(element: (value: number) => ReactElement) {
  const register = vi.spyOn(registryPrototype, 'register');
  const view = render(element(0));
  // An id may settle once after mount; later renders must not register again.
  view.rerender(element(1));
  const settled = register.mock.calls.length;
  expect(settled).toBeGreaterThan(0);

  for (let i = 2; i <= 50; i++) {
    view.rerender(element(i));
  }

  expect(register.mock.calls.length).toBe(settled);
}

it('registers each react-aria id once across re-renders', () => {
  expectStableRegistrations(value => <Input aria-label="field" value={String(value)} onValueChange={() => {}} />);
});

it('registers each id once in controls built on HeroUI-pinned react-aria packages', () => {
  expectStableRegistrations(value => (
    <Select aria-label="select" selectedKeys={[String(value % 2)]}>
      <SelectItem key="0">a</SelectItem>
      <SelectItem key="1">b</SelectItem>
    </Select>
  ));
});
