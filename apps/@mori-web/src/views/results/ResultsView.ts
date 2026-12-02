/** Browse the current outputs of the cells in a notebook. @module */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Notebook from "@mori/view/Notebook";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CellOutputView } from "../../components/Media.ts";
import "./results.css";

const ResultsViewMessage = UiSchema.TaggedEnum({
  SelectedResult: { cell: Schema.String },
});

/** Displays the selected cell's output, or the last output in document order. */
export const ResultsView = Html.component({
  name: "ResultsView",
  props: View.Props,
  model: Schema.Null,
  message: ResultsViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
}).make({
  init: () => null,
  update: {
    SelectedResult: ($, { cell }) => $.emit(View.Events.Selected({ cell })),
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the notebook…"),
      onFailure: () =>
        h.p.class("view-empty").children("The notebook's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const results = snapshot.cells.filter(
          (cell) => cell.output !== null || cell.error !== null,
        );
        const result =
          results.find(({ id }) => id === h.props.selected) ?? results.at(-1);
        if (result === undefined) {
          return h.p
            .class("view-empty")
            .children("Cell outputs appear here as the notebook runs.");
        }
        return h.div.class("results-view").children(
          h.label.children(
            h.span.children("Cell output"),
            h.select
              .value(result.id)
              .on("change", ({ value }) =>
                ResultsViewMessage.SelectedResult({ cell: value }),
              )
              .children(
                results.map((cell) =>
                  h.option.key(cell.id).attr("value", cell.id).children(cell.label),
                ),
              ),
          ),
          result.error !== null &&
            h.pre
              .class("results-error")
              .attr("role", "status")
              .children(result.error.message),
          CellOutputView(
            h,
            View.target(h.props),
            result,
            snapshot.operations,
            ({ cell }) => ResultsViewMessage.SelectedResult({ cell }),
          ),
        );
      },
    }),
});
