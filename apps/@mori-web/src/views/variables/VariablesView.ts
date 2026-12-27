/**
 * Every name the notebook's cells bound, with its value, under what the selected cell
 * defines and read.
 *
 * A name's row opens to its whole preview, its type, the cell that bound it and its
 * revision. A wide pane shows the type and the cell beside the value as well. The list
 * mounts the rows near the screen, and an event draws again the rows it changed.
 *
 * The selected cell's section names its engine, state and execution, what it defines
 * and reads, how many cells it depends on and how many depend on it, and each revision
 * its execution recorded reading, walking back through the executions that produced
 * them. A read that crossed engines on a composite host names the transfer its
 * segment reported: the size and encoding of the bytes and how long the engine took
 * to load them. A link cell shows its source's health and the sample each reader got.
 *
 * On a composite host each name carries the logo of the engine that bound it, or of
 * the source notebook for a name a link cell imported, so values of the same name in
 * different engines stay distinguishable.
 *
 * A revision names the execution that bound the value and how often it was updated
 * since.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { VirtualList } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { cellEngineLabel, cellLogo, notebookFileLogo } from "../../engines.ts";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { explain, reasonText, statusText, transferText } from "@mori/render/Result";
import { SelectedCell } from "./SelectedCell.ts";
import type { CellData, ReadData } from "./SelectedCell.ts";
import { VariableRow } from "./VariableRow.ts";
import type { Origin, RowData } from "./VariableRow.ts";
import "./variables.css";

const VariablesViewMessage = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.String },
});

const pick = ({ cell }: { readonly cell: string }) =>
  VariablesViewMessage.SelectedCell({ cell });

type Cells = ReadonlyMap<string, Snapshot.Cell>;

/** The origin of `variable`, bound in `engine`, or null when its engine is unknown. */
const originOf = (
  snapshot: Snapshot.Snapshot,
  variable: Snapshot.Variable,
  engine: string | null,
): Origin | null => {
  if (engine === null || !snapshot.composite) {
    return null;
  }
  if (engine === "link") {
    const link = variable.cell === null ? undefined : snapshot.links[variable.cell];
    const source = link?.notebook?.path ?? link?.locator;

    return {
      logo: source === undefined ? null : (notebookFileLogo(source) ?? null),
      label: source === undefined ? "Linked" : `Linked from ${source}`,
      linked: true,
    };
  }

  return {
    logo: cellLogo(engine) ?? null,
    label: cellEngineLabel(engine),
    linked: false,
  };
};

/** A row for each variable, in the order of the cells that bound them. */
const rowsOf = (
  snapshot: Snapshot.Snapshot,
  cells: Cells,
  selected: string | null,
): ReadonlyArray<RowData> => {
  const engines = new Map(snapshot.executions.map(({ id, engine }) => [id, engine]));
  // The binding execution's segment names the engine exactly. The cell's marker
  // covers a binding whose execution the snapshot no longer retains.
  const origins = snapshot.variables.map((variable) =>
    originOf(
      snapshot,
      variable,
      engines.get(variable.execution) ?? cells.get(variable.cell ?? "")?.engine ?? null,
    ),
  );
  const known = origins.some((origin) => origin !== null);

  return snapshot.variables
    .map((variable, index) => ({
      variable,
      cell: cells.get(variable.cell ?? ""),
      origin: origins[index] ?? null,
    }))
    .sort((a, b) => (a.cell?.index ?? Infinity) - (b.cell?.index ?? Infinity) || 0)
    .map(({ variable, cell, origin }) => ({
      id: variable.id,
      name: variable.name,
      preview: variable.preview,
      type: variable.type,
      revision: variable.revision,
      short: `${variable.execution.slice(-6)}${variable.update > 0 ? `+${variable.update}` : ""}`,
      cell:
        cell === undefined
          ? null
          : {
              id: cell.id,
              label: cell.label,
              status: cell.status,
              selected: cell.id === selected,
            },
      ...(known && { origin }),
    }));
};

/** Why an outdated cell needs a run, with the cells the change passed through. */
const reasonOf = (cell: Snapshot.Cell) => {
  if (cell.detail === null) {
    return cell.reason === null ? "" : reasonText[cell.reason];
  }
  const { cause, via } = explain(cell.detail);
  return via.length === 0 ? cause : `${cause}, via ${via.join(" → ")}`;
};

/** What the section above the names shows of `cell`. */
const cellData = (
  snapshot: Snapshot.Snapshot,
  cells: Cells,
  cell: Snapshot.Cell,
): CellData => {
  const { root, reads } =
    cell.execution === null
      ? { root: undefined, reads: [] }
      : Composite.lineage(snapshot, cell.execution);
  /** The engine a record names, which only a composite document shows. */
  const named = (engine: string | null) => (snapshot.composite ? engine : null);
  const linkOf = (id: string) =>
    Object.hasOwn(snapshot.links, id) ? (snapshot.links[id] ?? null) : null;

  return {
    label: cell.label,
    status: cell.status,
    state: cell.status === "outdated" ? "outdated" : statusText(cell),
    engine: named(root?.engine ?? cell.engine),
    execution: cell.execution,
    reason: cell.status === "outdated" ? reasonOf(cell) : null,
    facts: [
      { term: "defines", value: cell.defs.join(", ") || "–" },
      {
        term: "reads",
        value: cell.refs.filter((ref) => ref !== "mo").join(", ") || "–",
      },
      { term: "upstream", value: String(Snapshot.upstream(snapshot, cell.id).size) },
      {
        term: "downstream",
        value: String(Snapshot.downstream(snapshot, cell.id).size),
      },
    ],
    link: linkOf(cell.id),
    reads: reads.map(({ consumer, read, producer, transfer, depth }): ReadData => {
      const source =
        producer === undefined || producer.cell === null
          ? undefined
          : cells.get(producer.cell);
      const reader = consumer.cell === null ? undefined : cells.get(consumer.cell);

      return {
        key: JSON.stringify([consumer.id, read.name]),
        read,
        depth,
        reader: reader?.label ?? consumer.cell ?? "scratch",
        readerEngine: named(consumer.engine),
        source: source === undefined ? null : { id: source.id, label: source.label },
        producer:
          read.revision === null
            ? "Unbound"
            : (producer?.cell ?? "Producer record unavailable"),
        producerEngine: named(producer?.engine ?? null),
        transfer:
          transfer === undefined
            ? null
            : { digest: transfer.digest, text: transferText(transfer) },
        link: source === undefined ? null : linkOf(source.id),
      };
    }),
    none:
      root === undefined
        ? "Run this cell to see the values it reads."
        : root.reads === null
          ? "Input revisions appear when this execution completes."
          : "This execution recorded no input reads.",
  };
};

export const VariablesView = Html.component({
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
}).make({
  init: () => ({}),
  update: {
    SelectedCell: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const cells: Cells = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
        const selected = cells.get(h.props.selected ?? "");
        const rows = rowsOf(snapshot, cells, h.props.selected);

        return h.div.class("vars").children(
          SelectedCell(h, {
            // Another cell starts with its first inputs again.
            key: selected?.id ?? "",
            props: {
              cell: selected === undefined ? null : cellData(snapshot, cells, selected),
            },
            onEmit: { Selected: pick },
          }),
          rows.length === 0
            ? h.div
                .class("vars-empty")
                .children(
                  h.p.children("No variables yet."),
                  h.p
                    .class("md-caption")
                    .children("Values appear here once their cells run."),
                )
            : VirtualList(h, {
                props: {
                  keys: rows.map(({ id }) => id),
                  itemSize: 40,
                  initialCount: 16,
                  overscan: 6,
                  scrollContainer: "nearest",
                  firstPosition: 2,
                  setSize: rows.length + 1,
                },
                view: (list) =>
                  list
                    .table(
                      h.div
                        .class("vars-table")
                        .attrs({ role: "table", "aria-label": "Variables" }),
                    )
                    .children(
                      h.div
                        .class("vars-head")
                        .attrs({ role: "row", "aria-rowindex": "1" })
                        .children(
                          ["Name", "Value", "Type", "Bound by", "Details"].map((name) =>
                            h.span
                              .key(name)
                              .attr("role", "columnheader")
                              .children(name),
                          ),
                        ),
                      list.list(h.div.attr("role", "rowgroup")).children(
                        list.items.map((index) => {
                          const row = rows[index];
                          return (
                            row !== undefined &&
                            list
                              .item({
                                element: h.div.key(row.id).attr("role", "row"),
                                index,
                              })
                              .children(
                                VariableRow(h, {
                                  key: row.id,
                                  props: row,
                                  onEmit: { Selected: pick },
                                }),
                              )
                          );
                        }),
                      ),
                    ),
              }),
        );
      },
    }),
});
