/**
 * Browse the current outputs of the cells in a notebook, one at a time.
 *
 * The bar names the cell whose output shows and steps to the one before and after it.
 * The bar and the output are components of their own, so an event of another cell
 * leaves both as they are.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Icon, IconButton } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CellOutputView, ResultParts } from "@mori/render/Media";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
} from "../../components/SaveDecision.ts";
import { ResultMover } from "./Mover.ts";
import "./results.css";

const PickerMessage = UiSchema.TaggedEnum({ Picked: { cell: Schema.String } });

/** Names the cell on show among those with a result, and moves to another. */
const Picker = Html.component({
  name: "ResultPicker",
  props: Schema.Struct({
    selected: Schema.String,
    cells: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  }),
  model: Schema.Null,
  message: PickerMessage,
  events: PickerMessage,
}).make({
  init: () => null,
  update: { Picked: ($, { cell }) => $.emit(PickerMessage.Picked({ cell })) },
  view: (h) => {
    const { selected, cells } = h.props;
    const at = cells.findIndex(({ id }) => id === selected);
    const step = (to: number, label: string) => {
      const cell = cells[to];
      return IconButton(h, { label, icon: "chevron-down" })
        .attr("data-step", to < at ? "back" : "on")
        .disabled(cell === undefined)
        .on("click", PickerMessage.Picked({ cell: cell?.id ?? selected }));
    };
    return h.div.class("results-bar").children(
      step(at - 1, "Previous output"),
      h.label.class("results-picker").children(
        h.span.class("results-picker-label").children("Cell output"),
        h.select
          .class("md-input")
          .value(selected)
          .on("change", ({ value }) => PickerMessage.Picked({ cell: value }))
          .children(
            cells.map(({ id, label }) =>
              h.option.key(id).attr("value", id).children(label),
            ),
          ),
        Icon(h, "chevron-down", 14),
      ),
      h.span.class("results-count md-data").children(`${at + 1} of ${cells.length}`),
      step(at + 1, "Next output"),
    );
  },
});

const OutputMessage = UiSchema.TaggedEnum({
  /** A table's query became a cell of its own. */
  AddedQuery: { cell: Schema.String, accepted: Notebook.Accepted },
});

/** The output or the error of one cell. */
const Output = Html.component({
  name: "ResultOutput",
  props: Schema.Struct({
    target: Notebook.Target,
    id: Schema.String,
    label: Schema.String,
    output: Schema.NullOr(Snapshot.Media),
    error: Schema.NullOr(Schema.String),
    operations: Schema.Array(Schema.String),
    etag: Schema.String,
    /** The live values that lead to the output, which can then be moved. */
    inputs: Schema.Array(Snapshot.Binding),
    ready: Schema.Boolean,
    busy: Schema.Boolean,
  }),
  model: Schema.Null,
  message: OutputMessage,
  events: OutputMessage,
}).make({
  init: () => null,
  update: { AddedQuery: ($, added) => $.emit(OutputMessage.AddedQuery(added)) },
  view: (h) => {
    const { target, id, label, output, error, operations, inputs } = h.props;
    return h.div.class("results-output").children(
      error !== null &&
        h.pre.class("results-error").attr("role", "status").children(error),
      output?.results !== undefined && inputs.length > 0
        ? ResultMover(h, {
            fallback: () => ResultParts(h, output?.results?.parts ?? []),
            props: {
              target,
              cell: id,
              etag: h.props.etag,
              results: output.results,
              bindings: inputs,
              ready: h.props.ready,
              busy: h.props.busy,
            },
          })
        : CellOutputView(h, target, { id, label, output }, operations, (added) =>
            OutputMessage.AddedQuery(added),
          ),
    );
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
          Picker(h, {
            props: {
              selected: result.id,
              cells: results.map(({ id, label }) => ({ id, label })),
            },
            onEmit: {
              Picked: ({ cell }) => ResultsViewMessage.SelectedResult({ cell }),
            },
          }),
          Output(h, {
            key: result.id,
            props: {
              target: View.target(h.props),
              id: result.id,
              label: result.label,
              output: result.output,
              error: result.error?.message ?? null,
              operations: snapshot.operations,
              etag: result.etag,
              inputs: Snapshot.inputsOf(snapshot, result),
              ready:
                Notebook.ready(h.queries.notebook) !== undefined &&
                Snapshot.canCommitBinding(snapshot),
              busy: Snapshot.active(snapshot),
            },
            onEmit: { AddedQuery: (added) => ResultsViewMessage.AddedQuery(added) },
          }),
        );
      },
    }),
});
