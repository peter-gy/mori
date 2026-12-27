/**
 * A notebook snapshot whose cells show the outputs a render test names.
 *
 * @module
 */
import * as Snapshot from "@mori/view/Snapshot";

/** What one cell of the fixture shows. */
export interface Shows {
  readonly id: string;
  readonly defs?: ReadonlyArray<string>;
  readonly output?: Snapshot.Media | null;
  readonly error?: Snapshot.CellError | null;
  readonly status?: Snapshot.Status;
  readonly detail?: string;
}

/** A cell that ran once and shows `shows`. */
const cell = (shows: Shows, index = 0): Snapshot.Cell => ({
  id: shows.id,
  index,
  name: shows.id,
  code: `${shows.id} = ...`,
  body: `${shows.id} = ...`,
  engine: null,
  config: { column: null, disabled: false, hideCode: false, expandOutput: false },
  etag: `etag-${shows.id}`,
  version: 1,
  label: shows.id,
  defs: shows.defs ?? [shows.id],
  refs: [],
  parents: [],
  children: [],
  layer: 0,
  cyclic: false,
  diagnostics: [],
  status: shows.status ?? "current",
  reason: shows.status === "outdated" ? "edited" : null,
  residency: "live",
  needsRun: shows.status === "outdated",
  detail: shows.detail ?? null,
  ended: null,
  execution: `run-${shows.id}`,
  output: shows.output ?? null,
  console: [],
  inputs: [],
  error: shows.error ?? null,
  startedAt: 1000,
  completedAt: 1004,
  language: "python",
  parameters: [],
  sql: null,
  manual: false,
  waitsFor: null,
  stale: shows.status === "outdated",
});

/** A live notebook of `cells`. */
export const notebook = (cells: ReadonlyArray<Shows>): Snapshot.Snapshot => ({
  ...Snapshot.empty,
  phase: "live",
  connection: "connected",
  name: "fixture",
  operations: ["notebook.edit", "runtime.run"],
  cells: cells.map((shows, index) => cell(shows, index)),
});

/** An SVG scene with a title and description, as Lua's `draw.canvas` writes one. */
export const scene =
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180" role="img" font-family="Inter,system-ui,sans-serif"><title>Fireflies at dusk</title><desc>Twelve lights over a field</desc><rect width="320" height="180" fill="#0f2a23"/><circle cx="60" cy="60" r="12" fill="#f5c542"/><text x="20" y="160" font-size="16" fill="#ffffff">dusk</text></svg>';
