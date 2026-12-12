// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SettingsDraftProvider,
  SettingsDraftValidationError,
  useSettingsDraft,
  useSettingsDraftScope,
  type SettingsDraftScope,
} from '../settingsDraft';

interface FieldProps {
  name: string;
  saved?: string;
  invalid?: boolean;
  onSave?: (name: string, value: string) => void;
}

/** A minimal settings field: a text draft against a saved value. */
function Field({ name, saved: initialSaved = '', invalid = false, onSave }: FieldProps) {
  const [saved, setSaved] = useState(initialSaved);
  const [value, setValue] = useState(initialSaved);
  useSettingsDraft({
    isDirty: value !== saved,
    validate: () => (invalid ? `${name} is invalid` : null),
    save: async () => {
      onSave?.(name, value);
      setSaved(value);
    },
    discard: () => setValue(saved),
  });
  return <input aria-label={name} value={value} onChange={(event) => setValue(event.target.value)} />;
}

function ScopeState({ label }: { label: string }) {
  const scope = useSettingsDraftScope();
  return <span data-testid={label}>{scope?.hasChanges ? 'dirty' : 'clean'}</span>;
}

const type = (name: string, value: string) => {
  const input = screen.getByLabelText(name) as HTMLInputElement;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

afterEach(() => cleanup());

describe('settings drafts', () => {
  it('reports changes from any field below the provider and saves only the dirty ones', async () => {
    const onSave = vi.fn();
    const onDirtyChange = vi.fn();
    const scopeRef = React.createRef<SettingsDraftScope>();
    render(
      <SettingsDraftProvider scopeRef={scopeRef} onDirtyChange={onDirtyChange}>
        <Field name="callsign" saved="BG5DRB" onSave={onSave} />
        <div><Field name="grid" saved="PL09" onSave={onSave} /></div>
      </SettingsDraftProvider>,
    );
    expect(scopeRef.current?.hasChanges).toBe(false);

    type('grid', 'PL08');
    expect(scopeRef.current?.hasChanges).toBe(true);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    await act(() => scopeRef.current!.saveAll());
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('grid', 'PL08');
    expect(scopeRef.current?.hasChanges).toBe(false);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it('saves nothing when any dirty draft fails validation', async () => {
    const onSave = vi.fn();
    const scopeRef = React.createRef<SettingsDraftScope>();
    render(
      <SettingsDraftProvider scopeRef={scopeRef}>
        <Field name="good" onSave={onSave} />
        <Field name="bad" invalid onSave={onSave} />
      </SettingsDraftProvider>,
    );
    type('good', 'a');
    type('bad', 'b');

    const error = await scopeRef.current!.saveAll().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SettingsDraftValidationError);
    expect((error as SettingsDraftValidationError).messages).toEqual(['bad is invalid']);
    expect(onSave).not.toHaveBeenCalled();
    expect(scopeRef.current?.hasChanges).toBe(true);
  });

  it('treats a nested provider as one draft of the outer scope', async () => {
    const onSave = vi.fn();
    const scopeRef = React.createRef<SettingsDraftScope>();
    render(
      <SettingsDraftProvider scopeRef={scopeRef}>
        <SettingsDraftProvider>
          <Field name="card-a" onSave={onSave} />
          <ScopeState label="card-a-state" />
        </SettingsDraftProvider>
        <SettingsDraftProvider>
          <Field name="card-b" invalid onSave={onSave} />
          <ScopeState label="card-b-state" />
        </SettingsDraftProvider>
      </SettingsDraftProvider>,
    );

    type('card-a', 'x');
    expect(screen.getByTestId('card-a-state').textContent).toBe('dirty');
    expect(screen.getByTestId('card-b-state').textContent).toBe('clean');
    expect(scopeRef.current?.hasChanges).toBe(true);

    // An invalid draft in another card still blocks the whole save.
    type('card-b', 'y');
    await expect(scopeRef.current!.saveAll()).rejects.toBeInstanceOf(SettingsDraftValidationError);
    expect(onSave).not.toHaveBeenCalled();

    act(() => scopeRef.current!.discardAll());
    expect((screen.getByLabelText('card-a') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('card-b') as HTMLInputElement).value).toBe('');
    expect(scopeRef.current?.hasChanges).toBe(false);
  });

  it('forgets a draft when its component unmounts', () => {
    const scopeRef = React.createRef<SettingsDraftScope>();
    const { rerender } = render(
      <SettingsDraftProvider scopeRef={scopeRef}>
        <Field name="temp" />
      </SettingsDraftProvider>,
    );
    type('temp', 'z');
    expect(scopeRef.current?.hasChanges).toBe(true);

    rerender(<SettingsDraftProvider scopeRef={scopeRef}>{null}</SettingsDraftProvider>);
    expect(scopeRef.current?.hasChanges).toBe(false);
  });

  it('does nothing outside a provider', () => {
    expect(() => render(<Field name="loose" />)).not.toThrow();
  });
});
