/**
 * The contract every engine's backend keeps, checked against a real engine through
 * the backend interface.
 *
 * Variable reports name no runtime, so an engine reports each change to a namespace
 * before it reports the end of the runtime that held it, and none from then until the
 * next runtime is running. A run an engine accepted ends with exactly one `RunDone`,
 * however early it is stopped and whatever breaks, since the notebook hands over no
 * other run before it. An engine's package registers {@link suite} with a
 * {@link Subject} that builds its backend, and {@link runs} for the promise about runs:
 *
 * ```ts
 * EngineContract.runs("JavaScript", Effect.succeed({ make, cells }));
 * EngineContract.suite("JavaScript", Effect.succeed({ make, cells, touch }));
 * ```
 *
 * An engine whose variables change only in runs has nothing to touch and registers
 * {@link runs} alone.
 *
 * Tests of other workspace packages import it as `@mori/core/testing/EngineContract`.
 *
 * @module
 */
import { describe as group, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import type * as Scope from "effect/Scope";
import type * as Backend from "../src/Backend.ts";
import * as Document from "../src/Document.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";

/** An engine whose runs are under test. */
export interface Runs {
  /** Builds the engine's backend for one notebook. */
  readonly make: Backend.Make;
  /** The notebook's cells, which all succeed. */
  readonly cells: ReadonlyArray<Protocol.CellInput>;
}

/** An engine under test, whose cells bind at least one variable. */
export interface Subject extends Runs {
  /**
   * Has the engine report a change to a bound variable outside a run, as an edit that
   * drops the cell that bound it or another program's write to its source does, and
   * leaves the notebook able to bind it again. It may run at any time: while a runtime
   * is live, while it stops, and after it ended.
   */
  readonly touch: (
    backend: Backend.Backend,
    document: Document.State,
  ) => Effect.Effect<void>;
}

const changes = (event: Backend.Event) =>
  event._tag === "VariableBound" ||
  event._tag === "VariableUpdated" ||
  event._tag === "VariableUnbound";

const ending = (runtimeId: Protocol.RuntimeId) => (event: Backend.Event) =>
  (event._tag === "Stopped" || event._tag === "Exited") &&
  event.runtimeId === runtimeId;

const running = (runtimeId: Protocol.RuntimeId) => (event: Backend.Event) =>
  event._tag === "Running" && event.runtimeId === runtimeId;

/** Waits up to five seconds until `check` holds. */
const until = (check: () => boolean) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 1000 && !check(); attempt++) {
      yield* Effect.sleep(5);
    }
    expect(check()).toBe(true);
  });

/**
 * Registers the cases about runs for the engine `name`: each run ends once, whether it
 * is cancelled or interrupted at any moment or breaks, and the next one still runs.
 */
export const runs = (
  name: string,
  subject: Effect.Effect<Runs, unknown, Scope.Scope>,
) => {
  /** Starts a runtime of the engine and answers how to run its cells. */
  const open = Effect.gen(function* () {
    const { make, cells } = yield* subject;
    const reports: Array<Backend.Event> = [];
    let broken: Backend.Event["_tag"] | null = null;
    const document = Document.make({
      notebookId: Schemas.NotebookId.make("runs"),
      cells,
    });
    const backend = yield* make({
      notebookId: document.notebookId,
      document,
      report: (event) =>
        Effect.suspend(() => {
          if (event._tag === broken) {
            broken = null;

            return Effect.die(new Error("A defect of the test"));
          }
          reports.push(event);

          return Effect.void;
        }),
    });
    const runtimeId = Ids.runtime();
    const ends = (runId: Protocol.RunId) =>
      reports.flatMap((event) =>
        event._tag === "RunDone" && event.runId === runId ? [event] : [],
      );

    yield* backend.start(runtimeId, yield* backend.prepare(undefined));
    yield* until(() => reports.some(running(runtimeId)));

    return {
      backend,
      ends,
      /** Has the backend's next report of `tag` die, as a defect inside its run. */
      breakNext: (tag: Backend.Event["_tag"]) => {
        broken = tag;
      },
      /** Runs every cell, stopping the run with `stop`, and answers how it ended. */
      run: Effect.fnUntraced(function* (
        stop: (runId: Protocol.RunId) => Effect.Effect<void> = () => Effect.void,
      ) {
        const runId = Ids.run();

        yield* backend.runCells({
          runId,
          document,
          cellIds: cells.map((cell) => cell.id),
        });
        yield* stop(runId);
        yield* until(() => ends(runId).length > 0);

        return { runId, end: ends(runId)[0] };
      }),
    };
  });

  group(`the ${name} engine's runs`, () => {
    it.live("end once when they are stopped at any moment, and the next one runs", () =>
      Effect.gen(function* () {
        const { backend, ends, run } = yield* open;
        const stopped: Array<Protocol.RunId> = [];

        for (const turns of [0, 1, 2, 3, 5, 8, 13, 21, 34]) {
          for (const stop of [backend.cancel, () => backend.interrupt]) {
            const { runId } = yield* run((id) =>
              Effect.repeat(Effect.yieldNow, { times: turns }).pipe(
                Effect.andThen(stop(id)),
              ),
            );

            stopped.push(runId);
          }
        }

        const last = yield* run();

        expect(last.end?.outcome).toBe("succeeded");
        expect(stopped.map((id) => ends(id).length)).toEqual(stopped.map(() => 1));
      }).pipe(Effect.scoped),
    );

    it.live("end once as failed when the engine breaks, and the next one runs", () =>
      Effect.gen(function* () {
        const { breakNext, ends, run } = yield* open;

        for (const tag of ["Planned", "Started", "Completed"] as const) {
          breakNext(tag);
          const { runId, end } = yield* run();

          expect(end).toMatchObject({
            outcome: "failed",
            message: "A defect of the test",
          });
          expect((yield* run()).end?.outcome).toBe("succeeded");
          expect(ends(runId)).toHaveLength(1);
        }
      }).pipe(Effect.scoped),
    );
  });
};

/** Registers the cases about variable changes for the engine `name`. */
export const suite = (
  name: string,
  subject: Effect.Effect<Subject, unknown, Scope.Scope>,
) =>
  group(`the ${name} engine's contract`, () => {
    it.live(
      "reports every variable change before its runtime's end, and none until the next runtime runs",
      () =>
        Effect.gen(function* () {
          const { make, cells, touch } = yield* subject;
          const reports: Array<Backend.Event> = [];
          const document = Document.make({
            notebookId: Schemas.NotebookId.make("contract"),
            cells,
          });
          const backend = yield* make({
            notebookId: document.notebookId,
            document,
            report: (event) =>
              Effect.sync(() => {
                reports.push(event);
              }),
          });
          /** Waits until the engine reported an event `check` accepts, after `from`. */
          const reported = (check: (event: Backend.Event) => boolean, from = 0) =>
            Effect.gen(function* () {
              for (
                let attempt = 0;
                attempt < 500 && !reports.slice(from).some(check);
                attempt++
              ) {
                yield* Effect.sleep(10);
              }

              expect(reports.slice(from).some(check)).toBe(true);
            });
          const run = Effect.gen(function* () {
            const runId = Ids.run();

            yield* backend.runCells({
              runId,
              document,
              cellIds: cells.map((cell) => cell.id),
            });
            yield* reported(
              (event) => event._tag === "RunDone" && event.runId === runId,
            );
          });

          const first = Ids.runtime();

          yield* backend.start(first, undefined);
          yield* reported(running(first));
          yield* run;

          // The touch makes the engine report a change while its runtime is live.
          const touched = reports.length;

          yield* touch(backend, document);
          yield* reported(
            (event) =>
              event._tag === "VariableUpdated" || event._tag === "VariableUnbound",
            touched,
          );
          yield* run;

          // Another change comes as the runtime stops, and more once it ended.
          const racing = yield* Effect.forkChild(touch(backend, document));

          yield* backend.stop(first);
          yield* Fiber.join(racing);
          yield* reported(ending(first));
          yield* touch(backend, document);
          yield* touch(backend, document);
          yield* Effect.sleep(50);

          const end = reports.findIndex(ending(first));

          expect(reports.slice(end + 1).filter(changes)).toEqual([]);

          const second = Ids.runtime();

          yield* backend.start(second, undefined);
          yield* reported(running(second));

          const start = reports.findIndex(running(second));

          expect(reports.slice(end + 1, start).filter(changes)).toEqual([]);
          yield* run;
          expect(
            reports.slice(start + 1).some((event) => event._tag === "VariableBound"),
          ).toBe(true);
          yield* backend.stop(second);
          yield* reported(ending(second));
        }).pipe(Effect.scoped),
    );
  });
