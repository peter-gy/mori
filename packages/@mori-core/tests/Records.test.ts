import { describe, expect, it } from "@effect/vitest";
import { Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import * as Records from "../src/Records.ts";
import { watch } from "./fixtures.ts";

const notebookId = Schemas.NotebookId.make("n1");
const created_at = Schemas.Timestamp.make("2026-01-01T00:00:00.000Z");
const runtime_id = Schemas.RuntimeId.make("rt1");

const attachment = (id: string, name: string | null = null): Protocol.Attachment => ({
  id: Schemas.AttachmentId.make(id),
  notebook_id: notebookId,
  identity: null,
  kind: "client",
  name,
  created_at,
});

const run = (id: string, state: Protocol.Run["state"]): Protocol.Run => ({
  id: Schemas.RunId.make(id),
  notebook_id: notebookId,
  runtime_id,
  origin: { kind: "runtime" },
  created_at,
  state,
});

const succeeded: Protocol.Run["state"] = {
  status: "completed",
  started_at: null,
  completed_at: created_at,
  outcome: { kind: "succeeded" },
};

const execution = (id: string, runId: string): Protocol.Execution => ({
  id: Schemas.ExecutionId.make(id),
  run_id: Schemas.RunId.make(runId),
  runtime_id,
  caused_by_id: null,
  cell_id: null,
  code_fingerprint: Schemas.CodeFingerprint.make("text-v1:x"),
  created_at,
  state: { status: "queued" },
});

const output = (id: string, executionId: string): Protocol.Output => ({
  id: Schemas.ItemId.make(id),
  execution_id: Schemas.ExecutionId.make(executionId),
  media: null,
});

/** Every event a stream opens with. */
const opening = (records: Records.Records, options?: Records.OpenOptions) =>
  Effect.flatMap(watch(Stream.unwrap(records.open(options))), ({ ready }) => ready);

const events = (entries: ReadonlyArray<Records.Entry>) =>
  entries.map(({ event }) => event);

const cursorOf = (records: Records.Records) =>
  Effect.map(opening(records), (entries) => String(entries.at(-1)?.id));

describe("a snapshot", () => {
  it.live("sends each record once, an owner first, without cursors or times", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      records.put("run", run("r1", { status: "queued" }));
      records.put("execution", execution("x1", "r1"));
      records.put("output", output("o1", "x1"));
      records.put("attachment", attachment("a1"));
      records.put("run", run("r1", succeeded));

      expect(yield* opening(records)).toEqual([
        { event: "attachment", data: { attachment: attachment("a1") } },
        { event: "run", data: { run: run("r1", succeeded) } },
        { event: "execution", data: { execution: execution("x1", "r1") } },
        { event: "output", data: { output: output("o1", "x1") } },
        { event: "ready", id: expect.stringMatching(/-5$/), data: {} },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("names a request only while the run it caused is unfinished", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      records.put("attachment", attachment("a1"), "other");
      records.put("run", run("r1", { status: "queued" }), "k1");
      records.put("execution", execution("x1", "r1"), "k1");
      const requests = Effect.map(opening(records), (entries) =>
        entries.map(({ data }) => data["request_id"]),
      );

      expect(yield* requests).toEqual([undefined, "k1", "k1", undefined]);
      records.put("run", run("r1", succeeded), "k1");
      expect(yield* requests).toEqual([undefined, undefined, undefined, undefined]);
    }).pipe(Effect.scoped),
  );
});

describe("a resume", () => {
  it.live(
    "sends what was written since, once each, with its id, time, and request",
    () =>
      Effect.gen(function* () {
        const records = yield* Records.make();
        const written: Array<Records.Written> = [];
        yield* records.follow((event) => written.push(event));
        records.put("attachment", attachment("a1"));
        const cursor = yield* cursorOf(records);
        records.put("attachment", attachment("a2", "first"), "k1");
        records.emit({ type: "t", data: 1 });
        records.put("attachment", attachment("a2", "second"), "k2");
        records.remove("attachment", "a1", "k3");

        const [, , custom, second, removed] = written;
        expect(
          (yield* opening(records, { cursor })).map(({ event, id, data }) => ({
            event,
            id,
            data,
          })),
        ).toEqual([
          ...[custom, second, removed].map((sent) => ({
            event: sent?.event,
            id: sent?.id,
            data: sent?.data,
          })),
          { event: "ready", id: removed?.id, data: {} },
        ]);
        expect(second?.data).toEqual({
          attachment: attachment("a2", "second"),
          request_id: "k2",
          time: expect.any(String),
        });
      }).pipe(Effect.scoped),
  );

  it.live("replays records however many were written, and nothing twice", () =>
    Effect.gen(function* () {
      const records = yield* Records.make({ history: 2 });
      records.put("attachment", attachment("a1"));
      const cursor = yield* cursorOf(records);

      for (let index = 0; index < 5000; index++) {
        records.put("attachment", attachment(`a${index % 3}`, String(index)));
      }
      expect(events(yield* opening(records, { cursor }))).toEqual([
        "attachment",
        "attachment",
        "attachment",
        "ready",
      ]);
      expect(
        events(yield* opening(records, { cursor: yield* cursorOf(records) })),
      ).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "resets a cursor that is foreign, malformed, or older than what is kept",
    () =>
      Effect.gen(function* () {
        const records = yield* Records.make({ history: 2 });
        const other = yield* Records.make();
        records.put("attachment", attachment("a1"));
        const old = yield* cursorOf(records);
        records.emit({ type: "t", data: 1 });
        const kept = yield* cursorOf(records);
        records.emit({ type: "t", data: 2 });
        records.emit({ type: "t", data: 3 });
        const [epoch] = kept.split("-");

        for (const cursor of [old, `${epoch}-99`, "garbage", yield* cursorOf(other)]) {
          const [reset, ...snapshot] = yield* opening(records, { cursor });
          expect(reset).toEqual({ event: "reset", data: {} });
          expect(events(snapshot)).toEqual(["attachment", "ready"]);
        }
        expect(events(yield* opening(records, { cursor: kept }))).toEqual([
          "custom",
          "custom",
          "ready",
        ]);
      }).pipe(Effect.scoped),
  );
});

describe("a removal", () => {
  it.live("takes what the object owns with it in one event", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      const seen: Array<string> = [];
      records.put("run", run("r1", { status: "queued" }));
      records.put("execution", execution("x1", "r1"));
      records.put("output", output("o1", "x1"));
      yield* records.follow(({ event }) => seen.push(event));
      records.remove("run", "r1");
      records.remove("run", "r1");

      expect(seen).toEqual(["run.removed"]);
      expect(events(yield* opening(records))).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );
});

describe("filters", () => {
  it.live("select a kind with its removals, and a run with what belongs to it", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      const kinds = yield* watch(
        Stream.unwrap(records.open({ kinds: new Set(["execution"]) })),
      );
      const one = yield* watch(Stream.unwrap(records.open({ runId: "r1" })));
      yield* kinds.ready;
      yield* one.ready;
      records.put("run", run("r1", { status: "queued" }));
      records.put("run", run("r2", { status: "queued" }));
      records.put("execution", execution("x1", "r1"));
      records.put("output", output("o1", "x1"));
      records.put("execution", execution("x2", "r2"));
      records.emit({ type: "t", data: 1 });
      records.remove("execution", "x1");
      records.remove("execution", "x2");
      records.remove("run", "r1");

      expect(events(yield* kinds.until(({ data }) => data["id"] === "x2"))).toEqual([
        "execution",
        "execution",
        "execution.removed",
        "execution.removed",
      ]);
      expect(events(yield* one.until(({ event }) => event === "run.removed"))).toEqual([
        "run",
        "execution",
        "output",
        "execution.removed",
        "run.removed",
      ]);
    }).pipe(Effect.scoped),
  );
});

describe("followers", () => {
  it.live("each see a write though one of them throws", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      const stream = yield* watch(Stream.unwrap(records.open()));
      const seen: Array<string> = [];
      let thrown = 0;

      yield* stream.ready;
      yield* records.follow(() => {
        thrown += 1;

        throw new Error("The follower broke");
      });
      yield* records.follow(({ id }) => seen.push(id));
      records.put("attachment", attachment("a1"));
      records.put("attachment", attachment("a2"));

      expect(seen).toHaveLength(2);
      expect(thrown).toBe(1);
      expect(
        (yield* stream.until(({ id }) => id === seen[1])).map(({ id }) => id),
      ).toEqual(seen);
    }).pipe(Effect.scoped),
  );
});

describe("readers", () => {
  it.live("catch up with each record once after a burst they could not hold", () =>
    Effect.gen(function* () {
      const records = yield* Records.make({ backlog: 2 });
      const stream = yield* records.open();

      for (let round = 0; round < 1000; round++) {
        records.put("attachment", attachment("a1"));
        records.put("attachment", attachment("a2"));
      }
      records.remove("attachment", "a1");
      const read = yield* watch(stream);

      yield* read.ready;
      expect(events(yield* read.until(({ event }) => event === "ready"))).toEqual([
        // What it held as it fell behind, and then what is current.
        "attachment",
        "attachment",
        "attachment",
        "attachment.removed",
        "ready",
      ]);
      records.put("attachment", attachment("a3"));
      expect(yield* read.until(() => true)).toMatchObject([
        { event: "attachment", data: { attachment: { id: "a3" } } },
      ]);
    }).pipe(Effect.scoped, Effect.timeout("1 second")),
  );

  it.live("start again on their stream when the history no longer reaches them", () =>
    Effect.gen(function* () {
      const records = yield* Records.make({ backlog: 1, history: 1 });
      const stream = yield* records.open();

      for (const id of ["a1", "a2", "a3"]) {
        records.put("attachment", attachment(id));
        records.remove("attachment", id);
      }
      records.put("attachment", attachment("a4"));
      const read = yield* watch(stream);

      yield* read.ready;
      expect(events(yield* read.until(({ event }) => event === "ready"))).toEqual([
        "attachment",
        "reset",
        "attachment",
        "ready",
      ]);
    }).pipe(Effect.scoped, Effect.timeout("1 second")),
  );

  it.live("end once they took the last event of a stream that ended", () =>
    Effect.gen(function* () {
      const records = yield* Records.make();
      records.put("attachment", attachment("a1"));
      const cursor = yield* cursorOf(records);
      const stream = yield* records.open();
      records.remove("attachment", "a1");
      records.end();

      expect(events([...(yield* Stream.runCollect(stream))])).toEqual([
        "attachment",
        "ready",
        "attachment.removed",
      ]);
      const late = yield* records.open({ cursor });
      expect(events([...(yield* Stream.runCollect(late))])).toEqual([
        "attachment.removed",
        "ready",
      ]);
    }).pipe(Effect.scoped, Effect.timeout("1 second")),
  );
});

describe("sse", () => {
  const decoder = new TextDecoder();

  it("frames events with id, event, and data lines", () => {
    expect(Records.frame({ event: "ready", id: "e-3", data: {} })).toBe(
      "id: e-3\nevent: ready\ndata: {}\n\n",
    );
    expect(Records.frame({ event: "reset", data: {} })).toBe(
      "event: reset\ndata: {}\n\n",
    );
  });

  it.effect("writes a ping only after the stream has been idle for the interval", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<Records.Entry>();
      const output = yield* Queue.unbounded<string>();
      yield* Records.sse(Stream.fromQueue(events)).pipe(
        Stream.runForEach((bytes) => Queue.offer(output, decoder.decode(bytes))),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("10 seconds");
      yield* Queue.offer(events, { event: "ready", id: "e-1", data: {} });
      yield* Effect.yieldNow;
      expect(yield* Queue.take(output)).toBe("id: e-1\nevent: ready\ndata: {}\n\n");
      yield* TestClock.adjust("10 seconds");
      expect(yield* Queue.size(output)).toBe(0);
      yield* TestClock.adjust("5 seconds");
      expect(yield* Queue.take(output)).toBe(": ping\n\n");
      yield* TestClock.adjust("15 seconds");
      expect(yield* Queue.take(output)).toBe(": ping\n\n");
    }).pipe(Effect.scoped),
  );
});
