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

/** Light theme: Night Pine ink on white paper. */
export const lightPalette: ThemePalette = {
  canvas: "#ffffff",
  surface: "#ffffff",
  surfaceSunken: "#f6f8f4",
  surfaceElevated: "#10201b",
  ink: "#0f2a23",
  inkBody: "#38433e",
  inkMuted: "#68736d",
  inkFaint: "#a4aea8",
  hairline: "#e6ebe6",
  hairlineStrong: "#d4dbd5",
  hairlineFaint: "#eff3ee",
  data: "#167e6c",
  dataBright: "#44b48b",
  codeInk: "#14503f",
  codeSurface: "#f6f8f4",
  codePlain: "#333e39",
  signal: "#ec652b",
  signalInk: "#b8461a",
  action: "#0f2a23",
  actionHover: "#1d4437",
  onAction: "#ffffff",
  focusRing: "rgba(15, 42, 35, 0.34)",
  hoverWash: "rgba(15, 42, 35, 0.045)",
  pressWash: "rgba(15, 42, 35, 0.08)",
  selectedWash: "rgba(15, 42, 35, 0.055)",
  toneCurrent: "#0f2a23",
  toneCurrentQuiet: "rgba(15, 42, 35, 0.13)",
  toneCurrentWash: "#eef4ed",
  toneRunning: "#36a37c",
  toneRunningWash: "#ecf7f2",
  toneQueuedWash: "#f3faf6",
  toneOutdated: "#ec652b",
  toneOutdatedWash: "#fdf3ee",
  toneFailed: "#c2391f",
  toneFailedWash: "#fcefec",
  toneUnexecuted: "#99a49e",
  toneUnexecutedWash: "#f3f6f1",
};

/** Dark theme: moonlight ink on forest-floor surfaces. */
export const darkPalette: ThemePalette = {
  canvas: "#0b1613",
  surface: "#11201b",
  surfaceSunken: "#0d1a16",
  surfaceElevated: "#213630",
  ink: "#e3e9db",
  inkBody: "#c0cbc2",
  inkMuted: "#8d9b93",
  inkFaint: "#586a61",
  hairline: "#20332c",
  hairlineStrong: "#2d443b",
  hairlineFaint: "#182923",
  data: "#62d2a8",
  dataBright: "#4fc597",
  codeInk: "#a8dcc0",
  codeSurface: "#0d1a16",
  codePlain: "#c8d2ca",
  signal: "#f0763c",
  signalInk: "#f29b70",
  action: "#d3e0c9",
  actionHover: "#e6eedf",
  onAction: "#0f2a23",
  focusRing: "rgba(184, 214, 178, 0.45)",
  hoverWash: "rgba(227, 233, 219, 0.06)",
  pressWash: "rgba(227, 233, 219, 0.1)",
  selectedWash: "rgba(227, 233, 219, 0.08)",
  toneCurrent: "#d3e0c9",
  toneCurrentQuiet: "rgba(227, 233, 219, 0.16)",
  toneCurrentWash: "#1a2f27",
  toneRunning: "#4fc597",
  toneRunningWash: "#143527",
  toneQueuedWash: "#112b20",
  toneOutdated: "#f0763c",
  toneOutdatedWash: "#2d2015",
  toneFailed: "#e8664b",
  toneFailedWash: "#2f1c17",
  toneUnexecuted: "#677a70",
  toneUnexecutedWash: "#172620",
};

/** Font stacks shared by DOM stylesheets and sandboxed output frames. */
export const fonts = {
  sans: '"Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;
