/** The column panel: sort, summary, distribution, filter, and hide for one column. @module */
import type { Html } from "@effect/ui/html";
import { Button, Icon } from "@mori/design";
import type * as Relations from "@mori/protocol/Relations";
import { Bars, bars } from "./distribution.ts";
import type { Operator } from "./filters.ts";
import { added, allowed, applied, drafted, operators } from "./filters.ts";
import type { Kind } from "./format.ts";
import { count, summaryValue } from "./format.ts";

export type PanelState = {
  readonly column: number;
  readonly name: string;
  readonly type: string;
  readonly kind: Kind;
  readonly direction: "asc" | "desc" | undefined;
  readonly profile: Relations.Profile | null;
  /** Why the profile is missing: loading, or the host's message. */
  readonly status: { readonly failed: boolean; readonly message: string };
  readonly filters: ReadonlyArray<Relations.Filter>;
  readonly operator: Operator;
  readonly literal: string;
  readonly canHide: boolean;
};

export type PanelMessages<M> = {
  readonly sort: (direction: "asc" | "desc" | null) => M;
  readonly pick: (filters: ReadonlyArray<Relations.Filter>) => M;
  readonly operator: (value: string) => M;
  readonly literal: (value: string) => M;
  readonly submit: M;
  readonly hide: M;
  readonly retry: M;
  readonly close: M;
};

/** The panel's body. The caller places it in a popover under the column's header. */
export const ColumnPanel = <M>(
  h: Html.H<M>,
  state: PanelState,
  messages: PanelMessages<M>,
) => {
  const { column, name, type, kind, direction, profile, filters } = state;
  const filter = drafted(column, state.operator, state.literal, type);
  const sortButton = (target: "asc" | "desc", label: string) =>
    h.button
      .class("relation-segment")
      .attrs({
        type: "button",
        "aria-pressed": direction === target ? "true" : "false",
      })
      .on("click", messages.sort(direction === target ? null : target))
      .children(Icon(h, target === "asc" ? "arrow-up" : "arrow-down", 13), label);
  const top = profile && !profile.bins?.length ? profile.top.slice(0, 12) : [];
  const maxTop = Math.max(1, ...top.map((item) => item.count));
  return h.div.class("relation-panel-body").children(
    h.header.children(
      h.strong.attr("title", name).children(name),
      h.code.children(type || "unknown type"),
      h.button
        .class("md-icon-button relation-panel-close")
        .attrs({ type: "button", "aria-label": "Close column panel", title: "Close" })
        .on("click", messages.close)
        .children(Icon(h, "close", 14)),
    ),
    h.div
      .class("relation-segments")
      .attrs({ role: "group", "aria-label": `Sort ${name}` })
      .children(sortButton("asc", "Ascending"), sortButton("desc", "Descending")),
    profile === null
      ? h.div
          .class("relation-panel-status")
          .attr("role", "status")
          .children(
            state.status.message,
            state.status.failed &&
              Button(h, { variant: "quiet", size: "sm" })
                .attrs({ type: "button" })
                .on("click", messages.retry)
                .children("Retry"),
          )
      : [
          h.dl.class("relation-stats").children(
            [
              ["Rows", count(profile.total)],
              ["Distinct", count(profile.distinct)],
              ["Null", count(profile.nulls)],
              // Text has no useful range: its alphabetical ends say little.
              ...(kind === "text" || kind === "boolean"
                ? []
                : [
                    [
                      "Min",
                      profile.min === null
                        ? "–"
                        : summaryValue(profile.min, kind, name),
                    ],
                    [
                      "Max",
                      profile.max === null
                        ? "–"
                        : summaryValue(profile.max, kind, name),
                    ],
                  ]),
            ].map(([label, value]) =>
              h.div
                .key(label)
                .children(
                  h.dt.children(label),
                  h.dd.attr("title", value).children(value),
                ),
            ),
          ),
          profile.bins?.length
            ? h.div.class("relation-panel-histogram").children(
                Bars(h, {
                  name,
                  bars: bars(profile, column, kind, name, 0),
                  filters,
                  rest: [
                    summaryValue(profile.min, kind, name),
                    summaryValue(profile.max, kind, name),
                  ],
                  pick: messages.pick,
                  focusable: true,
                }),
              )
            : top.length > 0 &&
              h.ul
                .class("relation-values")
                .attr("aria-label", `Most frequent values in ${name}`)
                .children(
                  top.map(({ value, count: frequency }) => {
                    const picked: ReadonlyArray<Relations.Filter> = [
                      { column, op: "eq", value },
                    ];
                    const on = applied(filters, picked);
                    const shown = value === "" ? '""' : summaryValue(value, kind, name);
                    return h.li.key(value).children(
                      h.button
                        .attrs({
                          type: "button",
                          title: value,
                          "aria-pressed": on ? "true" : "false",
                          "aria-label": `${on ? "Remove filter" : "Filter"} ${name} = ${value || "empty string"}, ${count(frequency)} rows`,
                        })
                        .disabled(value.length > 4096)
                        .on("click", messages.pick(picked))
                        .children(
                          h.span
                            .class("relation-value-bar")
                            .style({ width: `${(100 * frequency) / maxTop}%` }),
                          h.span.class("relation-value").children(shown),
                          h.span.class("relation-frequency").children(count(frequency)),
                        ),
                    );
                  }),
                ),
        ],
    h.form
      .class("relation-filter")
      .on("submit", messages.submit, { preventDefault: true })
      .children(
        h.select
          .attrs({ "aria-label": `Filter operator for ${name}` })
          .value(state.operator)
          .on("change", ({ value }) => messages.operator(value))
          .children(
            allowed(kind).map((op) =>
              h.option.key(op).attrs({ value: op }).children(operators[op]),
            ),
          ),
        state.operator !== "is_null" &&
          state.operator !== "not_null" &&
          (kind === "boolean"
            ? h.select
                .attrs({ "aria-label": `Filter value for ${name}` })
                .value(state.literal)
                .on("change", ({ value }) => messages.literal(value))
                .children(
                  h.option.attrs({ value: "" }).children("Value"),
                  h.option.attrs({ value: "true" }).children("true"),
                  h.option.attrs({ value: "false" }).children("false"),
                )
            : h.input
                .attrs({
                  "aria-label": `Filter value for ${name}`,
                  type: kind === "date" ? "date" : "text",
                  inputmode:
                    kind === "integer" || kind === "decimal" || kind === "float"
                      ? "decimal"
                      : undefined,
                  maxlength: "4096",
                  placeholder: kind === "time" ? "YYYY-MM-DD HH:MM:SS" : "Value",
                })
                .value(state.literal)
                .on("input", ({ value }) => messages.literal(value))),
        Button(h, { variant: "secondary", size: "sm" })
          .attrs({ type: "submit" })
          .disabled(filter === null || added(filters, [filter]) === filters)
          .children("Add filter"),
      ),
    h.footer.children(
      Button(h, { variant: "quiet", size: "sm" })
        .attrs({ type: "button" })
        .disabled(!state.canHide)
        .on("click", messages.hide)
        .children(Icon(h, "eye-off", 14), "Hide column"),
      direction !== undefined &&
        Button(h, { variant: "quiet", size: "sm" })
          .attrs({ type: "button" })
          .on("click", messages.sort(null))
          .children("Clear sort"),
    ),
  );
};
