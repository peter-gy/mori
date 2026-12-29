#!/usr/bin/env bun
/**
 * The `mori` command, which serves hosts and inspects, watches, queries, and audits
 * the documents of any host on this machine.
 *
 * @module
 */
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as PlatformNodePath from "@effect/platform-node-shared/NodePath";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import * as NodeTerminal from "@effect/platform-node-shared/NodeTerminal";
import * as Engines from "@mori/compose/Engines";
import type * as Engine from "@mori/core/Engine";
import { Cause, Console, Effect, Exit, Layer, Option } from "effect";
import { Argument, CliError, CliOutput, Command, Flag } from "effect/cli";
import type * as Agents from "./Agents.ts";
import type * as Commands from "./Commands.ts";
import type * as Connect from "./Connect.ts";
import type { ConnectionFlagValues } from "./Connection.ts";
import type * as Demo from "./Demo.ts";
import { phrase, runAsync } from "./Program.ts";
import type * as Serving from "./Serving.ts";
import * as Signals from "./Signals.ts";
import * as Telemetry from "./Telemetry.ts";
import { paint, terminalText } from "./Terminal.ts";

const cliVersion = "0.0.0";

/**
 * Runs a command with the module that does its work, which only that command loads. The
 * hosts, the renderer, and the agent's tools take most of a second to load together, and
 * a command such as `mori --help` needs none of them.
 */
const loaded = <M, A, E, R>(
  load: () => Promise<M>,
  run: (module: M) => Effect.Effect<A, E, R>,
) => Effect.flatMap(Effect.promise(load), run);

const serving = <A, E, R>(run: (module: typeof Serving) => Effect.Effect<A, E, R>) =>
  loaded(() => import("./Serving.ts"), run);

const demos = <A, E, R>(run: (module: typeof Demo) => Effect.Effect<A, E, R>) =>
  loaded(() => import("./Demo.ts"), run);

const agents = <A, E, R>(run: (module: typeof Agents) => Effect.Effect<A, E, R>) =>
  loaded(() => import("./Agents.ts"), run);

/** Runs a client command against the host its flags name. */
const connected = (
  config: ConnectionFlagValues,
  run: (commands: typeof Commands, flags: Connect.Flags) => Promise<void>,
) =>
  loaded(
    () => Promise.all([import("./Connection.ts"), import("./Commands.ts")]),
    ([{ connection }, commands]) =>
      Effect.flatMap(connection(config), (flags) =>
        runAsync(() => run(commands, flags)),
      ),
  );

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
  signIn: Flag.String("sign-in").pipe(
    Flag.withMetavar("PATH"),
    Flag.withDescription(
      "Path on the public origin that sends a browser on with a launch link",
    ),
    Flag.filter(
      (path) => /^\/(?![/\\])/.test(path),
      (path) => `--sign-in takes a path such as /open, not ${path}.`,
    ),
    Flag.optional,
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
  (config) => serving((module) => module.sql(config)),
).pipe(Command.withDescription(Engines.sql.description));

const serveHurlCommand = Command.make(
  "hurl",
  {
    ...serveCommonFlags,
    ...httpFlags,
    path: Argument.String("path").pipe(
      Argument.withDescription("Directory of Hurl files to serve"),
    ),
  },
  (config) => serving((module) => module.hurl(config)),
).pipe(Command.withDescription(Engines.hurl.description));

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
    (config) => serving((module) => module.engine(engine, config)),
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
  (config) => serving((module) => module.compose(config)),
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
  (config) => agents((module) => module.mcp(config)),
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
  (config) => agents((module) => module.agent(config)),
).pipe(
  Command.withDescription("Call the agent tools from a shell, JSON in and JSON out"),
);

const webCommand = Command.make(
  "web",
  webFlags("Stop the gateway from scanning for hosts"),
  (config) =>
    loaded(
      () => import("./Web.ts"),
      (module) => module.command(config),
    ),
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
  (config) => demos((module) => module.demo(config)),
).pipe(
  Command.withShortDescription(
    "Serve example SQL, JavaScript, C++, Mojo, Lua, Malloy, Hurl, R, composite, and Python hosts in the browser",
  ),
  Command.withDescription(
    "Serve example SQL, JavaScript, C++, Mojo, Lua, Malloy, Hurl, R, composite, and Python hosts in the browser. --no-discovery stops the gateway from scanning for hosts. Demo hosts still publish records.",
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
  ({ dir }) => demos((module) => module.examples(dir)),
).pipe(Command.withDescription("Write the example databases and documents"));

const hostsCommand = Command.make("hosts", connectionFlags, (config) =>
  connected(config, (commands, flags) => commands.hosts(flags)),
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
    connected(config, (commands, flags) =>
      commands.inspect(flags, Option.getOrUndefined(config.document)),
    ),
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
    connected(config, (commands, flags) =>
      commands.watch(flags, Option.getOrUndefined(config.document)),
    ),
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
    connected(config, (commands, flags) =>
      commands.query(
        {
          ...flags,
          cell: Option.getOrUndefined(config.cell),
          start: !config.noStart,
        },
        config.document,
        config.code.join(" "),
      ),
    ),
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
    connected(config, (commands, flags) =>
      commands.audit(
        {
          ...flags,
          run: !config.noRun,
          start: config.start,
          patch: config.patch,
        },
        Option.getOrUndefined(config.document),
      ),
    ),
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
