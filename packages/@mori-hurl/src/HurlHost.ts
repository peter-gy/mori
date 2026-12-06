/**
 * Serves a directory of Hurl notebooks as one project of a core host.
 *
 * Every `.hurl` file under the root is a notebook, which stock `hurl` still runs from
 * top to bottom. Creating, renaming, moving, saving, and deleting a notebook change its
 * file, one change at a time, as the other file-backed hosts do. Each notebook's
 * runtime is a private directory holding its cookie jar and the values its cells
 * captured, and each cell runs as one `hurl` process with the values it reads.
 *
 * A cell may reach any HTTP or HTTPS URL unless `allow` lists the URL prefixes it may
 * reach, and its request body files resolve inside the notebook's directory. A cell
 * never sets Hurl's `output` option, and sets the options that read other files of
 * the host, such as `cacert` and `netrc-file`, only with `hostFiles`. The host
 * passes `variables` to every cell by name, such as the base URL of an API, and
 * `secrets` the same way, which reach Hurl through a private file and never appear in
 * an output, a variable, a console, or an error.
 *
 * @example
 * ```ts
 * import { Redacted } from "effect";
 * import * as Http from "@mori/core/Http";
 * import { HurlHost } from "@mori/hurl";
 *
 * const app = Http.toWebHandler(
 *   HurlHost.layer({
 *     root: "requests",
 *     variables: { github: "https://api.github.com" },
 *     secrets: { github_auth: Redacted.make(`Bearer ${process.env.GITHUB_TOKEN}`) },
 *   }),
 *   { token: "secret" },
 * );
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Files from "@mori/core/Files";
import * as FileStore from "@mori/core/FileStore";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import { Duration, Effect, Layer, Predicate, Redacted } from "effect";
import type { Schema } from "effect";
import * as Analysis from "./Analysis.ts";
import * as Format from "./Format.ts";
import * as Guides from "./Guide.ts";
import * as Hurl from "./Hurl.ts";
import * as Policy from "./internal/policy.ts";
import * as Runtime from "./internal/runtime.ts";

/** Where a Hurl host keeps its notebooks and how it runs them. */
export interface Options {
  /** The directory of notebook files, which must exist. */
  readonly root: string;
  /**
   * The directory request body files resolve against and must lie in. Defaults to
   * each notebook's own directory.
   *
   * A composite host keeps its engine's notebooks in a private directory and passes
   * its own project root here, so `%%hurl` cells read the project's files.
   */
  readonly workspace?: string | undefined;
  /**
   * Whether running a cell runs the cells that read from it. Defaults to `autorun`.
   *
   * With `lazy`, only the requested cells and the ancestors whose results are not
   * current run. Manual cells never run as dependents either way.
   */
  readonly onCellChange?: Runtime.OnCellChange | undefined;
  /**
   * Where import and export forms reach values another engine owns, as a composite
   * host provides. Without it, those forms fail with `spool-unavailable`.
   */
  readonly spool?: Transfer.Spool | undefined;
  /** Values every cell reads by name, such as `github` for the base URL of GitHub's API. */
  readonly variables?: Readonly<Record<string, Schema.Json>> | undefined;
  /** Secret values every cell reads by name, which mori never shows. */
  readonly secrets?: Readonly<Record<string, Redacted.Redacted<string>>> | undefined;
  /**
   * The URLs a request may reach, each an `http` or `https` URL such as
   * `https://api.github.com/repos/`. Defaults to any HTTP or HTTPS URL.
   *
   * A request matches an entry's scheme, host, and port exactly, and its path equals
   * the entry's or continues past a `/`, so `https://api.github.com/repos/marimo-team`
   * allows `/repos/marimo-team/marimo` and refuses `/repos/marimo-team-fork`. A URL with a user name or password, or one that
   * reads a name its own cell sets, is refused. With a list, a cell may set only the
   * `[Options]` that keep a request where its URL points: no redirects, proxies,
   * `connect-to`, `resolve`, `unix-socket`, or `insecure`.
   */
  readonly allow?: ReadonlyArray<string> | undefined;
  /**
   * Whether a cell may set the `[Options]` that read files of the host: `cacert`,
   * `cert`, `key`, `netrc`, `netrc-file`, `netrc-optional`, and a `pinnedpubkey` file.
   * Defaults to false. Hurl reads these from any path, outside the notebook's
   * directory.
   */
  readonly hostFiles?: boolean | undefined;
  /**
   * The longest one request may take, which an entry's `max-time` option overrides.
   * Defaults to 30 seconds.
   */
  readonly timeout?: Duration.Input | undefined;
  /** A directory holding `hurl` and `hurlfmt`. Defaults to the ones on `PATH`. */
  readonly binaries?: string | undefined;
}

/** The operations a Hurl host offers. */
const operations = [
  ...Host.operations.filter(
    (operation) =>
      operation !== "notebook.open" && operation !== "mori.relation.export",
  ),
  "mori.value.read",
];

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: String(cause) });

/** Visible `.hurl` files under the project root, in path order. */
async function discover(root: string) {
  const files: Array<string> = [];

  const visit = async (directory: string) => {
    const entries = await NodeFs.readdir(NodePath.join(root, directory), {
      withFileTypes: true,
    });

    for (const entry of entries) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        Files.reserved(entry.name)
      ) {
        continue;
      }
      const path = NodePath.join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile() && path.endsWith(".hurl")) {
        files.push(path);
      }
    }
  };

  await visit("");

  return files.sort((a, b) => a.localeCompare(b));
}

/** How many parsed cells the host keeps, across its notebooks. */
const parsedCells = 1000;

/** Builds a host whose project serves the notebooks under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const binaries = yield* Hurl.locate(options.binaries).pipe(Effect.mapError(internal));
  const platform = yield* Layer.build(Hurl.platform);
  const host = yield* Host.make({ operations, guides: [Guides.guide] });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const secrets = new Map(
    Object.entries(options.secrets ?? {}).map(([name, value]) => [
      name,
      Redacted.value(value),
    ]),
  );
  const invalid = [...secrets].find(
    ([name, value]) => !Analysis.isIdentifier(name) || /[\r\n]/.test(value),
  );

  if (invalid !== undefined) {
    return yield* internal(
      `The secret ${invalid[0]} needs a name of letters, digits, and underscores and a value on one line`,
    );
  }
  const allow =
    options.allow === undefined ? undefined : Policy.prefixes(options.allow);

  if (typeof allow === "string") {
    return yield* internal(allow);
  }
  const variables = new Map(Object.entries(options.variables ?? {}));
  const projectId = Protocol.Schemas.ProjectId.make("hurl");
  const store = yield* FileStore.make({
    host,
    root,
    format: { encode: Format.format, decode: Format.parse },
    cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
  });
  const parsed = new Map<string, Analysis.Cell>();
  const cell = (code: string) =>
    Effect.suspend(() => {
      const held = parsed.get(code);

      return held !== undefined
        ? Effect.succeed(held)
        : Hurl.parse(binaries, Analysis.form(code) === null ? code : "").pipe(
            Effect.provide(platform),
            Effect.map((result) => Analysis.parseCell(code, result)),
            Effect.catch((error) =>
              Effect.succeed(
                Analysis.parseCell(code, {
                  kind: "invalid",
                  problem: { message: error.message, line: null, column: null },
                }),
              ),
            ),
            Effect.tap((found) =>
              Effect.sync(() => {
                if (parsed.size >= parsedCells) {
                  parsed.delete(parsed.keys().next().value ?? "");
                }
                parsed.set(code, found);
              }),
            ),
          );
    });

  const backend: Backend.Make = (ctx) =>
    Runtime.make({
      binaries,
      platform,
      onCellChange: options.onCellChange ?? "autorun",
      root: () =>
        options.workspace ??
        Runtime.directoryOf(root, host.record(ctx.notebookId)?.path),
      cell,
      variables,
      secrets,
      allow,
      hostFiles: options.hostFiles ?? false,
      timeout: Duration.fromInputUnsafe(options.timeout ?? "30 seconds"),
      save: store.save(ctx.notebookId),
      spool: options.spool,
    })(ctx);

  const register = Effect.fnUntraced(function* (relative: string) {
    const found = yield* Effect.tryPromise({
      try: () => Files.read(root, relative, () => true, 512),
      catch: internal,
    });

    if (found === null) {
      return;
    }
    const { text, file } = found;
    const contents = yield* Effect.try({
      try: () => Format.parse(text),
      catch: (cause) => internal(relative + ": " + String(cause)),
    });
    yield* host
      .registerNotebook({
        projectId,
        name: NodePath.basename(relative),
        path: relative,
        saved: true,
        cells: contents.cells,
        appConfig: contents.appConfig,
        fingerprint: Runtime.fingerprint,
        backend,
      })
      .pipe(
        Effect.mapError((cause) =>
          internal(
            relative +
              ": " +
              (Predicate.isTagged(cause, "BackendError")
                ? cause.message
                : cause.detail),
          ),
        ),
      );

    store.own(relative, text, file);
  });

  const project: Protocol.Project = {
    id: projectId,
    name: NodePath.basename(root),
    root,
    status: "indexed",
    message: null,
    operations: ["notebook.create"],
  };

  const projectOptions: Host.ProjectOptions = {
    backend,
    fingerprint: Runtime.fingerprint,
    create: store.create,
    update: store.update,
    delete: store.delete,
  };

  yield* host.addProject(project, projectOptions);
  const files = yield* Effect.tryPromise({
    try: () => discover(root),
    catch: internal,
  });
  const failures: Array<string> = [];

  for (const file of files) {
    const registered = yield* register(file).pipe(Effect.result);

    if (registered._tag === "Failure") {
      failures.push(registered.failure.detail ?? file);
    }
  }

  if (failures.length > 0) {
    yield* host.addProject(
      { ...project, status: "partial", message: failures.join("\n") },
      projectOptions,
    );
  }

  return host;
});

/** Provides a core host serving the notebooks under `options.root`. */
export const layer = (
  options: Options,
): Layer.Layer<Host.Service, Protocol.Problems.InternalProblem> =>
  Layer.effect(Host.Service, make(options));
