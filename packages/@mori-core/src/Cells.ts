/**
 * Engines whose documents are files of marked cells and whose cells share one
 * namespace per runtime, as JavaScript, Lua, and R do.
 *
 * {@link implement} turns what is particular to a language into an engine's
 * {@link Engine.Implementation}: how one cell reads ({@link Spec.parse}), how a
 * runtime evaluates it ({@link Spec.launch}), and how a composite host writes its
 * import and export cells ({@link Spec.forms}). The implementation stores documents
 * with `@mori/core/CellFile` under the engine's comment syntax, serves them with
 * `@mori/core/FileHost`, and analyzes them with `@mori/core/Graph`.
 *
 * Every run a backend accepted ends with one `RunDone`, also when it is cancelled before
 * it begins or its work dies, as `@mori/core/Runner` promises.
 *
 * A run evaluates the requested cells, the cells that read from them when the document
 * runs dependents automatically, and every ancestor whose result is not current or
 * that reads from a cell the run evaluates, in dependency order. Planning a run retires
 * the previous executions of its cells, so their names leave the namespace then, and a
 * cell the run does not reach has no current result. A cell whose own diagnostic
 * blocks it fails, a cell whose parent failed or was skipped is skipped as
 * `upstream-failed`, and a disabled cell and the cells below it as `disabled`. When
 * dependents run automatically, a skipped cell also runs again with a cell that defines a
 * name it read when it was skipped, though its code may be read differently by now.
 *
 * A result is current while its code is unchanged, every name it refers to holds the
 * revision it read, including names that were unbound, and it refers to the same
 * names. Scratch code changes a variable when the {@link Session} reports that the
 * contents of a value it read by name differ afterwards, which advances the variable's
 * revision and outdates the results that read it.
 *
 * A runtime declares the live values its document holds as it starts, as bindings that
 * clients change. One leaves once its cell was deleted, or once a run evaluates its name
 * from code that declares no live value, and a commit to it then finds none. A live
 * value the document gains later binds its source value and becomes a binding when the
 * runtime restarts, as an edit to a declaration does.
 *
 * @example
 * ```ts
 * import * as Cells from "@mori/core/Cells";
 * import type * as Engine from "@mori/core/Engine";
 *
 * export const engine: Engine.Engine = {
 *   kind: "sums",
 *   name: "Sums",
 *   description: "Documents of named sums",
 *   language: "plaintext",
 *   logos: [],
 *   extensions: ["sums"],
 *   guides: { host: { title: "Sums", body: "Each cell binds a name to a sum." }, cells: "..." },
 *   load: async () => implementation,
 * };
 *
 * const implementation = Cells.implement(engine, { comment: "#", parse, launch, forms });
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import type * as Rows from "@mori/relations";
import type * as Results from "@mori/protocol/Results";
import type * as Syntax from "@mori/protocol/Syntax";
import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import type * as Backend from "./Backend.ts";
import * as CellFile from "./CellFile.ts";
import type * as Console from "./Console.ts";
import * as Engine from "./Engine.ts";
import * as FileHost from "./FileHost.ts";
import * as Graph from "./Graph.ts";
import * as Host from "./Host.ts";
import * as Memo from "./Memo.ts";
import * as Protocol from "./Protocol.ts";
import * as Runtime from "./internal/cells.ts";
import type * as Search from "./Search.ts";
import type * as Transfer from "./Transfer.ts";
import type { ReadResult } from "./Value.ts";

/** What one cell declares and reads on its own, as an engine's parser reads it. */
export interface Cell extends Graph.Cell {
  /**
   * Names the code assigns without declaring them, which scratch code reads from the
   * namespace before it binds them again.
   */
  readonly assigned?: ReadonlyArray<string> | undefined;
}

/** A namespace value as a runtime reports it. */
export interface Variable {
  readonly name: string;
  readonly type: string;
  readonly preview: string;
}

/** How one execution ended. */
export type Result =
  | {
      readonly status: "succeeded";
      /** The execution's output, or null when it shows nothing. */
      readonly output: Protocol.Media | null;
      /** What the output shows as data, for an engine with {@link Spec.solve}. */
      readonly parts?: ReadonlyArray<Results.Part> | undefined;
      /** The rows of a table the output shows, which clients query. */
      readonly rows?: Rows.Snapshot | undefined;
      /** The names the execution bound, among the ones it was asked to bind. */
      readonly variables: ReadonlyArray<Variable>;
      /** The JSON an export serialized. */
      readonly json?: string | undefined;
      /** The Arrow IPC stream an export serialized a table to. */
      readonly arrow?: ReadonlyArray<Uint8Array> | undefined;
    }
  | {
      readonly status: "failed";
      /** The error's class, such as `TypeError`, or null when it has none. */
      readonly name: string | null;
      readonly message: string;
      readonly traceback: string;
      /** Where in the cell's code the error came from, when the engine knows. */
      readonly range: Graph.Range | null;
    }
  | { readonly status: "cancelled" };

/** How an execution ended, and the values it read by name whose contents it changed. */
export interface Done {
  readonly result: Result;
  readonly updated: ReadonlyArray<Variable>;
}

/** A cell of a document with its reading. */
export interface Part<C extends Cell> {
  readonly id: string;
  readonly code: string;
  readonly cell: C;
}

/** One execution of a cell's code, or of scratch code. */
export interface Execution<C extends Cell> {
  readonly executionId: Protocol.ExecutionId;
  /** The cell, or null for scratch code. */
  readonly id: string | null;
  /**
   * The run the execution belongs to, which {@link Session.cancel} names. The engine
   * stops the execution at the next {@link Session.interrupt} after the call.
   */
  readonly token: number;
  readonly code: string;
  /** The code as the engine's parser read it. */
  readonly cell: C;
  /** The cell's name, or its id for an anonymous cell, or `scratch`. */
  readonly label: string;
  /** Namespace names the code reads, whose values the engine passes it. */
  readonly inputs: ReadonlyArray<string>;
  /** Names to bind to the values the code leaves, when it succeeds. */
  readonly outputs: ReadonlyArray<string>;
  /** Names whose values to compare before and after, to report the ones the code changed. */
  readonly track: ReadonlyArray<string>;
  /** The JSON of the live values the code declares, by name. */
  readonly live: ReadonlyMap<string, string>;
}

/**
 * Binds `name`, which the import or live value `cell` declares, to a fresh value
 * decoded from the JSON `text`, which the runtime resolved from its spool or its live
 * bindings.
 */
export interface Load<C extends Cell> {
  readonly executionId: Protocol.ExecutionId;
  readonly token: number;
  readonly name: string;
  readonly cell: C;
  readonly text: string;
}

/**
 * Serializes the value bound to `name` under the transfer contract, as JSON, or as
 * Arrow for a table. The text arrives as the result's `json` or `arrow`, or the
 * execution fails with the refusal. The writer stops once the text passes `limit`
 * bytes.
 */
export interface Export {
  readonly executionId: Protocol.ExecutionId;
  readonly token: number;
  readonly name: string;
  readonly limit: number;
}

/**
 * Runs cells so that nothing is left of them until they are kept.
 *
 * The runtime calls nothing else of the session between the start of a trial and its
 * `keep` or `undo`, apart from {@link Session.refine}, {@link Session.interrupt} and
 * {@link Session.cancel}.
 */
export interface Trials<C extends Cell> {
  /**
   * Evaluates an execution of a cell of `document`, which nothing else has seen yet. A
   * trial that does not succeed has taken itself back by the time it answers.
   */
  readonly run: (
    execution: Execution<C>,
    document: ReadonlyArray<Part<C>>,
    cells: ReadonlyArray<string>,
  ) => Effect.Effect<Done>;
  /**
   * Keeps what the last trial did, as if a run of `cells` had just evaluated its cell in
   * `document`. Answers false and takes the trial back when that would do anything else.
   */
  readonly keep: (
    document: ReadonlyArray<Part<C>>,
    cells: ReadonlyArray<string>,
  ) => Effect.Effect<boolean>;
  /** Takes back the last trial, unless it was kept. */
  readonly undo: Effect.Effect<void>;
}

/** What a {@link Spec.solve} is asked, whose place only the engine reads. */
export interface Question {
  readonly executionId: Protocol.ExecutionId;
  readonly token: number;
  /** The cells between the input and the result, in order. The last one shows it. */
  readonly cells: ReadonlyArray<{
    readonly id: string;
    /** The JSON of the live values the cell declares, by name. */
    readonly live: ReadonlyMap<string, string>;
  }>;
  /** The number among the ones the last cell shows, or null for the first. */
  readonly place: Results.Place | null;
  readonly target: number;
  /** How far from the target a result may lie, or null for what the result shows. */
  readonly within: number | null;
  /** How long the search may take, in milliseconds. */
  readonly patience: number;
  readonly input: Search.Range & { readonly name: string; readonly value: number };
}

/** The value of an input that gives a wanted result, or why there is none. */
export type Solved =
  /** The answer, with the text that the cell shows for it. */
  | (Extract<Search.Answer, Search.Point> & { readonly text: string })
  | Extract<Search.Answer, { kind: "unrelated" }>
  | {
      readonly kind: "refused";
      readonly reason: Results.Reason;
      /** What the program said. */
      readonly detail?: string;
    };

/**
 * One runtime's evaluator, which holds the runtime's namespace.
 *
 * The runtime sends it one execution at a time.
 */
export interface Session<C extends Cell> {
  /** The engine version clients show as `marimo_version`, or undefined. */
  readonly version?: string | undefined;
  /**
   * Reads all cells of a document together, as {@link Spec.refine} does, with what only
   * the runtime knows.
   */
  readonly refine?:
    | ((document: ReadonlyArray<Part<C>>) => Effect.Effect<ReadonlyMap<string, C>>)
    | undefined;
  /**
   * Hears which cells of `document` a run is about to evaluate, in order, before the
   * first of them. An engine that compiles cells together does it once here.
   */
  readonly plan?:
    | ((
        document: ReadonlyArray<Part<C>>,
        cells: ReadonlyArray<string>,
      ) => Effect.Effect<void>)
    | undefined;
  /** Evaluates an execution. Answers `cancelled` when the engine stopped it. */
  readonly run: (execution: Execution<C>) => Effect.Effect<Done>;
  readonly load: (load: Load<C>) => Effect.Effect<Done>;
  readonly export: (request: Export) => Effect.Effect<Done>;
  /**
   * Replaces the value of the live binding `name`, which `cell` declares, with the JSON
   * `text`, as a client committed it, and advances its update.
   */
  readonly assign: (name: string, text: string, cell: C) => Effect.Effect<void>;
  /** Removes names from the namespace. */
  readonly forget: (names: ReadonlyArray<string>) => Effect.Effect<void>;
  /**
   * Samples the value of `name` while it holds `revision`, or answers null when it
   * holds another.
   */
  readonly read: (
    name: string,
    revision: Protocol.Revision,
    accept: string | undefined,
  ) => Effect.Effect<ReadResult | null, Backend.BackendError>;
  /**
   * Stops every execution started so far. Executions that start later are unaffected.
   * Undefined for an engine whose executions end on their own at once.
   */
  readonly interrupt?: Effect.Effect<void> | undefined;
  /** Stops the executions of the run `token` names. */
  readonly cancel?: ((token: number) => Effect.Effect<void>) | undefined;
}

/**
 * What a runtime's session receives as it launches. The functions report what happens
 * outside an execution, from any of the engine's own callbacks.
 */
export interface Launch<C extends Cell> {
  /** The document's cells as the runtime starts, by cell id. */
  readonly cells: ReadonlyMap<string, C>;
  /**
   * Appends one console entry to an execution. Join the writes of a loop that prints
   * into entries with `@mori/core/Console`, and send what is pending before the
   * execution's result.
   */
  readonly console: Console.Report;
  /**
   * The engine lost the namespace while it can go on, as when it ended a worker that
   * ignored an interrupt. The runtime is replaced by a fresh one.
   */
  readonly reset: (reason: string) => void;
  /** The engine stopped without being asked to. */
  readonly exit: (reason: string) => void;
}

/**
 * What a language particular to an engine brings to {@link implement}.
 *
 * {@link Spec.trials} and {@link Spec.solve} are abilities. Clients see an ability once
 * the spec supplies its function, so no engine offers one that it lacks.
 */
export interface Spec<C extends Cell, S extends Session<C> = Session<C>> {
  /** The line comment that starts the cell markers of a document file, such as `//`. */
  readonly comment: string;
  /** Reads one cell's code. It must depend on the code alone. */
  readonly parse: (code: string) => C;
  /**
   * Reads all cells of a document together and answers better readings by cell id, for a
   * language whose cells only make sense together, such as one with types. A cell it
   * leaves out keeps the reading {@link Spec.parse} gave. A runtime that has a
   * {@link Session.refine} of its own is asked instead.
   */
  readonly refine?:
    | ((document: ReadonlyArray<Part<C>>) => Effect.Effect<ReadonlyMap<string, C>>)
    | undefined;
  /**
   * Describes one cell's code for clients. Defaults to the engine's language with no
   * parameters.
   */
  readonly describe?: ((code: string) => Syntax.Description) | undefined;
  /**
   * Whether the language provides `name`, so a cell reading it refers to no other cell.
   * Defaults to none.
   */
  readonly provided?: ((name: string) => boolean) | undefined;
  /** Whether `name` stays private to its cell. Defaults to names that start with `_`. */
  readonly isPrivate?: ((name: string) => boolean) | undefined;
  /** Starts the evaluator of one runtime, which closing the scope stops. */
  readonly launch: (
    context: Launch<C>,
  ) => Effect.Effect<S, Backend.BackendError, Scope.Scope>;
  /**
   * How a session tries a cell, for an engine whose runs can be taken back: each is quick,
   * can be stopped at any moment, and touches nothing but the values of the document. With
   * it, every cell's syntax says `reversible`, and clients may run a cell while its code is
   * typed, since code that turns out wrong leaves nothing behind.
   */
  readonly trials?: ((session: S) => Trials<C>) | undefined;
  /**
   * Finds the value of an input that makes a cell show a number, by running the cells
   * between the two many times where nobody sees it. It leaves nothing of those runs, and
   * answers null when it was stopped. With it, notebooks offer `mori.result.solve`.
   */
  readonly solve?:
    | ((session: S, question: Question) => Effect.Effect<Solved | null>)
    | undefined;
  /**
   * How a composite host writes the engine's import and export cells, which
   * {@link Spec.parse} reads back as the cell's `form`.
   */
  readonly forms: Pick<Engine.Forms, "accepts" | "load" | "export">;
  /**
   * How diagnostics spell the import and export forms. Defaults to
   * `mori.load and mori.export`.
   */
  readonly transfer?: string | undefined;
  /** The directory of example documents, which `mori examples` copies. */
  readonly examples?: URL | undefined;
  readonly requires?: Engine.Requirement | undefined;
}

/** The operations an engine built by {@link implement} offers, from what `spec` can do. */
const operationsOf = <C extends Cell, S extends Session<C>>(spec: Spec<C, S>) => {
  const absent = new Set<string>([
    "notebook.open",
    "input.reply",
    ...(spec.trials === undefined ? ["mori.cell.try"] : []),
    ...(spec.solve === undefined ? ["mori.result.solve"] : []),
  ]);

  return Host.operations.filter((operation) => !absent.has(operation));
};

/** The range of a one-based line of `code`, from its first non-blank character. */
export function lineRange(code: string, line: number | null): Graph.Range | null {
  const text = line === null ? undefined : code.split("\n")[line - 1];

  if (line === null || text === undefined) {
    return null;
  }

  return {
    start: { line: line - 1, character: text.length - text.trimStart().length },
    end: { line: line - 1, character: text.length },
  };
}

/** How one document's backend runs, as its host decides. */
export interface Run {
  /** Whether running a cell runs the cells that read from it. */
  readonly onCellChange: "autorun" | "lazy";
  /** Where import and export cells reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
  /** Writes a revision to the document's file. */
  readonly save?: Backend.Backend["save"];
}

/** What an engine's documents share: how a cell reads, which its code alone decides. */
const settle = <C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Spec<C, S>,
) => ({
  parse: Memo.byText(spec.parse),
  fingerprint: (code: string) =>
    engine.kind + "-v1:" + NodeCrypto.createHash("sha256").update(code).digest("hex"),
  describe: (code: string): Syntax.Description => ({
    ...(spec.describe?.(code) ?? {
      language: engine.language,
      parameters: [],
      sql: null,
      manual: false,
    }),
    ...(spec.trials !== undefined && { reversible: true }),
  }),
});

/** Builds the backend of one document of `engine`, as {@link implement}'s host does. */
export function backend<C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Spec<C, S>,
  run: Run,
): Backend.Make {
  return backendOf(engine, spec, settle(engine, spec), run);
}

function backendOf<C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Spec<C, S>,
  { parse, fingerprint, describe }: ReturnType<typeof settle<C, S>>,
  run: Run,
): Backend.Make {
  return Runtime.make({
    kind: engine.kind,
    syntax: { language: engine.language, describe },
    parse,
    graph: {
      source: engine.kind,
      transfer: spec.transfer ?? "mori.load and mori.export",
      provided: spec.provided ?? (() => false),
      isPrivate: spec.isPrivate ?? ((name: string) => name.startsWith("_")),
    },
    refine: spec.refine,
    launch: spec.launch,
    fingerprint,
    trials: spec.trials,
    solve: spec.solve,
    onCellChange: run.onCellChange,
    spool: run.spool,
    save: run.save,
  });
}

/** Builds the implementation of `engine` from what is particular to its language. */
export function implement<C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Spec<C, S>,
): Engine.Implementation {
  const settled = settle(engine, spec);
  const { parse, fingerprint, describe } = settled;
  const format = CellFile.make(spec.comment);
  /** A cell's reading, or undefined for one that does not parse, which its analysis reports. */
  const readingOf = (code: string) => {
    try {
      return parse(code);
    } catch {
      return undefined;
    }
  };

  const make = Effect.fnUntraced(function* (options: Engine.Options) {
    const guide = Engine.hostGuide(engine);
    const host = yield* Host.make({
      operations: operationsOf(spec),
      guides: guide ? [guide] : [],
    });
    const root = yield* Effect.tryPromise({
      try: () => NodeFs.realpath(options.root),
      catch: (cause) =>
        new Protocol.Problems.InternalProblem({ detail: String(cause) }),
    });

    yield* FileHost.serve({
      host,
      project: engine.kind,
      root,
      formats: [format],
      cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
      fingerprint,
      backend: (context, save) =>
        backendOf(engine, spec, settled, {
          onCellChange: options.onCellChange ?? "autorun",
          spool: options.spool,
          save,
        })(context),
    });

    return host;
  });

  return {
    host: (options) => Layer.effect(Host.Service, make(options)),
    describe,
    forms: {
      ...spec.forms,
      isForm: (code) => {
        const kind = readingOf(code)?.form?.kind;

        return kind === "load" || kind === "export";
      },
      declares: (code) => {
        const reading = readingOf(code);

        return reading === undefined ? [] : Graph.livesOf(reading);
      },
    },
    solves: spec.solve !== undefined,
    examples: spec.examples && FileHost.copy(spec.examples),
    requires: spec.requires,
  };
}
