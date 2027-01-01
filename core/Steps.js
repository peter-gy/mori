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
import { Cause, Effect } from "effect";
import * as Backend from "./Backend.js";
import * as Graph from "./Graph.js";
import * as Ids from "./Ids.js";
import * as Runner from "./Runner.js";
const failed = ({ name, message }) => ({
    kind: "failed",
    error: {
        kind: "exception",
        source: "steps",
        severity: "error",
        message,
        range: null,
        name,
        traceback: null,
        related: [],
    },
});
/**
 * The links a run evaluates with their cells: every one up to the last it names.
 *
 * A document can lack a cell of the chain or have others, unless its structure is fixed.
 * Dies then, which ends the run `failed` with the message.
 */
const plan = (links, { cellIds, document }) => {
    const named = cellIds.map((id) => links.findIndex(({ cellId }) => cellId === id));
    const unknown = cellIds[named.indexOf(-1)];
    if (unknown !== undefined) {
        return Effect.die(new Error(`No step evaluates cell ${unknown}`));
    }
    return Effect.forEach(links.slice(0, Math.max(...named) + 1), (link) => {
        const cell = document.cells.get(link.cellId);
        return cell === undefined
            ? Effect.die(new Error(`The document has no cell ${link.cellId}`))
            : Effect.succeed({ link, cell, executionId: Ids.execution() });
    });
};
const backend = (acquire, links) => Effect.fnUntraced(function* ({ report }) {
    const runner = yield* Runner.make({ report });
    const evaluate = Effect.fnUntraced(function* (resource, run) {
        const { runId } = run;
        const planned = yield* plan(links, run);
        const cells = new Map();
        const values = new Map();
        const read = new Map();
        let skip;
        let outcome = "succeeded";
        yield* report(Backend.Event.Planned({
            runId,
            executions: planned.map(({ cell, executionId }) => ({
                id: executionId,
                cellId: cell.id,
                codeFingerprint: cell.code_fingerprint,
            })),
        }));
        for (const { link, cell, executionId } of planned) {
            const dependsOn = Object.fromEntries(read);
            const complete = (ended) => report(Backend.Event.Completed({ executionId, outcome: ended, dependsOn }));
            if (link.binds !== undefined) {
                read.set(link.binds, null);
            }
            if (cell.config.disabled) {
                skip = { reason: "disabled", cause: cell.id };
            }
            if (skip !== undefined) {
                yield* complete(Graph.skipped(skip, cell.id, [...cells.keys()]));
                cells.set(cell.id, cell);
                continue;
            }
            cells.set(cell.id, cell);
            yield* report(Backend.Event.Started({ executionId }));
            const result = yield* Effect.suspend(() => link.run({
                runId,
                resource,
                cells: Object.fromEntries(cells),
                print: (stream, text) => report(Backend.Event.ConsoleAppended({
                    executionId,
                    content: { kind: "text", stream, text },
                })),
            }, values)).pipe(Effect.catchDefect((defect) => Effect.andThen(Effect.logError("mori.steps.step_died", Cause.die(defect)), Effect.fail(defect instanceof Error ? defect : new Error(String(defect))))), Effect.result);
            if (result._tag === "Failure") {
                yield* complete(failed(result.failure));
                skip = { reason: "upstream-failed", cause: cell.id };
                outcome = "failed";
                continue;
            }
            const { value, preview, media } = result.success;
            if (media !== null) {
                yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
            }
            if (link.binds !== undefined) {
                values.set(link.binds, value);
                read.set(link.binds, { execution_id: executionId, update: 0 });
                yield* report(Backend.Event.VariableBound({ executionId, name: link.binds, preview }));
            }
            yield* complete({ kind: "succeeded" });
        }
        return outcome;
    });
    /** Runs cells with what the current runtime holds. */
    let work;
    return {
        prepare: () => acquire.pipe(Effect.mapError(({ message }) => new Backend.BackendError({ message })), 
        // A caller who starts a runtime waits for a failure, and an interruption that
        // nobody asked for is none.
        Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
            ? Effect.fail(new Backend.BackendError({
                message: "Acquiring what the steps use was interrupted",
            }))
            : Effect.failCause(cause)), 
        // Removing a notebook closes the runtime's scope while the run still works.
        Effect.tap(() => Effect.addFinalizer(() => runner.halt))),
        start: (runtimeId, resource) => Effect.suspend(() => {
            work = (run) => evaluate(resource, run);
            return report(Backend.Event.Running({ runtimeId }));
        }),
        stop: (runtimeId) => Effect.andThen(runner.halt, report(Backend.Event.Stopped({ runtimeId }))),
        runCells: (run) => runner.accept(run.runId, () => work?.(run) ?? Effect.die(new Error("No runtime has started"))),
        cancel: (runId) => Effect.suspend(() => runner.active()?.runId === runId ? runner.halt : Effect.void),
        interrupt: runner.halt,
        forget: () => Effect.void,
    };
});
const chain = (acquire, links) => ({
    step: (cellId, step) => {
        if (links.some((link) => link.cellId === cellId)) {
            throw new Error(`Two steps evaluate cell ${cellId}`);
        }
        if (step.binds !== undefined && links.some(({ binds }) => binds === step.binds)) {
            throw new Error(`Two steps bind ${step.binds}`);
        }
        return chain(acquire, [
            ...links,
            {
                cellId,
                binds: step.binds,
                run: (context, values) => Effect.map(
                // SAFETY: a run evaluates the links in order and adds each value under its
                // step's name, so the map holds what the types of the links before this one
                // say.
                // @ts-expect-error The list of links erases those types.
                step.run({ ...context, values: Object.fromEntries(values) }), (value) => ({
                    value,
                    preview: step.preview?.(value) ?? null,
                    media: step.media?.(value) ?? null,
                })),
            },
        ]);
    },
    backend: backend(acquire, links),
});
/**
 * Begins a chain whose steps share what `acquire` makes.
 *
 * Each runtime acquires it anew before it starts and releases it when it ends, after the
 * run at work has ended. A stop interrupts an `acquire` that is still going on, and a
 * failure ends the runtime `failed` with the error's message. Pass `Effect.void` when the
 * steps need nothing.
 */
export const make = (acquire) => chain(acquire, []);
