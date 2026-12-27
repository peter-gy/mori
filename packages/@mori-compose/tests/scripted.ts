import * as Protocol from "@mori/core/Protocol";
import { Effect } from "effect";
import * as Child from "../src/Child.ts";
import type * as Engines from "../src/internal/engines.ts";

/**
 * A child that keeps a document and a runtime, analyzes every document as cells without
 * names, and runs nothing. It takes its calls from `calls` when given, which can deliver
 * records of the child's log to its owner.
 */
export const child = Effect.fnUntraced(function* (
  options: Child.Options,
  forms: Engines.Forms,
  calls:
    | Partial<Child.Child>
    | ((deliver: (entry: Child.Entry) => void) => Partial<Child.Child>) = {},
) {
  const records = yield* Child.inbox(options);
  const contents: Child.Contents = { cells: new Map(), etag: "e", orderEtag: "o" };
  const started: Protocol.Runtime = {
    id: Protocol.Schemas.RuntimeId.make(`rt-${options.name}`),
    notebook_id: Protocol.Schemas.NotebookId.make(options.name),
    marimo_version: null,
    created_at: Protocol.Schemas.Timestamp.make(new Date(0).toISOString()),
    state: { status: "ready" },
  };
  let runtime: Protocol.Runtime | null = null;
  const scripted: Child.Child = {
    id: options.name,
    forms,
    document: Effect.succeed(contents),
    edit: () => Effect.fail(new Child.ChildError({ message: "No edits" })),
    readValue: () => Effect.succeed(null),
    live: Effect.sync(() => runtime),
    start: Effect.sync(() => (runtime = started)),
    stop: Effect.sync(() => {
      runtime = null;
    }),
    run: () => Effect.fail(new Child.ChildError({ message: "No runs" })),
    cancel: () => Effect.void,
    reply: () => Effect.void,
    analysis: records.analysis,
    drain: records.drain,
    lost: records.lost,
    ...(typeof calls === "function" ? calls(records.deliver) : calls),
  };

  return scripted;
});
