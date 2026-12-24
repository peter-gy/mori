/** Browse the current outputs of the cells in a notebook. @module */
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { sx } from "@mori/design/sx";
import { colors, radii, space, text, tones } from "@mori/design/tokens.stylex";
import * as Notebook from "@mori/view/Notebook";
import * as View from "@mori/view/View";
import * as stylex from "@stylexjs/stylex";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CellOutputView } from "@mori/render/Media";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
} from "../../components/SaveDecision.ts";
import "./results.css";

const styles = stylex.create({
  picker: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space.s2,
    color: colors.inkMuted,
    fontSize: text.caption,
  },
  select: {
    minHeight: "32px",
    maxWidth: "100%",
    paddingBlock: space.s1,
    paddingInline: space.s2,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.hairlineStrong,
    borderRadius: radii.sm,
    color: colors.inkBody,
    backgroundColor: colors.surface,
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
  },
  error: {
    margin: 0,
    padding: space.s2,
    borderRadius: radii.sm,
    color: tones.failed,
    backgroundColor: tones.failedWash,
    whiteSpace: "pre-wrap",
  },
});

const ResultsViewMessage = UiSchema.TaggedEnum({
  SelectedResult: { cell: Schema.String },
  /** A table's query became a cell of its own. */
  AddedQuery: { cell: Schema.String, accepted: Notebook.Accepted },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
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
    AddedQuery: ($, { cell, accepted: { document: etag } }) => {
      const step = $.emit(View.Events.Selected({ cell }));
      const snapshot = Notebook.ready($.queries.notebook);
      return snapshot === undefined || !View.permits(snapshot, "notebook.save")
        ? step
        : step.run(
            Notebook.Save.make({ target: View.target($.props), etag }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: (error) => ResultsViewMessage.FailedSave({ etag, error }),
              }),
            ),
          );
    },
    FailedSave: ($, { etag, error }) =>
      overtaken(error)
        ? $.model
        : $.send(SaveDecisionProvider, decide(View.target($.props), etag, error)),
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const results = snapshot.cells.filter(
          (cell) => cell.output !== null || cell.error !== null,
        );
        const result =
          results.find(({ id }) => id === h.props.selected) ?? results.at(-1);
        if (result === undefined) {
          return h.p
            .class("view-empty")
            .children("Cell outputs appear here as the document runs.");
        }
        return h.div.class("results-view").children(
          sx(h.label, stylex.attrs(styles.picker)).children(
            h.span.children("Cell output"),
            sx(h.select, stylex.attrs(styles.select))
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
            sx(h.pre, stylex.attrs(styles.error))
              .attr("role", "status")
              .children(result.error.message),
          CellOutputView(
            h,
            View.target(h.props),
            result,
            snapshot.operations,
            (added) => ResultsViewMessage.AddedQuery(added),
          ),
        );
      },
    }),
});
