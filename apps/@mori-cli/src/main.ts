#!/usr/bin/env bun
/**
 * The `mori` command, which serves hosts and inspects, watches, queries, and audits
 * the workspaces of any host on this machine.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodeFiles from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as AgentMcp from "@mori/agent/Mcp";
import * as AgentShell from "@mori/agent/Shell";
import { ComposeHost, Engines, Marimo } from "@mori/compose";
import { stateDir } from "@mori/protocol/Discovery";
import type * as Host from "@mori/core/Host";
import type * as Gateway from "@mori/gateway/Gateway";
import { Hurl, HurlHost, writeExamples as writeHurlExamples } from "@mori/hurl";
import { JsHost } from "@mori/js";
import { LuaHost, writeExamples as writeLuaExamples } from "@mori/lua";
import { MalloyHost, writeExamples as writeMalloyExamples } from "@mori/malloy";
import { checkSqliteNode, SqlHost } from "@mori/sql";
import type { CellFormat } from "@mori/sql";
import { Cause, Effect, Exit, Fiber, Layer, Redacted } from "effect";
import type { Scope } from "effect";
import * as Sources from "./Sources.ts";
import * as Commands from "./Commands.ts";
import type * as Connect from "./Connect.ts";
import { UsageError } from "./Connect.ts";
import * as Examples from "./Examples.ts";
import { serveHost } from "./Serve.ts";
import * as Signals from "./Signals.ts";
import * as Web from "./Web.ts";
import { paint, terminalText } from "./Terminal.ts";

/** Options parsed from `mori serve` flags that an engine may read. */
export interface BuildOptions {
  readonly grants?: ReadonlyArray<ComposeHost.Grant> | undefined;
  readonly readWrite?: boolean | undefined;
  readonly allowImport?: boolean | undefined;
  readonly scratchEngine?: "duckdb" | "sqlite" | undefined;
  readonly dataEngine?: "duckdb" | "sqlite" | undefined;
  readonly cellFormat?: CellFormat | undefined;
  readonly onCellChange?: "autorun" | "lazy" | undefined;
  /** A marimo checkout whose `marimo edit` runs a composite host's Python cells. */
  readonly python?: string | undefined;
  /** What HTTP cells may reach and read, for the Hurl host and `%%hurl` cells. */
  readonly http?: Engines.HurlOptions | undefined;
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

/**
 * A composite host's engines, with Python when a marimo checkout is given and HTTP when
 * Hurl is installed.
 */
const composeEngines = (python: string | undefined, http: Engines.HurlOptions = {}) => [
  Engines.sql(),
  ...(python === undefined
    ? []
    : [Engines.python({ checkout: NodePath.resolve(python) })]),
  Engines.js(),
  Engines.lua(),
  Engines.malloy(),
  ...(Hurl.find() === undefined ? [] : [Engines.hurl(http)]),
];

/** The engines `mori serve` offers. */
export const engines = new Map<string, Engine>([
  [
    "sql",
    {
      description: "SQL databases and tabular data as reactive computation graphs",
      build: (path, options) =>
        SqlHost.layer({
          ...sqlTarget(NodePath.resolve(path)),
          readWrite: options.readWrite,
          allowImport: options.allowImport,
          scratchEngine: options.scratchEngine,
          dataEngine: options.dataEngine,
          cellFormat: options.cellFormat,
        }),
    },
  ],
  [
    "js",
    {
      description: "JavaScript documents evaluated in a worker",
      build: (path) => JsHost.layer({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "lua",
    {
      description: "Lua documents with live inputs and drawings, evaluated in a worker",
      build: (path) => LuaHost.layer({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "malloy",
    {
      description: "Malloy documents and models whose queries run on DuckDB",
      build: (path) => MalloyHost.layer({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "hurl",
    {
      description: "HTTP requests written in Hurl, whose captures feed later requests",
      build: (path, options) =>
        HurlHost.layer({ ...options.http, root: NodePath.resolve(path) }),
    },
  ],
  [
    "compose",
    {
      description:
        "Composite documents whose cells run in DuckDB, Malloy, Python, JavaScript, Lua, and Hurl as one graph",
      build: (path, options) =>
        ComposeHost.layer({
          root: NodePath.resolve(path),
          engines: composeEngines(options.python, options.http),
          onCellChange: options.onCellChange,
          grants: options.grants,
        }),
    },
  ],
]);

const engineNames = [...engines.keys()].join("|");

const usage = `mori serves marimo hosts and works with the documents they serve.

Usage
  mori mcp                                   serve every host's documents to an agent over MCP on stdio
  mori agent [tool] [json]                   call the same tools from a shell, JSON in and JSON out
  mori demo [dir]                            serve example SQL, JavaScript, Lua, Malloy, Hurl, composite, and Python hosts in the browser
  mori web                                   open every host on this machine in the browser
  mori serve <${engineNames}> <path>              serve a host's API and publish its record
  mori examples [dir]                        write the example databases and documents
  mori hosts                                 list running hosts and their documents
  mori inspect [document]                    print the computation graph and freshness
  mori watch [document]                      stream live events until Ctrl-C
  mori query <document> <sql-or-code>        write a query cell, run it, print the result
  mori audit [document]                      run the auditor agent and print its report

Connection flags
  --url <url>        a host's API URL or origin, instead of local discovery
  --token-file <path>  read the host's bearer token from a file

Agent flags
  mcp, agent  --host <id> (repeatable, only these hosts)  --name <name> (shown to people)

Command flags
  query   --cell <id>  --no-start
  audit   --no-run  --start  --no-patch
  serve   --port <n>  --token-file <path>  --print-token  --cors-origin <origin> (repeatable)  --no-discovery
          sql only: --read-write  --cell-format <mo-sql|raw>
                    --allow-import (enable browser uploads to a directory)
                    --scratch-engine <duckdb|sqlite> (new scratch documents, default duckdb)
                    --data-engine <duckdb|sqlite> (serve tabular data, defaults to scratch engine)
          compose only: --on-cell-change <autorun|lazy>  --python <marimo checkout>
          --grant <host:project-relative-path> (repeatable)
          hurl and compose: --variable <name=value> (repeatable, a value every HTTP cell reads)
                    --secret <ENV_NAME> (repeatable, a secret read from the environment)
                    --allow <url-prefix> (repeatable, the URLs requests may reach, default any)
                    --host-files (let [Options] such as cacert and netrc-file read host files)
                    --timeout <seconds> (per request, default 30)
  web     --port <n>  --key-file <path>  --print-launch-link  --public-origin <origin> (repeatable)
          --no-discovery  --web <dir> (a built web app, default apps/@mori-web/dist)
  demo    the web flags, the hurl and compose flags, and --marimo <checkout> to add
          marimo's Python host and run the composite host's Python cells (defaults to
          $MARIMO_CHECKOUT). HTTP cells read each host's API as <engine>_api and its
          token as the secret <engine>_token, and GitHub's API as github with the
          secret github_auth, which sends $GITHUB_TOKEN when it is set

  --no-discovery on serve suppresses host records. On web and demo it stops
  the gateway from scanning for hosts. Demo hosts still publish records.
  Credential files must be owned by you, with no group or other permissions.
`;

const options = {
  grant: { type: "string", multiple: true },
  url: { type: "string" },
  "token-file": { type: "string" },
  "print-token": { type: "boolean" },
  cell: { type: "string" },
  start: { type: "boolean" },
  "no-start": { type: "boolean" },
  "no-run": { type: "boolean" },
  "no-patch": { type: "boolean" },
  port: { type: "string" },
  "read-write": { type: "boolean" },
  "allow-import": { type: "boolean" },
  "scratch-engine": { type: "string" },
  "data-engine": { type: "string" },
  "cell-format": { type: "string" },
  "on-cell-change": { type: "string" },
  "cors-origin": { type: "string", multiple: true },
  "no-discovery": { type: "boolean" },
  "key-file": { type: "string" },
  "print-launch-link": { type: "boolean" },
  "public-origin": { type: "string", multiple: true },
  marimo: { type: "string" },
  python: { type: "string" },
  variable: { type: "string", multiple: true },
  secret: { type: "string", multiple: true },
  allow: { type: "string", multiple: true },
  "host-files": { type: "boolean" },
  timeout: { type: "string" },
  web: { type: "string" },
  host: { type: "string", multiple: true },
  name: { type: "string" },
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

const connectionFlags = ["url", "token-file"];
const webFlags = [
  "port",
  "key-file",
  "print-launch-link",
  "public-origin",
  "no-discovery",
  "web",
];
const commands = new Map<
  string,
  { flags: ReadonlyArray<string>; min: number; max: number }
>([
  ["help", { flags: [], min: 0, max: 0 }],
  ["mcp", { flags: [...connectionFlags, "host", "name"], min: 0, max: 0 }],
  ["agent", { flags: [...connectionFlags, "host", "name"], min: 0, max: Infinity }],
  ["hosts", { flags: connectionFlags, min: 0, max: 0 }],
  ["inspect", { flags: connectionFlags, min: 0, max: 1 }],
  ["watch", { flags: connectionFlags, min: 0, max: 1 }],
  ["query", { flags: [...connectionFlags, "cell", "no-start"], min: 2, max: Infinity }],
  [
    "audit",
    { flags: [...connectionFlags, "no-run", "start", "no-patch"], min: 0, max: 1 },
  ],
  ["examples", { flags: [], min: 0, max: 1 }],
  [
    "serve",
    {
      flags: [
        "port",
        "token-file",
        "print-token",
        "cors-origin",
        "no-discovery",
        "read-write",
        "allow-import",
        "scratch-engine",
        "data-engine",
        "cell-format",
        "on-cell-change",
        "python",
        "grant",
        "variable",
        "secret",
        "allow",
        "host-files",
        "timeout",
      ],
      min: 2,
      max: 2,
    },
  ],
  ["web", { flags: webFlags, min: 0, max: 0 }],
  [
    "demo",
    {
      flags: [
        ...webFlags,
        "marimo",
        "variable",
        "secret",
        "allow",
        "host-files",
        "timeout",
      ],
      min: 0,
      max: 1,
    },
  ],
]);

function validate(command: string, args: ReadonlyArray<string>, values: Values) {
  const spec = commands.get(command);

  if (spec === undefined) {
    throw new UsageError(`Unknown command ${command}. Run \`mori help\`.`);
  }

  for (const flag of Object.keys(values)) {
    if (flag !== "help" && !spec.flags.includes(flag)) {
      throw new UsageError(`mori ${command} does not accept --${flag}.`);
    }
  }

  if (command === "serve") {
    for (const [flag, engine] of [
      ["read-write", "sql"],
      ["allow-import", "sql"],
      ["scratch-engine", "sql"],
      ["data-engine", "sql"],
      ["cell-format", "sql"],
      ["on-cell-change", "compose"],
      ["grant", "compose"],
    ] as const) {
      if (values[flag] !== undefined && args[0] !== engine) {
        throw new UsageError(`--${flag} applies to mori serve ${engine}.`);
      }
    }
    for (const flag of [
      "variable",
      "secret",
      "allow",
      "host-files",
      "timeout",
    ] as const) {
      if (values[flag] !== undefined && args[0] !== "hurl" && args[0] !== "compose") {
        throw new UsageError(
          `--${flag} applies to mori serve hurl and mori serve compose.`,
        );
      }
    }
  }

  if (
    spec.flags.includes("url") &&
    values["token-file"] !== undefined &&
    values.url === undefined
  ) {
    throw new UsageError("--token-file requires --url on client commands.");
  }

  if (args.length < spec.min || args.length > spec.max) {
    throw new UsageError(
      `Wrong number of arguments for mori ${command}. Run \`mori help\`.`,
    );
  }
}

async function credential(values: Values, flag: "token-file" | "key-file") {
  const path = values[flag];

  if (path === undefined) {
    return undefined;
  }

  try {
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFs.constants;
    const file = await NodeFiles.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0
      ) {
        throw new UsageError(
          `--${flag} requires a regular file you own with no group or other permissions. Use chmod 600.`,
        );
      }

      const secret = (await file.readFile("utf8")).trim();
      if (secret === "" || /[\r\n]/.test(secret)) {
        throw new UsageError(`--${flag} requires a file containing one nonempty line.`);
      }
      return secret;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    throw new UsageError(
      `Could not open the credential file for --${flag}. Use a private regular file.`,
    );
  }
}

/** Where the Lua examples live, beside the other engines' examples. */
const luaExamples = (paths: Examples.Layout) =>
  writeLuaExamples(NodePath.join(NodePath.dirname(paths.js), "lua"));

/** Where the Hurl examples live, beside the other engines' examples. */
const hurlExamples = (paths: Examples.Layout) =>
  writeHurlExamples(NodePath.join(NodePath.dirname(paths.js), "hurl"));

/** Where the Malloy project lives, beside the other engines' examples. */
const malloyExamples = (paths: Examples.Layout) =>
  writeMalloyExamples(NodePath.join(NodePath.dirname(paths.js), "malloy"));

async function examples(target: string | undefined) {
  const paths = await Examples.write(target ?? "mori-examples");
  const lua = await luaExamples(paths);
  const malloy = await malloyExamples(paths);
  const hurl = await hurlExamples(paths);
  process.stdout.write(
    [
      `${paint("bold", "mori")} examples`,
      `  sql     ${paths.sql}`,
      `  js      ${paths.js}`,
      `  lua     ${lua}`,
      `  malloy  ${malloy}`,
      `  hurl    ${hurl}`,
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

/** Runs a scoped program until it ends or Ctrl-C or SIGTERM closes its scope. */
async function untilSignal(
  command: string,
  program: Effect.Effect<unknown, unknown, Scope.Scope>,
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

/** A `--variable` value as Hurl infers its type: a boolean, null, a number, or text. */
function inferred(text: string) {
  if (text === "true" || text === "false") {
    return text === "true";
  }
  if (text === "null") {
    return null;
  }
  return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** Reads the HTTP flags, taking each `--secret` from the environment variable it names. */
function httpSettings(values: Values): Engines.HurlOptions {
  const variables = Object.fromEntries(
    (values.variable ?? []).map((entry) => {
      const at = entry.indexOf("=");

      if (at <= 0) {
        throw new UsageError(`--variable takes name=value, not ${entry}.`);
      }
      return [entry.slice(0, at), inferred(entry.slice(at + 1))];
    }),
  );
  const secrets = Object.fromEntries(
    (values.secret ?? []).map((name) => {
      const value = process.env[name];

      if (value === undefined || value === "") {
        throw new UsageError(
          `--secret ${name} reads the environment variable ${name}, which is not set.`,
        );
      }
      return [name, Redacted.make(value)];
    }),
  );
  const timeout = values.timeout === undefined ? undefined : Number(values.timeout);

  if (timeout !== undefined && !(timeout > 0)) {
    throw new UsageError(`--timeout takes a number of seconds, not ${values.timeout}.`);
  }
  return {
    variables,
    secrets,
    allow: values.allow,
    hostFiles: values["host-files"] === true,
    timeout: timeout === undefined ? undefined : `${timeout} seconds`,
  };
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

  const scratchEngine = values["scratch-engine"];

  if (
    scratchEngine !== undefined &&
    scratchEngine !== "duckdb" &&
    scratchEngine !== "sqlite"
  ) {
    throw new UsageError("--scratch-engine takes duckdb or sqlite.");
  }

  const dataEngine = values["data-engine"];
  if (dataEngine !== undefined && dataEngine !== "duckdb" && dataEngine !== "sqlite") {
    throw new UsageError("--data-engine takes duckdb or sqlite.");
  }
  if (values["allow-import"] === true && sqlTarget(path).directory === undefined) {
    throw new UsageError("--allow-import requires a SQL project directory.");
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
  const http = httpSettings(values);

  if ((name === "hurl" || name === "compose") && Hurl.find() === undefined) {
    if (name === "hurl") {
      throw new UsageError(`mori serve hurl needs Hurl. ${Hurl.installHint}`);
    }
    process.stderr.write(
      paint(
        "dim",
        `%%hurl cells are off because Hurl is not installed. ${Hurl.installHint}\n`,
      ),
    );
  }
  const port = portOf(values, 2718);
  const token = await credential(values, "token-file");
  await untilSignal(
    "serve",
    Effect.gen(function* () {
      const served = yield* serveHost({
        host: engine.build(path, {
          readWrite: values["read-write"],
          allowImport: values["allow-import"],
          scratchEngine,
          dataEngine,
          cellFormat,
          onCellChange,
          grants,
          python: values.python,
          http,
        }),
        port,
        token,
        origins: values["cors-origin"],
        discovery: values["no-discovery"] !== true,
        name: `mori-${name}`,
      });
      process.stdout.write(
        [
          `${paint("bold", "mori")} serving the ${name} host`,
          "",
          `  api    ${served.api}`,
          ...(values["print-token"] === true ? [`  token  ${served.token}`] : []),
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
  const launchKey = await credential(values, "key-file");
  await untilSignal(
    "web",
    Effect.gen(function* () {
      const served = yield* Web.serve({
        port,
        web,
        launchKey,
        publicOrigins: values["public-origin"],
        discover: values["no-discovery"] !== true,
      });

      process.stdout.write(
        [
          `${paint("bold", "mori")} web`,
          "",
          Web.describe(served, values["print-launch-link"] === true),
          "",
          paint("dim", "Ctrl-C to stop"),
          "",
        ].join("\n"),
      );

      return yield* Effect.never;
    }),
  );
}

/**
 * What the demo's HTTP cells read: each host's API as `<engine>_api` and its token as
 * the secret `<engine>_token`, GitHub's REST API as `github`, and as `github_auth` the
 * `Authorization` value that carries `GITHUB_TOKEN`, a secret, or an empty value, which
 * GitHub reads as anonymous, when the environment has no token. `flags` come last, so
 * a `--variable` or `--secret` replaces a name the demo binds.
 */
function demoHttp(
  hosts: ReadonlyArray<
    readonly [string, { readonly api: string; readonly token: string }]
  >,
  flags: Engines.HurlOptions,
): Engines.HurlOptions {
  const token = process.env.GITHUB_TOKEN;
  const bound = {
    variables: new Map<string, NonNullable<Engines.HurlOptions["variables"]>[string]>(),
    secrets: new Map<string, Redacted.Redacted<string>>(),
  };

  for (const [name, host] of hosts) {
    bound.variables.set(`${name}_api`, host.api);
    bound.secrets.set(`${name}_token`, Redacted.make(host.token));
  }
  bound.variables.set("github", "https://api.github.com");
  if (token === undefined || token === "") {
    bound.variables.set("github_auth", "");
  } else {
    bound.secrets.set("github_auth", Redacted.make(`Bearer ${token}`));
  }
  for (const [name, value] of Object.entries(flags.variables ?? {})) {
    bound.secrets.delete(name);
    bound.variables.set(name, value);
  }
  for (const [name, value] of Object.entries(flags.secrets ?? {})) {
    bound.variables.delete(name);
    bound.secrets.set(name, value);
  }
  return {
    ...flags,
    variables: Object.fromEntries(bound.variables),
    secrets: Object.fromEntries(bound.secrets),
  };
}

async function demo(values: Values, target: string | undefined) {
  const port = portOf(values, 2780);
  const web = webBuild(values);
  const launchKey = await credential(values, "key-file");
  try {
    checkSqliteNode();
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }

  const paths = await Examples.write(target ?? "mori-examples");
  const lua = await luaExamples(paths);
  const malloy = await malloyExamples(paths);
  const hurl = await hurlExamples(paths);
  const hurlInstalled = Hurl.find() !== undefined;
  const fromEnv = process.env.MARIMO_CHECKOUT;
  const checkout = values.marimo ?? (fromEnv === "" ? undefined : fromEnv);
  await untilSignal(
    "demo",
    Effect.gen(function* () {
      const python =
        checkout === undefined
          ? undefined
          : yield* Marimo.serve({
              checkout: NodePath.resolve(checkout),
              notebooks: paths.python,
            }).pipe(Effect.forkScoped);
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
      const luaHost = yield* serveHost({
        host: LuaHost.layer({ root: lua }),
        port: 0,
        name: "mori-lua",
      });
      const malloyHost = yield* serveHost({
        host: MalloyHost.layer({ root: malloy }),
        port: 0,
        name: "mori-malloy",
      });
      const marimo = python === undefined ? undefined : yield* Fiber.join(python);
      const http = demoHttp(
        [
          ["sql", sql],
          ["js", js],
          ["lua", luaHost],
          ["malloy", malloyHost],
          ...(marimo === undefined
            ? []
            : [["marimo", { api: marimo.url, token: marimo.token }] as const]),
        ],
        httpSettings(values),
      );
      const hurlHost = hurlInstalled
        ? yield* serveHost({
            host: HurlHost.layer({ ...http, root: hurl }),
            port: 0,
            name: "mori-hurl",
          })
        : undefined;
      const sources: Array<{
        grant: ComposeHost.Grant;
        file: string;
        cells: ReadonlyArray<string> | "all";
      }> = [];
      const missing: Array<string> = [];
      const source = (
        engine: ComposeHost.Grant["engine"],
        connection: Pick<ComposeHost.Grant, "name" | "url" | "token">,
        root: string,
        file: string,
        cells: ReadonlyArray<string> | "all",
        neededBy: string,
      ) => {
        const path = NodePath.join(root, file);
        if (!NodeFs.lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
          missing.push(`  Missing ${path}. Required by ${neededBy}.`);
          return;
        }
        const grant: ComposeHost.Grant = {
          ...connection,
          engine,
          operations: [engine === "python" ? "runtime.execute" : "mori.value.read"],
          paths: [path],
        };
        sources.push({ grant, file, cells });
      };
      const store = { name: "mori-sql", url: sql.api, token: sql.token };
      source(
        "sql",
        store,
        paths.sql,
        "city_bikes.duckdb",
        ["rel-main.trips", "rel-main.stations", "rel-main.daily_demand"],
        "rides.mori",
      );
      source(
        "sql",
        store,
        paths.sql,
        "ecommerce_analytics.duckdb",
        ["rel-analytics.customer_ltv_segments", "rel-shop.orders"],
        "members.mori and checkout.mori",
      );
      source(
        "sql",
        store,
        paths.sql,
        "research_graph.sqlite",
        ["papers", "venues", "authorships", "authors", "institutions"].map(
          (table) => "rel-main." + table,
        ),
        "conference.mori and marimo.mori",
      );
      source(
        "js",
        { name: "mori-js", url: js.api, token: js.token },
        paths.js,
        "pricing.js",
        ["growth", "churn", "months", "economics"],
        "members.mori, its consumer checkout.mori, conference.mori, and marimo.mori",
      );
      const shop = {
        name: "mori-malloy",
        url: malloyHost.api,
        token: malloyHost.token,
      };
      source(
        "malloy",
        shop,
        malloy,
        "shop.malloynb",
        ["regulars"],
        "coffee.mori, conference.mori, and marimo.mori",
      );
      source(
        "malloy",
        shop,
        malloy,
        "models/catalog.malloy",
        ["products"],
        "conference.mori",
      );
      source(
        "lua",
        { name: "mori-lua", url: luaHost.api, token: luaHost.token },
        lua,
        "automata.lua",
        ["rule"],
        "conference.mori and marimo.mori",
      );
      if (hurlHost !== undefined) {
        // The tour creates, runs, and deletes a document on the JavaScript host, and
        // marimo.mori links the value it read back.
        source(
          "hurl",
          { name: "mori-hurl", url: hurlHost.api, token: hurlHost.token },
          hurl,
          "protocol.hurl",
          ["create", "write", "start", "run", "value", "stop", "delete"],
          "marimo.mori",
        );
      }
      if (marimo !== undefined) {
        const reference = { name: "marimo", url: marimo.url, token: marimo.token };
        source(
          "python",
          reference,
          paths.python,
          "queueing.py",
          "all",
          "checkout.mori",
        );
        source(
          "python",
          reference,
          paths.python,
          "carbon_budget.py",
          "all",
          "conference.mori and marimo.mori",
        );
      }
      yield* Effect.promise(() =>
        Promise.all(
          sources.map(({ grant, file, cells }) => Sources.seed(grant, file, cells)),
        ),
      );
      const compose = yield* serveHost({
        host: ComposeHost.layer({
          root: paths.compose,
          grants: sources.map(({ grant }) => grant),
          engines: composeEngines(checkout, http),
        }),
        port: 0,
        name: "mori-compose",
      });
      // conference.mori and marimo.mori link the café's day in coffee.mori, which only a
      // run binds.
      yield* Effect.promise(() =>
        Sources.seed({ url: compose.api, token: compose.token }, "coffee.mori", [
          "hourly",
        ]),
      );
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
          description: "Documents evaluated reactively in a worker thread",
        },
        {
          id: "lua",
          name: "Lua",
          url: luaHost.api,
          token: luaHost.token,
          engine: "lua",
          description: "Documents with live inputs and animated drawings in Lua",
        },
        {
          id: "malloy",
          name: "Malloy",
          url: malloyHost.api,
          token: malloyHost.token,
          engine: "malloy",
          description: "Semantic models whose imports compose, queried on DuckDB",
        },
        ...(hurlHost === undefined
          ? []
          : [
              {
                id: "hurl",
                name: "Hurl",
                url: hurlHost.api,
                token: hurlHost.token,
                engine: "hurl",
                description: "HTTP requests to the demo's hosts and to GitHub",
              },
            ]),
        {
          id: "compose",
          name: "Composite",
          url: compose.api,
          token: compose.token,
          engine: "compose",
          description: `Documents whose ${[
            "DuckDB",
            "Malloy",
            ...(checkout === undefined ? [] : ["Python"]),
            "JavaScript",
            "Lua",
            ...(hurlInstalled ? ["HTTP"] : []),
          ].join(", ")} cells form one graph`,
        },
      ];

      if (marimo !== undefined) {
        hosts.push({
          id: "python",
          name: "marimo",
          url: marimo.url,
          token: marimo.token,
          engine: "python",
          description: "Python documents served by marimo's reference host",
        });
      }

      const served = yield* Web.serve({
        port,
        web,
        launchKey,
        publicOrigins: values["public-origin"],
        hosts,
        discover: values["no-discovery"] !== true,
      });
      process.stdout.write(
        [
          `${paint("bold", "mori")} demo`,
          "",
          ...missing,
          ...hosts.map(
            (host) => `  ${(host.engine ?? host.name).padEnd(8)}${host.url}`,
          ),
          checkout === undefined
            ? paint(
                "dim",
                "  python skipped, in its own host and in composite documents: pass --marimo <checkout> or set MARIMO_CHECKOUT",
              )
            : "",
          hurlInstalled
            ? paint(
                "dim",
                `  github  ${String(http.variables?.github)}, ${
                  process.env.GITHUB_TOKEN
                    ? "with GITHUB_TOKEN"
                    : "anonymous at 60 requests an hour"
                }`,
              )
            : paint(
                "dim",
                `  hurl skipped, in its own host and in composite documents: ${Hurl.installHint}`,
              ),
          "",
          Web.describe(served, values["print-launch-link"] === true),
          "",
          paint("dim", "Ctrl-C to stop"),
          "",
        ].join("\n"),
      );

      return yield* Effect.never;
    }),
  );
}

/** How `mori mcp` and `mori agent` reach hosts and introduce the agent. */
const agentOptions = (values: Values, flags: Connect.Flags) => ({
  url: flags.url,
  token: flags.token,
  only: values.host,
  name: values.name ?? process.env.MORI_AGENT_NAME ?? "agent",
  web: Web.built(),
});

async function mcp(values: Values, flags: Connect.Flags) {
  await untilSignal(
    "mcp",
    Layer.launch(AgentMcp.layer(agentOptions(values, flags))).pipe(
      // The client ends the session by closing standard input.
      Effect.raceFirst(
        Effect.callback<void>((resume) => {
          process.stdin.once("end", () => resume(Effect.sleep("200 millis")));
        }),
      ),
    ),
  );
}

async function agent(
  values: Values,
  flags: Connect.Flags,
  args: ReadonlyArray<string>,
) {
  const outcome = await Effect.runPromise(
    AgentShell.run(
      {
        ...agentOptions(values, flags),
        identity: `${agentOptions(values, flags).name}-shell`,
        // Each agent name keeps its own reads, so one agent's read never vouches for another's edit.
        reads: NodePath.join(
          NodePath.dirname(stateDir()),
          "mori",
          "agent-reads",
          `${encodeURIComponent(agentOptions(values, flags).name)}.json`,
        ),
      },
      args,
    ),
  );
  (outcome.ok ? process.stdout : process.stderr).write(outcome.output);
  if (!outcome.ok) {
    process.exitCode = 1;
  }
}

async function main(argv: ReadonlyArray<string>) {
  const { values, positionals } = parse(argv);
  const [command, ...rest] = positionals;

  if (values.help) {
    process.stdout.write(usage);

    return;
  }

  validate(command ?? "help", rest, values);

  if (command === undefined || command === "help") {
    process.stdout.write(usage);

    return;
  }

  const flags = {
    url: values.url,
    token:
      values.url === undefined ? undefined : await credential(values, "token-file"),
  };

  switch (command) {
    case "mcp":
      return mcp(values, flags);
    case "agent":
      return agent(values, flags, rest);
    case "hosts":
      return Commands.hosts(flags);
    case "inspect":
      return Commands.inspect(flags, rest[0]);
    case "watch":
      return Commands.watch(flags, rest[0]);
    case "query": {
      const [workspace, ...text] = rest;

      if (workspace === undefined || text.length === 0) {
        throw new UsageError("Usage: mori query <document> <sql-or-code>");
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
    process.exit(process.exitCode ?? 0);
  } catch (error) {
    const usageError = error instanceof UsageError;
    process.stderr.write(
      `${paint("red", "mori:")} ${terminalText(usageError ? error.message : Cause.pretty(Cause.die(error)))}\n`,
    );
    process.exit(1);
  }
}
