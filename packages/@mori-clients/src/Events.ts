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
import { clientEvents } from "@mori/protocol";
import { Schemas } from "@mori/protocol/Schemas";
import type { ExecutionOutput, RunOutput } from "@mori/protocol/Schemas";
import { Schema, SchemaTransformation } from "effect";

/** A member that a newer host added to one of the protocol's open tags. */
export const UnknownKind = Schema.Struct({
  kind: Schema.Literal("unknown"),
  /** The kind as the host names it, such as `schedule`. */
  name: Schema.String,
});
export type UnknownKind = typeof UnknownKind.Type;

/** The kind of a run origin or an execution outcome as its host names it, to show people. */
export const kindOf = (member: { readonly kind: string } | UnknownKind): string =>
  "name" in member && member.kind === "unknown" ? member.name : member.kind;

/** Reads any member whose `kind` is none of `known` as an {@link UnknownKind}. */
const unknownBeside = (known: ReadonlyArray<string>) =>
  Schema.Struct({
    kind: Schema.String.check(Schema.makeFilter((kind) => !known.includes(kind))),
  }).pipe(
    Schema.decodeTo(
      UnknownKind,
      SchemaTransformation.transform({
        decode: ({ kind }) => ({ kind: "unknown" as const, name: kind }),
        encode: ({ name }) => ({ kind: name }),
      }),
    ),
  );

const kindsOf = (
  members: ReadonlyArray<{
    readonly fields: { readonly kind: { readonly literal: string } };
  }>,
) => members.map((member) => member.fields.kind.literal);

const Origin = Schema.Union([
  ...Schemas.RunOrigin.members,
  unknownBeside(kindsOf(Schemas.RunOrigin.members)),
]);

const Outcome = Schema.Union([
  ...Schemas.ExecutionOutcome.members,
  unknownBeside(kindsOf(Schemas.ExecutionOutcome.members)),
]);

const OpenRun = Schema.Struct({ ...Schemas.Run.fields, origin: Origin });

/** A run, whose origin may be of a kind this version does not know. */
export interface Run extends Omit<RunOutput, "origin"> {
  readonly origin: RunOutput["origin"] | UnknownKind;
}

const [Queued, Running, Completed] = Schemas.ExecutionState.members;
const OpenExecution = Schema.Struct({
  ...Schemas.Execution.fields,
  state: Schema.Union([
    Queued,
    Running,
    Schema.Struct({ ...Completed.fields, outcome: Outcome }),
  ]),
});

type ExecutionState = ExecutionOutput["state"];
type CompletedState = Extract<ExecutionState, { readonly status: "completed" }>;

/** An execution, whose outcome may be of a kind this version does not know. */
export interface Execution extends Omit<ExecutionOutput, "state"> {
  readonly state:
    | Exclude<ExecutionState, CompletedState>
    | (Omit<CompletedState, "outcome"> & {
        readonly outcome: CompletedState["outcome"] | UnknownKind;
      });
}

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

type Declared = typeof clientEvents.NotebookStreamEvent.Type;

/** Any event of a notebook stream that this version knows by name. */
export type NotebookStreamEvent =
  | Exclude<Declared, { readonly event: "run" | "execution" }>
  | typeof RunEvent.Type
  | typeof ExecutionEvent.Type;

/** Reads one decoded frame of a notebook stream. */
export const NotebookStreamEvent = Schema.Union([
  RunEvent,
  ExecutionEvent,
  clientEvents.NotebookStreamEvent,
]);
