import { describe as group, expect, it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Predicate, Scope } from "effect";
import { TestClock } from "effect/testing";
import * as Host from "../src/Host.ts";
import * as Idempotency from "../src/Idempotency.ts";
import type * as Protocol from "../src/Protocol.ts";
import { cell, cellId, describe, projectId, setup, watch } from "./fixtures.ts";

const n1 = "n1";

const replace = (code: string): ReadonlyArray<Protocol.Change> => [
  { kind: "replace_cell", base_etag: "*", cell: { id: cellId("a"), code } },
];

group("check order", () => {
  it.live("answers 501 before 403, 400, and 409", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        host: {
          operations: Host.operations.filter(
            (operation) => operation !== "notebook.edit",
          ),
        },
        operations: [],
      });

      const error = yield* host
        .edit({ key: "", notebookId: n1, body: { changes: replace("x") } })
        .pipe(Effect.flip);

      expect(error._tag).toBe("UnsupportedOperationProblem");
    }).pipe(Effect.scoped),
  );

  it.live(
    "answers 403 before 400 when the notebook does not permit the operation",
    () =>
      Effect.gen(function* () {
        const { host } = yield* setup({ operations: ["notebook.save"] });

        const error = yield* host
          .edit({ key: "", notebookId: n1, body: { changes: replace("x") } })
          .pipe(Effect.flip);

        expect(error._tag).toBe("ForbiddenProblem");
      }).pipe(Effect.scoped),
  );

  it.live(
    "answers 400 for an empty key, then 409 for a key reused with another request",
    () =>
      Effect.gen(function* () {
        const { host } = yield* setup();

        const empty = yield* host
          .edit({ key: "", notebookId: n1, body: { changes: replace("x") } })
          .pipe(Effect.flip);

        expect(empty._tag).toBe("InvalidRequestProblem");
        yield* host.edit({
          key: "k",
          notebookId: n1,
          body: { changes: replace("let x = 5") },
        });

        const reused = yield* host
          .edit({ key: "k", notebookId: n1, body: { changes: replace("let x = 6") } })
          .pipe(Effect.flip);

        expect(reused._tag).toBe("ConflictProblem");

        const elsewhere = yield* host
          .save({ key: "k", notebookId: n1, body: {} })
          .pipe(Effect.flip);

        expect(elsewhere._tag).toBe("ConflictProblem");
      }).pipe(Effect.scoped),
  );

  it("accepts interrupt and cancel on hosts that run cells or code", () =>
    Effect.gen(function* () {
      const options = {
        operations: () => ["runtime.execute"],
        permits: () => undefined,
      };

      yield* Idempotency.check(options, {
        operation: "runtime.cancel",
        notebookId: null,
      });

      const refused = yield* Idempotency.check(
        { ...options, operations: () => [] },
        { operation: "runtime.interrupt", notebookId: null },
      ).pipe(Effect.flip);

      expect(refused._tag).toBe("UnsupportedOperationProblem");
    }).pipe(Effect.runPromise));
});

group("receipts", () => {
  it.live("answers a retry with the original reply without repeating the work", () =>
    Effect.gen(function* () {
      const { host, notebook } = yield* setup();

      const call = {
        key: "edit",
        notebookId: n1,
        body: { changes: replace("let x = 7") },
      };

      const first = yield* host.edit(call);
      const retried = yield* host.edit(call);
      expect(retried).toEqual(first);
      expect((yield* notebook.document).version).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("tells a retried save that an edit made meanwhile is not saved", () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const written = yield* Deferred.make<void>();
      const { host } = yield* setup({
        mock: {
          save: () =>
            Effect.andThen(
              Deferred.succeed(writing, undefined),
              Deferred.await(written),
            ),
        },
      });
      let superseded = 0;
      const save = (key: string) =>
        host.save({ key, notebookId: n1, body: {} }).pipe(
          Effect.provideService(Idempotency.Superseded, () => {
            superseded += 1;
          }),
        );

      const first = yield* Effect.forkChild(save("k"));
      yield* Deferred.await(writing);
      yield* host.edit({
        key: null,
        notebookId: n1,
        body: { changes: replace("let x = 6") },
      });
      yield* Deferred.succeed(written, undefined);
      const { document } = yield* Fiber.join(first);
      expect(document.saved_etag).not.toBe(document.etag);

      // The answer was lost, and the person saves again with the edit on their page.
      yield* save("k");
      expect(superseded).toBe(1);

      yield* save("fresh");
      yield* save("fresh");
      expect(superseded).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("never reserves a key for a failed request", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();

      const stale = yield* host
        .edit({
          key: "k",
          notebookId: n1,
          body: {
            changes: [
              {
                kind: "replace_cell",
                base_etag: "0000000000000000",
                cell: cell("a", ""),
              },
            ],
          },
        })
        .pipe(Effect.flip);

      expect(stale._tag).toBe("PreconditionFailedProblem");

      const accepted = yield* host.edit({
        key: "k",
        notebookId: n1,
        body: { changes: replace("let x = 8") },
      });

      expect(accepted.document.version).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("answers a retried run with the run as it is now", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);
      yield* stream.ready;
      yield* host.start({ key: "start", notebookId: n1, body: {} });
      yield* stream.until((entry) => describe(entry) === "runtime:ready");

      const call = {
        key: "run",
        notebookId: n1,
        body: { cells: [{ id: cellId("a") }] },
      };

      const accepted = yield* host.run(call);
      expect(accepted.state.status).toBe("queued");
      yield* stream.until((entry) => describe(entry) === "run:completed:succeeded");
      const retried = yield* host.run(call);
      expect(retried).toMatchObject({
        id: accepted.id,
        state: { status: "completed" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("starts a lifecycle receipt's window once its runtime is ready", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        host: { window: "100 millis" },
        mock: { startDelay: 300 },
      });

      const other = yield* host.create({
        key: "other",
        body: { project_id: projectId, name: "Other" },
      });
      const started = yield* host.start({ key: "s", notebookId: n1, body: {} });
      yield* TestClock.adjust(200);

      const pending = yield* host
        .start({ key: "s", notebookId: other.id, body: {} })
        .pipe(Effect.flip);

      expect(pending._tag).toBe("ConflictProblem");
      expect(yield* host.start({ key: "s", notebookId: n1, body: {} })).toEqual(
        started,
      );
      // The runtime is ready 300 milliseconds after its start, and the window follows.
      yield* TestClock.adjust(100);
      yield* TestClock.adjust(100);
      const reused = yield* host.start({ key: "s", notebookId: other.id, body: {} });
      expect(reused.started).toBe(true);
    }).pipe(Effect.scoped),
  );
});

group("a retry whose work no longer stands", () => {
  type Step = Effect.Effect<unknown, unknown>;
  const stopped = "a stop whose notebook was started again";
  const cases: ReadonlyArray<
    readonly [
      string,
      (host: Host.Interface) => readonly [Step, (reply: unknown) => Step],
    ]
  > = [
    [
      "a creation whose notebook was deleted",
      (host) => [
        host.create({ key: "k", body: { project_id: projectId, name: "Budget" } }),
        (reply) =>
          Predicate.hasProperty(reply, "id")
            ? host.delete({ key: null, notebookId: String(reply.id), body: {} })
            : Effect.die("no id"),
      ],
    ],
    [
      "a start whose runtime was stopped",
      (host) => [
        host.start({ key: "k", notebookId: n1, body: {} }),
        () => host.stop({ key: null, notebookId: n1, body: {} }),
      ],
    ],
    [
      stopped,
      (host) => [
        host.stop({ key: "k", notebookId: n1, body: {} }),
        () => host.start({ key: null, notebookId: n1, body: {} }),
      ],
    ],
    [
      "a custom event of a notebook that left",
      (host) => [
        host.emit({ key: "k", notebookId: n1, body: { type: "t", data: 1 } }),
        () => host.removeNotebook(n1),
      ],
    ],
  ];

  it.live.each(cases)("is told so for %s", ([title, make]) =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      const [ask, undo] = make(host);

      if (title === stopped) {
        yield* host.start({ key: null, notebookId: n1, body: {} });
      }
      let told = 0;
      const asking = ask.pipe(
        Effect.provideService(Idempotency.Superseded, () => {
          told += 1;
        }),
      );

      const first = yield* asking;
      yield* asking;
      expect(told).toBe(0);
      yield* undo(first);
      yield* Effect.sleep(20);
      yield* asking;
      expect(told).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("is not told so for a deletion, which stands for good", () =>
    Effect.gen(function* () {
      const { host } = yield* setup();
      let told = 0;
      const remove = host
        .delete({ key: "k", notebookId: n1, body: {} })
        .pipe(Effect.provideService(Idempotency.Superseded, () => void (told += 1)));

      yield* remove;
      yield* remove;
      expect(told).toBe(0);
    }).pipe(Effect.scoped),
  );
});

const request = (payload: unknown): Idempotency.Request => ({
  operation: "notebook.edit",
  notebookId: null,
  key: "k",
  payload,
});

group("disconnects", () => {
  const store = Idempotency.make({
    operations: () => ["notebook.edit"],
    permits: () => undefined,
    window: "1 minute",
  });

  it.effect("answers a retry after the caller that claimed the key disconnected", () =>
    Effect.gen(function* () {
      const receipts = yield* store;
      let runs = 0;

      const work = Effect.sleep(50).pipe(
        Effect.andThen(Effect.sync(() => ++runs)),
        Effect.as("done"),
      );

      const first = yield* Effect.forkChild(receipts.execute(request(1), work));
      yield* TestClock.adjust(10);
      yield* Fiber.interrupt(first);

      const retried = yield* Effect.forkChild(receipts.execute(request(1), work));
      yield* TestClock.adjust(40);

      expect(yield* Fiber.join(retried)).toBe("done");
      expect(runs).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["sent before the store closes", true],
    ["sent once it closed", false],
  ] as const)("interrupts a request %s", ([, before]) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const receipts = yield* store.pipe(Scope.provide(scope));
      const send = Effect.exit(receipts.execute(request(1), Effect.never));
      const early = before
        ? yield* Effect.forkChild(send, { startImmediately: true })
        : undefined;

      yield* Scope.close(scope, Exit.void);
      const exit = yield* early === undefined ? send : Fiber.join(early);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }),
  );

  it.effect("frees the key when work fails after its caller disconnected", () =>
    Effect.gen(function* () {
      const receipts = yield* store;
      const failing = Effect.sleep(30).pipe(Effect.andThen(Effect.fail("boom")));
      const first = yield* Effect.forkChild(receipts.execute(request(1), failing));
      yield* TestClock.adjust(10);
      yield* Fiber.interrupt(first);
      yield* TestClock.adjust(20);
      const other = yield* receipts.execute(request(2), Effect.succeed("other"));
      expect(other).toBe("other");
    }).pipe(Effect.scoped),
  );
});

group("lifecycle receipts", () => {
  it.effect("keeps a stop receipt until its runtime has ended", () =>
    Effect.gen(function* () {
      const { host } = yield* setup({
        host: { window: "100 millis" },
        mock: { stopDelay: 400 },
      });

      const other = yield* host.create({
        key: "other",
        body: { project_id: projectId, name: "Other" },
      });
      const stream = yield* Effect.flatMap(host.events({ notebookId: n1 }), watch);
      yield* stream.ready;
      yield* host.start({ key: "start", notebookId: n1, body: {} });
      yield* stream.until((entry) => describe(entry) === "runtime:ready");
      yield* host.stop({ key: "k", notebookId: n1, body: {} });
      yield* TestClock.adjust(250);

      const pending = yield* host
        .start({ key: "k", notebookId: other.id, body: {} })
        .pipe(Effect.flip);

      expect(pending._tag).toBe("ConflictProblem");
      yield* TestClock.adjust(150);
      yield* stream.until((entry) => describe(entry) === "runtime:ended:stopped");
      yield* TestClock.adjust(100);
      const reused = yield* host.start({ key: "k", notebookId: other.id, body: {} });
      expect(reused.started).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("hands start decisions to the backend and fingerprints them", () =>
    Effect.gen(function* () {
      const { host, instance } = yield* setup();
      const decisions = { kernel: "reuse" };

      const started = yield* host.start({
        key: "s",
        notebookId: n1,
        body: { decisions },
      });

      expect(started.started).toBe(true);
      expect(instance.decisions).toEqual([decisions]);

      const changed = yield* host
        .start({ key: "s", notebookId: n1, body: { decisions: { kernel: "fresh" } } })
        .pipe(Effect.flip);

      expect(changed._tag).toBe("ConflictProblem");
      expect(
        yield* host.start({ key: "s", notebookId: n1, body: { decisions } }),
      ).toEqual(started);
    }).pipe(Effect.scoped),
  );
});
