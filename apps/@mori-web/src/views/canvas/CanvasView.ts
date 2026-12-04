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
 * arrangement, the free places, and the frames are the notebook's canvas in
 * `app_config["mori.canvas"]`, so every browser and agent on the notebook sees a change
 * at once, through `CanvasWrites`. Only the camera is kept per notebook in this
 * browser. A notebook whose host keeps no mori app config, such as one on `marimo edit`,
 * keeps its canvas in a layout file beside the notebook, which the gateway serves as
 * `Layout`. A notebook with neither arranges for this view alone, and the toolbar says so.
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
import * as Canvas from "@mori/protocol/Canvas";
import * as CanvasWrites from "@mori/view/CanvasWrites";
import * as Layout from "@mori/view/Layout";
import type { Report } from "./stage.ts";
import "./canvas.css";

const Camera = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  zoom: Schema.Finite,
});
const CameraJson = Schema.fromJsonString(Camera);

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
    /** The app config etag the stream shows, the base of the next canvas write. */
    etag: Schema.NullOr(Schema.String),
  },
  /** The notebook's layout file changed, for a notebook that keeps its canvas there. */
  ChangedLayout: {},
  LoadedCamera: { key: Schema.String, camera: Schema.NullOr(Camera) },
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
  ClickedRemoveFrame: { id: Schema.String },
  ClickedSpec: {},
  ChangedSpecDraft: { text: Schema.String },
  SubmittedSpec: {},
  SucceededConfigure: {},
  FailedConfigure: { stale: Schema.Boolean, reason: Schema.String },
});
type CanvasViewMessage = typeof CanvasViewMessage.Type;

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};
const cameraKey = (key: string) => `mori.camera:${key}`;

/** Reads where this browser last looked at a notebook's canvas. */
class ReadCamera extends Command.Service<ReadCamera>()("web/canvas/ReadCamera", {
  args: { key: Schema.String },
  success: CanvasViewMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key }: { readonly key: string }) =>
      Effect.sync(() => {
        const text = (() => {
          try {
            return storage()?.getItem(cameraKey(key)) ?? null;
          } catch {
            return null;
          }
        })();
        const camera =
          text === null ? Option.none() : Schema.decodeUnknownOption(CameraJson)(text);
        return CanvasViewMessage.LoadedCamera({
          key,
          camera: Option.getOrNull(camera),
        });
      }),
    ),
  );
}

/** Keeps where this browser looks at a notebook's canvas. The canvas itself is shared. */
class WriteCamera extends Command.Service<WriteCamera>()("web/canvas/WriteCamera", {
  args: { key: Schema.String, camera: Camera },
  success: Schema.Void,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(
      ({
        key,
        camera,
      }: {
        readonly key: string;
        readonly camera: typeof Camera.Type;
      }) =>
        Effect.sync(() => {
          try {
            storage()?.setItem(cameraKey(key), Schema.encodeSync(CameraJson)(camera));
          } catch {
            // A browser that refuses storage keeps the camera for this visit.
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
  /** Where this browser keeps its camera, once the snapshot names the notebook's file. */
  key: Schema.NullOr(Schema.String),
  /** Whether the kept camera was read, so the canvas starts where it was left. */
  restored: Schema.Boolean,
  camera: Schema.NullOr(Camera),
  sizes: Schema.ReadonlyMap(
    Schema.String,
    Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
  ),
  /** The canvas changes this view made that the stream does not show yet. */
  writes: CanvasWrites.State,
  /** Why the host refused the last canvas change. */
  refused: Schema.NullOr(Schema.String),
  /** The cells picked with Shift or a marquee, which Frame composes. */
  picked: Schema.Array(Schema.String),
  /** The spec editor's text while it is open. */
  draft: Schema.NullOr(Schema.String),
  /** Why the spec editor's text can't apply. */
  problem: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

/** Where a notebook's camera is kept: its file on the host, or its id for one without a file. */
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
          etag: AsyncResult.isSuccess(result) ? result.value.appConfigEtag : null,
        }),
    },
    layout: {
      query: Layout.Live,
      args: ({ props }) => View.target(props),
      onChange: () => CanvasViewMessage.ChangedLayout(),
    },
  },
});

/** The canvas to show: the notebook's with this view's unsent changes on top. */
const canvasOf = (snapshot: Snapshot.Snapshot, model: Model) =>
  CanvasWrites.shown(snapshot.canvas, model.writes);

/** The key a node's place uses in the canvas: a cell's name, or its id without one. */
const nodeKey = (snapshot: Snapshot.Snapshot, node: string) => {
  if (node.startsWith("frame:")) {
    return node;
  }
  const cell = snapshot.cells.find((candidate) => candidate.id === node);
  return cell === undefined || cell.name === "_" ? node : cell.name;
};

/** The cells' free places by cell id, read from the canvas's places by node key. */
const freeOf = (snapshot: Snapshot.Snapshot, canvas: Canvas.Canvas) => {
  const free = new Map<string, Position>();
  for (const cell of snapshot.cells) {
    const place =
      canvas.positions[cell.name === "_" ? cell.id : cell.name] ??
      canvas.positions[cell.id];
    if (place !== undefined && Canvas.isPosition(place)) {
      free.set(cell.id, place);
    }
  }
  return free;
};

/** The places frames take relative to other nodes, which hold in every arrangement. */
const relativeOf = (canvas: Canvas.Canvas) =>
  Object.entries(canvas.positions).filter(([, place]) => !Canvas.isPosition(place));

/**
 * The places on screen as points by node key, leaving out frames placed relative to
 * other nodes, so they keep following them.
 */
const pointsOf = (
  snapshot: Snapshot.Snapshot,
  canvas: Canvas.Canvas,
  places: ReadonlyMap<string, { readonly x: number; readonly y: number }>,
) =>
  [...places].flatMap(([id, box]) => {
    const key = nodeKey(snapshot, id);
    const place = canvas.positions[key];
    return place === undefined || Canvas.isPosition(place)
      ? [[key, { x: box.x, y: box.y }] as const]
      : [];
  });

/**
 * The latest arrangements by their inputs, so a render that only moves the camera or
 * changes a result, and a switch back to a recent arrangement, reuse one.
 */
const kept = new Map<string, Arranged>();
const arrangedFor = (snapshot: Snapshot.Snapshot, model: Model): Arranged => {
  const canvas = canvasOf(snapshot, model);
  const free = freeOf(snapshot, canvas);
  const key = JSON.stringify([
    canvas.arrangement,
    snapshot.cells.map((cell) => [
      cell.id,
      cell.engine,
      kindOf(cell, snapshot.operations),
    ]),
    snapshot.edges.map((edge) => [edge.from, edge.to, edge.names]),
    [...model.sizes],
    canvas.arrangement === "free" ? [...free] : [],
    canvas.frames,
    canvas.arrangement === "free" ? canvas.positions : relativeOf(canvas),
  ]);
  const found = kept.get(key);
  if (found !== undefined) {
    kept.delete(key);
    kept.set(key, found);
    return found;
  }
  const arranged = arrange(
    snapshot,
    canvas.arrangement,
    model.sizes,
    free,
    canvas.frames,
    canvas.positions,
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
  (h, snapshot: Snapshot.Snapshot, frame: Spec.Frame) => {
    const id = frame.id;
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
            .on("click", CanvasViewMessage.ClickedRemoveFrame({ id }))
            .children(Icon(h, "close", 13)),
        ),
        h.div.class("canvas-frame-body").children(compose(frame.layout)),
      );
  },
);

const Toolbar = CanvasViewDef.fragment(
  (
    h,
    model: Model,
    arrangement: Canvas.Arrangement,
    composite: boolean,
    shared: boolean,
  ) => {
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
                  "aria-checked": arrangement === option.id ? "true" : "false",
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
        (!shared || model.refused !== null) &&
          h.span
            .class("canvas-toolbar-note")
            .attr("role", "status")
            .children(
              model.refused ??
                "This notebook keeps no canvas, so changes stay in this browser",
            ),
      );
  },
);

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
  const canvas = canvasOf(snapshot, model);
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
  const ids = [
    ...snapshot.cells.map((cell) => cell.id),
    ...canvas.frames.map((frame) => Spec.nodeOf(frame.id)),
  ];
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
    .attrs({ "data-arrangement": canvas.arrangement })
    .onMount(
      Stage({
        places: ids.flatMap((id) => {
          const box = arranged.places.get(id);
          return box === undefined
            ? []
            : [{ id, x: box.x, y: box.y, width: box.width, height: box.height }];
        }),
        links,
        free: canvas.arrangement === "free",
        arrangement: canvas.arrangement,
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
              canvas.frames.map((frame) => Frame(h, snapshot, frame)),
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
      Toolbar(
        h,
        model,
        canvas.arrangement,
        snapshot.composite && engines(snapshot.cells).length > 1,
        snapshot.operations.includes("mori.notebook.configure") ||
          layoutOf(h.queries.layout) !== null,
      ),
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

/** The layout file's canvas, for a notebook that keeps its canvas in one. */
const layoutOf = (result: AsyncResult.AsyncResult<Layout.Layout | null, unknown>) =>
  AsyncResult.isSuccess(result) ? result.value : null;

/**
 * The snapshot with the canvas the notebook keeps: its app config's, or its layout
 * file's with the file's etag as the base of the next write.
 */
const withLayout = (snapshot: Snapshot.Snapshot, layout: Layout.Layout | null) =>
  layout === null
    ? snapshot
    : { ...snapshot, canvas: layout.canvas, appConfigEtag: layout.etag };

/** The notebook's snapshot once it is live, which canvas changes apply to. */
const live = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, unknown>,
  layout: AsyncResult.AsyncResult<Layout.Layout | null, unknown>,
) =>
  AsyncResult.isSuccess(result)
    ? withLayout(result.value, layoutOf(layout))
    : undefined;

/** The messages a canvas write answers with, whichever store took it. */
const answered = Command.match({
  onSuccess: () => CanvasViewMessage.SucceededConfigure(),
  onFailure: (error: Notebook.OperationFailed) =>
    CanvasViewMessage.FailedConfigure({
      stale: error.status === 412,
      reason: error.detail ?? error.title,
    }),
});

/**
 * The next canvas write to send, when one is pending and the notebook permits it, based
 * on the app config the stream shows.
 */
const flush = (
  snapshot: Snapshot.Snapshot | undefined,
  layout: AsyncResult.AsyncResult<Layout.Layout | null, unknown>,
  props: View.Props,
  writes: CanvasWrites.State,
) => {
  const file = layoutOf(layout) !== null;
  const sent =
    snapshot !== undefined &&
    (file || snapshot.operations.includes("mori.notebook.configure"))
      ? CanvasWrites.send(writes, snapshot.appConfigEtag)
      : null;
  if (sent === null || snapshot === undefined) {
    return { writes, command: null };
  }
  const request = {
    target: View.target(props),
    base: sent.write.base,
    canvas: Canvas.apply(snapshot.canvas, sent.write.patch),
  };
  return {
    writes: sent.state,
    command: file
      ? Layout.Write.make(request).pipe(answered)
      : Notebook.Configure.make(request).pipe(answered),
  };
};

const CanvasViewNoDeps = CanvasViewDef.make({
  init: () => ({
    ...initial,
    key: null,
    restored: false,
    camera: null,
    sizes: new Map(),
    writes: CanvasWrites.initial,
    refused: null,
    picked: [],
    draft: null,
    problem: null,
  }),
  update: {
    ChangedNotebook: ($, { results, path, named }) => {
      const key = named ? keyOf($.props, path) : null;
      const snapshot = live($.queries.notebook, $.queries.layout);
      const plan = flush(
        snapshot,
        $.queries.layout,
        $.props,
        CanvasWrites.observed($.model.writes, snapshot?.appConfigEtag ?? null),
      );
      const evolved = $.evolve({ ...observe($.model, results), writes: plan.writes });
      const next = plan.command === null ? evolved : evolved.run(plan.command);
      return key !== null && key !== $.model.key
        ? next.evolve({ key, restored: false }).run(ReadCamera.make({ key }))
        : next;
    },
    ChangedLayout: ($) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      const plan = flush(
        snapshot,
        $.queries.layout,
        $.props,
        CanvasWrites.observed($.model.writes, snapshot?.appConfigEtag ?? null),
      );
      const next = $.evolve({ writes: plan.writes });
      return plan.command === null ? next : next.run(plan.command);
    },
    LoadedCamera: ($, { key, camera }) =>
      key === $.model.key ? $.evolve({ restored: true, camera }) : $.model,
    PickedArrangement: ($, { arrangement }) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      if (snapshot === undefined) {
        return $.model;
      }
      const canvas = canvasOf(snapshot, $.model);
      if (arrangement === canvas.arrangement) {
        return $.model;
      }
      // The first switch to Free keeps the places the user is looking at.
      const positions =
        arrangement === "free" && Object.keys(canvas.positions).length === 0
          ? Object.fromEntries(
              pointsOf(snapshot, canvas, arrangedFor(snapshot, $.model).places),
            )
          : {};
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.change($.model.writes, { arrangement, positions }),
      );
      const next = $.evolve({ writes: plan.writes });
      return plan.command === null ? next : next.run(plan.command);
    },
    MeasuredNodes: ($, { sizes }) =>
      $.evolve({
        sizes: new Map(sizes.map(({ id, width, height }) => [id, { width, height }])),
      }),
    MovedNodes: ($, { positions }) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      if (snapshot === undefined) {
        return $.model;
      }
      const canvas = canvasOf(snapshot, $.model);
      // A drag in another arrangement starts Free from the places on screen.
      const start =
        canvas.arrangement === "free"
          ? []
          : pointsOf(snapshot, canvas, arrangedFor(snapshot, $.model).places);
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.change($.model.writes, {
          arrangement: "free",
          positions: Object.fromEntries([
            ...start,
            ...positions.map(
              ({ id, x, y }) => [nodeKey(snapshot, id), { x, y }] as const,
            ),
          ]),
        }),
      );
      const next = $.evolve({ writes: plan.writes });
      return plan.command === null ? next : next.run(plan.command);
    },
    PickedNodes: ($, { ids }) => $.evolve({ picked: ids }),
    SelectedNode: ($, { cell }) => $.emit(View.Events.Selected({ cell })),
    OpenedNode: ($, { cell }) => $.emit(View.Events.Opened({ cell, view: "notebook" })),
    SettledCamera: ($, { camera }) =>
      $.model.key === null || !$.model.restored
        ? $.evolve({ camera })
        : $.evolve({ camera }).run(
            WriteCamera.make({ key: $.model.key, camera }).pipe(Command.asNoop),
          ),
    ClickedFrameSelection: ($) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      if (snapshot === undefined) {
        return $.model;
      }
      // A frame names its cells by name, which every format keeps, or by id for a
      // cell without a name.
      const names = $.model.picked.flatMap((id) => {
        const cell = Snapshot.cell(snapshot, id);
        return cell === undefined ? [] : [cell.name === "_" ? cell.id : cell.name];
      });
      if (names.length === 0) {
        return $.model;
      }
      const frames = canvasOf(snapshot, $.model).frames;
      const title = `Frame ${frames.length + 1}`;
      const frame = Spec.frameOf(
        Spec.idFor(title, new Set(frames.map((entry) => entry.id))),
        title,
        names,
      );
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.change($.model.writes, { frames: [frame] }),
      );
      const next = $.evolve({
        picked: [],
        draft: $.model.draft === null ? null : Spec.print([...frames, frame]),
        writes: plan.writes,
      });
      return plan.command === null ? next : next.run(plan.command);
    },
    ClickedRemoveFrame: ($, { id }) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      const frames = snapshot === undefined ? [] : canvasOf(snapshot, $.model).frames;
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.change($.model.writes, { remove_frames: [id] }),
      );
      const next = $.evolve({
        draft:
          $.model.draft === null
            ? null
            : Spec.print(frames.filter((frame) => frame.id !== id)),
        writes: plan.writes,
      });
      return plan.command === null ? next : next.run(plan.command);
    },
    ClickedSpec: ($) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      return $.evolve({
        draft:
          $.model.draft === null
            ? Spec.print(
                snapshot === undefined ? [] : canvasOf(snapshot, $.model).frames,
              )
            : null,
        problem: null,
      });
    },
    ChangedSpecDraft: ($, { text }) => $.evolve({ draft: text }),
    SubmittedSpec: ($) => {
      const parsed = Spec.parse($.model.draft ?? "");
      if ("problem" in parsed) {
        return $.evolve({ problem: parsed.problem });
      }
      const snapshot = live($.queries.notebook, $.queries.layout);
      const kept = new Set(parsed.frames.map((frame) => frame.id));
      const removed = (snapshot === undefined ? [] : canvasOf(snapshot, $.model).frames)
        .map((frame) => frame.id)
        .filter((id) => !kept.has(id));
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.change($.model.writes, {
          frames: parsed.frames,
          remove_frames: removed,
        }),
      );
      const next = $.evolve({
        problem: null,
        draft: Spec.print(parsed.frames),
        writes: plan.writes,
      });
      return plan.command === null ? next : next.run(plan.command);
    },
    SucceededConfigure: ($) => {
      const snapshot = live($.queries.notebook, $.queries.layout);
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.succeeded($.model.writes, snapshot?.appConfigEtag ?? null),
      );
      const next = $.evolve({ refused: null, writes: plan.writes });
      return plan.command === null ? next : next.run(plan.command);
    },
    FailedConfigure: ($, { stale, reason }) => {
      const plan = flush(
        live($.queries.notebook, $.queries.layout),
        $.queries.layout,
        $.props,
        CanvasWrites.failed($.model.writes, stale),
      );
      const next = $.evolve({
        refused: stale ? null : `The canvas was not saved: ${reason}`,
        writes: plan.writes,
      });
      return plan.command === null ? next : next.run(plan.command);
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
          : Board(h, withLayout(snapshot, layoutOf(h.queries.layout)), model),
    }),
});

/** The Canvas view, with the commands that keep this browser's camera. */
export const CanvasView = CanvasViewNoDeps.pipe(
  Component.provide([ReadCamera.layer, WriteCamera.layer]),
);
