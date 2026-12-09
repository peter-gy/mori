/**
 * The engines a composite host evaluates cells with, and how it reaches them.
 *
 * An {@link Engine} launches a private host in the composite host's scope and writes
 * that engine's import and export forms. {@link sql} serves DuckDB scratch notebooks,
 * {@link js} serves JavaScript notebooks, {@link lua} serves Lua notebooks, and
 * {@link malloy} serves Malloy notebooks, and {@link hurl} serves Hurl notebooks, each
 * in the composite's process: the
 * coordinator holds each host's service and calls it directly, so every call answers
 * with its result or a typed problem, and follows each child notebook through the
 * host's log. {@link python} runs a stock `marimo edit` the composite owns and reaches
 * it over loopback HTTP. Every engine runs lazily, so it evaluates what the
 * coordinator asks for and the ancestors it considers stale.
 *
 * @example
 * ```ts
 * import { ComposeHost, Engines } from "@mori/compose";
 *
 * const host = ComposeHost.layer({
 *   root: "notebooks",
 *   engines: [
 *     Engines.sql(),
 *     Engines.python({ checkout: "../marimo" }),
 *     Engines.js(),
 *     Engines.lua(),
 *     Engines.malloy(),
 *   ],
 * });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as Host from "@mori/core/Host";
import type * as Guide from "@mori/protocol/Guide";
import * as Guides from "./Guide.ts";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import { Analysis, JsHost } from "@mori/js";
import { Analysis as HurlAnalysis, HurlHost } from "@mori/hurl";
import { Analysis as LuaAnalysis, LuaHost } from "@mori/lua";
import { Analysis as MalloyAnalysis, MalloyHost } from "@mori/malloy";
import { Analysis as RAnalysis, RHost } from "@mori/r";
import { parseSqlCell, SqlHost } from "@mori/sql";
import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";
import type * as Child from "./Child.ts";
import * as Marimo from "./Marimo.ts";
import * as Python from "./Python.ts";
import type * as Spool from "./Spool.ts";

/** An engine host in the composite's process, which only the composite that launched it holds. */
export interface Embedded {
  readonly host: Host.Interface;
  /** The body of the `notebook.create` request that makes a projection named `name`. */
  readonly create: (
    name: string,
  ) => Protocol.Of<typeof Protocol.Schemas.CreateNotebookRequest>;
  readonly forms: Forms;
}

/** An engine host out of the composite's process, which opens its children itself. */
export interface Remote {
  /** Opens a child notebook for the lifetime of the scope. */
  readonly open: (
    options: Child.Options,
  ) => Effect.Effect<Child.Child, Child.ChildError, Scope.Scope>;
}

/** A launched engine host. */
export type Connection = Embedded | Remote;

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
  /** Whether a cell's body declares a runtime binding, which a runtime reads as it starts. */
  readonly declares: (body: string) => boolean;
}

/** What an engine's host receives when the composite host launches it. */
export interface Launch {
  /** The composite project root, which engines resolve project files against. */
  readonly root: string;
  /** The engine's own folder in the composite's instance directory. */
  readonly directory: string;
  /** What the import and export cells of an engine in the composite's process use. */
  readonly spool: Transfer.Spool;
  /** Where an engine out of the composite's process reads and writes blobs. */
  readonly files: Spool.Files;
}

/** An engine a composite host evaluates cells of one kind with. */
export interface Engine {
  /** The marker kind of the cells it evaluates, such as `sql`. */
  readonly kind: "sql" | "js" | "lua" | "malloy" | "hurl" | "r" | "python";
  /** Starts the engine's private host for the lifetime of the scope. */
  readonly launch: (context: Launch) => Effect.Effect<Connection, never, Scope.Scope>;
  readonly forms: Forms;
  /** What an agent needs to know about this engine's cells, published as `mori.guide`. */
  readonly guide: Guide.Guide;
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
  guide: Guides.engines.sql,
  launch: ({ spool }) =>
    Effect.map(
      build(SqlHost.layer({ scratchEngine: "duckdb", onCellChange: "lazy", spool })),
      (host): Embedded => ({
        host,
        create: (name) => ({ project_id: project("sql"), name }),
        forms: sqlForms,
      }),
    ),
  forms: sqlForms,
});

const sqlForms: Forms = {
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
  declares: () => false,
};

/** JavaScript, through a private `@mori/js` host whose projections are files in its folder. */
export const js = (): Engine => ({
  kind: "js",
  guide: Guides.engines.js,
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
        forms: jsForms,
      };
    }),
  forms: jsForms,
});

const jsForms: Forms = {
  accepts: (name) =>
    !name.startsWith("_") &&
    Analysis.parseCell(`const ${name} = await mori.load(null);`).form?.name === name,
  load: (name, handle) => `const ${name} = await mori.load(${literal(handle)});`,
  export: (name) => `mori.export(${name});`,
  isForm: (body) => {
    const kind = Analysis.parseCell(body).form?.kind;

    return kind === "load" || kind === "export";
  },
  declares: (body) => Analysis.parseCell(body).form?.kind === "live",
};

/** Lua, through a private `@mori/lua` host whose projections are files in its folder. */
export const lua = (): Engine => ({
  kind: "lua",
  guide: Guides.engines.lua,
  launch: ({ directory, spool }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
      );
      const host = yield* build(
        LuaHost.layer({ root: directory, onCellChange: "lazy", spool }),
      );

      return {
        host,
        create: (name: string) => ({ project_id: project("lua"), path: name + ".lua" }),
        forms: luaForms,
      };
    }),
  forms: luaForms,
});

const luaForms: Forms = {
  // Lua's standard library and helpers keep their names, so a Python `import math`
  // leaves `math` in Lua cells as Lua's own.
  accepts: (name) =>
    !name.startsWith("_") &&
    !LuaAnalysis.provided.has(name) &&
    LuaAnalysis.isIdentifier(name),
  load: (name, handle) =>
    `local ${name} = mori.load(${handle === null ? "nil" : LuaAnalysis.quote(handle)})`,
  export: (name) => `mori.export(${name})`,
  isForm: (body) => {
    const kind = LuaAnalysis.parseCell(body).form?.kind;

    return kind === "load" || kind === "export";
  },
  declares: (body) => LuaAnalysis.parseCell(body).form?.kind === "live",
};

/**
 * Malloy, through a private `@mori/malloy` host whose projections are notebooks in its
 * folder. Imports and relative data paths resolve against the composite project root,
 * so `%%malloy` cells import the project's models and read its data files.
 */
export const malloy = (): Engine => ({
  kind: "malloy",
  guide: Guides.engines.malloy,
  launch: ({ root, directory, spool }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
      );
      const host = yield* build(
        MalloyHost.layer({
          root: directory,
          workspace: root,
          onCellChange: "lazy",
          spool,
        }),
      );

      return {
        host,
        create: (name: string) => ({
          project_id: project("malloy"),
          path: name + ".malloynb",
        }),
        forms: malloyForms,
      };
    }),
  forms: malloyForms,
});

const malloyForms: Forms = {
  // Malloy keeps a given from taking a function's name, so `floor` stays in its engine.
  accepts: MalloyAnalysis.accepts,
  load: (name, handle) => `${name} = mori.load(${literal(handle)})`,
  export: (name) => `mori.export(${name})`,
  isForm: (body) => MalloyAnalysis.parseCell(body).form !== null,
  declares: () => false,
};

/** What `%%hurl` cells may reach and read, as the Hurl host takes it. */
export type HurlOptions = Pick<
  HurlHost.Options,
  "variables" | "secrets" | "allow" | "hostFiles" | "timeout" | "binaries"
>;

/**
 * HTTP requests, through a private `@mori/hurl` host whose projections are notebooks in
 * its folder. Request body files resolve against the composite project root.
 */
export const hurl = (options: HurlOptions = {}): Engine => ({
  kind: "hurl",
  guide: Guides.engines.hurl,
  launch: ({ root, directory, spool }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
      );
      const host = yield* build(
        HurlHost.layer({
          ...options,
          root: directory,
          workspace: root,
          onCellChange: "lazy",
          spool,
        }),
      );

      return {
        host,
        create: (name: string) => ({
          project_id: project("hurl"),
          path: name + ".hurl",
        }),
        forms: hurlForms,
      };
    }),
  forms: hurlForms,
});

const hurlForms: Forms = {
  accepts: HurlAnalysis.isIdentifier,
  load: (name, handle) => `# ${name} = mori.load(${literal(handle)})`,
  export: (name) => `# mori.export(${name})`,
  isForm: (body) => HurlAnalysis.form(body) !== null,
  declares: () => false,
};

/** Options for the R composite engine. */
export type ROptions = Pick<RHost.Options, "binary">;

/**
 * R, through a private `@mori/r` host whose projections are `.R` files in its folder.
 */
export const r = (options: ROptions = {}): Engine => ({
  kind: "r",
  guide: Guides.engines.r,
  launch: ({ directory, spool }) =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
      );
      const host = yield* build(
        RHost.layer({
          ...options,
          root: directory,
          onCellChange: "lazy",
          spool,
        }),
      );

      return {
        host,
        create: (name: string) => ({ project_id: project("r"), path: name + ".R" }),
        forms: rForms,
      };
    }),
  forms: rForms,
});

const rForms: Forms = {
  // R's prelude and a few base names keep their meaning, so a Lua `local c = ...`
  // leaves `c` in R cells as R's own combine function wherever R reads it.
  accepts: (name) =>
    !name.startsWith("_") &&
    !name.startsWith(".") &&
    !RAnalysis.prelude.has(name) &&
    !RAnalysis.builtins.has(name) &&
    RAnalysis.isIdentifier(name),
  load: (name, handle) =>
    `${name} <- mori$load(${handle === null ? "NULL" : JSON.stringify(handle)})`,
  export: (name) => `mori$export(${name})`,
  isForm: (body) => {
    const kind = RAnalysis.parseCell(body).form?.kind;

    return kind === "load" || kind === "export";
  },
  declares: (body) => RAnalysis.parseCell(body).form?.kind === "live",
};

/** How to run the Python engine. */
export interface PythonOptions {
  /** A marimo checkout at the revision whose protocol mori vendors. */
  readonly checkout: string;
}

/**
 * Python, through a stock `marimo edit` the composite owns, whose projections are
 * notebooks in its folder.
 *
 * The process starts when a notebook first needs Python. An answer it loses, a request
 * that outlasts its bound, or a stream that breaks retires the process, and the next
 * runtime that needs Python starts a fresh one.
 */
export const python = (options: PythonOptions): Engine => ({
  guide: Guides.engines.python,
  kind: "python",
  launch: (context) => Marimo.engine({ ...context, checkout: options.checkout }),
  forms: Python.forms,
});
