/** Work on its way, in a page that loads again before the host answered. */
import * as Notebook from "@mori/view/Notebook";
import * as TabStorage from "@mori/view/TabStorage";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { ToastProvider } from "effect/ui/kit";
import { Story } from "effect/ui/testing";
import { failure, notice } from "../src/components/Notice.ts";
import { none } from "../src/views/notebook/Draft.ts";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import * as Sent from "../src/views/notebook/Sent.ts";
import { storage } from "./browser.ts";
import { forecast } from "./notebooks.ts";
import { ask, kept, working } from "./scenes.ts";

const { AskedRun, ChangedValue, SentCode, StoppedRuntime } = Sent.SentMessage;
const target = { host: "py", notebook: "n1" };
const [growth] = forecast(["current", "current", "current"]).cells;
if (growth === undefined) {
  throw new Error("Expected a cell");
}
const whole = (code: string): Sent.Whole => ({
  code,
  name: growth.name,
  config: growth.config,
});
const code = SentCode({
  target,
  cell: "growth",
  label: "growth",
  whole: whole("growth = 0.12"),
  base: { name: "etag-1", version: 1 },
  save: true,
});
const value = (next: number) =>
  ChangedValue({
    target,
    place: { _tag: "Parameter", cell: "growth", name: "growth" },
    label: "growth",
    value: next,
    whole: whole(`growth = ${next}`),
    seen: { name: "etag-1", version: 1 },
    run: true,
    save: true,
  });
const accepted = (version: number): Notebook.Accepted => ({
  cells: [{ id: "growth", etag: `etag-${version}`, version }],
  document: `doc-${version}`,
  version,
});
const refusal = (operation: string) =>
  new Notebook.OperationFailed({
    operation,
    status: 412,
    title: "Precondition failed",
    detail: null,
    cell: "growth",
    current: "etag-9",
    decisions: [],
  });

type Page = Effect.Success<typeof working>;
/** The host takes the code that is out as the document's `version`. */
const take = (page: Page, version: number) =>
  kept(
    page
      .resolve(Notebook.Write, accepted(version))
      .sent(
        Drafts.Drafts,
        Drafts.DraftsMessage.DroppedDrafts({ target, cells: ["growth"] }),
      ),
  );
const readKey = Schema.decodeUnknownSync(Schema.Struct({ key: Schema.String }));
/** The requests that are out, by their command and key. */
const out = (page: Page) =>
  page.pending.map(({ command }) => [
    command.name.slice("@mori/view/Notebook/".length),
    readKey(command.args).key,
  ]);
const settled = (settle: Partial<Notebook.Settled> = {}): Notebook.Settled => ({
  run: null,
  save: null,
  ...settle,
});

/** The page after `page`, which the tab loads `later`. */
const reload = Effect.fnUntraced(function* (page: Page, later: Duration.Input = 0) {
  yield* Sent.KeepWork.make({
    work: { entries: page.model.entries, following: page.model.following },
  }).effect.pipe(Effect.provide(Sent.KeepWork.layer));
  yield* TestClock.adjust(later);
  const found = yield* Sent.stored;
  const next = yield* Story.make(Sent.Sent, { stored: () => found });
  return next.shared(Drafts.Drafts, { ...none, offers: [] });
});
const inTab = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => Effect.provideService(test, TabStorage.TabStorage, storage()));
/** The clock of a test starts now, as the keys of its requests do. */
const now = TestClock.setTime(Date.now());

describe("a page that loads again", () => {
  it.effect("sends code again under its key, and locks its cell meanwhile", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const before = ask(yield* working, code);
        const after = yield* reload(before);
        assert.deepStrictEqual(out(after), out(before));
        assert.isTrue(Sent.isSending(after.model, target, "growth"));
        assert.deepStrictEqual(Sent.submissionOf(after.model, target, growth), {
          _tag: "Sending",
          code: "growth = 0.12",
          typed: true,
        });

        take(after, 2).expectExact(Notebook.Settle);
        // The run goes on under its key as well.
        const third = yield* reload(after);
        assert.deepStrictEqual(out(third), out(after));
        assert.isTrue(Sent.isSending(third.model, target, "growth"));
        for (const page of [after, third]) {
          kept(page.resolve(Notebook.Settle, settled()));
          assert.isFalse(Sent.isSending(page.model, target, "growth"));
        }
        take(before, 2).resolve(Notebook.Settle, settled());
        kept(before);
      }),
    ),
  );

  it.effect("sends the last of several values after the one that was out", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const before = ask(ask(ask(yield* working, value(1)), value(2)), value(3));
        const after = yield* reload(before);
        assert.deepStrictEqual(out(after), out(before));
        kept(after.resolve(Notebook.Write, accepted(2))).expectExact(Notebook.Write);
        const { cell, base } = Schema.decodeUnknownSync(
          Schema.Struct({
            cell: Schema.Struct({ code: Schema.String }),
            base: Schema.String,
          }),
        )(after.pending[0]?.command.args);
        assert.deepStrictEqual([cell.code, base], ["growth = 3", "etag-2"]);
        kept(after.resolve(Notebook.Write, accepted(3)));
        kept(after.resolve(Notebook.Settle, settled()));

        kept(before.resolve(Notebook.Write, accepted(2)));
        kept(before.resolve(Notebook.Write, accepted(3)));
        kept(before.resolve(Notebook.Settle, settled()));
      }),
    ),
  );

  it.effect("tells how the work of the page before it ended", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const error = refusal("notebook.edit");
        for (const message of [code, value(1)]) {
          const taken =
            message === code
              ? take
              : (page: Page, version: number) =>
                  kept(page.resolve(Notebook.Write, accepted(version)));
          const before = ask(yield* working, message);
          const after = yield* reload(before);
          after.fail(Notebook.Write, error).sent(ToastProvider, notice(failure(error)));
          kept(after);
          taken(before, 2);
          kept(before.resolve(Notebook.Settle, settled()));
        }

        const run = AskedRun({
          target,
          label: "growth",
          cells: [{ id: "growth", etag: "etag-1" }],
        });
        const before = ask(yield* working, run);
        const after = yield* reload(before);
        const refused = refusal("runtime.run");
        after
          .resolve(Notebook.Settle, settled({ run: refused }))
          .sent(ToastProvider, notice(failure(refused)));
        kept(after);
        kept(before.resolve(Notebook.Settle, settled()));
      }),
    ),
  );

  it.effect("drops a run the host may have forgotten, and says so", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const before = ask(yield* working, code);
        take(before, 2);
        const { late, work } = yield* Effect.flatMap(
          reload(before, "3 minutes"),
          (page) => {
            page.resolve(Sent.Greet, undefined);
            assert.deepStrictEqual(page.current.sent.length, 1);
            page.sent(ToastProvider, Sent.tooLate(["growth"]));
            return Sent.stored;
          },
        );
        assert.deepStrictEqual([late, work.following], [["growth"], []]);
        kept(before.resolve(Notebook.Settle, settled()));
      }),
    ),
  );

  it.effect("leaves code that waited too long to its draft", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const before = ask(yield* working, code);
        const after = yield* reload(before, "4 minutes");
        after.expectNone();
        assert.isFalse(Sent.isSending(after.model, target, "growth"));
        take(before, 2);
        kept(before.resolve(Notebook.Settle, settled()));
      }),
    ),
  );

  it.effect("runs nothing once someone stopped the runtime, and still saves", () =>
    inTab(
      Effect.gen(function* () {
        yield* now;
        const before = ask(yield* working, code);
        take(before, 2);
        ask(before, StoppedRuntime({ target }));
        const after = yield* reload(before);
        const { cells, document } = Schema.decodeUnknownSync(
          Schema.Struct({
            cells: Schema.Array(Schema.Json),
            document: Schema.NullOr(Schema.String),
          }),
        )(after.pending[0]?.command.args);
        assert.deepStrictEqual([cells, document], [[], "doc-2"]);
        kept(after.resolve(Notebook.Settle, settled()));
        kept(before.resolve(Notebook.Settle, settled()));
      }),
    ),
  );
});
