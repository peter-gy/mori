/**
 * Browses the current schema and runs relation previews in a SQL notebook.
 *
 * The view opens on the relations alone and reads no rows. A relation opens beside them,
 * or in their place in a narrow pane, where a button leads back. The address names the
 * open relation, so the browser's Back and a reload find it too.
 *
 * @module
 */
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Tabs, ToastProvider } from "effect/ui/kit";
import { Html, HtmlCommand } from "effect/ui/html";
import { Button, Icon, IconButton, Tag } from "@mori/design";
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
import { Left, RelationTree } from "./RelationTree.ts";
import "./database.css";

/** The sections of a relation: its rows, its column metadata, and its definition. */
const Section = Schema.Literals(["data", "columns", "definition"]);

const Message = UiSchema.TaggedEnum({
  ChoseSection: { section: Schema.String },
  Selected: { relation: Schema.String },
  Closed: {},
  /** The view went from one relation to another, or to the list with null. */
  Went: { from: Schema.NullOr(Schema.String), to: Schema.NullOr(Schema.String) },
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

/** Leads from a relation back to the list, in a pane too narrow for both. */
const BackButton = Html.ref("BackButton", "button");

const Def = Html.component({
  name: "DatabaseView",
  props: View.Props,
  events: View.Events,
  model: Schema.Struct({
    section: Section,
    /** The last return from a relation to the list, or null while one is open. */
    left: Schema.NullOr(Left),
    /** Counts the returns. */
    returns: Schema.Number,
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
    left: null,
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
    section: "data",
    left: null,
    returns: 0,
    refresh: 0,
    reads: 0,
    preview: null,
    inserted: null,
  }),
  onPropsChange: ({ place = null }, { place: previous = null }) =>
    place === previous ? undefined : Message.Went({ from: previous, to: place }),
  update: ($, message) => {
    const target = View.target($.props);
    const snapshot = Notebook.ready($.queries.notebook);
    const relationOf = (reference: string) =>
      AsyncResult.isSuccess($.queries.catalog)
        ? $.queries.catalog.value.relations.find((item) => item.reference === reference)
        : undefined;
    const failed = (error: Notebook.OperationFailed) => Message.Failed({ error });

    return Message.match(message, {
      ChoseSection: ({ section }) => {
        const chosen = Section.literals.find((item) => item === section);
        return chosen === undefined ? $.model : $.evolve({ section: chosen });
      },
      Selected: ({ relation }) => $.emit(View.Events.Placed({ place: relation })),
      Closed: () => $.emit(View.Events.Placed({ place: null })),
      Went: ({ from, to }) => {
        const returns = $.model.returns + 1;
        const step = $.evolve({
          preview: null,
          inserted: null,
          returns,
          left: to === null && from !== null ? { relation: from, id: returns } : null,
        });
        return to === null
          ? step
          : // Only a narrow pane, which puts the relation in the list's place, has the
            // button that takes the focus.
            step.run(HtmlCommand.focus(BackButton, () => Component.noop));
      },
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
    const selected = relations.find(({ reference }) => reference === h.props.place);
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

    return h.div
      .class("db")
      .attr("data-open", selected === undefined ? undefined : "")
      .children(
        RelationTree(h, {
          props: {
            dialect,
            version,
            schemas,
            relations,
            selected: selected?.reference ?? null,
            left: model.left,
          },
          onEmit: {
            Selected: ({ relation }) => Message.Selected({ relation }),
            Refreshed: () => Message.Refreshed(),
          },
        }),
        selected &&
          h.section
            .key(selected.reference)
            .class("db-detail")
            .attr("aria-label", selected.name)
            .children(
              h.header
                .class("db-relation-head")
                .children(
                  IconButton(h, { label: "All relations", icon: "arrow-right" })
                    .class("db-back")
                    .ref(BackButton)
                    .on("click", Message.Closed()),
                  h.h2.children(selected.name),
                  Tag(h).children(selected.kind),
                  IconButton(h, { label: "Close relation", icon: "close" })
                    .class("db-close")
                    .on("click", Message.Closed()),
                ),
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
      );
  },
});
