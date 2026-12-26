/**
 * Single source of truth for mori's light and dark color tokens across DOM stylesheets,
 * SVG charts, and sandboxed HTML output frames.
 *
 * Pure data with zero framework or compiler runtime requirements so Node/Bun workers,
 * SVG generators, server-side HTML renderers, and browser styles all share identical
 * palette values.
 *
 * @module
 */

/** A theme's core surface, ink, hairline, accent, and status colors. */
export interface ThemePalette {
  readonly canvas: string;
  readonly surface: string;
  readonly surfaceSunken: string;
  readonly surfaceElevated: string;
  readonly ink: string;
  readonly inkBody: string;
  readonly inkMuted: string;
  readonly inkFaint: string;
  readonly hairline: string;
  readonly hairlineStrong: string;
  readonly hairlineFaint: string;
  readonly data: string;
  readonly dataBright: string;
  readonly codeInk: string;
  readonly codeSurface: string;
  readonly codePlain: string;
  readonly signal: string;
  readonly signalInk: string;
  readonly action: string;
  readonly actionHover: string;
  readonly onAction: string;
  readonly focusRing: string;
  readonly hoverWash: string;
  readonly pressWash: string;
  readonly selectedWash: string;
  readonly toneCurrent: string;
  readonly toneCurrentQuiet: string;
  readonly toneCurrentWash: string;
  readonly toneRunning: string;
  readonly toneRunningWash: string;
  readonly toneQueuedWash: string;
  readonly toneOutdated: string;
  readonly toneOutdatedWash: string;
  readonly toneFailed: string;
  readonly toneFailedWash: string;
  readonly toneUnexecuted: string;
  readonly toneUnexecutedWash: string;
}

/** Light theme: ink on white paper. */
export const lightPalette: ThemePalette = {
  canvas: "#ffffff",
  surface: "#ffffff",
  surfaceSunken: "#f9f9f8",
  surfaceElevated: "#1f2120",
  ink: "#1d201e",
  inkBody: "#3d403e",
  inkMuted: "#6a6d6b",
  inkFaint: "#a6a8a6",
  hairline: "#e9e9e7",
  hairlineStrong: "#d9d9d6",
  hairlineFaint: "#f2f2f0",
  data: "#167e6c",
  dataBright: "#44b48b",
  codeInk: "#3d403e",
  codeSurface: "#f9f9f8",
  codePlain: "#363937",
  signal: "#ec652b",
  signalInk: "#b8461a",
  action: "#0f2a23",
  actionHover: "#1d4437",
  onAction: "#ffffff",
  focusRing: "rgba(29, 32, 30, 0.34)",
  hoverWash: "rgba(29, 32, 30, 0.045)",
  pressWash: "rgba(29, 32, 30, 0.08)",
  selectedWash: "rgba(29, 32, 30, 0.055)",
  toneCurrent: "#0f2a23",
  toneCurrentQuiet: "rgba(29, 32, 30, 0.13)",
  toneCurrentWash: "#f2f2f0",
  toneRunning: "#36a37c",
  toneRunningWash: "#ecf7f2",
  toneQueuedWash: "#f5faf8",
  toneOutdated: "#ec652b",
  toneOutdatedWash: "#fdf3ee",
  toneFailed: "#c2391f",
  toneFailedWash: "#fcefec",
  toneUnexecuted: "#9b9d9b",
  toneUnexecutedWash: "#f5f5f3",
};

/** Dark theme: light ink on near-black. */
export const darkPalette: ThemePalette = {
  canvas: "#121312",
  surface: "#191a19",
  surfaceSunken: "#151615",
  surfaceElevated: "#2c2e2c",
  ink: "#e9e9e6",
  inkBody: "#c6c7c4",
  inkMuted: "#949693",
  inkFaint: "#5f615e",
  hairline: "#292b29",
  hairlineStrong: "#3b3d3b",
  hairlineFaint: "#202220",
  data: "#62d2a8",
  dataBright: "#4fc597",
  codeInk: "#c6c7c4",
  codeSurface: "#151615",
  codePlain: "#cdcecb",
  signal: "#f0763c",
  signalInk: "#f29b70",
  action: "#e9e9e6",
  actionHover: "#ffffff",
  onAction: "#121312",
  focusRing: "rgba(233, 233, 230, 0.45)",
  hoverWash: "rgba(233, 233, 230, 0.06)",
  pressWash: "rgba(233, 233, 230, 0.1)",
  selectedWash: "rgba(233, 233, 230, 0.08)",
  toneCurrent: "#dcdcd8",
  toneCurrentQuiet: "rgba(233, 233, 230, 0.16)",
  toneCurrentWash: "#242624",
  toneRunning: "#4fc597",
  toneRunningWash: "#16281f",
  toneQueuedWash: "#17211c",
  toneOutdated: "#f0763c",
  toneOutdatedWash: "#2d2015",
  toneFailed: "#e8664b",
  toneFailedWash: "#2f1c17",
  toneUnexecuted: "#6f716e",
  toneUnexecutedWash: "#1e201e",
};

/** Font stacks shared by DOM stylesheets and sandboxed output frames. */
export const fonts = {
  sans: '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;
