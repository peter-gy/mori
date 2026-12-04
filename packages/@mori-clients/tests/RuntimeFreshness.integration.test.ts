/**
 * Cell freshness across runtimes against its model in `specs/RuntimeFreshness.tla.ts`:
 * a host started, stopped, exited, restarted, and reset while its cells run and change shows
 * the freshness the model shows, and no cell reads current unless the live runtime ran
 * it.
 */
import { describe, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import * as Freshness from "../src/Freshness.ts";
import * as Session from "../src/Session.ts";
import { notebookId, serve, token } from "./fixtures.ts";

type Command =
  | "Start"
  | "Stop"
  | "Exit"
  | "Restart"
  | "Reset"
  | "RunA"
  | "RunB"
  | "Edit";

const commands: ReadonlyArray<Command> = [
  "Start",
  "Stop",
  "Exit",
  "Restart",
  "Reset",
  "RunA",
  "RunB",
  "Edit",
];

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/RuntimeFreshness.tla.ts");
};

/** Each cell's freshness as the model words it, `status (reason)` for an outdated one. */
const words = (state: Session.NotebookState) => {
  const freshness = Freshness.compute(state);
  const of = (cell: string) => {
    const found = freshness.get(cell);
    return found?.status === "outdated"
      ? `${found.status} (${found.reason})`
      : (found?.status ?? "unexecuted");
  };

  return { a: of("a"), b: of("b") };
};

/** The cells that read current although the live runtime did not run them. */
const currentWithoutLiveRuntime = (state: Session.NotebookState) => {
  const runtime = state.runtime;
  const { current } = Freshness.cellExecutions(state.executions);

  return [...Freshness.compute(state)].flatMap(([cell, freshness]) =>
    freshness.status === "current" &&
    (runtime === null ||
      runtime.state.status === "ended" ||
      current.get(cell)?.runtime_id !== runtime.id)
      ? [cell]
      : [],
  );
};

describe("cell freshness across runtimes", () => {
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? "Start",
  );

  it.effect.prop(
    "matches its model for every sequence of lifecycle commands, runs, and edits",
    { commands: Arbitrary.array(command, { maxLength: 10 }) },
    ({ commands: sequence }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        const served = yield* Effect.acquireRelease(
          Effect.promise(() =>
            serve([
              ["a", "let x = 1"],
              ["b", "use x"],
            ]),
          ),
          (opened) => Effect.promise(() => opened.close()),
        );
        const session = yield* Effect.acquireRelease(
          Effect.promise(async () => {
            const opened = new Session.NotebookSession(
              Session.connect({ url: served.url, token }).notebook(notebookId),
            );
            await opened.ready;
            return opened;
          }),
          (opened) => Effect.sync(() => opened.close()),
        );
        const client = session.client;
        const wait = (predicate: (state: Session.NotebookState) => boolean) =>
          Effect.promise(() => session.waitFor(predicate));
        const status = () => session.state.runtime?.state.status;

        for (const step of sequence) {
          const before = model.observe();
          switch (step) {
            case "Start":
              model.start();
              model.ready();
              if (model.observe().runtimes !== before.runtimes) {
                yield* Effect.promise(() => client.start());
                yield* wait(() => status() === "ready");
              }
              break;
            case "Stop":
              model.stop();
              if (model.observe().runtime !== before.runtime) {
                yield* Effect.promise(() => client.stop());
                yield* wait(() => status() === "ended");
              }
              break;
            case "Exit":
              model.exit();
              if (model.observe().runtime !== before.runtime) {
                const instance = served.mock.instances.get(notebookId);
                if (instance !== undefined) {
                  yield* instance.crash("The engine exited");
                }
                yield* wait(() => status() === "ended");
              }
              break;
            case "Restart": {
              model.restart();
              model.ready();
              if (model.observe().runtimes !== before.runtimes) {
                const previous = session.state.runtime?.id;
                yield* Effect.promise(() => client.restart());
                yield* wait(
                  (state) =>
                    state.runtime !== null &&
                    state.runtime.id !== previous &&
                    state.runtime.state.status === "ready",
                );
              }
              break;
            }
            case "Reset": {
              model.reset();
              model.ready();
              if (model.observe().runtimes !== before.runtimes) {
                const previous = session.state.runtime?.id;
                const instance = served.mock.instances.get(notebookId);
                if (instance !== undefined) {
                  yield* instance.reset("The worker ignored an interrupt");
                }
                yield* wait(
                  (state) =>
                    state.runtime !== null &&
                    state.runtime.id !== previous &&
                    state.runtime.state.status === "ready",
                );
              }
              break;
            }
            case "RunA":
            case "RunB": {
              const cell = step === "RunA" ? "a" : "b";
              model.run(cell);
              model.finish();
              if (model.observe().executions !== before.executions) {
                const started = yield* Effect.promise(() =>
                  client.run({ cells: [{ id: cell }] }),
                );
                if (!started.ok) {
                  return yield* Effect.die(new Error(started.problem.title));
                }
                yield* Effect.promise(() => session.settled(started.data.id));
              }
              break;
            }
            case "Edit": {
              const edited = session.state.cells.get("a")?.code === "let x = 2";
              model.edit();
              if (!edited) {
                yield* Effect.promise(() =>
                  client.edit([
                    {
                      kind: "replace_cell",
                      base_etag: "*",
                      cell: { id: "a", code: "let x = 2" },
                    },
                  ]),
                );
                yield* wait((state) => state.cells.get("a")?.code === "let x = 2");
              }
              break;
            }
          }

          const expected = model.observe();
          const shown = { cells: words(session.state), runtime: status() ?? "none" };
          if (
            JSON.stringify(shown) !==
              JSON.stringify({ cells: expected.cells, runtime: expected.runtime }) ||
            currentWithoutLiveRuntime(session.state).length > 0
          ) {
            return yield* Effect.die(
              new Error(
                `After ${step} the notebook shows ${JSON.stringify(shown)} and the ` +
                  `model ${JSON.stringify(expected)}`,
              ),
            );
          }
        }
        return true;
      }).pipe(Effect.scoped),
    { timeout: 120_000, arbitrary: { runs: 60, seed: 11 } },
  );

  it("reads every result of a runtime that lost its namespace as ended", async () => {
    const served = await serve([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);
    const session = new Session.NotebookSession(
      Session.connect({ url: served.url, token }).notebook(notebookId),
    );
    try {
      await session.ready;
      expect((await session.client.start()).ok).toBe(true);
      await session.waitFor((state) => state.runtime?.state.status === "ready");
      const started = await session.client.run({ cells: [{ id: "a" }, { id: "b" }] });
      expect(started.ok).toBe(true);
      if (started.ok) {
        await session.settled(started.data.id);
      }
      expect(words(session.state)).toEqual({ a: "current", b: "current" });
      const previous = session.state.runtime?.id;

      await Effect.runPromise(
        served.mock.instances
          .get(notebookId)
          ?.reset("The worker ignored an interrupt") ?? Effect.void,
      );
      await session.waitFor(
        (state) =>
          state.runtime !== null &&
          state.runtime.id !== previous &&
          state.runtime.state.status === "ready",
      );
      expect(words(session.state)).toEqual({
        a: "outdated (ended)",
        b: "outdated (ended)",
      });
    } finally {
      session.close();
      await served.close();
    }
  });

  it("reports a run a stop cancelled as ended", async () => {
    const served = await serve([["a", "sleep 300\nlet x = 1"]]);
    const session = new Session.NotebookSession(
      Session.connect({ url: served.url, token }).notebook(notebookId),
    );
    try {
      await session.ready;
      expect((await session.client.start()).ok).toBe(true);
      await session.waitFor((state) => state.runtime?.state.status === "ready");
      const started = await session.client.run({ cells: [{ id: "a" }] });
      expect(started.ok).toBe(true);
      await session.waitFor(
        (state) => Freshness.compute(state).get("a")?.status === "running",
      );
      expect((await session.client.stop()).ok).toBe(true);
      await session.waitFor((state) => state.runtime?.state.status === "ended");
      expect(Freshness.compute(session.state).get("a")).toMatchObject({
        status: "outdated",
        reason: "ended",
      });
    } finally {
      session.close();
      await served.close();
    }
  });
});
