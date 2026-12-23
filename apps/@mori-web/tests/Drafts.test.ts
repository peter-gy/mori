/** Which cell a draft belongs to after its notebook's host started again. */
import { Story } from "effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Drafts from "../src/views/notebook/Drafts.ts";

const { KeptDraft, PlacedNotebook, ReopenedNotebook } = Drafts.DraftsMessage;
const before = { host: "h1", notebook: "n1" };
const after = { host: "h2", notebook: "n9" };
const source = "v1.host.path.file";
const draft = (name: string, base: string): Drafts.Draft => ({
  code: `typed over ${base}`,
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
    story
      .send(PlacedNotebook({ target: before, source }))
      .send(KeptDraft({ target: before, cell: id, draft: typed }))
      .send(PlacedNotebook({ target: after, source }));
    // Until the cells arrive, nobody knows which one an id names.
    assert.strictEqual(Drafts.of(story.model, after).size, 0);
    assert.strictEqual(Drafts.at(story.model, { source }).size, 1);

    story.send(ReopenedNotebook({ target: after, cells }));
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

describe("a notebook that gets a file", () => {
  it.effect("keeps the drafts typed before it had one", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(Drafts.Drafts, {});
      story
        .send(KeptDraft({ target: before, cell: "a", draft: draft("a", "e1") }))
        .send(PlacedNotebook({ target: before, source }));

      assert.deepStrictEqual([...Drafts.of(story.model, before).keys()], ["a"]);
      assert.deepStrictEqual([...Drafts.at(story.model, { source }).keys()], ["a"]);
    }),
  );
});
