/** An interactive notebook result table backed by an immutable relation. @module */
import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Button } from "@mori/design";
import * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import * as Notebook from "@mori/view/Notebook";
import * as Table from "@mori/view/Table";
import { Cause, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Viewport from "./relationViewport.ts";
import { ObserveColumns, OverviewCard, OverviewTrigger } from "./RelationOverview.ts";
import "./relation-table.css";

const Active = Schema.Struct({ row: Schema.Number, column: Schema.Number });
type Active = typeof Active.Type;
const Operator = Schema.Literals([
  "contains",
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "is_null",
  "not_null",
]);
type Operator = typeof Operator.Type;

const RelationTableProps = Schema.Struct({
  target: Notebook.Target,
  sqlSelection: Schema.optionalKey(
    Schema.Struct({
      after: Schema.NullOr(Schema.String),
      editable: Schema.Boolean,
    }),
  ),
  data: Table.Data,
  startOverview: Schema.optionalKey(Schema.Boolean),
  label: Schema.String,
});

const RelationTableModel = Schema.Struct({
  offset: Schema.Number,
  height: Schema.Number,
  total: Schema.NullOr(Schema.Number),
  catalogTotal: Schema.NullOr(Schema.Number),
  jump: Viewport.Jump,
  rowInput: Schema.String,
  search: Schema.String,
  filters: Schema.Array(Relations.Filter),
  sort: Schema.Array(Relations.Sort),
  columns: Schema.Array(Schema.Number),
  showColumns: Schema.Boolean,
  showExport: Schema.Boolean,
  showSql: Schema.Boolean,
  summary: Schema.NullOr(Schema.Number),
  summaryFromOverview: Schema.Boolean,
  showOverview: Schema.Boolean,
  visibleProfiles: Schema.Array(Schema.Number),
  operator: Operator,
  literal: Schema.String,
  active: Schema.NullOr(Active),
  selected: Schema.Array(Schema.Number),
  gridFocused: Schema.Boolean,
  attempt: Schema.Number,
  notice: Schema.String,
  download: Schema.NullOr(Schema.File),
});

type RelationTableModel = typeof RelationTableModel.Type;

const RelationTableMessage = UiSchema.TaggedEnum({
  ChangedSearch: { value: Schema.String },
  ToggledColumns: {},
  ToggledExport: {},
  ToggledSql: {},
  OpenedExport: {},
  CopiedSql: {},
  RequestedSqlCopy: {},
  RequestedQueryCell: {},
  AddedQueryCell: { cell: Schema.String, accepted: Notebook.Accepted },
  ToggledColumn: { column: Schema.Number },
  ToggledSummary: {
    column: Schema.Number,
    overview: Schema.optionalKey(Schema.Boolean),
  },
  ToggledOverview: {},
  VisibleProfiles: { columns: Schema.Array(Schema.Number) },
  ClosedSummary: {},
  ChangedOperator: { value: Schema.String },
  ChangedLiteral: { value: Schema.String },
  SubmittedFilter: {},
  PickedFilters: { filters: Schema.Array(Relations.Filter) },
  RemovedFilter: { index: Schema.Number },
  CycledSort: { column: Schema.Number },
  RequestedRow: { offset: Schema.Number },
  ScrolledGrid: { offset: Schema.Number, height: Schema.Number, jump: Schema.Number },
  ReceivedRows: {},
  ChangedJumpInput: { value: Schema.String },
  SubmittedJump: {},
  FocusedGrid: {},
  BlurredGrid: {},
  ClickedCell: Active.fields,
  MovedCell: Active.fields,
  ToggledRow: { row: Schema.Number },
  ToggledVisibleRows: { rows: Schema.Array(Schema.Number) },
  RequestedCopy: {},
  RequestedExport: { format: Table.ExportFormat },
  CancelledExport: {},
  SucceededCopy: {},
  SucceededExport: { file: Schema.NullOr(Schema.File) },
  FailedDelivery: { message: Schema.String },
  RetriedRead: {},
});

type RelationTableMessage = typeof RelationTableMessage.Type;

const pageSize = (columns: number) =>
  Math.max(16, Math.min(50, Math.floor(3000 / Math.max(1, columns))));

const filtersOf = (model: RelationTableModel) => ({
  search: model.search,
  filters: model.filters,
});

function pageQuery(model: RelationTableModel, offset = model.offset): Table.PageQuery {
  const request = {
    kind: "page" as const,
    offset,
    limit: pageSize(model.columns.length),
    sort: model.sort,
    ...filtersOf(model),
  };
  return model.columns.length === 0 ? request : { ...request, columns: model.columns };
}

const profileArgs = (
  props: typeof RelationTableProps.Type,
  model: RelationTableModel,
  column: number,
) => ({
  target: props.target,
  source: props.data.source,
  query: { kind: "profile" as const, column, ...filtersOf(model) },
  attempt: model.attempt,
});

const sqlSelection = (model: RelationTableModel): Relations.ExportSelection => ({
  ...filtersOf(model),
  columns: model.columns,
  sort: model.sort,
});

const cleared = (model: RelationTableModel) => ({
  offset: 0,
  total: null,
  jump: { row: 0, id: model.jump.id + 1 },
  active: null,
  selected: [],
  notice: "",
});

const overscan = 4;

function rowRange(model: RelationTableModel, total: number) {
  return {
    start: Math.max(0, model.offset - overscan),
    end: Math.min(
      total,
      model.offset + Viewport.visibleRows(model.height) + overscan + 1,
    ),
  };
}

function blockOffsets(model: RelationTableModel, total: number) {
  const { start, end } = rowRange(model, total);
  const size = pageSize(model.columns.length);
  const first = Math.floor(start / size) * size;
  const last = Math.min(Math.max(0, total - 1), end + size - 1);
  const offsets = [first];
  for (let offset = first + size; offset <= last; offset += size) {
    offsets.push(offset);
  }
  return offsets;
}
const Grid = Html.ref("RelationGrid", "div");
const FilterOperator = Html.ref("RelationFilterOperator", "select");
const SummaryTrigger = Html.ref("RelationSummaryTrigger", "button");

const LinkDownload = Mount.make(
  "LinkDownload",
  { args: { file: Schema.File } },
  (node: HTMLAnchorElement, { file }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const url = URL.createObjectURL(file);
        node.href = url;
        return url;
      }),
      (url) => Effect.sync(() => URL.revokeObjectURL(url)),
    ).pipe(Effect.andThen(Effect.never)),
);

const operators: Record<Operator, string> = {
  contains: "contains",
  eq: "equals",
  ne: "does not equal",
  lt: "less than",
  lte: "at most",
  gt: "greater than",
  gte: "at least",
  is_null: "is null",
  not_null: "is not null",
};

const comparisons = ["eq", "ne", "lt", "lte", "gt", "gte"] as const;
const nullable = ["is_null", "not_null"] as const;

function columnKind(type: string) {
  if (/^BOOL(?:EAN)?$/i.test(type)) {
    return "boolean";
  }
  if (/^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER|[0-9]+)?|LONG)$/i.test(type)) {
    return "integer";
  }
  if (/^(?:NUMERIC|NUMBER|DECIMAL|REAL|DOUBLE|FLOAT)(?:$|[\s(0-9])/i.test(type)) {
    return "number";
  }
  if (/^DATE$/i.test(type)) {
    return "date";
  }
  if (/^(?:TIMESTAMP|DATETIME|TIME)/i.test(type)) {
    return "time";
  }
  return "text";
}

function allowed(kind: ReturnType<typeof columnKind>): ReadonlyArray<Operator> {
  if (kind === "text") {
    return ["contains", "eq", "ne", ...nullable];
  }
  if (kind === "boolean") {
    return ["eq", "ne", ...nullable];
  }
  return [...comparisons, ...nullable];
}

function draftedFilter(
  column: number,
  model: RelationTableModel,
  type: string,
): Relations.Filter | null {
  const { operator: op, literal } = model;
  if (op === "is_null" || op === "not_null") {
    return { column, op };
  }
  const kind = columnKind(type);
  const value = kind === "text" ? literal : literal.trim();
  if (
    (op === "contains" && value.length === 0) ||
    (kind === "integer" && !/^[+-]?\d+$/.test(value)) ||
    (kind === "number" &&
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) ||
    (kind === "boolean" && value !== "true" && value !== "false") ||
    ((kind === "date" || kind === "time") && value.length === 0)
  ) {
    return null;
  }
  return { column, op, value };
}

function addedFilters(
  current: ReadonlyArray<Relations.Filter>,
  filters: ReadonlyArray<Relations.Filter>,
) {
  const newFilters = filters.filter(
    (filter) =>
      !current.some(
        (item) =>
          item.column === filter.column &&
          item.op === filter.op &&
          ("value" in item ? item.value : null) ===
            ("value" in filter ? filter.value : null),
      ),
  );
  return newFilters.length && current.length + newFilters.length <= 32
    ? [...current, ...newFilters]
    : current;
}

const rowNumbers = new Intl.NumberFormat();
const count = (value: number) => rowNumbers.format(value);
const display = (cell: string | null) => cell ?? "NULL";
// A line break would make the row taller than the fixed height the viewport assumes.
const singleLine = (cell: string | null) => display(cell).replaceAll(/\r\n?|\n/g, "↵");
function columnLabels(columns: ReadonlyArray<Relations.Column>) {
  const names = new Map<string, number>();
  for (const { name } of columns) {
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return columns.map(({ name }, index) =>
    name === ""
      ? `Column ${index + 1}`
      : (names.get(name) ?? 0) > 1
        ? `${name} (${index + 1})`
        : name,
  );
}

const RelationTableDef = Html.component({
  name: "RelationTable",
  props: RelationTableProps,
  model: RelationTableModel,
  message: RelationTableMessage,
  restore: (model) => ({
    ...model,
    download: null,
    notice: "",
    gridFocused: false,
    jump: { ...model.jump, row: model.offset },
  }),
  events: UiSchema.TaggedEnum({
    AddedQueryCell: { cell: Schema.String, accepted: Notebook.Accepted },
  }),
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props, model }) =>
        model.showSql && props.sqlSelection?.editable ? props.target : undefined,
      restore: false,
    },
    sql: {
      query: Table.SelectionQuery,
      args: ({ props, model }) => {
        const { source } = props.data;
        return model.showSql && props.sqlSelection && source.kind === "host"
          ? {
              target: props.target,
              execution: source.execution,
              revision: source.revision,
              selection: sqlSelection(model),
            }
          : undefined;
      },
      debounce: "140 millis",
      dropPrevious: true,
      restore: false,
    },
    rows: {
      queryMany: Table.Read,
      args: ({ props, model }) =>
        blockOffsets(model, model.total ?? props.data.rows ?? 0).map((offset) => ({
          target: props.target,
          source: props.data.source,
          query: pageQuery(model, offset),
          attempt: model.attempt,
        })),
      debounce: "80 millis",
      onChange: () => RelationTableMessage.ReceivedRows(),
      restore: false,
    },
    profile: {
      query: Table.Read,
      args: ({ props, model }) =>
        model.summary === null ? undefined : profileArgs(props, model, model.summary),
      debounce: "140 millis",
      dropPrevious: true,
      restore: false,
    },
    overview: {
      queryMany: Table.Read,
      args: ({ props, model }) =>
        model.showOverview
          ? model.visibleProfiles.map((column) => profileArgs(props, model, column))
          : [],
      debounce: "140 millis",
      restore: false,
    },
  },
});

type Blocks = Component.KeyedResults<typeof Table.Read>;

function loadedPage(result: Blocks[number]["result"]) {
  return AsyncResult.isSuccess(result) &&
    !result.waiting &&
    result.value.kind === "page"
    ? result.value
    : null;
}

function visibleData(blocks: Blocks, model: RelationTableModel, total: number) {
  const { start, end } = rowRange(model, total);
  const pages = blocks.flatMap(({ result }) => loadedPage(result) ?? []);
  return Array.from({ length: Math.max(0, end - start) }, (_, position) => {
    const index = start + position;
    const page = pages.find(
      ({ offset, rows }) => index >= offset && index < offset + rows.length,
    );
    return { index, cells: page?.rows[index - page.offset] };
  });
}

type VisibleData = ReturnType<typeof visibleData>;

function selectedWindow(model: RelationTableModel, rows: VisibleData) {
  const end = model.offset + Viewport.visibleRows(model.height);
  return rows.flatMap(({ index, cells }) =>
    cells && index >= model.offset && index < end ? [index] : [],
  );
}

function destination(model: RelationTableModel, total: number, row: number) {
  const last = Math.max(0, total - Math.floor(model.height / Viewport.rowHeight));
  const offset = Math.min(row, Math.max(0, total - 1), last);
  return {
    offset,
    jump: { row: offset, id: model.jump.id + 1 },
    selected: [],
    notice: "",
  };
}

const loadedProfile = (
  result: AsyncResult.AsyncResult<Relations.Result, Table.Unavailable>,
) =>
  AsyncResult.isSuccess(result) && !result.waiting && result.value.kind === "profile"
    ? result.value
    : null;

const toggleRow = (selected: ReadonlyArray<number>, row: number) =>
  selected.includes(row) ? selected.filter((item) => item !== row) : [...selected, row];

const failureMessage = (error: Table.Unavailable) =>
  RelationTableMessage.FailedDelivery({ message: error.message });

const readFailure = (cause: Cause.Cause<Table.Unavailable>, fallback: string) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => fallback,
    onSome: (error) => error.message,
  });

const loadedSql = <E>(result: AsyncResult.AsyncResult<Sql.SelectionQuery, E>) =>
  AsyncResult.isSuccess(result) && !result.waiting ? result.value : null;

const update = RelationTableDef.update(($, message) => {
  const { model, props } = $;
  switch (message._tag) {
    case "ChangedSearch":
      return $.evolve({ ...cleared(model), search: message.value });
    case "ToggledExport":
      return $.evolve({ showExport: !model.showExport });
    case "OpenedExport":
      return $.evolve({ showExport: true });
    case "ToggledSql":
      return $.evolve({ showSql: !model.showSql, notice: "" });
    case "RequestedSqlCopy": {
      const query = loadedSql($.queries.sql);
      return query?.kind === "sql"
        ? $.run(
            Table.Copy.make({ value: query.sql }).pipe(
              Command.match({
                onSuccess: () => RelationTableMessage.CopiedSql(),
                onFailure: failureMessage,
              }),
            ),
          )
        : model;
    }
    case "CopiedSql":
      return $.evolve({ notice: "SQL copied to clipboard." });
    case "RequestedQueryCell": {
      const snapshot = Notebook.ready($.queries.notebook);
      const query = loadedSql($.queries.sql);
      if (
        !props.sqlSelection?.editable ||
        !snapshot?.operations.includes("notebook.edit") ||
        query?.kind !== "sql"
      ) {
        return model;
      }
      const { id, changes } = Notebook.create(
        snapshot,
        query.code,
        props.sqlSelection.after,
      );
      return $.run(
        Notebook.Edit.make({ target: props.target, changes }).pipe(
          Command.match({
            onSuccess: (accepted) =>
              RelationTableMessage.AddedQueryCell({ cell: id, accepted }),
            onFailure: (error) =>
              RelationTableMessage.FailedDelivery({
                message: error.detail ?? error.title,
              }),
          }),
        ),
      );
    }
    case "AddedQueryCell":
      return $.evolve({ notice: "Query cell added." }).emit(message);
    case "ToggledColumns":
      return $.evolve({ showColumns: !model.showColumns });
    case "ToggledColumn": {
      const hidden = model.columns.includes(message.column);
      if (hidden && model.columns.length === 1) {
        return model;
      }
      const columns = hidden
        ? model.columns.filter((column) => column !== message.column)
        : [...model.columns, message.column].sort((a, b) => a - b);
      return $.evolve({ ...cleared(model), columns });
    }
    case "ToggledOverview":
      return $.evolve({ showOverview: !model.showOverview, visibleProfiles: [] });
    case "VisibleProfiles":
      return model.showOverview
        ? $.evolve({ visibleProfiles: message.columns })
        : model;
    case "ToggledSummary":
      return model.summary === message.column
        ? $.evolve({ summary: null })
        : $.evolve({
            summary: message.column,
            summaryFromOverview: message.overview === true,
            literal: "",
            operator: allowed(columnKind(props.data.columns[message.column].type))[0],
          }).run(HtmlCommand.Focus.make({ ref: FilterOperator }).pipe(Command.asNoop));
    case "ClosedSummary": {
      const column = model.summary;
      const ref =
        column !== null && model.summaryFromOverview && model.showOverview
          ? OverviewTrigger.at(column)
          : column !== null && model.columns.includes(column)
            ? SummaryTrigger.at(column)
            : Grid;
      return $.evolve({ summary: null }).run(
        HtmlCommand.Focus.make({ ref, options: { preventScroll: true } }).pipe(
          Command.asNoop,
        ),
      );
    }
    case "ChangedOperator": {
      if (model.summary === null) {
        return model;
      }
      const operator = allowed(columnKind(props.data.columns[model.summary].type)).find(
        (op) => op === message.value,
      );
      return operator === undefined ? model : $.evolve({ operator });
    }
    case "ChangedLiteral":
      return $.evolve({ literal: message.value });
    case "SubmittedFilter": {
      if (model.summary === null) {
        return model;
      }
      const filter = draftedFilter(
        model.summary,
        model,
        props.data.columns[model.summary].type,
      );
      if (filter === null) {
        return model;
      }
      const filters = addedFilters(model.filters, [filter]);
      return filters === model.filters
        ? model
        : $.evolve({ ...cleared(model), filters, literal: "" });
    }
    case "PickedFilters": {
      const filters = addedFilters(model.filters, message.filters);
      return filters === model.filters
        ? model
        : $.evolve({ ...cleared(model), filters });
    }
    case "RemovedFilter":
      return $.evolve({
        ...cleared(model),
        filters: model.filters.filter((_, i) => i !== message.index),
      });
    case "CycledSort": {
      const key = model.sort.find((sort) => sort.column === message.column);
      if (key === undefined && model.sort.length === 16) {
        return model;
      }
      const sort: ReadonlyArray<Relations.Sort> =
        key === undefined
          ? [...model.sort, { column: message.column, direction: "asc" }]
          : key.direction === "asc"
            ? model.sort.map((sort) =>
                sort.column === message.column ? { ...sort, direction: "desc" } : sort,
              )
            : model.sort.filter((sort) => sort.column !== message.column);
      return $.evolve({ ...cleared(model), sort });
    }
    case "ReceivedRows": {
      const total = $.queries.rows.flatMap(({ result }) => loadedPage(result) ?? [])[0]
        ?.total;
      if (total === undefined || model.total === total) {
        return model;
      }
      const counts =
        props.data.source.kind === "catalog" && !model.search && !model.filters.length
          ? { total, catalogTotal: total }
          : { total };
      if (model.offset >= total && model.offset !== 0) {
        return $.evolve({
          ...destination(model, total, model.offset),
          ...counts,
          active: null,
        });
      }
      return $.evolve(counts);
    }
    case "ScrolledGrid": {
      if (message.jump !== model.jump.id) {
        return model;
      }
      const { offset, height } = message;
      const end = offset + Viewport.visibleRows(height);
      const inView = (row: number) => row >= offset && row < end;
      return $.evolve({
        offset,
        height,
        active: model.active && inView(model.active.row) ? model.active : null,
        selected: model.selected.filter(inView),
      });
    }
    case "ChangedJumpInput":
      return $.evolve({ rowInput: message.value });
    case "SubmittedJump": {
      const row = Number(model.rowInput);
      if (
        model.total === null ||
        !Number.isSafeInteger(row) ||
        row < 1 ||
        row > model.total
      ) {
        return $.evolve({ notice: "Enter a row number in the result range." });
      }
      return $.evolve({
        ...destination(model, model.total, row - 1),
        rowInput: "",
        active: { row: row - 1, column: 0 },
      });
    }
    case "RequestedRow": {
      const total = model.total ?? 0;
      const row = Math.max(0, Math.min(total - 1, message.offset));
      return $.evolve({
        ...destination(model, total, row),
        active: model.gridFocused ? { row, column: model.active?.column ?? 0 } : null,
      });
    }
    case "FocusedGrid":
      return $.evolve({
        gridFocused: true,
        active: model.active ?? { row: model.offset, column: 0 },
      });
    case "BlurredGrid":
      return $.evolve({ gridFocused: false });
    case "ClickedCell":
      return $.evolve({
        active: { row: message.row, column: message.column },
        notice: "",
      }).run(
        HtmlCommand.Focus.make({ ref: Grid, options: { preventScroll: true } }).pipe(
          Command.asNoop,
        ),
      );
    case "MovedCell": {
      const fullRows = Math.max(1, Math.floor(model.height / Viewport.rowHeight));
      const offset = Math.min(model.offset, message.row);
      const anchor = Math.max(offset, message.row - fullRows + 1);
      const active = { row: message.row, column: message.column };
      return anchor === model.offset
        ? $.evolve({ active, notice: "" })
        : $.evolve({ ...destination(model, model.total ?? 0, anchor), active });
    }
    case "ToggledRow":
      return $.evolve({ selected: toggleRow(model.selected, message.row), notice: "" });
    case "ToggledVisibleRows":
      return $.evolve({
        selected: message.rows.every((row) => model.selected.includes(row))
          ? []
          : message.rows,
        notice: "",
      });
    case "RequestedCopy": {
      const visible = visibleData($.queries.rows, model, model.total ?? 0);
      const rows = visible.flatMap(({ index, cells }) =>
        cells && model.selected.includes(index) ? [cells] : [],
      );
      const cell =
        model.active === null
          ? undefined
          : visible.find(({ index }) => index === model.active?.row)?.cells?.[
              model.active.column
            ];
      if (rows.length === 0 && cell === undefined) {
        return model;
      }
      const value =
        rows.length > 0
          ? Table.selectedRows(
              model.columns.map((column) => props.data.columns[column].name),
              rows,
            )
          : display(cell ?? null);
      return $.evolve({ notice: "" }).run(
        Table.Copy.make({ value }).pipe(
          Command.match({
            onSuccess: () => RelationTableMessage.SucceededCopy(),
            onFailure: failureMessage,
          }),
        ),
      );
    }
    case "RequestedExport":
      return $.evolve({ notice: "", download: null }).run(
        Table.Deliver.make({
          target: props.target,
          source: props.data.source,
          columns: props.data.columns,
          query: pageQuery(model),
          label: props.label,
          format: message.format,
        }).pipe(
          Command.match({
            onSuccess: (file) => RelationTableMessage.SucceededExport({ file }),
            onFailure: failureMessage,
          }),
        ),
      );
    case "CancelledExport":
      return $.evolve({ notice: "Export cancellation requested." }).run(
        Command.interrupt(Table.Deliver),
      );
    case "SucceededCopy":
      return $.evolve({ notice: "Copied to clipboard." });
    case "SucceededExport":
      return $.evolve({
        download: message.file,
        notice: message.file ? "Export ready to download." : "Export saved.",
      });
    case "FailedDelivery":
      return $.evolve({ notice: message.message });
    case "RetriedRead":
      return $.evolve({ attempt: model.attempt + 1 });
  }
});

const ProfileView = RelationTableDef.fragment(
  (h, column: number, name: string, model: RelationTableModel) => {
    const info = h.props.data.columns[column];
    const kind = columnKind(info.type);
    const result = h.queries.profile;
    const profile = loadedProfile(result);
    const bins = profile?.bins;
    const maxBin = bins?.reduce((max, bin) => Math.max(max, bin.count), 1) ?? 1;
    const maxValue = profile?.top[0]?.count ?? 1;
    const filter = draftedFilter(column, model, info.type);
    const filterable = (filters: ReadonlyArray<Relations.Filter>) =>
      addedFilters(model.filters, filters) !== model.filters;
    const button = (message: RelationTableMessage, disabled = false) =>
      Button(h, { variant: "secondary", size: "sm" })
        .attrs({ type: "button" })
        .disabled(disabled)
        .on("click", message);
    return h.section
      .class("relation-profile")
      .on(
        "keydown",
        ({ key, composing }) =>
          key === "Escape" && !composing
            ? RelationTableMessage.ClosedSummary()
            : undefined,
        { preventDefault: true },
      )
      .attrs({
        id: h.id("summary"),
        "aria-label": `Summary of ${name}`,
        "aria-busy":
          profile === null && !AsyncResult.isFailure(result) ? "true" : undefined,
      })
      .children(
        h.div
          .class("relation-profile-title")
          .children(
            h.strong.children(name),
            h.span.children(info.type),
            button(RelationTableMessage.ClosedSummary()).children("Close"),
          ),
        h.form
          .class("relation-filter")
          .on("submit", RelationTableMessage.SubmittedFilter(), {
            preventDefault: true,
          })
          .children(
            h.select
              .ref(FilterOperator)
              .attrs({ "aria-label": `Filter operator for ${name}` })
              .value(model.operator)
              .on("change", ({ value }) =>
                RelationTableMessage.ChangedOperator({ value }),
              )
              .children(
                allowed(kind).map((op) =>
                  h.option.key(op).attrs({ value: op }).children(operators[op]),
                ),
              ),
            model.operator !== "is_null" &&
              model.operator !== "not_null" &&
              (kind === "boolean"
                ? h.select
                    .attrs({ "aria-label": `Filter value for ${name}` })
                    .value(model.literal)
                    .on("change", ({ value }) =>
                      RelationTableMessage.ChangedLiteral({ value }),
                    )
                    .children(
                      h.option.attrs({ value: "" }).children("Choose a value"),
                      h.option.attrs({ value: "true" }).children("true"),
                      h.option.attrs({ value: "false" }).children("false"),
                    )
                : h.input
                    .attrs({
                      "aria-label": `Filter value for ${name}`,
                      type: kind === "date" ? "date" : "text",
                      inputmode:
                        kind === "integer" || kind === "number" ? "decimal" : undefined,
                      maxlength: "4096",
                      placeholder: kind === "time" ? "YYYY-MM-DD HH:MM:SS" : "Value",
                    })
                    .value(model.literal)
                    .on("input", ({ value }) =>
                      RelationTableMessage.ChangedLiteral({ value }),
                    )),
            Button(h, { variant: "secondary", size: "sm" })
              .attrs({ type: "submit" })
              .disabled(filter === null || !filterable([filter]))
              .children("Add filter"),
          ),
        profile === null
          ? AsyncResult.isFailure(result)
            ? h.div
                .class("relation-error")
                .children(
                  h.p
                    .attr("role", "status")
                    .children(
                      readFailure(result.cause, "Could not load the column summary."),
                    ),
                  button(RelationTableMessage.RetriedRead()).children("Retry summary"),
                )
            : h.p.attr("role", "status").children("Loading summary…")
          : [
              h.dl.class("relation-stats").children(
                [
                  ["Rows", count(profile.total)],
                  ["Distinct", count(profile.distinct)],
                  ["Null", count(profile.nulls)],
                  ["Min", display(profile.min)],
                  ["Max", display(profile.max)],
                ].map(([label, value]) =>
                  h.div
                    .key(label)
                    .children(
                      h.dt.children(label),
                      h.dd.attr("title", value).children(value),
                    ),
                ),
              ),
              bins !== undefined &&
                bins.length > 0 &&
                h.div
                  .class("relation-histogram")
                  .attrs({ role: "group", "aria-label": `${name} histogram` })
                  .children(
                    bins.map(({ low, high, count: frequency }, index) => {
                      const last = index === bins.length - 1;
                      const filters: ReadonlyArray<Relations.Filter> = [
                        { column, op: "gte", value: low },
                        { column, op: last ? "lte" : "lt", value: high },
                      ];
                      const label = `${low} to ${high}${last ? "" : " exclusive"}, ${count(frequency)} rows`;
                      return h.button
                        .key(String(index))
                        .attrs({ type: "button", "aria-label": label, title: label })
                        .disabled(frequency === 0 || !filterable(filters))
                        .on("click", RelationTableMessage.PickedFilters({ filters }))
                        .children(
                          h.span.style({ height: `${(100 * frequency) / maxBin}%` }),
                        );
                    }),
                  ),
              !bins?.length &&
                profile.top.length > 0 &&
                h.ul
                  .class("relation-values")
                  .attr("aria-label", `Most frequent values in ${name}`)
                  .children(
                    profile.top.map(({ value, count: frequency }) => {
                      const filters: ReadonlyArray<Relations.Filter> = [
                        { column, op: "eq", value },
                      ];
                      return h.li.key(value).children(
                        h.button
                          .attrs({
                            type: "button",
                            title: value,
                            "aria-label": `Filter ${name} by ${value || "empty string"}, ${count(frequency)} rows`,
                          })
                          .disabled(value.length > 4096 || !filterable(filters))
                          .on("click", RelationTableMessage.PickedFilters({ filters }))
                          .children(
                            h.span
                              .class("relation-value-bar")
                              .style({ width: `${(100 * frequency) / maxValue}%` }),
                            h.span.class("relation-value").children(value || '""'),
                            h.span
                              .class("relation-frequency")
                              .children(count(frequency)),
                          ),
                      );
                    }),
                  ),
            ],
      );
  },
);

function gridKey(
  key: Html.KeyPayload,
  model: RelationTableModel,
  rows: VisibleData,
): RelationTableMessage | undefined {
  const total = model.total ?? 0;
  if (!model.gridFocused || key.composing || key.alt || total === 0) {
    return undefined;
  }
  const active = model.active ?? { row: model.offset, column: 0 };
  if (key.meta || key.ctrl) {
    switch (key.key.toLowerCase()) {
      case "a":
        return RelationTableMessage.ToggledVisibleRows({
          rows: selectedWindow(model, rows),
        });
      case "c":
        return model.selected.length || model.active
          ? RelationTableMessage.RequestedCopy()
          : undefined;
      case "home":
        return RelationTableMessage.MovedCell({ row: 0, column: 0 });
      case "end":
        return RelationTableMessage.MovedCell({
          row: total - 1,
          column: model.columns.length - 1,
        });
      default:
        return undefined;
    }
  }
  const stride = Math.max(1, Math.floor(model.height / Viewport.rowHeight));
  if (key.key === "PageUp" || key.key === "PageDown") {
    return RelationTableMessage.RequestedRow({
      offset: model.offset + (key.key === "PageUp" ? -stride : stride),
    });
  }
  if (
    key.key === " " &&
    rows.some(({ index, cells }) => index === active.row && cells)
  ) {
    return RelationTableMessage.ToggledRow({ row: active.row });
  }
  const next = [
    { key: "ArrowUp", row: active.row - 1, column: active.column },
    { key: "ArrowDown", row: active.row + 1, column: active.column },
    { key: "ArrowLeft", row: active.row, column: active.column - 1 },
    { key: "ArrowRight", row: active.row, column: active.column + 1 },
    { key: "Home", row: active.row, column: 0 },
    { key: "End", row: active.row, column: model.columns.length - 1 },
  ].find((move) => move.key === key.key);
  return (
    next &&
    RelationTableMessage.MovedCell({
      row: Math.max(0, Math.min(total - 1, next.row)),
      column: Math.max(0, Math.min(model.columns.length - 1, next.column)),
    })
  );
}

const RelationGrid = RelationTableDef.fragment(
  (
    h,
    model: RelationTableModel,
    rows: VisibleData,
    total: number,
    waiting: boolean,
    labels: ReadonlyArray<string>,
  ) => {
    const columns = h.props.data.columns;
    const cellId = (row: number, column: number) => h.id("value", `${row}-${column}`);
    const cursor = model.active;
    const active =
      cursor && rows.some(({ index, cells }) => index === cursor.row && cells)
        ? cellId(cursor.row, cursor.column)
        : null;
    const visible = selectedWindow(model, rows);
    const checked =
      visible.length > 0 && visible.every((index) => model.selected.includes(index));
    const { start } = rowRange(model, total);
    const space = Math.max(
      0,
      Viewport.bodyHeight(total) - rows.length * Viewport.rowHeight,
    );
    const before = Math.max(
      0,
      Math.min(
        space,
        Viewport.rowTop(model.offset, total, model.height) -
          (model.offset - start) * Viewport.rowHeight,
      ),
    );
    const spacer = (key: string, height: number) =>
      h.tr
        .key(key)
        .class("relation-spacer")
        .attr("aria-hidden", "true")
        .children(
          h.td
            .attrs({ colspan: String(model.columns.length + 1) })
            .style({ height: String(height) + "px" }),
        );

    return h.div
      .class("relation-scroll")
      .ref(Grid)
      .attrs({
        role: "grid",
        "aria-label": `Rows of ${h.props.label}`,
        "aria-description":
          "Arrow keys move between cells. Space selects a row. Control or Command+A toggles visible rows. Page Up and Page Down scroll by one screen. Use Jump to row to reach a specific row.",
        "aria-activedescendant": active ?? undefined,
        "aria-colcount": String(model.columns.length + 1),
        "aria-rowcount": model.total === null ? undefined : String(total + 1),
        "aria-multiselectable": "true",
        "aria-busy": waiting ? "true" : undefined,
        tabindex: "0",
      })
      .style({ "--row-digits": String(count(total).length) })
      .onMount(
        Viewport.TrackGridScroll({ active, total, jump: model.jump }).pipe(
          Mount.map(RelationTableMessage.ScrolledGrid),
        ),
      )
      .on("focus", RelationTableMessage.FocusedGrid())
      .on("blur", RelationTableMessage.BlurredGrid())
      .on("keydown", (key) => gridKey(key, model, rows), { preventDefault: true })
      .children(
        h.table.attr("role", "presentation").children(
          h.thead.attr("role", "rowgroup").children(
            h.tr.attrs({ role: "row", "aria-rowindex": "1" }).children(
              h.th
                .class("relation-row-index")
                .attr("role", "columnheader")
                .children(
                  h.input
                    .attrs({
                      type: "checkbox",
                      "aria-label": "Select visible rows",
                      tabindex: "-1",
                    })
                    .checked(checked)
                    .disabled(visible.length === 0)
                    .on(
                      "change",
                      RelationTableMessage.ToggledVisibleRows({
                        rows: visible,
                      }),
                    ),
                ),
              model.columns.map((column) => {
                const info = columns[column];
                const name = labels[column];
                const rank = model.sort.findIndex((sort) => sort.column === column);
                const direction = model.sort[rank]?.direction;
                const next =
                  direction === undefined
                    ? "ascending"
                    : direction === "asc"
                      ? "descending"
                      : null;
                return h.th
                  .key(String(column))
                  .attrs({
                    role: "columnheader",
                    "aria-sort":
                      rank === 0
                        ? direction === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined,
                  })
                  .children(
                    h.div.class("relation-column-heading").children(
                      h.button
                        .class("relation-column")
                        .ref(SummaryTrigger.at(column))
                        .attrs({
                          type: "button",
                          title: `${name} (${info.type})`,
                          "aria-label": `Summary and filters for ${name}`,
                          "aria-expanded": model.summary === column ? "true" : "false",
                          "aria-controls":
                            model.summary === column ? h.id("summary") : undefined,
                        })
                        .on("click", RelationTableMessage.ToggledSummary({ column }))
                        .children(h.span.children(name), h.small.children(info.type)),
                      h.button
                        .class("relation-sort")
                        .attrs({
                          type: "button",
                          "aria-label":
                            next === null
                              ? `Remove sort for ${name}`
                              : `Sort ${name} ${next}`,
                          title:
                            direction === undefined
                              ? `Sort ${name}`
                              : `Sort priority ${rank + 1}, ${direction === "asc" ? "ascending" : "descending"}`,
                        })
                        .disabled(rank === -1 && model.sort.length === 16)
                        .on("click", RelationTableMessage.CycledSort({ column }))
                        .children(
                          direction === undefined
                            ? "↕"
                            : `${direction === "asc" ? "↑" : "↓"}${rank + 1}`,
                        ),
                    ),
                  );
              }),
            ),
          ),
          h.tbody.attr("role", "rowgroup").children(
            before > 0 && spacer("before", before),
            rows.map(({ index, cells }) => {
              if (!cells) {
                return spacer("pending-" + String(index), Viewport.rowHeight);
              }
              const selected = model.selected.includes(index);
              const number = index + 1;
              return h.tr
                .key(String(number))
                .class("relation-data-row")
                .attrs({
                  role: "row",
                  "aria-rowindex": String(number + 1),
                  "aria-selected": selected ? "true" : "false",
                })
                .children(
                  h.th
                    .class("relation-row-index")
                    .attr("role", "rowheader")
                    .children(
                      h.label.children(
                        h.input
                          .attrs({
                            type: "checkbox",
                            "aria-label": `Select row ${count(number)}`,
                            tabindex: "-1",
                          })
                          .checked(selected)
                          .on(
                            "change",
                            RelationTableMessage.ToggledRow({ row: index }),
                          ),
                        h.span.children(count(number)),
                      ),
                    ),
                  cells.map((cell, position) => {
                    const id = cellId(index, position);
                    return h.td
                      .key(String(model.columns[position]))
                      .id(id)
                      .attrs({
                        role: "gridcell",
                        "aria-selected": id === active || selected ? "true" : "false",
                        "data-active": id === active ? "" : undefined,
                        "data-null": cell === null ? "" : undefined,
                        title: cell ?? undefined,
                      })
                      .on(
                        "click",
                        RelationTableMessage.ClickedCell({
                          row: index,
                          column: position,
                        }),
                      )
                      .children(singleLine(cell));
                  }),
                );
            }),
            space > before && spacer("after", space - before),
          ),
        ),
      );
  },
);

/** Mounts the shared grid. Key it by the result's execution and revision to reset on replacement. */
export const RelationTable = RelationTableDef.make({
  init: ({ props }) => ({
    offset: 0,
    height: 288,
    total: null,
    catalogTotal: null,
    jump: { row: 0, id: 0 },
    rowInput: "",
    active: null,
    selected: [],
    notice: "",
    search: "",
    filters: [],
    sort: [],
    columns: props.data.columns.map((_, index) => index),
    showColumns: false,
    showExport: false,
    showSql: false,
    summary: null,
    summaryFromOverview: false,
    showOverview: props.startOverview ?? false,
    visibleProfiles: [],
    operator: "contains",
    literal: "",
    gridFocused: false,
    attempt: 0,
    download: null,
  }),
  update,
  view: (h, model) => {
    const props = h.props;
    const total = model.total ?? props.data.rows ?? 0;
    const rows = visibleData(h.queries.rows, model, total);
    const lastVisible = Math.min(
      total,
      model.offset + Viewport.visibleRows(model.height),
    );
    const failure = h.queries.rows.find(
      ({ args, result }) =>
        args.query.kind === "page" &&
        (lastVisible === 0 || args.query.offset < lastVisible) &&
        args.query.offset + args.query.limit > model.offset &&
        AsyncResult.isFailure(result),
    )?.result;
    const failed = failure !== undefined && AsyncResult.isFailure(failure);
    const waiting =
      !failed &&
      (model.total === null ||
        rows.some(
          ({ index, cells }) =>
            index >= model.offset && index < lastVisible && cells === undefined,
        ));
    const columns = props.data.columns;
    const labels = columnLabels(columns);
    const limit = pageSize(model.columns.length);
    const atEnd = model.total === null || lastVisible >= total;
    const busy = h.isRunning(Table.Deliver);
    const canCopy = rows.some(
      ({ index, cells }) =>
        cells && (model.selected.includes(index) || model.active?.row === index),
    );
    const button = (message: RelationTableMessage, disabled = false) =>
      Button(h, { variant: "secondary", size: "sm" })
        .attrs({ type: "button" })
        .disabled(disabled)
        .on("click", message);
    const query = loadedSql(h.queries.sql);
    const snapshot = Notebook.ready(h.queries.notebook);
    const allRows = props.data.rows ?? model.catalogTotal;
    const rowStatus = failed
      ? "Rows unavailable"
      : model.total === null
        ? allRows === null
          ? "Counting and reading rows…"
          : count(allRows) + " total rows · Loading…"
        : total === 0
          ? allRows === null
            ? "0 rows"
            : "0 of " + count(allRows) + " rows"
          : count(model.offset + 1) +
            "–" +
            count(lastVisible) +
            " of " +
            count(total) +
            " rows" +
            (allRows === null || total === allRows
              ? ""
              : " · " + count(allRows) + " total") +
            (props.data.truncated ? " · first rows of a larger result" : "");
    return h.section
      .class("relation-table")
      .attr("aria-label", `Table output for ${props.label}`)
      .children(
        h.div.class("relation-toolbar").children(
          h.input
            .attrs({
              type: "search",
              "aria-label": "Search rows",
              placeholder: "Search rows",
              maxlength: "4096",
            })
            .value(model.search)
            .on("input", ({ value }) => RelationTableMessage.ChangedSearch({ value })),
          button(RelationTableMessage.ToggledColumns(), columns.length < 2)
            .attrs({
              "aria-expanded": model.showColumns ? "true" : "false",
              "aria-controls": model.showColumns ? h.id("columns") : undefined,
            })
            .children("Columns"),
          button(RelationTableMessage.ToggledOverview(), columns.length === 0)
            .attrs({
              "aria-expanded": model.showOverview ? "true" : "false",
              "aria-controls": model.showOverview ? h.id("overview") : undefined,
            })
            .children("Column overview"),
          button(RelationTableMessage.RequestedCopy(), !canCopy).children(
            model.selected.length ? "Copy rows" : "Copy cell",
          ),
          props.data.source.kind !== "catalog" &&
            button(RelationTableMessage.ToggledExport())
              .attrs({
                "aria-expanded": model.showExport ? "true" : "false",
                "aria-controls": model.showExport ? h.id("export") : undefined,
              })
              .children("Export"),
          props.sqlSelection &&
            button(RelationTableMessage.ToggledSql())
              .attrs({
                "aria-expanded": model.showSql ? "true" : "false",
                "aria-controls": model.showSql ? h.id("sql") : undefined,
              })
              .children("Selection SQL"),
          busy &&
            button(RelationTableMessage.CancelledExport()).children("Cancel export"),
        ),
        model.showSql &&
          props.sqlSelection &&
          h.div
            .id(h.id("sql"))
            .class("relation-sql")
            .children(
              query?.kind === "sql"
                ? [
                    h.p.children(
                      "This query reads the live source. Export the selected rows to keep a snapshot.",
                    ),
                    h.pre.children(h.code.children(query.sql)),
                    h.div
                      .class("relation-toolbar")
                      .children(
                        button(RelationTableMessage.RequestedSqlCopy()).children(
                          "Copy SQL",
                        ),
                        props.sqlSelection.editable &&
                          button(
                            RelationTableMessage.RequestedQueryCell(),
                            snapshot === undefined || h.isRunning(Notebook.Edit),
                          ).children("Add query cell"),
                      ),
                  ]
                : query?.kind === "snapshot"
                  ? [
                      h.p
                        .attr("role", "status")
                        .children(
                          query.reason,
                          " Export the selected rows to keep a snapshot.",
                        ),
                      !model.showExport &&
                        button(RelationTableMessage.OpenedExport()).children(
                          "Export snapshot",
                        ),
                    ]
                  : h.p
                      .attr("role", "status")
                      .children(
                        AsyncResult.isFailure(h.queries.sql)
                          ? readFailure(h.queries.sql.cause, "Could not build SQL.")
                          : "Preparing SQL…",
                      ),
            ),
        (model.showExport || model.download !== null) &&
          h.div
            .id(h.id("export"))
            .class("relation-export")
            .attrs({ role: "group", "aria-label": "Export filtered rows" })
            .children(
              model.showExport &&
                Table.ExportFormat.literals
                  .filter(
                    (format) =>
                      format !== "parquet" ||
                      (props.data.source.kind === "host" && props.data.source.parquet),
                  )
                  .map((format) =>
                    button(RelationTableMessage.RequestedExport({ format }), busy)
                      .key(format)
                      .children(format.toUpperCase()),
                  ),
              model.download &&
                h.a
                  .attrs({ "data-variant": "secondary", "data-size": "sm" })
                  .class("md-button")
                  .attr("download", model.download.name)
                  .onMount(LinkDownload({ file: model.download }))
                  .children(`Download ${model.download.name}`),
            ),
        model.showColumns &&
          h.fieldset
            .id(h.id("columns"))
            .class("relation-columns")
            .children(
              h.legend.children("Visible columns"),
              labels.map((label, index) => {
                const shown = model.columns.includes(index);
                return h.label.key(String(index)).children(
                  h.input
                    .attrs({ type: "checkbox" })
                    .checked(shown)
                    .disabled(shown && model.columns.length === 1)
                    .on(
                      "change",
                      RelationTableMessage.ToggledColumn({ column: index }),
                    ),
                  h.span.children(label),
                );
              }),
            ),
        model.filters.length > 0 &&
          h.ul
            .class("relation-filters")
            .attr("aria-label", "Active row filters")
            .children(
              model.filters.map((filter, index) => {
                const label =
                  `${labels[filter.column]} ${operators[filter.op]}` +
                  ("value" in filter ? ` ${filter.value || '""'}` : "");
                return h.li.key(String(index)).children(
                  button(RelationTableMessage.RemovedFilter({ index }))
                    .attrs({ "aria-label": `Remove filter ${label}`, title: label })
                    .children(
                      h.span.children(label),
                      h.span.attr("aria-hidden", "true").children("×"),
                    ),
                );
              }),
            ),
        model.showOverview &&
          h.section
            .id(h.id("overview"))
            .class("relation-overview")
            .attr("aria-label", "Column overview")
            .children(
              h.p.children(
                "Visible summaries scan the selected rows. Select a column for details and filters.",
              ),
              h.div
                .class("relation-overview-strip")
                .onMount(
                  ObserveColumns().pipe(
                    Mount.map((columns) =>
                      RelationTableMessage.VisibleProfiles({ columns }),
                    ),
                  ),
                )
                .children(
                  columns.map(({ type }, column) => {
                    const entry = h.queries.overview.find(
                      ({ args }) =>
                        args.query.kind === "profile" && args.query.column === column,
                    );
                    const result = entry?.result;
                    return OverviewCard(
                      h,
                      {
                        name: labels[column],
                        type,
                        profile: result === undefined ? null : loadedProfile(result),
                        status:
                          result === undefined
                            ? "Scroll to load"
                            : AsyncResult.isFailure(result)
                              ? "Summary unavailable"
                              : "Loading summary…",
                      },
                      column,
                      model.summary === column,
                      RelationTableMessage.ToggledSummary({ column, overview: true }),
                    );
                  }),
                ),
            ),
        model.summary !== null &&
          ProfileView(h, model.summary, labels[model.summary], model),
        RelationGrid(h, model, rows, total, waiting, labels),
        failed &&
          h.div
            .class("relation-error")
            .children(
              h.p
                .attr("role", "status")
                .children(readFailure(failure.cause, "Could not read the table.")),
              button(RelationTableMessage.RetriedRead()).children("Retry"),
            ),
        model.total === 0 && h.p.class("relation-empty").children("No matching rows."),
        h.div.class("relation-footer").children(
          h.span.class("relation-row-count").attr("role", "status").children(rowStatus),
          model.selected.length > 0 &&
            h.span.children(`${count(model.selected.length)} selected`),
          h.div
            .class("relation-pager")
            .attr("aria-label", "Jump controls")
            .children(
              button(
                RelationTableMessage.RequestedRow({ offset: 0 }),
                model.offset === 0,
              ).children("First"),
              button(
                RelationTableMessage.RequestedRow({
                  offset: Math.max(0, model.offset - limit),
                }),
                model.offset === 0,
              ).children("Previous"),
              button(
                RelationTableMessage.RequestedRow({ offset: model.offset + limit }),
                atEnd,
              ).children("Next"),
              button(
                RelationTableMessage.RequestedRow({ offset: total - 1 }),
                atEnd,
              ).children("Last"),
              h.form
                .class("relation-jump")
                .on("submit", RelationTableMessage.SubmittedJump(), {
                  preventDefault: true,
                })
                .children(
                  h.input
                    .attrs({
                      type: "number",
                      min: "1",
                      max: model.total === null ? undefined : String(total),
                      placeholder: "Row",
                      "aria-label": "Jump to row",
                      required: "",
                    })
                    .value(model.rowInput)
                    .disabled(model.total === null || total === 0)
                    .on("input", ({ value }) =>
                      RelationTableMessage.ChangedJumpInput({ value }),
                    ),
                  Button(h, { variant: "secondary", size: "sm" })
                    .attrs({ type: "submit" })
                    .disabled(model.total === null || total === 0)
                    .children("Go"),
                ),
            ),
        ),
        h.div
          .class("relation-notice")
          .attr("role", "status")
          .children(busy ? "Preparing export…" : model.notice),
      );
  },
}).pipe(Component.provide(Table.layer));
