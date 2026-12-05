/**
 * Serves the agent toolkit as an MCP server over standard input and output.
 *
 * `mori mcp` runs {@link layer}. A harness launches it as a subprocess, reads the
 * {@link instructions} at connect, and calls the same tools `mori agent` runs from a
 * shell. The server finds hosts through local discovery when it starts and again on
 * every `catalog_read`, so hosts started later appear without a restart.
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
import { McpProtocol, McpServer } from "effect/ai";
import type { McpSchema } from "effect/ai";
import * as Instructions from "./Instructions.ts";
import * as Hosts from "./Hosts.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import * as Skill from "./Skill.ts";
import * as Handlers from "./Handlers.ts";
import * as Tools from "./Tools.ts";

/** The server's name and version as MCP clients see them. */
export const server = { name: "mori", version: "0.1.0" };

/**
 * What an agent reads when it connects: what mori is, the hosts running now with the
 * guides each declares, and where to start. The rules and guides themselves come from
 * guide_read and notebook_read, so first contact stays short.
 */
export function instructions(hosts: ReadonlyArray<Hosts.Host>): string {
  const listed =
    hosts.length === 0
      ? "No hosts are running yet. Start one, such as `mori demo`, then call catalog_read."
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
    "These tools read and change the notebooks that mori and marimo hosts serve on this machine: SQL, JavaScript, Lua, Malloy, Python (marimo), and composite notebooks that mix them. People may be working in the same notebooks, so change them only through these tools.",
    "## Hosts running now",
    listed,
    "## Where to start",
    "catalog_read lists each host's notebooks and the operations each notebook permits. guide_read returns the rules every host shares, and with a host and notebook, everything that applies to that notebook from its host, engines, project, and the notebook itself. Read it before your first change to a notebook. notebook_read returns an overview of a notebook's cells with their status, the names they define and read, and a line that says what each result is, such as `table: 4 rows × 3 columns (region, orders, revenue)` or `line chart: Monthly revenue`, then its bindings and canvas, led by any guidance you have not read yet. Pass `cells` for the code and full results of the cells you work on. notebook_render shows a cell's output, a frame, or the canvas as an image.",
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
 * Lists the reading tools always, and an operation's tool only while a connected host
 * advertises the operation, so an agent sees the operations it can perform now.
 */
const advertisedOnly = McpServer.visibility(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    return ({ target }: { readonly target: string }) =>
      Effect.map(hosts.advertised, (advertised) => {
        const operation = Tools.operations.get(target);
        return operation === undefined || advertised.has(operation);
      });
  }),
);

/**
 * Looks for hosts every two seconds and tells the client to list the tools again when
 * the operations they advertise change, as when a host starts or stops.
 */
const announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    const server = yield* McpServer.McpServer;
    let listed = [...(yield* hosts.advertised)].sort().join(" ");
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        yield* hosts.hosts;
        const now = [...(yield* hosts.advertised)].sort().join(" ");
        if (now !== listed) {
          listed = now;
          yield* server.notifications["notifications/tools/list_changed"]({});
        }
      }).pipe(Effect.repeat(Schedule.spaced("2 seconds"))),
    );
  }),
);

/** How `mori mcp` reaches hosts, and the web build its renders draw pages with. */
export interface Options extends Hosts.Options {
  /** The built web app. Without it, notebook_render draws only images and SVG. */
  readonly web?: string | undefined;
}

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
        instructions: instructions(found.hosts),
        protocols: [
          McpProtocol.v2025_11_25,
          McpProtocol.v2025_06_18,
          McpProtocol.v2025_03_26,
        ],
        onStdinEnd: "interrupt",
        registrations: Layer.mergeAll(
          McpServer.toolkit(Tools.toolkit, {
            content: {
              ...Object.fromEntries(
                Object.keys(Tools.toolkit.tools).map((name) => [name, json]),
              ),
              notebook_render: rendered,
            },
          }).pipe(Layer.provide(Handlers.layer), Layer.provide(advertisedOnly.layer)),
          announce,
          McpServer.resource({
            uri: "mori://guide",
            name: "mori guide",
            description: "How to work with notebooks on mori and marimo hosts.",
            mimeType: "text/markdown",
            content: Effect.succeed(
              `# ${Instructions.instructions.title}\n\n${Instructions.instructions.body}\n`,
            ),
          }),
          McpServer.resource`mori://hosts/${Schema.String}/notebooks/${Schema.String}/guide`(
            {
              name: "notebook guide",
              description:
                "The guide composed for one notebook: the toolkit's instructions, its host and engines, its project's AGENTS.md, and the notebook's own guidance.",
              mimeType: "text/markdown",
              content: (_uri, host, notebook) =>
                hosts.open({ host, notebook }).pipe(
                  Effect.map((opened) => Handlers.guideOf(opened).text),
                  Effect.orElseSucceed(
                    () => `No notebook ${notebook} on host ${host}.`,
                  ),
                ),
            },
          ),
          McpServer.resource({
            uri: "mori://canvas/schema",
            name: "canvas schema",
            description:
              "The JSON Schema of mori.canvas and of the canvas patch canvas_edit takes.",
            mimeType: "application/json",
            content: Effect.sync(() =>
              JSON.stringify({
                canvas: Schema.toJsonSchemaDocument(Canvas.Canvas),
                patch: Schema.toJsonSchemaDocument(Canvas.Patch),
              }),
            ),
          }),
          McpServer.skill({
            uri: `skill://${Skill.name}/SKILL.md`,
            files: { "SKILL.md": "", ...Skill.files(found.hosts) },
          }),
        ),
      });
    }),
  ).pipe(
    Layer.provide(stdio),
    // Standard output carries the protocol, so logs go to standard error.
    Layer.provide(Layer.succeed(Logger.LogToStderr, true)),
    Layer.provide(Reads.memory),
    Layer.provide(Layer.succeed(Renders.Web, options.web)),
    Layer.provideMerge(Hosts.layer(options)),
  );
