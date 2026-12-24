/** Which cell a draft belongs to after its notebook opens under new ids, and where it is stored. */
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Drafts from "../src/views/notebook/Drafts.ts";
import { KeptDrafts } from "../src/views/notebook/KeptDrafts.ts";
import { deliver, drafting } from "./scenes.ts";

const { DiscardedOffer, KeptDraft, PlacedNotebook, ReopenedNotebook, RestoredOffer } =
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
  cells: ReadonlyArray<typeof Drafts.Seen.Type>,
) =>
  Effect.gen(function* () {
    const story = yield* drafting;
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
        { id: "growth", name: "growth", etag: "e1", code: null },
        { id: "copy", name: "_", etag: "e1", code: null },
      ]);
      assert.deepStrictEqual(found, [{ cell: "growth", code: "typed over e1" }]);
    }),
  );

  it.effect("follows a cell without a name to its new id", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("_", "e2"), "cell-2", [
        { id: "cell-2", name: "_", etag: "other", code: null },
        { id: "cell-3", name: "_", etag: "e2", code: null },
      ]);
      assert.deepStrictEqual(found, [{ cell: "cell-3", code: "typed over e2" }]);
    }),
  );

  it.effect("stays with a named cell whose file changed", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("growth", "e1"), "growth", [
        { id: "growth", name: "growth", etag: "changed", code: null },
      ]);
      assert.deepStrictEqual(found, [{ cell: "growth", code: "typed over e1" }]);
    }),
  );

  it.effect("never lands on another cell that took its id", () =>
    Effect.gen(function* () {
      const found = yield* reopen(draft("_", "gone"), "cell-2", [
        { id: "cell-2", name: "_", etag: "other", code: null },
      ]);
      assert.strictEqual(found.length, 1);
      assert.notStrictEqual(found[0]?.cell, "cell-2");
    }),
  );
});

describe("a draft typed before the restarted notebook's cells arrived", () => {
  it.effect("keeps the earlier draft that waits under its cell's id", () =>
    Effect.gen(function* () {
      const story = yield* drafting;
      const later = { ...draft("_", "e5"), code: "typed later" };
      for (const message of [
        PlacedNotebook({ target: before, source }),
        KeptDraft({ target: before, cell: "cell-2", draft: draft("_", "e2") }),
        PlacedNotebook({ target: after, source }),
        KeptDraft({ target: after, cell: "cell-2", draft: later }),
        ReopenedNotebook({
          target: after,
          cells: [
            { id: "cell-2", name: "_", etag: "e5", code: null },
            { id: "cell-3", name: "_", etag: "e2", code: null },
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

describe("a browser that would lose the drafts", () => {
  it.effect("is noticed while there is code to lose", () =>
    Effect.gen(function* () {
      const typing = yield* drafting;
      const keep = (code: string) =>
        typing.send(
          KeptDraft({
            target: before,
            cell: "a",
            draft: { ...draft("a", "e1"), code },
          }),
        );
      keep("one").resolve(Drafts.StoreDrafts, false);
      assert.isFalse(typing.model.stored);
      keep("two").resolve(Drafts.StoreDrafts, true);
      assert.isTrue(typing.model.stored);
    }),
  );
});

/** What a closed tab typed over `base` into the cell called `name`. */
const offer = (name: string, base: string, typedIn = before) => ({
  id: `offer-${name}`,
  place: source,
  cell: name,
  draft: {
    ...draft(name, base),
    typedIn: JSON.stringify([typedIn.host, typedIn.notebook]),
  },
});

describe("the drafts of a closed tab", () => {
  const cells = [
    { id: "a", name: "a", etag: "e1", code: "before" },
    { id: "b", name: "b", etag: "e9", code: "typed over e2" },
  ];
  /** An open notebook where closed tabs `left` drafts. */
  const opened = Effect.fnUntraced(function* (
    left: ReadonlyArray<ReturnType<typeof offer>>,
  ) {
    const story = yield* drafting;
    deliver(story, PlacedNotebook({ target: after, source }));
    return deliver(story, ReopenedNotebook({ target: after, cells }), left);
  });

  it.effect("are offered, apart from code the document has by now", () =>
    Effect.gen(function* () {
      const story = yield* opened([offer("a", "e1"), offer("b", "e2")]);
      assert.deepStrictEqual(
        Drafts.offersAt(story.model, after).map(({ cell }) => cell),
        ["a"],
      );
      assert.strictEqual(Drafts.of(story.model, after).size, 0);
    }),
  );

  it.effect("go back into their cell, whatever its host calls it now", () =>
    Effect.gen(function* () {
      const story = yield* opened([offer("a", "e1")]);
      deliver(story, RestoredOffer({ target: after, offer: "offer-a", cells }));
      assert.strictEqual(Drafts.of(story.model, after).get("a")?.code, "typed over e1");
      assert.deepStrictEqual(story.model.offers, []);
    }),
  );

  it.effect("never replace code typed in this tab", () =>
    Effect.gen(function* () {
      const story = yield* opened([offer("a", "e1")]);
      const mine = { ...draft("a", "e1"), code: "typed here" };
      deliver(story, KeptDraft({ target: after, cell: "a", draft: mine }));
      deliver(story, RestoredOffer({ target: after, offer: "offer-a", cells }));
      assert.strictEqual(Drafts.of(story.model, after).get("a")?.code, "typed here");
      assert.strictEqual(story.model.offers.length, 1);
      deliver(story, DiscardedOffer({ offer: "offer-a" }));
      assert.strictEqual(story.model.offers.length, 0);
    }),
  );
});

it.effect("a closed tab's code is not offered once a cell holds it", () =>
  Effect.gen(function* () {
    const place = JSON.stringify([after.host, after.notebook]);
    const page = (code: string) => ({
      address: after,
      open: { target: after, cells: [{ id: "a", name: "a", etag: "e1", code }] },
    });
    const scene = yield* HtmlScene.make(KeptDrafts, page("before"));
    const offered = HtmlLocator.role("article", { name: "a" });
    scene
      .shared(Drafts.Drafts, {
        notebooks: new Map(),
        sources: new Map(),
        offers: [{ ...offer("a", "e1", after), place }],
      })
      .expect(offered)
      .toExist()
      // What the tab sent as it closed got to the document after all.
      .props(page("typed over e1"))
      .expect(offered)
      .toBeAbsent();
  }),
);

describe("a notebook that gets a file", () => {
  it.effect("keeps the drafts typed before it had one", () =>
    Effect.gen(function* () {
      const story = yield* drafting;
      deliver(story, KeptDraft({ target: before, cell: "a", draft: draft("a", "e1") }));
      deliver(story, PlacedNotebook({ target: before, source }));

      assert.deepStrictEqual([...Drafts.of(story.model, before).keys()], ["a"]);
      assert.deepStrictEqual([...Drafts.at(story.model, { source }).keys()], ["a"]);
    }),
  );
});
