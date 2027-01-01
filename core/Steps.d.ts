/**
 * Runs documents whose cells are a fixed chain, each evaluated by a function of the
 * application.
 *
 * {@link make} takes what a runtime holds, such as a sandbox, and `step` adds the next
 * cell. A run evaluates the cells from the first to the last one it names, so a run of an
 * early cell never does the work of a later one. It reads them from the document it was
 * accepted with and keeps no value for the next run.
 *
 * A step that fails or throws completes its cell `failed`, and the cells after it
 * `skipped`. A disabled cell is skipped in the same way. Cancelling or interrupting a run interrupts
 * the step at work, and the run ends after the step's finalizers.
 *
 * @example
 * ```ts
 * import * as Steps from "mori/core/Steps";
 *
 * const chart = Steps.make(openSandbox)
 *   .step("query", {
 *     binds: "rows",
 *     run: ({ resource, cells }) => resource.query(cells.query.code),
 *     preview: (rows) => `${rows.length} rows`,
 *   })
 *   .step("chart", {
 *     run: ({ resource, cells, values }) =>
 *       resource.draw(cells.chart.code, values.rows),
 *     media: (data) => ({ mimetype: "image/svg+xml", data }),
 *   });
 *
 * yield* host.registerNotebook({
 *   projectId,
 *   name: "Chart",
 *   structure: "fixed",
 *   cells: [
 *     { id: Schemas.CellId.make("query"), code: "select * from sales" },
 *     { id: Schemas.CellId.make("chart"), code: "bar" },
 *   ],
 *   backend: chart.backend,
 * });
 * ```
 *
 * @module
 */
import { Effect } from "effect";
import type { Scope } from "effect";
import * as Backend from "./Backend.js";
import type * as Console from "./Console.js";
import type * as Document from "./Document.js";
import type * as Protocol from "./Protocol.js";
/** What a step works with. */
export interface Context<Resource, CellIds extends string, Values> {
    readonly runId: Protocol.RunId;
    /** What the runtime holds, as {@link make} acquired it. */
    readonly resource: Resource;
    /**
     * The step's cell and the cells before it, as they were when the run was accepted.
     *
     * These are all the cells the step's result comes from, each with its `etag`.
     */
    readonly cells: Readonly<Record<CellIds, Document.Cell>>;
    /** What the earlier steps of this run answered, by the names they bind. */
    readonly values: Values;
    /** Shows console text with the cell while the step works. */
    readonly print: (stream: Console.Stream, text: string) => Effect.Effect<void>;
}
/** How one cell is evaluated, and what it shows. */
export interface Step<Resource, CellIds extends string, Values, Value, Name> {
    /**
     * The name that later cells read the value by.
     *
     * Every later cell counts as reading it, so their results are outdated once this cell
     * has run again. Without a name, nothing connects the cells.
     */
    readonly binds?: Name | undefined;
    /**
     * Evaluates the cell.
     *
     * An error fails the cell with its `name` and `message`. An interruption comes from a
     * cancelled run, a stopped runtime, or a host that ends.
     */
    readonly run: (context: Context<Resource, CellIds, Values>) => Effect.Effect<Value, Error>;
    /** The short text clients list beside the bound name. Defaults to none. */
    readonly preview?: ((value: Value) => string) | undefined;
    /** What the cell shows. Defaults to nothing. */
    readonly media?: ((value: Value) => Protocol.Media) | undefined;
}
/** A chain of cells, where `Values` holds what its steps bind. */
export interface Steps<Resource, CellIds extends string, Values> {
    /** Adds the cell that is evaluated after the ones before it. */
    readonly step: <const CellId extends string, Value, const Name extends string = never>(cellId: CellId, step: Step<Resource, CellIds | CellId, Values, Value, Name>) => Steps<Resource, CellIds | CellId, Values & Readonly<Record<Name, Value>>>;
    /** The backend of a notebook that has these cells. */
    readonly backend: Backend.Make;
}
/**
 * Begins a chain whose steps share what `acquire` makes.
 *
 * Each runtime acquires it anew before it starts and releases it when it ends, after the
 * run at work has ended. A stop interrupts an `acquire` that is still going on, and a
 * failure ends the runtime `failed` with the error's message. Pass `Effect.void` when the
 * steps need nothing.
 */
export declare const make: <Resource>(acquire: Effect.Effect<Resource, {
    readonly message: string;
}, Scope.Scope>) => Steps<Resource, never, NonNullable<unknown>>;
