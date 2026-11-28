/**
 * The contract every engine's backend keeps, checked against a real engine through
 * the backend interface.
 *
 * Variable reports name no runtime, so an engine reports each change to a namespace
 * before it reports the end of the runtime that held it, and none from then until the
 * next runtime is running. An engine's package registers {@link suite} with a
 * {@link Subject} that builds its backend:
 *
 * ```ts
 * EngineContract.suite("JavaScript", Effect.succeed({ make, cells, touch }));
 * ```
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

/** An engine under test. */
export interface Subject {
  /** Builds the engine's backend for one notebook. */
  readonly make: Backend.Make;
  /** The notebook's cells. Running them all binds at least one variable. */
  readonly cells: ReadonlyArray<Protocol.CellInput>;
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

/** Registers the contract's cases for the engine `name`. */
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
      20_000,
    );
  });
