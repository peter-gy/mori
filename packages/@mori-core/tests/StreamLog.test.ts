import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Queue, Semaphore, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as StreamLog from "../src/StreamLog.ts";
import { watch } from "./fixtures.ts";

const cellEvent = (id: string, runId: string | null = null): StreamLog.Draft => ({
  event: "cell",
  data: { cell: { id } },
  notebookId: "n1",
  runId,
});

const open = (
  log: StreamLog.Log,
  lock: Semaphore.Semaphore,
  options: Partial<StreamLog.OpenOptions> = {},
) =>
  StreamLog.open(log, {
    lock,
    filter: { notebookId: "n1", kinds: null, runId: null },
    snapshot: () => [
      StreamLog.snapshot("cell", { cell: { id: "snap" } }, { notebookId: "n1" }),
    ],
    ...options,
  });

describe("open", () => {
  it.live("sends the snapshot without ids or times, then ready with the cursor", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make();
      const lock = yield* Semaphore.make(1);
      log.append(cellEvent("a"));
      const stream = yield* watch(open(log, lock));
      const opening = yield* stream.ready;
      expect(opening).toEqual([
        {
          event: "cell",
          data: { cell: { id: "snap" } },
          notebookId: "n1",
          runId: null,
        },
        { event: "ready", id: log.cursor(), data: {}, notebookId: null, runId: null },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("replays missed events with their original ids and times", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make();
      const lock = yield* Semaphore.make(1);
      const first = log.append(cellEvent("a"));
      const second = log.append(cellEvent("b"));
      const stream = yield* watch(open(log, lock, { cursor: first.id }));
      expect(yield* stream.ready).toEqual([
        second,
        { event: "ready", id: second.id, data: {}, notebookId: null, runId: null },
      ]);
      expect(second.data.time).toEqual(expect.any(String));
    }).pipe(Effect.scoped),
  );

  it.live("sends only ready for the current cursor", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make();
      const lock = yield* Semaphore.make(1);
      log.append(cellEvent("a"));
      const stream = yield* watch(open(log, lock, { cursor: log.cursor() }));
      expect((yield* stream.ready).map((entry) => entry.event)).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );

  it.live("resets for a foreign, future, malformed, or expired cursor", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make({ history: 2 });
      const lock = yield* Semaphore.make(1);
      const expired = log.append(cellEvent("a")).id;
      log.append(cellEvent("b"));
      log.append(cellEvent("c"));
      log.append(cellEvent("d"));
      const [epoch] = log.cursor().split("-");

      for (const cursor of ["00000000-1", `${epoch}-99`, "garbage", expired]) {
        const stream = yield* watch(open(log, lock, { cursor }));
        const opening = yield* stream.ready;
        expect(opening.map((entry) => entry.event)).toEqual(["reset", "cell", "ready"]);
        expect(opening[0]).toEqual({
          event: "reset",
          data: {},
          notebookId: null,
          runId: null,
        });
      }
    }).pipe(Effect.scoped),
  );

  it.live("delivers every live event after ready without gaps or duplicates", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make();
      const lock = yield* Semaphore.make(1);
      const stream = yield* watch(open(log, lock));
      yield* stream.ready;
      const appended = [log.append(cellEvent("x")), log.append(cellEvent("y"))];
      expect(yield* stream.until((entry) => entry.id === appended[1]?.id)).toEqual(
        appended,
      );
    }).pipe(Effect.scoped),
  );

  it.live("takes the snapshot and subscribes under the lock", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make();
      const lock = yield* Semaphore.make(1);
      yield* lock.take(1);
      const fiber = yield* Stream.runHead(open(log, lock)).pipe(Effect.forkScoped);
      yield* Effect.sleep(10);
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* lock.release(1);
      yield* Fiber.join(fiber);
    }).pipe(Effect.scoped),
  );

  it.live(
    "acquires outside the lock, so an acquisition and its release may take it",
    () =>
      Effect.gen(function* () {
        const log = yield* StreamLog.make();
        const lock = yield* Semaphore.make(1);
        const seen: Array<string> = [];
        const acquire = Effect.acquireRelease(
          lock.withPermits(1)(Effect.sync(() => seen.push("acquired"))),
          () => lock.withPermits(1)(Effect.sync(() => seen.push("released"))),
        );
        const head = yield* Stream.runHead(open(log, lock, { acquire })).pipe(
          Effect.timeoutOption("1 second"),
        );

        expect(head._tag).toBe("Some");
        expect(seen).toEqual(["acquired", "released"]);
      }),
  );
});

const entry = (
  event: StreamLog.Entry["event"],
  notebookId: string | null,
  runId: string | null = null,
) => ({
  event,
  data: {},
  notebookId,
  runId,
});

describe("follow", () => {
  it.live(
    "hands every follower and subscriber an entry though one follower throws",
    () =>
      Effect.gen(function* () {
        const log = yield* StreamLog.make();
        const subscriber = yield* log.subscribe;
        const seen: Array<string> = [];
        let thrown = 0;

        yield* log.follow(() => {
          thrown += 1;

          throw new Error("The follower broke");
        });
        yield* log.follow((entry) => seen.push(String(entry.id)));

        const first = log.append(cellEvent("a"));
        const second = log.append(cellEvent("b"));

        expect(seen).toEqual([first.id, second.id]);
        expect(thrown).toBe(1);
        expect((yield* Queue.takeAll(subscriber)).map((entry) => entry.id)).toEqual([
          first.id,
          second.id,
        ]);
      }).pipe(Effect.scoped),
  );
});

describe("matches", () => {
  it("selects removals with their kind", () => {
    const filter = { notebookId: "n1", kinds: new Set(["cell"]), runId: null };
    expect(StreamLog.matches(entry("cell.removed", "n1"), filter)).toBe(true);
    expect(StreamLog.matches(entry("document", "n1"), filter)).toBe(false);
    expect(StreamLog.matches(entry("ready", null), filter)).toBe(true);
    expect(StreamLog.matches(entry("reset", null), filter)).toBe(true);
  });

  it("scopes a run filter to that run's events and drops custom events", () => {
    const filter = { notebookId: "n1", kinds: null, runId: "r1" };
    expect(StreamLog.matches(entry("execution", "n1", "r1"), filter)).toBe(true);
    expect(StreamLog.matches(entry("execution", "n1", "r2"), filter)).toBe(false);
    expect(StreamLog.matches(entry("custom", "n1"), filter)).toBe(false);
    expect(StreamLog.matches(entry("cell", "n1"), filter)).toBe(false);
  });

  it("keeps the catalog to catalog kinds", () => {
    const filter = StreamLog.catalog();
    expect(StreamLog.matches(entry("host", null), filter)).toBe(true);
    expect(StreamLog.matches(entry("runtime", "n1"), filter)).toBe(true);
    expect(StreamLog.matches(entry("attachment.removed", "n1"), filter)).toBe(true);
    expect(StreamLog.matches(entry("cell", "n1"), filter)).toBe(false);
  });

  it("keeps host and project events off notebook streams", () => {
    const filter = { notebookId: "n1", kinds: null, runId: null };
    expect(StreamLog.matches(entry("project", "n1"), filter)).toBe(false);
    expect(StreamLog.matches(entry("cell", "n2"), filter)).toBe(false);
  });
});

describe("sse", () => {
  const decoder = new TextDecoder();

  it("frames events with id, event, and data lines", () => {
    expect(
      StreamLog.frame({
        event: "ready",
        id: "e-3",
        data: {},
        notebookId: null,
        runId: null,
      }),
    ).toBe("id: e-3\nevent: ready\ndata: {}\n\n");
    expect(
      StreamLog.frame({ event: "reset", data: {}, notebookId: null, runId: null }),
    ).toBe("event: reset\ndata: {}\n\n");
  });

  it.effect("writes a ping only after the stream has been idle for the interval", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<StreamLog.Entry>();
      const output = yield* Queue.unbounded<string>();
      yield* StreamLog.sse(Stream.fromQueue(events)).pipe(
        Stream.runForEach((bytes) => Queue.offer(output, decoder.decode(bytes))),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("10 seconds");
      yield* Queue.offer(events, {
        event: "ready",
        id: "e-1",
        data: {},
        notebookId: null,
        runId: null,
      });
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

describe("bounds", () => {
  it.live("retains nothing for replay with a history of zero", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make({ history: 0 });
      const first = log.append(cellEvent("a"));
      log.append(cellEvent("b"));
      expect(log.since(first.id!)).toBeUndefined();
      expect(log.since(log.cursor())).toEqual([]);
    }),
  );

  it.live("ends a subscriber that falls behind after the events it holds", () =>
    Effect.gen(function* () {
      const log = yield* StreamLog.make({ backlog: 2 });
      const lock = yield* Semaphore.make(1);
      const stream = open(log, lock);

      const reader = yield* Effect.forkChild(Stream.runCollect(stream), {
        startImmediately: true,
      });

      yield* Effect.sleep(10);

      for (const id of ["a", "b", "c", "d"]) {
        log.append(cellEvent(id));
      }
      const seen = yield* Fiber.join(reader).pipe(Effect.timeout("1 second"));
      expect(
        seen.map((entry) => {
          const cell = entry.data.cell;
          return cell && typeof cell === "object" && "id" in cell
            ? cell.id
            : entry.event;
        }),
      ).toEqual(["snap", "ready", "a", "b"]);
    }).pipe(Effect.scoped),
  );
});
