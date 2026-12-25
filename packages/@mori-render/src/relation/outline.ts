/** A table nobody has scrolled to yet, at the size it will have. @module */
import type { Html } from "effect/ui/html";
import * as Relations from "@mori/protocol/Relations";
import type * as Table from "@mori/view/Table";
import {
  columnLabels,
  columnLayout,
  count,
  distributed,
  plural,
  tableWidth,
} from "./format.ts";

/** The most rows an outline leaves room for, more than the grid shows at once. */
const rowLimit = 40;

/**
 * Draws a table's row count and column names, and leaves the room its rows will take.
 *
 * It reads no rows and mounts no grid, so a notebook with many tables opens at its full
 * height for the cost of the ones on screen.
 */
export function RelationOutline<M>(
  h: Html.H<M>,
  { data, label }: { readonly data: Table.Data; readonly label: string },
) {
  const labels = columnLabels(data.columns);
  const { widths } = columnLayout(
    data.columns,
    labels,
    [],
    data.columns.map((_, index) => index),
  );
  const rows = data.rows ?? 0;
  const room = Math.max(1, Math.min(rows, rowLimit));

  return h.section
    .class("relation-table")
    .attrs({
      "aria-label": `Table output for ${label}`,
      "data-outline": "",
      "data-distributions": distributed(data.rows) ? "" : undefined,
    })
    .children(
      h.div
        .class("relation-bar")
        .children(h.span.class("relation-status").children(plural(rows, "row"))),
      data.since_run !== undefined &&
        h.p.class("relation-since").children(Relations.sinceRunText(data.since_run)),
      h.div
        .class("relation-scroll")
        .children(
          h.table
            .style({ width: tableWidth(widths, count(Math.max(1, rows)).length) })
            .children(
              h.thead.children(
                h.tr.children(
                  labels.map((name, index) =>
                    h.th
                      .key(String(index))
                      .children(
                        h.div
                          .class("relation-head")
                          .children(h.span.class("relation-name").children(name)),
                        distributed(data.rows) && h.div.class("relation-outline-bars"),
                      ),
                  ),
                ),
              ),
              h.tbody.children(
                h.tr.children(
                  h.td
                    .attrs({ colspan: String(labels.length), "aria-hidden": "true" })
                    .style({ height: `calc(${room} * var(--relation-row))` }),
                ),
              ),
            ),
        ),
    );
}
