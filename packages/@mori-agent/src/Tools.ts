/**
 * The agent toolkit: one tool per host protocol operation, plus the tools that read
 * and follow notebook streams.
 *
 * An operation's tool is named after its id with dots replaced by underscores, so
 * `runtime.run` is `runtime_run`, and takes its description from the protocol
 * contract. The same {@link toolkit} is served over MCP by `mori mcp` and from the
 * shell by `mori agent`, so both offer the same tools with the same parameters and
 * results. `Handlers.layer` implements them.
 *
 * @module
 */
import { Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import * as Failure from "./Failure.ts";

const tool = <const Name extends string, Fields extends Schema.Struct.Fields>(
  name: Name,
  description: string,
  fields: Fields,
) =>
  Tool.make(name, {
    description,
    parameters: Schema.Struct(fields),
    success: Schema.Json,
    failure: Failure.Failure,
    failureMode: "return",
  });

const host = Schema.String.annotate({
  description: "The host's id as catalog_read lists it, such as mori-sql.",
});
const notebook = Schema.String.annotate({
  description: "The notebook's id, or its path or name as catalog_read lists it.",
});
const target = { host, notebook };
/** Lists every host, its projects and notebooks, and what each notebook permits. */
export const CatalogRead = tool(
  "catalog_read",
  "Lists the hosts running on this machine with their projects, their notebooks (id, path, runtime status, who is attached, and the operations each permits), and the guides each host declares. Start here.",
  {
    host: Schema.optionalKey(
      host.annotate({ description: "Only this host. Defaults to every host." }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Reads one notebook through its stream. */
export const NotebookRead = tool(
  "notebook_read",
  "Reads one notebook as every client sees it: each cell's code, language, etag, freshness, source parameters, output, console, and error, the runtime, live bindings, the canvas, and the guide for working with this notebook. Returns the stream cursor that notebook_follow resumes from. Records what you read, so notebook_edit can fill in etags.",
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Only these cells, by id or name. Defaults to every cell.",
      }),
    ),
    code: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include each cell's code. Defaults to true.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Follows a notebook's stream from a cursor. */
export const NotebookFollow = tool(
  "notebook_follow",
  "Waits for what happened in a notebook since a cursor from notebook_read or an earlier notebook_follow: changed cells, runs and their results, messages people sent with notebook_emit, and who attached. With `run`, waits until that run completes and returns its results. Returns the next cursor.",
  {
    ...target,
    cursor: Schema.String.annotate({
      description: "Where to resume, from notebook_read or notebook_follow.",
    }),
    run: Schema.optionalKey(
      Schema.String.annotate({ description: "Wait for this run to complete." }),
    ),
    timeout_ms: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
        description: "How long to wait for events. Defaults to 10000.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Every tool, in the order an agent meets them. */
export const toolkit = Toolkit.make(CatalogRead, NotebookRead, NotebookFollow);
