import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import * as Analysis from "../src/Analysis.ts";
import * as Child from "../src/Child.ts";
import * as Grammar from "../src/Grammar.ts";
import { Engines } from "../src/index.ts";
import * as Launched from "../src/internal/engines.ts";
import * as Projection from "../src/Projection.ts";
import * as Scripted from "./scripted.ts";

const document = Document.make({
  notebookId: Protocol.Schemas.NotebookId.make("n1"),
  cells: [{ id: Protocol.Schemas.CellId.make("a"), code: "%%js\nconst a = 1;" }],
});

/**
 * An analyzer of a JavaScript cell whose engine answers each analysis from `answers`: a
 * failure names what went wrong, and `lose` ends the child instead.
 */
const analyzer = Effect.fnUntraced(function* (
  answers: Array<"succeed" | "fail" | "lose">,
) {
  const engine = yield* Launched.embed(Engines.js);

  if (engine === undefined || "hint" in engine) {
    return yield* Effect.die(new Error("The JavaScript engine did not load"));
  }
  let asked = 0;
  let opened = 0;
  const projection = yield* Projection.make({
    notebookId: document.notebookId,
    engine,
    connection: {
      operations: [],
      open: (options) => {
        let lost = false;

        opened += 1;

        return Scripted.child(options, engine.forms, {
          edit: () =>
            Effect.succeed({
              document: Document.record(document),
              cells: {},
            }),
          analysis: () =>
            Effect.suspend(() => {
              asked += 1;
              const answer = answers.shift() ?? "succeed";

              if (answer === "succeed") {
                return Effect.succeed({
                  notebook_id: document.notebookId,
                  document_etag: document.etag,
                  cells: {},
                });
              }
              lost = answer === "lose";

              return Effect.fail(new Child.ChildError({ message: answer }));
            }),
          lost: () => lost,
        });
      },
    },
    observe: () => Effect.void,
    locked: (effect) => effect,
  });

  return {
    analyzer: yield* Analysis.make(
      new Map([["js", projection]]),
      new Map([["js", "javascript"]]),
    ),
    asked: () => asked,
    opened: () => opened,
  };
});

describe("the composite analysis of a revision", () => {
  it.effect("is computed on a fresh child when the engine lost the first", () =>
    Effect.gen(function* () {
      const s = yield* analyzer(["lose"]);

      expect((yield* s.analyzer.latest(document)).etag).toBe(document.etag);
      expect(s.opened()).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("fails when the engine loses every child it is asked with", () =>
    Effect.gen(function* () {
      const s = yield* analyzer(["lose", "lose", "lose"]);

      yield* Effect.flip(s.analyzer.latest(document));
      expect(s.asked()).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("is computed again after it failed while a run held it", () =>
    Effect.gen(function* () {
      const s = yield* analyzer(["fail", "fail"]);
      const run = yield* Scope.make();

      // The run still holds the revision that failed as another reader asks for it.
      yield* Effect.flip(s.analyzer.hold(document).pipe(Scope.provide(run)));
      yield* Effect.flip(s.analyzer.latest(document));
      yield* Scope.close(run, Exit.void);

      expect(s.asked()).toBe(2);
      expect((yield* s.analyzer.latest(document)).etag).toBe(document.etag);
    }).pipe(Effect.scoped),
  );
});

const revision = (execution: string) => ({
  execution_id: Protocol.Schemas.ExecutionId.make(execution),
  update: 0,
});
const found = (message: string) => ({
  source: "cpp",
  kind: "compile-error",
  severity: "error" as const,
  message,
  range: null,
  related: [],
});
const node = (
  refs: ReadonlyArray<string>,
  parents: ReadonlyArray<string>,
  ...errors: ReadonlyArray<string>
): Protocol.CellAnalysis => ({
  defs: [],
  refs,
  parents: parents.map((id) => Protocol.Schemas.CellId.make(id)),
  diagnostics: errors.map(found),
});
const written = (id: string, engine: string): readonly [string, Analysis.Cell] => [
  id,
  { id, engine, manual: false, parsed: Grammar.parse(`%%${engine}\n${id}`) },
];

describe("what the runtime of an engine found in its cells", () => {
  // `below` reads `x` of `reader`, which reads `size` of the JavaScript cell.
  const result: Analysis.Result = {
    etag: document.etag,
    cells: {
      size: node([], []),
      reader: node(["size"], ["size"]),
      below: node(["x"], ["reader"]),
    },
    info: new Map([
      written("size", "js"),
      written("reader", "cpp"),
      written("below", "cpp"),
    ]),
    definers: new Map([
      ["size", "size"],
      ["x", "reader"],
    ]),
  };
  /** The errors clients see with what the runtime of C++ found while `size` was at `e1`. */
  const seen = Effect.fnUntraced(function* (
    of: Analysis.Result,
    bound: Parameters<typeof Analysis.informed>[2],
  ) {
    const engine = yield* Launched.embed(Engines.cpp);

    if (engine === undefined || "hint" in engine) {
      return yield* Effect.die(new Error("The C++ engine did not load"));
    }
    const projection = yield* Projection.make({
      notebookId: document.notebookId,
      engine,
      connection: { operations: [], open: () => Effect.die(new Error("No child")) },
      observe: () => Effect.void,
      locked: (effect) => effect,
    });
    const analysis = {
      notebook_id: document.notebookId,
      document_etag: document.etag,
      cells: {
        [projection.cell("reader")]: node([], [], "size does not fit"),
        [projection.cell("below")]: node([], [], "x does not fit"),
      },
    };
    const loaded = new Map([["size", { revision: revision("e1") }]]);
    const cells = Analysis.informed(
      of,
      new Map([["cpp", { projection, analysis, loaded }]]),
      bound,
    );

    return ["reader", "below"].map((id) =>
      cells[id]?.diagnostics.map((e) => e.message),
    );
  }, Effect.scoped);
  const now = { cell: "size", revision: revision("e1") };

  it.effect("shows while the values it was made with are the present ones", () =>
    Effect.gen(function* () {
      const shown = [["size does not fit"], ["x does not fit"]];

      expect(yield* seen(result, () => now)).toEqual(shown);
      for (const other of [
        undefined,
        { ...now, revision: revision("e2") },
        { ...now, cell: "another" },
      ]) {
        expect(yield* seen(result, () => other)).toEqual([[], []]);
      }
    }),
  );

  it.effect("says nothing of a cell below one that cannot run", () =>
    Effect.gen(function* () {
      const cells = { ...result.cells, reader: node(["size"], ["size"], "no type") };

      expect(yield* seen({ ...result, cells }, () => now)).toEqual([["no type"], []]);
    }),
  );
});
