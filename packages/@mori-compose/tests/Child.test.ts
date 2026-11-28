import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Option, Semaphore } from "effect";
import * as Child from "../src/Child.ts";
import * as Engines from "../src/Engines.ts";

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
      create: (name) => ({ project_id: projectId, name }),
      forms: Engines.sql().forms,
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
