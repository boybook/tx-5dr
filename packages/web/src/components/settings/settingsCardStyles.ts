/**
 * Shared look for cards inside the settings dialog: flat, a hairline border,
 * no shadow. Spread the props and pass the class name so every tab matches.
 *
 *   <Card {...SETTINGS_CARD_PROPS} className={SETTINGS_CARD_CLASS_NAME}>
 */
export const SETTINGS_CARD_PROPS = {
  variant: 'default',
} as const;

export const SETTINGS_CARD_CLASS_NAME = 'border border-separator bg-surface shadow-none';
