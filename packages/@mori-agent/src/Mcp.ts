/**
 * Serves the agent toolkit as an MCP server over stdio (`mori mcp`) or Streamable HTTP
 * (`mori mcp --http`).
 *
 * {@link registrations} declares the shared MCP surface once: the 12-tool toolkit with
 * dynamic visibility filtering, live `notifications/tools/list_changed` polling,
 * Markdown guide and canvas schema resources with host/notebook completions, the
 * SEP-2640 `mori-notebooks` skill, and reusable workflow prompts. {@link layer} mounts
 * it on stdio and {@link layerHttp} mounts it on an Effect `HttpRouter` at `/mcp`.
 *
 * @example
 * ```ts
 * import { Effect, Layer } from "effect";
 * import * as Mcp from "@mori/agent/Mcp";
 *
 * Layer.launch(Mcp.layer({ name: "claude-code" })).pipe(Effect.runFork);
 * ```
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import {
  Effect,
  Layer,
  Logger,
  PlatformError,
  Schedule,
  Schema,
  Sink,
  Stdio,
  Stream,
} from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import type { HttpRouter } from "effect/http";
import * as Handlers from "./Handlers.ts";
import * as Hosts from "./Hosts.ts";
import * as Instructions from "./Instructions.ts";
import * as Local from "./Local.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import * as Skill from "./Skill.ts";
import * as Tools from "./Tools.ts";

/** The server's name and version as MCP clients see them. */
export const server = { name: "mori", version: "0.2.0" };

/** Supported MCP protocol revisions, newest first. */
export const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;

/**
 * What an agent reads when it connects: what mori is, the hosts running now with the
 * guides each declares, and where to start. The rules and guides themselves come from
 * `catalog` (`guide: true`) and `notebook_read`, so first contact stays short.
 */
export function instructions({ hosts, failure }: Hosts.Look): string {
  const listed =
    hosts.length === 0 && failure !== null
      ? `${failure.problem.title}. ${failure.problem.detail ?? ""} ${failure.next}`
      : hosts.length === 0
        ? "No hosts are running yet. Start one, such as `mori demo`, then call catalog."
        : hosts
            .map((host) => {
              const guides = host.catalog.state.guides
                .values()
                .filter((guide) => guide.layer === "host")
                .map((guide) => guide.title)
                .toArray();
              const notebooks = host.catalog.state.notebooks.size;
              return `- \`${host.id}\`: ${notebooks} ${notebooks === 1 ? "notebook" : "notebooks"}${guides.length === 0 ? "" : `. ${guides.join("; ")}`}`;
            })
            .join("\n");
  return [
    "# mori notebooks",
    Instructions.connect.about,
    "## Hosts running now",
    listed,
    "## Where to start",
    Instructions.connect.start,
  ].join("\n\n");
}

/** Standard input and output of this process, as `McpServer.layerStdio` reads them. */
const stdio = Layer.succeed(
  Stdio.Stdio,
  Stdio.make({
    args: Effect.sync(() => process.argv.slice(2)),
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Effect.callback<void>((resume) => {
          process.stdout.write(chunk, () => resume(Effect.void));
        }),
      ),
    stderr: () =>
      Sink.forEach((chunk: string | Uint8Array) =>
        Effect.sync(() => {
          process.stderr.write(chunk);
        }),
      ),
    stdin: Stream.fromAsyncIterable(
      process.stdin as AsyncIterable<Uint8Array>,
      (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          module: "Stdio",
          method: "stdin",
          cause,
        }),
    ),
  }),
);

/** Returns each tool result as one block of JSON text. */
const json = (result: unknown) => [
  { type: "text" as const, text: JSON.stringify(result) },
];

/**
 * Returns a render as its metadata in a text block, then the image itself, or the SVG
 * or HTML document as an embedded resource.
 */
const rendered = (result: Schema.Json): McpSchema.CallToolResult["content"] => {
  const decoded = Renders.decodeResult(result);
  if (decoded === undefined) {
    return json(result);
  }
  const { data, ...metadata } = decoded;
  const text = { type: "text" as const, text: JSON.stringify(metadata) };
  return metadata.mime_type.startsWith("image/") && metadata.format === "png"
    ? [
        text,
        {
          type: "image" as const,
          data: Buffer.from(data, "base64"),
          mimeType: metadata.mime_type,
        },
      ]
    : [
        text,
        {
          type: "resource" as const,
          resource: {
            uri: `mori://renders/${metadata.key}`,
            mimeType: metadata.mime_type,
            text: Buffer.from(data, "base64").toString("utf8"),
          },
        },
      ];
};

/**
 * Lists core reading tools always, and operation-backed tools only while a connected
 * host advertises at least one operation the tool covers.
 */
const advertisedOnly = McpServer.visibility(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    return ({ target }: { readonly target: string }) =>
      Effect.map(hosts.advertised, (advertised) => Tools.offers(target, advertised));
  }),
);

/**
 * Looks for hosts every two seconds and tells the client to list the tools again when
 * the operations they advertise change, as when a host starts or stops.
 */
const announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    const mcp = yield* McpServer.McpServer;
    let listed = [...(yield* hosts.advertised)].sort().join(" ");
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* hosts.hosts;
        const now = [...(yield* hosts.advertised)].sort().join(" ");
        if (now !== listed) {
          listed = now;
          yield* mcp.notifications["notifications/tools/list_changed"]({});
        }
      }).pipe(Effect.repeat(Schedule.spaced("2 seconds"))),
    );
  }),
);

const hostParam = McpSchema.param("host", Schema.String);
const notebookParam = McpSchema.param("notebook", Schema.String);

/** Completes running host ids matching `prefix`. */
const completeHost = (hosts: Hosts.Interface, prefix: string) =>
  hosts.hosts.pipe(
    Effect.map(({ hosts: running }) =>
      running.map((entry) => entry.id).filter((id) => id.startsWith(prefix)),
    ),
    Effect.orElseSucceed(() => [] as Array<string>),
  );

/** Completes notebook paths or names across running hosts matching `prefix`. */
const completeNotebook = (hosts: Hosts.Interface, prefix: string) =>
  hosts.hosts.pipe(
    Effect.map(({ hosts: running }) =>
      running
        .flatMap((entry) =>
          [...entry.catalog.state.notebooks.values()].map(
            (nb) => nb.path ?? nb.name ?? nb.id,
          ),
        )
        .filter((name) => name.startsWith(prefix)),
    ),
    Effect.orElseSucceed(() => [] as Array<string>),
  );

/**
 * Shared MCP registrations: the 12-tool toolkit, dynamic visibility, host-change
 * notifications, guide and canvas schema resources, workflow prompts, and the
 * `mori-notebooks` skill.
 */
export const registrations = (
  hosts: Hosts.Interface,
  initial: ReadonlyArray<Hosts.Host>,
  options: { readonly announceChanges?: boolean } = {},
) =>
  Layer.mergeAll(
    McpServer.toolkit(Tools.toolkit, {
      content: {
        ...Object.fromEntries(
          Object.keys(Tools.toolkit.tools).map((name) => [name, json]),
        ),
        notebook_render: rendered,
      },
    }).pipe(Layer.provide(Handlers.layer), Layer.provide(advertisedOnly.layer)),
    ...(options.announceChanges === false ? [] : [announce]),
    McpServer.resource({
      uri: "mori://guide",
      name: "mori guide",
      description: "How to work with notebooks on mori and marimo hosts.",
      mimeType: "text/markdown",
      content: Effect.succeed(
        `# ${Instructions.instructions.title}\n\n${Instructions.instructions.body}\n`,
      ),
    }),
    McpServer.resource`mori://hosts/${hostParam}/notebooks/${notebookParam}/guide`({
      name: "notebook guide",
      description:
        "The guide composed for one notebook: toolkit instructions, host and engine guides, project AGENTS.md, and the notebook's own guidance.",
      mimeType: "text/markdown",
      completion: {
        host: (prefix) => completeHost(hosts, prefix),
        notebook: (prefix) => completeNotebook(hosts, prefix),
      },
      content: (_uri, host, notebook) =>
        hosts.open({ host, notebook }).pipe(
          Effect.map((opened) => Handlers.guideOf(opened).text),
          Effect.orElseSucceed(() => `No notebook ${notebook} on host ${host}.`),
        ),
    }),
    McpServer.resource({
      uri: "mori://canvas/schema",
      name: "canvas schema",
      description:
        "The JSON Schema of mori.canvas and of the canvas patch `notebook_edit` (`canvas`) takes.",
      mimeType: "application/json",
      content: Effect.sync(() =>
        JSON.stringify({
          canvas: Schema.toJsonSchemaDocument(Canvas.Canvas),
          patch: Schema.toJsonSchemaDocument(Canvas.Patch),
        }),
      ),
    }),
    McpServer.prompt({
      name: "explore_notebook",
      title: "Explore a notebook",
      description:
        "Orient on a notebook's computation graph, key tables, bindings, and rendered visuals.",
      parameters: {
        host: Schema.String,
        notebook: Schema.String,
      },
      completion: {
        host: (prefix) => completeHost(hosts, prefix),
        notebook: (prefix) => completeNotebook(hosts, prefix),
      },
      content: ({ host, notebook }) =>
        Effect.succeed(
          [
            `Inspect notebook \`${notebook}\` on host \`${host}\`:`,
            "1. Call `notebook_read` for the graph overview, unread guidance, bindings, and canvas.",
            "2. For any SQL host, inspect schema relations with `data_query` (`catalog: {}`).",
            "3. Inspect key cells in full with `notebook_read` (`cells`) and verify chart outputs visually with `notebook_render`.",
            "4. Summarize the computation graph, live inputs, key outputs, and any stale or failed cells.",
          ].join("\n"),
        ),
    }),
    McpServer.prompt({
      name: "audit_notebook",
      title: "Audit graph freshness and outputs",
      description:
        "Check a notebook for stale, unexecuted, manual-held, or failing cells and verify downstream consistency.",
      parameters: {
        host: Schema.String,
        notebook: Schema.String,
      },
      completion: {
        host: (prefix) => completeHost(hosts, prefix),
        notebook: (prefix) => completeNotebook(hosts, prefix),
      },
      content: ({ host, notebook }) =>
        Effect.succeed(
          [
            `Audit notebook \`${notebook}\` on host \`${host}\`:`,
            "1. Call `notebook_read` to inspect every cell's status, dependencies (`defs`/`refs`), and `waits_for` chains.",
            "2. Report stale, failed, unexecuted, and manual-held cells without running manual cells unless explicitly asked.",
            "3. For non-manual stale cells, run them with `notebook_run` and verify outputs with `data_query` or `notebook_render`.",
            "4. Report any broken assumptions, stale dependencies, or unsaved changes.",
          ].join("\n"),
        ),
    }),
    McpServer.prompt({
      name: "design_canvas",
      title: "Arrange outputs on the canvas",
      description:
        "Organize a notebook's key charts, tables, and Markdown summaries into spatial canvas frames and verify the rendered layout.",
      parameters: {
        host: Schema.String,
        notebook: Schema.String,
      },
      completion: {
        host: (prefix) => completeHost(hosts, prefix),
        notebook: (prefix) => completeNotebook(hosts, prefix),
      },
      content: ({ host, notebook }) =>
        Effect.succeed(
          [
            `Design a clear canvas for notebook \`${notebook}\` on host \`${host}\`:`,
            "1. Call `notebook_read` to see existing cells, outputs, and current `canvas` frames.",
            '2. Group complementary outputs into concise frames via `notebook_edit` (`canvas`), placing frames with relative positions like `{"right_of": "cells"}`.',
            "3. Call `notebook_render` (`canvas: true` or `frame`) to visually inspect alignment, readability, and contrast, and refine if needed.",
          ].join("\n"),
        ),
    }),
    McpServer.skill({
      uri: `skill://${Skill.name}/SKILL.md`,
      files: { "SKILL.md": "", ...Skill.files(initial) },
    }),
  );

/** How `mori mcp` reaches hosts, and the web build its renders draw pages with. */
export interface Options extends Local.Options {
  /** The built web app. Without it, notebook_render draws only images and SVG. */
  readonly web?: string | undefined;
}

/** Options for mounting mori's MCP server on Streamable HTTP. */
export interface HttpOptions extends Options {
  /** Route path on the HTTP router. Defaults to `"/mcp"`. */
  readonly path?: HttpRouter.PathInput | undefined;
  /** Origins allowed to post to the MCP endpoint. */
  readonly allowedOrigins?: ReadonlyArray<string> | undefined;
}

const localServices = (options: Options) =>
  Layer.mergeAll(
    Reads.memory,
    Local.layer(options).pipe(Layer.provide(Layer.succeed(Local.Web, options.web))),
  );

/**
 * Runs the MCP server on this process's standard input and output until the client
 * closes it.
 */
export const layer = (options: Options) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const hosts = yield* Hosts.Service;
      const found = yield* hosts.hosts;
      return McpServer.layerStdio({
        ...server,
        description:
          "Work with the notebooks of every mori and marimo host on this machine",
        instructions: instructions(found),
        protocols,
        onStdinEnd: "interrupt",
        registrations: registrations(hosts, found.hosts),
      });
    }),
  ).pipe(
    Layer.provide(stdio),
    // Standard output carries the protocol, so logs go to standard error.
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
    Layer.provide(localServices(options)),
  );

/**
 * Registers mori's MCP server on an Effect `HttpRouter` over Streamable HTTP (default
 * `/mcp`), sharing the exact same tools, visibility, resources, prompts, and skill as
 * stdio `mori mcp`.
 *
 * It answers any request without an `Origin`, so put `Http.guard` from `@mori/core/Http`
 * in front of it: its tools run code on every host they reach.
 */
export const layerHttp = (options: HttpOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const hosts = yield* Hosts.Service;
      const found = yield* hosts.hosts;
      return McpServer.layerHttp({
        ...server,
        path: options.path ?? "/mcp",
        description:
          "Work with the notebooks of every mori and marimo host on this machine",
        instructions: instructions(found),
        protocols,
        allowedOrigins: options.allowedOrigins,
        registrations: registrations(hosts, found.hosts),
      });
    }),
  ).pipe(Layer.provide(localServices(options)));
