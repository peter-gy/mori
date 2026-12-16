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
import {
  NodeChildProcessSpawner,
  NodeFileSystem,
  NodePath as PlatformNodePath,
  NodeStdio,
  NodeTerminal,
} from "@effect/platform-node-shared";
import * as AgentMcp from "@mori/agent/Mcp";
import * as AgentShell from "@mori/agent/Shell";
import { ComposeHost, Engines, Marimo } from "@mori/compose";
import type * as Host from "@mori/core/Host";
import type * as Gateway from "@mori/gateway/Gateway";
import * as HurlEngine from "@mori/hurl";
import { implementation as Hurl, make as hurlImplementation } from "@mori/hurl/host";
import { implementation as Js } from "@mori/js/host";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Lua } from "@mori/lua/host";
import { implementation as Malloy } from "@mori/malloy/host";
import { stateDir } from "@mori/protocol/Discovery";
import { implementation as R } from "@mori/r/host";
import { checkSqliteNode, Workspace } from "@mori/sql/host";
import type { CellFormat } from "@mori/sql/host";
import { Cause, Console, Effect, Exit, Fiber, Layer, Option, Redacted } from "effect";
import type { Scope } from "effect";
import { Argument, CliError, CliOutput, Command, Flag } from "effect/cli";
import * as Commands from "./Commands.ts";
import type * as Connect from "./Connect.ts";
import { UsageError } from "./Connect.ts";
import * as Examples from "./Examples.ts";
import { serveHost } from "./Serve.ts";
import * as Signals from "./Signals.ts";
import * as Sources from "./Sources.ts";
import { paint, terminalText } from "./Terminal.ts";
import * as Web from "./Web.ts";

const cliVersion = "0.0.0";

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
  readonly http?: HurlEngine.Settings | undefined;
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

/** A composite host's engines, whose `%%hurl` cells reach and read what `http` allows. */
const composeEngines = (http: HurlEngine.Settings = {}) =>
  Engines.engines.map((engine) =>
    engine.kind === "hurl" ? HurlEngine.make(http) : engine,
  );

/** How a composite host runs `%%python` cells, from a marimo checkout if one is given. */
const composePython = (checkout: string | undefined) =>
  checkout === undefined ? undefined : { checkout: NodePath.resolve(checkout) };

/** The engines `mori serve` offers. */
export const engines = new Map<string, Engine>([
  [
    "sql",
    {
      description: "SQL databases and tabular data as reactive computation graphs",
      build: (path, options) =>
        Workspace.layer({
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
      build: (path) => Js.host({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "lua",
    {
      description: "Lua documents with live inputs and drawings, evaluated in a worker",
      build: (path) => Lua.host({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "malloy",
    {
      description: "Malloy documents and models whose queries run on DuckDB",
      build: (path) => Malloy.host({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "hurl",
    {
      description: "HTTP requests written in Hurl, whose captures feed later requests",
      build: (path, options) =>
        hurlImplementation(options.http).host({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "r",
    {
      description: "R documents with live inputs, tables, and ggplot2 charts",
      build: (path) => R.host({ root: NodePath.resolve(path) }),
    },
  ],
  [
    "compose",
    {
      description:
        "Composite documents whose cells run in DuckDB, Malloy, Python, JavaScript, Lua, Hurl, and R as one graph",
      build: (path, options) =>
        ComposeHost.layer({
          root: NodePath.resolve(path),
          engines: composeEngines(options.http),
          python: composePython(options.python),
          onCellChange: options.onCellChange,
          grants: options.grants,
        }),
    },
  ],
]);

const runAsync = <A>(fn: () => Promise<A>): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    try: fn,
    catch: (error) => (error instanceof Error ? error : new UsageError(String(error))),
  });

async function readCredential(
  path: string | undefined,
  flag: "token-file" | "key-file",
): Promise<string | undefined> {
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
  FileHost.examples(NodePath.join(NodePath.dirname(paths.js), "lua"), Lua.examples);

/** Where the Hurl examples live, beside the other engines' examples. */
const hurlExamples = (paths: Examples.Layout) =>
  FileHost.examples(NodePath.join(NodePath.dirname(paths.js), "hurl"), Hurl.examples);

/** Where the Malloy project lives, beside the other engines' examples. */
const malloyExamples = (paths: Examples.Layout) =>
  FileHost.examples(
    NodePath.join(NodePath.dirname(paths.js), "malloy"),
    Malloy.examples,
  );

/** Where the R examples live, beside the other engines' examples. */
const rExamples = (paths: Examples.Layout) =>
  FileHost.examples(NodePath.join(NodePath.dirname(paths.js), "r"), R.examples);

/** The built web app the flags name, or a usage error telling how to build it. */
function resolveWebBuild(webDir: string | undefined) {
  const web = Web.built(webDir === undefined ? undefined : NodePath.resolve(webDir));

  if (web === undefined) {
    throw new UsageError(
      webDir === undefined
        ? "Build the web app first: bun run --cwd apps/@mori-web build"
        : `No index.html in ${webDir}.`,
    );
  }

  return web;
}

/** Runs a scoped program until it ends or Ctrl-C or SIGTERM closes its scope. */
const untilSignal = (
  command: string,
  program: Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  runAsync(async () => {
    const fiber = Effect.runFork(program.pipe(Effect.scoped));
    const done = new AbortController();
    let cancelFeedback: (() => void) | undefined;
    void Signals.shutdown(done.signal).then(() => {
      cancelFeedback = Signals.scheduleShutdownFeedback();
      return Effect.runPromise(Fiber.interrupt(fiber));
    });
    const exit = await Effect.runPromise(Fiber.await(fiber));
    done.abort();
    cancelFeedback?.();

    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      throw new UsageError(`mori ${command} stopped: ${Cause.pretty(exit.cause)}`);
    }
  });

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

interface HttpFlagValues {
  readonly variables: ReadonlyArray<string>;
  readonly secrets: ReadonlyArray<string>;
  readonly allow: ReadonlyArray<string>;
  readonly hostFiles: boolean;
  readonly timeout: Option.Option<number>;
}

/** Reads the HTTP flags, taking each `--secret` from the environment variable it names. */
function httpSettings(values: HttpFlagValues): HurlEngine.Settings {
  const variables = Object.fromEntries(
    values.variables.map((entry) => {
      const at = entry.indexOf("=");

      if (at <= 0) {
        throw new UsageError(`--variable takes name=value, not ${entry}.`);
      }
      return [entry.slice(0, at), inferred(entry.slice(at + 1))];
    }),
  );
  const secrets = Object.fromEntries(
    values.secrets.map((name) => {
      const value = process.env[name];

      if (value === undefined || value === "") {
        throw new UsageError(
          `--secret ${name} reads the environment variable ${name}, which is not set.`,
        );
      }
      return [name, Redacted.make(value)];
    }),
  );
  const timeout = Option.getOrUndefined(values.timeout);

  return {
    variables,
    secrets,
    allow: values.allow.length > 0 ? values.allow : undefined,
    hostFiles: values.hostFiles,
    timeout: timeout === undefined ? undefined : `${timeout} seconds`,
  };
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
  flags: HurlEngine.Settings,
): HurlEngine.Settings {
  const token = process.env.GITHUB_TOKEN;
  const bound = {
    variables: new Map<string, NonNullable<HurlEngine.Settings["variables"]>[string]>(),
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

// --- Shared flag groups ---

const connectionFlags = {
  url: Flag.String("url").pipe(
    Flag.optional,
    Flag.withMetavar("URL"),
    Flag.withDescription("A host's API URL or origin, instead of local discovery"),
  ),
  tokenFile: Flag.String("token-file").pipe(
    Flag.optional,
    Flag.withMetavar("PATH"),
    Flag.withDescription("Read the host's bearer token from a private file"),
  ),
};

const agentFlags = {
  ...connectionFlags,
  hosts: Flag.String("host").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("ID"),
    Flag.withDescription("Limit to these host ids (repeatable)"),
  ),
  name: Flag.String("name").pipe(
    Flag.optional,
    Flag.withMetavar("NAME"),
    Flag.withDescription("Attachment name shown to people"),
  ),
};

const portFlag = (fallback: number) =>
  Flag.Int("port").pipe(
    Flag.withDefault(fallback),
    Flag.withMetavar("PORT"),
    Flag.withDescription(`Port to listen on (default ${fallback}, 0 for ephemeral)`),
    Flag.filter(
      (port) => port >= 0 && port <= 65_535,
      (port) => `--port takes a port number, not ${port}.`,
    ),
  );

const webFlags = (noDiscoveryDescription: string) => ({
  port: portFlag(2780),
  keyFile: Flag.String("key-file").pipe(
    Flag.optional,
    Flag.withMetavar("PATH"),
    Flag.withDescription("Read the gateway launch key from a private file"),
  ),
  printLaunchLink: Flag.Boolean("print-launch-link").pipe(
    Flag.withDefault(false),
    Flag.withoutNegation,
    Flag.withDescription("Print the launch link containing the key"),
  ),
  publicOrigins: Flag.String("public-origin").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("ORIGIN"),
    Flag.withDescription("Allowed public origin (repeatable)"),
  ),
  noDiscovery: Flag.Boolean("no-discovery").pipe(
    Flag.withDefault(false),
    Flag.withoutNegation,
    Flag.withDescription(noDiscoveryDescription),
  ),
  web: Flag.String("web").pipe(
    Flag.optional,
    Flag.withMetavar("DIR"),
    Flag.withDescription("Built web app directory (default apps/@mori-web/dist)"),
  ),
});

const httpFlags = {
  variables: Flag.String("variable").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("NAME=VALUE"),
    Flag.withDescription("Variable every HTTP cell reads (repeatable)"),
  ),
  secrets: Flag.String("secret").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("ENV_NAME"),
    Flag.withDescription("Secret read from the environment (repeatable)"),
  ),
  allow: Flag.String("allow").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("URL_PREFIX"),
    Flag.withDescription(
      "Allowed URL prefix for HTTP requests (repeatable, default any)",
    ),
  ),
  hostFiles: Flag.Boolean("host-files").pipe(
    Flag.withDefault(false),
    Flag.withoutNegation,
    Flag.withDescription("Let [Options] such as cacert and netrc-file read host files"),
  ),
  timeout: Flag.Finite("timeout").pipe(
    Flag.filter(
      (seconds) => seconds > 0,
      (seconds) => `--timeout takes a number of seconds, not ${seconds}.`,
    ),
    Flag.optional,
    Flag.withMetavar("SECONDS"),
    Flag.withDescription("Per-request timeout in seconds (default 30)"),
  ),
};

const serveCommonFlags = {
  port: portFlag(2718),
  tokenFile: Flag.String("token-file").pipe(
    Flag.optional,
    Flag.withMetavar("PATH"),
    Flag.withDescription("Read the host's bearer token from a private file"),
  ),
  printToken: Flag.Boolean("print-token").pipe(
    Flag.withDefault(false),
    Flag.withoutNegation,
    Flag.withDescription("Print the host's bearer token on startup"),
  ),
  corsOrigins: Flag.String("cors-origin").pipe(
    Flag.atLeast(0),
    Flag.withMetavar("ORIGIN"),
    Flag.withDescription("Allowed CORS origin (repeatable)"),
  ),
  noDiscovery: Flag.Boolean("no-discovery").pipe(
    Flag.withDefault(false),
    Flag.withoutNegation,
    Flag.withDescription("Suppress writing a local discovery record"),
  ),
};

interface ConnectionFlagValues {
  readonly url: Option.Option<string>;
  readonly tokenFile: Option.Option<string>;
}

const resolveConnection = (
  values: ConnectionFlagValues,
): Effect.Effect<Connect.Flags, Error> =>
  Effect.gen(function* () {
    const url = Option.getOrUndefined(values.url);
    const tokenFile = Option.getOrUndefined(values.tokenFile);
    if (tokenFile !== undefined && url === undefined) {
      return yield* Effect.fail(
        new UsageError("--token-file requires --url on client commands."),
      );
    }
    const token =
      url === undefined
        ? undefined
        : yield* runAsync(() => readCredential(tokenFile, "token-file"));
    return { url, token };
  });

const resolveAgentOptions = (
  values: ConnectionFlagValues & {
    readonly hosts: ReadonlyArray<string>;
    readonly name: Option.Option<string>;
  },
  flags: Connect.Flags,
) => ({
  url: flags.url,
  token: flags.token,
  only: values.hosts.length > 0 ? values.hosts : undefined,
  name: Option.getOrUndefined(values.name) ?? process.env.MORI_AGENT_NAME ?? "agent",
  web: Web.built(),
});

interface ServeCommonValues {
  readonly port: number;
  readonly tokenFile: Option.Option<string>;
  readonly printToken: boolean;
  readonly corsOrigins: ReadonlyArray<string>;
  readonly noDiscovery: boolean;
  readonly path: string;
}

const runServe = (
  engineName: string,
  common: ServeCommonValues,
  buildOptions: BuildOptions,
) =>
  Effect.gen(function* () {
    const engine = engines.get(engineName);
    if (engine === undefined) {
      return yield* Effect.fail(new UsageError(`Unknown engine ${engineName}.`));
    }
    const token = yield* runAsync(() =>
      readCredential(Option.getOrUndefined(common.tokenFile), "token-file"),
    );
    yield* untilSignal(
      "serve",
      Effect.gen(function* () {
        const served = yield* serveHost({
          host: engine.build(common.path, buildOptions),
          port: common.port,
          token,
          origins: common.corsOrigins.length > 0 ? common.corsOrigins : undefined,
          discovery: !common.noDiscovery,
          name: `mori-${engineName}`,
        });
        process.stdout.write(
          [
            `${paint("bold", "mori")} serving the ${engineName} host`,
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

// --- Commands ---

const serveSqlCommand = Command.make(
  "sql",
  {
    ...serveCommonFlags,
    readWrite: Flag.Boolean("read-write").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Allow SQL cells to modify the underlying database"),
    ),
    allowImport: Flag.Boolean("allow-import").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Enable browser file uploads to a SQL project directory"),
    ),
    scratchEngine: Flag.Literals("scratch-engine", ["duckdb", "sqlite"]).pipe(
      Flag.optional,
      Flag.withDescription("Engine for new scratch documents (default duckdb)"),
    ),
    dataEngine: Flag.Literals("data-engine", ["duckdb", "sqlite"]).pipe(
      Flag.optional,
      Flag.withDescription(
        "Engine for tabular data files (defaults to scratch engine)",
      ),
    ),
    cellFormat: Flag.Literals("cell-format", ["mo-sql", "raw"]).pipe(
      Flag.optional,
      Flag.withDescription("Cell serialization format for SQL queries"),
    ),
    path: Argument.String("path").pipe(
      Argument.withDescription("Database file, tabular file, or directory of sources"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      if (config.allowImport && sqlTarget(config.path).directory === undefined) {
        return yield* Effect.fail(
          new UsageError("--allow-import requires a SQL project directory."),
        );
      }
      yield* runServe("sql", config, {
        readWrite: config.readWrite || undefined,
        allowImport: config.allowImport || undefined,
        scratchEngine: Option.getOrUndefined(config.scratchEngine),
        dataEngine: Option.getOrUndefined(config.dataEngine),
        cellFormat: Option.getOrUndefined(config.cellFormat),
      });
    }),
).pipe(Command.withDescription(engines.get("sql")?.description ?? "Serve SQL host"));

const makeSimpleServeCommand = (engineName: "js" | "lua" | "malloy") =>
  Command.make(
    engineName,
    {
      ...serveCommonFlags,
      path: Argument.String("path").pipe(
        Argument.withDescription("Directory of documents to serve"),
      ),
    },
    (config) => runServe(engineName, config, {}),
  ).pipe(
    Command.withDescription(
      engines.get(engineName)?.description ?? `Serve ${engineName} host`,
    ),
  );

const serveHurlCommand = Command.make(
  "hurl",
  {
    ...serveCommonFlags,
    ...httpFlags,
    path: Argument.String("path").pipe(
      Argument.withDescription("Directory of Hurl files to serve"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      if (Hurl.requires?.find() === undefined) {
        return yield* Effect.fail(
          new UsageError(`mori serve hurl needs Hurl. ${Hurl.requires?.hint}`),
        );
      }
      const http = yield* runAsync(() => Promise.resolve(httpSettings(config)));
      yield* runServe("hurl", config, { http });
    }),
).pipe(Command.withDescription(engines.get("hurl")?.description ?? "Serve Hurl host"));

const serveRCommand = Command.make(
  "r",
  {
    ...serveCommonFlags,
    path: Argument.String("path").pipe(
      Argument.withDescription("Directory of R documents to serve"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      if (R.requires?.find() === undefined) {
        return yield* Effect.fail(
          new UsageError(`mori serve r needs Rscript. ${R.requires?.hint}`),
        );
      }
      yield* runServe("r", config, {});
    }),
).pipe(Command.withDescription(engines.get("r")?.description ?? "Serve R host"));

const serveComposeCommand = Command.make(
  "compose",
  {
    ...serveCommonFlags,
    ...httpFlags,
    onCellChange: Flag.Literals("on-cell-change", ["autorun", "lazy"]).pipe(
      Flag.optional,
      Flag.withDescription("Execution mode when cells change"),
    ),
    python: Flag.String("python").pipe(
      Flag.optional,
      Flag.withMetavar("CHECKOUT"),
      Flag.withDescription("marimo checkout whose Python runtime runs %%python cells"),
    ),
    grants: Flag.String("grant").pipe(
      Flag.atLeast(0),
      Flag.withMetavar("HOST:PATH"),
      Flag.withDescription("Grant a host catalog path for linked cells (repeatable)"),
    ),
    path: Argument.String("path").pipe(
      Argument.withDescription("Directory of composite documents to serve"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const grants = yield* runAsync(() => Sources.granted(config.grants));
      const http = yield* runAsync(() => Promise.resolve(httpSettings(config)));
      if (Hurl.requires?.find() === undefined) {
        process.stderr.write(
          paint(
            "dim",
            `%%hurl cells are off because Hurl is not installed. ${Hurl.requires?.hint}\n`,
          ),
        );
      }
      if (R.requires?.find() === undefined) {
        process.stderr.write(
          paint(
            "dim",
            `%%r cells are off because Rscript is not installed. ${R.requires?.hint}\n`,
          ),
        );
      }
      yield* runServe("compose", config, {
        onCellChange: Option.getOrUndefined(config.onCellChange),
        python: Option.getOrUndefined(config.python),
        grants,
        http,
      });
    }),
).pipe(
  Command.withDescription(
    engines.get("compose")?.description ?? "Serve composite host",
  ),
);

const serveCommand = Command.make("serve").pipe(
  Command.withDescription("Serve a host's API and publish its discovery record"),
  Command.withSubcommands([
    serveSqlCommand,
    makeSimpleServeCommand("js"),
    makeSimpleServeCommand("lua"),
    makeSimpleServeCommand("malloy"),
    serveHurlCommand,
    serveRCommand,
    serveComposeCommand,
  ]),
);

const mcpCommand = Command.make("mcp", agentFlags, (config) =>
  Effect.gen(function* () {
    const flags = yield* resolveConnection(config);
    yield* untilSignal(
      "mcp",
      Layer.launch(AgentMcp.layer(resolveAgentOptions(config, flags))).pipe(
        // The client ends the session by closing standard input.
        Effect.raceFirst(
          Effect.callback<void>((resume) => {
            process.stdin.once("end", () => resume(Effect.sleep("200 millis")));
          }),
        ),
      ),
    );
  }),
).pipe(
  Command.withDescription("Serve every host's documents to an agent over MCP on stdio"),
);

const agentCommand = Command.make(
  "agent",
  {
    ...agentFlags,
    args: Argument.String("args").pipe(
      Argument.variadic(),
      Argument.withDescription("Tool name and JSON arguments, or `help <tool>`"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      const options = resolveAgentOptions(config, flags);
      const outcome = yield* AgentShell.run(
        {
          ...options,
          identity: `${options.name}-shell`,
          // Each agent name keeps its own reads, so one agent's read never vouches for another's edit.
          reads: NodePath.join(
            NodePath.dirname(stateDir()),
            "mori",
            "agent-reads",
            `${encodeURIComponent(options.name)}.json`,
          ),
        },
        config.args,
      );
      (outcome.ok ? process.stdout : process.stderr).write(outcome.output);
      if (!outcome.ok) {
        process.exitCode = 1;
      }
    }),
).pipe(
  Command.withDescription("Call the agent tools from a shell, JSON in and JSON out"),
);

const webCommand = Command.make(
  "web",
  webFlags("Stop the gateway from scanning for hosts"),
  (config) =>
    Effect.gen(function* () {
      const web = yield* runAsync(() =>
        Promise.resolve(resolveWebBuild(Option.getOrUndefined(config.web))),
      );
      const launchKey = yield* runAsync(() =>
        readCredential(Option.getOrUndefined(config.keyFile), "key-file"),
      );
      yield* untilSignal(
        "web",
        Effect.gen(function* () {
          const served = yield* Web.serve({
            port: config.port,
            web,
            launchKey,
            publicOrigins:
              config.publicOrigins.length > 0 ? config.publicOrigins : undefined,
            discover: !config.noDiscovery,
          });

          process.stdout.write(
            [
              `${paint("bold", "mori")} web`,
              "",
              Web.describe(served, config.printLaunchLink),
              "",
              paint("dim", "Ctrl-C to stop"),
              "",
            ].join("\n"),
          );

          return yield* Effect.never;
        }),
      );
    }),
).pipe(Command.withDescription("Open every host on this machine in the browser"));

const demoCommand = Command.make(
  "demo",
  {
    ...webFlags(
      "Stop the gateway from scanning for hosts. Demo hosts still publish records.",
    ),
    ...httpFlags,
    marimo: Flag.String("marimo").pipe(
      Flag.optional,
      Flag.withMetavar("CHECKOUT"),
      Flag.withDescription(
        "marimo checkout for the Python host and composite Python cells (defaults to $MARIMO_CHECKOUT)",
      ),
    ),
    dir: Argument.String("dir").pipe(
      Argument.optional,
      Argument.withDescription("Directory for example data (default ./mori-examples)"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const web = yield* runAsync(() =>
        Promise.resolve(resolveWebBuild(Option.getOrUndefined(config.web))),
      );
      const launchKey = yield* runAsync(() =>
        readCredential(Option.getOrUndefined(config.keyFile), "key-file"),
      );
      yield* Effect.try({
        try: () => checkSqliteNode(),
        catch: (error) =>
          new UsageError(error instanceof Error ? error.message : String(error)),
      });

      const target = Option.getOrUndefined(config.dir);
      const paths = yield* runAsync(() => Examples.write(target ?? "mori-examples"));
      const lua = yield* runAsync(() => luaExamples(paths));
      const malloy = yield* runAsync(() => malloyExamples(paths));
      const hurl = yield* runAsync(() => hurlExamples(paths));
      const r = yield* runAsync(() => rExamples(paths));
      const hurlInstalled = Hurl.requires?.find() !== undefined;
      const rInstalled = R.requires?.find() !== undefined;
      const fromEnv = process.env.MARIMO_CHECKOUT;
      const checkout =
        Option.getOrUndefined(config.marimo) ?? (fromEnv === "" ? undefined : fromEnv);
      const baseHttp = yield* runAsync(() => Promise.resolve(httpSettings(config)));

      yield* untilSignal(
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
            host: Workspace.layer({ directory: paths.sql }),
            port: 0,
            name: "mori-sql",
          });
          const js = yield* serveHost({
            host: Js.host({ root: paths.js }),
            port: 0,
            name: "mori-js",
          });
          const luaHost = yield* serveHost({
            host: Lua.host({ root: lua }),
            port: 0,
            name: "mori-lua",
          });
          const malloyHost = yield* serveHost({
            host: Malloy.host({ root: malloy }),
            port: 0,
            name: "mori-malloy",
          });
          const rHost = rInstalled
            ? yield* serveHost({
                host: R.host({ root: r }),
                port: 0,
                name: "mori-r",
              })
            : undefined;
          const marimo = python === undefined ? undefined : yield* Fiber.join(python);
          const http = demoHttp(
            [
              ["sql", sql],
              ["js", js],
              ["lua", luaHost],
              ["malloy", malloyHost],
              ...(rHost === undefined ? [] : [["r", rHost] as const]),
              ...(marimo === undefined
                ? []
                : [["marimo", { api: marimo.url, token: marimo.token }] as const]),
            ],
            baseHttp,
          );
          const hurlHost = hurlInstalled
            ? yield* serveHost({
                host: hurlImplementation(http).host({ root: hurl }),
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
              engines: composeEngines(http),
              python: composePython(checkout),
            }),
            port: 0,
            name: "mori-compose",
          });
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
            ...(rHost === undefined
              ? []
              : [
                  {
                    id: "r",
                    name: "R",
                    url: rHost.api,
                    token: rHost.token,
                    engine: "r",
                    description: "Statistical models and ggplot2 charts in R",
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
                ...(rInstalled ? ["R"] : []),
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
            port: config.port,
            web,
            launchKey,
            publicOrigins:
              config.publicOrigins.length > 0 ? config.publicOrigins : undefined,
            hosts,
            discover: !config.noDiscovery,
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
                    `  hurl skipped, in its own host and in composite documents: ${Hurl.requires?.hint}`,
                  ),
              rInstalled
                ? ""
                : paint(
                    "dim",
                    `  r skipped, in its own host and in composite documents: ${R.requires?.hint}`,
                  ),
              "",
              Web.describe(served, config.printLaunchLink),
              "",
              paint("dim", "Ctrl-C to stop"),
              "",
            ].join("\n"),
          );

          return yield* Effect.never;
        }),
      );
    }),
).pipe(
  Command.withShortDescription(
    "Serve example SQL, JavaScript, Lua, Malloy, Hurl, R, composite, and Python hosts in the browser",
  ),
  Command.withDescription(
    "Serve example SQL, JavaScript, Lua, Malloy, Hurl, R, composite, and Python hosts in the browser. --no-discovery stops the gateway from scanning for hosts. Demo hosts still publish records.",
  ),
);

const examplesCommand = Command.make(
  "examples",
  {
    dir: Argument.String("dir").pipe(
      Argument.optional,
      Argument.withDescription("Target directory (default ./mori-examples)"),
    ),
  },
  ({ dir }) =>
    runAsync(async () => {
      const paths = await Examples.write(Option.getOrUndefined(dir) ?? "mori-examples");
      const lua = await luaExamples(paths);
      const malloy = await malloyExamples(paths);
      const hurl = await hurlExamples(paths);
      const r = await rExamples(paths);
      process.stdout.write(
        [
          `${paint("bold", "mori")} examples`,
          `  sql     ${paths.sql}`,
          `  js      ${paths.js}`,
          `  lua     ${lua}`,
          `  malloy  ${malloy}`,
          `  hurl    ${hurl}`,
          `  r       ${r}`,
          `  python  ${paths.python}`,
          `  compose ${paths.compose}`,
          "",
        ].join("\n"),
      );
    }),
).pipe(Command.withDescription("Write the example databases and documents"));

const hostsCommand = Command.make("hosts", connectionFlags, (config) =>
  Effect.gen(function* () {
    const flags = yield* resolveConnection(config);
    yield* runAsync(() => Commands.hosts(flags));
  }),
).pipe(Command.withDescription("List running hosts and their documents"));

const inspectCommand = Command.make(
  "inspect",
  {
    ...connectionFlags,
    document: Argument.String("document").pipe(
      Argument.optional,
      Argument.withDescription("Document id to inspect"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      yield* runAsync(() =>
        Commands.inspect(flags, Option.getOrUndefined(config.document)),
      );
    }),
).pipe(Command.withDescription("Print the computation graph and freshness"));

const watchCommand = Command.make(
  "watch",
  {
    ...connectionFlags,
    document: Argument.String("document").pipe(
      Argument.optional,
      Argument.withDescription("Document id to watch"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      yield* runAsync(() =>
        Commands.watch(flags, Option.getOrUndefined(config.document)),
      );
    }),
).pipe(Command.withDescription("Stream live events until Ctrl-C"));

const queryCommand = Command.make(
  "query",
  {
    ...connectionFlags,
    cell: Flag.String("cell").pipe(
      Flag.optional,
      Flag.withMetavar("ID"),
      Flag.withDescription("Cell id to write the query into (default mori_query)"),
    ),
    noStart: Flag.Boolean("no-start").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Refuse to start a runtime when the document has none"),
    ),
    document: Argument.String("document").pipe(
      Argument.withDescription("Document id to query"),
    ),
    code: Argument.String("code").pipe(
      Argument.atLeast(1),
      Argument.withDescription("SQL or source code to evaluate"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      yield* runAsync(() =>
        Commands.query(
          {
            ...flags,
            cell: Option.getOrUndefined(config.cell),
            start: !config.noStart,
          },
          config.document,
          config.code.join(" "),
        ),
      );
    }),
).pipe(Command.withDescription("Write a query cell, run it, and print the result"));

const auditCommand = Command.make(
  "audit",
  {
    ...connectionFlags,
    noRun: Flag.Boolean("no-run").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Report stale cells without running them"),
    ),
    start: Flag.Boolean("start").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Start a runtime when the document has none"),
    ),
    noPatch: Flag.Boolean("no-patch").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Do not write the audit summary cell"),
    ),
    document: Argument.String("document").pipe(
      Argument.optional,
      Argument.withDescription("Document id to audit"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      yield* runAsync(() =>
        Commands.audit(
          {
            ...flags,
            run: !config.noRun,
            start: config.start,
            patch: !config.noPatch,
          },
          Option.getOrUndefined(config.document),
        ),
      );
    }),
).pipe(Command.withDescription("Run the auditor agent and print its report"));

const helpCommand = Command.make("help", {}, () =>
  Effect.fail(new CliError.ShowHelp({ commandPath: ["mori"], errors: [] })),
).pipe(Command.withDescription("Print usage information"));

const cli = Command.make("mori").pipe(
  Command.withDescription(
    "mori serves marimo hosts and works with the documents they serve. Credential files must be owned by you, with no group or other permissions.",
  ),
  Command.withSubcommands([
    mcpCommand,
    agentCommand,
    demoCommand,
    webCommand,
    serveCommand,
    examplesCommand,
    hostsCommand,
    inspectCommand,
    watchCommand,
    queryCommand,
    auditCommand,
    helpCommand,
  ]),
);

const defaultFormatter = CliOutput.defaultFormatter({
  colors: process.stdout.isTTY === true,
});

const formatterLayer = CliOutput.layer({
  formatHelpDoc: (doc) => defaultFormatter.formatHelpDoc(doc),
  formatVersion: (name, version) => defaultFormatter.formatVersion(name, version),
  formatCliError: (error) => terminalText(error.message),
  formatError: (error) => `${paint("red", "mori:")} ${terminalText(error.message)}`,
  formatErrors: (errors) =>
    errors
      .map((error) => `${paint("red", "mori:")} ${terminalText(error.message)}`)
      .join("\n"),
});

const presenterLayer = CliOutput.layerPresenter({
  present: Effect.fnUntraced(function* (event) {
    const formatter = yield* CliOutput.Formatter;
    switch (event._tag) {
      case "Help":
        return yield* Console.log(formatter.formatHelpDoc(event.helpDoc));
      case "Version":
        return yield* Console.log(formatter.formatVersion(event.name, event.version));
      case "InvalidInvocation":
        return yield* Console.error(formatter.formatErrors(event.errors));
    }
  }),
});

const nodePlatformLayer = Layer.mergeAll(
  NodeFileSystem.layer,
  PlatformNodePath.layer,
  NodeStdio.layer,
  NodeTerminal.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, PlatformNodePath.layer)),
  ),
  formatterLayer,
  presenterLayer,
);

const runCli = (argv: ReadonlyArray<string>) =>
  Signals.ignoreClosedStdio.pipe(
    Effect.andThen(Command.runWith(cli, { version: cliVersion })(argv)),
    Effect.provide(nodePlatformLayer),
  );

if (import.meta.main) {
  const exit = await Effect.runPromiseExit(runCli(process.argv.slice(2)));
  if (Exit.isSuccess(exit)) {
    process.exit(process.exitCode ?? 0);
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    process.exit(0);
  }
  const failure = Cause.squash(exit.cause);
  if (CliError.isCliError(failure) && failure._tag === "ShowHelp") {
    process.exit(failure.errors.length === 0 ? 0 : 1);
  }
  if (
    typeof failure === "object" &&
    failure !== null &&
    CliError.getUserMessage(failure) !== undefined
  ) {
    process.exit(1);
  }
  process.stderr.write(
    `${paint("red", "mori:")} ${terminalText(Cause.pretty(exit.cause))}\n`,
  );
  process.exit(1);
}
