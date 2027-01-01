/**
 * Runs chart documents in a sandbox, which holds nothing between runs.
 *
 * @module
 */
import { Effect } from "effect";
import type * as Backend from "mori/core/Backend";
import type * as Protocol from "mori/core/Protocol";
import { Schemas } from "mori/core/Protocol";
import * as Steps from "mori/core/Steps";
import * as Chart from "./Chart.ts";
import type * as Sandbox from "./Sandbox.ts";

export const make = (sandbox: Sandbox.Sandbox): Backend.Make =>
  Steps.make(Effect.succeed(sandbox))
    .step(Chart.cells.query, {
      binds: "rows",
      run: ({ resource, cells: { query } }) => resource.query(query.code),
      preview: (rows) => `${rows.length} rows`,
    })
    .step(Chart.cells.chart, {
      run: ({ resource, cells: { chart }, values: { rows } }) =>
        resource.draw(chart.code, rows),
      media: (data) => ({ mimetype: "image/svg+xml", data }),
    }).backend;

/** The cells of a new document. */
export const cells = (
  code: Readonly<Record<Chart.Cell, string>>,
): ReadonlyArray<Protocol.CellInput> => [
  { id: Schemas.CellId.make(Chart.cells.query), code: code.query },
  { id: Schemas.CellId.make(Chart.cells.chart), code: code.chart },
];
