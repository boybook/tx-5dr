# Settings drafts and the single save button

**Status:** accepted; the operator tab and per-operator plugin settings use it, the other settings tabs still use the legacy ref contract.

## Context

The settings dialog has one footer save button, but parts of it saved on their own: each operator field had an edit/save/cancel cycle, each plugin form had its own save button, and the dialog's button did nothing for those parts. Users edited a field, pressed the footer button, and lost the edit. Each tab also wired its unsaved state to the dialog by hand: a `forwardRef` handle (`hasUnsavedChanges`, `save`) plus an `onUnsavedChanges` callback, threaded through every component between the dialog and the form. The plugin tab needed a three-level ref chain for this.

## Decision

Anything in the settings dialog that edits a persisted setting is a **draft**, and only the dialog's save button saves it.

- `packages/web/src/components/settings/settingsDraft.tsx` owns the contract. A component that edits settings keeps its own draft state and declares it with `useSettingsDraft({ isDirty, validate, save, discard })`. It passes nothing up.
- The settings dialog wraps the active tab in a `SettingsDraftProvider`. Its footer state, its unsaved-changes prompt (tab switch and close), save and discard all go through that scope, so a new tab or sub-form needs no change to the dialog.
- Providers nest. An inner provider (one per operator card) counts as a single draft of the outer scope. Inside it, `useSettingsDraftScope()` gives that card its own unsaved mark and discard.
- Saving validates every dirty draft before it saves any of them. A failed validation or a thrown save keeps the dialog open, and the footer shows the message. A draft's `validate` is also where it reveals its own errors: it can expand a folded section or select a tab.
- A component that folds away settings keeps them mounted (hidden), so their drafts stay registered and are saved.
- Actions are not drafts. Creating or deleting an operator, choosing a strategy plugin, pausing automation and opening a sync configuration all apply at once.

## Migration

The other tabs (display, system, help-improve, rigctld, frequency presets, station info, the plugin list, shortcuts) still expose the legacy ref contract. The dialog checks and saves those refs first, then the draft scope. That bridge lives only in `SettingsModal`. Move a tab by replacing its handle with `useSettingsDraft` and deleting its cases from the dialog. Once no tab uses the ref contract, delete the bridge.

## Tests

`packages/web/src/components/settings/__tests__/settingsDraft.test.tsx` covers dirty tracking, saving only the dirty drafts, validation before any save, nesting, discard and unmount.
