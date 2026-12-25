/** The `mori serve` commands, which run one host until a signal stops it. @module */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as Engines from "@mori/compose/Engines";
import type * as Engine from "@mori/core/Engine";
import type * as Host from "@mori/core/Host";
import * as HurlEngine from "@mori/hurl";
import * as SqlEngine from "@mori/sql";
import { Effect, Option } from "effect";
import type { Layer } from "effect";
import * as Credentials from "./Credentials.ts";
import { httpSettings } from "./HttpFlags.ts";
import type { HttpFlagValues } from "./HttpFlags.ts";
import { runAsync, untilSignal } from "./Program.ts";
import { serveHost } from "./Serve.ts";
import * as Sources from "./Sources.ts";
import { paint } from "./Terminal.ts";
import { UsageError } from "./Usage.ts";

/** A composite host's engines, whose `%%hurl` cells reach and read what `http` allows. */
export const composeEngines = (http: HurlEngine.Settings = {}) =>
  Engines.engines.map((engine) =>
    engine.kind === "hurl" ? HurlEngine.make(http) : engine,
  );

/** How a composite host runs `%%python` cells, from a marimo checkout if one is given. */
export const composePython = (checkout: string | undefined) =>
  checkout === undefined ? undefined : { checkout: NodePath.resolve(checkout) };

/** The program an engine needs and this machine lacks, if any. */
export const lacking = (implementation: Engine.Implementation) => {
  const requires = implementation.requires;

  return requires !== undefined && requires.find() === undefined ? requires : undefined;
};

/** Loads the implementation of `engine`, failing when its program is not installed. */
const implementationOf = (engine: Engine.Engine) =>
  Effect.gen(function* () {
    const load = engine.load;

    if (load === undefined) {
      return yield* Effect.fail(new UsageError(`mori serves no ${engine.kind} host.`));
    }
    const implementation = yield* runAsync(load);
    const absent = lacking(implementation);

    if (absent !== undefined) {
      return yield* Effect.fail(
        new UsageError(
          `mori serve ${engine.kind} needs ${absent.program}. ${absent.hint}`,
        ),
      );
    }

    return implementation;
  });

/** The flags every `mori serve` command takes. */
export interface ServeCommonValues {
  readonly port: number;
  readonly tokenFile: Option.Option<string>;
  readonly printToken: boolean;
  readonly corsOrigins: ReadonlyArray<string>;
  readonly noDiscovery: boolean;
  readonly path: string;
}

/** Serves the host `build` makes as the `kind` host until a signal stops it. */
const runServe = (
  kind: string,
  common: ServeCommonValues,
  build: Effect.Effect<Layer.Layer<Host.Service, unknown>, Error>,
) =>
  Effect.gen(function* () {
    const host = yield* build;
    const token = yield* runAsync(() =>
      Credentials.read(Option.getOrUndefined(common.tokenFile), "token-file"),
    );
    yield* untilSignal(
      "serve",
      Effect.gen(function* () {
        const served = yield* serveHost({
          host,
          port: common.port,
          token,
          origins: common.corsOrigins.length > 0 ? common.corsOrigins : undefined,
          discovery: !common.noDiscovery,
          name: `mori-${kind}`,
        });
        process.stdout.write(
          [
            `${paint("bold", "mori")} serving the ${kind} host`,
            "",
            `  api    ${served.api}`,
            ...(common.printToken ? [`  token  ${served.token}`] : []),
            served.record === null
              ? "  record not published"
              : `  record ${served.record}`,
            "",
            paint("dim", "Open it with `mori web`. Ctrl-C to stop."),
            "",
          ].join("\n"),
        );

        return yield* Effect.never;
      }),
    );
  });

/** The host `engine` serves for `path`. */
const hostOf = (engine: Engine.Engine, path: string) =>
  Effect.map(implementationOf(engine), (implementation) =>
    implementation.host({ root: NodePath.resolve(path) }),
  );

/** `mori serve sql`, with the flags of the SQL host. */
export const sql = (
  config: ServeCommonValues & {
    readonly readWrite: boolean;
    readonly allowImport: boolean;
    readonly scratchEngine: Option.Option<"duckdb" | "sqlite">;
    readonly dataEngine: Option.Option<"duckdb" | "sqlite">;
    readonly cellFormat: Option.Option<"mo-sql" | "raw">;
  },
) =>
  Effect.gen(function* () {
    if (
      config.allowImport &&
      !NodeFs.statSync(config.path, { throwIfNoEntry: false })?.isDirectory()
    ) {
      return yield* Effect.fail(
        new UsageError("--allow-import requires a SQL project directory."),
      );
    }
    const engine = SqlEngine.make({
      readWrite: config.readWrite || undefined,
      allowImport: config.allowImport || undefined,
      scratchEngine: Option.getOrUndefined(config.scratchEngine),
      dataEngine: Option.getOrUndefined(config.dataEngine),
      cellFormat: Option.getOrUndefined(config.cellFormat),
    });

    yield* runServe("sql", config, hostOf(engine, config.path));
  });

/** `mori serve hurl`, with the settings of its requests. */
export const hurl = (config: ServeCommonValues & HttpFlagValues) =>
  Effect.gen(function* () {
    const http = yield* runAsync(() => Promise.resolve(httpSettings(config)));

    yield* runServe("hurl", config, hostOf(HurlEngine.make(http), config.path));
  });

/** `mori serve <kind>` for an engine whose host takes no flags of its own. */
export const engine = (declared: Engine.Engine, config: ServeCommonValues) =>
  runServe(declared.kind, config, hostOf(declared, config.path));

/** `mori serve compose`. */
export const compose = (
  config: ServeCommonValues &
    HttpFlagValues & {
      readonly onCellChange: Option.Option<"autorun" | "lazy">;
      readonly python: Option.Option<string>;
      readonly grants: ReadonlyArray<string>;
    },
) =>
  Effect.gen(function* () {
    const grants = yield* runAsync(() => Sources.granted(config.grants));
    const http = yield* runAsync(() => Promise.resolve(httpSettings(config)));

    for (const engine of Engines.engines) {
      const load = engine.load;
      const absent = load === undefined ? undefined : lacking(yield* runAsync(load));

      if (absent !== undefined) {
        process.stderr.write(
          paint(
            "dim",
            `%%${engine.kind} cells are off because ${absent.program} is not installed. ${absent.hint}\n`,
          ),
        );
      }
    }
    // Only a composite needs all the engines, which take a while to load.
    const { ComposeHost } = yield* runAsync(() => import("@mori/compose"));

    yield* runServe(
      "compose",
      config,
      Effect.succeed(
        ComposeHost.layer({
          root: NodePath.resolve(config.path),
          engines: composeEngines(http),
          python: composePython(Option.getOrUndefined(config.python)),
          onCellChange: Option.getOrUndefined(config.onCellChange),
          grants,
        }),
      ),
    );
  });
