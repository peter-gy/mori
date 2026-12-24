/** Browses the current schema and runs relation previews in a SQL notebook. @module */
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Tabs, ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Icon, Logo, Tag, TipButton } from "@mori/design";
import type { LogoName } from "@mori/design";
import { CodeTokens } from "@mori/design/Code";
import * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { failure, notice } from "../../components/Notice.ts";
import { RelationTable } from "@mori/render/RelationTable";
import {
  decide,
  overtaken,
  SaveDecisionProvider,
} from "../../components/SaveDecision.ts";
import { AppRoute } from "../../routes.ts";
import {
  ScratchRequest,
  ScratchResult,
  isLeft,
  scratchObservation,
} from "./ScratchResult.ts";
import "./database.css";

/** The name and logo of each dialect mori draws. Another dialect shows its own name. */
const dialects = new Map<string, { readonly label: string; readonly logo: LogoName }>([
  ["duckdb", { label: "DuckDB", logo: "duckdb" }],
  ["sqlite", { label: "SQLite", logo: "sqlite" }],
]);

/** The sections of a relation: its rows, its column metadata, and its definition. */
const Section = Schema.Literals(["data", "columns", "definition"]);

const Message = UiSchema.TaggedEnum({
  Searched: { text: Schema.String },
  ChoseSection: { section: Schema.String },
  Filtered: { schema: Schema.String },
  Selected: { relation: Schema.String },
  Refreshed: {},
  ChangedCatalog: { read: Schema.Boolean },
  Previewed: { relation: Schema.String },
  AcceptedPreview: { relation: Schema.String, run: Schema.String },
  RejectedPreview: { relation: Schema.String, error: Notebook.OperationFailed },
  DismissedPreview: {},
  Inserted: { relation: Schema.String },
  AcceptedInsert: { cell: Schema.String, accepted: Notebook.Accepted },
  OpenedCell: { cell: Schema.String },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
  Failed: { error: Notebook.OperationFailed },
});

const Def = Html.component({
  name: "DatabaseView",
  props: View.Props,
  events: View.Events,
  model: Schema.Struct({
    search: Schema.String,
    schema: Schema.String,
    selected: Schema.NullOr(Schema.String),
    section: Section,
    refresh: Schema.Number,
    /** Counts completed catalog reads, so the open relation reads its rows again. */
    reads: Schema.Number,
    preview: Schema.NullOr(
      Schema.Struct({ relation: Schema.String, request: ScratchRequest }),
    ),
    inserted: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: (model) => ({
    ...model,
    preview:
      model.preview !== null && isLeft(model.preview.request) ? null : model.preview,
  }),
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      dropPrevious: true,
    },
    catalog: {
      query: Notebook.SqlCatalog,
      args: ({ props, model, queries }) =>
        Notebook.catalogArgs(
          View.target(props),
          Notebook.ready(queries.notebook),
          model.refresh,
        ),
      restore: false,
      onChange: (result) =>
        Message.ChangedCatalog({
          read: AsyncResult.isSuccess(result) && !result.waiting,
        }),
    },
  },
});

const Columns = Def.fragment((h, relation: Sql.Relation) =>
  relation.columns.length === 0
    ? h.p.class("db-empty").children("Column metadata is unavailable.")
    : h.div
        .class("db-columns")
        .children(
          h.table.children(
            h.thead.children(
              h.tr.children(
                h.th.attr("scope", "col").children("Column"),
                h.th.attr("scope", "col").children("Type"),
                h.th.attr("scope", "col").children("Constraints"),
              ),
            ),
            h.tbody.children(
              relation.columns.map((column) =>
                h.tr
                  .key(column.name)
                  .children(
                    h.th.attr("scope", "row").children(column.name),
                    h.td.children(column.type || "Unspecified"),
                    h.td.children(
                      column.primary && Tag(h).children("PK"),
                      column.required && Tag(h).children("NOT NULL"),
                      column.foreign &&
                        h.span
                          .attr("title", "Foreign key")
                          .children("→ ", column.foreign),
                    ),
                  ),
              ),
            ),
          ),
        ),
);

const query = (relation: Sql.Relation) =>
  `SELECT * FROM ${relation.reference}\nLIMIT 100;`;

/** A database pane for notebooks advertising `mori.sql.catalog`. */
export const DatabaseView = Def.make({
  init: () => ({
    search: "",
    schema: "",
    selected: null,
    section: "data",
    refresh: 0,
    reads: 0,
    preview: null,
    inserted: null,
  }),
  update: ($, message) => {
    const target = View.target($.props);
    const snapshot = Notebook.ready($.queries.notebook);
    const relationOf = (reference: string) =>
      AsyncResult.isSuccess($.queries.catalog)
        ? $.queries.catalog.value.relations.find((item) => item.reference === reference)
        : undefined;
    const failed = (error: Notebook.OperationFailed) => Message.Failed({ error });

    return Message.match(message, {
      Searched: ({ text }) => $.evolve({ search: text }),
      ChoseSection: ({ section }) => {
        const chosen = Section.literals.find((item) => item === section);
        return chosen === undefined ? $.model : $.evolve({ section: chosen });
      },
      Filtered: ({ schema }) => $.evolve({ schema }),
      Selected: ({ relation }) => $.evolve({ selected: relation }),
      Refreshed: () => $.evolve({ refresh: (n) => n + 1 }),
      ChangedCatalog: ({ read }) =>
        read ? $.evolve({ reads: (n) => n + 1 }) : $.model,
      Previewed: ({ relation }) => {
        const found = relationOf(relation);
        if (
          !found ||
          !snapshot?.operations.includes("runtime.execute") ||
          $.model.preview?.request.kind === "submitting"
        ) {
          return $.model;
        }
        return $.evolve({
          section: "data",
          preview: { relation, request: { kind: "submitting" } },
        }).run(
          Notebook.Execute.make({ target, code: query(found) }).pipe(
            Command.match({
              onSuccess: (run) => Message.AcceptedPreview({ relation, run }),
              onFailure: (error) => Message.RejectedPreview({ relation, error }),
            }),
          ),
        );
      },
      AcceptedPreview: ({ relation, run }) =>
        $.evolve({ preview: { relation, request: { kind: "accepted", run } } }),
      RejectedPreview: ({ relation, error }) =>
        $.evolve({
          preview: {
            relation,
            request: { kind: "rejected", message: error.detail ?? error.title },
          },
        }),
      DismissedPreview: () => $.evolve({ preview: null }),
      Inserted: ({ relation }) => {
        const found = relationOf(relation);
        if (!found || !snapshot?.operations.includes("notebook.edit")) {
          return $.model;
        }
        const id = EditPlan.cellId();
        return $.run(
          Notebook.Edit.make({
            target,
            read: Snapshot.read(snapshot),
            changes: [
              {
                kind: "create_cell",
                cell: { id, code: query(found) },
                ...Snapshot.placement(snapshot, $.props.selected),
              },
            ],
          }).pipe(
            Command.match({
              onSuccess: (accepted) => Message.AcceptedInsert({ cell: id, accepted }),
              onFailure: failed,
            }),
          ),
        );
      },
      AcceptedInsert: ({ cell, accepted }) => {
        const step = $.evolve({ inserted: cell }).emit(View.Events.Selected({ cell }));
        return snapshot?.operations.includes("notebook.save")
          ? step.run(
              Notebook.Save.make({ target, etag: accepted.document }).pipe(
                Command.match({
                  onSuccess: () => Component.noop,
                  onFailure: (error) =>
                    Message.FailedSave({ etag: accepted.document, error }),
                }),
              ),
            )
          : step;
      },
      OpenedCell: ({ cell }) =>
        $.run(
          Router.push(
            AppRoute,
            AppRoute.Workspace({
              params: target,
              search: { panes: "database,notebook", cell },
            }),
          ).pipe(Command.asNoop),
        ),
      FailedSave: ({ etag, error }) =>
        overtaken(error)
          ? $.model
          : $.send(SaveDecisionProvider, decide(target, etag, error)),
      Failed: ({ error }) => $.send(ToastProvider, notice(failure(error))),
    });
  },
  view: (h, model) => {
    const live = Notebook.ready(h.queries.notebook);
    const catalog = h.queries.catalog;
    if (!live) {
      return h.p.class("view-empty").children("Connecting to the database…");
    }
    if (!live.operations.includes("mori.sql.catalog")) {
      return h.p.class("view-empty").children("This document has no database catalog.");
    }
    if (!AsyncResult.isSuccess(catalog)) {
      return h.div
        .class("db")
        .children(
          h.p
            .class("db-empty")
            .children(
              AsyncResult.isInitial(catalog)
                ? "Reading the database schema…"
                : "Could not read the database schema.",
            ),
          !AsyncResult.isInitial(catalog) &&
            Button(h, { variant: "secondary", size: "sm" })
              .on("click", Message.Refreshed())
              .children("Retry"),
        );
    }

    const { dialect, version, schemas, relations } = catalog.value;
    const known = dialects.get(dialect);
    const requestedSchema = schemas.includes(model.schema) ? model.schema : "";
    const search = model.search.trim().toLowerCase();
    const shown = relations
      .filter(
        (relation) =>
          (requestedSchema === "" || relation.schema === requestedSchema) &&
          (!search ||
            [
              relation.schema + "." + relation.name,
              relation.kind,
              ...relation.columns.map((column) => column.name),
            ].some((value) => value.toLowerCase().includes(search))),
      )
      .sort((a, b) => a.schema.localeCompare(b.schema));
    const selected =
      shown.find((relation) => relation.reference === model.selected) ?? shown[0];
    const preview =
      model.preview?.relation === selected?.reference ? model.preview : null;
    const request = preview?.request;
    const revision = selected?.revision;
    const canExplore =
      revision !== undefined &&
      !!selected?.columns.length &&
      live.operations.includes("mori.sql.catalog.query");
    const sections: ReadonlyArray<typeof Section.Type> = selected?.definition
      ? Section.literals
      : ["data", "columns"];
    // A relation without a definition shows its rows in place of that section.
    const section = sections.includes(model.section) ? model.section : "data";
    const active =
      model.preview?.request.kind === "submitting" ||
      (request?.kind === "accepted" &&
        live.runs.some((run) => run.id === request.run && run.status !== "completed"));

    return h.div.class("db").children(
      h.header.class("db-toolbar").children(
        h.span
          .class("db-engine")
          .children(
            known && Logo(h, known.logo, 17),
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
          })
          .value(model.search)
          .on("input", ({ value }) => Message.Searched({ text: value })),
        h.select
          .class("md-input")
          .attr("aria-label", "Schema")
          .value(requestedSchema)
          .on("change", ({ value }) => Message.Filtered({ schema: value }))
          .children(
            h.option.attr("value", "").children("All schemas"),
            schemas.map((schema) =>
              h.option.key(schema).attr("value", schema).children(schema),
            ),
          ),
      ),
      h.div.class("db-body").children(
        h.nav
          .class("db-relations")
          .attr("aria-label", "Database relations")
          .children(
            shown.length === 0 &&
              h.p
                .class("db-empty")
                .children(
                  search ? "No matching relations." : "No relations in this schema.",
                ),
            schemas.map((schema) => {
              const items = shown.filter((relation) => relation.schema === schema);
              return (
                items.length > 0 &&
                h.section.key(schema).children(
                  h.h3.children(schema),
                  items.map((item) =>
                    h.button
                      .key(item.reference)
                      .attrs({
                        type: "button",
                        "aria-pressed":
                          selected?.reference === item.reference ? "true" : "false",
                      })
                      .on("click", Message.Selected({ relation: item.reference }))
                      .children(
                        Icon(h, item.kind === "table" ? "server" : "code", 14),
                        h.span.children(item.name),
                        h.small.children(item.kind),
                      ),
                  ),
                )
              );
            }),
          ),
        selected &&
          h.section
            .key(selected.reference)
            .class("db-detail")
            .children(
              h.header
                .class("db-relation-head")
                .children(h.h2.children(selected.name), Tag(h).children(selected.kind)),
              h.code.class("db-reference").children(selected.reference),
              Tabs(h, {
                props: {
                  value: section,
                  // The rows stay drawn while hidden, so their sort, filters and scroll survive a look at the columns.
                  tabs: sections.map((value) => ({
                    value,
                    keepMounted: value === "data",
                  })),
                },
                onEmit: {
                  Selected: ({ value }) => Message.ChoseSection({ section: value }),
                },
                view: (tabs) =>
                  tabs.root(h.div.class("db-sections")).children(
                    h.div.class("db-bar").children(
                      tabs
                        .list(
                          h.div
                            .class("db-tabs")
                            .attr("aria-label", "Relation sections"),
                        )
                        .children(
                          tabs
                            .tab({ element: h.button.class("db-tab"), value: "data" })
                            .children("Data"),
                          tabs
                            .tab({
                              element: h.button.class("db-tab"),
                              value: "columns",
                            })
                            .children(
                              "Columns",
                              h.small.children(String(selected.columns.length)),
                            ),
                          selected.definition &&
                            tabs
                              .tab({
                                element: h.button.class("db-tab"),
                                value: "definition",
                              })
                              .children("Definition"),
                        ),
                      h.div.class("db-actions").children(
                        live.operations.includes("runtime.execute") &&
                          Button(h, { variant: "secondary", size: "sm" })
                            .attrs({
                              title:
                                "Run a query for the first 100 rows, to download them or copy their SQL.",
                            })
                            .disabled(h.isRunning(Notebook.Execute) || active)
                            .on(
                              "click",
                              Message.Previewed({ relation: selected.reference }),
                            )
                            .children(Icon(h, "play", 14), "Preview rows"),
                        live.operations.includes("notebook.edit") &&
                          Button(h, { variant: "secondary", size: "sm" })
                            .disabled(h.isRunning(Notebook.Edit))
                            .on(
                              "click",
                              Message.Inserted({ relation: selected.reference }),
                            )
                            .children(Icon(h, "plus", 14), "Insert query"),
                        model.inserted &&
                          Button(h, { variant: "quiet", size: "sm" })
                            .on("click", Message.OpenedCell({ cell: model.inserted }))
                            .children("Open query cell", Icon(h, "arrow-right", 14)),
                      ),
                    ),
                    tabs
                      .panel({ element: h.div.class("db-panel"), value: "data" })
                      ?.children(
                        request
                          ? ScratchResult(h, {
                              key:
                                request.kind === "accepted"
                                  ? request.run
                                  : request.kind,
                              props: {
                                target: View.target(h.props),
                                request,
                                observation: scratchObservation(live, request),
                                connected: true,
                                operations: live.operations,
                                label: "Preview · first 100 rows",
                                after: h.props.selected,
                              },
                              onEmit: {
                                Dismissed: () => Message.DismissedPreview(),
                                AddedQuery: ({ cell, accepted }) =>
                                  Message.AcceptedInsert({ cell, accepted }),
                              },
                            })
                          : canExplore && revision !== undefined
                            ? // While the catalog is read again after a run, the grid
                              // keeps its rows. Each completed read reads them again.
                              RelationTable(h, {
                                key: JSON.stringify([
                                  selected.reference,
                                  selected.columns,
                                ]),
                                props: {
                                  target: View.target(h.props),
                                  label: selected.name,
                                  data: {
                                    revision: Relations.Revision.make(
                                      JSON.stringify([revision, model.reads]),
                                    ),
                                    columns: selected.columns,
                                    rows: null,
                                    source: {
                                      kind: "catalog",
                                      reference: selected.reference,
                                      revision,
                                    },
                                  },
                                },
                              })
                            : h.p
                                .class("db-empty")
                                .children(
                                  live.operations.includes("runtime.execute")
                                    ? "Preview rows runs a query for this relation's first 100 rows."
                                    : "This host doesn't read a relation's rows.",
                                ),
                      ),
                    tabs
                      .panel({ element: h.div.class("db-panel"), value: "columns" })
                      ?.children(Columns(h, selected)),
                    selected.definition &&
                      tabs
                        .panel({
                          element: h.div.class("db-panel db-definition"),
                          value: "definition",
                        })
                        ?.children(
                          h.div.class("md-code").children(
                            CodeTokens(h, {
                              key: selected.reference,
                              props: { code: selected.definition, language: "sql" },
                            }),
                          ),
                        ),
                  ),
              }),
            ),
      ),
    );
  },
});
