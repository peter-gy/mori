/** Canvas changes on their way to a notebook, whichever pane they were made in. */
import { Story } from "effect/ui/testing";
import * as Canvas from "@mori/protocol/Canvas";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as CanvasChanges from "../src/views/canvas/CanvasChanges.ts";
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

/** A story of the app's canvas changes, with the write that is out. */
const start = Effect.gen(function* () {
  const story = yield* Story.make(CanvasChanges.CanvasChanges, {});
  return {
    story,
    out: () => {
      const { base, canvas } = written(story.pending[0]?.command.args);
      return [base, canvas.arrangement];
    },
    /** The streams the app follows show the notebook. */
    show: (snapshot: Snapshot.Snapshot) =>
      story
        .loaded("layouts", target, { _tag: "InNotebook" })
        .loaded("notebooks", target, snapshot),
    shown: () => CanvasChanges.of(story.model.boards, target).writes,
  };
});

describe("a canvas a notebook keeps", () => {
  it.effect("gets the changes one after another, with no pane to see to it", () =>
    Effect.gen(function* () {
      const { story, out, show } = yield* start;
      story.send(arranged("across"));
      show(notebook(1)).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-down", "across"]);
      story.keepPending(Notebook.Configure).send(arranged("document"));

      story.resolve(Notebook.Configure, taken("across", 2)).expectNone();
      show(notebook(2, "across")).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-across", "document"]);
      story.resolve(Notebook.Configure, taken("document", 3));
      show(notebook(3, "document")).expectNone();
      assert.strictEqual(story.model.boards.size, 0);
    }),
  );

  it.effect("goes on after someone took a change back at once", () =>
    Effect.gen(function* () {
      const { story, out, show } = yield* start;
      story.send(arranged("across"));
      show(notebook(1)).resolve(Notebook.Configure, taken("across", 2));
      // The page draws the change and its undo in one frame.
      show(notebook(3));
      assert.strictEqual(story.model.boards.size, 0);
      story.send(arranged("document"));
      show(notebook(3)).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-down", "document"]);
      story.resolve(Notebook.Configure, taken("document", 4));
    }),
  );

  it.effect("sends a write that met a newer canvas again on top of that one", () =>
    Effect.gen(function* () {
      const { story, out, show } = yield* start;
      story.send(arranged("across"));
      show(notebook(1)).fail(Notebook.Configure, failed(412)).expectNone();
      show(notebook(2, "engines")).expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-engines", "across"]);
      story.resolve(Notebook.Configure, taken("across", 3));
    }),
  );

  it.effect("tries again after a write that got no answer", () =>
    Effect.gen(function* () {
      const { story, out, show } = yield* start;
      const problem = () => CanvasChanges.of(story.model.boards, target).problem;
      story.send(arranged("across"));
      show(notebook(1))
        .fail(Notebook.Configure, failed(502))
        .expectExact(CanvasChanges.WaitBeforeRetry);
      assert.include(problem(), "not saved yet");
      story
        .resolve(CanvasChanges.WaitBeforeRetry, undefined)
        .expectExact(Notebook.Configure);
      assert.deepStrictEqual(out(), ["config-down", "across"]);
      story.resolve(Notebook.Configure, taken("across", 2));
      assert.isNull(problem());
    }),
  );

  it.effect("drops a write the host refuses and says why", () =>
    Effect.gen(function* () {
      const { story, show } = yield* start;
      story.send(arranged("across"));
      show(notebook(1)).fail(Notebook.Configure, failed(403)).expectNone();
      const { writes, problem } = CanvasChanges.of(story.model.boards, target);
      assert.isNull(writes.pending);
      assert.strictEqual(problem, "The canvas was not saved: The write failed");
    }),
  );
});

describe("a canvas nobody keeps", () => {
  it.effect("holds its changes until the document gets a layout file", () =>
    Effect.gen(function* () {
      const { story } = yield* start;
      story.send(arranged("across", false)).expectNone();
      story.send(SharedCanvas({ target }));
      story
        .loaded("notebooks", target, { ...live, operations: [] })
        .loaded("layouts", target, {
          _tag: "File",
          layout: { canvas: Canvas.empty, etag: "e1", readOnly: null },
        })
        .expectExact(Layout.Write)
        .resolve(Layout.Write, { etag: "e2", version: null });
    }),
  );
});
