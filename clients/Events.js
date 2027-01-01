/**
 * The notebook stream's events as a client reads them.
 *
 * The host protocol lets later versions add kinds of run origin and execution outcome.
 * {@link NotebookStreamEvent} reads such a kind as an {@link UnknownKind} that keeps its
 * name, so a client goes on working with a newer host and can show what the host said.
 * A kind this version does know must still have its declared shape.
 *
 * @module
 */
import { clientEvents } from "../protocol/Contract.js";
import { Schemas } from "../protocol/Schemas.js";
import { Schema, SchemaTransformation } from "effect";
/** A member that a newer host added to one of the protocol's open tags. */
export const UnknownKind = Schema.Struct({
    kind: Schema.Literal("unknown"),
    /** The kind as the host names it, such as `schedule`. */
    name: Schema.String,
});
/** The kind of a run origin or an execution outcome as its host names it, to show people. */
export const kindOf = (member) => "name" in member && member.kind === "unknown" ? member.name : member.kind;
/** Reads any member whose `kind` is none of `known` as an {@link UnknownKind}. */
const unknownBeside = (known) => Schema.Struct({
    kind: Schema.String.check(Schema.makeFilter((kind) => !known.includes(kind))),
}).pipe(Schema.decodeTo(UnknownKind, SchemaTransformation.transform({
    decode: ({ kind }) => ({ kind: "unknown", name: kind }),
    encode: ({ name }) => ({ kind: name }),
})));
const kindsOf = (members) => members.map((member) => member.fields.kind.literal);
const Origin = Schema.Union([
    ...Schemas.RunOrigin.members,
    unknownBeside(kindsOf(Schemas.RunOrigin.members)),
]);
const Outcome = Schema.Union([
    ...Schemas.ExecutionOutcome.members,
    unknownBeside(kindsOf(Schemas.ExecutionOutcome.members)),
]);
const OpenRun = Schema.Struct({ ...Schemas.Run.fields, origin: Origin });
const [Queued, Running, Completed] = Schemas.ExecutionState.members;
const OpenExecution = Schema.Struct({
    ...Schemas.Execution.fields,
    state: Schema.Union([
        Queued,
        Running,
        Schema.Struct({ ...Completed.fields, outcome: Outcome }),
    ]),
});
const live = {
    request_id: Schema.optionalKey(Schema.String),
    time: Schema.optionalKey(Schemas.Timestamp),
};
const RunEvent = Schema.Struct({
    event: Schema.Literal("run"),
    id: Schema.optionalKey(Schema.String),
    data: Schema.Struct({ ...live, run: OpenRun }),
});
const ExecutionEvent = Schema.Struct({
    event: Schema.Literal("execution"),
    id: Schema.optionalKey(Schema.String),
    data: Schema.Struct({ ...live, execution: OpenExecution }),
});
/** Reads one decoded frame of a notebook stream. */
export const NotebookStreamEvent = Schema.Union([
    RunEvent,
    ExecutionEvent,
    clientEvents.NotebookStreamEvent,
]);
