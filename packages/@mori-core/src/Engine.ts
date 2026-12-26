/**
 * An engine: a language whose documents a standalone host serves and whose cells a
 * composite host runs, declared once by the engine's own package.
 *
 * An {@link Engine} names the language and loads its {@link Implementation} on demand,
 * so a browser can read every engine's name, logos, and file extensions without
 * loading code that only runs on a server. The implementation builds the engine's
 * host, describes its cells, and writes the import and export cells a composite host
 * uses to move values between engines.
 *
 * An engine whose cells share one namespace per runtime and whose documents are files
 * of marked cells builds its implementation with `Cells.implement` from
 * `@mori/core/Cells`. `@mori/compose/Engines` registers every engine mori serves.
 *
 * @example
 * ```ts
 * import type * as Engine from "@mori/core/Engine";
 * import type * as Host from "./host.ts";
 *
 * // A specifier browser bundles leave out, so they never load the server code.
 * const host = "@mori/lua/host";
 *
 * export const engine: Engine.Engine = {
 *   kind: "lua",
 *   name: "Lua",
 *   description: "Lua documents with live bindings and drawings, evaluated in a worker",
 *   language: "lua",
 *   logos: ["lua"],
 *   extensions: ["lua"],
 *   guides: { cells: "`%%lua` cells share one Lua state per run." },
 *   load: () => import(host).then((module: typeof Host) => module.implementation),
 * };
 * ```
 *
 * This module holds types and pure helpers only, so browsers may import it.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";
import type * as Syntax from "@mori/protocol/Syntax";
import type { Layer } from "effect";
import type * as Host from "./Host.ts";
import type * as Protocol from "./Protocol.ts";
import type * as Transfer from "./Transfer.ts";

/** A language mori serves, as its package declares it. */
export interface Engine {
  /**
   * The engine's id: the `%%` marker of its composite cells, its host's project id,
   * and the `mori-<kind>` name its host publishes, such as `lua`.
   */
  readonly kind: string;
  /** The name people see, such as `Lua`. */
  readonly name: string;
  /** What the engine's documents hold, in one sentence, as `mori serve` describes it. */
  readonly description: string;
  /** The LSP language identifier of the engine's cells, such as `lua`. */
  readonly language: string;
  /**
   * The logos that stand for the engine, as `@mori/design` names them, such as `lua`,
   * or `duckdb` and `sqlite`. The first one marks the engine's composite cells, and a
   * file shows the one whose name begins its extension or that its extension begins,
   * or else the last. Empty for an engine the design draws as a server.
   */
  readonly logos: ReadonlyArray<string>;
  /**
   * The extensions of the engine's document files without the dot, such as `lua`. The
   * first names the files a composite host creates for the engine's cells.
   */
  readonly extensions: ReadonlyArray<string>;
  /**
   * Whether the engine's cells reach nothing in a composite document but the names they
   * read: no files, no network, and no other program. A composite host runs such cells
   * beside those of any other engine. Cells of the others can share something that no
   * name tells, such as a file that one writes and another reads, so they keep their
   * order. Defaults to false.
   */
  readonly contained?: boolean | undefined;
  /**
   * Whether a run of the engine's cells can be taken back: it is quick, it can be stopped
   * at any moment, and it touches nothing but the values of the document. Clients may run
   * such a cell while its code is typed, since code that turns out wrong leaves nothing
   * behind. Its sessions have `Cells.Trials`. Defaults to false.
   */
  readonly reversible?: boolean | undefined;
  /**
   * Whether the engine finds the input that gives a result, by running the cells between
   * the two many times where nobody sees it. Its sessions have `Cells.Session.solve`.
   * Defaults to false.
   */
  readonly solves?: boolean | undefined;
  /** What an agent needs to know about the engine's documents, as Markdown. */
  readonly guides: {
    /**
     * The guide the engine's own host publishes. Undefined for an engine whose
     * documents another program serves, as marimo serves Python.
     */
    readonly host?: { readonly title: string; readonly body: string } | undefined;
    /** The guide a composite host publishes for the engine's cells. */
    readonly cells: string;
  };
  /**
   * Loads the code that runs the engine's host on a server. Undefined for an engine
   * whose documents another program serves, as marimo serves Python.
   */
  readonly load?: (() => Promise<Implementation>) | undefined;
}

/** Where a host keeps an engine's documents and how it runs them. */
export interface Options {
  /** The directory of documents, which must exist. */
  readonly root: string;
  /**
   * The directory that project files, such as imported models and request bodies,
   * resolve against. Defaults to where the engine resolves them on its own, such as the
   * root. A composite host keeps an engine's documents in a private directory and
   * passes its own project root here.
   */
  readonly workspace?: string | undefined;
  /**
   * Whether running a cell runs the cells that read from it. Defaults to `autorun`.
   *
   * With `lazy`, only the requested cells and the ancestors whose results are not
   * current run, and the dependents' results become outdated.
   */
  readonly onCellChange?: "autorun" | "lazy" | undefined;
  /**
   * Where import and export cells reach values another engine owns, as a composite
   * host provides. Without it, those cells fail with `spool-unavailable`.
   */
  readonly spool?: Transfer.Spool | undefined;
}

/** A runtime binding that a cell declares. */
export interface Declares {
  readonly name: string;
  /** Whether the cell's other code reads it, so the cell runs again when it changes. */
  readonly read: boolean;
}

/** How a composite host writes an engine's import and export cells. */
export interface Forms {
  /** Whether `name` can be bound and read in the engine's cells. */
  readonly accepts: (name: string) => boolean;
  /** An import of `name` from the blob `handle`, or an unstaged one for null. */
  readonly load: (name: string, handle: string | null) => string;
  /** An export of the value `name` holds. */
  readonly export: (name: string) => string;
  /** Whether a cell's code is an import or an export, which only the composite writes. */
  readonly isForm: (code: string) => boolean;
  /** The runtime bindings a cell's code declares, which a runtime reads as it starts. */
  readonly declares: (code: string) => ReadonlyArray<Declares>;
}

/** A program an engine needs on the machine, such as `Rscript`. */
export interface Requirement {
  /** The program's name as people know it, such as `Rscript`. */
  readonly program: string;
  /** The program's path, or undefined when it is not installed. */
  readonly find: () => string | undefined;
  /** How to install it, in one sentence. */
  readonly hint: string;
}

/** What runs an engine on a server. */
export interface Implementation {
  /** Builds a host serving the engine's documents under `options.root`. */
  readonly host: (
    options: Options,
  ) => Layer.Layer<Host.Service, Protocol.Problems.InternalProblem>;
  /**
   * The `notebook.create` request that makes the private document named `name` on the
   * host a composite host launched. Defaults to the file `<name>.<extension>` in the
   * engine's project.
   */
  readonly create?:
    | ((name: string) => Protocol.Of<typeof Protocol.Schemas.CreateNotebookRequest>)
    | undefined;
  /** Describes one cell's code for clients, as its host publishes it in `mori.syntax`. */
  readonly describe: (code: string) => Syntax.Description;
  readonly forms: Forms;
  /**
   * Writes the engine's example documents into `directory`, which exists and holds no
   * files. `FileHost.examples` calls it.
   */
  readonly examples?: ((directory: string) => Promise<void>) | undefined;
  /** The program the engine runs, which hosts check for before they start it. */
  readonly requires?: Requirement | undefined;
}

/** The guide the engine's own host publishes as `mori.guide`, if it has one. */
export const hostGuide = (engine: Engine): Guide.Guide | undefined =>
  engine.guides.host && {
    id: "mori." + engine.kind,
    layer: "host",
    languages: null,
    source: "@mori/" + engine.kind,
    title: engine.guides.host.title,
    body: engine.guides.host.body,
  };

/** The guide a composite host publishes as `mori.guide` for the engine's cells. */
export const cellGuide = (engine: Engine): Guide.Guide => ({
  id: "mori.compose." + engine.kind,
  layer: "engine",
  languages: [engine.language],
  source: "@mori/compose",
  title: "%%" + engine.kind + " cells",
  body: engine.guides.cells,
});
