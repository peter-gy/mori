import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Option, Scope, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import * as Child from "../src/Child.ts";
import { implementation as Sql } from "@mori/sql/host";

const projectId = Protocol.Schemas.ProjectId.make("children");

/**
 * A child on a host of its own, whose owner applies records under `lock` and learns
 * through `overflowed` that the child dropped them. `emit` appends a custom record of
 * `data` to the child's log, which the child holds like any other.
 */
const opened = Effect.fnUntraced(function* () {
  const host = yield* Host.make();
  const mock = MockBackend.make();

  yield* host.addProject(
    {
      id: projectId,
      name: "Children",
      root: null,
      status: "indexed",
      message: null,
      operations: ["notebook.create"],
    },
    { backend: mock.backend },
  );

  const lock = yield* Semaphore.make(1);
  const overflowed = yield* Deferred.make<string>();
  const child = yield* Child.open(
    {
      host,
      scope: yield* Effect.scope,
      create: (name) => ({ project_id: projectId, name }),
      forms: Sql.forms,
    },
    {
      name: "child",
      observe: (record) =>
        record._tag === "Lost"
          ? Effect.asVoid(Deferred.succeed(overflowed, record.message))
          : Effect.void,
      locked: (effect) => lock.withPermits(1)(effect),
    },
  );
  const emit = (data: string) =>
    host.emit({ key: null, notebookId: child.id, body: { type: "line", data } });

  // The child's first analysis drains before a test appends anything.
  yield* Effect.sleep(200);

  return { child, lock, overflowed, emit };
});

describe("a child's record budget", () => {
  it.live("keeps the records its owner has not applied while they fit", () =>
    Effect.gen(function* () {
      const { child, lock, overflowed, emit } = yield* opened();

      yield* lock.withPermits(1)(
        Effect.forEach(Array.from({ length: 15 }), () => emit("x".repeat(1024 ** 2)), {
          discard: true,
        }),
      );
      yield* Effect.sleep(100);

      expect(Option.isNone(yield* Deferred.poll(overflowed))).toBe(true);
      expect(child.lost()).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("counts the UTF-8 bytes of the records its owner has not applied", () =>
    Effect.gen(function* () {
      const { child, lock, overflowed, emit } = yield* opened();

      // Six records of a million three-byte characters each are 18 MiB as UTF-8, though
      // their strings hold six million code units.
      yield* lock.withPermits(1)(
        Effect.forEach(Array.from({ length: 6 }), () => emit("界".repeat(1024 ** 2)), {
          discard: true,
        }),
      );

      const message = yield* Deferred.await(overflowed).pipe(
        Effect.timeoutOption("5 seconds"),
      );

      expect(Option.getOrUndefined(message)).toContain(
        "records its owner had not seen",
      );
      expect(child.lost()).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live(
    "holds no record larger than its budget, though nothing waits before it",
    () =>
      Effect.gen(function* () {
        const { child, overflowed, emit } = yield* opened();

        yield* emit("x".repeat(17 * 1024 ** 2));

        const message = yield* Deferred.await(overflowed).pipe(
          Effect.timeoutOption("5 seconds"),
        );

        expect(Option.isSome(message)).toBe(true);
        expect(child.lost()).toBe(true);
      }).pipe(Effect.scoped),
  );
});

/**
 * A child on a host whose calls a test replaces, in a scope of its own that `close`
 * closes as the deletion of its document does. `losses` lists why its owner lost it.
 */
const replaced = Effect.fnUntraced(function* (
  calls: (host: Host.Interface) => Partial<Host.Interface>,
) {
  const engine = yield* Effect.scope;
  const host = yield* Host.make();

  yield* host.addProject(
    {
      id: projectId,
      name: "Children",
      root: null,
      status: "indexed",
      message: null,
      operations: ["notebook.create"],
    },
    { backend: MockBackend.make().backend },
  );
  const own = yield* Scope.fork(engine);
  const losses: Array<string> = [];
  const opening = Child.open(
    {
      host: { ...host, ...calls(host) },
      scope: engine,
      create: (name) => ({ project_id: projectId, name }),
      forms: Sql.forms,
    },
    {
      name: "child",
      observe: (record) =>
        Effect.sync(() => {
          if (record._tag === "Lost") {
            losses.push(record.message);
          }
        }),
      locked: (effect) => effect,
    },
  ).pipe(Scope.provide(own));

  return { host, opening, losses, close: Scope.close(own, Exit.void) };
});

describe("a child whose engine does not answer", () => {
  it.effect("fails a stop after 30 seconds, and leaves with its document", () =>
    Effect.gen(function* () {
      const { opening, close } = yield* replaced(() => ({ stop: () => Effect.never }));
      const child = yield* opening;

      yield* child.start;
      const stopping = yield* Effect.forkChild(Effect.flip(child.stop));

      yield* TestClock.adjust("30 seconds");
      expect((yield* Fiber.join(stopping)).message).toBe("child did not stop in 30s");

      const closing = yield* Effect.forkChild(close);

      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(closing);
    }).pipe(Effect.scoped),
  );

  it.effect("is lost once a cancellation has no answer after 30 seconds", () =>
    Effect.gen(function* () {
      const { opening, losses } = yield* replaced(() => ({
        cancel: () => Effect.never,
      }));
      const child = yield* opening;
      const cancelling = yield* Effect.forkChild(child.cancel("run-1"));

      yield* TestClock.adjust("30 seconds");
      yield* Fiber.join(cancelling);
      yield* Effect.yieldNow;

      expect(child.lost()).toBe(true);
      expect(losses).toEqual(["child did not cancel a run in 30s"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "holds up no deletion while it creates the child, which leaves once it arrives",
    () =>
      Effect.gen(function* () {
        const created = yield* Deferred.make<string>();
        const answer = yield* Deferred.make<void>();
        const { host, opening, close } = yield* replaced((real) => ({
          create: (request) =>
            real.create(request).pipe(
              Effect.tap((record) => Deferred.succeed(created, record.id)),
              Effect.tap(() => Deferred.await(answer)),
            ),
        }));
        const waiting = yield* Effect.forkChild(opening);
        const id = yield* Deferred.await(created);

        yield* Fiber.interrupt(waiting);
        yield* close;
        expect(host.record(id)).toBeDefined();

        yield* Deferred.succeed(answer, undefined);
        while (host.record(id) !== undefined) {
          yield* Effect.yieldNow;
        }
      }).pipe(Effect.scoped),
  );
});
