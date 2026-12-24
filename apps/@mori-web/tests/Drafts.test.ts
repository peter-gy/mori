/** Which cell a draft belongs to after its notebook opens under new ids, and where it is stored. */
import { Story } from "effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import { deliver } from "./scenes.ts";

const { DroppedDrafts, KeptDraft, PlacedNotebook, ReopenedNotebook } =
  Drafts.DraftsMessage;
const before = { host: "h1", notebook: "n1" };
const after = { host: "h2", notebook: "n9" };
const source = "v1.host.path.file";
const draft = (name: string, base: string): Drafts.Draft => ({
  code: `typed over ${base}`,
  from: "before",
  base,
  conflict: false,
  was: { code: "before", name },
  label: name,
  after: null,
});

/** The drafts of the restarted notebook with `cells`, given one draft typed before. */
const reopen = (
  typed: Drafts.Draft,
  id: string,
  cells: ReadonlyArray<{ id: string; name: string; etag: string }>,
) =>
  Effect.gen(function* () {
    const story = yield* Story.make(Drafts.Drafts, {});
    deliver(story, PlacedNotebook({ target: before, source }));
    deliver(story, KeptDraft({ target: before, cell: id, draft: typed }));
    deliver(story, PlacedNotebook({ target: after, source }));
    // Until the cells arrive, nobody knows which one an id names.
    assert.strictEqual(Drafts.of(story.model, after).size, 0);
    assert.strictEqual(Drafts.at(story.model, { source }).size, 1);

    deliver(story, ReopenedNotebook({ target: after, cells }));
    return [...Drafts.of(story.model, after)].map(([cell, { code }]) => ({
      cell,
      code,
    }));
  });

describe("a draft whose host restarted", () => {
  it.effect("stays with its cell", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("growth", "e1"), "growth", [
        { id: "growth", name: "growth", etag: "e1" },
        { id: "copy", name: "_", etag: "e1" },
      ]);
      assert.deepStrictEqual(found, [{ cell: "growth", code: "typed over e1" }]);
    }),
  );

  it.effect("follows a cell without a name to its new id", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("_", "e2"), "cell-2", [
        { id: "cell-2", name: "_", etag: "other" },
        { id: "cell-3", name: "_", etag: "e2" },
      ]);
      assert.deepStrictEqual(found, [{ cell: "cell-3", code: "typed over e2" }]);
    }),
  );

  it.effect("stays with a named cell whose file changed", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("growth", "e1"), "growth", [
        { id: "growth", name: "growth", etag: "changed" },
      ]);
      assert.deepStrictEqual(found, [{ cell: "growth", code: "typed over e1" }]);
    }),
  );

  it.effect("never lands on another cell that took its id", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("_", "gone"), "cell-2", [
        { id: "cell-2", name: "_", etag: "other" },
      ]);
      assert.strictEqual(found.length, 1);
      assert.notStrictEqual(found[0]?.cell, "cell-2");
    }),
  );
});

describe("a draft typed before the restarted notebook's cells arrived", () => {
  it.effect("keeps the earlier draft that waits under its cell's id", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Drafts.Drafts, {});
      const later = { ...draft("_", "e5"), code: "typed later" };
      for (const message of [
        PlacedNotebook({ target: before, source }),
        KeptDraft({ target: before, cell: "cell-2", draft: draft("_", "e2") }),
        PlacedNotebook({ target: after, source }),
        KeptDraft({ target: after, cell: "cell-2", draft: later }),
        ReopenedNotebook({
          target: after,
          cells: [
            { id: "cell-2", name: "_", etag: "e5" },
            { id: "cell-3", name: "_", etag: "e2" },
          ],
        }),
      ]) {
        deliver(story, message);
      }
      const found = Drafts.of(story.model, after);
      assert.strictEqual(found.get("cell-2")?.code, "typed later");
      assert.strictEqual(found.get("cell-3")?.code, "typed over e2");
    }),
  );
});

const story = (initial?: Drafts.Shared) => Story.make(Drafts.Drafts, { initial });

/** Stores `drafts` as the app does, and answers whether `storage` took them. */
const store = (
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined,
  drafts: Drafts.Shared,
) =>
  Drafts.StoreDrafts.make({ drafts }).effect.pipe(
    Effect.provide(Drafts.StoreDrafts.layer),
    Effect.provideService(Drafts.TabStorage, storage),
  );

describe("the tab's storage", () => {
  it.effect("gives a new page the drafts, their places and their cells", () =>
    Effect.gen(function* () {
      const kept = new Map<string, string>();
      const storage = {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value),
        removeItem: (key: string) => void kept.delete(key),
      };
      const first = yield* story();
      deliver(first, PlacedNotebook({ target: before, source }));
      deliver(
        first,
        KeptDraft({ target: before, cell: "constructor", draft: draft("a", "e1") }),
      );
      assert.isTrue(yield* store(storage, first.model));

      const read = Drafts.stored.pipe(
        Effect.provideService(Drafts.TabStorage, storage),
      );
      const second = yield* story(yield* read);
      assert.deepStrictEqual(
        [...Drafts.of(second.model, before)],
        [...Drafts.of(first.model, before)],
      );

      deliver(second, DroppedDrafts({ target: before, cells: ["constructor"] }));
      yield* store(storage, second.model);
      assert.strictEqual(kept.size, 0);
      assert.strictEqual((yield* read).notebooks.size, 0);
    }),
  );

  it.effect("that takes nothing is noticed while there is code to lose", () =>
    Effect.gen(function* () {
      const typing = yield* story();
      const keep = (code: string) =>
        typing.send(
          KeptDraft({
            target: before,
            cell: "a",
            draft: { ...draft("a", "e1"), code },
          }),
        );
      const full = {
        getItem: () => null,
        removeItem: () => {},
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      };
      keep("one");
      for (const storage of [full, undefined]) {
        assert.isFalse(yield* store(storage, typing.model));
      }
      typing.resolve(Drafts.StoreDrafts, false);
      assert.isFalse(typing.model.stored);
      keep("two").resolve(Drafts.StoreDrafts, true);
      assert.isTrue(typing.model.stored);
    }),
  );
});

describe("a notebook that gets a file", () => {
  it.effect("keeps the drafts typed before it had one", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Drafts.Drafts, {});
      deliver(story, KeptDraft({ target: before, cell: "a", draft: draft("a", "e1") }));
      deliver(story, PlacedNotebook({ target: before, source }));

      assert.deepStrictEqual([...Drafts.of(story.model, before).keys()], ["a"]);
      assert.deepStrictEqual([...Drafts.at(story.model, { source }).keys()], ["a"]);
    }),
  );
});
