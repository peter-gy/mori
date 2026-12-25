import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Schema } from "effect";
import { Nudge, NudgeEvents } from "../src/components/Nudge.ts";
import { SourceParameter } from "../src/views/inputs/SourceParameter.ts";
import { forecast } from "./notebooks.ts";
import { pass, working } from "./scenes.ts";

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
type Props = ReturnType<typeof props>;

/** The parameter in `code`, in a cell at `version` whose etag names its content. */
const at = (code: string, version: number): Props => {
  const input = props(code);
  return { ...input, cell: { ...input.cell, etag: `etag-${code}`, version } };
};
const year = (value: number, version: number) => at(`%%sql\nyear = ${value}`, version);

const readWrite = Schema.decodeUnknownSync(
  Schema.Struct({ cell: Schema.Struct({ code: Schema.String }), base: Schema.String }),
);
const readSettle = Schema.decodeUnknownSync(
  Schema.Struct({
    cells: Schema.Array(Schema.Struct({ id: Schema.String, etag: Schema.String })),
    document: Schema.NullOr(Schema.String),
  }),
);

/** The host's refusal of an edit whose cell has the etag `current` by now. */
const conflict = (current: string, operation = "notebook.edit") =>
  new Notebook.OperationFailed({
    operation,
    status: 412,
    title: "Precondition failed",
    detail: null,
    cell: "growth",
    current,
    decisions: [],
  });

/** A control and what the app sends for it. */
const control = Effect.fnUntraced(function* (initial: Props) {
  const work = yield* working;
  const scene = yield* HtmlScene.make(SourceParameter, initial);
  const go = () => pass(scene, work);
  const named = (name: string) =>
    work.pending.flatMap(({ command }) =>
      command.name === name ? [command.args] : [],
    );
  return {
    s: go(),
    go,
    work,
    /** The code that is out, and the etag it replaces, for each write. */
    writes: () =>
      named("@mori/view/Notebook/Write").map((args) => {
        const { cell, base } = readWrite(args);
        return [cell.code, base];
      }),
    /** What is to run and to be saved. */
    follows: () => named("@mori/view/Notebook/Settle").map((args) => readSettle(args)),
    /** The host takes the write that is out as the document's `version`. */
    take: (version: number, etag = `etag-${version}`) => {
      work.resolve(Notebook.Write, {
        cells: [{ id: "growth", etag, version }],
        document: `doc-${version}`,
        version,
      });
      return go();
    },
    refuse: (current: string) => {
      work.fail(Notebook.Write, conflict(current));
      return go();
    },
    settle: (settled: Partial<Notebook.Settled> = {}) => {
      work.resolve(Notebook.Settle, { run: null, save: null, ...settled });
      return go();
    },
  };
});
const following = (version: number) => ({
  cells: [{ id: "growth", etag: `etag-${version}` }],
  document: `doc-${version}`,
});

const on = (value: string, version: number) => at(`%%sql\nenabled = ${value}`, version);
/** The two controls of a cell at `version` whose code sets `rate` and then `months`. */
const pair = (rate: number, version: number) => {
  const code = `rate = ${rate}\nmonths = 5`;
  const months = at(code, version);
  const { parameter } = at(`rate = ${rate}`, version);
  const cell = { ...months.cell, parameters: [parameter, months.parameter] };
  return { months: { ...months, cell }, rate: { ...months, cell, parameter } };
};

describe("SourceParameter", () => {
  it.effect("runs and saves the accepted source revision", () =>
    Effect.gen(function* () {
      const input = props("%%sql\ngrowth = 0.08");
      const { s, go, writes, follows, take, settle, work } = yield* control(input);

      s.childEmit(Nudge, "up", NudgeEvents.Pressed());
      go();
      assert.deepStrictEqual(writes(), [["%%sql\ngrowth = 0.088", input.cell.etag]]);
      take(2);
      assert.deepStrictEqual(follows(), [following(2)]);
      settle();
      work.expectNone();
    }),
  );

  it.effect("keeps the text draft's source etag through a peer edit", () =>
    Effect.gen(function* () {
      const input = at('%%sql\nregion = "EMEA"', 1);
      const peer = at('%%sql\nregion = "EU"', 2);
      const { s, go, writes, refuse } = yield* control(input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "O'Brien").props(peer).submit(field);
      go();
      // The draft started from the input's etag, so the peer's edit is a conflict.
      assert.deepStrictEqual(
        writes().map(([, base]) => base),
        [input.cell.etag],
      );
      refuse(peer.cell.etag)
        .expect(field)
        .toHaveValue("O'Brien")
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "Someone else changed this cell. Apply again to replace their value, or press Escape to see it.",
        )
        .submit(field);
      go();
      assert.deepStrictEqual(
        writes().map(([, base]) => base),
        [peer.cell.etag],
      );
      refuse(peer.cell.etag).keydown(field, "Escape");
      go()
        .expect(field)
        .toHaveValue("EU")
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent();
    }),
  );

  it.effect("keeps typed text sendable while only the rest of the cell changes", () =>
    Effect.gen(function* () {
      const input = at('%%sql\nregion = "EMEA"', 1);
      const { s, go, writes, refuse } = yield* control(input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "US")
        .props({ ...input, cell: { ...input.cell, etag: "etag-hidden", version: 2 } })
        .submit(field);
      go();
      assert.deepStrictEqual(
        writes().map(([, base]) => base),
        ["etag-hidden"],
      );
      refuse("etag-3");
    }),
  );

  it.effect("runs and saves only the last of several quick changes", () =>
    Effect.gen(function* () {
      const { s, go, writes, follows, take, settle, work } = yield* control(
        year(2020, 1),
      );
      const press = () => {
        s.childEmit(Nudge, "up", NudgeEvents.Pressed());
        go();
      };

      press();
      press();
      press();
      assert.deepStrictEqual(writes(), [
        ["%%sql\nyear = 2021", "etag-%%sql\nyear = 2020"],
      ]);
      // The stream is behind, and the next change needs nothing from it.
      take(2);
      assert.deepStrictEqual(writes(), [["%%sql\nyear = 2023", "etag-2"]]);
      assert.deepStrictEqual(follows(), []);
      take(3);
      assert.deepStrictEqual(follows(), [following(3)]);

      // The person moves on while the runtime starts, so the run finds a later value.
      press();
      take(4);
      assert.deepStrictEqual(follows(), [following(3), following(4)]);
      settle({ run: conflict("etag-4", "runtime.run") });
      settle();
      work.expectNone();
    }),
  );

  it.effect("goes on after someone put the value back", () =>
    Effect.gen(function* () {
      const { s, go, writes, take, settle } = yield* control(year(2020, 1));

      s.childEmit(Nudge, "up", NudgeEvents.Pressed());
      go();
      take(2, year(2021, 2).cell.etag).props(year(2021, 2));
      settle();
      // An etag names content, so the first one is back.
      s.props(year(2020, 3)).childEmit(Nudge, "up", NudgeEvents.Pressed());
      go();
      assert.deepStrictEqual(writes(), [
        ["%%sql\nyear = 2021", "etag-%%sql\nyear = 2020"],
      ]);
      take(4);
      settle();
    }),
  );

  it.effect("shows the last value until the stream has it", () =>
    Effect.gen(function* () {
      const { s, go, take, settle } = yield* control(on("True", 1));
      const field = HtmlLocator.role("switch", { name: "enabled" });

      s.click(field);
      go().expect(field).toBeChecked(false).click(field);
      go().expect(field).toBeChecked();
      take(2)
        .expect(field)
        .toBeChecked()
        // The stream shows the first change while the second is on its way.
        .props(on("False", 2))
        .expect(field)
        .toBeChecked();
      take(3)
        .expect(field)
        .toBeChecked()
        // Someone else set it since, and their revision is newer.
        .props(on("False", 4))
        .expect(field)
        .toBeChecked(false);
      settle();
    }),
  );

  it.effect("waits for another control of its cell until the page shows it", () =>
    Effect.gen(function* () {
      const { s, work, take, settle, writes } = yield* control(pair(3, 1).rate);
      const other = yield* HtmlScene.make(SourceParameter, pair(3, 1).months);
      const press = () => {
        pass(other, work).childEmit(Nudge, "up", NudgeEvents.Pressed());
        pass(other, work);
      };

      s.childEmit(Nudge, "up", NudgeEvents.Pressed());
      pass(s, work);
      assert.strictEqual(writes().length, 1);
      take(2);
      press();
      assert.deepStrictEqual(writes(), []);
      other.props(pair(4, 2).months);
      press();
      assert.deepStrictEqual(
        writes().map(([code]) => code),
        ["rate = 4\nmonths = 6"],
      );
      take(3);
      settle();
      settle();
    }),
  );

  it.effect("previews a held step button and writes once it is let go", () =>
    Effect.gen(function* () {
      const { s, go, writes, take, settle, work } = yield* control(year(2020, 1));
      for (let step = 0; step < 5; step++) {
        s.childEmit(Nudge, "up", NudgeEvents.Held());
        go();
      }
      assert.deepStrictEqual(writes(), []);
      s.childEmit(Nudge, "up", NudgeEvents.Released());
      go();
      assert.deepStrictEqual(writes(), [
        ["%%sql\nyear = 2025", "etag-%%sql\nyear = 2020"],
      ]);
      take(2);
      settle();
      work.expectNone();
    }),
  );

  it.effect("changes a boolean even when run and save are unavailable", () =>
    Effect.gen(function* () {
      const input = {
        ...at("%%sql\nenabled = True", 1),
        run: false,
        save: false,
      };
      const { s, go, writes, take, work } = yield* control(input);

      s.click(HtmlLocator.role("switch", { name: "enabled" }));
      go();
      assert.deepStrictEqual(writes(), [["%%sql\nenabled = False", input.cell.etag]]);
      take(2);
      work.expectNone();
    }),
  );

  it.effect("saves an edit to a manual cell without running it", () =>
    Effect.gen(function* () {
      const input = props("%%hurl\nquantity = 3");
      const { s, go, follows, take, settle, work } = yield* control({
        ...input,
        cell: { ...input.cell, manual: true },
      });

      s.childEmit(Nudge, "up", NudgeEvents.Pressed());
      go();
      take(2);
      assert.deepStrictEqual(follows(), [{ cells: [], document: "doc-2" }]);
      settle();
      work.expectNone();
    }),
  );

  it.effect("keeps typed text and its field while the notebook catches up", () =>
    Effect.gen(function* () {
      const input = props("%%sql\nregion = 'EU'");
      const { s, go, writes, refuse } = yield* control(input);
      const field = HtmlLocator.role("textbox", { name: "region" });

      s.type(field, "US")
        .props({ ...input, ready: false })
        .expect(field)
        .toHaveValue("US")
        .expect(field)
        .toHaveAttributes({ disabled: false })
        .submit(field);
      go();
      assert.deepStrictEqual(writes(), []);
      s.props(input).submit(field);
      go();
      assert.deepStrictEqual(writes(), [["%%sql\nregion = 'US'", input.cell.etag]]);
      refuse("etag-2");
    }),
  );
});
