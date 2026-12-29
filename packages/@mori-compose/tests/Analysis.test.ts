import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import * as Analysis from "../src/Analysis.ts";
import * as Child from "../src/Child.ts";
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
