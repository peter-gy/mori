/** What the Results view does with a query someone turns into a cell. */
import { Story } from "effect/ui/testing";
import * as Notebook from "@mori/view/Notebook";
import * as View from "@mori/view/View";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { ResultsView } from "../src/views/results/ResultsView.ts";
import { forecast } from "./notebooks.ts";

const target = { host: "sql", notebook: "n1" };

it.effect("shows the new cell and saves the document that got it", () =>
  Effect.gen(function* () {
    const story = yield* Story.make(ResultsView, { ...target, selected: "growth" });
    story
      .loaded("notebook", forecast(["current", "current", "current"]))
      .send({
        _tag: "AddedQuery",
        cell: "query",
        accepted: { document: "doc-2", version: 2, cells: [] },
      })
      .emitted(View.Events.Selected({ cell: "query" }))
      .expectExact(Notebook.Save);
    assert.deepStrictEqual(story.pending[0]?.command.args, { target, etag: "doc-2" });
    story.resolve(Notebook.Save, "doc-2");
  }),
);
