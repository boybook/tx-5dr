/**
 * Settings drafts: one save button for everything a settings page edits.
 *
 * A component that edits settings keeps its own draft and declares it with
 * `useSettingsDraft({ isDirty, validate, save, discard })`. The nearest
 * `SettingsDraftProvider` collects every draft below it, so the settings dialog's
 * footer save, its unsaved-changes prompt and its discard all cover them, with no
 * refs passed up through the components in between.
 *
 * - The settings dialog wraps each tab in a provider; a new tab or sub-form only
 *   calls `useSettingsDraft`.
 * - Providers nest: an inner provider (say, one per card) reports to the outer one as a
 *   single draft, and `useSettingsDraftScope()` inside it gives that card its own
 *   `hasChanges` and `discardAll()`.
 * - Saving checks `validate()` on every dirty draft before it saves any of them, then
 *   saves them in mount order (a child before its parent). A thrown error stops the save, and the
 *   dialog stays open and shows the message.
 * - Actions that are not settings (create, delete, pause, connect) still run at once
 *   and do not use drafts.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';

export interface SettingsDraft {
  /** Whether this part holds edits that are not saved yet. */
  isDirty: boolean;
  /**
   * A message that blocks saving, or null when the draft can be saved. Called for every
   * dirty draft before anything is saved; a good place to reveal the field errors.
   */
  validate?: () => string | null;
  /** Saves this draft. Throw to stop the save and keep the dialog open. */
  save: () => Promise<void>;
  /** Puts this part back to its saved values. */
  discard?: () => void;
}

export interface SettingsDraftScope {
  hasChanges: boolean;
  /** Validates, then saves, every dirty draft in this scope. */
  saveAll: () => Promise<void>;
  /** Discards every dirty draft in this scope. */
  discardAll: () => void;
}

/** Thrown by `saveAll()` when a draft does not validate; nothing has been saved. */
export class SettingsDraftValidationError extends Error {
  constructor(readonly messages: string[]) {
    super(messages.join('\n'));
    this.name = 'SettingsDraftValidationError';
  }
}

interface DraftRegistry {
  register: (key: string, read: () => SettingsDraft) => () => void;
  setDirty: (key: string, dirty: boolean) => void;
}

const RegistryContext = createContext<DraftRegistry | null>(null);
const ScopeContext = createContext<SettingsDraftScope | null>(null);

function useDraftRegistration(registry: DraftRegistry | null, draft: SettingsDraft) {
  const key = useId();
  const latest = useRef(draft);
  latest.current = draft;

  useEffect(() => registry?.register(key, () => latest.current), [registry, key]);
  useEffect(() => {
    registry?.setDirty(key, draft.isDirty);
  }, [registry, key, draft.isDirty]);
}

/** Declares a draft to the nearest provider. Outside any provider it does nothing. */
export function useSettingsDraft(draft: SettingsDraft): void {
  useDraftRegistration(useContext(RegistryContext), draft);
}

/** The nearest provider's state, or null outside any provider. */
export function useSettingsDraftScope(): SettingsDraftScope | null {
  return useContext(ScopeContext);
}

interface SettingsDraftProviderProps {
  children: React.ReactNode;
  /** Called whenever the scope gains or loses unsaved changes. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Lets an owner outside the provider (the settings dialog) save or discard the scope. */
  scopeRef?: React.Ref<SettingsDraftScope>;
}

export function SettingsDraftProvider({ children, onDirtyChange, scopeRef }: SettingsDraftProviderProps) {
  const drafts = useRef(new Map<string, () => SettingsDraft>());
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<string>>(() => new Set());

  const registry = useMemo<DraftRegistry>(() => {
    const setDirty = (key: string, dirty: boolean) => setDirtyKeys((prev) => {
      if (prev.has(key) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(key);
      else next.delete(key);
      return next;
    });
    return {
      register: (key, read) => {
        drafts.current.set(key, read);
        return () => {
          drafts.current.delete(key);
          setDirty(key, false);
        };
      },
      setDirty,
    };
  }, []);

  const dirtyDrafts = () => [...drafts.current.values()].map((read) => read()).filter((draft) => draft.isDirty);

  const validateAll = useCallback((): string[] => (
    dirtyDrafts()
      .map((draft) => draft.validate?.() ?? null)
      .filter((message): message is string => Boolean(message))
  ), []);

  const saveAll = useCallback(async () => {
    const messages = validateAll();
    if (messages.length > 0) throw new SettingsDraftValidationError(messages);
    for (const draft of dirtyDrafts()) {
      await draft.save();
    }
  }, [validateAll]);

  const discardAll = useCallback(() => {
    dirtyDrafts().forEach((draft) => draft.discard?.());
  }, []);

  const hasChanges = dirtyKeys.size > 0;
  const scope = useMemo<SettingsDraftScope>(() => ({ hasChanges, saveAll, discardAll }), [hasChanges, saveAll, discardAll]);
  useImperativeHandle(scopeRef, () => scope, [scope]);

  // A nested provider is one draft of the provider around it.
  useDraftRegistration(useContext(RegistryContext), {
    isDirty: hasChanges,
    validate: () => {
      const messages = validateAll();
      return messages.length > 0 ? messages.join('\n') : null;
    },
    save: saveAll,
    discard: discardAll,
  });

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.(hasChanges);
  }, [hasChanges]);

  return (
    <RegistryContext.Provider value={registry}>
      <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>
    </RegistryContext.Provider>
  );
}
