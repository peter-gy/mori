/**
 * The relations of a database by schema, with a search over their names and columns.
 *
 * @module
 */
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Icon, Logo, TipButton } from "@mori/design";
import type { LogoName } from "@mori/design";
import * as Sql from "@mori/protocol/Sql";
import { Schema } from "effect";
import { Rows } from "../../components/Rows.ts";

/** The name and logo of each dialect mori draws. Another dialect shows its own name. */
const dialects = new Map<string, { readonly label: string; readonly logo: LogoName }>([
  ["duckdb", { label: "DuckDB", logo: "duckdb" }],
  ["sqlite", { label: "SQLite", logo: "sqlite" }],
]);

/** The row's own button. */
const RowButton = Html.ref("RelationRow.button", "button");

/** A return from a relation to the list, numbered so that two of them differ. */
export const Left = Schema.Struct({ relation: Schema.String, id: Schema.Number });

const RowMessage = UiSchema.TaggedEnum({ Pressed: {}, Returned: {}, Shown: {} });
const RowEvents = UiSchema.TaggedEnum({ Selected: { relation: Schema.String } });

/** The relation hid the list in a narrow pane, and nothing hidden takes the focus. */
const shown = HtmlCommand.waitForPaint(() => RowMessage.Shown());

const RelationRow = Html.component({
  name: "RelationRow",
  props: Schema.Struct({
    reference: Schema.String,
    name: Schema.String,
    kind: Schema.String,
    selected: Schema.Boolean,
    /** The columns the search found, when it did not find the name. */
    found: Schema.String,
    /** Whether the person just came back from this relation, which gives it the focus. */
    left: Schema.Boolean,
  }),
  model: Schema.Null,
  message: RowMessage,
  events: RowEvents,
}).make({
  // A long list mounts the row as it scrolls back to it.
  init: ($) => ($.props.left ? $.set(null).run(shown) : null),
  onPropsChange: ({ left }, previous) =>
    left && !previous.left ? RowMessage.Returned() : undefined,
  update: {
    Returned: ($) => $.run(shown),
    Shown: ($) => $.run(HtmlCommand.focus(RowButton, () => Component.noop)),
    Pressed: ($) => $.emit(RowEvents.Selected({ relation: $.props.reference })),
  },
  view: (h) => {
    const { name, kind, selected, found } = h.props;
    return h.button
      .class("db-relation")
      .ref(RowButton)
      .attrs({ type: "button", "aria-pressed": selected ? "true" : "false" })
      .on("click", RowMessage.Pressed())
      .children(
        Icon(h, kind === "table" ? "server" : "code", 14),
        h.span
          .class("db-relation-name")
          .children(name, found !== "" && h.small.children(found)),
        h.small.children(kind),
      );
  },
});

const Message = UiSchema.TaggedEnum({
  Searched: { text: Schema.String },
  Filtered: { schema: Schema.String },
  Picked: { relation: Schema.String },
  Refreshed: {},
});

const TreeEvents = UiSchema.TaggedEnum({
  Selected: { relation: Schema.String },
  Refreshed: {},
});

export const RelationTree = Html.component({
  name: "RelationTree",
  props: Schema.Struct({
    dialect: Schema.String,
    version: Schema.String,
    schemas: Schema.Array(Schema.String),
    relations: Schema.Array(Sql.Relation),
    selected: Schema.NullOr(Schema.String),
    /** The last return from a relation, or null. */
    left: Schema.NullOr(Left),
  }),
  model: Schema.Struct({ search: Schema.String, schema: Schema.String }),
  message: Message,
  events: TreeEvents,
}).make({
  init: () => ({ search: "", schema: "" }),
  update: {
    Searched: ($, { text }) => $.evolve({ search: text }),
    Filtered: ($, { schema }) => $.evolve({ schema }),
    Picked: ($, { relation }) => $.emit(TreeEvents.Selected({ relation })),
    Refreshed: ($) => $.emit(TreeEvents.Refreshed()),
  },
  view: (h, model) => {
    const { dialect, version, schemas, relations, selected, left } = h.props;
    const names = schemas.toSorted((a, b) => a.localeCompare(b));
    const known = dialects.get(dialect);
    const chosen = schemas.includes(model.schema) ? model.schema : "";
    const search = model.search.trim().toLowerCase();
    const matches = (text: string) => text.toLowerCase().includes(search);
    const shown = relations.flatMap((relation) => {
      if (chosen !== "" && relation.schema !== chosen) {
        return [];
      }
      const named =
        matches(relation.schema + "." + relation.name) || matches(relation.kind);
      const columns = named
        ? []
        : relation.columns.map((column) => column.name).filter(matches);
      return named || columns.length > 0
        ? [{ ...relation, found: columns.join(", ") }]
        : [];
    });

    return h.div.class("db-browse").children(
      h.header.class("db-toolbar").children(
        h.span
          .class("db-engine")
          .children(
            known !== undefined && Logo(h, known.logo, 17),
            known?.label ?? dialect,
            h.small.children(version),
          ),
        TipButton(h, {
          props: { label: "Refresh database schema", icon: "restart" },
          onEmit: { Pressed: () => Message.Refreshed() },
        }),
      ),
      h.div.class("db-filter").children(
        h.input
          .class("md-input")
          .attrs({
            type: "search",
            placeholder: "Find a relation or column",
            "aria-label": "Search database",
            autocapitalize: "off",
            autocorrect: "off",
            spellcheck: "false",
            enterkeyhint: "search",
          })
          .value(model.search)
          .on("input", ({ value }) => Message.Searched({ text: value })),
        schemas.length > 1 &&
          h.select
            .class("md-input")
            .attr("aria-label", "Schema")
            .value(chosen)
            .on("change", ({ value }) => Message.Filtered({ schema: value }))
            .children(
              h.option.attr("value", "").children("All schemas"),
              schemas.map((schema) =>
                h.option.key(schema).attr("value", schema).children(schema),
              ),
            ),
      ),
      h.nav
        .class("db-relations")
        .attr("aria-label", "Database relations")
        .children(
          shown.length === 0 &&
            h.p
              .class("db-empty")
              .children(
                search === ""
                  ? "No relations in this schema."
                  : "No matching relations.",
              ),
          names.map((schema) => {
            const items = shown.filter((relation) => relation.schema === schema);
            return (
              items.length > 0 &&
              h.section.key(schema).children(
                h.h3.children(schema),
                Rows(h, {
                  key: schema,
                  keys: items.map(({ reference }) => reference),
                  size: 36,
                  class: "db-list",
                  reveal: left && { key: left.relation, id: left.id },
                  row: (index) => {
                    const item = items[index];
                    return (
                      item !== undefined &&
                      RelationRow(h, {
                        key: item.reference,
                        props: {
                          reference: item.reference,
                          name: item.name,
                          kind: item.kind,
                          found: item.found,
                          selected: item.reference === selected,
                          left: item.reference === left?.relation,
                        },
                        onEmit: {
                          Selected: ({ relation }) => Message.Picked({ relation }),
                        },
                      })
                    );
                  },
                }),
              )
            );
          }),
        ),
    );
  },
});
