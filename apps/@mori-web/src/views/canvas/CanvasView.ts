/**
 * Every cell's live result on an infinite canvas, joined by the names that flow
 * between cells, and frames that compose chosen results into views of their own.
 *
 * Each node is a cell: its name, engine, state and freshness above the output the
 * notebook view shows. The toolbar switches between arrangements, which glide the
 * nodes to their new places: dependency layers down or across, a lane per engine,
 * the document's reading order, and a free arrangement the user drags.
 *
 * A frame shows a few cells' outputs laid out as its {@link Spec} describes, such as
 * a chart beside the table it summarizes, and follows every rerun. Selecting nodes
 * and pressing Frame makes one, and the spec editor writes any layout as JSON. The
 * arrangement, the free places, the frames and the camera are kept per notebook in
 * this browser, so a reload finds them where they were.
 *
 * The canvas shares the workspace's selection. Selecting a node or a tile selects
 * its cell in every pane, and selecting a cell elsewhere brings its node into view.
 * A selected cell's output takes the pointer, so its table scrolls and sorts. Enter
 * opens the selected cell in the Notebook view.
 *
 * @module
 */
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Icon, Logo, cellEngineLabel, cellLogo } from "@mori/design";
import type { IconName } from "@mori/design";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import * as View from "@mori/view/View";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AfterglowFields,
  delayOf,
  glows,
  initial,
  observe,
  resultsOf,
} from "../../components/Afterglow.ts";
import { CellOutputView, ConsoleEntryView } from "../../components/Media.ts";
import { duration, statusText } from "../../components/Result.ts";
import { labelText } from "../graph/layout.ts";
import { Arrangement, Position, arrange, engines, kindOf, widths } from "./arrange.ts";
import type { Arranged } from "./arrange.ts";
import * as Spec from "./spec.ts";
import { stage } from "./stage.ts";
import type { Report } from "./stage.ts";
import "./canvas.css";

const Camera = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  zoom: Schema.Finite,
});

/** What the canvas keeps for a notebook between visits. */
const Saved = Schema.Struct({
  arrangement: Arrangement,
  free: Schema.Array(Schema.Struct({ id: Schema.String, ...Position.fields })),
  camera: Schema.NullOr(Camera),
  spec: Schema.optionalKey(Spec.Spec),
});
type Saved = typeof Saved.Type;
const SavedJson = Schema.fromJsonString(Saved);

const Measured = Schema.Struct({
  id: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
});

const CanvasViewMessage = UiSchema.TaggedEnum({
  ChangedNotebook: {
    results: AfterglowFields.glowing,
    /** The notebook's file, or null while the snapshot hasn't named it. */
    path: Schema.NullOr(Schema.String),
    named: Schema.Boolean,
  },
  LoadedArrangement: { key: Schema.String, saved: Schema.NullOr(Saved) },
  PickedArrangement: { arrangement: Arrangement },
  MeasuredNodes: { sizes: Schema.Array(Measured) },
  MovedNodes: {
    positions: Schema.Array(Schema.Struct({ id: Schema.String, ...Position.fields })),
  },
  PickedNodes: { ids: Schema.Array(Schema.String) },
  SelectedNode: { cell: Schema.NullOr(Schema.String) },
  OpenedNode: { cell: Schema.String },
  SettledCamera: { camera: Camera },
  ClickedFrameSelection: {},
  ClickedRemoveFrame: { at: Schema.Number },
  ClickedSpec: {},
  ChangedSpecDraft: { text: Schema.String },
  SubmittedSpec: {},
});
type CanvasViewMessage = typeof CanvasViewMessage.Type;

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};
const storageKey = (key: string) => `mori.canvas:${key}`;

/** Reads what the canvas kept for a notebook in this browser. */
class ReadArrangement extends Command.Service<ReadArrangement>()(
  "web/canvas/ReadArrangement",
  { args: { key: Schema.String }, success: CanvasViewMessage },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key }: { readonly key: string }) =>
      Effect.sync(() => {
        const text = (() => {
          try {
            return storage()?.getItem(storageKey(key)) ?? null;
          } catch {
            return null;
          }
        })();
        const saved =
          text === null ? Option.none() : Schema.decodeUnknownOption(SavedJson)(text);
        return CanvasViewMessage.LoadedArrangement({
          key,
          saved: Option.getOrNull(saved),
        });
      }),
    ),
  );
}

/** Keeps the arrangement, the free places, the frames and the camera for a notebook. */
class WriteArrangement extends Command.Service<WriteArrangement>()(
  "web/canvas/WriteArrangement",
  { args: { key: Schema.String, saved: Saved }, success: Schema.Void, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key, saved }: { readonly key: string; readonly saved: Saved }) =>
      Effect.sync(() => {
        try {
          storage()?.setItem(storageKey(key), Schema.encodeSync(SavedJson)(saved));
        } catch {
          // A browser that refuses storage keeps the arrangement for this visit.
        }
      }),
    ),
  );
}

const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number });

/** Runs the stage on the canvas element and reports what it measures and what the user does. */
const Stage = Mount.makeStream(
  "CanvasStage",
  {
    args: {
      places: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          x: Schema.Number,
          y: Schema.Number,
          width: Schema.Number,
          height: Schema.Number,
        }),
      ),
      links: Schema.Array(
        Schema.Struct({
          key: Schema.String,
          from: Schema.String,
          to: Schema.String,
          d: Schema.String,
          tip: Schema.String,
          label: Schema.NullOr(Point),
        }),
      ),
      free: Schema.Boolean,
      arrangement: Schema.String,
      selected: Schema.NullOr(Schema.String),
      ready: Schema.Boolean,
      camera: Schema.NullOr(Camera),
    },
  },
  (node: HTMLElement, args, changes) =>
    Stream.callback<Report>(
      Effect.fnUntraced(function* (queue) {
        const running = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const started = stage(node, (report) => Queue.offerUnsafe(queue, report));
            started.update(args);
            return started;
          }),
          (started) => Effect.sync(() => started.dispose()),
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => running.update(next)),
        ).pipe(Effect.forkScoped);
      }),
    ),
);

const toMessage = (report: Report): CanvasViewMessage => {
  switch (report._tag) {
    case "Measured":
      return CanvasViewMessage.MeasuredNodes({ sizes: report.sizes });
    case "Moved":
      return CanvasViewMessage.MovedNodes({ positions: report.positions });
    case "Picked":
      return CanvasViewMessage.PickedNodes({ ids: report.ids });
    case "Selected":
      return CanvasViewMessage.SelectedNode({ cell: report.cell });
    case "Opened":
      return CanvasViewMessage.OpenedNode({ cell: report.cell });
    case "Settled":
      return CanvasViewMessage.SettledCamera({ camera: report.camera });
  }
};

const arrangements: ReadonlyArray<{
  readonly id: Arrangement;
  readonly label: string;
  readonly hint: string;
  readonly icon: IconName;
}> = [
  {
    id: "down",
    label: "Down",
    hint: "Dependency layers from top to bottom",
    icon: "layers-down",
  },
  {
    id: "across",
    label: "Across",
    hint: "Dependency layers from left to right",
    icon: "layers-across",
  },
  {
    id: "engines",
    label: "Engines",
    hint: "A lane for each engine, layers aligned",
    icon: "lanes",
  },
  { id: "document", label: "Document", hint: "Cells in reading order", icon: "grid" },
  {
    id: "free",
    label: "Free",
    hint: "Drag nodes anywhere. Shift-drag to select several",
    icon: "move",
  },
];

const Model = Schema.Struct({
  ...AfterglowFields,
  /** Where the arrangement is kept, once the snapshot names the notebook's file. */
  key: Schema.NullOr(Schema.String),
  /** Whether the kept arrangement was read, so the canvas starts where it was left. */
  restored: Schema.Boolean,
  arrangement: Arrangement,
  free: Schema.ReadonlyMap(Schema.String, Position),
  camera: Schema.NullOr(Camera),
  sizes: Schema.ReadonlyMap(
    Schema.String,
    Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
  ),
  spec: Spec.Spec,
  /** The cells picked with Shift or a marquee, which Frame composes. */
  picked: Schema.Array(Schema.String),
  /** The spec editor's text while it is open. */
  draft: Schema.NullOr(Schema.String),
  /** Why the spec editor's text can't apply. */
  problem: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

/** Where a notebook's arrangement is kept: its file on the host, or its id for one without a file. */
const keyOf = (props: View.Props, path: string | null) =>
  `${props.host}:${path ?? props.notebook}`;

const CanvasViewDef = Html.component({
  name: "CanvasView",
  props: View.Props,
  model: Model,
  message: CanvasViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      onChange: (result) =>
        CanvasViewMessage.ChangedNotebook({
          results: resultsOf(result),
          path: AsyncResult.isSuccess(result) ? result.value.path : null,
          named: AsyncResult.isSuccess(result) && result.value.phase === "live",
        }),
    },
  },
});

const save = (model: Model) =>
  WriteArrangement.make({
    key: model.key ?? "",
    saved: {
      arrangement: model.arrangement,
      free: [...model.free].map(([id, at]) => ({ id, ...at })),
      camera: model.camera,
      spec: model.spec,
    },
  }).pipe(Command.asNoop);
/** Whether the model holds what was kept, so writing it can't overwrite an unread arrangement. */
const savable = (model: Model) => model.key !== null && model.restored;

/**
 * The latest arrangements by their inputs, so a render that only moves the camera or
 * changes a result, and a switch back to a recent arrangement, reuse one.
 */
const kept = new Map<string, Arranged>();
const arrangedFor = (snapshot: Snapshot.Snapshot, model: Model): Arranged => {
  const key = JSON.stringify([
    model.arrangement,
    snapshot.cells.map((cell) => [
      cell.id,
      cell.engine,
      kindOf(cell, snapshot.operations),
    ]),
    snapshot.edges.map((edge) => [edge.from, edge.to, edge.names]),
    [...model.sizes],
    model.arrangement === "free" ? [...model.free] : [],
    model.spec,
  ]);
  const found = kept.get(key);
  if (found !== undefined) {
    kept.delete(key);
    kept.set(key, found);
    return found;
  }
  const arranged = arrange(
    snapshot,
    model.arrangement,
    model.sizes,
    model.free,
    model.spec,
  );
  kept.set(key, arranged);
  if (kept.size > 8) {
    kept.delete(kept.keys().next().value ?? key);
  }
  return arranged;
};

/** The cell a spec names, by id, by name, or by the label the views show. */
const resolve = (snapshot: Snapshot.Snapshot, name: string) =>
  snapshot.cells.find((cell) => cell.id === name) ??
  snapshot.cells.find((cell) => cell.name === name) ??
  snapshot.cells.find((cell) => cell.label === name);

const summaryOf = (cell: Snapshot.Cell, operations: ReadonlyArray<string>) => {
  if (cell.error !== null) {
    return cell.error.name ?? "Error";
  }
  const table = Table.source(cell.output, operations);
  if (table !== null) {
    const rows =
      table.rows === null ? "" : `${table.rows.toLocaleString("en")} rows · `;
    return `${rows}${table.columns.length} columns`;
  }
  switch (kindOf(cell, operations)) {
    case "frame":
    case "prose":
      return "Text";
    case "image":
      return "Chart";
    case "text":
      return clip(cell.output?.data.trim() ?? "", 40);
    case "console":
      return "Console";
    default:
      return statusText(cell);
  }
};

const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const metaOf = (cell: Snapshot.Cell) => {
  if (
    cell.status === "current" &&
    cell.startedAt !== null &&
    cell.completedAt !== null
  ) {
    return duration(cell.completedAt - cell.startedAt);
  }
  return cell.status === "outdated" ? "outdated" : statusText(cell);
};

/** What a cell shows: its error, its output, its console, or why it shows nothing yet. */
const Output = CanvasViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, cell: Snapshot.Cell) =>
    h.div
      .class("canvas-node-output")
      .children(
        cell.error !== null
          ? h.pre
              .class("canvas-node-error")
              .children(
                cell.error.name === null
                  ? cell.error.message
                  : `${cell.error.name}: ${cell.error.message}`,
              )
          : cell.output !== null
            ? CellOutputView(h, View.target(h.props), cell, snapshot.operations)
            : cell.console.length > 0
              ? h.div
                  .class("canvas-node-console")
                  .children(
                    cell.console.slice(-8).map((entry) => ConsoleEntryView(h, entry)),
                  )
              : h.p
                  .class("canvas-node-empty")
                  .children(
                    cell.status === "running" || cell.status === "queued"
                      ? "Waiting for output…"
                      : cell.status === "unexecuted"
                        ? "Not run yet"
                        : "No output",
                  ),
      ),
);

const Node = CanvasViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    cell: Snapshot.Cell,
    relation: string | undefined,
    glowing: ReadonlyMap<string, string>,
    readsFrom: string,
  ) => {
    const selected = h.props.selected === cell.id;
    const kind = kindOf(cell, snapshot.operations);
    const logo = cell.engine === null ? undefined : cellLogo(cell.engine);
    const engine = cell.engine === null ? null : cellEngineLabel(cell.engine);
    const status = cell.status === "outdated" ? "outdated" : statusText(cell);

    return h.article
      .key(cell.id)
      .class("canvas-node")
      .attrs({
        "data-node": cell.id,
        "data-status": cell.status,
        "data-kind": kind,
        "data-relation": relation,
        "data-live": selected ? "" : undefined,
        "aria-current": selected ? "true" : undefined,
        "aria-label": [cell.label, engine, status].filter(Boolean).join(", "),
        "aria-description": readsFrom === "" ? undefined : readsFrom,
        tabindex: selected ? "0" : "-1",
      })
      .style({
        width: `${widths[kind]}px`,
        "--label-length": String(cell.label.length),
      })
      .children(
        h.header.class("canvas-node-head").children(
          h.span.class("canvas-node-mark").attr("aria-hidden", "true"),
          h.span.class("canvas-node-label").children(cell.label),
          logo !== undefined &&
            h.span
              .class("canvas-node-logo")
              .attrs({ title: engine ?? undefined, "aria-hidden": "true" })
              .children(Logo(h, logo, 14)),
          h.span
            .class("canvas-node-meta")
            .children(
              (cell.status === "running" || cell.status === "queued") &&
                Dot(h, cell.status),
              status === "current" ? metaOf(cell) : status,
            ),
        ),
        cell.status === "outdated" &&
          cell.detail !== null &&
          h.p.class("canvas-node-reason").children(clip(cell.detail, 120)),
        h.div.class("canvas-node-body").children(Output(h, snapshot, cell)),
        h.div
          .class("canvas-node-summary")
          .attr("aria-hidden", "true")
          .children(
            h.span.class("canvas-node-summary-label").children(cell.label),
            h.span
              .class("canvas-node-summary-text")
              .children(summaryOf(cell, snapshot.operations)),
          ),
        glows(glowing, cell) &&
          h.span
            .key(`glow-${cell.execution}`)
            .class("canvas-node-glow")
            .attr("aria-hidden", "true")
            .style({ animationDelay: delayOf(cell.layer) }),
      );
  },
);

/** One cell's output in a frame, under a quiet label. */
const Tile = CanvasViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, name: string, width: number | undefined) => {
    const cell = resolve(snapshot, name);
    if (cell === undefined) {
      return h.div
        .class("canvas-tile")
        .attr("data-missing", "")
        .style({ width: `${width ?? 260}px` })
        .children(h.p.class("canvas-tile-missing").children(`No cell named “${name}”`));
    }
    const selected = h.props.selected === cell.id;
    const kind = kindOf(cell, snapshot.operations);
    return h.div
      .class("canvas-tile")
      .attrs({
        "data-cell": cell.id,
        "data-status": cell.status,
        "data-kind": kind,
        "data-live": selected ? "" : undefined,
        "aria-current": selected ? "true" : undefined,
        role: "group",
        "aria-label": `${cell.label}, ${cell.status === "outdated" ? "outdated" : statusText(cell)}`,
      })
      .style({ width: `${width ?? widths[kind]}px` })
      .children(
        h.div
          .class("canvas-tile-head")
          .children(
            Dot(h, cell.status),
            h.span.class("canvas-tile-label").children(cell.label),
            h.span.class("canvas-tile-meta").children(metaOf(cell)),
          ),
        Output(h, snapshot, cell),
      );
  },
);

const Frame = CanvasViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, frame: Spec.Frame, id: string, at: number) => {
    const count = new Set(Spec.cells(frame.layout)).size;
    // A frame's layout: tiles in rows, columns and grids, as the spec nests them.
    const compose = (layout: Spec.Layout): ReturnType<typeof Tile> => {
      if (typeof layout === "string") {
        return Tile(h, snapshot, layout, undefined);
      }
      if ("cell" in layout) {
        return Tile(h, snapshot, layout.cell, layout.width);
      }
      if ("row" in layout) {
        return h.div.class("canvas-frame-row").children(layout.row.map(compose));
      }
      if ("column" in layout) {
        return h.div.class("canvas-frame-column").children(layout.column.map(compose));
      }
      return h.div
        .class("canvas-frame-grid")
        .style({ gridTemplateColumns: `repeat(${layout.columns ?? 3}, auto)` })
        .children(layout.grid.map(compose));
    };
    return h.section
      .key(Spec.nodeOf(id))
      .class("canvas-frame")
      .attrs({
        "data-node": Spec.nodeOf(id),
        "aria-label": `Frame: ${frame.title}`,
        tabindex: "-1",
      })
      .children(
        h.header.class("canvas-frame-head").children(
          h.span.class("canvas-frame-title").children(frame.title),
          h.span
            .class("canvas-frame-count")
            .children(`${count} ${count === 1 ? "cell" : "cells"}`),
          h.button
            .class("canvas-frame-remove")
            .attrs({
              type: "button",
              "aria-label": `Remove frame ${frame.title}`,
              title: "Remove this frame",
            })
            .on("click", CanvasViewMessage.ClickedRemoveFrame({ at }))
            .children(Icon(h, "close", 13)),
        ),
        h.div.class("canvas-frame-body").children(compose(frame.layout)),
      );
  },
);

const Toolbar = CanvasViewDef.fragment((h, model: Model, composite: boolean) => {
  const picked = model.picked.filter((id) => !id.startsWith("frame:"));
  return h.div
    .class("canvas-toolbar")
    .attr("data-canvas-chrome", "")
    .children(
      h.div
        .class("canvas-arrangements")
        .attrs({ role: "radiogroup", "aria-label": "Arrangement" })
        .children(
          arrangements.map((option) =>
            h.button
              .key(option.id)
              .class("canvas-arrangement")
              .attrs({
                type: "button",
                role: "radio",
                "aria-label": option.label,
                "aria-checked": model.arrangement === option.id ? "true" : "false",
                title: option.hint,
              })
              .disabled(option.id === "engines" && !composite)
              .on(
                "click",
                CanvasViewMessage.PickedArrangement({ arrangement: option.id }),
              )
              .children(Icon(h, option.icon, 15), h.span.children(option.label)),
          ),
        ),
      h.span.class("canvas-toolbar-sep").attr("aria-hidden", "true"),
      h.button
        .class("canvas-arrangement")
        .attrs({
          type: "button",
          "aria-label":
            picked.length === 0 ? "Frame" : `Frame ${picked.length} selected cells`,
          title:
            picked.length === 0
              ? "Shift-click or Shift-drag cells, then frame them as a view of their own"
              : "Frame the selected cells as a view of their own",
        })
        .disabled(picked.length === 0)
        .on("click", CanvasViewMessage.ClickedFrameSelection())
        .children(
          Icon(h, "frame", 15),
          h.span.children(picked.length === 0 ? "Frame" : `Frame ${picked.length}`),
        ),
      h.button
        .class("canvas-arrangement")
        .attrs({
          type: "button",
          "aria-label": "Spec",
          "aria-pressed": model.draft === null ? "false" : "true",
          title: "Write the canvas's frames as JSON",
        })
        .on("click", CanvasViewMessage.ClickedSpec())
        .children(Icon(h, "code", 15), h.span.children("Spec")),
    );
});

const Editor = CanvasViewDef.fragment((h, draft: string, problem: string | null) =>
  h.aside
    .class("canvas-spec")
    .attrs({ "data-canvas-chrome": "", "aria-label": "Canvas spec editor" })
    .children(
      h.header.class("canvas-spec-head").children(
        h.span.class("canvas-spec-title").children("Canvas spec"),
        h.button
          .class("md-icon-button")
          .attrs({ type: "button", "aria-label": "Close the spec editor" })
          .on("click", CanvasViewMessage.ClickedSpec())
          .children(Icon(h, "close", 14)),
      ),
      h.p
        .class("canvas-spec-help")
        .children(
          'Each frame has a title and a layout. A layout is a cell name, { "cell", "width" }, or a "row", "column" or "grid" of layouts.',
        ),
      h.textarea
        .class("canvas-spec-text")
        .attrs({ "aria-label": "Canvas spec", spellcheck: "false" })
        .value(draft)
        .on("input", ({ value }) => CanvasViewMessage.ChangedSpecDraft({ text: value }))
        .on("keydown", ({ key, meta, ctrl }) =>
          key === "Enter" && (meta || ctrl)
            ? CanvasViewMessage.SubmittedSpec()
            : undefined,
        ),
      problem !== null &&
        h.p.class("canvas-spec-problem").attr("role", "alert").children(problem),
      h.div
        .class("canvas-spec-actions")
        .children(
          h.button
            .class("md-button")
            .attrs({ type: "button", "data-variant": "primary" })
            .on("click", CanvasViewMessage.SubmittedSpec())
            .children("Apply"),
        ),
    ),
);

const Zoom = CanvasViewDef.fragment((h) =>
  h.div
    .class("canvas-zoom")
    .attrs({ "data-canvas-chrome": "", role: "toolbar", "aria-label": "Zoom" })
    .children(
      h.button
        .class("canvas-zoom-button")
        .attrs({
          type: "button",
          "data-camera": "out",
          "aria-label": "Zoom out",
          title: "Zoom out (−)",
        })
        .children(Icon(h, "minus", 15)),
      h.button
        .class("canvas-zoom-level")
        .attrs({
          type: "button",
          "data-camera": "reset",
          "data-zoom-label": "",
          "aria-label": "Zoom to 100%",
          title: "Zoom to 100% (Shift 0)",
        })
        .children("100%"),
      h.button
        .class("canvas-zoom-button")
        .attrs({
          type: "button",
          "data-camera": "in",
          "aria-label": "Zoom in",
          title: "Zoom in (+)",
        })
        .children(Icon(h, "plus", 15)),
      h.span.class("canvas-zoom-sep").attr("aria-hidden", "true"),
      h.button
        .class("canvas-zoom-button")
        .attrs({
          type: "button",
          "data-camera": "fit",
          "aria-label": "Zoom to fit",
          title: "Zoom to fit (Shift 1)",
        })
        .children(Icon(h, "fit", 15)),
      h.button
        .class("canvas-zoom-button")
        .attrs({
          type: "button",
          "data-camera": "selection",
          "aria-label": "Zoom to selection",
          title: "Zoom to selection (Shift 2)",
        })
        .children(Icon(h, "focus", 15)),
    ),
);

const Board = CanvasViewDef.fragment((h, snapshot: Snapshot.Snapshot, model: Model) => {
  const arranged = arrangedFor(snapshot, model);
  const selected = h.props.selected;
  const byId = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const frameIds = Spec.ids(model.spec);
  const up =
    selected === null ? new Set<string>() : Snapshot.upstream(snapshot, selected);
  const down =
    selected === null ? new Set<string>() : Snapshot.downstream(snapshot, selected);
  const relationOf = (id: string) =>
    selected === null
      ? undefined
      : id === selected
        ? "selected"
        : up.has(id)
          ? "upstream"
          : down.has(id)
            ? "downstream"
            : "dim";
  const linkRelation = (from: string, to: string) => {
    if (selected === null) {
      return undefined;
    }
    if ((to === selected || up.has(to)) && up.has(from)) {
      return "upstream";
    }
    if ((from === selected || down.has(from)) && down.has(to)) {
      return "downstream";
    }
    return "dim";
  };
  const linkState = (to: string) => {
    const status = byId.get(to)?.status;
    return status === "running" || status === "queued"
      ? "flowing"
      : status === "outdated"
        ? "outdated"
        : undefined;
  };
  const reads = (cell: Snapshot.Cell) =>
    arranged.routes
      .filter((route) => route.to === cell.id)
      .map(
        (route) =>
          `reads ${route.names.join(", ")} from ${byId.get(route.from)?.label ?? route.from}`,
      )
      .join("; ");
  const ids = [...snapshot.cells.map((cell) => cell.id), ...frameIds.map(Spec.nodeOf)];
  const ready = ids.every((id) => model.sizes.has(id));
  const labelled = new Set<string>();
  const links = arranged.routes.map((route) => ({
    key: JSON.stringify([route.from, route.to]),
    from: route.from,
    to: route.to,
    d: route.d,
    tip: route.tip,
    label: route.label,
  }));

  return h.div
    .class("canvas")
    .attrs({ "data-arrangement": model.arrangement })
    .onMount(
      Stage({
        places: ids.flatMap((id) => {
          const box = arranged.places.get(id);
          return box === undefined
            ? []
            : [{ id, x: box.x, y: box.y, width: box.width, height: box.height }];
        }),
        links,
        free: model.arrangement === "free",
        arrangement: model.arrangement,
        selected,
        ready: ready && model.restored,
        camera: model.camera,
      }).pipe(Mount.map(toMessage)),
    )
    .children(
      h.div
        .class("canvas-viewport")
        .attrs({
          "data-canvas-viewport": "",
          tabindex: "0",
          role: "region",
          "aria-label": "Results canvas",
          "aria-describedby": "canvas-keys",
        })
        .children(
          h.div
            .class("canvas-layer")
            .attr("data-canvas-layer", "")
            .children(
              arranged.lanes.map((lane) => {
                const logo = cellLogo(lane.engine);
                return h.div
                  .key(`lane-${lane.engine}`)
                  .class("canvas-lane")
                  .attr("aria-hidden", "true")
                  .style({
                    transform: `translate(${lane.x}px, ${lane.y}px)`,
                    width: `${lane.width}px`,
                    height: `${lane.height}px`,
                  })
                  .children(
                    h.span
                      .class("canvas-lane-title")
                      .children(logo !== undefined && Logo(h, logo, 14), lane.title),
                  );
              }),
              h.svg
                .class("canvas-edges")
                .attrs({ "aria-hidden": "true", width: "1", height: "1" })
                .children(
                  links.map((link) => {
                    const from = byId.get(link.from);
                    const to = byId.get(link.to);
                    const handoff = Composite.crosses(
                      from?.engine ?? null,
                      to?.engine ?? null,
                    );
                    return h.g
                      .key(link.key)
                      .class("canvas-edge")
                      .attrs({
                        "data-edge": link.key,
                        "data-handoff": handoff ? "" : undefined,
                        "data-relation": linkRelation(link.from, link.to),
                        "data-state": linkState(link.to),
                      })
                      .children(
                        h.path
                          .class("canvas-edge-line")
                          .attrs({ "data-line": "", d: link.d }),
                        h.path
                          .class("canvas-edge-tip")
                          .attrs({ "data-tip": "", d: link.tip }),
                      );
                  }),
                  arranged.routes.map((route, at) => {
                    const link = links[at];
                    // A value read by several cells is named once, on its first edge.
                    const named = JSON.stringify([route.from, route.names]);
                    if (
                      link === undefined ||
                      route.names.length === 0 ||
                      labelled.has(named)
                    ) {
                      return null;
                    }
                    labelled.add(named);
                    return h.g
                      .key(`label-${link.key}`)
                      .class("canvas-edge-label")
                      .attrs({
                        "data-edge-label": link.key,
                        "data-relation": linkRelation(route.from, route.to),
                        transform:
                          route.label === null
                            ? ""
                            : `translate(${route.label.x} ${route.label.y})`,
                      })
                      .children(
                        h.svgText
                          .attrs({ "text-anchor": "middle", dy: "0.35em" })
                          .children(labelText(route.names)),
                      );
                  }),
                ),
              snapshot.cells.map((cell) =>
                Node(
                  h,
                  snapshot,
                  cell,
                  relationOf(cell.id),
                  model.glowing,
                  reads(cell),
                ),
              ),
              model.spec.frames.map((frame, at) =>
                Frame(h, snapshot, frame, frameIds[at] ?? `frame-${at + 1}`, at),
              ),
              h.svg.class("canvas-guides").attrs({
                "data-canvas-guides": "",
                "aria-hidden": "true",
                width: "1",
                height: "1",
              }),
            ),
          h.div
            .class("canvas-marquee")
            .attrs({ "data-canvas-marquee": "", "aria-hidden": "true" }),
        ),
      Toolbar(h, model, snapshot.composite && engines(snapshot.cells).length > 1),
      Zoom(h),
      h.canvas.class("canvas-minimap").attrs({
        "data-canvas-minimap": "",
        "data-canvas-chrome": "",
        "aria-hidden": "true",
      }),
      model.draft !== null && Editor(h, model.draft, model.problem),
      h.p
        .class("canvas-keys")
        .attr("id", "canvas-keys")
        .children(
          "Arrow keys move between cells along the graph. Enter opens the cell in the notebook. Escape clears the selection. Plus and minus zoom, Shift 1 fits every cell.",
        ),
    );
});

const withSave = <M>(next: M, model: Model, write: (model: Model) => M) =>
  savable(model) ? write(model) : next;

const CanvasViewNoDeps = CanvasViewDef.make({
  init: () => ({
    ...initial,
    key: null,
    restored: false,
    arrangement: "down",
    free: new Map(),
    camera: null,
    sizes: new Map(),
    spec: Spec.empty,
    picked: [],
    draft: null,
    problem: null,
  }),
  update: {
    ChangedNotebook: ($, { results, path, named }) => {
      const next = $.evolve(observe($.model, results));
      const key = named ? keyOf($.props, path) : null;
      return key !== null && key !== $.model.key
        ? next.evolve({ key, restored: false }).run(ReadArrangement.make({ key }))
        : next;
    },
    LoadedArrangement: ($, { key, saved }) =>
      key !== $.model.key
        ? $.model
        : saved === null
          ? $.evolve({ restored: true })
          : $.evolve({
              restored: true,
              arrangement: saved.arrangement,
              free: new Map(saved.free.map(({ id, x, y }) => [id, { x, y }])),
              camera: saved.camera,
              spec: saved.spec ?? Spec.empty,
            }),
    PickedArrangement: ($, { arrangement }) => {
      if (arrangement === $.model.arrangement) {
        return $.model;
      }
      const snapshot = AsyncResult.isSuccess($.queries.notebook)
        ? $.queries.notebook.value
        : undefined;
      // The first switch to Free keeps the places the user is looking at.
      const free =
        arrangement === "free" && $.model.free.size === 0 && snapshot !== undefined
          ? new Map(
              [...arrangedFor(snapshot, $.model).places].map(([id, box]) => [
                id,
                { x: box.x, y: box.y },
              ]),
            )
          : $.model.free;
      const model = { ...$.model, arrangement, free };
      const next = $.evolve({ arrangement, free });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
    MeasuredNodes: ($, { sizes }) =>
      $.evolve({
        sizes: new Map(sizes.map(({ id, width, height }) => [id, { width, height }])),
      }),
    MovedNodes: ($, { positions }) => {
      const free = new Map([
        ...($.model.arrangement === "free" ? $.model.free : []),
        ...positions.map(({ id, x, y }) => [id, { x, y }] as const),
      ]);
      const model = { ...$.model, arrangement: "free" as const, free };
      const next = $.evolve({ arrangement: "free", free });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
    PickedNodes: ($, { ids }) => $.evolve({ picked: ids }),
    SelectedNode: ($, { cell }) => $.emit(View.Events.Selected({ cell })),
    OpenedNode: ($, { cell }) => $.emit(View.Events.Opened({ cell, view: "notebook" })),
    SettledCamera: ($, { camera }) => {
      const model = { ...$.model, camera };
      const next = $.evolve({ camera });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
    ClickedFrameSelection: ($) => {
      const snapshot = AsyncResult.isSuccess($.queries.notebook)
        ? $.queries.notebook.value
        : undefined;
      // A frame made from a selection names its cells by id, which stays unique and
      // survives a rename. Names are for frames a person writes in the spec.
      const names = $.model.picked.flatMap((id) => {
        const cell = snapshot === undefined ? undefined : Snapshot.cell(snapshot, id);
        return cell === undefined ? [] : [cell.id];
      });
      if (names.length === 0) {
        return $.model;
      }
      const spec = {
        frames: [
          ...$.model.spec.frames,
          Spec.frameOf(`Frame ${$.model.spec.frames.length + 1}`, names),
        ],
      };
      const model = { ...$.model, spec, picked: [] };
      const next = $.evolve({
        spec,
        picked: [],
        draft: $.model.draft === null ? null : Spec.print(spec),
      });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
    ClickedRemoveFrame: ($, { at }) => {
      const spec = { frames: $.model.spec.frames.filter((_, index) => index !== at) };
      const model = { ...$.model, spec };
      const next = $.evolve({
        spec,
        draft: $.model.draft === null ? null : Spec.print(spec),
      });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
    ClickedSpec: ($) =>
      $.evolve({
        draft: $.model.draft === null ? Spec.print($.model.spec) : null,
        problem: null,
      }),
    ChangedSpecDraft: ($, { text }) => $.evolve({ draft: text }),
    SubmittedSpec: ($) => {
      const parsed = Spec.parse($.model.draft ?? "");
      if ("problem" in parsed) {
        return $.evolve({ problem: parsed.problem });
      }
      const model = { ...$.model, spec: parsed.spec };
      const next = $.evolve({ spec: parsed.spec, problem: null });
      return withSave(next, model, (kept) => next.run(save(kept)));
    },
  },
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the notebook…"),
      onFailure: () =>
        h.p.class("view-empty").children("The notebook's stream stopped."),
      onSuccess: ({ value: snapshot }) =>
        snapshot.cells.length === 0
          ? h.p
              .class("view-empty")
              .children(
                snapshot.phase === "live"
                  ? "This notebook has no cells yet."
                  : "Reading the notebook…",
              )
          : Board(h, snapshot, model),
    }),
});

/** The Canvas view, with the commands that keep its arrangement. */
export const CanvasView = CanvasViewNoDeps.pipe(
  Component.provide([ReadArrangement.layer, WriteArrangement.layer]),
);
