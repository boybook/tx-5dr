// @vitest-environment jsdom
// Guards the react-aria useId fix (react-aria 3.51 and later). Before it, the hook
// registered a FinalizationRegistry cell on every render, so a mounted control
// re-rendering with live data leaked memory until it unmounted. A dependency that
// pins an older @react-aria/utils would bring the leak back.
import { cleanup, render } from '@testing-library/react';
import { Input, ListBox, Select, TextField } from '@heroui/react';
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
  expectStableRegistrations(value => (
    <TextField aria-label="field" value={String(value)} onChange={() => {}}>
      <Input />
    </TextField>
  ));
});

it('registers each id once in a select', () => {
  expectStableRegistrations(value => (
    <Select aria-label="select" value={String(value % 2)}>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          <ListBox.Item id="0" textValue="a">a</ListBox.Item>
          <ListBox.Item id="1" textValue="b">b</ListBox.Item>
        </ListBox>
      </Select.Popover>
    </Select>
  ));
});
