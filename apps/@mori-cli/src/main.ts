#!/usr/bin/env bun
/**
 * The `mori` command, which serves hosts and inspects, watches, queries, and audits
 * the workspaces of any host on this machine.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { ComposeHost, Engines } from "@mori/compose";
import type * as Host from "@mori/core/Host";
import type * as Gateway from "@mori/gateway/Gateway";
import { JsHost } from "@mori/js";
import { checkSqliteNode, SqlHost } from "@mori/sql";
import type { CellFormat } from "@mori/sql";
import { Cause, Effect, Exit, Fiber } from "effect";
import type { Layer, Scope } from "effect";
import * as Sources from "./Sources.ts";
import * as Commands from "./Commands.ts";
import { UsageError } from "./Connect.ts";
import * as Examples from "./Examples.ts";
import * as Marimo from "./Marimo.ts";
import { serveHost } from "./Serve.ts";
import * as Signals from "./Signals.ts";
import * as Web from "./Web.ts";
import { paint } from "./Terminal.ts";

/** Options parsed from `mori serve` flags that an engine may read. */
export interface BuildOptions {
  readonly grants?: ReadonlyArray<ComposeHost.Grant> | undefined;
  readonly readWrite?: boolean | undefined;
  readonly cellFormat?: CellFormat | undefined;
  readonly onCellChange?: "autorun" | "lazy" | undefined;
}

/** An engine `mori serve <engine> <path>` can run. */
export interface Engine {
  readonly description: string;
  /** Builds the host for a path, such as a database file or a notebook directory. */
  readonly build: (
    path: string,
    options: BuildOptions,
  ) => Layer.Layer<Host.Service, unknown>;
}

const sqlTarget = (path: string) =>
  NodeFs.existsSync(path) && NodeFs.statSync(path).isDirectory()
    ? { directory: path }
    : { files: [path] };

/** The engines `mori serve` offers. */
export const engines = new Map<string, Engine>([
  [
    "sql",
    {
      description: "DuckDB and SQLite databases as reactive computation graphs",
      build: (path, options) =>
        SqlHost.layer({
          ...sqlTarget(NodePath.resolve(path)),
          readWrite: options.readWrite,
          cellFormat: options.cellFormat,
        }),
    },
  ],
  [
    "js",
    {
      description: "JavaScript notebooks evaluated in a worker",
      build: (path) => JsHost.layer({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "compose",
    {
      description:
        "Composite notebooks whose cells run in DuckDB and JavaScript as one graph",
      build: (path, options) =>
        ComposeHost.layer({
          root: NodePath.resolve(path),
          engines: [Engines.sql(), Engines.js()],
          onCellChange: options.onCellChange,
          grants: options.grants,
        }),
    },
  ],
]);

const engineNames = [...engines.keys()].join("|");

const usage = `mori serves marimo hosts and works with the notebooks they serve.

Usage
  mori demo [dir]                            serve example SQL, JavaScript, composite, and Python hosts in the browser
  mori web                                   open every host on this machine in the browser
  mori serve <${engineNames}> <path>              serve a host's API and publish its record
  mori examples [dir]                        write the example databases and notebooks
  mori hosts                                 list running hosts and their notebooks
  mori inspect [notebook]                    print the computation graph and freshness
  mori watch [notebook]                      stream live events until Ctrl-C
  mori query <notebook> <sql-or-code>        write a query cell, run it, print the result
  mori audit [notebook]                      run the auditor agent and print its report

Connection flags
  --url <url>        a host's API URL or origin, instead of local discovery
  --token <token>    the host's bearer token

Command flags
  query   --cell <id>  --no-start
  audit   --no-run  --start  --no-patch
  serve   --port <n>  --token <t>  --cors-origin <origin> (repeatable)  --no-discovery
          sql only: --read-write  --cell-format <mo-sql|raw>
          compose only: --on-cell-change <autorun|lazy>
  web     --port <n>  --key <launch-key>  --public-origin <origin> (repeatable)
          --no-discovery  --web <dir> (a built web app, default apps/@mori-web/dist)
  demo    the web flags, and --marimo <checkout> to add marimo's Python host
          (defaults to $MARIMO_CHECKOUT)
`;

const options = {
  grant: { type: "string", multiple: true },
  url: { type: "string" },
  token: { type: "string" },
  cell: { type: "string" },
  start: { type: "boolean" },
  "no-start": { type: "boolean" },
  "no-run": { type: "boolean" },
  "no-patch": { type: "boolean" },
  port: { type: "string" },
  "read-write": { type: "boolean" },
  "cell-format": { type: "string" },
  "on-cell-change": { type: "string" },
  "cors-origin": { type: "string", multiple: true },
  "no-discovery": { type: "boolean" },
  key: { type: "string" },
  "public-origin": { type: "string", multiple: true },
  marimo: { type: "string" },
  web: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const parseStrict = (argv: ReadonlyArray<string>) =>
  NodeUtil.parseArgs({
    args: [...argv],
    options,
    allowPositionals: true,
    strict: true,
  });

/** Parses flags, reporting an unknown or malformed flag as a usage error. */
const parse = (argv: ReadonlyArray<string>) => {
  try {
    return parseStrict(argv);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};

type Values = ReturnType<typeof parse>["values"];

async function examples(target: string | undefined) {
  const paths = await Examples.write(target ?? "mori-examples");
  process.stdout.write(
    [
      `${paint("bold", "mori")} examples`,
      `  sql     ${paths.sql}`,
      `  js      ${paths.js}`,
      `  python  ${paths.python}`,
      `  compose ${paths.compose}`,
      "",
    ].join("\n"),
  );
}

/** The built web app the flags name, or a usage error telling how to build it. */
function webBuild(values: Values) {
  const web = Web.built(
    values.web === undefined ? undefined : NodePath.resolve(values.web),
  );

  if (web === undefined) {
    throw new UsageError(
      values.web === undefined
        ? "Build the web app first: bun run --cwd apps/@mori-web build"
        : `No index.html in ${values.web}.`,
    );
  }

  return web;
}

/** Runs a scoped program until Ctrl-C or SIGTERM closes its scope. */
async function untilSignal(
  command: string,
  program: Effect.Effect<never, unknown, Scope.Scope>,
) {
  const fiber = Effect.runFork(program.pipe(Effect.scoped));
  const done = new AbortController();
  void Signals.shutdown(done.signal).then(() =>
    Effect.runPromise(Fiber.interrupt(fiber)),
  );
  const exit = await Effect.runPromise(Fiber.await(fiber));
  done.abort();

  if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
    throw new UsageError(`mori ${command} stopped: ${Cause.pretty(exit.cause)}`);
  }
}

function portOf(values: Values, fallback: number) {
  const port = values.port === undefined ? fallback : Number(values.port);

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new UsageError(`--port takes a port number, not ${String(values.port)}.`);
  }

  return port;
}

async function serve(
  values: Values,
  name: string | undefined,
  path: string | undefined,
) {
  const engine = name === undefined ? undefined : engines.get(name);

  if (engine === undefined || path === undefined) {
    throw new UsageError(`Usage: mori serve <${engineNames}> <path>`);
  }

  const cellFormat = values["cell-format"];

  if (cellFormat !== undefined && cellFormat !== "mo-sql" && cellFormat !== "raw") {
    throw new UsageError(`--cell-format must be "mo-sql" or "raw", not ${cellFormat}.`);
  }

  const onCellChange = values["on-cell-change"];

  if (
    onCellChange !== undefined &&
    onCellChange !== "autorun" &&
    onCellChange !== "lazy"
  ) {
    throw new UsageError(
      `--on-cell-change must be "autorun" or "lazy", not ${onCellChange}.`,
    );
  }

  const grants = await Sources.granted(values.grant ?? []);
  const port = portOf(values, 2718);
  await untilSignal(
    "serve",
    Effect.gen(function* () {
      const served = yield* serveHost({
        host: engine.build(path, {
          readWrite: values["read-write"],
          cellFormat,
          onCellChange,
          grants,
        }),
        port,
        token: values.token,
        origins: values["cors-origin"],
        discovery: values["no-discovery"] !== true,
        name: `mori-${name}`,
      });
      process.stdout.write(
        [
          `${paint("bold", "mori")} serving the ${name} host`,
          "",
          `  api    ${served.api}`,
          `  token  ${served.token}`,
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
}

async function web(values: Values) {
  const port = portOf(values, 2780);
  const web = webBuild(values);
  await untilSignal(
    "web",
    Effect.gen(function* () {
      const served = yield* Web.serve({
        port,
        web,
        launchKey: values.key,
        publicOrigins: values["public-origin"],
        discover: values["no-discovery"] !== true,
      });

      process.stdout.write(
        [
          `${paint("bold", "mori")} web`,
          "",
          Web.describe(served),
          "",
          paint("dim", "Ctrl-C to stop"),
          "",
        ].join("\n"),
      );

      return yield* Effect.never;
    }),
  );
}

async function demo(values: Values, target: string | undefined) {
  const port = portOf(values, 2780);
  const web = webBuild(values);
  try {
    checkSqliteNode();
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const paths = await Examples.write(target ?? "mori-examples");
  const fromEnv = process.env.MARIMO_CHECKOUT;
  const checkout = values.marimo ?? (fromEnv === "" ? undefined : fromEnv);
  await untilSignal(
    "demo",
    Effect.gen(function* () {
      const sql = yield* serveHost({
        host: SqlHost.layer({ directory: paths.sql }),
        port: 0,
        name: "mori-sql",
      });
      const js = yield* serveHost({
        host: JsHost.layer({ root: paths.js }),
        port: 0,
        name: "mori-js",
      });
      const sqlGrant: ComposeHost.Grant = {
        name: "mori-sql",
        engine: "sql",
        url: sql.api,
        token: sql.token,
        operations: ["mori.value.read"],
        paths: [
          NodeFs.realpathSync(NodePath.join(paths.sql, "ecommerce_analytics.duckdb")),
        ],
      };
      const jsGrant: ComposeHost.Grant = {
        name: "mori-js",
        engine: "js",
        url: js.api,
        token: js.token,
        operations: ["mori.value.read"],
        paths: [NodeFs.realpathSync(NodePath.join(paths.js, "pricing.js"))],
      };
      yield* Effect.promise(() =>
        Promise.all([
          Sources.seed(sqlGrant, "ecommerce_analytics.duckdb", [
            "rel-analytics.customer_ltv_segments",
          ]),
          Sources.seed(jsGrant, "pricing.js", ["growth", "churn", "months"]),
        ]),
      );
      const compose = yield* serveHost({
        host: ComposeHost.layer({
          root: paths.compose,
          grants: [sqlGrant, jsGrant],
          engines: [Engines.sql(), Engines.js()],
        }),
        port: 0,
        name: "mori-compose",
      });
      const hosts: Array<Gateway.ManagedHost> = [
        {
          id: "sql",
          name: "DuckDB + SQLite",
          url: sql.api,
          token: sql.token,
          engine: "sql",
          description: "Databases whose tables, views, and queries form the graph",
        },
        {
          id: "js",
          name: "JavaScript",
          url: js.api,
          token: js.token,
          engine: "js",
          description: "Notebooks evaluated reactively in a worker thread",
        },
        {
          id: "compose",
          name: "Composite",
          url: compose.api,
          token: compose.token,
          engine: "compose",
          description: "Notebooks whose DuckDB and JavaScript cells form one graph",
        },
      ];

      if (checkout !== undefined) {
        hosts.push(
          yield* Marimo.serve({
            checkout: NodePath.resolve(checkout),
            notebooks: paths.python,
          }),
        );
      }

      const served = yield* Web.serve({
        port,
        web,
        launchKey: values.key,
        publicOrigins: values["public-origin"],
        hosts,
        discover: values["no-discovery"] !== true,
      });
      process.stdout.write(
        [
          `${paint("bold", "mori")} demo`,
          "",
          ...hosts.map((host) => `  ${host.engine.padEnd(8)}${host.url}`),
          checkout === undefined
            ? paint(
                "dim",
                "  python skipped: pass --marimo <checkout> or set MARIMO_CHECKOUT",
              )
            : "",
          "",
          Web.describe(served),
          "",
          paint("dim", "Ctrl-C to stop"),
          "",
        ].join("\n"),
      );

      return yield* Effect.never;
    }),
  );
}

async function main(argv: ReadonlyArray<string>) {
  const { values, positionals } = parse(argv);
  const [command, ...rest] = positionals;
  const flags = { url: values.url, token: values.token };

  if (values.help || command === undefined || command === "help") {
    process.stdout.write(usage);

    return;
  }

  switch (command) {
    case "hosts":
      return Commands.hosts(flags);
    case "inspect":
      return Commands.inspect(flags, rest[0]);
    case "watch":
      return Commands.watch(flags, rest[0]);
    case "query": {
      const [workspace, ...text] = rest;

      if (workspace === undefined || text.length === 0) {
        throw new UsageError("Usage: mori query <workspace> <sql-or-code>");
      }

      return Commands.query(
        { ...flags, cell: values.cell, start: values["no-start"] !== true },
        workspace,
        text.join(" "),
      );
    }

    case "audit":
      return Commands.audit(
        {
          ...flags,
          run: values["no-run"] !== true,
          start: values.start === true,
          patch: values["no-patch"] !== true,
        },
        rest[0],
      );
    case "examples":
      return examples(rest[0]);
    case "serve":
      return serve(values, rest[0], rest[1]);
    case "web":
      return web(values);
    case "demo":
      return demo(values, rest[0]);
    default:
      throw new UsageError(`Unknown command ${command}. Run \`mori help\`.`);
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    const usageError = error instanceof UsageError;
    process.stderr.write(
      `${paint("red", "mori:")} ${usageError ? error.message : Cause.pretty(Cause.die(error))}\n`,
    );
    process.exit(1);
  }
}
