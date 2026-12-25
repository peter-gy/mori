/** What tabs of one browser keep of their drafts, and hand on once they close. */
import * as TabStorage from "@mori/view/TabStorage";
import { assert, it } from "@effect/vitest";
import { Effect, Exit, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import { DraftTabs, Locks, stored } from "../src/views/notebook/DraftTabs.ts";
import { SharedStorage } from "../src/components/SharedStorage.ts";
import { lockManager, storage } from "./browser.ts";
import type { Stored } from "../src/views/notebook/Draft.ts";

const place = "v1.host.path.file";

/** Drafts of `code` in one cell of the notebook `at` a place. */
const typed = (code: string, at = place): Stored => ({
  sources: new Map(),
  notebooks: new Map([
    [
      at,
      new Map([
        [
          "constructor",
          {
            code,
            from: "before",
            base: "e1",
            conflict: false,
            was: { code: "before", name: "growth" },
            label: "growth",
            after: null,
            typedIn: "[]",
          },
        ],
      ]),
    ],
  ]),
});

const settled = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** A browser with tabs that open, load again and close. */
const browser = (
  options: { readonly locks?: boolean; readonly limit?: number } = {},
) => {
  const shared = storage(options.limit);
  const locks = options.locks === false ? undefined : lockManager();
  const load = Effect.fnUntraced(function* (tab: Storage) {
    const scope = yield* Scope.make();
    const page = Layer.mergeAll(
      Layer.succeed(TabStorage.TabStorage, tab),
      Layer.succeed(SharedStorage, shared),
      Layer.succeed(Locks, locks),
    );
    const context = yield* Layer.buildWithScope(
      DraftTabs.layer.pipe(Layer.provideMerge(page)),
      scope,
    );
    const { keep, take, settle } = yield* DraftTabs.pipe(Effect.provide(context));
    // The page has its id once it answers.
    yield* take([]);
    const offeredAt = (at: string) =>
      Effect.map(take([at]), (offers) => offers.map(({ draft }) => draft.code));
    return {
      tab,
      keep,
      settle,
      kept: stored.pipe(Effect.provide(context)),
      offeredAt,
      offered: offeredAt(place),
      ids: Effect.map(take([place]), (offers) => offers.map(({ id }) => id)),
      // A browser frees the lock of a closed tab a moment later.
      close: Effect.andThen(Scope.close(scope, Exit.void), settled),
    };
  });
  return { shared, load };
};

it.live("a reload brings the tab's own drafts back and offers nothing", () =>
  Effect.gen(function* () {
    const { load } = browser();
    const first = yield* load(storage());
    assert.isTrue(yield* first.keep(typed("mine")));
    yield* first.close;
    const again = yield* load(first.tab);
    assert.deepStrictEqual(yield* again.kept, typed("mine"));
    assert.deepStrictEqual(yield* again.offered, []);
  }),
);

it.live(
  "an open tab keeps its drafts to itself, and a closed one hands them on once",
  () =>
    Effect.gen(function* () {
      const { shared, load } = browser();
      const [first, second, third] = [
        yield* load(storage()),
        yield* load(storage()),
        yield* load(storage()),
      ];
      yield* first.keep(typed("mine"));
      assert.deepStrictEqual(yield* second.offered, []);

      yield* first.close;
      const offers = yield* Effect.all([second.offered, third.offered], {
        concurrency: "unbounded",
      });
      assert.deepStrictEqual(offers.flat(), ["mine"]);

      // Closed without an answer, the tab that offered them hands them on as well.
      yield* second.close;
      yield* third.close;
      const fourth = yield* load(storage());
      assert.deepStrictEqual(yield* fourth.offered, ["mine"]);
      yield* fourth.settle(yield* fourth.ids);
      yield* fourth.close;
      assert.deepStrictEqual(yield* (yield* load(storage())).offered, []);
      assert.strictEqual(shared.length, 0);
    }),
);

it.live("a crash while a page takes drafts over leaves one offer of them", () =>
  Effect.gen(function* () {
    const { shared, load } = browser();
    const first = yield* load(storage());
    yield* first.keep(typed("mine"));
    yield* first.close;
    const left = shared.key(0) ?? "";
    const record = shared.getItem(left) ?? "";
    const second = yield* load(storage());
    assert.deepStrictEqual(yield* second.offered, ["mine"]);
    yield* second.close;
    // The page had written its own record and went before it emptied the other one.
    shared.setItem(left, record);
    const third = yield* load(storage());
    assert.deepStrictEqual(yield* third.offered, ["mine"]);
  }),
);

it.live("a page that opens two documents at once finds the drafts of both", () =>
  Effect.gen(function* () {
    const { load } = browser();
    const first = yield* load(storage());
    yield* first.keep({
      ...typed("mine"),
      notebooks: new Map([
        ...typed("mine").notebooks,
        ...typed("too", "v1.b").notebooks,
      ]),
    });
    yield* first.close;
    const second = yield* load(storage());
    assert.deepStrictEqual(
      yield* Effect.all([second.offered, second.offeredAt("v1.b")], {
        concurrency: "unbounded",
      }),
      [["mine"], ["too"]],
    );
  }),
);

it.live(
  "a duplicated tab gets an id of its own",
  () =>
    Effect.gen(function* () {
      const { load } = browser();
      const first = yield* load(storage());
      yield* first.keep(typed("mine"));
      const copy = storage();
      for (let index = 0; index < first.tab.length; index++) {
        const key = first.tab.key(index) ?? "";
        copy.setItem(key, first.tab.getItem(key) ?? "");
      }
      const second = yield* load(copy);
      yield* second.keep(typed("theirs"));
      assert.deepStrictEqual(yield* first.kept, typed("mine"));

      yield* first.close;
      assert.deepStrictEqual(yield* second.offered, ["mine"]);
    }),
  10_000,
);

it.effect("drafts nobody asked for in thirty days are dropped", () =>
  Effect.gen(function* () {
    const { shared, load } = browser();
    const first = yield* load(storage());
    yield* first.keep(typed("mine"));
    yield* first.close;
    yield* TestClock.adjust("31 days");
    const second = yield* load(storage());
    assert.deepStrictEqual(yield* second.offered, []);
    assert.strictEqual(shared.length, 0);
  }),
);

it.live("a browser that cannot keep them past the tab says so", () =>
  Effect.gen(function* () {
    for (const options of [{ locks: false }, { limit: 10 }]) {
      const tab = yield* browser(options).load(storage());
      assert.isFalse(yield* tab.keep(typed("mine")));
    }
  }),
);
