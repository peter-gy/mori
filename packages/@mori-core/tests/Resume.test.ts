/**
 * The promise the host protocol makes a reconnecting client: at `ready`, the view it
 * resumed matches a fresh snapshot with the same filters, and it missed no custom event
 * unless the host sent `reset`. Random histories of one notebook and of the catalog are
 * read as a client reads them, with a cursor taken anywhere along the way.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Protocol from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import { cell, project, projectId, watch } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = Schemas.NotebookId.make("n1");
const n2 = Schemas.NotebookId.make("n2");

/** What a client reads of an event. */
interface Received {
  readonly event: string;
  readonly id?: string | undefined;
  readonly data: Records.Entry["data"];
}

/** The records a client holds, and the custom events it was sent since its last reset. */
interface View {
  readonly records: ReadonlyMap<string, Protocol.Json | undefined>;
  readonly customs: ReadonlyArray<Protocol.Json | undefined>;
  readonly reset: boolean;
}

const empty: View = { records: new Map(), customs: [], reset: false };
const items = new Set(["output", "console", "input", "variable"]);

/** The text of a record's own field, or undefined when it has none. */
const field = (record: Protocol.Json | undefined, name: string) => {
  const value =
    typeof record === "object" && record !== null
      ? new Map(Object.entries(record)).get(name)
      : undefined;

  return typeof value === "string" ? value : undefined;
};

/** Folds events into the records a client holds, as the protocol tells it to. */
const fold = (start: View, events: ReadonlyArray<Received>): View => {
  let records = new Map(start.records);
  let customs = [...start.customs];
  let reset = start.reset;

  for (const { event, data } of events) {
    if (event === "ready" || event.startsWith("attachment")) {
      // Every stream attaches itself, so two readers never see the same attachments.
      continue;
    }
    if (event === "reset") {
      records = new Map();
      customs = [];
      reset = true;
      continue;
    }
    if (event === "custom") {
      customs.push(data["custom"]);
      continue;
    }
    if (event.endsWith(".removed")) {
      const kind = event.slice(0, -".removed".length);
      records.delete(`${kind}:${String(data["id"])}`);
      for (const [key, record] of records) {
        const [held = ""] = key.split(":");
        if (
          (kind === "execution" &&
            items.has(held) &&
            field(record, "execution_id") === data["id"]) ||
          (kind === "notebook" && field(record, "notebook_id") === data["id"])
        ) {
          records.delete(key);
        }
      }
      continue;
    }
    const record = data[event];
    const id = field(record, "id") ?? field(record, "notebook_id") ?? "";
    records.set(`${event}:${id}`, record);
  }

  return { records, customs, reset };
};

const comparable = (view: View) =>
  Object.fromEntries([...view.records].toSorted(([a], [b]) => a.localeCompare(b)));

/** Which stream a reader opens and what it selects. `run` names the latest run. */
interface Reader {
  readonly notebook: boolean;
  readonly kinds?: string;
  readonly run?: true;
}

const readers: ReadonlyArray<Reader> = [
  { notebook: true },
  { notebook: true, kinds: "cell,document" },
  { notebook: true, kinds: "run,execution,output,console,variable" },
  { notebook: true, kinds: "mori.composite,mori.links,analysis" },
  { notebook: true, kinds: "runtime,mori.binding,custom" },
  { notebook: true, kinds: "run,mori.segment" },
  { notebook: true, run: true },
  { notebook: false },
  { notebook: false, kinds: "notebook,runtime" },
  { notebook: false, kinds: "mori.composite" },
];

const commands = [
  "open",
  "open",
  "open",
  "create",
  "replace",
  "delete",
  "start",
  "start",
  "stop",
  "run",
  "run",
  "execute",
  "commit",
  "emit",
  "composite",
  "links",
  "segment",
  "expire",
  "other",
] as const;

const step = Arbitrary.map(
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9999 }))),
  (seed) => ({
    command: commands[seed % commands.length] ?? "open",
    pick: Math.floor(seed / commands.length),
  }),
);

/** The mock engine with one writable binding, declared by every runtime. */
const bound =
  (make: Backend.Make): Backend.Make =>
  (context) =>
    Effect.map(
      make({
        ...context,
        report: (event) =>
          context.report(
            event._tag === "Running"
              ? Backend.Event.Running({
                  ...event,
                  bindings: [
                    {
                      id: "gravity",
                      value: 1,
                      control: { kind: "number", min: 0, max: 1000, step: 1 },
                    },
                  ],
                })
              : event,
          ),
      }),
      (backend) => ({ ...backend, commitBinding: () => Effect.void }),
    );

/** Lets the host's fibers run until nothing they can do without time is left. */
const settle = Effect.repeat(Effect.yieldNow, { times: 80 });

const read = Effect.fnUntraced(function* (
  host: Host.Interface,
  request: Host.EventsRequest,
) {
  const stream = yield* host.events(request);
  const events: ReadonlyArray<Received> = yield* stream.pipe(
    Stream.takeUntil((entry) => entry.event === "ready"),
    Stream.runCollect,
  );
  yield* settle;

  return events;
});

const world = Effect.fnUntraced(function* (history: number | undefined) {
  const host = yield* Host.make({
    history,
    retention: "1 minute",
  });
  const mock = MockBackend.make();
  const backend = bound(mock.backend);
  const register = (id: Protocol.NotebookId) =>
    host.registerNotebook({
      projectId,
      id,
      name: id,
      cells: [cell("a", "let x = 1"), cell("b", "use x\nprint b\nshow hi")],
      backend,
    });

  yield* host.addProject(project, { backend });
  const notebook = yield* register(n1);
  yield* settle;

  return { host, mock, notebook, other: register(n2) };
});

/** Plays `steps` and answers what each reader that took a cursor saw until then. */
const play = Effect.fnUntraced(function* (
  { host, mock, notebook, other }: Effect.Success<ReturnType<typeof world>>,
  steps: ReadonlyArray<{ readonly command: string; readonly pick: number }>,
) {
  const taken: Array<{
    readonly request: Host.EventsRequest;
    readonly cursor: string;
    readonly view: View;
    readonly emitted: number;
  }> = [];
  const emitted: Array<unknown> = [];
  let serial = 0;
  let run: Protocol.RunId | undefined;
  const report = (event: Backend.Event) =>
    mock.instances.get(n1)?.report(event) ?? Effect.void;

  for (const { command, pick } of steps) {
    serial += 1;
    const { cells, etag } = yield* notebook.document;
    const ids = [...cells.values()].map(({ id }) => id);
    const chosen = ids[pick % ids.length];
    const edit = (change: Protocol.Change) =>
      notebook.edit([change], `edit-${serial}`).pipe(Effect.ignore);

    switch (command) {
      case "open": {
        const reader = readers[pick % readers.length] ?? { notebook: true };
        const request: Host.EventsRequest = {
          notebookId: reader.notebook ? n1 : undefined,
          kinds: reader.kinds,
          runId: reader.run && run,
        };
        const events = yield* read(host, request);
        taken.push({
          request,
          cursor: String(events.at(-1)?.id),
          view: fold(empty, events),
          emitted: emitted.length,
        });
        break;
      }
      case "create":
        yield* edit({ kind: "create_cell", cell: cell(`n${serial}`, "let y = 2") });
        break;
      case "replace":
        if (chosen !== undefined) {
          yield* edit({
            kind: "replace_cell",
            base_etag: "*",
            cell: { id: chosen, code: `let z = ${serial}\nprint z` },
          });
        }
        break;
      case "delete":
        if (chosen !== undefined && ids.length > 1) {
          yield* edit({ kind: "delete_cell", id: chosen, base_etag: "*" });
        }
        break;
      case "start":
        yield* notebook.start(null).pipe(Effect.ignore);
        break;
      case "stop":
        yield* notebook.stop(null).pipe(Effect.ignore);
        break;
      case "run":
      case "execute": {
        const accepted = yield* command === "execute"
          ? Effect.option(notebook.execute("print scratch", `run-${serial}`))
          : Effect.option(
              notebook.runCells(
                chosen === undefined ? [] : [{ id: chosen }],
                `run-${serial}`,
              ),
            );
        run = accepted._tag === "Some" ? accepted.value.id : run;
        break;
      }
      case "commit": {
        const [binding] = yield* notebook.bindings;
        if (binding !== undefined) {
          yield* notebook
            .commitBinding(
              binding.id,
              {
                runtime_id: binding.runtime_id,
                revision: binding.revision,
                value: serial,
              },
              `commit-${serial}`,
            )
            .pipe(Effect.ignore);
        }
        break;
      }
      case "emit":
        emitted.push({ type: "test.note", data: serial });
        yield* notebook
          .emit({ type: "test.note", data: serial }, null)
          .pipe(Effect.ignore);
        break;
      case "composite":
        yield* report(
          Backend.Event.Composite({
            composite: { id: n1, document_etag: etag, engines: {} },
          }),
        );
        break;
      case "links":
        yield* report(
          Backend.Event.Links({
            links: { notebook_id: n1, host_id: "h", document_etag: etag, links: {} },
          }),
        );
        break;
      case "segment":
        if (run !== undefined) {
          yield* report(
            Backend.Event.Segment({
              segment: {
                id: `${run}-${pick % 3}`,
                run_id: run,
                engine: "js",
                execution_ids: [],
                state: { status: "queued" },
                inputs: [],
              },
            }),
          );
        }
        break;
      case "expire":
        yield* TestClock.adjust("2 minutes");
        break;
      case "other":
        if (host.record(n2) === undefined) {
          const { etag: described } = yield* Effect.flatMap(
            other,
            (registered) => registered.document,
          );
          yield* (
            mock.instances.get(n2)?.report(
              Backend.Event.Composite({
                composite: { id: n2, document_etag: described, engines: {} },
              }),
            ) ?? Effect.void
          );
        } else {
          yield* host.removeNotebook(n2);
        }
        break;
    }
    yield* settle;
  }

  return { taken, emitted };
});

group("a resumed stream", () => {
  for (const [title, history] of [
    ["with the default history", undefined],
    ["that keeps three removals and custom events", 3],
  ] as const) {
    it.effect.prop(
      `shows what a fresh snapshot shows, ${title}`,
      { steps: Arbitrary.array(step, { maxLength: 24 }) },
      ({ steps }) =>
        Effect.gen(function* () {
          const w = yield* world(history);
          const live = yield* Effect.flatMap(w.host.events({ notebookId: n1 }), watch);
          const catalog = yield* Effect.flatMap(w.host.events({}), watch);
          yield* settle;
          const { taken, emitted } = yield* play(w, steps);

          for (const { request, cursor, view, emitted: before } of taken) {
            const resumed = fold(
              { ...view, customs: [], reset: false },
              yield* read(w.host, { ...request, cursor }),
            );
            const fresh = fold(empty, yield* read(w.host, request));

            expect(comparable(resumed), JSON.stringify(request)).toEqual(
              comparable(fresh),
            );
            if (request.notebookId !== undefined && !resumed.reset) {
              const selected =
                request.runId === undefined &&
                (request.kinds === undefined || request.kinds.includes("custom"));
              expect(resumed.customs).toEqual(selected ? emitted.slice(before) : []);
            }
          }

          for (const [stream, request] of [
            [live, { notebookId: n1 }],
            [catalog, {}],
          ] as const) {
            const followed = fold(empty, yield* stream.drain);
            const fresh = fold(empty, yield* read(w.host, request));
            expect(comparable(followed)).toEqual(comparable(fresh));
          }

          return true;
        }).pipe(Effect.scoped),
      { timeout: 60_000, arbitrary: { runs: 150, seed: 7 } },
    );
  }

  it.effect.each(["notebook", "runtime", "mori.composite"])(
    "tells a catalog reader of %s alone that a notebook left",
    (kinds) =>
      Effect.gen(function* () {
        const w = yield* world(undefined);
        yield* play(w, [
          { command: "start", pick: 0 },
          { command: "composite", pick: 0 },
        ]);
        const request: Host.EventsRequest = { kinds };
        const live = yield* Effect.flatMap(w.host.events(request), watch);
        const before = yield* read(w.host, request);
        const cursor = String(before.at(-1)?.id);

        expect(Object.keys(comparable(fold(empty, before)))).toHaveLength(1);

        yield* w.host.removeNotebook(n1);
        yield* settle;

        const resumed = yield* read(w.host, { ...request, cursor });

        expect(resumed.map(({ event }) => event)).toEqual([
          `${kinds}.removed`,
          "ready",
        ]);
        expect(comparable(fold(fold(empty, before), resumed))).toEqual({});
        expect(comparable(fold(empty, yield* live.drain))).toEqual({});
        expect(comparable(fold(empty, yield* read(w.host, request)))).toEqual({});
      }).pipe(Effect.scoped),
  );
});
