/**
 * The table every tabular result renders through: notebook outputs, the Results
 * pane, the Database pane's relations, and scratch previews.
 *
 * At rest it shows the rows, a header with each column's distribution, and one
 * caption line. Sorting, filtering, the column panel, the row inspector, export
 * and Selection SQL open from the column, row or cell they act on.
 *
 * @module
 */
import type { View as UiView } from "effect/ui";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Menu, Popover } from "effect/ui/kit";
import { Html, HtmlCommand } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Button, Icon } from "@mori/design";
import { CodeTokens } from "@mori/design/Code";
import * as Relations from "@mori/protocol/Relations";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { Cause, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Bars, bars, caption, ObserveColumns } from "./distribution.ts";
import * as Filters from "./filters.ts";
import {
  columnKind,
  columnLabels,
  columnLayout,
  count,
  display,
  distributed,
  fit,
  numeric,
  Kind,
  plural,
  tableWidth,
} from "./format.ts";
import { TypeGlyph } from "./glyph.ts";
import { Inspector } from "./inspector.ts";
import { ColumnPanel } from "./panel.ts";
import { ResizeColumn } from "./resize.ts";
import * as Viewport from "./viewport.ts";

/** The active cell: a row index, or -1 for the header, and a position in the projection. */
const Active = Schema.Struct({ row: Schema.Number, column: Schema.Number });

const RelationTableProps = Schema.Struct({
  target: Notebook.Target,
  /** The cell to add a query of the selection after. Left out where nobody may add one. */
  addQueryAfter: Schema.optionalKey(Schema.NullOr(Schema.String)),
  data: Table.Data,
  label: Schema.String,
});
type RelationTableProps = typeof RelationTableProps.Type;

/**
 * Pages and column profiles last loaded for one revision of the result. When a
 * rerun replaces the result under a mounted grid, the grid keeps drawing these until
 * the new revision's own rows and profiles arrive, so it never empties.
 */
const Held = <S extends Schema.Top>(value: S) =>
  Schema.NullOr(
    Schema.Struct({ revision: Schema.String, values: Schema.Array(value) }),
  );

const RelationTableModel = Schema.Struct({
  offset: Schema.Number,
  height: Schema.Number,
  /** The height the styles give a row, taller for a finger than for a pointer. */
  rowHeight: Schema.Number,
  /** The positions of the columns a wide table draws, as `Viewport.Columns` says. */
  from: Schema.Number,
  to: Schema.Number,
  total: Schema.NullOr(Schema.Number),
  catalogTotal: Schema.NullOr(Schema.Number),
  jump: Viewport.Jump,
  /** The row typed into the jump field, or null while the range shows. */
  rowInput: Schema.NullOr(Schema.String),
  search: Schema.String,
  searching: Schema.Boolean,
  filters: Schema.Array(Relations.Filter),
  sort: Schema.Array(Relations.Sort),
  columns: Schema.Array(Schema.Number),
  layout: Schema.NullOr(
    Schema.Struct({ widths: Schema.Array(Schema.Number), kinds: Schema.Array(Kind) }),
  ),
  menu: Schema.Boolean,
  showSql: Schema.Boolean,
  panel: Schema.NullOr(Schema.Number),
  /** Whether the open column panel gives focus back to the grid when it closes. */
  panelFromGrid: Schema.Boolean,
  visibleProfiles: Schema.Array(Schema.Number),
  operator: Filters.Operator,
  literal: Schema.String,
  active: Schema.NullOr(Active),
  inspecting: Schema.Boolean,
  selected: Schema.Array(Schema.Number),
  gridFocused: Schema.Boolean,
  attempt: Schema.Number,
  notice: Schema.String,
  download: Schema.NullOr(Schema.File),
  heldPages: Held(Relations.Page),
  heldProfiles: Held(Relations.Profile),
});
type RelationTableModel = typeof RelationTableModel.Type;

const Direction = Schema.NullOr(Schema.Literals(["asc", "desc"]));

const RelationTableMessage = UiSchema.TaggedEnum({
  OpenedSearch: {},
  ChangedSearch: { value: Schema.String },
  ClosedSearch: {},
  RequestedMenu: { open: Schema.Boolean },
  PickedMenu: { value: Schema.String },
  ClosedSql: {},
  RequestedSqlCopy: {},
  CopiedSql: {},
  RequestedQueryCell: {},
  AddedQueryCell: { cell: Schema.String, accepted: Notebook.Accepted },
  CycledSort: { column: Schema.Number, add: Schema.Boolean },
  SetSort: { column: Schema.Number, direction: Direction },
  OpenedPanel: { column: Schema.Number, fromGrid: Schema.Boolean },
  ClosedPanel: {},
  VisibleProfiles: { columns: Schema.Array(Schema.Number) },
  ChangedOperator: { value: Schema.String },
  ChangedLiteral: { value: Schema.String },
  SubmittedFilter: {},
  PickedFilters: { filters: Schema.Array(Relations.Filter) },
  RemovedFilters: { indices: Schema.Array(Schema.Number) },
  ClearedFilters: {},
  HidColumn: { column: Schema.Number },
  ResizedColumn: { column: Schema.Number, width: Schema.Number },
  FittedColumn: { column: Schema.Number },
  ShowedColumns: {},
  RequestedRow: { offset: Schema.Number },
  ScrolledGrid: {
    offset: Schema.Number,
    height: Schema.Number,
    rowHeight: Schema.Number,
    from: Schema.Number,
    to: Schema.Number,
    jump: Schema.Number,
  },
  ReceivedRows: {},
  ReceivedProfiles: {},
  OpenedJump: {},
  ChangedJumpInput: { value: Schema.String },
  SubmittedJump: {},
  ClosedJump: {},
  FocusedGrid: {},
  BlurredGrid: {},
  ClickedCell: { ...Active.fields, inspect: Schema.Boolean },
  MovedCell: Active.fields,
  ToggledInspector: {},
  ClosedInspector: {},
  ToggledRow: { row: Schema.Number },
  ToggledVisibleRows: { rows: Schema.Array(Schema.Number) },
  ClearedSelection: {},
  RequestedCopy: {},
  CopiedValue: { value: Schema.String },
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

const encodeShown = Schema.encodeSync(Table.Shown);

const sqlSelection = (model: RelationTableModel): Relations.ExportSelection => ({
  ...filtersOf(model),
  columns: model.columns,
  sort: model.sort,
});

/** Whether the host writes the table's selection as a query. */
const exportsSql = ({ data: { source } }: RelationTableProps) =>
  source.kind === "host" && source.exports.includes("sql");

const cleared = (model: RelationTableModel) => ({
  offset: 0,
  total: null,
  jump: { row: 0, id: model.jump.id + 1 },
  // A header keeps its place, so sorting from the keyboard can go on from it.
  active: model.active !== null && model.active.row < 0 ? model.active : null,
  inspecting: false,
  selected: [],
  notice: "",
});

const overscan = 4;

function rowRange(model: RelationTableModel, total: number) {
  return {
    start: Math.max(0, model.offset - overscan),
    end: Math.min(total, model.offset + Viewport.visibleRows(model) + overscan + 1),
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
  // The inspected row stays loaded while the grid scrolls away from it.
  const inspected = model.inspecting && model.active ? model.active.row : null;
  if (inspected !== null && (inspected < first || inspected > last)) {
    offsets.push(Math.floor(inspected / size) * size);
  }
  return offsets;
}

/** Summaries load for columns on screen, and for the column whose panel is open. */
const profiled = (model: RelationTableModel, distributions: boolean) => {
  const columns = distributions ? [...model.visibleProfiles] : [];
  if (model.panel !== null && !columns.includes(model.panel)) {
    columns.push(model.panel);
  }
  return columns;
};

/** A result that fits the grid at once gets no distributions: every value is in view. */
const distributionsShown = (props: RelationTableProps, model: RelationTableModel) =>
  distributed(props.data.rows ?? model.catalogTotal);

const Grid = Html.ref("RelationGrid", "div");
const SearchField = Html.ref("RelationSearch", "input");
const JumpField = Html.ref("RelationJump", "input");
const JumpTrigger = Html.ref("RelationJumpTrigger", "button");
const SqlSection = Html.ref("RelationSql", "section");

const LinkDownload = Mount.make(
  "LinkDownload",
  { args: { file: Schema.File } },
  (node: HTMLAnchorElement, { file }) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const url = URL.createObjectURL(file);
        node.href = url;
        // The export was asked for, so it downloads at once. The link stays to save it again.
        node.click();
        return url;
      }),
      (url) => Effect.sync(() => URL.revokeObjectURL(url)),
    ).pipe(Effect.andThen(Effect.never)),
);

const RelationTableDef = Html.component({
  name: "RelationTable",
  props: RelationTableProps,
  model: RelationTableModel,
  message: RelationTableMessage,
  restore: (model) => ({
    ...model,
    download: null,
    notice: "",
    menu: false,
    panel: null,
    panelFromGrid: false,
    rowInput: null,
    gridFocused: false,
    jump: { ...model.jump, row: model.offset },
    heldPages: null,
    heldProfiles: null,
  }),
  events: UiSchema.TaggedEnum({
    AddedQueryCell: { cell: Schema.String, accepted: Notebook.Accepted },
  }),
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props, model }) =>
        model.showSql && props.addQueryAfter !== undefined ? props.target : undefined,
      restore: false,
    },
    sql: {
      query: Table.SelectionSql,
      args: ({ props, model }) => {
        const { source } = props.data;
        return model.showSql && source.kind === "host" && exportsSql(props)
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
          revision: props.data.revision,
        })),
      debounce: "80 millis",
      onChange: () => RelationTableMessage.ReceivedRows(),
      restore: false,
    },
    profiles: {
      queryMany: Table.Read,
      args: ({ props, model }) =>
        profiled(model, distributionsShown(props, model)).map((column) => ({
          target: props.target,
          source: props.data.source,
          query: { kind: "profile" as const, column, ...filtersOf(model) },
          attempt: model.attempt,
          revision: props.data.revision,
        })),
      debounce: "140 millis",
      onChange: () => RelationTableMessage.ReceivedProfiles(),
      restore: false,
    },
  },
});

type Blocks = Component.KeyedResults<typeof Table.Read>;
type Child = UiView.Input<RelationTableMessage>;
type Read = AsyncResult.AsyncResult<Relations.Result, Table.Unavailable>;

function loadedPage(result: Read) {
  return AsyncResult.isSuccess(result) &&
    !result.waiting &&
    result.value.kind === "page"
    ? result.value
    : null;
}

const loadedProfile = (result: Read) =>
  AsyncResult.isSuccess(result) && result.value.kind === "profile"
    ? result.value
    : null;

function pageRow(pages: ReadonlyArray<Relations.Page>, index: number) {
  for (const page of pages) {
    if (index >= page.offset && index < page.offset + page.rows.length) {
      return page.rows[index - page.offset];
    }
  }
  return undefined;
}

const loadedPages = (blocks: Blocks) =>
  blocks.flatMap(({ result }) => loadedPage(result) ?? []);

const rowAt = (blocks: Blocks, index: number) => pageRow(loadedPages(blocks), index);

/** What a replaced result left behind, or nothing once the current revision holds it. */
const replaced = <A>(
  held: { readonly revision: string; readonly values: ReadonlyArray<A> } | null,
  revision: string,
): ReadonlyArray<A> => (held === null || held.revision === revision ? [] : held.values);

/**
 * Keeps what the current revision has loaded once every read it asked for has
 * settled. Until then the earlier revision stays held, so a row or a column whose read
 * is still on its way shows the earlier value rather than a placeholder.
 */
const hold = <A>(
  held: { readonly revision: string; readonly values: ReadonlyArray<A> } | null,
  revision: string,
  values: ReadonlyArray<A>,
  reads: ReadonlyArray<{ readonly result: Read }>,
) =>
  values.length === 0 ||
  reads.some(({ result }) => result.waiting || AsyncResult.isInitial(result))
    ? held
    : { revision, values };

/**
 * The visible rows, each from the current revision when loaded, otherwise from the
 * revision it replaced, marked `stale`.
 */
function visibleData(
  blocks: Blocks,
  model: RelationTableModel,
  total: number,
  previous: ReadonlyArray<Relations.Page>,
) {
  const { start, end } = rowRange(model, total);
  const pages = loadedPages(blocks);
  return Array.from({ length: Math.max(0, end - start) }, (_, position) => {
    const index = start + position;
    const cells = pageRow(pages, index);
    return cells === undefined
      ? { index, cells: pageRow(previous, index), stale: true }
      : { index, cells, stale: false };
  });
}
type VisibleData = ReturnType<typeof visibleData>;

function selectedWindow(model: RelationTableModel, rows: VisibleData) {
  const end = model.offset + Viewport.visibleRows(model);
  return rows.flatMap(({ index, cells }) =>
    cells && index >= model.offset && index < end ? [index] : [],
  );
}

function destination(model: RelationTableModel, total: number, row: number) {
  const last = Math.max(0, total - Math.floor(model.height / model.rowHeight));
  const offset = Math.min(row, Math.max(0, total - 1), last);
  return {
    offset,
    jump: { row: offset, id: model.jump.id + 1 },
    selected: [],
    notice: "",
  };
}

/**
 * The positions of the columns the grid draws beside the first one, which a narrow table
 * keeps in view: all of them, or for a wide table those on screen.
 *
 * An open column panel hangs on its header, so that column stays drawn.
 */
function drawnColumns(model: RelationTableModel): Viewport.Columns {
  const count = model.columns.length;
  if (count <= Viewport.drawnWhole) {
    return { from: 1, to: count };
  }
  const panel = model.panel === null ? -1 : model.columns.indexOf(model.panel);
  const from = Math.max(1, panel < 0 ? model.from : Math.min(model.from, panel));
  const to = Math.min(count, Math.max(model.to, panel + 1));
  return { from: Math.min(from, to), to };
}

const isDrawn = (model: RelationTableModel, position: number) => {
  const { from, to } = drawnColumns(model);
  return position === 0 || (position >= from && position < to);
};

/** Draws the column at `position` before the grid scrolls to it. */
const reach = (model: RelationTableModel, position: number) =>
  isDrawn(model, position) ? {} : { from: Math.max(0, position - 8), to: position + 8 };

/**
 * One row's cells across the grid: `cell` for each column drawn, and `gap` in place of the
 * columns on either side, which keeps every column at its place.
 */
function across<A>(
  model: RelationTableModel,
  cell: (position: number) => A,
  gap: (key: string, columns: number) => A,
): ReadonlyArray<A> {
  const count = model.columns.length;
  const { from, to } = drawnColumns(model);
  return [
    ...(count > 0 ? [cell(0)] : []),
    ...(from > 1 ? [gap("gap-before", from - 1)] : []),
    ...Array.from({ length: Math.max(0, to - from) }, (_, index) => cell(from + index)),
    ...(to < count ? [gap("gap-after", count - to)] : []),
  ];
}

/** A column's place among all of them, for a table that draws only some. */
const colIndex = (model: RelationTableModel, position: number) =>
  model.columns.length > Viewport.drawnWhole ? String(position + 2) : undefined;

const toggleRow = (selected: ReadonlyArray<number>, row: number) =>
  selected.includes(row) ? selected.filter((item) => item !== row) : [...selected, row];

const failureMessage = (error: Table.Unavailable) =>
  RelationTableMessage.FailedDelivery({ message: error.message });

const readFailure = (cause: Cause.Cause<Table.Unavailable>, fallback: string) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => fallback,
    onSome: (error) => error.message,
  });

const loadedSql = <E>(result: AsyncResult.AsyncResult<string, E>) =>
  AsyncResult.isSuccess(result) && !result.waiting ? result.value : null;

const focus = (ref: typeof Grid | typeof SearchField | typeof SqlSection) =>
  HtmlCommand.Focus.make({ ref, options: { preventScroll: true } }).pipe(
    Command.asNoop,
  );

const formats = (props: RelationTableProps) =>
  props.data.source.kind === "catalog"
    ? []
    : Table.ExportFormat.literals.filter(
        (format) =>
          format !== "parquet" ||
          (props.data.source.kind === "host" &&
            props.data.source.exports.includes("parquet")),
      );

const exportCommand = (
  props: RelationTableProps,
  model: RelationTableModel,
  format: Table.ExportFormat,
) =>
  Table.Deliver.make({
    target: props.target,
    source: props.data.source,
    columns: props.data.columns,
    query: pageQuery(model),
    label: props.label,
    format,
  }).pipe(
    Command.match({
      onSuccess: (file) => RelationTableMessage.SucceededExport({ file }),
      onFailure: failureMessage,
    }),
  );

function nextSort(
  sort: ReadonlyArray<Relations.Sort>,
  column: number,
  direction: "asc" | "desc" | null,
  add: boolean,
): ReadonlyArray<Relations.Sort> {
  if (!add) {
    return direction === null ? [] : [{ column, direction }];
  }
  if (direction === null) {
    return sort.filter((key) => key.column !== column);
  }
  return sort.some((key) => key.column === column)
    ? sort.map((key) => (key.column === column ? { column, direction } : key))
    : sort.length < 16
      ? [...sort, { column, direction }]
      : sort;
}

const update = RelationTableDef.update(($, message) => {
  const { model, props } = $;
  switch (message._tag) {
    case "OpenedSearch":
      return $.evolve({ searching: true }).run(focus(SearchField));
    case "ChangedSearch":
      return $.evolve({ ...cleared(model), search: message.value, searching: true });
    case "ClosedSearch":
      return (
        model.search === ""
          ? $.evolve({ searching: false })
          : $.evolve({ ...cleared(model), search: "", searching: false })
      ).run(focus(Grid));
    case "RequestedMenu":
      return $.evolve({ menu: message.open });
    case "PickedMenu": {
      const format = Table.ExportFormat.literals.find(
        (item) => `download-${item}` === message.value,
      );
      if (format !== undefined) {
        return $.evolve({ menu: false, notice: "", download: null }).run(
          exportCommand(props, model, format),
        );
      }
      if (message.value !== "sql") {
        return $.evolve({ menu: false });
      }
      // Focus moves into the panel it opens, where Escape closes it again.
      return model.showSql
        ? $.evolve({ menu: false, showSql: false, notice: "" })
        : $.evolve({ menu: false, showSql: true, notice: "" }).run(focus(SqlSection));
    }
    case "ClosedSql":
      return $.evolve({ showSql: false }).run(focus(Grid));
    case "RequestedSqlCopy": {
      const sql = loadedSql($.queries.sql);
      return sql !== null
        ? $.run(
            Table.Copy.make({ value: sql }).pipe(
              Command.match({
                onSuccess: () => RelationTableMessage.CopiedSql(),
                onFailure: failureMessage,
              }),
            ),
          )
        : model;
    }
    case "CopiedSql":
      return $.evolve({ notice: "SQL copied" });
    case "RequestedQueryCell": {
      const snapshot = Notebook.ready($.queries.notebook);
      const sql = loadedSql($.queries.sql);
      if (
        props.addQueryAfter === undefined ||
        !snapshot?.operations.includes("notebook.edit") ||
        sql === null
      ) {
        return model;
      }
      const id = EditPlan.cellId();
      return $.run(
        Notebook.Edit.make({
          target: props.target,
          read: Snapshot.read(snapshot),
          changes: [
            {
              kind: "create_cell",
              cell: {
                id,
                code: Snapshot.codeBeside(snapshot, props.addQueryAfter, sql),
              },
              ...Snapshot.placement(snapshot, props.addQueryAfter),
            },
          ],
        }).pipe(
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
      return $.evolve({ notice: "Query cell added" }).emit(message);
    case "CycledSort": {
      const key = model.sort.find((sort) => sort.column === message.column);
      const cycled =
        key === undefined ? "asc" : key.direction === "asc" ? "desc" : null;
      // A plain click sorts by this column alone, unless it already is the only key.
      const sort =
        message.add || (model.sort.length === 1 && key !== undefined)
          ? nextSort(model.sort, message.column, cycled, message.add)
          : nextSort(model.sort, message.column, "asc", false);
      return $.evolve({ ...cleared(model), sort });
    }
    case "SetSort":
      return $.evolve({
        ...cleared(model),
        sort: nextSort(model.sort, message.column, message.direction, false),
      });
    case "OpenedPanel":
      return $.evolve({
        panel: message.column,
        panelFromGrid: message.fromGrid,
        literal: "",
        operator: Filters.allowed(
          columnKind(props.data.columns[message.column].type),
        )[0],
      });
    case "ClosedPanel":
      return model.panelFromGrid
        ? $.evolve({ panel: null, panelFromGrid: false }).run(focus(Grid))
        : $.evolve({ panel: null });
    case "VisibleProfiles":
      return $.evolve({ visibleProfiles: message.columns });
    case "ChangedOperator": {
      if (model.panel === null) {
        return model;
      }
      const operator = Filters.allowed(
        columnKind(props.data.columns[model.panel].type),
      ).find((op) => op === message.value);
      return operator === undefined ? model : $.evolve({ operator });
    }
    case "ChangedLiteral":
      return $.evolve({ literal: message.value });
    case "SubmittedFilter": {
      if (model.panel === null) {
        return model;
      }
      const filter = Filters.drafted(
        model.panel,
        model.operator,
        model.literal,
        props.data.columns[model.panel].type,
      );
      const filters =
        filter === null ? model.filters : Filters.added(model.filters, [filter]);
      return filters === model.filters
        ? model
        : $.evolve({ ...cleared(model), filters, literal: "" });
    }
    case "PickedFilters": {
      const filters = Filters.applied(model.filters, message.filters)
        ? Filters.removed(model.filters, message.filters)
        : Filters.added(model.filters, message.filters);
      return filters === model.filters
        ? model
        : $.evolve({ ...cleared(model), filters });
    }
    case "RemovedFilters":
      return $.evolve({
        ...cleared(model),
        filters: model.filters.filter((_, i) => !message.indices.includes(i)),
      });
    case "ClearedFilters":
      return $.evolve({
        ...cleared(model),
        filters: [],
        search: "",
        searching: false,
        active: null,
        columns: props.data.columns.map((_, index) => index),
      });
    case "HidColumn":
      return model.columns.length < 2
        ? model
        : $.evolve({
            ...cleared(model),
            active: null,
            panel: null,
            columns: model.columns.filter((column) => column !== message.column),
          });
    case "ResizedColumn":
      return model.layout === null
        ? model
        : $.evolve({
            layout: {
              ...model.layout,
              widths: model.layout.widths.with(
                message.column,
                Math.round(Math.max(3, Math.min(240, message.width)) * 10) / 10,
              ),
            },
          });
    case "FittedColumn": {
      const position = model.columns.indexOf(message.column);
      if (model.layout === null || position === -1) {
        return model;
      }
      const { start, end } = rowRange(model, model.total ?? 0);
      const cells = Array.from(
        { length: Math.max(0, end - start) },
        (_, index) => rowAt($.queries.rows, start + index)?.[position],
      ).filter((cell) => cell !== undefined);
      return $.evolve({
        layout: {
          ...model.layout,
          widths: model.layout.widths.with(
            message.column,
            fit(
              cells,
              model.layout.kinds[message.column],
              columnLabels(props.data.columns)[message.column],
              120,
            ),
          ),
        },
      });
    }
    case "ShowedColumns":
      return $.evolve({
        ...cleared(model),
        active: null,
        columns: props.data.columns.map((_, i) => i),
      });
    case "ReceivedProfiles":
      return $.evolve({
        heldProfiles: hold(
          model.heldProfiles,
          props.data.revision,
          $.queries.profiles.flatMap(({ result }) => loadedProfile(result) ?? []),
          $.queries.profiles,
        ),
      });
    case "ReceivedRows": {
      const pages = loadedPages($.queries.rows);
      const heldPages = hold(
        model.heldPages,
        props.data.revision,
        pages,
        $.queries.rows,
      );
      const total = pages[0]?.total;
      const first = pages.find((page) => page.offset === 0);
      const layout =
        model.layout === null && first !== undefined
          ? columnLayout(
              props.data.columns,
              columnLabels(props.data.columns),
              first.rows,
              model.columns,
            )
          : model.layout;
      if (total === undefined || (model.total === total && layout === model.layout)) {
        return heldPages === model.heldPages ? model : $.evolve({ heldPages });
      }
      const counts =
        props.data.source.kind === "catalog" && !model.search && !model.filters.length
          ? { total, catalogTotal: total, layout, heldPages }
          : { total, layout, heldPages };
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
      const { offset, height, rowHeight } = message;
      const end = offset + Viewport.visibleRows({ height, rowHeight });
      const inView = (row: number) => row >= offset && row < end;
      return $.evolve({
        offset,
        height,
        rowHeight,
        // A table that draws every column measures none.
        ...(message.to > 0 && { from: message.from, to: message.to }),
        active:
          model.active &&
          (model.inspecting || model.active.row < 0 || inView(model.active.row))
            ? model.active
            : null,
        selected: model.selected.filter(inView),
      });
    }
    case "OpenedJump":
      return $.evolve({ rowInput: "" }).run(focus(JumpField));
    case "ChangedJumpInput":
      return $.evolve({ rowInput: message.value });
    case "ClosedJump":
      return $.evolve({ rowInput: null });
    case "SubmittedJump": {
      const row = Number(model.rowInput);
      if (
        model.total === null ||
        !Number.isSafeInteger(row) ||
        row < 1 ||
        row > model.total
      ) {
        return $.evolve({ notice: `Enter a row from 1 to ${count(model.total ?? 0)}` });
      }
      return $.evolve({
        ...destination(model, model.total, row - 1),
        rowInput: null,
        active: { row: row - 1, column: 0 },
      }).run(focus(Grid));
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
        active: model.active ?? {
          row: model.total === 0 ? -1 : model.offset,
          column: 0,
        },
      });
    case "BlurredGrid":
      return $.evolve({ gridFocused: false });
    case "ClickedCell": {
      const active = { row: message.row, column: message.column };
      const same =
        model.active?.row === message.row && model.active.column === message.column;
      return $.evolve({
        active,
        inspecting: message.inspect ? !(same && model.inspecting) : model.inspecting,
        notice: "",
      }).run(focus(Grid));
    }
    case "MovedCell": {
      if (message.row < 0) {
        return $.evolve({
          active: { row: -1, column: message.column },
          notice: "",
          ...reach(model, message.column),
        });
      }
      const fullRows = Viewport.fullRows(model);
      const offset = Math.min(model.offset, message.row);
      const anchor = Math.max(offset, message.row - fullRows + 1);
      const active = { row: message.row, column: message.column };
      return anchor === model.offset
        ? $.evolve({ active, notice: "", ...reach(model, message.column) })
        : $.evolve({
            ...destination(model, model.total ?? 0, anchor),
            active,
            ...reach(model, message.column),
          });
    }
    case "ToggledInspector":
      return $.evolve({
        inspecting: !model.inspecting,
        active: model.active ?? { row: model.offset, column: 0 },
      });
    case "ClosedInspector":
      return $.evolve({ inspecting: false }).run(focus(Grid));
    case "ToggledRow":
      return $.evolve({ selected: toggleRow(model.selected, message.row), notice: "" });
    case "ToggledVisibleRows":
      return $.evolve({
        selected: message.rows.every((row) => model.selected.includes(row))
          ? []
          : message.rows,
        notice: "",
      });
    case "ClearedSelection":
      return $.evolve({ selected: [], notice: "" });
    case "RequestedCopy": {
      const rows = model.selected
        .toSorted((a, b) => a - b)
        .map((index) => rowAt($.queries.rows, index))
        .filter((row) => row !== undefined);
      const cell =
        model.active === null
          ? undefined
          : rowAt($.queries.rows, model.active.row)?.[model.active.column];
      if (rows.length === 0 && cell === undefined) {
        return model;
      }
      const value =
        rows.length > 0
          ? Table.selectedRows(
              model.columns.map((column) => props.data.columns[column].name),
              rows,
            )
          : (cell ?? "NULL");
      return $.evolve({ notice: "" }).run(
        Table.Copy.make({ value }).pipe(
          Command.match({
            onSuccess: () => RelationTableMessage.SucceededCopy(),
            onFailure: failureMessage,
          }),
        ),
      );
    }
    case "CopiedValue":
      return $.run(
        Table.Copy.make({ value: message.value }).pipe(
          Command.match({
            onSuccess: () => RelationTableMessage.SucceededCopy(),
            onFailure: failureMessage,
          }),
        ),
      );
    case "CancelledExport":
      return $.evolve({ notice: "Export cancelled" }).run(
        Command.interrupt(Table.Deliver),
      );
    case "SucceededCopy":
      return $.evolve({ notice: "Copied" });
    case "SucceededExport":
      return $.evolve({
        download: message.file,
        notice: message.file ? "" : "Export saved",
      });
    case "FailedDelivery":
      return $.evolve({ notice: message.message });
    case "RetriedRead":
      return $.evolve({ attempt: model.attempt + 1 });
  }
});

/**
 * The grid's keys. The grid is one Tab stop, and its active cell moves across the
 * header row (row -1) and the body. The header row sorts and opens column panels.
 */
function gridKey(
  key: Html.KeyPayload,
  model: RelationTableModel,
  rows: VisibleData,
): RelationTableMessage | undefined {
  const total = model.total ?? 0;
  if (!model.gridFocused || key.composing || model.columns.length === 0) {
    return undefined;
  }
  const active = model.active ?? { row: total === 0 ? -1 : model.offset, column: 0 };
  const column = model.columns[active.column];
  const header = active.row < 0;
  const panel = RelationTableMessage.OpenedPanel({ column, fromGrid: true });
  if (key.alt) {
    return key.key === "ArrowDown" ? panel : undefined;
  }
  if (key.meta || key.ctrl) {
    switch (key.key.toLowerCase()) {
      case "a":
        return total === 0
          ? undefined
          : RelationTableMessage.ToggledVisibleRows({
              rows: selectedWindow(model, rows),
            });
      case "c":
        return model.selected.length || (model.active && !header)
          ? RelationTableMessage.RequestedCopy()
          : undefined;
      case "home":
        return total === 0
          ? undefined
          : RelationTableMessage.MovedCell({ row: 0, column: 0 });
      case "end":
        return total === 0
          ? undefined
          : RelationTableMessage.MovedCell({
              row: total - 1,
              column: model.columns.length - 1,
            });
      default:
        return undefined;
    }
  }
  switch (key.key) {
    case "Enter":
      return header
        ? RelationTableMessage.CycledSort({ column, add: key.shift })
        : RelationTableMessage.ToggledInspector();
    case " ":
      return header
        ? RelationTableMessage.CycledSort({ column, add: key.shift })
        : rows.some(({ index, cells }) => index === active.row && cells)
          ? RelationTableMessage.ToggledRow({ row: active.row })
          : undefined;
    case "Escape":
      return model.inspecting
        ? RelationTableMessage.ClosedInspector()
        : model.selected.length
          ? RelationTableMessage.ClearedSelection()
          : model.showSql
            ? RelationTableMessage.ClosedSql()
            : undefined;
    case "/":
      return RelationTableMessage.OpenedSearch();
    case "g":
    case "G":
      return total === 0 ? undefined : RelationTableMessage.OpenedJump();
    case "f":
    case "F":
      return panel;
    case "s":
    case "S":
      return RelationTableMessage.CycledSort({ column, add: key.shift });
    case "PageUp":
    case "PageDown": {
      if (total === 0) {
        return undefined;
      }
      const stride = Viewport.fullRows(model);
      return RelationTableMessage.RequestedRow({
        offset: model.offset + (key.key === "PageUp" ? -stride : stride),
      });
    }
  }
  // The inspector follows a row, so it keeps the active cell in the body.
  const top = model.inspecting || total === 0 ? Math.min(0, total - 1) : -1;
  const next = [
    { key: "ArrowUp", row: active.row - 1, column: active.column },
    {
      key: "ArrowDown",
      row: header ? model.offset : active.row + 1,
      column: active.column,
    },
    { key: "ArrowLeft", row: active.row, column: active.column - 1 },
    { key: "ArrowRight", row: active.row, column: active.column + 1 },
    { key: "Home", row: active.row, column: 0 },
    { key: "End", row: active.row, column: model.columns.length - 1 },
  ].find((move) => move.key === key.key);
  return (
    next &&
    RelationTableMessage.MovedCell({
      row: Math.max(top, Math.min(total - 1, next.row)),
      column: Math.max(0, Math.min(model.columns.length - 1, next.column)),
    })
  );
}

type View = {
  readonly total: number;
  readonly rows: VisibleData;
  readonly labels: ReadonlyArray<string>;
  readonly kinds: ReadonlyArray<Kind>;
  readonly waiting: boolean;
  readonly failure: Cause.Cause<Table.Unavailable> | null;
  readonly profile: (column: number) => {
    profile: Relations.Profile | null;
    result: Read | undefined;
  };
  readonly distributions: boolean;
  readonly panelTrigger: (column: number) => string;
};

/** A column header's accessible name: its name, type, sort and filter state. */
function headerLabel(
  name: string,
  type: string,
  sort: ReadonlyArray<Relations.Sort>,
  filtered: boolean,
  column: number,
) {
  const rank = sort.findIndex((key) => key.column === column);
  const parts = [name, type || "unknown type"];
  if (rank !== -1) {
    parts.push(
      `sorted ${sort[rank].direction === "asc" ? "ascending" : "descending"}` +
        (sort.length > 1 ? `, sort key ${rank + 1} of ${sort.length}` : ""),
    );
  }
  if (filtered) {
    parts.push("filtered");
  }
  return parts.join(", ");
}

const Header = RelationTableDef.fragment(
  (h, model: RelationTableModel, view: View, triggers: ReadonlyMap<number, Child>) => {
    const columns = h.props.data.columns;
    const visible = selectedWindow(model, view.rows);
    const allSelected =
      visible.length > 0 && visible.every((index) => model.selected.includes(index));
    const activeColumn =
      model.active !== null && model.active.row < 0
        ? model.columns[model.active.column]
        : null;
    return h.thead.attr("role", "rowgroup").children(
      h.tr
        .key(model.columns.join(","))
        .attrs({ role: "row", "aria-rowindex": "1" })
        .onMount(
          ObserveColumns().pipe(
            Mount.map((columns) => RelationTableMessage.VisibleProfiles({ columns })),
          ),
        )
        .children(
          h.th
            .class("relation-row-index")
            .attr("role", "columnheader")
            .children(
              h.button
                .class("relation-select-all")
                .attrs({
                  type: "button",
                  tabindex: "-1",
                  "aria-label": allSelected
                    ? "Clear row selection"
                    : "Select visible rows",
                  "aria-pressed": allSelected ? "true" : "false",
                  title: allSelected ? "Clear selection" : "Select visible rows (⌘A)",
                })
                .disabled(visible.length === 0)
                .on("click", RelationTableMessage.ToggledVisibleRows({ rows: visible }))
                .children("#"),
            ),
          across(
            model,
            (position) => {
              const column = model.columns[position];
              const { type } = columns[column];
              const kind = view.kinds[column];
              const name = view.labels[column];
              const rank = model.sort.findIndex((sort) => sort.column === column);
              const direction = model.sort[rank]?.direction;
              const { profile, result } = view.profile(column);
              const failed = result !== undefined && AsyncResult.isFailure(result);
              return h.th
                .key(String(column))
                .id(h.id("head", String(column)))
                .attrs({
                  role: "columnheader",
                  "aria-colindex": colIndex(model, position),
                  "aria-label": headerLabel(
                    name,
                    type,
                    model.sort,
                    model.filters.some((filter) => filter.column === column),
                    column,
                  ),
                  // The summary under the bars: its range or distinct count, and its nulls.
                  "aria-description": profile
                    ? caption(profile, kind, name)
                    : undefined,
                  "aria-selected": activeColumn === column ? "true" : undefined,
                  "data-profile-column": String(column),
                  "data-kind": kind,
                  "data-numeric": numeric(kind) ? "" : undefined,
                  "data-open": model.panel === column ? "" : undefined,
                  "data-active": activeColumn === column ? "" : undefined,
                  "aria-sort":
                    rank === 0
                      ? direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined,
                })
                .children(
                  h.div.class("relation-head").children(
                    h.button
                      .class("relation-name")
                      .attrs({
                        type: "button",
                        // The grid is the Tab stop. Arrow keys reach this header, and Enter sorts.
                        tabindex: "-1",
                        title: `${name} · ${type || "unknown type"}\nClick to sort, Shift-click to add a sort`,
                        "aria-label":
                          direction === undefined
                            ? `Sort by ${name}`
                            : direction === "asc"
                              ? `Sort by ${name} descending`
                              : `Remove sort by ${name}`,
                      })
                      .on("click", ({ shift, pointerType }) =>
                        // A finger has no hover to find the chevron, so a tap opens the panel.
                        pointerType === "touch"
                          ? RelationTableMessage.OpenedPanel({
                              column,
                              fromGrid: false,
                            })
                          : RelationTableMessage.CycledSort({ column, add: shift }),
                      )
                      .children(
                        TypeGlyph(h, kind),
                        h.span.class("relation-name-text").children(name),
                        h.span
                          .class("relation-sort-arrow")
                          .attrs({
                            "aria-hidden": "true",
                            "data-direction": direction,
                          })
                          .children(
                            Icon(
                              h,
                              direction === "desc" ? "arrow-down" : "arrow-up",
                              12,
                            ),
                            model.sort.length > 1 &&
                              rank !== -1 &&
                              h.small.children(String(rank + 1)),
                          ),
                      ),
                    triggers.get(column),
                  ),
                  view.distributions &&
                    (profile
                      ? Bars(h, {
                          name,
                          bars: bars(profile, column, kind, name, 12),
                          filters: model.filters,
                          rest: caption(profile, kind, name),
                          pick: (filters) =>
                            RelationTableMessage.PickedFilters({ filters }),
                          focusable: false,
                        })
                      : h.div
                          .class("relation-bars relation-bars-pending")
                          .attr("aria-hidden", "true")
                          .children(
                            h.div.class("relation-bars-plot"),
                            h.span
                              .class("relation-bars-caption")
                              .children(failed ? "Summary unavailable" : ""),
                          )),
                  h.span
                    .class("relation-resize")
                    .attrs({
                      "aria-hidden": "true",
                      title: "Drag to resize, double-click to fit",
                    })
                    .onMount(
                      ResizeColumn().pipe(
                        Mount.map((resize) =>
                          resize.kind === "fit"
                            ? RelationTableMessage.FittedColumn({ column })
                            : RelationTableMessage.ResizedColumn({
                                column,
                                width: resize.width,
                              }),
                        ),
                      ),
                    ),
                );
            },
            (key, columns) =>
              h.th
                .key(key)
                .class("relation-gap")
                .attrs({ colspan: String(columns), "aria-hidden": "true" }),
          ),
          h.th.class("relation-filler").attr("aria-hidden", "true"),
        ),
    );
  },
);

const Body = RelationTableDef.fragment((h, model: RelationTableModel, view: View) => {
  const { rows, total } = view;
  const cellId = (row: number, column: number) => h.id("value", `${row}-${column}`);
  // The row numbers, the columns, and the filler that takes the table's spare width.
  const span = String(model.columns.length + 2);
  const filler = h.td.class("relation-filler").attr("aria-hidden", "true");
  const gap = (key: string, columns: number) =>
    h.td
      .key(key)
      .class("relation-gap")
      .attrs({ colspan: String(columns), "aria-hidden": "true" });
  const notice = (key: string, ...children: ReadonlyArray<Child>) =>
    h.tr
      .key(key)
      .class("relation-message")
      .children(h.td.attrs({ colspan: span }).children(h.div.children(...children)));
  if (view.failure !== null && model.total === null) {
    return h.tbody
      .attr("role", "rowgroup")
      .children(
        notice(
          "failure",
          h.p
            .attr("role", "status")
            .children(readFailure(view.failure, "Could not read the table.")),
          Button(h, { variant: "secondary", size: "sm" })
            .attrs({ type: "button" })
            .on("click", RelationTableMessage.RetriedRead())
            .children("Retry"),
        ),
      );
  }
  if (model.total === 0) {
    const narrowed = model.filters.length > 0 || model.search !== "";
    return h.tbody
      .attr("role", "rowgroup")
      .children(
        notice(
          "empty",
          h.p.children(narrowed ? "No rows match" : "No rows"),
          narrowed &&
            Button(h, { variant: "secondary", size: "sm" })
              .attrs({ type: "button" })
              .on("click", RelationTableMessage.ClearedFilters())
              .children("Clear filters"),
        ),
      );
  }
  if (model.total === null && rows.every(({ cells }) => cells === undefined)) {
    // Placeholders keep the grid's height while a new sort or filter loads.
    const placeholder = Math.max(
      1,
      Math.min(
        Viewport.visibleRows(model),
        h.props.data.rows ?? model.catalogTotal ?? 3,
      ),
    );
    return h.tbody.attr("role", "rowgroup").children(
      Array.from({ length: placeholder }, (_, index) =>
        h.tr
          .key(`loading-${index}`)
          .class("relation-loading")
          .attr("aria-hidden", "true")
          .children(
            h.th.class("relation-row-index"),
            across(
              model,
              (position) => h.td.key(String(model.columns[position])).children(h.i),
              gap,
            ),
            filler,
          ),
      ),
    );
  }
  const cursor = model.active;
  const active =
    cursor && rows.some(({ index, cells }) => index === cursor.row && cells)
      ? cellId(cursor.row, cursor.column)
      : null;
  const { start } = rowRange(model, total);
  const space = Math.max(
    0,
    Viewport.bodyHeight(total, model) - rows.length * model.rowHeight,
  );
  const before = Math.max(
    0,
    Math.min(
      space,
      Viewport.rowTop(model.offset, total, model) -
        (model.offset - start) * model.rowHeight,
    ),
  );
  const spacer = (key: string, height: number) =>
    h.tr
      .key(key)
      .class("relation-spacer")
      .attr("aria-hidden", "true")
      .children(h.td.attrs({ colspan: span }).style({ height: `${height}px` }));
  const kinds = model.columns.map((column) => view.kinds[column]);
  return h.tbody.attr("role", "rowgroup").children(
    before > 0 && spacer("before", before),
    rows.map(({ index, cells }) => {
      if (!cells) {
        // A row still loading after a fast scroll keeps its number and placeholders.
        return h.tr
          .key(`pending-${index}`)
          .class("relation-loading")
          .attr("aria-hidden", "true")
          .children(
            h.th.class("relation-row-index").children(count(index + 1)),
            across(
              model,
              (position) =>
                h.td
                  .key(String(model.columns[position]))
                  .attr("data-numeric", numeric(kinds[position]) ? "" : undefined)
                  .children(h.i),
              gap,
            ),
            filler,
          );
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
          "data-inspected": model.inspecting && cursor?.row === index ? "" : undefined,
        })
        .children(
          h.th
            .class("relation-row-index")
            .attrs({ role: "rowheader", title: "Select row" })
            .on("click", RelationTableMessage.ToggledRow({ row: index }))
            .children(count(number)),
          across(
            model,
            (position) => {
              const cell = cells[position] ?? null;
              const id = cellId(index, position);
              const column = model.columns[position];
              const shown = display(cell, kinds[position], view.labels[column]);
              return h.td
                .key(String(column))
                .id(id)
                .attrs({
                  role: "gridcell",
                  "aria-colindex": colIndex(model, position),
                  "aria-selected": id === active || selected ? "true" : "false",
                  "data-active": id === active ? "" : undefined,
                  "data-tone": shown.tone,
                  "data-numeric": numeric(kinds[position]) ? "" : undefined,
                  title: cell !== null && cell.length > 24 ? cell : undefined,
                })
                .on("click", ({ pointerType }) =>
                  RelationTableMessage.ClickedCell({
                    row: index,
                    column: position,
                    inspect: pointerType === "touch",
                  }),
                )
                .on(
                  "dblclick",
                  RelationTableMessage.ClickedCell({
                    row: index,
                    column: position,
                    inspect: true,
                  }),
                )
                .children(shown.text, shown.muted && h.span.children(shown.muted));
            },
            gap,
          ),
          filler,
        );
    }),
    space > before && spacer("after", space - before),
  );
});

const Caption = RelationTableDef.fragment(
  (h, model: RelationTableModel, view: View, menu: Child) => {
    const props = h.props;
    const { total, labels } = view;
    const busy = h.isRunning(Table.Deliver);
    const allRows = props.data.rows ?? model.catalogTotal;
    const lastVisible = Math.min(total, model.offset + Viewport.fullRows(model));
    const scrolls = model.total !== null && total > Viewport.fullRows(model);
    const hidden = props.data.columns.length - model.columns.length;
    const active = model.filters.length + (hidden > 0 ? 1 : 0) + (model.search ? 1 : 0);
    const status = view.failure
      ? "Rows unavailable"
      : model.total === null
        ? allRows === null
          ? "Loading rows…"
          : `${plural(allRows, "row")} · loading…`
        : scrolls
          ? null
          : allRows !== null && allRows !== total
            ? `${count(total)} of ${plural(allRows, "row")}`
            : plural(total, "row");
    const chip = (
      key: string,
      label: string,
      message: RelationTableMessage,
      remove: string,
    ) =>
      h.li.key(key).children(
        h.button
          .class("relation-chip")
          .attrs({ type: "button", "aria-label": remove, title: remove })
          .on("click", message)
          .children(h.span.children(label), Icon(h, "close", 11)),
      );
    return h.div.class("relation-bar").children(
      h.div.class("relation-bar-start").children(
        model.selected.length > 0
          ? h.span.class("relation-selection").children(
              h.strong.children(`${count(model.selected.length)} selected`),
              Button(h, { variant: "quiet", size: "sm" })
                .attrs({ type: "button" })
                .on("click", RelationTableMessage.RequestedCopy())
                .children(Icon(h, "copy", 13), "Copy rows"),
              Button(h, { variant: "quiet", size: "sm" })
                .attrs({ type: "button" })
                .on("click", RelationTableMessage.ClearedSelection())
                .children("Clear"),
            )
          : h.span
              .class("relation-status")
              .attr("role", "status")
              .children(
                status ??
                  (model.rowInput !== null
                    ? h.form
                        .class("relation-jump")
                        .on("submit", RelationTableMessage.SubmittedJump(), {
                          preventDefault: true,
                        })
                        .children(
                          h.input
                            .ref(JumpField)
                            .attrs({
                              type: "number",
                              min: "1",
                              max: String(total),
                              placeholder: count(model.offset + 1),
                              "aria-label": "Jump to row",
                              required: "",
                            })
                            .value(model.rowInput)
                            .on("input", ({ value }) =>
                              RelationTableMessage.ChangedJumpInput({ value }),
                            )
                            .on(
                              "keydown",
                              ({ key }) =>
                                key === "Escape"
                                  ? RelationTableMessage.ClosedJump()
                                  : undefined,
                              { preventDefault: true },
                            )
                            .on("blur", RelationTableMessage.ClosedJump()),
                          h.span.children(` of ${plural(total, "row")}`),
                        )
                    : [
                        h.button
                          .class("relation-range")
                          .ref(JumpTrigger)
                          .attrs({
                            type: "button",
                            "aria-label": "Jump to row",
                            title: "Jump to row",
                          })
                          .on("click", RelationTableMessage.OpenedJump())
                          .children(`${count(model.offset + 1)}–${count(lastVisible)}`),
                        ` of ${plural(total, "row")}`,
                        allRows !== null && allRows !== total
                          ? ` · ${count(allRows)} total`
                          : "",
                      ]),
                props.data.truncated &&
                  h.span
                    .class("relation-truncated")
                    .children(" · first rows of a larger result"),
              ),
        (model.filters.length > 0 || hidden > 0) &&
          h.ul
            .class("relation-chips")
            .attr("aria-label", "Active row filters")
            .children(
              Filters.chips(model.filters, labels).map(({ label, indices }) =>
                chip(
                  `filter-${indices.join("-")}`,
                  label,
                  RelationTableMessage.RemovedFilters({ indices }),
                  `Remove filter ${label}`,
                ),
              ),
              hidden > 0 &&
                chip(
                  "hidden",
                  `${plural(hidden, "column")} hidden`,
                  RelationTableMessage.ShowedColumns(),
                  "Show all columns",
                ),
              active > 1 &&
                h.li
                  .key("clear")
                  .children(
                    h.button
                      .class("relation-clear")
                      .attrs({ type: "button" })
                      .on("click", RelationTableMessage.ClearedFilters())
                      .children("Clear all"),
                  ),
            ),
        (busy || model.notice || model.download) &&
          h.span
            .class("relation-notice")
            .attr("role", "status")
            .children(
              busy
                ? [
                    "Preparing export…",
                    Button(h, { variant: "quiet", size: "sm" })
                      .attrs({ type: "button" })
                      .on("click", RelationTableMessage.CancelledExport())
                      .children("Cancel export"),
                  ]
                : model.download
                  ? h.a
                      .class("relation-download")
                      .attr("download", model.download.name)
                      .onMount(LinkDownload({ file: model.download }))
                      .children(`Download ${model.download.name}`)
                  : model.notice,
            ),
      ),
      h.div.class("relation-bar-end").children(
        model.searching || model.search !== ""
          ? h.input
              .class("relation-search")
              .ref(SearchField)
              .attrs({
                type: "search",
                "aria-label": "Search rows",
                placeholder: "Search rows",
                maxlength: "4096",
              })
              .value(model.search)
              .on("input", ({ value }) => RelationTableMessage.ChangedSearch({ value }))
              .on(
                "keydown",
                ({ key }) =>
                  key === "Escape" ? RelationTableMessage.ClosedSearch() : undefined,
                { preventDefault: true },
              )
              .on("blur", () =>
                model.search === "" ? RelationTableMessage.ClosedSearch() : undefined,
              )
          : h.button
              .class("md-icon-button relation-tool")
              .attrs({
                type: "button",
                "aria-label": "Search rows",
                title: "Search rows (/)",
              })
              .on("click", RelationTableMessage.OpenedSearch())
              .children(Icon(h, "search", 15)),
        menu,
      ),
    );
  },
);

const SqlPanel = RelationTableDef.fragment((h, model: RelationTableModel) => {
  const props = h.props;
  if (!model.showSql || !exportsSql(props)) {
    return null;
  }
  const sql = loadedSql(h.queries.sql);
  const failed = AsyncResult.isFailure(h.queries.sql);
  const snapshot = Notebook.ready(h.queries.notebook);
  const close = h.button
    .class("md-icon-button")
    .attrs({ type: "button", "aria-label": "Close Selection SQL", title: "Close" })
    .on("click", RelationTableMessage.ClosedSql())
    .children(Icon(h, "close", 14));
  return h.section
    .id(h.id("sql"))
    .ref(SqlSection)
    .class("relation-sql")
    .attrs({ "aria-label": "Selection SQL", tabindex: "-1" })
    .on("keydown", ({ key }) =>
      key === "Escape" ? RelationTableMessage.ClosedSql() : undefined,
    )
    .children(
      h.header.children(h.strong.children("Selection SQL"), close),
      sql !== null
        ? [
            h.div.class("md-code").children(
              CodeTokens(h, {
                key: sql,
                props: { code: sql, language: "sql" },
              }),
            ),
            h.footer.children(
              h.p.children(
                "Reads the live source. Download the rows to keep a snapshot.",
              ),
              Button(h, { variant: "secondary", size: "sm" })
                .attrs({ type: "button" })
                .on("click", RelationTableMessage.RequestedSqlCopy())
                .children(Icon(h, "copy", 13), "Copy SQL"),
              props.addQueryAfter !== undefined &&
                Button(h, { variant: "primary", size: "sm" })
                  .attrs({ type: "button" })
                  .disabled(snapshot === undefined || h.isRunning(Notebook.Edit))
                  .on("click", RelationTableMessage.RequestedQueryCell())
                  .children(Icon(h, "plus", 13), "Add query cell"),
            ),
          ]
        : failed
          ? h.footer.children(
              h.p
                .attr("role", "status")
                .children(
                  readFailure(h.queries.sql.cause, "Could not build SQL."),
                  " Download the rows to keep a snapshot.",
                ),
              Button(h, { variant: "secondary", size: "sm" })
                .attrs({ type: "button" })
                .on("click", RelationTableMessage.RequestedMenu({ open: true }))
                .children("Export snapshot"),
            )
          : h.p.attr("role", "status").children("Preparing SQL…"),
    );
});

const menuLabels = {
  "download-csv": "CSV",
  "download-tsv": "TSV",
  "download-json": "JSON",
  "download-parquet": "Parquet",
} satisfies Record<`download-${Table.ExportFormat}`, string>;

/**
 * Mounts the shared grid. A new key resets it. Under the same key, a replaced result
 * keeps the layout, scroll and filters, and its earlier rows show dimmed until the
 * new revision's rows load.
 */
export const RelationTable = RelationTableDef.make({
  init: ({ props }) => ({
    offset: 0,
    height: 288,
    rowHeight: Viewport.rowHeight,
    from: 0,
    to: Viewport.drawnWhole,
    total: null,
    catalogTotal: null,
    jump: { row: 0, id: 0 },
    rowInput: null,
    active: null,
    inspecting: false,
    selected: [],
    notice: "",
    search: "",
    searching: false,
    filters: [],
    sort: [],
    columns: props.data.columns.map((_, index) => index),
    layout: null,
    menu: false,
    showSql: false,
    panel: null,
    panelFromGrid: false,
    visibleProfiles: [],
    operator: "contains",
    literal: "",
    gridFocused: false,
    attempt: 0,
    download: null,
    heldPages: null,
    heldProfiles: null,
  }),
  update,
  view: (h, model) => {
    const props = h.props;
    const columns = props.data.columns;
    const total = model.total ?? props.data.rows ?? 0;
    const rows = visibleData(
      h.queries.rows,
      model,
      total,
      replaced(model.heldPages, props.data.revision),
    );
    const heldProfiles = replaced(model.heldProfiles, props.data.revision);
    const lastVisible = Math.min(total, model.offset + Viewport.visibleRows(model));
    const failure = h.queries.rows.find(
      ({ args, result }) =>
        args.query.kind === "page" &&
        (lastVisible === 0 || args.query.offset < lastVisible) &&
        args.query.offset + args.query.limit > model.offset &&
        AsyncResult.isFailure(result),
    )?.result;
    const failed =
      failure !== undefined && AsyncResult.isFailure(failure) ? failure.cause : null;
    const waiting =
      failed === null &&
      (model.total === null ||
        rows.some(
          ({ index, cells, stale }) =>
            index >= model.offset &&
            index < lastVisible &&
            (cells === undefined || stale),
        ));
    const labels = columnLabels(columns);
    const { widths, kinds } =
      model.layout ?? columnLayout(columns, labels, [], model.columns);
    const profileOf = (column: number) => {
      const entry = h.queries.profiles.find(
        ({ args }) => args.query.kind === "profile" && args.query.column === column,
      );
      const profile = entry === undefined ? null : loadedProfile(entry.result);
      return {
        profile: profile ?? heldProfiles.find((held) => held.column === column) ?? null,
        result: entry?.result,
      };
    };
    const view: View = {
      total,
      rows,
      labels,
      kinds,
      waiting,
      failure: failed,
      profile: profileOf,
      distributions: distributionsShown(props, model),
      panelTrigger: (column) => h.id("column", String(column)),
    };
    const items = [
      ...formats(props).map((format) => ({
        value: `download-${format}`,
        label: `Download ${menuLabels[`download-${format}` as const]}`,
      })),
      ...(exportsSql(props) ? [{ value: "sql", label: "Selection SQL" }] : []),
    ];
    const busy = h.isRunning(Table.Deliver);
    const keep = Popup.keeper(h);
    const panel = model.panel;
    const panelColumn = panel === null ? null : columns[panel];
    const activeId =
      model.active === null
        ? null
        : model.active.row < 0
          ? h.id("head", String(model.columns[model.active.column]))
          : rows.some(({ index, cells }) => index === model.active?.row && cells)
            ? h.id("value", `${model.active.row}-${model.active.column}`)
            : null;
    const shownColumns = model.columns.filter((_, position) =>
      isDrawn(model, position),
    );
    // The row-number column is as wide as the largest number drawn.
    const digits = count(Math.max(1, rowRange(model, total).end)).length;

    return Popover(h, {
      props: {
        open: panel !== null,
        triggerId: panel === null ? undefined : view.panelTrigger(panel),
        anchor: panel === null ? undefined : h.id("head", String(panel)),
        side: "bottom",
        align: "start",
        sideOffset: 4,
        collisionPadding: 8,
        positionMethod: "fixed",
        // A panel opened from the grid hands focus back to the grid.
        finalFocus: !model.panelFromGrid,
      },
      onEmit: {
        RequestedOpen: ({ triggerId }) => {
          const column = model.columns.find(
            (item) => view.panelTrigger(item) === triggerId,
          );
          return column === undefined
            ? undefined
            : RelationTableMessage.OpenedPanel({ column, fromGrid: false });
        },
        RequestedClose: () => RelationTableMessage.ClosedPanel(),
        Settled: () => undefined,
      },
      view: (popover) => {
        const menu =
          items.length > 0 &&
          Menu(h, {
            props: {
              open: model.menu,
              items: items.map((item) => ({
                ...item,
                disabled: item.value.startsWith("download-") && busy,
              })),
              align: "end",
              side: "bottom",
              sideOffset: 4,
              // Selection SQL takes focus as it opens.
              finalFocus: !model.showSql,
            },
            onEmit: {
              RequestedOpen: () => RelationTableMessage.RequestedMenu({ open: true }),
              RequestedClose: () => RelationTableMessage.RequestedMenu({ open: false }),
              Picked: ({ value }) => RelationTableMessage.PickedMenu({ value }),
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined,
            },
            view: (menu) =>
              h.div.class("relation-menu").children(
                menu
                  .trigger({
                    element: h.button.class("md-icon-button relation-tool").attrs({
                      type: "button",
                      "aria-label": "Table actions",
                      title: "Download, Selection SQL",
                    }),
                  })
                  .children(Icon(h, "more", 17)),
                menu.positioner(h.div.class("md-positioner")).children(
                  menu.popup(h.div.class("md-popup relation-menu-popup")).children(
                    ...keep("menu", menu, () =>
                      items.flatMap((item, index) => [
                        index > 0 &&
                          item.value === "sql" &&
                          menu.separator(h.div.class("relation-menu-separator")),
                        menu
                          .item({
                            element: h.div.class("md-option"),
                            value: item.value,
                          })
                          .children(
                            Icon(h, item.value === "sql" ? "code" : "arrow-down", 15),
                            item.label,
                          ),
                      ]),
                    ),
                  ),
                ),
              ),
          });
        return h.section
          .class("relation-table")
          .attrs({
            // First, where a render finds it in the server's markup.
            "data-incomplete": failed !== null || waiting ? "" : undefined,
            "aria-label": `Table output for ${props.label}`,
            "data-distributions": view.distributions ? "" : undefined,
            "data-relation-query":
              props.data.source.kind === "host"
                ? encodeShown({
                    execution_id: props.data.source.execution,
                    revision: props.data.source.revision,
                    query: pageQuery(model),
                  })
                : undefined,
          })
          .children(
            Caption(h, model, view, menu),
            props.data.since_run !== undefined &&
              h.p
                .class("relation-since")
                .attr("role", "note")
                .children(Relations.sinceRunText(props.data.since_run)),
            SqlPanel(h, model),
            h.div
              .class("relation-scroll")
              .ref(Grid)
              .attrs({
                role: "grid",
                "aria-label": `Rows of ${props.label}`,
                "aria-description":
                  "Arrow keys move between the column headers and cells. On a header, Enter sorts and F opens the column panel. On a row, Enter opens it and Space selects it. Control or Command+A selects the visible rows, and C copies. Slash searches, and G jumps to a row.",
                // An element that is not drawn can't be pointed at.
                "aria-activedescendant":
                  model.active !== null && isDrawn(model, model.active.column)
                    ? (activeId ?? undefined)
                    : undefined,
                "aria-colcount": String(model.columns.length + 1),
                "aria-rowcount": model.total === null ? undefined : String(total + 1),
                "aria-multiselectable": "true",
                "aria-busy": waiting ? "true" : undefined,
                "data-stale": rows.some(({ stale, cells }) => stale && cells)
                  ? ""
                  : undefined,
                tabindex: "0",
              })
              .style({ "--row-digits": String(digits) })
              .onMount(
                Viewport.TrackGridScroll({
                  active: activeId,
                  total,
                  jump: model.jump,
                  widths:
                    model.columns.length > Viewport.drawnWhole
                      ? model.columns.map((column) => widths[column])
                      : [],
                }).pipe(Mount.map(RelationTableMessage.ScrolledGrid)),
              )
              .on("focus", RelationTableMessage.FocusedGrid())
              .on("blur", RelationTableMessage.BlurredGrid())
              .on("keydown", (key) => gridKey(key, model, rows), {
                preventDefault: true,
              })
              .children(
                h.table
                  .attr("role", "presentation")
                  .style({
                    width: tableWidth(
                      model.columns.map((column) => widths[column]),
                      digits,
                    ),
                  })
                  .children(
                    h.colgroup.children(
                      h.col.class("relation-index-col"),
                      model.columns.map((column) =>
                        h.col.key(String(column)).style({
                          width: `${widths[column] + Viewport.columnRoom}ch`,
                        }),
                      ),
                      h.col.key("filler"),
                    ),
                    Header(
                      h,
                      model,
                      view,
                      new Map(
                        shownColumns.map((column) => [
                          column,
                          popover
                            .trigger({
                              element: h.button
                                .class("relation-head-menu")
                                .id(view.panelTrigger(column))
                                .attrs({
                                  type: "button",
                                  tabindex: "-1",
                                  "aria-label": `Column ${labels[column]}: summary and filters`,
                                  title: "Summary, filters, hide (F)",
                                }),
                            })
                            .children(Icon(h, "chevron-down", 13)),
                        ]),
                      ),
                    ),
                    Body(h, model, view),
                  ),
              ),
            model.inspecting &&
              model.active !== null &&
              model.active.row >= 0 &&
              Inspector(
                h,
                h.id("inspector"),
                {
                  row: model.active.row,
                  total,
                  cells: rowAt(h.queries.rows, model.active.row),
                  columns: model.columns.map((index) => ({
                    index,
                    label: labels[index],
                  })),
                  types: columns,
                  kinds,
                  active: model.active.column,
                  filters: model.filters,
                },
                {
                  step: (row) =>
                    RelationTableMessage.MovedCell({
                      row,
                      column: model.active?.column ?? 0,
                    }),
                  focus: (column) =>
                    RelationTableMessage.MovedCell({
                      row: model.active?.row ?? 0,
                      column,
                    }),
                  close: RelationTableMessage.ClosedInspector(),
                  copy: (value) => RelationTableMessage.CopiedValue({ value }),
                  pick: (filters) => RelationTableMessage.PickedFilters({ filters }),
                },
              ),
            popover.portal(h.div)?.children(
              popover
                .positioner(h.div.class("md-positioner relation-panel-positioner"))
                .children(
                  popover
                    .popup(
                      h.div
                        .class("md-popup relation-panel")
                        .attr(
                          "aria-label",
                          panel === null ? undefined : `Column ${labels[panel]}`,
                        ),
                    )
                    .children(
                      ...keep("panel", popover, () =>
                        panel === null || panelColumn === null
                          ? []
                          : [
                              ColumnPanel(
                                h,
                                {
                                  column: panel,
                                  name: labels[panel],
                                  type: panelColumn.type,
                                  kind: kinds[panel],
                                  direction: model.sort.find(
                                    (key) => key.column === panel,
                                  )?.direction,
                                  profile: profileOf(panel).profile,
                                  status: (() => {
                                    const result = profileOf(panel).result;
                                    return result !== undefined &&
                                      AsyncResult.isFailure(result)
                                      ? {
                                          failed: true,
                                          message: readFailure(
                                            result.cause,
                                            "Could not load the column summary.",
                                          ),
                                        }
                                      : { failed: false, message: "Loading summary…" };
                                  })(),
                                  filters: model.filters,
                                  operator: model.operator,
                                  literal: model.literal,
                                  canHide: model.columns.length > 1,
                                },
                                {
                                  sort: (direction) =>
                                    RelationTableMessage.SetSort({
                                      column: panel,
                                      direction,
                                    }),
                                  pick: (filters) =>
                                    RelationTableMessage.PickedFilters({ filters }),
                                  operator: (value) =>
                                    RelationTableMessage.ChangedOperator({ value }),
                                  literal: (value) =>
                                    RelationTableMessage.ChangedLiteral({ value }),
                                  submit: RelationTableMessage.SubmittedFilter(),
                                  hide: RelationTableMessage.HidColumn({
                                    column: panel,
                                  }),
                                  retry: RelationTableMessage.RetriedRead(),
                                  close: RelationTableMessage.ClosedPanel(),
                                },
                              ),
                            ],
                      ),
                    ),
                ),
            ),
          );
      },
    });
  },
}).pipe(Component.provide(Table.layer));
