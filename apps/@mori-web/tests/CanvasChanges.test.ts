/** Canvas changes on their way to a notebook, whichever pane they were made in. */
import { Story } from "effect/ui/testing";
import * as Canvas from "@mori/protocol/Canvas";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as TabStorage from "@mori/view/TabStorage";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import * as CanvasChanges from "../src/views/canvas/CanvasChanges.ts";
import { storage } from "./browser.ts";
import { forecast } from "./notebooks.ts";

const { ChangedCanvas, SharedCanvas } = CanvasChanges.CanvasChangesMessage;
const target = { host: "python", notebook: "n1" };
const live = forecast(["current", "current", "current"]);

/** A notebook that keeps its canvas, at the document's `version`. */
const notebook = (
  version: number,
  arrangement: Canvas.Arrangement = "down",
): Snapshot.Snapshot => ({
  ...live,
  operations: ["mori.notebook.configure"],
  canvas: { ...Canvas.empty, arrangement },
  // The etag names the content, so an earlier canvas brings its etag back.
  appConfigEtag: `config-${arrangement}`,
  document: live.document && { ...live.document, version },
});
const arranged = (arrangement: Canvas.Arrangement, shared = true) =>
  ChangedCanvas({ target, patch: { arrangement }, shared });
const taken = (arrangement: Canvas.Arrangement, version: number) => ({
  etag: `config-${arrangement}`,
  version,
});
const failed = (status: number) =>
  new Notebook.OperationFailed({
    operation: "mori.notebook.configure",
    status,
    title: "The write failed",
    detail: null,
    cell: null,
    current: null,
    decisions: [],
  });
const written = Schema.decodeUnknownSync(
  Schema.Struct({
    base: Schema.String,
    canvas: Schema.Struct({ arrangement: Schema.String }),
  }),
);
const keyed = Schema.decodeUnknownSync(Schema.Struct({ key: Schema.String }));

/**
 * A story of the app's canvas changes in a page that `found` some, in a
 * browser that `takes` what it is to keep.
 */
const start = Effect.fnUntraced(function* (
  found?: typeof CanvasChanges.Boards.Type,
  takes = true,
) {
  const story = yield* Story.make(
    CanvasChanges.CanvasChanges,
    found === undefined ? {} : { stored: () => found },
  );
  const keep = () => {
    while (
      story.pending.some(({ command }) => command.name === "web/canvas/KeepBoards")
    ) {
      story.resolve(CanvasChanges.KeepBoards, takes);
    }
    return story;
  };
  return {
    story,
    keep,
    send: (message: typeof CanvasChanges.CanvasChangesMessage.Type) => {
      story.send(message);
      return keep();
    },
    /** The write that is out. */
    out: () => {
      const { base, canvas } = written(story.pending[0]?.command.args);
      return [base, canvas.arrangement];
    },
    key: () => keyed(story.pending[0]?.command.args).key,
    /** The host takes the write that is out. */
    take: (arrangement: Canvas.Arrangement, version: number) => {
      story.resolve(Notebook.Configure, taken(arrangement, version));
      return keep();
    },
    fail: (status: number) => {
      story.fail(Notebook.Configure, failed(status));
      return keep();
    },
    /** The streams the app follows show the notebook. */
    show: (snapshot: Snapshot.Snapshot) => {
      story
        .loaded("layouts", target, { _tag: "InNotebook" })
        .loaded("notebooks", target, snapshot);
      return keep();
    },
    shown: () => CanvasChanges.of(story.model.boards, target).writes,
  };
});

describe("a canvas a notebook keeps", () => {
  it.effect("gets the changes one after another, with no pane to see to it", () =>
    Effect.gen(function* () {
      const { story, send, out, show, take } = yield* start();
      send(arranged("across"));
      show(notebook(1)).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-down", "across"]);
      story.keepPending(Notebook.Configure);
      send(arranged("document"));

      take("across", 2).expectNone();
      show(notebook(2, "across")).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-across", "document"]);
      take("document", 3);
      show(notebook(3, "document")).expectNone();
      assert.strictEqual(story.model.boards.size, 0);
    }),
  );

  it.effect("goes on after someone took a change back at once", () =>
    Effect.gen(function* () {
      const { story, send, out, show, take } = yield* start();
      send(arranged("across"));
      show(notebook(1));
      take("across", 2);
      // The page draws the change and its undo in one frame.
      show(notebook(3));
      assert.strictEqual(story.model.boards.size, 0);
      send(arranged("document"));
      show(notebook(3)).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-down", "document"]);
      take("document", 4);
    }),
  );

  it.effect("sends a write that met a newer canvas again on top of that one", () =>
    Effect.gen(function* () {
      const { send, out, show, take, fail } = yield* start();
      send(arranged("across"));
      show(notebook(1));
      fail(412).expectNone();
      show(notebook(2, "engines")).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-engines", "across"]);
      take("across", 3);
    }),
  );

  it.effect(
    "tries again after a write that got no answer, or needs a new session",
    () =>
      Effect.gen(function* () {
        const { story, keep, send, out, show, take, fail } = yield* start();
        const problem = () => CanvasChanges.of(story.model.boards, target).problem;
        send(arranged("across"));
        show(notebook(1));
        for (const status of [502, 401]) {
          fail(status).expectExact(CanvasChanges.WaitBeforeRetry);
          assert.include(problem(), "not saved yet");
          story.resolve(CanvasChanges.WaitBeforeRetry, undefined);
          keep().expectExact(Notebook.Configure);
          assert.deepStrictEqual(out(), ["config-down", "across"]);
        }
        take("across", 2);
        assert.isNull(problem());
      }),
  );

  it.effect("drops a write the host refuses and says why", () =>
    Effect.gen(function* () {
      const { story, send, show, fail } = yield* start();
      send(arranged("across"));
      show(notebook(1));
      fail(403).expectNone();
      const { writes, problem } = CanvasChanges.of(story.model.boards, target);
      assert.isNull(writes.pending);
      assert.strictEqual(problem, "The canvas was not saved: The write failed");
    }),
  );
});

describe("a page that loads again", () => {
  it.effect("sends the write that was out as it was, and then the later change", () =>
    Effect.gen(function* () {
      const before = yield* start();
      before.send(arranged("across"));
      before.show(notebook(1));
      const key = before.key();
      before.story.keepPending(Notebook.Configure);
      before.send(arranged("document"));

      const after = yield* start(before.story.model.boards);
      after.story.expectExact(Notebook.Configure);
      assert.deepStrictEqual(after.out(), ["config-down", "across"]);
      assert.strictEqual(after.key(), key);
      // The host took the write before the page went, and answers it as it did then.
      after.story.keepPending(Notebook.Configure);
      after.show(notebook(2, "across"));
      after.take("across", 2).expectExact(Notebook.Configure);
      assert.deepStrictEqual(after.out(), ["config-across", "document"]);
      assert.notStrictEqual(after.key(), key);
      after.take("document", 3);

      before.take("across", 2);
    }),
  );

  const kept = Effect.fnUntraced(function* (age: Duration.Input) {
    const before = yield* start();
    before.send(arranged("across"));
    before.show(notebook(1));
    yield* CanvasChanges.KeepBoards.make({
      boards: before.story.model.boards,
    }).effect.pipe(Effect.provide(CanvasChanges.KeepBoards.layer));
    before.take("across", 2);
    yield* TestClock.adjust(age);
    return [...(yield* CanvasChanges.stored).values()];
  });

  it.effect("sends a write its host has forgotten as a new one", () =>
    Effect.gen(function* () {
      const [early] = yield* kept("3 minutes");
      assert.isNotNull(early?.request);
      const [late] = yield* kept("5 minutes");
      assert.isNull(late?.request);
      assert.deepStrictEqual(late?.writes.pending, { arrangement: "across" });
    }).pipe(Effect.provideService(TabStorage.TabStorage, storage())),
  );

  it.effect("drops what waited an hour for its notebook", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* kept("61 minutes"), []);
    }).pipe(Effect.provideService(TabStorage.TabStorage, storage())),
  );
});

describe("a canvas nobody keeps", () => {
  it.effect("holds its changes until the document gets a layout file", () =>
    Effect.gen(function* () {
      const { story, keep, send } = yield* start();
      send(arranged("across", false)).expectNone();
      send(SharedCanvas({ target }));
      story
        .loaded("notebooks", target, { ...live, operations: [] })
        .loaded("layouts", target, {
          _tag: "File",
          layout: { canvas: Canvas.empty, etag: "e1", readOnly: null },
        });
      keep()
        .expectExact(Layout.Write)
        .resolve(Layout.Write, { etag: "e2", version: null });
      keep();
    }),
  );
});
