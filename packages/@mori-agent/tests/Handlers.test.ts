/**
 * What the tools do to a notebook that a person works on too, called in process on a
 * host with scripted cells.
 */
import { describe, expect, it } from "@effect/vitest";
import * as Observed from "@mori/core/testing/Observed";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { Deferred, Effect, Fiber, Schema } from "effect";
import * as Reads from "../src/Reads.ts";
import {
  Any,
  Edited,
  canvas,
  cells,
  draw,
  everything,
  guide,
  open,
  replace,
  shape,
} from "./lab.ts";
import type { Input } from "./lab.ts";

describe("an edit", () => {
  for (const [what, edit] of [
    ["a cell", cells(replace("tax", "let tax = 3"))],
    ["the canvas", { edit: { kind: "canvas", patch: { arrangement: "across" } } }],
  ] as const) {
    it.live(`of ${what} leaves a person's guide unread`, () =>
      Effect.gen(function* () {
        const { call, refused, person } = yield* open();
        yield* call(Any, "notebook_read", {});
        yield* call(Any, "notebook_read", everything);
        yield* guide(person, "Prices are in euros.");
        yield* call(Any, "notebook_edit", edit);

        const failure = yield* refused("notebook_edit", {
          edit: { kind: "guide", text: "Prices are in dollars." },
        });

        expect(failure).toMatchObject({ outcome: "refused", problem: { status: 412 } });
        expect(person.state.document?.app_config[Guide.key]).toBe(
          "Prices are in euros.",
        );
      }).pipe(Effect.scoped),
    );
  }

  it.live("leaves an order a person set unread", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open();
      yield* call(Any, "notebook_read", {});
      yield* Effect.promise(() =>
        person.client.edit([
          {
            kind: "set_order",
            base_etag: person.state.document?.order_etag ?? "",
            order: ["total", "tax", "price"],
          },
        ]),
      );
      yield* reaches((state) => state.document?.order[0] === "total");
      const made = yield* call(
        Edited,
        "notebook_edit",
        cells({ kind: "create_cell", cell: { code: "show hi" }, after: "tax" }),
      );
      const id = made.cells[0]?.id ?? "";

      const failure = yield* refused(
        "notebook_edit",
        cells({ kind: "set_order", order: ["price", "tax", "total", id] }),
      );

      expect(failure.problem.status).toBe(412);
      // The new cell went where it was asked, in the order the person had set.
      yield* Effect.promise(() =>
        person.waitFor(
          (state) => state.document?.order.join() === `total,tax,${id},price`,
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("knows what it wrote, so the next one needs no read", () =>
    Effect.gen(function* () {
      const { call, person } = yield* open();
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_read", everything);
      const made = yield* call(
        Edited,
        "notebook_edit",
        cells(replace("tax", "let tax = 3"), {
          kind: "create_cell",
          cell: { code: "show hi" },
        }),
      );
      const id = made.cells[1]?.id ?? "";
      yield* call(
        Edited,
        "notebook_edit",
        cells(replace("tax", "let tax = 4"), replace(id, "show ho"), {
          kind: "set_order",
          order: [id, "price", "tax", "total"],
        }),
      );
      yield* call(Any, "notebook_edit", { edit: { kind: "guide", text: "Mine." } });
      yield* call(Any, "notebook_edit", { edit: { kind: "guide", text: null } });
      yield* Effect.promise(() =>
        person.waitFor(
          (state) => state.document?.order[0] === id && state.cells.size === 4,
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("answers the edit that puts back what it replaced", () =>
    Effect.gen(function* () {
      const { call, person } = yield* open();
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_read", everything);
      const before = shape(person.state);

      const changed = yield* call(
        Edited,
        "notebook_edit",
        cells(
          { kind: "delete_cell", id: "price" },
          { kind: "delete_cell", id: "tax" },
          replace("total", "show gone"),
          { kind: "create_cell", cell: { id: "extra", code: "show hi" } },
        ),
      );
      yield* Effect.promise(() => person.waitFor((state) => state.cells.has("extra")));
      yield* call(Edited, "notebook_edit", { edit: changed.undo });
      yield* Effect.promise(() => person.waitFor((state) => !state.cells.has("extra")));
      expect(shape(person.state)).toEqual(before);

      const frame = { id: "f", title: "Sum", layout: "total" };
      const Drawn = Schema.Struct({ undo: Any, canvas: Canvas.Canvas });
      const arranged = yield* call(Drawn, "notebook_edit", {
        edit: {
          kind: "canvas",
          patch: {
            arrangement: "free",
            frames: [frame],
            positions: { price: { x: 1, y: 2 } },
          },
        },
      });
      expect(arranged.canvas.frames).toEqual([frame]);
      const restored = yield* call(Drawn, "notebook_edit", { edit: arranged.undo });
      expect(restored.canvas).toEqual(Canvas.empty);
    }).pipe(Effect.scoped),
  );

  it.live("of the notebook's name answers the one that puts it back", () =>
    Effect.gen(function* () {
      const { call } = yield* open();
      const Renamed = Schema.Struct({
        notebook: Schema.Struct({ name: Schema.String }),
        undo: Any,
      });
      const renamed = yield* call(Renamed, "notebook_manage", {
        action: { kind: "rename", name: "Costs" },
      });
      expect(renamed.notebook.name).toBe("Costs");
      const back = yield* call(Renamed, "notebook_manage", { action: renamed.undo });
      expect(back.notebook.name).toBe("Prices");
    }).pipe(Effect.scoped),
  );

  it.live("of the canvas touches only what the agent saw", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open();
      const sum = { id: "sum", title: "Sum", layout: "total" };
      const theirs = { id: "theirs", title: "Mine", layout: "tax" };
      yield* call(Any, "notebook_read", {});
      const made = yield* call(Any, "notebook_edit", canvas({ frames: [sum] }));

      // A person goes on with the agent's frame, adds one, and moves a cell.
      const drawn: Canvas.Canvas = {
        ...Canvas.empty,
        arrangement: "across",
        frames: [{ ...sum, title: "Sum with tax" }, theirs],
        positions: { price: { x: 5, y: 5 } },
      };
      yield* draw(person, drawn);
      yield* reaches(
        (state) =>
          state.document?.app_config[Canvas.key] !== undefined &&
          Canvas.read(state.document.app_config).arrangement === "across",
      );

      for (const [patch, current] of [
        [{ frames: [{ ...theirs, title: "Taken" }] }, { frames: { theirs } }],
        [{ remove_frames: ["sum"] }, { frames: { sum: drawn.frames[0] } }],
        [{ arrangement: "free" }, { arrangement: "across" }],
        [{ positions: { price: null } }, { positions: { price: { x: 5, y: 5 } } }],
      ] as const) {
        const failure = yield* refused("notebook_edit", canvas(patch));
        expect(failure).toMatchObject({ outcome: "refused", current });
        expect(failure.next).toContain("notebook_read");
      }
      const undone = yield* refused("notebook_edit", { edit: made.undo ?? null });
      expect(undone.current).toMatchObject({ frames: { sum: drawn.frames[0] } });
      expect(Canvas.read(person.state.document?.app_config ?? {})).toEqual(drawn);

      // What nobody else has touched still changes, and so does the rest after a read.
      yield* call(Any, "notebook_edit", canvas({ positions: { tax: { x: 1, y: 1 } } }));
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_edit", canvas({ remove_frames: ["sum"] }));
    }).pipe(Effect.scoped),
  );

  it.live("works without a record of its reads, and says how to keep one", () =>
    Effect.gen(function* () {
      const { call, refused, person, reaches } = yield* open({ reads: Reads.unnamed });
      yield* draw(person, { ...Canvas.empty, arrangement: "across" });
      yield* reaches((state) => state.document?.app_config[Canvas.key] !== undefined);
      yield* call(Any, "notebook_read", {});
      yield* call(Any, "notebook_read", everything);
      yield* call(
        Edited,
        "notebook_edit",
        cells({ kind: "create_cell", cell: { code: "show hi" } }),
      );

      for (const edit of [
        cells(replace("tax", "let tax = 3")).edit,
        cells({ kind: "set_order", order: ["tax", "price", "total"] }).edit,
        { kind: "guide", text: "Mine." },
        { kind: "canvas", patch: { arrangement: "free" } },
      ]) {
        const failure = yield* refused("notebook_edit", { edit });
        expect(failure.outcome).toBe("refused");
        expect(failure.next).toContain("--name");
      }
    }).pipe(Effect.scoped),
  );

  it.live("reports no run a person started", () =>
    Effect.gen(function* () {
      const { call, person } = yield* open();
      yield* Effect.promise(() => person.client.start());
      yield* Effect.promise(() =>
        person.waitFor((state) => state.runtime?.state.status === "ready"),
      );
      yield* call(Any, "notebook_read", everything);
      const editing = yield* Effect.forkChild(
        call(Edited, "notebook_edit", cells(replace("tax", "let tax = 3"))),
      );
      const ran = yield* Effect.promise(async () => {
        await person.waitFor((state) => state.cells.get("tax")?.code === "let tax = 3");
        return person.client.run({ cells: [{ id: "tax" }] });
      });
      expect(ran.ok).toBe(true);

      expect((yield* Fiber.join(editing)).run).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.live("whose run fails says what it applied", () =>
    Effect.gen(function* () {
      const { call, refused, person } = yield* open({
        backend: { failStart: "no kernel" },
      });
      yield* call(Any, "notebook_read", everything);
      const { edit } = cells(replace("tax", "let tax = 3"));

      const failure = yield* refused("notebook_edit", { edit: { ...edit, run: true } });

      expect(failure).toMatchObject({
        outcome: "partial",
        applied: { cells: [{ id: "tax" }], undo: { kind: "cells" } },
      });
      expect(failure.next).toContain("do not send it again");
      yield* Effect.promise(() =>
        person.waitFor((state) => state.cells.get("tax")?.code === "let tax = 3"),
      );
    }).pipe(Effect.scoped),
  );
});

describe("a call the notebook does not permit", () => {
  it.live("sends nothing and names the operation", () =>
    Effect.gen(function* () {
      const { call, refused, sent } = yield* open({
        operations: ["notebook.edit", "runtime.start"],
      });
      yield* call(Any, "notebook_read", everything);
      const { edit } = cells(replace("tax", "let tax = 3"));
      for (const [name, input, operation] of [
        ["notebook_edit", { edit: { ...edit, run: true } }, "runtime.run"],
        ["notebook_run", {}, "runtime.run"],
        ["notebook_execute", { code: "show hi" }, "runtime.execute"],
        [
          "notebook_edit",
          { edit: { kind: "guide", text: "x" } },
          "mori.notebook.configure",
        ],
        [
          "notebook_interact",
          { action: { kind: "message", text: "hi" } },
          "notebook.emit",
        ],
        ["runtime_control", { action: { kind: "stop" } }, "runtime.stop"],
        [
          "data_query",
          { source: { kind: "variable", name: "tax" } },
          "mori.value.read",
        ],
        ["notebook_delete", {}, "notebook.delete"],
      ] as const) {
        const failure = yield* refused(name, input);
        expect(failure.outcome).toBe("refused");
        expect(failure.problem.detail).toContain(operation);
      }
      expect(sent).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

/** The host's answer to an import or a join. */
const created = (id: string) =>
  Response.json(
    {
      id,
      project_id: "p1",
      name: id,
      path: null,
      modified_at: null,
      operations: ["notebook.edit"],
    },
    { status: 201 },
  );

const problem = (status: number, kind: string, detail: string) =>
  Response.json(
    { type: `urn:marimo:problem:${kind}`, title: kind, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

describe("notebook_create", () => {
  const origins = {
    file: { kind: "file", path: "rates.csv" },
    join: { kind: "join", left: "n1", right: "n1" },
  };
  const Made = Schema.Struct({ notebook: Schema.Struct({ id: Schema.String }) });

  for (const [kind, from] of Object.entries(origins)) {
    it.live(`(${kind}) answers once the notebook can be read`, () =>
      Effect.gen(function* () {
        const accepted = yield* Deferred.make<void>();
        const opened = yield* open({
          projectOperations: ["mori.files.import", "mori.sql.join"],
          intercept: () => {
            Effect.runSync(Deferred.succeed(accepted, undefined));
            return created("made");
          },
        });
        // The catalog hears of the notebook a moment after the host answered.
        yield* Effect.forkChild(
          Deferred.await(accepted).pipe(
            Effect.andThen(Effect.sleep(200)),
            Effect.andThen(opened.register("made")),
          ),
        );

        // The target's notebook is no field of this tool.
        const made = yield* opened.create(Made, { from });
        yield* opened.call(Any, "notebook_read", { notebook: made.notebook.id });
      }).pipe(Effect.scoped),
    );

    it.live(`(${kind}) says what to do about a refusal`, () =>
      Effect.gen(function* () {
        const [plain, taken] = yield* Effect.all([
          open(),
          open({
            projectOperations: ["mori.files.import", "mori.sql.join"],
            intercept: (path) =>
              path.endsWith("/join")
                ? problem(403, "forbidden", "Choose one of this project's sources.")
                : problem(409, "conflict", "A file named rates.csv already exists."),
          }),
        ]);

        const unoffered = yield* plain.uncreated({ from });
        expect(unoffered.outcome).toBe("refused");
        expect(unoffered.next).toContain("include_sources");
        const refusal = yield* taken.uncreated({ from });
        expect(refusal.outcome).toBe("refused");
        expect(refusal.next).toContain(kind === "join" ? "include_sources" : "path");
        expect(refusal.next).not.toContain("notebook_read to see");
      }).pipe(Effect.scoped),
    );
  }
});

describe("notebook_read", () => {
  const Changes = Schema.Struct({
    events: Schema.Array(Schema.Struct({ event: Schema.String, data: Schema.Json })),
    cursor: Schema.String,
    next: Schema.optionalKey(Schema.String),
  });

  it.live("(changes) leaves out what says nothing and pages the rest", () =>
    Effect.gen(function* () {
      const { call, person } = yield* open();
      const { cursor } = yield* call(
        Schema.Struct({ cursor: Schema.String }),
        "notebook_read",
        {},
      );
      const sent = Array.from({ length: 150 }, (_, index) => `note ${index}`);
      yield* Effect.promise(async () => {
        for (const note of sent) {
          await person.client.emit({ type: "test.note", data: note.padEnd(200) });
        }
        await person.client.run({ cells: [{ id: "price" }] });
      });

      const seen: Array<string> = [];
      let from = cursor;
      let pages = 0;
      for (let more = true; more; pages++) {
        const page = yield* call(Changes, "notebook_read", {
          view: { kind: "changes", cursor: from, timeout_ms: 1000 },
        });
        expect(JSON.stringify(page).length).toBeLessThan(12_000);
        expect(page.events.filter(({ data }) => data === null)).toEqual([]);
        seen.push(...page.events.map(({ data }) => JSON.stringify(data)));
        more = page.next !== undefined;
        from = page.cursor;
      }

      expect(pages).toBeGreaterThan(2);
      const notes = seen.flatMap((data) => /note \d+/.exec(data) ?? []);
      expect(notes).toEqual(sent);
    }).pipe(Effect.scoped),
  );

  it.live("lists the jobs the notebook goes without", () =>
    Effect.gen(function* () {
      const { call } = yield* open({
        operations: ["notebook.edit", "runtime.run", "mori.sql.preview"],
      });
      const { without } = yield* call(
        Schema.Struct({ without: Schema.Array(Schema.String) }),
        "notebook_read",
        {},
      );
      expect(without).toEqual(
        expect.arrayContaining([
          "notebook_execute",
          "data_query (table, selection_sql, variable, schema, relation)",
        ]),
      );
      expect(without).not.toContain("notebook_run");
    }).pipe(Effect.scoped),
  );
});

const framed = (layout: Input) => canvas({ frames: [{ id: "f", title: "F", layout }] });

describe("a canvas edit", () => {
  it.live("names in one line what is wrong with a frame", () =>
    Effect.gen(function* () {
      const { call, refused } = yield* open();
      yield* call(Any, "notebook_read", {});
      const shape = yield* refused(
        "notebook_edit",
        framed({ row: ["price", { stack: ["tax"] }] }),
      );
      expect(shape.problem.detail?.split("\n")).toHaveLength(2);
      expect(shape.problem.detail).toContain('{"stack":["tax"]}');

      const missing = yield* refused(
        "notebook_edit",
        framed({ row: ["price", "txa"] }),
      );
      expect(missing.problem.detail).toContain("`tax`");
      for (const positions of [
        { "frame:gone": { below: "cells" } },
        { price: { right_of: "frame:gone" } },
      ]) {
        const nowhere = yield* refused("notebook_edit", canvas({ positions }));
        expect(nowhere.problem.detail).toContain("gone");
      }
    }).pipe(Effect.scoped),
  );
});

describe("a call's trace", () => {
  it.live("is a span named after the tool, with ids and no input", () => {
    const observed = Observed.make();
    return Effect.gen(function* () {
      const { call } = yield* open();
      yield* call(Any, "notebook_read", everything);
      const { edit } = cells(replace("tax", "let tax = 987654"));
      const { run } = yield* call(Edited, "notebook_edit", {
        edit: { ...edit, run: true },
      });

      const [span] = observed.named("notebook_edit");
      expect(Object.fromEntries(span?.attributes ?? [])).toMatchObject({
        notebook_id: "n1",
        run_id: run?.id,
      });
      expect(observed.named("notebook_read")).toHaveLength(1);
      expect(observed.text()).not.toContain("987654");
    }).pipe(Effect.scoped, observed.provide);
  });

  it.live("says why a project's sources could not be read", () => {
    const observed = Observed.make();
    return Effect.gen(function* () {
      const { create } = yield* open({ projectOperations: ["mori.files.formats"] });
      const Listed = Schema.Struct({
        hosts: Schema.Array(
          Schema.Struct({
            projects: Schema.Array(
              Schema.Struct({
                import_formats: Schema.Struct({
                  failure: Schema.Struct({ title: Schema.String }),
                  next: Schema.String,
                }),
              }),
            ),
          }),
        ),
      });
      const listed = yield* create(
        Listed,
        { show: { kind: "hosts", include_sources: true } },
        "catalog",
      );
      expect(listed.hosts[0]?.projects[0]?.import_formats.next).not.toBe("");
      expect(observed.logged("mori.agent.sources_unread")).toHaveLength(1);
    }).pipe(Effect.scoped, observed.provide);
  });
});

describe("a call that waits", () => {
  it.live("spends one budget on the runtime and the run", () =>
    Effect.gen(function* () {
      const { call } = yield* open({
        backend: { startDelay: 500 },
        patience: 900,
      });
      yield* call(Any, "notebook_read", everything);
      const { edit } = cells(replace("tax", "sleep 20000"));
      const began = Date.now();
      const { run } = yield* call(Edited, "notebook_edit", {
        edit: { ...edit, run: true },
      });

      expect(run).toMatchObject({ status: "running" });
      expect(Date.now() - began).toBeLessThan(1400);
    }).pipe(Effect.scoped),
  );
});

/** What an agent hears of a save the host answered with a problem of `status`. */
const saved = Effect.fnUntraced(function* (status: number) {
  const { refused } = yield* open({
    intercept: () =>
      Response.json(
        { type: "urn:test:problem:down", title: "Down", status },
        { status, headers: { "content-type": "application/problem+json" } },
      ),
  });
  return (yield* refused("notebook_save", {})).outcome;
});

describe("a change the host answers", () => {
  it.live(
    "with a 5xx may have been done",
    () =>
      Effect.gen(function* () {
        const [down, missing, rejected] = yield* Effect.all(
          [saved(503), saved(501), saved(409)],
          { concurrency: "unbounded" },
        );
        expect({ down, missing, rejected }).toEqual({
          down: "unknown",
          missing: "refused",
          rejected: "refused",
        });
      }).pipe(Effect.scoped),
    // The client asks four times before it leaves the outcome open.
    15_000,
  );
});
