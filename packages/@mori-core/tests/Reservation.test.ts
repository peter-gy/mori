/**
 * What a registration or a deletion reserves stays consistent through an interruption
 * at any step and a store that fails or throws: a registration leaves its notebook
 * listed with a live backend, or its id free with no backend left, and a deletion
 * leaves its notebook gone from both the store and the catalog, or listed, usable, and
 * deletable again.
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import type { Semaphore } from "effect";
import type * as Backend from "../src/Backend.ts";
import * as Host from "../src/Host.ts";
import * as Problems from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, lockOf, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = Schemas.NotebookId.make("n1");
const call = { key: null, notebookId: n1, body: {} };

/** How the store's deletion goes: through, refused, or thrown while it builds its effect. */
type Store = "deletes" | "refuses" | "throws";

/** A host whose backends count how many are live, with a store that records deletions. */
const world = Effect.fnUntraced(function* (store: Store = "deletes") {
  const host = yield* Host.make();
  const mock = MockBackend.make();
  let live = 0;
  let deleted = 0;
  let attempts = 0;
  const backend: Backend.Make = (context) =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          live += 1;
        }),
        () =>
          Effect.sync(() => {
            live -= 1;
          }),
      );

      return yield* mock.backend(context);
    });

  yield* host.addProject(project, {
    backend,
    delete: () => {
      attempts += 1;

      if (store === "throws" && attempts === 1) {
        throw new Error("The store broke building its deletion");
      }

      return Effect.sleep(5).pipe(
        Effect.andThen(
          store === "refuses" && attempts === 1
            ? Effect.fail(new Problems.Problems.ConflictProblem({ detail: "busy" }))
            : Effect.sync(() => {
                deleted += 1;
              }),
        ),
      );
    },
  });

  const register = host.registerNotebook({
    projectId,
    id: n1,
    name: "Reserved",
    cells: [cell("a", "let x = 1")],
    backend,
  });

  return {
    host,
    register,
    live: () => live,
    deleted: () => deleted,
    attempts: () => attempts,
  };
});

type World = Effect.Success<ReturnType<typeof world>>;

/** Interrupts `effect` after `turns` turns, or while it waits for the notebook's lock. */
const interrupted = Effect.fnUntraced(function* (
  effect: Effect.Effect<unknown, unknown>,
  semaphore: Semaphore.Semaphore | null,
  lock: "free" | "held" | "released",
  turns: number,
) {
  const unlock = yield* Deferred.make<void>();
  const holding =
    semaphore === null || lock === "free"
      ? undefined
      : yield* Effect.forkChild(semaphore.withPermits(1)(Deferred.await(unlock)));

  yield* Effect.yieldNow;

  const fiber = yield* Effect.forkChild(effect);

  if (lock !== "free") {
    // The effect is waiting for the lock the test holds.
    yield* Effect.sleep(10);
  }

  if (lock === "released") {
    yield* Deferred.succeed(unlock, undefined);
  }

  for (let turn = 0; turn < turns; turn++) {
    yield* Effect.yieldNow;
  }

  // The interruption is requested before the lock is free, so an effect that waits for
  // the lock without interruption would still take it.
  fiber.interruptUnsafe();

  if (lock === "held") {
    yield* Effect.sleep(10);
    expect(
      fiber.pollUnsafe(),
      "an interrupted wait for the lock ends at once",
    ).toBeDefined();
  }
  yield* Deferred.succeed(unlock, undefined);

  if (holding !== undefined) {
    yield* Fiber.join(holding);
  }

  return yield* Fiber.await(fiber);
});

/** The notebook starts, stops, and is deleted, so nothing it reserved is left held. */
const usable = Effect.fnUntraced(function* (w: World) {
  const { runtime } = yield* w.host.start(call);
  const handle = yield* w.host.notebook(n1);

  yield* handle.awaitRuntime(runtime.id);

  const stopped = yield* w.host.stop(call);

  yield* handle.awaitEnded(stopped.id);
  yield* w.host.delete(call);
  expect(w.host.record(n1)).toBeUndefined();
});

const steps = (lock: "free" | "held" | "released", most: number) =>
  Array.from({ length: most + 1 }, (_, turns) => ({
    lock,
    turns,
    name: `${lock === "free" ? "" : `with the lock ${lock}, `}at turn ${turns}`,
  }));

group("an interrupted registration", () => {
  // A registration waits for no lock that anything else could hold.
  it.live.each(steps("free", 30))(
    "leaves the notebook listed with its backend, or its id free and no backend, $name",
    ({ lock, turns }) =>
      Effect.gen(function* () {
        const w = yield* world();
        const exit = yield* interrupted(w.register, null, lock, turns);
        const listed = w.host.record(n1) !== undefined;

        // A registration interrupted once it built the notebook still lists it.
        expect(!Exit.isSuccess(exit) || listed).toBe(true);
        expect(w.live()).toBe(listed ? 1 : 0);

        if (!listed) {
          yield* w.register;
        }
        yield* usable(w);
        expect(w.live()).toBe(0);
      }).pipe(Effect.scoped),
  );
});

group("an interrupted deletion", () => {
  it.live.each([...steps("free", 30), ...steps("held", 0), ...steps("released", 6)])(
    "leaves the notebook deleted and gone, or listed and deletable, $name",
    ({ lock, turns }) =>
      Effect.gen(function* () {
        const w = yield* world();

        const notebook = yield* w.register;
        const exit = yield* interrupted(
          w.host.delete(call),
          lockOf(notebook),
          lock,
          turns,
        );
        const listed = w.host.record(n1) !== undefined;

        // A deletion the store made never leaves the notebook listed, and one interrupted
        // once it reached the store runs to its end. One interrupted while it waited for
        // the lock never reached the store.
        expect(listed).toBe(w.deleted() === 0);
        expect(!Exit.isSuccess(exit) || !listed).toBe(true);
        expect(lock === "held" && w.attempts() > 0).toBe(false);

        if (listed) {
          yield* usable(w);
        }
        expect(w.live()).toBe(0);
      }).pipe(Effect.scoped),
  );
});

group("a deletion the store did not make", () => {
  it.live.each(["refuses", "throws"] as const)(
    "leaves the notebook listed and deletable when the store %s",
    (store) =>
      Effect.gen(function* () {
        const w = yield* world(store);

        yield* w.register;

        const exit = yield* Effect.exit(w.host.delete(call));

        expect(Exit.isFailure(exit)).toBe(true);
        expect(w.host.record(n1)).toBeDefined();
        yield* usable(w);
        expect(w.deleted()).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.live("tries a removal's deletion again when the store throws building it", () =>
    Effect.gen(function* () {
      const w = yield* world("throws");

      yield* w.register;
      yield* w.host.removeNotebook(n1, { store: true });
      expect(w.host.record(n1)).toBeUndefined();
      // The removal tries again 100 milliseconds after the store threw.
      yield* Effect.sleep(300);
      expect([w.attempts(), w.deleted()]).toEqual([2, 1]);
      expect(w.live()).toBe(0);
    }).pipe(Effect.scoped),
  );
});
