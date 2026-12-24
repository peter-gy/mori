import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Schema } from "effect";
import { SourceParameter } from "../src/views/inputs/SourceParameter.ts";
import { forecast } from "./notebooks.ts";

const target = { host: "example", notebook: "n1" };
const props = (code: string) => {
  const cell = forecast(["unexecuted", "unexecuted", "unexecuted"], "a", code).cells[0];
  const parameter = cell?.parameters[0];
  if (cell === undefined || parameter === undefined) {
    throw new Error("Expected a source parameter");
  }
  return {
    target,
    cell,
    parameter,
    writable: true,
    ready: true,
    run: true,
    save: true,
  };
};

/** What an edit names as read. */
const read = (args: unknown) =>
  Schema.decodeUnknownSync(Schema.Struct({ read: Schema.Json }))(args).read;

/** The run and the save that follow the edit that made the document's `version`. */
const settling = (version: number) => ({
  target,
  cell: { id: "growth", etag: `etag-${version}` },
  document: `doc-${version}`,
  save: true,
});

/** The host's answer to the edit that made the document's `version`. */
const edited = (version: number): Notebook.Accepted => ({
  cells: [{ id: "growth", etag: `etag-${version}`, version }],
  document: `doc-${version}`,
  version,
});

/** The host's refusal of an edit whose cell has the etag `current` by now. */
const conflict = (current: string) =>
  new Notebook.OperationFailed({
    operation: "notebook.edit",
    status: 412,
    title: "Precondition failed",
    detail: null,
    cell: "growth",
    current,
    decisions: [],
  });

/** The parameter `year` in a cell at `version`, whose etag names its content. */
const at = (year: number, version: number) => {
  const input = props(`%%sql\nyear = ${year}`);
  return {
    ...input,
    run: false,
    save: false,
    cell: { ...input.cell, etag: `etag-${year}`, version },
  };
};

describe("SourceParameter", () => {
  it.effect("runs and saves the accepted source revision", () =>
    Effect.gen(function* () {
      const input = props("%%sql\ngrowth = 0.08");
      const s = yield* HtmlScene.make(SourceParameter, input);
      const increase = HtmlLocator.role("button", { name: "Increase growth" });

      s.click(increase).expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
        changes: [
          { kind: "set_parameter", cell: "growth", name: "growth", value: 0.088 },
        ],
      });
      s.resolve(Notebook.Edit, {
        cells: [{ id: "growth", etag: "etag-2", version: 2 }],
        document: "doc-2",
        version: 2,
      }).expectExact(Notebook.Settle);
      assert.deepStrictEqual(s.pending[0]?.command.args, settling(2));
      s.resolve(Notebook.Settle, { run: null, save: null }).expectNone();
    }),
  );

  it.effect("keeps the text draft's source etag through a peer edit", () =>
    Effect.gen(function* () {
      const input = props('%%sql\nregion = "EMEA"');
      const s = yield* HtmlScene.make(SourceParameter, input);
      const field = HtmlLocator.role("textbox", { name: "region" });
      const peer = props('%%sql\nregion = "EU"');

      s.type(field, "O'Brien").props(peer).submit(field).expectExact(Notebook.Edit);
      // The draft started from the input's etag, so the peer's edit is a conflict.
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
        changes: [
          { kind: "set_parameter", cell: "growth", name: "region", value: "O'Brien" },
        ],
      });
      s.fail(Notebook.Edit, conflict(peer.cell.etag))
        .expect(field)
        .toHaveValue("O'Brien")
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "Someone else changed this cell. Apply again to replace their value, or press Escape to see it.",
        )
        .submit(field)
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(read(s.pending[0]?.command.args), {
        cells: { growth: peer.cell.etag },
        order: null,
        appConfig: null,
      });
      s.fail(Notebook.Edit, conflict(peer.cell.etag))
        .keydown(field, "Escape")
        .expect(field)
        .toHaveValue("EU")
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    }),
  );

  it.effect("keeps typed text sendable while only the rest of the cell changes", () =>
    Effect.gen(function* () {
      const input = props('%%sql\nregion = "EMEA"');
      const s = yield* HtmlScene.make(SourceParameter, input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "US")
        .props({ ...input, cell: { ...input.cell, etag: "etag-hidden", version: 2 } })
        .submit(field)
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(read(s.pending[0]?.command.args), {
        cells: { growth: "etag-hidden" },
        order: null,
        appConfig: null,
      });
      s.fail(Notebook.Edit, conflict("etag-3"));
    }),
  );

  it.effect("runs and saves only the last of several quick changes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceParameter, {
        ...at(2020, 1),
        run: true,
        save: true,
      });
      const increase = HtmlLocator.role("button", { name: "Increase year" });

      s.click(increase)
        .keepPending(Notebook.Edit)
        .click(increase)
        .keepPending(Notebook.Edit)
        .click(increase)
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, edited(2))
        .expectExact(Notebook.Edit);
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target,
        read: { cells: { growth: "etag-2" }, order: null, appConfig: null },
        changes: [{ kind: "set_parameter", cell: "growth", name: "year", value: 2023 }],
      });

      s.resolve(Notebook.Edit, edited(3)).expectExact(Notebook.Settle);
      assert.deepStrictEqual(s.pending[0]?.command.args, settling(3));
      // The person moves on while the runtime starts, so the run finds a later value.
      s.keepPending(Notebook.Settle)
        .click(increase)
        .keepPending(Notebook.Settle)
        .resolve(Notebook.Edit, edited(4))
        .keepPending(Notebook.Settle);
      const [first] = s.pending;
      assert.deepStrictEqual(first?.command.args, settling(3));
      s.resolve(Notebook.Settle, {
        run: conflict("etag-4"),
        save: null,
      })
        .resolve(Notebook.Settle, { run: null, save: null })
        .expectNone();
    }),
  );

  it.effect("goes on after someone put the value back", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceParameter, at(2020, 1));
      const increase = HtmlLocator.role("button", { name: "Increase year" });
      const accept = (version: number) =>
        s.resolve(Notebook.Edit, {
          cells: [{ id: "growth", etag: "etag-2021", version }],
          document: `doc-${version}`,
          version,
        });

      s.click(increase);
      accept(2).props(at(2021, 2));
      // An etag names content, so the first one is back.
      s.props(at(2020, 3)).click(increase).expectExact(Notebook.Edit);
      assert.deepStrictEqual(read(s.pending[0]?.command.args), {
        cells: { growth: "etag-2020" },
        order: null,
        appConfig: null,
      });
      accept(4).expectNone();
    }),
  );

  it.effect("shows the last value until the stream has it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceParameter, {
        ...props("%%sql\nenabled = True"),
        run: false,
        save: false,
      });
      const field = HtmlLocator.role("checkbox", { name: "enabled" });
      const on = (code: string, version: number) => {
        const input = props(code);
        return {
          ...input,
          run: false,
          save: false,
          cell: { ...input.cell, version },
        };
      };

      s.click(field)
        .keepPending(Notebook.Edit)
        .expect(field)
        .toBeChecked(false)
        .click(field)
        .keepPending(Notebook.Edit)
        .expect(field)
        .toBeChecked()
        .resolve(Notebook.Edit, edited(2))
        .keepPending(Notebook.Edit)
        // The stream shows the first change while the second is on its way.
        .props(on("%%sql\nenabled = False", 2))
        .expect(field)
        .toBeChecked()
        .resolve(Notebook.Edit, edited(3))
        .expect(field)
        .toBeChecked()
        // Someone else set it since, and their revision is newer.
        .props(on("%%sql\nenabled = False", 4))
        .expect(field)
        .toBeChecked(false)
        .expectNone();
    }),
  );

  it.effect(
    "uses document edits for booleans even when run and save are unavailable",
    () =>
      Effect.gen(function* () {
        const input = props("%%sql\nenabled = True");
        const s = yield* HtmlScene.make(SourceParameter, {
          ...input,
          run: false,
          save: false,
        });
        s.click(HtmlLocator.role("checkbox", { name: "enabled" })).expectExact(
          Notebook.Edit,
        );
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          target,
          read: { cells: { growth: input.cell.etag }, order: null, appConfig: null },
          changes: [
            { kind: "set_parameter", cell: "growth", name: "enabled", value: false },
          ],
        });
        s.resolve(Notebook.Edit, {
          cells: [{ id: "growth", etag: "etag-2", version: 2 }],
          document: "doc-2",
          version: 2,
        }).expectNone();
      }),
  );

  it.effect("saves an edit to a manual cell without running it", () =>
    Effect.gen(function* () {
      const input = props("%%hurl\nquantity = 3");
      const s = yield* HtmlScene.make(SourceParameter, {
        ...input,
        cell: { ...input.cell, manual: true },
      });

      s.click(HtmlLocator.role("button", { name: "Increase quantity" })).expectExact(
        Notebook.Edit,
      );
      s.resolve(Notebook.Edit, {
        cells: [{ id: "growth", etag: "etag-2", version: 2 }],
        document: "doc-2",
        version: 2,
      })
        .expectExact(Notebook.Save)
        .resolve(Notebook.Save, "doc-2")
        .expectNone();
    }),
  );

  it.effect("keeps typed text and its field while the notebook catches up", () =>
    Effect.gen(function* () {
      const input = props("%%sql\nregion = 'EU'");
      const s = yield* HtmlScene.make(SourceParameter, input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "US")
        .props({ ...input, ready: false })
        .expect(field)
        .toHaveValue("US")
        .expect(field)
        .toHaveAttributes({ disabled: false })
        .submit(field)
        .expectNone()
        .props(input)
        .submit(field)
        .expectExact(Notebook.Edit)
        .resolve(Notebook.Edit, { cells: [], document: "doc-2", version: 2 })
        .resolve(Notebook.Save, "doc-2");
    }),
  );
});
