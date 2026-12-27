/**
 * Engines whose documents are files and whose cells share one namespace per runtime, as
 * JavaScript, Malloy, and Hurl do.
 *
 * {@link implement} turns what is particular to a language into an engine's
 * {@link Engine.Implementation}: how one cell reads ({@link Spec.parse}), how a
 * runtime evaluates it ({@link Opened.launch}), and how a composite host writes its
 * import and export cells ({@link Spec.forms}). The implementation serves the files that
 * {@link Spec.formats} describes with `@mori/core/FileHost`, and analyzes them with
 * `@mori/core/Graph`.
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
 * `upstream-failed`, and a disabled cell and the cells below it as `disabled`. A manual
 * cell, whose reading says why it is {@link Graph.Cell.manual}, runs only when a run names
 * it, and `@mori/core/Graph` says what becomes of the cells that read from it. When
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
 * const formats = [CellFile.make("#")] as const;
 * const implementation = Cells.implement(engine, { formats, parse, launch, forms });
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import type * as Relations from "@mori/protocol/Relations";
import type * as Results from "@mori/protocol/Results";
import type * as Syntax from "@mori/protocol/Syntax";
import { Effect, Layer } from "effect";
import type { Scope } from "effect";
import type * as Backend from "./Backend.ts";
import type * as Console from "./Console.ts";
import * as Engine from "./Engine.ts";
import * as FileHost from "./FileHost.ts";
import * as Graph from "./Graph.ts";
import * as Host from "./Host.ts";
import * as Memo from "./Memo.ts";
import * as Protocol from "./Protocol.ts";
import type * as Retained from "./Retained.ts";
import * as Runtime from "./internal/cells.ts";
import type * as Search from "./Search.ts";
import type * as Transfer from "./Transfer.ts";
import type { ReadResult } from "./Value.ts";

/** What an engine tells clients about one cell's code. */
export type Description = Omit<Syntax.Description, "manual" | "reversible">;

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
      readonly rows?: Retained.Table | undefined;
      /** The names the execution bound, among the ones it was asked to bind. */
      readonly variables: ReadonlyArray<Variable>;
      /** The JSON an export serialized. */
      readonly json?: string | undefined;
      /** The Arrow IPC stream an export serialized a table to. */
      readonly arrow?: ReadonlyArray<Uint8Array> | undefined;
    }
  | {
      readonly status: "failed";
      /**
       * What went wrong, for clients to tell failures apart, such as `timeout`. Defaults
       * to `exception`, and to `transfer` for an import or export.
       */
      readonly kind?: string | undefined;
      /** The error's class, such as `TypeError`, or null when it has none. */
      readonly name: string | null;
      readonly message: string;
      /** What the engine wrote about the error, or null when the message says it all. */
      readonly traceback: string | null;
      /** Where in the cell's code the error came from, when the engine knows. */
      readonly range: Graph.Range | null;
      /** What the execution shows though it failed, such as the response it refused. */
      readonly output?: Protocol.Media | null | undefined;
      readonly rows?: Retained.Table | undefined;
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

/** A cell of a document that a run plans. */
export interface Placed<C extends Cell> extends Part<C> {
  /** The cells it reads from. */
  readonly parents: ReadonlyArray<string>;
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

/** Binds `name`, which the import `cell` declares, to a table another engine made. */
export interface TableLoad<C extends Cell> extends Omit<Load<C>, "text"> {
  /** A query of its rows, in the dialect that {@link Session.tables} names. */
  readonly sql: string;
  readonly count: number;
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
   * first of them. An engine that compiles cells together does it once here. The cells
   * come as {@link Spec.parse} reads them, with the parents that the better readings gave.
   */
  readonly plan?:
    | ((
        document: ReadonlyArray<Placed<C>>,
        cells: ReadonlyArray<string>,
      ) => Effect.Effect<void>)
    | undefined;
  /** Evaluates an execution. Answers `cancelled` when the engine stopped it. */
  readonly run: (execution: Execution<C>) => Effect.Effect<Done>;
  readonly load: (load: Load<C>) => Effect.Effect<Done>;
  /**
   * Takes a table another engine made as SQL. Without it a table arrives through
   * {@link Session.load} as JSON records.
   */
  readonly tables?:
    | {
        readonly dialect: "duckdb" | "sqlite";
        readonly load: (load: TableLoad<C>) => Effect.Effect<Done>;
      }
    | undefined;
  readonly export: (request: Export) => Effect.Effect<Done>;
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
   *
   * Without it, the runtime interrupts the effect of the execution, which has let go of
   * everything it used once it ends. The scope of {@link Opened.launch} closes after that.
   */
  readonly interrupt?: Effect.Effect<void> | undefined;
  /** Stops the executions of the run `token` names. */
  readonly cancel?: ((token: number) => Effect.Effect<void>) | undefined;
}

/** A session of a language whose cells declare live values. */
export interface Live<C extends Cell> extends Session<C> {
  /**
   * Replaces the value of the live binding `name`, which `cell` declares, with the JSON
   * `text`, as a client committed it, and advances its update.
   */
  readonly assign: (name: string, text: string, cell: C) => Effect.Effect<void>;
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
  /** Appends a console entry that is more than text, such as HTML. */
  readonly show: (executionId: string, media: Protocol.Media) => void;
  /**
   * The engine lost the namespace while it can go on, as when it ended a worker that
   * ignored an interrupt. The runtime is replaced by a fresh one.
   */
  readonly reset: (reason: string) => void;
  /** The engine stopped without being asked to. */
  readonly exit: (reason: string) => void;
}

/** Where a document and the files it names are. */
export interface Place {
  /** The real path of the directory of the project's files. */
  readonly root: string;
  /**
   * The document's path relative to `root`, or null for a document without one. It
   * changes when the document moves.
   */
  readonly path: () => string | null;
}

/** How the cells of one document are read together and run. */
export interface Opened<C extends Cell, S extends Session<C> = Session<C>> {
  /**
   * Reads all cells of a document together and answers better readings by cell id, for a
   * language whose cells only make sense together, such as one with types, or whose
   * parser takes its time. A cell it leaves out keeps the reading {@link Spec.parse}
   * gave. A runtime that has a {@link Session.refine} of its own is asked instead.
   *
   * Scratch code belongs to no document, so a session gets it as `parse` read it.
   */
  readonly refine?:
    | ((document: ReadonlyArray<Part<C>>) => Effect.Effect<ReadonlyMap<string, C>>)
    | undefined;
  /** Starts the evaluator of one runtime, which closing the scope stops. */
  readonly launch: (
    context: Launch<C>,
  ) => Effect.Effect<S, Backend.BackendError, Scope.Scope>;
  /**
   * Writes the selected rows of a {@link Retained.Kept} table as a Parquet file at
   * `destination`. With it, notebooks offer `mori.relation.export`.
   */
  readonly exportTable?:
    | ((
        relation: Relations.Descriptor,
        selection: Relations.ExportSelection,
        destination: string,
      ) => Effect.Effect<void, Backend.BackendError>)
    | undefined;
}

/**
 * What a language particular to an engine brings to {@link implement}.
 *
 * A spec has the functions of {@link Opened}, or `open`, which makes them for one
 * document. {@link Language.assign}, {@link Language.trials}, {@link Language.solve} and
 * {@link Opened.exportTable} are abilities. Clients see an ability once its function is
 * there, so no engine offers one that it lacks.
 */
export type Spec<C extends Cell, S extends Session<C> = Session<C>> = Language<C, S> &
  (
    | (Opened<C, S> & { readonly open?: undefined })
    | {
        /**
         * Opens one document, for an engine that has to know where the document is or
         * whose runtimes leave something behind for the next one. What it acquires lives
         * until the host lets go of the document.
         */
        readonly open: (
          place: Place,
        ) => Effect.Effect<Opened<C, S>, Backend.BackendError, Scope.Scope>;
      }
  );

/** What holds for every document of a language. */
export interface Language<C extends Cell, S extends Session<C> = Session<C>> {
  /**
   * The kinds of document file, such as `CellFile.make("//")` for files whose `// @cell`
   * lines mark the cells. A new document takes the first.
   */
  readonly formats: FileHost.Options["formats"];
  /** Reads one cell's code. It must depend on the code alone. */
  readonly parse: (code: string) => C;
  /**
   * Describes one cell's code for clients. Defaults to the engine's language with no
   * parameters. Whether the cell is manual follows from {@link Spec.parse}.
   */
  readonly describe?: ((code: string) => Description) | undefined;
  /**
   * Whether the language provides `name`, so a cell reading it refers to no other cell.
   * Defaults to none.
   */
  readonly provided?: ((name: string) => boolean) | undefined;
  /** Whether `name` stays private to its cell. Defaults to names that start with `_`. */
  readonly isPrivate?: ((name: string) => boolean) | undefined;
  /**
   * How a session takes a value that a client committed, for a language whose cells
   * declare live values. With it, notebooks offer `mori.binding.commit`.
   */
  readonly assign?: ((session: S) => Live<C>["assign"]) | undefined;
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
const operationsOf = <C extends Cell, S extends Session<C>>(spec: Language<C, S>) => {
  const absent = new Set<string>([
    "notebook.open",
    "input.reply",
    ...(spec.assign === undefined ? ["mori.binding.commit"] : []),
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
  /** Defaults to a document without a file, in the current directory. */
  readonly place?: Place | undefined;
  /** Where import and export cells reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
  /** Writes a revision to the document's file. */
  readonly save?: Backend.Backend["save"];
}

/** What an engine's documents share: how a cell reads, which its code alone decides. */
const settle = <C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Language<C, S>,
) => {
  const parse = Memo.byText(spec.parse);
  /** A cell's reading, or undefined for one that does not parse, which its analysis reports. */
  const readingOf = (code: string) => {
    try {
      return parse(code);
    } catch {
      return undefined;
    }
  };

  return {
    parse,
    readingOf,
    fingerprint: (code: string) =>
      engine.kind + "-v1:" + NodeCrypto.createHash("sha256").update(code).digest("hex"),
    describe: (code: string): Syntax.Description => ({
      ...(spec.describe?.(code) ?? {
        language: engine.language,
        parameters: [],
        sql: null,
      }),
      manual: (readingOf(code)?.manual ?? null) !== null,
      ...(spec.trials !== undefined && { reversible: true }),
    }),
  };
};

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
  const place = run.place ?? { root: process.cwd(), path: () => null };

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
    open: spec.open === undefined ? Effect.succeed(spec) : spec.open(place),
    fingerprint,
    assign: spec.assign,
    trials: spec.trials,
    solve: spec.solve,
    onCellChange: run.onCellChange,
    spool: run.spool,
    save: run.save,
  });
}

/** The real path of a directory the host was given. */
const real = (path: string) =>
  Effect.tryPromise({
    try: () => NodeFs.realpath(path),
    catch: (cause) => new Protocol.Problems.InternalProblem({ detail: String(cause) }),
  });

/** Builds the implementation of `engine` from what is particular to its language. */
export function implement<C extends Cell, S extends Session<C>>(
  engine: Engine.Engine,
  spec: Spec<C, S>,
): Engine.Implementation {
  const settled = settle(engine, spec);
  const { readingOf, fingerprint, describe } = settled;
  const operations = operationsOf(spec);

  const make = Effect.fnUntraced(function* (options: Engine.Options) {
    const guide = Engine.hostGuide(engine);
    const host = yield* Host.make({
      operations,
      guides: guide ? [guide] : [],
    });
    const root = yield* real(options.root);
    const files = yield* real(options.workspace ?? root);

    yield* FileHost.serve({
      host,
      project: engine.kind,
      root,
      formats: spec.formats,
      cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
      fingerprint,
      backend: (context, save) =>
        backendOf(engine, spec, settled, {
          onCellChange: options.onCellChange ?? "autorun",
          place: {
            root: files,
            path: () => host.record(context.notebookId)?.path ?? null,
          },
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
    operations,
    examples: spec.examples && FileHost.copy(spec.examples),
    requires: spec.requires,
  };
}
