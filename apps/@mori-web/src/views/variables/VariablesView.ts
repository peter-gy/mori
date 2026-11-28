/**
 * Every name the notebook's cells bound, with its type, a preview, and its revision.
 *
 * A revision names the execution that bound the value and how often it was updated
 * since. A row flashes when its revision changes, so a run shows which values it
 * actually replaced.
 *
 * @module
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Dot } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import "./variables.css";

const VariablesViewMessage = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.String },
});

const VariablesViewDef = Html.component({
  name: "VariablesView",
  props: View.Props,
  model: Schema.Struct({}),
  message: VariablesViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
});

const shortRevision = (variable: Snapshot.Variable) =>
  `${variable.execution.slice(-6)}${variable.update > 0 ? `+${variable.update}` : ""}`;

export const VariablesView = VariablesViewDef.make({
  init: () => ({}),
  update: {
    SelectedCell: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the notebook…"),
      onFailure: () =>
        h.p.class("view-empty").children("The notebook's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const cells = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
        const rows = [...snapshot.variables].sort(
          (a, b) =>
            (cells.get(a.cell ?? "")?.index ?? Infinity) -
              (cells.get(b.cell ?? "")?.index ?? Infinity) ||
            a.name.localeCompare(b.name),
        );

        return rows.length === 0
          ? h.div
              .class("view-empty")
              .children(
                h.p.children("No variables yet."),
                h.p
                  .class("md-caption")
                  .children("Values appear here once their cells run."),
              )
          : h.div.class("vars").children(
              h.table.class("vars-table").children(
                h.thead.children(
                  h.tr.children(
                    h.th.attr("scope", "col").children("Name"),
                    h.th.attr("scope", "col").children("Value"),
                    h.th.attr("scope", "col").children("Type"),
                    h.th.attr("scope", "col").children("Bound by"),
                    h.th.attr("scope", "col").children("Revision"),
                  ),
                ),
                h.tbody.children(
                  rows.map((variable) => {
                    const cell = cells.get(variable.cell ?? "");

                    return h.tr
                      .key(variable.name)
                      .class("vars-row")
                      .attrs({
                        "data-selected":
                          cell !== undefined && cell.id === h.props.selected
                            ? ""
                            : undefined,
                        "data-status": cell?.status,
                      })
                      .children(
                        h.td
                          .class("vars-name")
                          .children(h.code.children(variable.name)),
                        h.td
                          .class("vars-value")
                          .attr("title", variable.preview ?? "")
                          .children(
                            h.code
                              .key(variable.revision)
                              .class("vars-flash")
                              .children(variable.preview ?? "–"),
                          ),
                        h.td.class("vars-type").children(variable.type ?? ""),
                        h.td.class("vars-cell").children(
                          cell === undefined
                            ? "–"
                            : h.button
                                .class("vars-cell-label")
                                .attrs({
                                  type: "button",
                                  "aria-pressed": String(cell.id === h.props.selected),
                                })
                                .on(
                                  "click",
                                  VariablesViewMessage.SelectedCell({ cell: cell.id }),
                                )
                                .children(Dot(h, cell.status), cell.label),
                        ),
                        h.td
                          .class("vars-revision")
                          .children(
                            h.code
                              .key(variable.revision)
                              .class("vars-flash")
                              .attr("title", variable.revision)
                              .children(shortRevision(variable)),
                          ),
                      );
                  }),
                ),
              ),
            );
      },
    }),
});
