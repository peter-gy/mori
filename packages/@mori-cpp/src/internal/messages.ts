/**
 * What the compiler's worker is asked and answers, and what a build holds.
 *
 * @module
 */
import * as Results from "@mori/protocol/Results";
import { Schema } from "effect";

/** One cell's code in a program. Its version changes with the code. */
export const Unit = Schema.Struct({
  /** The variables whose values come from the host. */
  given: Schema.Array(Schema.String),
  id: Schema.String,
  version: Schema.String,
  code: Schema.String,
});

export type Unit = typeof Unit.Type;

/** Compiles `units` in order, over the places that an earlier build gave out. */
export const Request = Schema.Struct({
  id: Schema.Number,
  units: Schema.Array(Unit),
  state: Schema.Uint8Array,
});

const Position = {
  /** The cell, or null for a finding that belongs to none. */
  file: Schema.NullOr(Schema.String),
  /** One-based, and 0 without a place. */
  line: Schema.Number,
  /** One-based, in bytes. */
  col: Schema.Number,
};

/** A finding, as `--diagnostics-format=json` writes it. */
export const Diagnostic = Schema.Struct({
  ...Position,
  severity: Schema.String,
  message: Schema.String,
  len: Schema.optionalKey(Schema.Number),
  help: Schema.optionalKey(Schema.String),
  notes: Schema.Array(Schema.Struct({ ...Position, message: Schema.String })),
});

export type Diagnostic = typeof Diagnostic.Type;

/** An address, a size, where its first bytes are in the image or -1 for zeros, and the owner. */
const Range = Schema.Tuple([
  Schema.Number,
  Schema.Number,
  Schema.Number,
  Schema.Number,
]);

/** What the compiler knows of a program. Cells go by their index in `cells`. */
export const Facts = Schema.Struct({
  /** The functions that run a cell and that destroy what it made. */
  cells: Schema.Array(
    Schema.Struct({ id: Schema.String, run: Schema.Number, drop: Schema.Number }),
  ),
  definitions: Schema.Array(
    Schema.Struct({
      cell: Schema.Number,
      name: Schema.String,
      kind: Schema.Literals([
        "variable",
        "function",
        "type",
        "template",
        "constant",
        "namespace",
      ]),
      line: Schema.Number,
      column: Schema.Number,
      /** A variable's type, and the function that writes its value. */
      type: Schema.optionalKey(Schema.String),
      read: Schema.optionalKey(Schema.Number),
      /** The function that takes its value from the host, when the cell gets it there. */
      write: Schema.optionalKey(Schema.Number),
    }),
  ),
  /** A cell, the cell whose name it uses, and the name. */
  uses: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.String])),
  /** A cell and another whose code it reaches through calls. */
  calls: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
  /** A cell, the cell whose variable it changes, the variable, and the function that does. */
  changes: Schema.Array(
    Schema.Tuple([Schema.Number, Schema.Number, Schema.String, Schema.String]),
  ),
  /** The memory this build uses for the first time. */
  fresh: Schema.Array(Range),
  /** The variables that running a cell starts over. */
  variables: Schema.Array(Range),
  /** The first address that no variable has, and the first of the heap. */
  end: Schema.Number,
  heap: Schema.Number,
});

export type Facts = typeof Facts.Type;

/** A program the compiler built. */
export const Build = Schema.Struct({
  kind: Schema.Literal("built"),
  module: Schema.Uint8Array,
  /** The bytes that {@link Facts} ranges start from. */
  image: Schema.Uint8Array,
  /** The places it gave out, for the next build. */
  state: Schema.Uint8Array,
  facts: Facts,
  diagnostics: Schema.Array(Diagnostic),
});

export type Build = typeof Build.Type;

/** A program the compiler refused, or why it stopped. */
export const Refusal = Schema.Struct({
  kind: Schema.Literal("refused"),
  diagnostics: Schema.Array(Diagnostic),
});

export type Refusal = typeof Refusal.Type;

export const Outcome = Schema.Union([Build, Refusal]);
export type Outcome = typeof Outcome.Type;

export const Reply = Schema.Struct({ id: Schema.Number, outcome: Outcome });

/** What a program's worker evaluates: a cell of the program it has or is handed. */
export const Task = Schema.Struct({
  cell: Schema.String,
  /** Cells whose values go first, though their own code did not change. */
  drop: Schema.Array(Schema.String),
  /** The live values the cell asks for: the label, the variable, and the JSON it holds. */
  lives: Schema.Array(Schema.Tuple([Schema.String, Schema.String, Schema.String])),
  /** The variable that gets the bytes the program comes with. */
  fill: Schema.NullOr(Schema.String),
});

/** A build that takes over from the last one, with the version of each cell's code. */
export const Program = Schema.Struct({
  /** Tells builds apart, so one that is handed over twice is taken over once. */
  serial: Schema.Number,
  build: Build,
  versions: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  /**
   * The builds before this one that a cancelled execution may have kept from the worker.
   * This build only brings what is new since the last of them.
   */
  missed: Schema.Array(Schema.Struct({ serial: Schema.Number, build: Build })),
  /** The value of the variable that {@link Task} fills. */
  incoming: Schema.optionalKey(Schema.Uint8Array),
});

/** Which value of an input makes a cell show a number. */
export const Question = Schema.Struct({
  /** The cells between the input and the result, in order. The last one shows it. */
  cells: Schema.Array(Schema.Struct({ cell: Schema.String, lives: Task.fields.lives })),
  /** The number that is meant, or null for the first one shown. */
  place: Schema.NullOr(Results.Place),
  target: Schema.Number,
  /** How far from the target will do, or null for what the result shows. */
  within: Schema.NullOr(Schema.Number),
  /** How long the search may take, in milliseconds. */
  patience: Schema.Number,
  input: Schema.Struct({
    name: Schema.String,
    value: Schema.Number,
    min: Schema.Number,
    max: Schema.Number,
    step: Schema.Number,
    continuous: Schema.Boolean,
  }),
});

export type Question = typeof Question.Type;

const answered = {
  input: Schema.Number,
  result: Schema.Number,
  text: Schema.String,
};
const shown = Schema.Literals(["proven", "tried", "rushed"]);

/** The answer to a {@link Question}. */
export const Solved = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("found"), ...answered }),
  Schema.Struct({
    kind: Schema.Literals(["closest", "most", "least"]),
    shown,
    ...answered,
  }),
  Schema.Struct({ kind: Schema.Literal("unrelated"), shown }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    reason: Results.Reason,
    detail: Schema.optionalKey(Schema.String),
  }),
]);
