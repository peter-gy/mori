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
  canvas: "light-dark(#ffffff, #121312)",
  surface: "light-dark(#ffffff, #191a19)",
  surfaceSunken: "light-dark(#f9f9f8, #151615)",
  surfaceElevated: "light-dark(#1f2120, #2c2e2c)",
  onElevated: "light-dark(#ffffff, #f0f0ed)",
  ink: "light-dark(#1d201e, #e9e9e6)",
  inkBody: "light-dark(#3d403e, #c6c7c4)",
  inkMuted: "light-dark(#6a6d6b, #949693)",
  inkFaint: "light-dark(#a6a8a6, #5f615e)",
  hairline: "light-dark(#e9e9e7, #292b29)",
  hairlineStrong: "light-dark(#d9d9d6, #3b3d3b)",
  hairlineFaint: "light-dark(#f2f2f0, #202220)",
  data: "light-dark(#167e6c, #62d2a8)",
  dataBright: "light-dark(#44b48b, #4fc597)",
  codeInk: "light-dark(#3d403e, #c6c7c4)",
  signal: "light-dark(#ec652b, #f0763c)",
  signalHover: "light-dark(#dd5a22, #f58852)",
  signalInk: "light-dark(#b8461a, #f29b70)",
  action: "light-dark(#0f2a23, #e9e9e6)",
  actionHover: "light-dark(#1d4437, #ffffff)",
  onAction: "light-dark(#ffffff, #121312)",
  focusRing: "light-dark(rgba(29, 32, 30, 0.34), rgba(233, 233, 230, 0.45))",
  hoverWash: "light-dark(rgba(29, 32, 30, 0.045), rgba(233, 233, 230, 0.06))",
  pressWash: "light-dark(rgba(29, 32, 30, 0.08), rgba(233, 233, 230, 0.1))",
  selectedWash: "light-dark(rgba(29, 32, 30, 0.055), rgba(233, 233, 230, 0.08))",
  backdrop: "light-dark(rgba(18, 19, 18, 0.24), rgba(0, 0, 0, 0.56))",
});

export const tones = stylex.defineVars({
  current: "light-dark(#0f2a23, #dcdcd8)",
  currentQuiet: "light-dark(rgba(29, 32, 30, 0.13), rgba(233, 233, 230, 0.16))",
  currentWash: "light-dark(#f2f2f0, #242624)",
  running: "light-dark(#36a37c, #4fc597)",
  runningWash: "light-dark(#ecf7f2, #16281f)",
  queuedWash: "light-dark(#f5faf8, #17211c)",
  outdated: "light-dark(#ec652b, #f0763c)",
  outdatedWash: "light-dark(#fdf3ee, #2d2015)",
  failed: "light-dark(#c2391f, #e8664b)",
  failedWash: "light-dark(#fcefec, #2f1c17)",
  unexecuted: "light-dark(#9b9d9b, #6f716e)",
  unexecutedWash: "light-dark(#f5f5f3, #1e201e)",
});

export const shadows = stylex.defineVars({
  card: {
    default: "0 0 0 1px rgba(29, 32, 30, 0.07), 0 1px 2px rgba(29, 32, 30, 0.04)",
    "@media (prefers-color-scheme: dark)":
      "0 0 0 1px rgba(0, 0, 0, 0.5), 0 1px 2px rgba(0, 0, 0, 0.3)",
  },
  raised: {
    default:
      "0 0 0 1px rgba(29, 32, 30, 0.06), 0 6px 16px -4px rgba(29, 32, 30, 0.1), 0 2px 4px rgba(29, 32, 30, 0.04)",
    "@media (prefers-color-scheme: dark)":
      "0 0 0 1px rgba(0, 0, 0, 0.5), 0 6px 16px -4px rgba(0, 0, 0, 0.5), 0 2px 4px rgba(0, 0, 0, 0.3)",
  },
  popup: {
    default:
      "0 0 0 1px rgba(29, 32, 30, 0.08), 0 12px 32px -8px rgba(29, 32, 30, 0.18), 0 2px 6px rgba(29, 32, 30, 0.06)",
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
