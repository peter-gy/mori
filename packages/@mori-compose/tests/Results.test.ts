import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Results from "../src/Results.ts";

const cell = Protocol.Schemas.CellId.make("x");
const document = Document.make({
  notebookId: Protocol.Schemas.NotebookId.make("n1"),
  cells: [{ id: cell, code: "%%js\nconst x = 1;" }],
});
const run = (id: string) => ({ id: Protocol.Schemas.RunId.make(id), document });
const value = { name: "x", type: "number", preview: "1" };

/** Results in a live runtime, with what they reported and released. */
const setup = () => {
  const reports: Array<Backend.Event> = [];
  const released: Array<string> = [];
  const results = Results.make({
    report: (event) => Effect.sync(() => reports.push(event)),
    release: (owner) => Effect.sync(() => released.push(owner)),
  });

  results.begin(Protocol.Schemas.RuntimeId.make("rt-1"));

  return { results, reports, released };
};

/** Plans the cell in a run of its own, and completes it with what it read. */
const evaluated = Effect.fnUntraced(function* (results: Results.Results, id: string) {
  const [execution] = yield* results.plan(run(id), [cell], null);

  if (execution === undefined) {
    return yield* Effect.die(new Error("The cell was not planned"));
  }

  yield* results.start(execution);

  return execution;
});

const change = (state: Document.State, changes: ReadonlyArray<Protocol.Change>) => {
  const applied = Document.apply(state, changes);

  if (applied._tag !== "Applied") {
    throw new Error("The edit did not apply");
  }

  return applied.state;
};

describe("the public results of a composite", () => {
  it.effect("advances a binding one published update at a time", () =>
    Effect.gen(function* () {
      const { results, reports } = setup();
      const execution = yield* evaluated(results, "r1");

      yield* results.bind(execution, value);
      yield* results.update(value, 2);

      expect(results.binding("x")?.revision).toEqual({
        execution_id: execution.id,
        update: 2,
      });
      expect(reports.filter((event) => event._tag === "VariableUpdated")).toHaveLength(
        2,
      );
    }),
  );

  it.effect("binds nothing for an execution its cell's next one replaced", () =>
    Effect.gen(function* () {
      const { results, reports } = setup();
      const first = yield* evaluated(results, "r1");

      yield* results.bind(first, value);
      yield* evaluated(results, "r2");
      yield* results.bind(first, value);

      expect(results.binding("x")).toBeUndefined();
      expect(reports.filter((event) => event._tag === "VariableBound")).toHaveLength(1);
    }),
  );

  it.effect("unbinds a value its execution carried forward", () =>
    Effect.gen(function* () {
      const { results, reports } = setup();
      const first = yield* evaluated(results, "r1");
      const second = yield* evaluated(results, "r2");

      yield* results.bind(second, value, { execution_id: first.id, update: 0 });
      yield* results.unbind("x", second.id);

      expect(results.binding("x")).toBeUndefined();
      expect(reports.at(-1)).toMatchObject({ _tag: "VariableUnbound", name: "x" });
    }),
  );

  it.effect(
    "forgets what a name had before its newest capture, and no other name's",
    () =>
      Effect.gen(function* () {
        const { results } = setup();
        const { id } = yield* evaluated(results, "r1");
        const at = (update: number) => ({ execution_id: id, update });

        results.file("x", at(0), "first", null);
        results.file("y", at(0), "other", null);
        expect(results.supersede("x", at(0))).toBeNull();
        results.file("x", at(2), "third", null);

        expect(results.supersede("x", at(2))).toEqual(new Set(["third", "other"]));
        expect(results.capture("x", at(0))).toBeUndefined();
        expect(results.capture("x", at(2))?.digest).toBe("third");
        expect(results.supersede("x", at(2))).toBeNull();
      }),
  );

  it.effect("keeps a capture while a name holds its revision, then releases it", () =>
    Effect.gen(function* () {
      const { results, released } = setup();
      const first = yield* evaluated(results, "r1");
      const carried = { execution_id: first.id, update: 0 };
      const second = yield* evaluated(results, "r2");

      yield* results.bind(second, value, carried);
      yield* results.forget("r1");
      // A read of the carried value names an execution that is already released.
      results.file("x", carried, "digest", null);

      expect(results.capture("x", carried)?.digest).toBe("digest");
      expect(results.holds(first.id)).toBe(true);
      expect(released).toEqual([]);

      yield* evaluated(results, "r3");
      yield* results.forget("r2");

      expect(results.capture("x", carried)).toBeUndefined();
      expect(released.toSorted()).toEqual(
        [Results.owner(first.id), Results.owner(second.id)].toSorted(),
      );
    }),
  );

  it.effect("completes an execution once, whatever reports it again", () =>
    Effect.gen(function* () {
      const { results, reports } = setup();
      const execution = yield* evaluated(results, "r1");

      yield* results.complete(execution, { kind: "succeeded" });
      yield* results.complete(execution, { kind: "cancelled" });
      yield* results.start(execution);

      expect(execution.state).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(reports.map((event) => event._tag)).toEqual([
        "Planned",
        "Started",
        "Completed",
      ]);
    }),
  );

  it.effect("forgets a cell that was deleted and created again under its id", () =>
    Effect.gen(function* () {
      const { results } = setup();
      const execution = yield* evaluated(results, "r1");

      yield* results.bind(execution, value);
      results.keep(document);
      expect(results.latest("x")).toBe(results.execution(execution.id));

      // A link of the cell asks for its latest execution, which the notebook dropped.
      const gone = change(document, [
        { kind: "delete_cell", id: cell, base_etag: "*" },
      ]);

      results.keep(
        change(gone, [
          { kind: "create_cell", cell: { id: cell, code: "%%js\nconst x = 1;" } },
        ]),
      );
      expect(results.latest("x")).toBeUndefined();
      expect(results.binding("x")).toBeUndefined();
    }),
  );
});
