/** What an agent does to a notebook that is not, or no longer, the one it means. */
import { describe, expect, it } from "@effect/vitest";
import * as Guide from "@mori/protocol/Guide";
import { Schemas } from "@mori/protocol/Schemas";
import { Effect } from "effect";
import { Any, cells, guide, open, problem } from "./lab.ts";

const create = cells({ kind: "create_cell", cell: { id: "made", code: "show hi" } });

describe("notebook_delete", () => {
  it.live("takes the id of a notebook as the agent last read it", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches, sent } = yield* open();
      const unread = yield* refused("notebook_delete", {});
      expect(unread.next).toContain("notebook_read");

      yield* call(Any, "notebook_read", {});
      const named = yield* refused("notebook_delete", { notebook: "Prices" });
      expect(named.problem.detail).toContain("n1");

      yield* guide(person, "Only copy.");
      yield* reaches((state) => state.document?.app_config[Guide.key] === "Only copy.");
      const changed = yield* refused("notebook_delete", {});
      expect(changed.problem.status).toBe(412);
      expect(sent).toEqual([]);

      // The agent's own edit leaves its read current.
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_edit", create);
      const { deleted } = yield* call(Any, "notebook_delete", {});
      expect(deleted).toBe("n1");
    }).pipe(Effect.scoped),
  );

  it.live("is refused when a person changed the notebook beside the agent's edit", () =>
    Effect.gen(function* () {
      const { call, refused, person, stream } = yield* open({ patience: 300 });
      yield* call(Any, "notebook_read", {});
      stream.hold();
      yield* guide(person, "Only copy.");
      yield* call(Any, "notebook_edit", create);
      stream.release();

      const failure = yield* refused("notebook_delete", {});
      expect(failure.problem.status).toBe(412);
    }).pipe(Effect.scoped),
  );
});

describe("a notebook whose file someone changed", () => {
  it.live("needs a new read once a save took the file's text", () =>
    Effect.gen(function* () {
      const { call, refused, reaches } = yield* open({
        backend: {
          save: () =>
            Effect.succeed({
              kind: "reloaded",
              adopted: Effect.void,
              cells: [{ id: Schemas.CellId.make("theirs"), code: "show theirs" }],
            }),
        },
      });
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_save", {});
      yield* reaches((state) => state.cells.has("theirs"));

      const failure = yield* refused("notebook_delete", {});
      expect(failure.problem.status).toBe(412);
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_delete", {});
    }).pipe(Effect.scoped),
  );

  it.live("is neither deleted nor moved, with the way to settle it", () =>
    Effect.gen(function* () {
      const { call, refused } = yield* open({
        intercept: () => problem(409, "conflict", "The file at a.js changed on disk."),
      });
      yield* call(Any, "notebook_read", {});
      for (const [tool, input] of [
        ["notebook_delete", {}],
        ["notebook_manage", { action: { kind: "move", path: "b.js" } }],
      ] as const) {
        const failure = yield* refused(tool, input);
        expect(failure.outcome).toBe("refused");
        expect(failure.problem.detail).toContain("changed on disk");
        expect(failure.next).toContain("notebook_save");
      }
    }).pipe(Effect.scoped),
  );
});

describe("a host that took another one's name and port", () => {
  it.live("gets nothing until the agent has seen the catalog", () =>
    Effect.gen(function* () {
      const lab = yield* open({ root: "/work/a" });
      const { call, refused, create: listing, reaches, restart, sent } = lab;
      const { on } = yield* call(Any, "notebook_run", { cells: ["price"] });
      expect(on).toBe("lab: /work/a/Prices");
      yield* restart("/work/b");
      yield* reaches((state) => state.runtime === null);
      sent.length = 0;

      for (const [tool, input] of [
        ["notebook_run", { cells: ["price"] }],
        ["notebook_edit", create],
        ["notebook_save", {}],
      ] as const) {
        const failure = yield* refused(tool, input);
        expect(failure.problem.detail).toContain("/work/a");
        expect(failure.problem.detail).toContain("/work/b");
      }
      expect(sent).toEqual([]);

      yield* listing(Any, {}, "catalog");
      const made = yield* call(Any, "notebook_edit", create);
      expect(made.on).toBe("lab: /work/b/Prices");
    }).pipe(Effect.scoped),
  );

  it.live("is the same one when it serves the same project", () =>
    Effect.gen(function* () {
      const { call, reaches, restart } = yield* open({ root: "/work/a" });
      yield* call(Any, "notebook_run", { cells: ["price"] });
      yield* restart();
      yield* reaches((state) => state.runtime === null);
      yield* call(Any, "notebook_run", { cells: ["price"] });
    }).pipe(Effect.scoped),
  );
});
