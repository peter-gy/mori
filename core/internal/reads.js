/**
 * Reads of the results a notebook retains, each at the revision its client names.
 *
 * A result may be replaced while its backend answers, so a read checks the revision
 * before it asks the backend and again once it has the answer. A reply therefore never
 * describes a result other than the one the client named.
 *
 * @module
 */
import * as Relations from "../../protocol/extensions/relations.js";
import * as Values from "../../protocol/extensions/values.js";
import { Effect, Result, Schema } from "effect";
import { Problems } from "../Protocol.js";
import * as Value from "../Value.js";
/** Whether a backend answered with bytes that hold whatever the name is bound to now. */
const isSnapshot = (answer) => answer !== null && "mode" in answer && answer.mode === "snapshot";
const isQuery = Schema.is(Relations.Query);
const isSelection = Schema.is(Relations.ExportSelection);
const internal = (fault) => new Problems.InternalProblem({ detail: fault.message });
/** Makes the reads of one notebook. */
export function make({ engine, executions, live, settled }) {
    const relation = Effect.fnUntraced(function* (executionId, revision, read) {
        const missing = new Problems.NotFoundProblem({
            detail: `Execution ${executionId} has no retained table`,
        });
        const current = settled(Effect.gen(function* () {
            const retained = executions.relation(executionId);
            if (retained === null) {
                return yield* missing;
            }
            if (retained.revision !== revision) {
                return yield* new Relations.StaleRelationProblem({
                    revision: retained.revision,
                });
            }
            return retained;
        }));
        const result = yield* Effect.result(read(yield* current));
        yield* current;
        if (Result.isFailure(result)) {
            return yield* Effect.fail(result.failure);
        }
        if (result.success === null) {
            return yield* missing;
        }
        return result.success;
    });
    return {
        relation,
        queryRelation: (executionId, revision, query) => {
            const read = engine.queryRelation;
            if (!read) {
                return Effect.fail(new Problems.UnsupportedOperationProblem({
                    detail: "This engine cannot query retained tables",
                }));
            }
            return relation(executionId, revision, (retained) => isQuery(query) && Relations.admits(retained.columns.length, query)
                ? read(executionId, revision, query).pipe(Effect.mapError(internal))
                : Effect.fail(new Problems.InvalidRequestProblem({
                    detail: "Expected a bounded table query with valid column ordinals",
                })));
        },
        exportRelation: (executionId, revision, format, selection, destination) => relation(executionId, revision, (retained) => {
            const write = engine.exportRelation;
            if (write === undefined || retained.export?.includes(format) !== true) {
                return Effect.fail(new Problems.UnsupportedOperationProblem({
                    detail: `This table cannot be exported as ${format}`,
                }));
            }
            if (!isSelection(selection) ||
                !Relations.admits(retained.columns.length, selection)) {
                return Effect.fail(new Problems.InvalidRequestProblem({
                    detail: "Expected an export selection with valid column ordinals",
                }));
            }
            return write(executionId, revision, format, selection, destination).pipe(Effect.map((written) => (written ? true : null)), Effect.catchTag("@mori/core/Fault", (fault) => Effect.fail(internal(fault))));
        }).pipe(Effect.asVoid),
        readOutput: (id, revision) => Effect.suspend(() => {
            const text = executions.outputText(id, revision);
            return text === undefined
                ? Effect.fail(new Problems.NotFoundProblem({
                    detail: "The output is no longer retained.",
                }))
                : Effect.succeed(text);
        }),
        readValue: Effect.fnUntraced(function* (name, revision, accept) {
            const read = engine.readValue;
            if (!read) {
                return yield* new Problems.UnsupportedOperationProblem({
                    detail: "This engine cannot read values",
                });
            }
            const check = settled(Effect.gen(function* () {
                if (!live()) {
                    return false;
                }
                const variable = executions.variable(name);
                if (variable?.revision.execution_id !== revision.execution_id ||
                    variable.revision.update !== revision.update) {
                    return yield* new Values.StaleRevisionProblem({
                        variable: variable ?? null,
                    });
                }
                return true;
            }));
            const before = yield* check;
            const result = yield* Effect.result(read(name, revision, accept));
            const after = yield* check;
            if (!(before && after) &&
                !(Result.isSuccess(result) && isSnapshot(result.success))) {
                return yield* new Problems.NoRuntimeProblem({
                    detail: "The document has no live runtime or held capture of this revision",
                });
            }
            if (Result.isFailure(result) || result.success === null) {
                return yield* new Values.NotAcceptableProblem({
                    encodings: [],
                    detail: Result.isFailure(result)
                        ? result.failure.message
                        : "The engine holds no capture of this binding",
                });
            }
            if ("refused" in result.success) {
                return yield* new Values.NotAcceptableProblem({
                    encodings: [],
                    detail: result.success.refused,
                });
            }
            if (!("chunks" in result.success) ||
                !Value.accepts(accept, result.success.encoding)) {
                return yield* new Values.NotAcceptableProblem({
                    encodings: [result.success.encoding],
                });
            }
            return result.success;
        }),
    };
}
