/**
 * What one notebook does stays its own: its events expire no other reader's cursor, a
 * cell that prints without end delays no edit and leaves a bounded console, a removed
 * notebook ends its streams, and an idle one does no work.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Backend from "../src/Backend.ts";
import * as Console from "../src/Console.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import {
  body,
  cell,
  cellId,
  describe,
  lockOf,
  projectId,
  setup,
  watch,
} from "./fixtures.ts";

const n1 = "n1";
const call = { key: null, notebookId: n1, body: {} };
const megabyte = 1024 * 1024;

const printed = (
  executionId: Protocol.ExecutionId,
  text: string,
  id?: Protocol.ItemId,
) =>
  Backend.Event.ConsoleAppended({
    executionId,
    content: { kind: "text", stream: "stdout", text },
    id,
  });

/** A notebook whose cell runs until the test ends it, and every event it published. */
const running = Effect.gen(function* () {
  const { host, notebook, instance } = yield* setup({
    cells: [cell("slow", "sleep 60000"), cell("b", "let b = 1")],
  });
  const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);
  const seen: Array<Records.Written> = [];

  yield* stream.ready;
  yield* host.follow(n1, (written) => seen.push(written));
  const { runtime } = yield* host.start(call);
  yield* notebook.awaitRuntime(runtime.id);
  const run = yield* host.run({ ...call, body: { cells: [{ id: cellId("slow") }] } });
  const started = yield* stream.until(
    (entry) => describe(entry) === "execution:running",
  );
  const executionId = body<Protocol.Execution>(started.at(-1)!).id;

  return { host, notebook, instance, stream, seen, run, executionId };
});

const edit = (code: string): Protocol.Change => ({
  kind: "replace_cell",
  base_etag: "*",
  cell: cell("b", code),
});

group("a cursor", () => {
  it.live("still resumes after a thousand events of another notebook", () =>
    Effect.gen(function* () {
      const { host, mock } = yield* setup();
      const other = yield* host.registerNotebook({
        projectId,
        name: "Busy",
        backend: mock.backend,
      });
      const opened = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);
      const cursor = (yield* opened.ready).at(-1)?.id;

      for (let index = 0; index < 1100; index++) {
        yield* other.emit({ type: "test.line", data: index }, null);
      }
      const resumed = yield* Effect.flatMap(
        host.events({ notebookId: n1, cursor, kinds: "cell,document" }),
        watch,
      );

      expect((yield* resumed.ready).map(({ event }) => event)).toEqual(["ready"]);
    }).pipe(Effect.scoped),
  );
});

group("a removed notebook", () => {
  it.live("ends its streams after its removal, and leaves the catalog's open", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const catalog = yield* Effect.flatMap(host.events({}), watch);
      const readers = yield* Effect.forEach(
        [undefined, "document", "notebook"],
        (kinds) =>
          Effect.flatMap(host.events({ notebookId: n1, kinds }), (stream) =>
            Effect.forkChild(Stream.runCollect(stream)),
          ),
      );

      yield* catalog.until(({ event }) => event === "attachment");
      yield* Effect.sleep(20);
      yield* host.delete({ ...call, key: "d1" });

      const [all, document, notebook] = yield* Effect.forEach(readers, (reader) =>
        Fiber.join(reader).pipe(Effect.timeout("1 second")),
      );
      expect([...all].at(-1)).toMatchObject({
        event: "notebook.removed",
        data: { id: n1, request_id: "d1" },
      });
      expect([...document].map(({ event }) => event)).toEqual(["document", "ready"]);
      expect([...notebook].map(({ event }) => event)).toEqual([
        "notebook",
        "ready",
        "notebook.removed",
      ]);

      const removal = yield* catalog.until(({ event }) => event === "notebook.removed");
      expect(removal.at(-1)?.data["id"]).toBe(n1);
      expect(yield* Effect.flip(host.events({ notebookId: n1 }))).toMatchObject({
        _tag: "NotFoundProblem",
      });
    }).pipe(Effect.scoped),
  );
});

group("a cell that prints a lot", () => {
  it.live("lets an edit in before its reports are applied", () =>
    Effect.gen(function* () {
      const { host, instance, seen, executionId } = yield* running;
      const lines = 20_000;

      for (let index = 0; index < lines; index++) {
        yield* instance.report(printed(executionId, "x"));
      }
      yield* Effect.yieldNow;
      yield* host.edit({ ...call, body: { changes: [edit("let b = 2")] } });

      const applied = seen.filter(({ event }) => event === "console").length;
      expect(applied).toBeLessThan(lines / 2);
    }).pipe(Effect.scoped),
  );

  it.live("answers a command that waits for what was reported before it", () =>
    Effect.gen(function* () {
      const { host, instance, seen, executionId } = yield* running;
      const marked = Ids.item();

      // The cell goes on printing whatever happens, a burst on every turn.
      yield* Effect.forEach(
        Array.from({ length: 300 }),
        () => instance.report(printed(executionId, "x")),
        { discard: true },
      ).pipe(Effect.andThen(Effect.yieldNow), Effect.forever, Effect.forkScoped);
      yield* Effect.sleep(20);
      yield* instance.report(printed(executionId, "before the interrupt", marked));
      yield* host.interrupt(call).pipe(Effect.timeout("2 seconds"));

      expect(
        seen.some(
          (entry) =>
            entry.event === "console" && body<Protocol.Console>(entry).id === marked,
        ),
      ).toBe(true);
    }).pipe(Effect.scoped),
  );
});

/** The text of every console event, in order. */
const consoles = (seen: ReadonlyArray<Records.Written>) =>
  seen.flatMap((entry) => {
    if (entry.event !== "console") {
      return [];
    }
    const { content } = body<Protocol.Console>(entry);

    return [content.kind === "text" ? content.text : content.kind];
  });

group("a console", () => {
  it.live("keeps the first mebibyte of text, cut between characters, and says so", () =>
    Effect.gen(function* () {
      const { notebook, instance, stream, seen, run, executionId } = yield* running;
      const late = Ids.item();

      yield* instance.report(printed(executionId, "a".repeat(megabyte - 2)));
      // Each character takes three bytes, and two are left.
      yield* instance.report(printed(executionId, "€€"));
      yield* instance.report(printed(executionId, "later", late));
      yield* instance.report(
        Backend.Event.RunDone({ runId: run.id, outcome: "succeeded" }),
      );
      yield* notebook.awaitRun(run.id);

      const [first, notice, ...rest] = consoles(seen);
      expect(first).toHaveLength(megabyte - 2);
      expect(notice).toContain("dropped");
      expect(rest).toEqual([]);
      yield* stream.drain;
    }).pipe(Effect.scoped),
  );

  it.live("ends the same way when it mirrors a full console", () =>
    Effect.gen(function* () {
      const source = yield* running;
      yield* source.instance.report(
        printed(source.executionId, `${"a".repeat(megabyte - 2)}€€`),
      );
      yield* Effect.sleep(20);
      const mirror = yield* running;

      for (const text of consoles(source.seen)) {
        yield* mirror.instance.report(printed(mirror.executionId, text));
      }
      yield* Effect.sleep(20);
      expect(consoles(source.seen)).toHaveLength(2);
      expect(consoles(mirror.seen)).toEqual(consoles(source.seen));
    }).pipe(Effect.scoped),
  );

  it.live("keeps a bounded number of entries, of which each can be replaced", () =>
    Effect.gen(function* () {
      const { notebook, instance, stream, seen, run, executionId } = yield* running;
      const last = Ids.item();
      const late = Ids.item();
      const report = (text: string, id?: Protocol.ItemId) =>
        instance.report(printed(executionId, text, id));

      for (let line = 1; line < Console.maxEntries; line++) {
        yield* report("x");
      }
      yield* report("last", last);
      yield* report("replaced", last);
      yield* report("late", late);
      yield* report("later", late);
      yield* instance.report(
        Backend.Event.ConsoleAppended({
          executionId,
          content: { kind: "media", media: { mimetype: "text/plain", data: "late" } },
        }),
      );
      yield* report("replaced again", last);
      yield* instance.report(
        Backend.Event.RunDone({ runId: run.id, outcome: "succeeded" }),
      );
      yield* notebook.awaitRun(run.id);

      const [first, replaced, notice, again, ...rest] = consoles(seen).slice(
        Console.maxEntries - 1,
      );
      expect([first, replaced, again]).toEqual(["last", "replaced", "replaced again"]);
      expect(notice).toContain("dropped");
      expect(rest).toEqual([]);
      yield* stream.drain;
    }).pipe(Effect.scoped),
  );

  it.live("counts its entries from none once it was cleared", () =>
    Effect.gen(function* () {
      const { notebook, instance, stream, seen, run, executionId } = yield* running;

      for (let round = 0; round < 2; round++) {
        for (let line = 0; line <= Console.maxEntries; line++) {
          yield* instance.report(printed(executionId, "x"));
        }
        yield* instance.report(Backend.Event.ConsoleCleared({ executionId }));
      }
      yield* instance.report(printed(executionId, "again"));
      yield* instance.report(
        Backend.Event.RunDone({ runId: run.id, outcome: "succeeded" }),
      );
      yield* notebook.awaitRun(run.id);
      const shown = consoles(seen);
      expect(shown.filter((text) => text === "x")).toHaveLength(2 * Console.maxEntries);
      expect(shown.at(-1)).toBe("again");
      yield* stream.drain;
    }).pipe(Effect.scoped),
  );

  it.live("takes text again once it was cleared", () =>
    Effect.gen(function* () {
      const { instance, seen, executionId } = yield* running;

      yield* instance.report(printed(executionId, "a".repeat(megabyte + 1)));
      yield* instance.report(Backend.Event.ConsoleCleared({ executionId }));
      yield* instance.report(printed(executionId, "again"));
      yield* Effect.sleep(20);
      expect(consoles(seen).at(-1)).toBe("again");
      expect(seen.filter(({ event }) => event === "console.removed")).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
});

group("an idle notebook", () => {
  it.effect("takes its lock for nothing, once its scratch results expired", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup({ host: { retention: "1 minute" } });
      const { runtime } = yield* host.start(call);
      yield* notebook.awaitRuntime(runtime.id);
      const run = yield* host.execute({ ...call, body: { code: "show hi" } });
      yield* notebook.awaitRun(run.id);
      const lock = lockOf(notebook);
      const withPermits = lock.withPermits.bind(lock);
      let taken = 0;
      Object.assign(lock, {
        withPermits: (permits: number) => {
          taken += 1;

          return withPermits(permits);
        },
      });

      yield* TestClock.adjust("59 seconds");
      expect(taken).toBe(0);
      expect(yield* notebook.run(run.id)).toBeDefined();
      yield* TestClock.adjust("1 second");
      expect(yield* notebook.run(run.id)).toBeUndefined();
      expect(taken).toBe(1);
      yield* TestClock.adjust("1 hour");
      expect(taken).toBe(1);
    }).pipe(Effect.scoped),
  );
});

group("a notebook's operations", () => {
  const optional = new Set([
    "runtime.execute",
    "mori.value.read",
    "mori.binding.commit",
    "mori.relation.query",
    "mori.relation.export",
  ]);

  it.live("list what needs the engine only when the engine has it", () =>
    Effect.gen(function* () {
      const { host, mock } = yield* setup({ mock: { withoutExecute: true } });
      const listed = (id: string) =>
        host.record(id)?.operations.filter((name) => optional.has(name));
      const reads = yield* host.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("n2"),
        name: "Reads values",
        backend: (context) =>
          Effect.map(mock.backend(context), (backend) => ({
            ...backend,
            readValue: () => Effect.succeed(null),
          })),
      });

      expect(listed(n1)).toEqual([]);
      expect(listed(reads.id)).toEqual(["mori.value.read"]);
      expect(
        yield* Effect.flip(host.execute({ ...call, body: { code: "show hi" } })),
      ).toMatchObject({ _tag: "ForbiddenProblem" });
    }).pipe(Effect.scoped),
  );
});
