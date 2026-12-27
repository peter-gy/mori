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
import * as Backend from "@mori/core/Backend";
import * as CellFile from "@mori/core/CellFile";
import * as Cells from "@mori/core/Cells";
import type * as Engine from "@mori/core/Engine";
import { Effect, Layer } from "effect";
import * as Analysis from "./Analysis.ts";
import * as Hurl from "./Hurl.ts";
import { engine } from "./index.ts";
import type { Settings } from "./index.ts";
import * as Session from "./internal/session.ts";

/** The format of Hurl documents: `.hurl` files whose comment lines mark the cells. */
const { encode, decode } = CellFile.make("#");

/**
 * What is particular to Hurl, with `settings`. `access` checks them and finds the
 * binaries, once for each document unless a host has done so.
 */
export const spec = (
  settings: Settings = {},
  access: Effect.Effect<Session.Access, Backend.BackendError> = Session.accessOf(
    settings,
  ).pipe(
    Effect.mapError(
      ({ detail }) => new Backend.BackendError({ message: detail ?? "" }),
    ),
  ),
): Cells.Spec<Analysis.Cell> => {
  const names = new Set([
    ...Object.keys(settings.variables ?? {}),
    ...Object.keys(settings.secrets ?? {}),
  ]);

  return {
    formats: [{ encode, decode, extension: ".hurl" }],
    parse: Analysis.outline,
    open: (place) => Effect.flatMap(access, (found) => Session.open(found, place)),
    describe: Analysis.describe,
    provided: (name) => names.has(name),
    isPrivate: () => false,
    forms: {
      accepts: Analysis.isIdentifier,
      load: (name, handle) =>
        `# ${name} = mori.load(${handle === null ? "null" : JSON.stringify(handle)})`,
      export: (name) => `# mori.export(${name})`,
    },
    examples: new URL("../examples/", import.meta.url),
    requires: {
      program: "Hurl",
      find: () => Hurl.find(settings.binaries)?.hurl,
      hint: Hurl.installHint,
    },
  };
};

/** The Hurl engine's implementation with `settings`. */
export const make = (settings: Settings = {}): Engine.Implementation => {
  const implementation = Cells.implement(engine, spec(settings));

  return {
    ...implementation,
    // Settings that are wrong keep the host from opening, before any document does.
    host: (options) =>
      Layer.unwrap(
        Effect.map(Session.accessOf(settings), (access) =>
          Cells.implement(engine, spec(settings, Effect.succeed(access))).host(options),
        ),
      ),
  };
};

/** The Hurl engine's implementation with its default settings. */
export const implementation: Engine.Implementation = make();
