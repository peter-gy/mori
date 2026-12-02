/** The row inspector: every field of one row, with the active field's actions. @module */
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Button, Icon } from "@mori/design";
import type * as Relations from "@mori/protocol/Relations";
import { added } from "./filters.ts";
import type { Kind } from "./format.ts";
import { count, fullValue } from "./format.ts";
import { TypeGlyph } from "./glyph.ts";
import { Effect } from "effect";

/** Brings the inspector into view as it opens, when the grid sits low on the page. */
const Reveal = Mount.make("RevealRelationInspector", {}, (node: HTMLElement) =>
  Effect.sync(() => node.scrollIntoView({ block: "nearest" })).pipe(
    Effect.andThen(Effect.never),
  ),
);

export type InspectorState = {
  readonly row: number;
  readonly total: number;
  readonly cells: ReadonlyArray<string | null> | undefined;
  /** The projected columns in display order, with their labels. */
  readonly columns: ReadonlyArray<{ readonly index: number; readonly label: string }>;
  readonly types: ReadonlyArray<Relations.Column>;
  /** How each column displays, by column index. */
  readonly kinds: ReadonlyArray<Kind>;
  /** The active position in `columns`. */
  readonly active: number;
  readonly filters: ReadonlyArray<Relations.Filter>;
};

export type InspectorMessages<M> = {
  readonly step: (row: number) => M;
  readonly focus: (position: number) => M;
  readonly close: M;
  readonly copy: (value: string) => M;
  readonly pick: (filters: ReadonlyArray<Relations.Filter>) => M;
};

export const Inspector = <M>(
  h: Html.H<M>,
  id: string,
  state: InspectorState,
  messages: InspectorMessages<M>,
) => {
  const { row, total, cells, columns, active } = state;
  const step = (target: number, label: string, icon: "arrow-up" | "arrow-down") =>
    h.button
      .class("md-icon-button")
      .attrs({ type: "button", "aria-label": label, title: label })
      .disabled(target < 0 || target >= total)
      .on("click", messages.step(target))
      .children(Icon(h, icon, 15));
  return h.section
    .id(id)
    .class("relation-inspector")
    .onMount(Reveal())
    .attr("aria-label", `Row ${count(row + 1)}`)
    .children(
      h.header.children(
        h.strong.children(`Row ${count(row + 1)}`),
        h.span.children(`of ${count(total)}`),
        h.div.class("relation-inspector-steps").children(
          step(row - 1, "Previous row", "arrow-up"),
          step(row + 1, "Next row", "arrow-down"),
          h.button
            .class("md-icon-button")
            .attrs({ type: "button", "aria-label": "Close row", title: "Close (Esc)" })
            .on("click", messages.close)
            .children(Icon(h, "close", 15)),
        ),
      ),
      cells === undefined
        ? h.p.attr("role", "status").children("Loading row…")
        : h.dl.children(
            columns.map(({ index, label }, position) => {
              const cell = cells[position] ?? null;
              const { type } = state.types[index];
              const value = fullValue(cell);
              const on = position === active;
              const only: Relations.Filter =
                cell === null
                  ? { column: index, op: "is_null" }
                  : { column: index, op: "eq", value: cell };
              const except: Relations.Filter =
                cell === null
                  ? { column: index, op: "not_null" }
                  : { column: index, op: "ne", value: cell };
              const filterable = cell === null || cell.length <= 4096;
              return h.div
                .key(String(index))
                .attrs({ "data-active": on ? "" : undefined })
                .children(
                  h.dt.children(
                    h.button
                      .class("relation-inspector-name")
                      .attrs({ type: "button", title: type })
                      .on("click", messages.focus(position))
                      .children(
                        TypeGlyph(h, state.kinds[index]),
                        h.span.children(label),
                      ),
                  ),
                  h.dd.children(
                    h.span
                      .class("relation-inspector-value")
                      .attrs({ "data-null": cell === null ? "" : undefined })
                      .children(value === null ? "null" : value === "" ? '""' : value),
                    on &&
                      h.span.class("relation-inspector-actions").children(
                        Button(h, { variant: "quiet", size: "sm" })
                          .attrs({ type: "button" })
                          .on("click", messages.copy(cell ?? ""))
                          .disabled(cell === null)
                          .children(Icon(h, "copy", 13), "Copy value"),
                        filterable &&
                          Button(h, { variant: "quiet", size: "sm" })
                            .attrs({ type: "button" })
                            .disabled(added(state.filters, [only]) === state.filters)
                            .on("click", messages.pick([only]))
                            .children("Only this value"),
                        filterable &&
                          Button(h, { variant: "quiet", size: "sm" })
                            .attrs({ type: "button" })
                            .disabled(added(state.filters, [except]) === state.filters)
                            .on("click", messages.pick([except]))
                            .children("Exclude"),
                      ),
                  ),
                );
            }),
          ),
    );
};
