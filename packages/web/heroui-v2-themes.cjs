/**
 * HeroUI theme colors, passed to the HeroUI plugin by tailwind.config.js.
 * The plugin theme (packages/plugin-api/src/ui/theme.ts) follows the primary
 * colors; its theme.test.ts checks them against this file.
 */
module.exports = {
  light: {
    colors: {
      primary: {
        50: "#eff6ff",
        100: "#dbeafe", 
        200: "#bfdbfe",
        300: "#93c5fd",
        400: "#60a5fa",
        500: "#3b82f6",
        600: "#2563eb",
        700: "#1d4ed8",
        800: "#1e40af",
        900: "#1e3a8a",
        DEFAULT: "#3b82f6",
        foreground: "#ffffff",
      },
      background: "#ffffff",
      foreground: "#11181C",
    },
  },
  dark: {
    colors: {
      primary: {
        50: "#1e3a8a",
        100: "#1e40af",
        200: "#1d4ed8",
        300: "#2563eb",
        400: "#3b82f6",
        500: "#60a5fa",
        600: "#93c5fd",
        700: "#bfdbfe",
        800: "#dbeafe",
        900: "#eff6ff",
        DEFAULT: "#60a5fa",
        foreground: "#000000",
      },
      background: "#000000",
      foreground: "#ECEDEE",
      content1: "#18181b",
      content2: "#27272a",
      content3: "#3f3f46",
      content4: "#52525b",
    },
  },
};
