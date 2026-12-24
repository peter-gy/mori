/** A table whose relation changed says so in every drawing of its output. */
import { expect, it } from "@effect/vitest";
import * as Relations from "@mori/protocol/Relations";
import { Schemas } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Layer, Schema } from "effect";
import { Html, HtmlServer } from "effect/ui/html";
import * as Cards from "../src/Cards.ts";
import * as Root from "../src/Root.ts";
import { notebook } from "./notebook.ts";

const [cell] = notebook([
  {
    id: "sales",
    output: {
      mimetype: "text/plain",
      data: "",
      relation: {
        id: Schemas.ItemId.make("table-1"),
        execution_id: Schemas.ExecutionId.make("run-sales"),
        revision: Relations.Revision.make("r1"),
        columns: [{ name: "cups", type: "INTEGER" }],
        rows: 3,
        since_run: "may-have-changed",
      },
    },
  },
]).cells;
const target = { host: "h", notebook: "n" };
const operations = ["mori.relation.query"];

const Drawings = Html.component({
  name: "Drawings",
  props: Schema.Struct({ of: Schema.Literals(["picture", "canvas"]) }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.div.children(
      cell === undefined
        ? ""
        : h.props.of === "picture"
          ? Root.CellView(h, target, operations, cell, "static", "UTC")
          : Cards.OutputView(
              h,
              { target, operations, form: "static", selected: null },
              cell,
            ),
    ),
});

it.effect.each(["picture", "canvas"] as const)("beside the table of a %s", (of) =>
  Effect.gen(function* () {
    const { html } = yield* HtmlServer.renderToHtml(
      Drawings,
      { of },
      { budget: "2 seconds" },
    );
    expect(html).toContain("The table may have changed since this run.");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Notebook.Live.layer, Notebook.Edit.layer).pipe(
        Layer.provideMerge(Gateway.layer({ origin: "http://127.0.0.1:9" })),
      ),
    ),
    Effect.scoped,
  ),
);
