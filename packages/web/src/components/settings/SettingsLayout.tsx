import React, { createContext, useContext } from 'react';

/*
 * Layout primitives shared by every settings tab, so tabs differ in content,
 * not in spacing or type.
 *
 * Hierarchy: SettingsPage > SettingsSection (label + one card) > SettingsRow /
 * SettingsBlock (separated by hairlines inside the card).
 *
 * Type scale, three sizes only:
 *   - page title            text-lg  font-semibold
 *   - section title, label  text-sm  font-semibold / font-medium
 *   - description, hint     text-xs  text-muted
 *
 * Spacing: 24px between sections, 8px between a section label and its card,
 * rows padded 16px x 12px.
 *
 * Inside a card that already has a border (an operator card, say), use
 * SettingsList instead of SettingsSection: the same rows in a tinted panel
 * with no second border, so groups stand apart without nesting cards.
 */

/** True inside a SettingsList, whose rows sit flush with the surrounding card's padding. */
const FlushRowsContext = createContext(false);

interface SettingsPageProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /**
   * Stretch to the height of the content area (pages listed in the settings
   * dialog's FILL_HEIGHT_PAGES), so a child with flex-1 can take the rest.
   */
  fill?: boolean;
  children: React.ReactNode;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ title, description, actions, fill, children }) => (
  <div className={`flex flex-col gap-6 ${fill ? 'flex-1' : ''}`}>
    <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <h3 className="text-lg font-semibold text-foreground">{title}</h3>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
    {children}
  </div>
);

interface SettingsSectionProps {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /**
   * Put the content straight under the label, without the card: for a single control
   * that draws its own border, such as a text area, which a card would only box twice.
   */
  bare?: boolean;
  children: React.ReactNode;
}

/** A labelled group: the label sits above one bordered card of rows. */
export const SettingsSection: React.FC<SettingsSectionProps> = ({ title, description, actions, bare, children }) => (
  <section className="flex flex-col gap-2">
    {(title || description || actions) && (
      <div className="flex flex-col gap-2 px-1 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
        <div className="min-w-0">
          {title && <h4 className="text-sm font-semibold text-foreground">{title}</h4>}
          {description && <p className="mt-0.5 text-xs leading-5 text-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
    )}
    {bare ? children : (
      <div className="divide-y divide-separator rounded-2xl border border-separator bg-surface">
        {children}
      </div>
    )}
  </section>
);

interface SettingsRowProps {
  label: React.ReactNode;
  description?: React.ReactNode;
  /** Control aligned to the right of the label, e.g. a Switch or Select. */
  control?: React.ReactNode;
  /** Extra content under the label, e.g. options revealed by the control. */
  children?: React.ReactNode;
}

export const SettingsRow: React.FC<SettingsRowProps> = ({ label, description, control, children }) => (
  <div className={useContext(FlushRowsContext) ? 'py-3' : 'px-4 py-3'}>
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-foreground">{label}</div>
        {description && <p className="mt-0.5 text-xs leading-5 text-muted">{description}</p>}
      </div>
      {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
    </div>
    {children && <div className="mt-3">{children}</div>}
  </div>
);

/** Free-form content inside a section card, padded like a row. */
export const SettingsBlock: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className={useContext(FlushRowsContext) ? 'py-3' : 'px-4 py-3'}>{children}</div>
);

interface SettingsListProps {
  title?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * A group of rows inside an existing card: the title above a tinted panel. The panel's
 * edge marks the group, so the lines between its rows stay faint.
 *
 * The panel's tint is the colour HeroUI gives controls at rest (`--default`: an unchecked
 * switch's track, a toggle group), so inside it that fill moves one step further.
 */
export const SettingsList: React.FC<SettingsListProps> = ({ title, children }) => (
  <section className="flex flex-col gap-2">
    {title && <h5 className="px-1 text-sm font-semibold text-foreground">{title}</h5>}
    <div className="divide-y divide-separator/50 rounded-xl bg-surface-secondary px-3 [--default:var(--surface-tertiary)]">
      <FlushRowsContext.Provider value>{children}</FlushRowsContext.Provider>
    </div>
  </section>
);
