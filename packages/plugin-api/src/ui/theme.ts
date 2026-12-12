/**
 * Shared Host theme CSS and the source for the SDK token reference.
 * The primary colors follow the Host accent (`--tx-accent` in the web app's
 * src/styles/tokens.css); theme.test.ts keeps them equal.
 */
export function getPluginThemeCss(theme: 'dark' | 'light'): string {
  const dark = theme === 'dark';
  return `/* TX-5DR Plugin Design Tokens — auto-generated */
:root {
  --tx5dr-bg: ${dark ? '#18181b' : '#ffffff'};
  --tx5dr-bg-content: ${dark ? '#27272a' : '#f4f4f5'};
  --tx5dr-bg-hover: ${dark ? '#3f3f46' : '#e4e4e7'};
  --tx5dr-text: ${dark ? '#fafafa' : '#18181b'};
  --tx5dr-text-secondary: ${dark ? '#a1a1aa' : '#71717a'};
  --tx5dr-primary: ${dark ? '#60a5fa' : '#3b82f6'};
  --tx5dr-primary-hover: ${dark ? '#93c5fd' : '#2563eb'};
  --tx5dr-primary-soft: color-mix(in srgb, var(--tx5dr-primary) 14%, transparent);
  --tx5dr-primary-soft-hover: color-mix(in srgb, var(--tx5dr-primary) 22%, transparent);
  --tx5dr-primary-foreground: ${dark ? '#000000' : '#ffffff'};
  --tx5dr-success: #17c964;
  --tx5dr-success-hover: #12a150;
  --tx5dr-success-soft: color-mix(in srgb, var(--tx5dr-success) 14%, transparent);
  --tx5dr-success-soft-hover: color-mix(in srgb, var(--tx5dr-success) 22%, transparent);
  --tx5dr-success-foreground: #052e16;
  --tx5dr-warning: #f5a524;
  --tx5dr-warning-hover: #c4841d;
  --tx5dr-warning-soft: color-mix(in srgb, var(--tx5dr-warning) 14%, transparent);
  --tx5dr-warning-soft-hover: color-mix(in srgb, var(--tx5dr-warning) 22%, transparent);
  --tx5dr-warning-foreground: #3b2500;
  --tx5dr-danger: #f31260;
  --tx5dr-danger-hover: #c20e4d;
  --tx5dr-danger-soft: color-mix(in srgb, var(--tx5dr-danger) 14%, transparent);
  --tx5dr-danger-soft-hover: color-mix(in srgb, var(--tx5dr-danger) 22%, transparent);
  --tx5dr-danger-foreground: #ffffff;
  --tx5dr-border: ${dark ? '#3f3f46' : '#d4d4d8'};
  --tx5dr-focus-ring: color-mix(in srgb, var(--tx5dr-primary) 40%, transparent);
  --tx5dr-radius-sm: 8px;
  --tx5dr-radius-md: 12px;
  --tx5dr-radius-lg: 16px;
  --tx5dr-radius-full: 9999px;
  --tx5dr-spacing-xs: 4px;
  --tx5dr-spacing-sm: 8px;
  --tx5dr-spacing-md: 12px;
  --tx5dr-spacing-lg: 16px;
  --tx5dr-spacing-xl: 24px;
  --tx5dr-font: 'Inter', system-ui, -apple-system, sans-serif;
  --tx5dr-font-mono: 'JetBrains Mono', ui-monospace, monospace;
  --tx5dr-font-size-sm: 13px;
  --tx5dr-font-size-md: 14px;
  --tx5dr-font-size-lg: 16px;
  --tx5dr-control-height-xs: 24px;
  --tx5dr-control-height-sm: 32px;
  --tx5dr-control-height-md: 40px;
  --tx5dr-control-height-lg: 48px;
  --tx5dr-control-padding-x-xs: 8px;
  --tx5dr-control-padding-x-sm: 12px;
  --tx5dr-control-padding-x-md: 16px;
  --tx5dr-control-padding-x-lg: 20px;
  --tx5dr-control-font-size-xs: 11px;
  --tx5dr-control-font-size-sm: 13px;
  --tx5dr-control-font-size-md: 14px;
  --tx5dr-control-font-size-lg: 16px;
  --tx5dr-control-font-weight: 600;
  --tx5dr-control-bg: var(--tx5dr-bg-content);
  --tx5dr-control-bg-hover: var(--tx5dr-bg-hover);
  --tx5dr-control-border: var(--tx5dr-border);
  --tx5dr-control-text: var(--tx5dr-text);
  --tx5dr-control-disabled-opacity: 0.55;
  --tx5dr-control-transition: 140ms ease;
  --tx5dr-chip-height: 24px;
  --tx5dr-chip-padding-x: 9px;
  --tx5dr-chip-font-size: 11px;
  --tx5dr-chip-font-weight: 600;
  --tx5dr-table-header-bg: var(--tx5dr-bg-content);
  --tx5dr-table-row-hover: color-mix(in srgb, var(--tx5dr-bg-hover) 45%, transparent);
  --tx5dr-table-divider: var(--tx5dr-border);
  --tx5dr-alert-padding: 10px 12px;
  --tx5dr-shadow-sm: 0 1px 2px color-mix(in srgb, var(--tx5dr-text) 8%, transparent);
  --tx5dr-shadow-md: 0 4px 14px color-mix(in srgb, var(--tx5dr-text) 12%, transparent);
}
*, *::before, *::after { box-sizing: border-box; margin: 0; }
html, body {
  font-family: var(--tx5dr-font);
  font-size: var(--tx5dr-font-size-md);
  color: var(--tx5dr-text);
  background: var(--tx5dr-bg);
  line-height: 1.5;
}
`;
}

/** Detached variable map used by the iframe bridge for theme updates. */
export function getPluginThemeTokens(theme: 'dark' | 'light'): Record<string, string> {
  return Object.fromEntries([...getPluginThemeCss(theme).matchAll(/(--tx5dr-[\w-]+): ([^;]+);/g)].map(match => [match[1]!, match[2]!]));
}
