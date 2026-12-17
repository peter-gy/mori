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

/** Light theme: Indigo Navy ledger on white paper. */
export const lightPalette: ThemePalette = {
  canvas: "#ffffff",
  surface: "#ffffff",
  surfaceSunken: "#f7f8fa",
  surfaceElevated: "#12161e",
  ink: "#111a4a",
  inkBody: "#3b3e47",
  inkMuted: "#6f737d",
  inkFaint: "#a9acb6",
  hairline: "#e9eaee",
  hairlineStrong: "#d8dae0",
  hairlineFaint: "#f1f2f4",
  data: "#167e6c",
  dataBright: "#44b48b",
  codeInk: "#023247",
  codeSurface: "#f7f8fa",
  codePlain: "#353a46",
  signal: "#ec652b",
  signalInk: "#b8461a",
  action: "#111a4a",
  actionHover: "#1b2560",
  onAction: "#ffffff",
  focusRing: "rgba(17, 26, 74, 0.34)",
  hoverWash: "rgba(17, 26, 74, 0.045)",
  pressWash: "rgba(17, 26, 74, 0.08)",
  selectedWash: "rgba(17, 26, 74, 0.055)",
  toneCurrent: "#111a4a",
  toneCurrentQuiet: "rgba(17, 26, 74, 0.13)",
  toneCurrentWash: "#f1f2f6",
  toneRunning: "#36a37c",
  toneRunningWash: "#ecf7f2",
  toneQueuedWash: "#f3faf6",
  toneOutdated: "#ec652b",
  toneOutdatedWash: "#fdf3ee",
  toneFailed: "#c2391f",
  toneFailedWash: "#fcefec",
  toneUnexecuted: "#9ea2ad",
  toneUnexecutedWash: "#f5f6f8",
};

/** Dark theme: pale indigo ink on deep slate surfaces. */
export const darkPalette: ThemePalette = {
  canvas: "#0f1218",
  surface: "#161a22",
  surfaceSunken: "#11141b",
  surfaceElevated: "#252b38",
  ink: "#e4e7f3",
  inkBody: "#c2c6d2",
  inkMuted: "#8f95a5",
  inkFaint: "#5d6373",
  hairline: "#272c37",
  hairlineStrong: "#353b48",
  hairlineFaint: "#1e222b",
  data: "#62d2a8",
  dataBright: "#4fc597",
  codeInk: "#9fd6e8",
  codeSurface: "#11141b",
  codePlain: "#c9ced9",
  signal: "#f0763c",
  signalInk: "#f29b70",
  action: "#c9d0f2",
  actionHover: "#dde2f8",
  onAction: "#0f1430",
  focusRing: "rgba(170, 182, 245, 0.45)",
  hoverWash: "rgba(228, 231, 243, 0.06)",
  pressWash: "rgba(228, 231, 243, 0.1)",
  selectedWash: "rgba(228, 231, 243, 0.08)",
  toneCurrent: "#c9d0f2",
  toneCurrentQuiet: "rgba(228, 231, 243, 0.16)",
  toneCurrentWash: "#1c2130",
  toneRunning: "#4fc597",
  toneRunningWash: "#13261f",
  toneQueuedWash: "#121f1a",
  toneOutdated: "#f0763c",
  toneOutdatedWash: "#2a1a12",
  toneFailed: "#e8664b",
  toneFailedWash: "#2b1612",
  toneUnexecuted: "#6c7281",
  toneUnexecutedWash: "#1a1d24",
};

/** Font stacks shared by DOM stylesheets and sandboxed output frames. */
export const fonts = {
  sans: '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;
