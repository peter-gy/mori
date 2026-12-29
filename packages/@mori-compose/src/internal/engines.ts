/**
 * How a composite host reaches the engines its cells name.
 *
 * {@link embed} turns an engine's declaration into an {@link Engine} the coordinator
 * launches: a private host of the engine in the composite's process, whose documents
 * are files in the engine's own folder. The coordinator holds the host's service and
 * calls it directly, so every call answers with its result or a typed problem, and
 * follows each child document through the host's log. {@link python} runs a stock
 * `marimo edit` the composite owns and reaches it over loopback HTTP. Every engine
 * runs lazily, so it evaluates what the coordinator asks for and the ancestors it
 * considers stale.
 *
 * @module
 */
import type * as Backend from "@mori/core/Backend";
import * as NodeFs from "node:fs/promises";
import * as Declared from "@mori/core/Engine";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import type * as Guide from "@mori/protocol/Guide";
import { Cause, Effect, Predicate, Scope } from "effect";
import type * as Child from "../Child.ts";
import * as Marimo from "../Marimo.ts";
import * as Python from "../Python.ts";
import type * as Spool from "../Spool.ts";

/** An engine host in the composite's process, which only the composite that launched it holds. */
export interface Embedded {
  readonly host: Host.Interface;
  /** The scope the host lives in, where the calls it has not answered go on. */
  readonly scope: Scope.Scope;
  /** The body of the `notebook.create` request that makes a projection named `name`. */
  readonly create: (
    name: string,
  ) => Protocol.Of<typeof Protocol.Schemas.CreateNotebookRequest>;
  readonly forms: Forms;
}

/** An engine host out of the composite's process, which opens its children itself. */
export interface Remote {
  /** The operations its children serve for the composite's cells. */
  readonly operations: ReadonlyArray<string>;
  /** Opens a child notebook for the lifetime of the scope. */
  readonly open: (
    options: Child.Options,
  ) => Effect.Effect<Child.Child, Child.ChildError, Scope.Scope>;
}

/** A launched engine host. */
export type Connection = Embedded | Remote;

/** The operations a launched engine serves for the composite's cells. */
export const operationsOf = (connection: Connection): ReadonlyArray<string> =>
  "host" in connection ? connection.host.operations : connection.operations;

/** How the coordinator writes an engine's import cells. */
export type Forms = Declared.Forms;

/** What an engine's host receives when the composite host launches it. */
export interface Launch {
  /** The composite project root, which engines resolve project files against. */
  readonly root: string;
  /** The engine's own folder in the composite's instance directory. */
  readonly directory: string;
  /** What the import cells of an engine in the composite's process use. */
  readonly spool: Transfer.Spool;
  /** Where an engine out of the composite's process reads and writes blobs. */
  readonly files: Spool.Files;
}

/** An engine a composite host evaluates cells of one kind with. */
export interface Engine {
  /** The marker kind of the cells it evaluates, such as `sql`. */
  readonly kind: string;
  /**
   * Starts the engine's private host for the lifetime of the scope. Fails with a problem
   * that names the engine when its host cannot start.
   */
  readonly launch: (
    context: Launch,
  ) => Effect.Effect<Connection, Protocol.Problems.InternalProblem, Scope.Scope>;
  readonly forms: Forms;
  /** Whether its cells reach nothing but the names they read. */
  readonly contained: boolean;
  /** Describes one cell's body for clients, as the engine's own host does. */
  readonly describe: (code: string) => Backend.Described;
  /** What an agent needs to know about this engine's cells, published as `mori.guide`. */
  readonly guide: Guide.Guide;
}

/** An engine whose program is not installed. */
export interface Missing {
  readonly kind: string;
  /** How to install the program. */
  readonly hint: string;
}

/** A problem that names the engine whose code failed to `step`, with the cause. */
const failed = (declaration: Declared.Engine, step: string, cause: unknown) =>
  new Protocol.Problems.InternalProblem({
    detail: `The ${declaration.name} engine failed to ${step}: ${Predicate.isError(cause) ? cause.message : Predicate.hasProperty(cause, "detail") ? String(cause.detail) : String(cause)}`,
  });

/**
 * The engine `declaration` declares, through a private host of its own whose
 * projections are files in its folder. Imports and relative data paths resolve against
 * the composite project root. Answers undefined for an engine that has no host of its
 * own and {@link Missing} for one whose program is not installed, and fails with a
 * problem that names the engine when its implementation cannot load.
 */
export const embed = (
  declaration: Declared.Engine,
): Effect.Effect<Engine | Missing | undefined, Protocol.Problems.InternalProblem> =>
  Effect.gen(function* () {
    const load = declaration.load;

    if (load === undefined) {
      return undefined;
    }

    const implementation = yield* Effect.tryPromise({
      try: async () => {
        const engine = await load();

        return engine.requires !== undefined && engine.requires.find() === undefined
          ? { kind: declaration.kind, hint: engine.requires.hint }
          : engine;
      },
      catch: (cause) => failed(declaration, "load", cause),
    });

    if ("hint" in implementation) {
      return implementation;
    }

    const create =
      implementation.create ??
      ((name: string) => ({
        project_id: Protocol.Schemas.ProjectId.make(declaration.kind),
        path: name + "." + (declaration.extensions[0] ?? declaration.kind),
      }));

    return {
      kind: declaration.kind,
      guide: Declared.cellGuide(declaration),
      forms: implementation.forms,
      contained: declaration.contained === true,
      describe: implementation.describe,
      launch: ({ root, directory, spool }) =>
        Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: () => NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
            catch: (cause) => failed(declaration, "start", cause),
          });
          // An engine's host is code mori does not own, so a host that throws while it
          // starts fails the composite host as one that reports a problem does.
          const host = yield* Effect.suspend(() =>
            Host.build(
              implementation.host({
                root: directory,
                workspace: root,
                onCellChange: "lazy",
                spool,
              }),
            ),
          ).pipe(
            Effect.catchDefect((defect) =>
              Effect.andThen(
                Effect.logError("mori.engine.launch_failed", Cause.die(defect)).pipe(
                  Effect.annotateLogs({ engine: declaration.kind }),
                ),
                Effect.fail(defect),
              ),
            ),
            Effect.mapError((cause) => failed(declaration, "start", cause)),
          );

          return {
            host,
            scope: yield* Scope.Scope,
            create,
            forms: implementation.forms,
          };
        }),
    };
  });

/** How a composite host runs its `%%python` cells. */
export type PythonOptions = Omit<Marimo.EngineOptions, keyof Launch>;

/**
 * Python, through a stock `marimo edit` the composite owns, whose projections are
 * notebooks in its folder.
 *
 * The process starts when a notebook first needs Python. An answer it loses, a request
 * that outlasts its bound, or a stream that breaks retires the process, and the next
 * runtime that needs Python starts a fresh one.
 */
export const python = (
  declaration: Declared.Engine,
  options: PythonOptions,
): Engine => ({
  kind: declaration.kind,
  guide: Declared.cellGuide(declaration),
  launch: (context) => Marimo.engine({ ...context, ...options }),
  forms: Python.forms,
  contained: false,
  describe: MarimoSyntax.describe,
});
