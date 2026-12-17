/**
 * Compiled StyleX design tokens for mori's web UI.
 *
 * Uses CSS `light-dark(...)` for semantic colors so every StyleX surface automatically
 * follows both `@media (prefers-color-scheme: dark)` and explicit `color-scheme`
 * overrides (such as dark-mode renders).
 *
 * @module
 */
import * as stylex from "@stylexjs/stylex";

export const colors = stylex.defineVars({
  canvas: "light-dark(#ffffff, #0f1218)",
  surface: "light-dark(#ffffff, #161a22)",
  surfaceSunken: "light-dark(#f7f8fa, #11141b)",
  surfaceElevated: "light-dark(#12161e, #252b38)",
  onElevated: "light-dark(#ffffff, #eef0f6)",
  ink: "light-dark(#111a4a, #e4e7f3)",
  inkBody: "light-dark(#3b3e47, #c2c6d2)",
  inkMuted: "light-dark(#6f737d, #8f95a5)",
  inkFaint: "light-dark(#a9acb6, #5d6373)",
  hairline: "light-dark(#e9eaee, #272c37)",
  hairlineStrong: "light-dark(#d8dae0, #353b48)",
  hairlineFaint: "light-dark(#f1f2f4, #1e222b)",
  data: "light-dark(#167e6c, #62d2a8)",
  dataBright: "light-dark(#44b48b, #4fc597)",
  codeInk: "light-dark(#023247, #9fd6e8)",
  signal: "light-dark(#ec652b, #f0763c)",
  signalHover: "light-dark(#dd5a22, #f58852)",
  signalInk: "light-dark(#b8461a, #f29b70)",
  action: "light-dark(#111a4a, #c9d0f2)",
  actionHover: "light-dark(#1b2560, #dde2f8)",
  onAction: "light-dark(#ffffff, #0f1430)",
  focusRing: "light-dark(rgba(17, 26, 74, 0.34), rgba(170, 182, 245, 0.45))",
  hoverWash: "light-dark(rgba(17, 26, 74, 0.045), rgba(228, 231, 243, 0.06))",
  pressWash: "light-dark(rgba(17, 26, 74, 0.08), rgba(228, 231, 243, 0.1))",
  selectedWash: "light-dark(rgba(17, 26, 74, 0.055), rgba(228, 231, 243, 0.08))",
  backdrop: "light-dark(rgba(17, 26, 74, 0.24), rgba(0, 0, 0, 0.56))",
});

export const tones = stylex.defineVars({
  current: "light-dark(#111a4a, #c9d0f2)",
  currentQuiet: "light-dark(rgba(17, 26, 74, 0.13), rgba(228, 231, 243, 0.16))",
  currentWash: "light-dark(#f1f2f6, #1c2130)",
  running: "light-dark(#36a37c, #4fc597)",
  runningWash: "light-dark(#ecf7f2, #13261f)",
  queuedWash: "light-dark(#f3faf6, #121f1a)",
  outdated: "light-dark(#ec652b, #f0763c)",
  outdatedWash: "light-dark(#fdf3ee, #2a1a12)",
  failed: "light-dark(#c2391f, #e8664b)",
  failedWash: "light-dark(#fcefec, #2b1612)",
  unexecuted: "light-dark(#9ea2ad, #6c7281)",
  unexecutedWash: "light-dark(#f5f6f8, #1a1d24)",
});

export const shadows = stylex.defineVars({
  card: {
    default: "0 0 0 1px rgba(17, 26, 74, 0.07), 0 1px 2px rgba(17, 26, 74, 0.04)",
    "@media (prefers-color-scheme: dark)":
      "0 0 0 1px rgba(0, 0, 0, 0.5), 0 1px 2px rgba(0, 0, 0, 0.3)",
  },
  raised: {
    default:
      "0 0 0 1px rgba(17, 26, 74, 0.06), 0 6px 16px -4px rgba(17, 26, 74, 0.1), 0 2px 4px rgba(17, 26, 74, 0.04)",
    "@media (prefers-color-scheme: dark)":
      "0 0 0 1px rgba(0, 0, 0, 0.5), 0 6px 16px -4px rgba(0, 0, 0, 0.5), 0 2px 4px rgba(0, 0, 0, 0.3)",
  },
  popup: {
    default:
      "0 0 0 1px rgba(17, 26, 74, 0.08), 0 12px 32px -8px rgba(17, 26, 74, 0.18), 0 2px 6px rgba(17, 26, 74, 0.06)",
    "@media (prefers-color-scheme: dark)":
      "0 0 0 1px rgba(0, 0, 0, 0.55), 0 12px 32px -8px rgba(0, 0, 0, 0.6), 0 2px 6px rgba(0, 0, 0, 0.35)",
  },
});

export const fonts = stylex.defineConsts({
  sans: '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
});

export const space = stylex.defineConsts({
  s1: "4px",
  s2: "8px",
  s3: "12px",
  s4: "16px",
  s5: "20px",
  s6: "24px",
  s8: "32px",
  s10: "40px",
  s12: "48px",
});

export const text = stylex.defineConsts({
  micro: "10px",
  xs: "11px",
  caption: "12px",
  ui: "13px",
  body: "14px",
  bodyLg: "16px",
  subhead: "20px",
  title: "28px",
});

export const radii = stylex.defineConsts({
  xs: "4px",
  sm: "6px",
  md: "8px",
  lg: "10px",
  full: "9999px",
});

export const z = stylex.defineConsts({
  sticky: 2,
  toolbar: 4,
  popup: 20,
  toast: 30,
  dialog: 40,
});

export const motion = stylex.defineConsts({
  ease: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  fast: "120ms",
  base: "220ms",
  slow: "480ms",
});
