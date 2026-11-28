/**
 * The engines a composite host evaluates cells with, and how it reaches them.
 *
 * An {@link Engine} launches a private host in the composite host's scope and writes
 * that engine's import and export forms. {@link sql} serves DuckDB scratch notebooks
 * and {@link js} serves JavaScript notebooks, each in the composite's process: the
 * coordinator holds each host's service and calls it directly, so every call answers
 * with its result or a typed problem, and follows each child notebook through the
 * host's log. Both run lazily, so they evaluate what the coordinator asks for and the
 * ancestors they consider stale.
 *
 * @example
 * ```ts
 * import { ComposeHost, Engines } from "@mori/compose";
 *
 * const host = ComposeHost.layer({ root: "notebooks", engines: [Engines.sql(), Engines.js()] });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import { Analysis, JsHost } from "@mori/js";
import { parseSqlCell, sqlHostLayer } from "@mori/sql";
import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";

/** A launched engine host, which only the composite that launched it holds. */
export interface Connection {
  readonly host: Host.Interface;
  /** The body of the `notebook.create` request that makes a projection named `name`. */
  readonly create: (
    name: string,
  ) => Protocol.Of<typeof Protocol.Schemas.CreateNotebookRequest>;
}

/** How the coordinator writes an engine's import and export cell forms. */
export interface Forms {
  /** Whether `name` can be bound and read in the engine's cells. */
  readonly accepts: (name: string) => boolean;
  /** An import of `name` from the blob `handle`, or an unstaged one for null. */
  readonly load: (name: string, handle: string | null) => string;
  /** An export of the value `name` holds. */
  readonly export: (name: string) => string;
  /** Whether a cell's body is one of the forms, which only the coordinator writes. */
  readonly isForm: (body: string) => boolean;
}

/** An engine a composite host evaluates cells of one kind with. */
export interface Engine {
  /** The marker kind of the cells it evaluates, such as `sql`. */
  readonly kind: "sql" | "js";
  /**
   * Starts the engine's private host for the lifetime of the scope.
   *
   * `directory` is the engine's own folder in the composite's instance directory, and
   * `spool` is what its import and export cells use.
   */
  readonly launch: (context: {
    readonly directory: string;
    readonly spool: Transfer.Spool;
  }) => Effect.Effect<Connection, never, Scope.Scope>;
  readonly forms: Forms;
}

const literal = (handle: string | null) =>
  handle === null ? "null" : JSON.stringify(handle);

const project = (id: string) => Protocol.Schemas.ProjectId.make(id);

/** Builds a host layer in the current scope and answers its service. */
const build = (layer: Layer.Layer<Host.Service, unknown>) =>
  Effect.map(Layer.build(layer).pipe(Effect.orDie), (context) =>
    Context.get(context, Host.Service),
  );

/**
 * DuckDB, through a private `@mori/sql` host whose projections are in-memory scratch
 * notebooks created by name.
 */
export const sql = (): Engine => ({
  kind: "sql",
  launch: ({ spool }) =>
    Effect.map(
      build(sqlHostLayer({ scratchEngine: "duckdb", onCellChange: "lazy", spool })),
      (host) => ({ host, create: (name) => ({ project_id: project("sql"), name }) }),
    ),
  forms: {
    accepts: (name) => {
      const parsed = parseSqlCell(`${name} = mori.load(null)`);

      return parsed.kind === "import" && parsed.name === name;
    },
    load: (name, handle) => `${name} = mori.load(${literal(handle)})`,
    export: (name) => `mori.export(${name})`,
    isForm: (body) => {
      const kind = parseSqlCell(body).kind;

      return kind === "import" || kind === "export";
    },
  },
});

/** JavaScript, through a private `@mori/js` host whose projections are files in its folder. */
export const js = (): Engine => ({
  kind: "js",
  launch: ({ directory, spool }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
      );
      const host = yield* build(
        JsHost.layer({ root: directory, onCellChange: "lazy", spool }),
      );

      return {
        host,
        create: (name: string) => ({ project_id: project("js"), path: name + ".js" }),
      };
    }),
  forms: {
    accepts: (name) =>
      !name.startsWith("_") &&
      Analysis.parseCell(`const ${name} = await mori.load(null);`).form?.name === name,
    load: (name, handle) => `const ${name} = await mori.load(${literal(handle)});`,
    export: (name) => `mori.export(${name});`,
    isForm: (body) => Analysis.parseCell(body).form !== null,
  },
});
