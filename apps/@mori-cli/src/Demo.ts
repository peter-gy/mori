/** The `mori demo` and `mori examples` commands. @module */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import { ComposeHost, Engines, Marimo } from "@mori/compose";
import type * as Gateway from "@mori/gateway/Gateway";
import type * as HurlEngine from "@mori/hurl";
import { make as hurlImplementation } from "@mori/hurl/host";
import { checkSqliteNode } from "@mori/sql/host";
import { Effect, Fiber, Option, Redacted } from "effect";
import * as Credentials from "./Credentials.ts";
import * as Examples from "./Examples.ts";
import { httpSettings } from "./HttpFlags.ts";
import type { HttpFlagValues } from "./HttpFlags.ts";
import { phrase, runAsync, untilSignal } from "./Program.ts";
import { serveHost } from "./Serve.ts";
import * as Signals from "./Signals.ts";
import { composeEngines, composePython, lacking } from "./Serving.ts";
import * as Sources from "./Sources.ts";
import { paint, terminalText } from "./Terminal.ts";
import { UsageError } from "./Usage.ts";
import * as Web from "./Web.ts";
import * as WebBuild from "./WebBuild.ts";

/**
 * Writes the examples into `dir`, or `mori-examples` without one. A signal waits for the
 * directory under way, so none is left half written beside its place.
 */
const writeExamples = (dir: Option.Option<string>) =>
  Effect.uninterruptible(
    Signals.naming(
      "the examples are written",
      runAsync(() => Examples.write(Option.getOrUndefined(dir) ?? "mori-examples")),
    ),
  );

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

/** `mori demo`, until a signal stops it. */
export const demo = (
  config: Web.Flags &
    HttpFlagValues & {
      readonly marimo: Option.Option<string>;
      readonly dir: Option.Option<string>;
    },
) =>
  Effect.gen(function* () {
    const web = yield* runAsync(() =>
      Promise.resolve(WebBuild.required(Option.getOrUndefined(config.web))),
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
        const started = yield* Effect.forEach(
          available.filter(({ engine }) => engine.kind !== "hurl"),
          ({ engine, implementation, directory }) =>
            Effect.map(
              serveHost({
                host: implementation.host({ root: directory }),
                port: 0,
                name: `mori-${engine.kind}`,
              }),
              (host) => [engine.kind, host] as const,
            ),
          { concurrency: "unbounded" },
        );

        for (const [kind, host] of started) {
          served.set(kind, host);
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
        source("python", "carbon_budget.py", "all", "conference.mori and marimo.mori");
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
            catch: (error) => (error instanceof Error ? error.message : String(error)),
          }).pipe(
            Effect.match({
              onSuccess: () => [],
              onFailure: (why) => [
                `  ${terminalText(`${file} did not run: ${why}`)}. Required by ${neededBy}.`,
              ],
            }),
          );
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
          signIn: Option.getOrUndefined(config.signIn),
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

        // A document that links one of these sources waits for it and follows what it
        // binds, so people can open anything meanwhile.
        const ran = yield* Effect.forEach(
          [
            ...sources,
            {
              grant: { url: compose.api, token: compose.token },
              file: "coffee.mori",
              cells: ["hourly"],
              neededBy: "marimo.mori",
            },
          ],
          seed,
          { concurrency: "unbounded" },
        );
        process.stdout.write(
          [
            ...ran.flat(),
            paint("dim", "Done running the documents that others link to."),
            "",
          ].join("\n"),
        );

        return yield* Effect.never;
      }),
    );
  });

/** `mori examples`. */
export const examples = (dir: Option.Option<string>) =>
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
  );
