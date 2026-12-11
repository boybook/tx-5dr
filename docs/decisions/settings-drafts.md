# Settings drafts and the single save button

**Status:** accepted; every settings tab with the footer save button uses it.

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

## Pages without the footer

Each settings page declares in `settingsNavigation.ts` (`usesFooterSave`) whether it shows the footer. The pages that apply changes at once hide it and declare no drafts: radio profiles, the plugin pages, tokens, OpenWebRX and about. On the plugin pages each plugin card saves its own form with the card's save button, and a boolean switch applies at once. The radio profile editor, a sub-page of the radio profiles page, saves with its own button but also declares a draft, so leaving it with edits asks first and that prompt's save saves the profile.

## Tests

`packages/web/src/components/settings/__tests__/settingsDraft.test.tsx` covers dirty tracking, saving only the dirty drafts, validation before any save, nesting, discard and unmount.
