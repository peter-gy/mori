#!/usr/bin/env bun
/**
 * The `mori` command, which serves hosts and inspects, watches, queries, and audits
 * the documents of any host on this machine.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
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
import type * as Engine from "@mori/core/Engine";
import * as HurlEngine from "@mori/hurl";
import { make as hurlImplementation } from "@mori/hurl/host";
import { stateDir } from "@mori/core/Discovery";
import * as Http from "@mori/core/Http";
import * as Trace from "@mori/core/Trace";
import * as SqlEngine from "@mori/sql";
import { checkSqliteNode } from "@mori/sql/host";
import { Cause, Console, Effect, Exit, Fiber, Layer, Option, Redacted } from "effect";
import type { Scope } from "effect";
import { Argument, CliError, CliOutput, Command, Flag } from "effect/cli";
import { HttpRouter } from "effect/http";
import * as Commands from "./Commands.ts";
import * as Credentials from "./Credentials.ts";
import type * as Connect from "./Connect.ts";
import { UsageError } from "./Connect.ts";
import * as Examples from "./Examples.ts";
import { serveHost } from "./Serve.ts";
import * as Signals from "./Signals.ts";
import * as Sources from "./Sources.ts";
import * as Telemetry from "./Telemetry.ts";
import { paint, terminalText } from "./Terminal.ts";
import * as Web from "./Web.ts";

const cliVersion = "0.0.0";

const runAsync = <A>(fn: () => Promise<A>): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    try: fn,
    catch: (error) => (error instanceof Error ? error : new UsageError(String(error))),
  });

/** A composite host's engines, whose `%%hurl` cells reach and read what `http` allows. */
const composeEngines = (http: HurlEngine.Settings = {}) =>
  Engines.engines.map((engine) =>
    engine.kind === "hurl" ? HurlEngine.make(http) : engine,
  );

/** How a composite host runs `%%python` cells, from a marimo checkout if one is given. */
const composePython = (checkout: string | undefined) =>
  checkout === undefined ? undefined : { checkout: NodePath.resolve(checkout) };

/** The program an engine needs and this machine lacks, if any. */
const lacking = (implementation: Engine.Implementation) => {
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

/** `names` as one phrase, such as `a, b, and c`. */
const phrase = (names: ReadonlyArray<string>) =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`;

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

/**
 * Runs a scoped program until it ends or a signal closes its scope. Answers the signal
 * that stopped it, or undefined when it ended on its own.
 */
const untilSignal = (
  command: string,
  program: Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  Effect.flatMap(Effect.context<never>(), (context) =>
    runAsync(async () => {
      const fiber = Effect.runForkWith(context)(program.pipe(Effect.scoped));
      const done = new AbortController();
      let stopped: NodeJS.Signals | undefined;
      let cancelFeedback: (() => void) | undefined;
      void Signals.shutdown(done.signal).then((name) => {
        stopped = name;
        cancelFeedback = Signals.scheduleShutdownFeedback();
        return Effect.runPromise(Fiber.interrupt(fiber));
      });
      const exit = await Effect.runPromise(Fiber.await(fiber));
      done.abort();
      cancelFeedback?.();

      if (Exit.isSuccess(exit)) {
        return undefined;
      }
      if (!Cause.hasInterruptsOnly(exit.cause)) {
        throw new UsageError(`mori ${command} stopped: ${Cause.pretty(exit.cause)}`);
      }

      return stopped;
    }),
  );

/**
 * Writes the examples into `dir`, or `mori-examples` without one. A signal waits for the
 * directory under way, so none is left half written beside its place.
 */
const writeExamples = (dir: Option.Option<string>) =>
  Effect.uninterruptible(
    runAsync(() => Examples.write(Option.getOrUndefined(dir) ?? "mori-examples")),
  );

/** A `--variable` value as Hurl infers its type: a boolean, null, a number, or text. */
function inferred(text: string) {
  if (text === "true" || text === "false") {
    return text === "true";
  }
  if (text === "null") {
    return null;
  }
  if (/^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text))) {
    return BigInt(text);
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
    Flag.withDescription(
      "Name people see, which `mori agent` also keeps what you read under",
    ),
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
        : yield* runAsync(() => Credentials.read(tokenFile, "token-file"));
    return { url, token };
  });

/** The name an agent gave itself, or undefined when it gave none. */
const agentName = ({ name }: { readonly name: Option.Option<string> }) =>
  Option.getOrUndefined(name) || process.env.MORI_AGENT_NAME || undefined;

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
  name: agentName(values) ?? "agent",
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
    }),
).pipe(Command.withDescription(SqlEngine.engine.description));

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
      const http = yield* runAsync(() => Promise.resolve(httpSettings(config)));

      yield* runServe("hurl", config, hostOf(HurlEngine.make(http), config.path));
    }),
).pipe(Command.withDescription(HurlEngine.engine.description));

/** `mori serve <kind> <path>` for an engine whose host takes no flags of its own. */
const serveEngineCommand = (engine: Engine.Engine) =>
  Command.make(
    engine.kind,
    {
      ...serveCommonFlags,
      path: Argument.String("path").pipe(
        Argument.withDescription("Directory of documents to serve"),
      ),
    },
    (config) => runServe(engine.kind, config, hostOf(engine, config.path)),
  ).pipe(Command.withDescription(engine.description));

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
    }),
).pipe(
  Command.withDescription(
    `Composite documents whose cells run in ${phrase(Engines.engines.map((engine) => engine.name))} as one graph`,
  ),
);

/** The serve commands of engines whose hosts take flags of their own. */
const configured = new Map<string, typeof serveSqlCommand | typeof serveHurlCommand>([
  ["sql", serveSqlCommand],
  ["hurl", serveHurlCommand],
]);

const serveCommand = Command.make("serve").pipe(
  Command.withDescription("Serve a host's API and publish its discovery record"),
  Command.withSubcommands([
    ...Engines.engines.flatMap((engine) =>
      engine.load === undefined
        ? []
        : [configured.get(engine.kind) ?? serveEngineCommand(engine)],
    ),
    serveComposeCommand,
  ]),
);

const mcpCommand = Command.make(
  "mcp",
  {
    ...agentFlags,
    http: Flag.Boolean("http").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("Serve Streamable HTTP MCP at /mcp instead of stdio"),
    ),
    port: portFlag(2788),
    mcpTokenFile: Flag.String("mcp-token-file").pipe(
      Flag.optional,
      Flag.withMetavar("PATH"),
      Flag.withDescription(
        "With --http, read the token MCP clients send from a private file",
      ),
    ),
    printToken: Flag.Boolean("print-token").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription("With --http, print the token MCP clients send"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      const flags = yield* resolveConnection(config);
      const agentOptions = resolveAgentOptions(config, flags);
      const tokenFile = Option.getOrUndefined(config.mcpTokenFile);
      if (config.http) {
        const credential = yield* runAsync(() =>
          Credentials.mcp(
            tokenFile === undefined ? undefined : NodePath.resolve(tokenFile),
          ),
        );
        yield* untilSignal(
          "mcp",
          Effect.acquireUseRelease(
            Effect.flatMap(Effect.context<never>(), (context) =>
              Effect.tryPromise(async () => {
                const web = HttpRouter.toWebHandler(
                  AgentMcp.layerHttp(agentOptions).pipe(
                    Layer.provideMerge(Layer.succeedContext(Trace.observers(context))),
                  ),
                );
                const server = NodeHttp.createServer(
                  Http.nodeListener(
                    Http.guard(
                      {
                        handler: (request) => web.handler(request),
                        dispose: web.dispose,
                      },
                      credential.token,
                    ),
                  ),
                );
                await new Promise<void>((resolve, reject) => {
                  server.once("error", reject);
                  server.listen(config.port, "127.0.0.1", () => {
                    resolve();
                  });
                });
                const address = server.address();
                const port =
                  address !== null && typeof address === "object"
                    ? address.port
                    : config.port;
                const url = `http://127.0.0.1:${port}/mcp`;
                process.stdout.write(
                  [
                    `mori mcp listening on ${url}`,
                    "",
                    `  token file  ${credential.path}`,
                    ...(config.printToken ? [`  token       ${credential.token}`] : []),
                    "",
                    "Clients send the token as `Authorization: Bearer <token>`. To register the server with Claude Code:",
                    "",
                    `  claude mcp add --transport http mori ${url} --header "Authorization: Bearer $(cat ${Credentials.quoted(credential.path)})"`,
                    "",
                  ].join("\n"),
                );
                return { server, dispose: web.dispose };
              }),
            ),
            () => Effect.never,
            ({ server, dispose }) =>
              Effect.promise(async () => {
                // A client's event stream would otherwise keep the server open.
                server.closeAllConnections();
                await new Promise<void>((resolve) => {
                  server.close(() => {
                    resolve();
                  });
                });
                await dispose();
              }),
          ),
        );
        return;
      }
      if (tokenFile !== undefined || config.printToken) {
        return yield* Effect.fail(
          new UsageError("--mcp-token-file and --print-token require --http."),
        );
      }
      yield* untilSignal(
        "mcp",
        Layer.launch(AgentMcp.layer(agentOptions)).pipe(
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
  Command.withDescription(
    "Serve every host's documents to an agent over MCP (stdio or Streamable HTTP)",
  ),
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
      const name = agentName(config);
      const call = AgentShell.run(
        {
          ...options,
          identity: `${options.name}-shell`,
          // Each agent name keeps its own reads, so one agent's read never vouches for another's edit.
          reads:
            name === undefined
              ? undefined
              : NodePath.join(
                  NodePath.dirname(stateDir()),
                  "mori",
                  "agent-reads",
                  `${encodeURIComponent(name)}.json`,
                ),
        },
        config.args,
      );
      // A signal closes the renderer's browser, which removes its profile.
      const stopped = yield* untilSignal(
        "agent",
        Effect.map(call, (outcome) => {
          (outcome.ok ? process.stdout : process.stderr).write(outcome.output);
          if (!outcome.ok) {
            process.exitCode = 1;
          }
        }),
      );
      if (stopped !== undefined) {
        // The call has no answer, so its status says which signal ended it, as a shell does.
        process.exitCode = 128 + NodeOs.constants.signals[stopped];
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
        Credentials.read(Option.getOrUndefined(config.keyFile), "key-file"),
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
        Credentials.read(Option.getOrUndefined(config.keyFile), "key-file"),
      );
      yield* Effect.try({
        try: () => checkSqliteNode(),
        catch: (error) =>
          new UsageError(error instanceof Error ? error.message : String(error)),
      });

      const fromEnv = process.env.MARIMO_CHECKOUT;
      const checkout =
        Option.getOrUndefined(config.marimo) ?? (fromEnv === "" ? undefined : fromEnv);
      const baseHttp = yield* runAsync(() => Promise.resolve(httpSettings(config)));

      yield* untilSignal(
        "demo",
        Effect.gen(function* () {
          const layout = yield* writeExamples(config.dir);
          const available = layout.engines.filter(
            ({ implementation }) => lacking(implementation) === undefined,
          );
          const python =
            checkout === undefined
              ? undefined
              : yield* Marimo.serve({
                  checkout: NodePath.resolve(checkout),
                  notebooks: layout.python,
                }).pipe(Effect.forkScoped);
          const served = new Map<
            string,
            { readonly api: string; readonly token: string }
          >();

          // The Hurl examples call the other hosts, so Hurl starts once they serve.
          for (const { engine, implementation, directory } of available) {
            if (engine.kind !== "hurl") {
              served.set(
                engine.kind,
                yield* serveHost({
                  host: implementation.host({ root: directory }),
                  port: 0,
                  name: `mori-${engine.kind}`,
                }),
              );
            }
          }
          const marimo = python === undefined ? undefined : yield* Fiber.join(python);
          const http = demoHttp(
            [
              ...served,
              ...(marimo === undefined
                ? []
                : [["marimo", { api: marimo.url, token: marimo.token }] as const]),
            ],
            baseHttp,
          );
          const hurl = available.find(({ engine }) => engine.kind === "hurl");

          if (hurl !== undefined) {
            served.set(
              "hurl",
              yield* serveHost({
                host: hurlImplementation(http).host({ root: hurl.directory }),
                port: 0,
                name: "mori-hurl",
              }),
            );
          }
          const sources: Array<{
            grant: ComposeHost.Grant;
            file: string;
            cells: ReadonlyArray<string> | "all";
            neededBy: string;
          }> = [];
          const missing: Array<string> = [];
          /** Grants the composite host `file` of the `kind` host, which `neededBy` links. */
          const source = (
            kind: string,
            file: string,
            cells: ReadonlyArray<string> | "all",
            neededBy: string,
          ) => {
            const host =
              kind === "python"
                ? marimo && { name: "marimo", url: marimo.url, token: marimo.token }
                : served.has(kind)
                  ? {
                      name: `mori-${kind}`,
                      url: served.get(kind)?.api ?? "",
                      token: served.get(kind)?.token ?? "",
                    }
                  : undefined;
            const root =
              kind === "python"
                ? layout.python
                : available.find(({ engine }) => engine.kind === kind)?.directory;

            if (host === undefined || root === undefined) {
              return;
            }
            const path = NodePath.join(root, file);
            if (!NodeFs.lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
              missing.push(`  Missing ${path}. Required by ${neededBy}.`);
              return;
            }
            const grant: ComposeHost.Grant = {
              ...host,
              engine: kind,
              operations: [kind === "python" ? "runtime.execute" : "mori.value.read"],
              paths: [path],
            };
            sources.push({ grant, file, cells, neededBy });
          };
          source(
            "sql",
            "city_bikes.duckdb",
            ["rel-main.trips", "rel-main.stations", "rel-main.daily_demand"],
            "rides.mori",
          );
          source(
            "sql",
            "ecommerce_analytics.duckdb",
            ["rel-analytics.customer_ltv_segments", "rel-shop.orders"],
            "members.mori and checkout.mori",
          );
          source(
            "sql",
            "research_graph.sqlite",
            ["papers", "venues", "authorships", "authors", "institutions"].map(
              (table) => "rel-main." + table,
            ),
            "conference.mori and marimo.mori",
          );
          source(
            "js",
            "pricing.js",
            ["growth", "churn", "months", "economics"],
            "members.mori, its consumer checkout.mori, conference.mori, and marimo.mori",
          );
          source(
            "malloy",
            "shop.malloynb",
            ["regulars"],
            "coffee.mori, conference.mori, and marimo.mori",
          );
          source("malloy", "models/catalog.malloy", ["products"], "conference.mori");
          source("lua", "automata.lua", ["rule"], "conference.mori and marimo.mori");
          source(
            "hurl",
            "protocol.hurl",
            ["create", "write", "start", "run", "value", "stop", "delete"],
            "marimo.mori",
          );
          source("python", "queueing.py", "all", "checkout.mori");
          source(
            "python",
            "carbon_budget.py",
            "all",
            "conference.mori and marimo.mori",
          );
          /** Runs a source, and says which documents do without it when it fails. */
          const seed = ({
            grant,
            file,
            cells,
            neededBy,
          }: Omit<(typeof sources)[number], "grant"> & {
            grant: Pick<ComposeHost.Grant, "url" | "token">;
          }) =>
            Effect.tryPromise({
              try: () => Sources.seed(grant, file, cells),
              catch: (error) =>
                error instanceof Error ? error.message : String(error),
            }).pipe(
              Effect.match({
                onSuccess: () => [],
                onFailure: (why) => [
                  `  ${terminalText(`${file} did not run: ${why}`)}. Required by ${neededBy}.`,
                ],
              }),
            );
          const failed = yield* Effect.forEach(sources, seed, {
            concurrency: "unbounded",
          });
          const compose = yield* serveHost({
            host: ComposeHost.layer({
              root: layout.compose,
              grants: sources.map(({ grant }) => grant),
              engines: composeEngines(http),
              python: composePython(checkout),
            }),
            port: 0,
            name: "mori-compose",
          });
          failed.push(
            yield* seed({
              grant: { url: compose.api, token: compose.token },
              file: "coffee.mori",
              cells: ["hourly"],
              neededBy: "marimo.mori",
            }),
          );
          const composed = Engines.engines.filter((engine) =>
            engine.kind === "python"
              ? checkout !== undefined
              : available.some((entry) => entry.engine === engine),
          );
          const hosts: Array<Gateway.ManagedHost> = [
            ...available.flatMap(({ engine }) => {
              const host = served.get(engine.kind);

              return host === undefined
                ? []
                : [
                    {
                      id: engine.kind,
                      name: engine.name,
                      url: host.api,
                      token: host.token,
                      engine: engine.kind,
                      description: engine.description,
                    },
                  ];
            }),
            {
              id: "compose",
              name: "Composite",
              url: compose.api,
              token: compose.token,
              engine: "compose",
              description: `Documents whose ${phrase(composed.map((engine) => engine.name))} cells form one graph`,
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

          const web_ = yield* Web.serve({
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
              ...failed.flat(),
              ...hosts.map(
                (host) => `  ${(host.engine ?? host.name).padEnd(8)}${host.url}`,
              ),
              checkout === undefined
                ? paint(
                    "dim",
                    "  python skipped, in its own host and in composite documents: pass --marimo <checkout> or set MARIMO_CHECKOUT",
                  )
                : "",
              ...(hurl === undefined
                ? []
                : [
                    paint(
                      "dim",
                      `  github  ${String(http.variables?.github)}, ${
                        process.env.GITHUB_TOKEN
                          ? "with GITHUB_TOKEN"
                          : "anonymous at 60 requests an hour"
                      }`,
                    ),
                  ]),
              ...layout.engines.flatMap(({ engine, implementation }) => {
                const absent = lacking(implementation);

                return absent === undefined
                  ? []
                  : [
                      paint(
                        "dim",
                        `  ${engine.kind} skipped, in its own host and in composite documents: ${absent.hint}`,
                      ),
                    ];
              }),
              "",
              Web.describe(web_, config.printLaunchLink),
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
    untilSignal(
      "examples",
      Effect.map(writeExamples(dir), (layout) => {
        process.stdout.write(
          [
            `${paint("bold", "mori")} examples`,
            ...layout.engines.map(
              ({ engine, directory }) => `  ${engine.kind.padEnd(8)}${directory}`,
            ),
            `  python  ${layout.python}`,
            `  compose ${layout.compose}`,
            "",
          ].join("\n"),
        );
      }),
    ),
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
      Flag.withDescription("Cell id to keep the query in, such as mori_query"),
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
).pipe(Command.withDescription("Run code in a document and print the result"));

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
    patch: Flag.Boolean("patch").pipe(
      Flag.withDefault(false),
      Flag.withoutNegation,
      Flag.withDescription(
        "Write the report to the mori_audit cell in supported documents",
      ),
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
            patch: config.patch,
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
    Effect.provide(Layer.merge(nodePlatformLayer, Telemetry.layer(cliVersion))),
  );

/** The status the process ends with. Reports a failure that nothing else did. */
function exitStatus(exit: Exit.Exit<unknown, unknown>) {
  if (Exit.isSuccess(exit)) {
    return process.exitCode ?? 0;
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return 0;
  }
  const failure = Cause.squash(exit.cause);
  if (CliError.isCliError(failure) && failure._tag === "ShowHelp") {
    return failure.errors.length === 0 ? 0 : 1;
  }
  if (
    typeof failure !== "object" ||
    failure === null ||
    CliError.getUserMessage(failure) === undefined
  ) {
    process.stderr.write(
      `${paint("red", "mori:")} ${terminalText(Cause.pretty(exit.cause))}\n`,
    );
  }
  return 1;
}

if (import.meta.main) {
  const status = exitStatus(await Effect.runPromiseExit(runCli(process.argv.slice(2))));
  await Signals.endStdio();
  process.exit(status);
}
