/**
 * Runs the Hurl engine: its documents are `.hurl` files whose cells start at `# @cell`
 * lines, and each runtime is a private directory holding its cookie jar and the values
 * its cells captured, with each cell run as one `hurl` process.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { make } from "@mori/hurl/host";
 *
 * const app = Http.toWebHandler(make().host({ root: "requests" }), { token: "secret" });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as CellFile from "@mori/core/CellFile";
import type * as Engine from "@mori/core/Engine";
import * as EngineGuide from "@mori/core/Engine";
import * as FileHost from "@mori/core/FileHost";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import { Duration, Effect, Layer, Redacted } from "effect";
import * as Analysis from "./Analysis.ts";
import * as Hurl from "./Hurl.ts";
import { engine } from "./index.ts";
import type { Settings } from "./index.ts";
import * as Policy from "./internal/policy.ts";
import * as Runtime from "./internal/runtime.ts";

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

/** How many parsed cells the host keeps, across its documents. */
const parsedCells = 1000;

const literal = (handle: string | null) =>
  handle === null ? "null" : JSON.stringify(handle);

/** How a composite host writes Hurl's import and export cells. */
const forms: Engine.Forms = {
  accepts: Analysis.isIdentifier,
  load: (name, handle) => `# ${name} = mori.load(${literal(handle)})`,
  export: (name) => `# mori.export(${name})`,
  isForm: (code) => Analysis.form(code) !== null,
  declares: () => false,
};

/** The format of Hurl documents: `.hurl` files whose comment lines mark the cells. */
const { encode, decode } = CellFile.make("#");
const format: FileHost.Format = { encode, decode, extension: ".hurl" };

/** The Hurl engine's implementation with `settings`. */
export const make = (settings: Settings = {}): Engine.Implementation => {
  const build = Effect.fnUntraced(function* (options: Engine.Options) {
    const binaries = yield* Hurl.locate(settings.binaries).pipe(
      Effect.mapError(internal),
    );
    const platform = yield* Layer.build(Hurl.platform);
    const guide = EngineGuide.hostGuide(engine);
    const host = yield* Host.make({ operations, guides: guide ? [guide] : [] });
    const root = yield* Effect.tryPromise({
      try: () => NodeFs.realpath(options.root),
      catch: internal,
    });
    const secrets = new Map(
      Object.entries(settings.secrets ?? {}).map(([name, value]) => [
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
      settings.allow === undefined ? undefined : Policy.prefixes(settings.allow);

    if (typeof allow === "string") {
      return yield* internal(allow);
    }
    const variables = new Map(Object.entries(settings.variables ?? {}));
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

    yield* FileHost.serve({
      host,
      project: engine.kind,
      root,
      formats: [format],
      cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
      fingerprint: Runtime.fingerprint,
      backend: (context, save) =>
        Runtime.make({
          binaries,
          platform,
          onCellChange: options.onCellChange ?? "autorun",
          root: () =>
            options.workspace ??
            Runtime.directoryOf(root, host.record(context.notebookId)?.path),
          cell,
          variables,
          secrets,
          allow,
          hostFiles: settings.hostFiles ?? false,
          timeout: Duration.fromInputUnsafe(settings.timeout ?? "30 seconds"),
          save,
          spool: options.spool,
        })(context),
    });

    return host;
  });

  return {
    host: (options) => Layer.effect(Host.Service, build(options)),
    describe: Analysis.describe,
    forms,
    examples: FileHost.copy(new URL("../examples/", import.meta.url)),
    requires: {
      program: "Hurl",
      find: () => Hurl.find(settings.binaries)?.hurl,
      hint: Hurl.installHint,
    },
  };
};

/** The Hurl engine's implementation with its default settings. */
export const implementation: Engine.Implementation = make();
