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
 * at once. `CanvasChanges.ts` sends them, so a change outlives this pane. Only the camera is kept per notebook in this
 * browser. A notebook whose host keeps no mori app config, such as one on `marimo edit`,
 * keeps its canvas in a layout file beside the notebook, which the gateway serves as
 * `Layout`. A notebook with neither arranges for this view alone, and the toolbar says so.
 * While the layout file does not read, the canvas takes no changes and says why.
 *
 * The canvas shares the workspace's selection. Selecting a node or a tile selects
 * its cell in every pane, and selecting a cell elsewhere brings its node into view.
 * An agent in the browser frames chosen cells through `workspace_show`, which glides
 * the camera to them as Zoom to selection does.
 * A selected cell's output takes the pointer, so its table scrolls and sorts. Enter
 * opens the selected cell in the Notebook view.
 *
 * An output that costs much, such as a table, is drawn once the stage reports that the
 * camera came near its card, and `near.ts` decides which those are. Until then the card
 * takes the height the output is expected to have, so the arrangement holds.
 *
 * @module
 */
import { Command, Mount, UiSchema } from "effect/ui";
import { ContextMenu, Menu } from "effect/ui/kit";
import type { ContextMenuParts } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Dot, Icon, Logo } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import * as Composite from "@mori/view/Composite";
import { kitStyles } from "@mori/design/Kit";
import { sx } from "@mori/design/sx";
import * as stylex from "@stylexjs/stylex";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import * as View from "@mori/view/View";
import { Effect, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Bridge from "../../agent/Bridge.ts";
import { offerNow } from "../../components/offerNow.ts";
import {
  AfterglowFields,
  TouchedCells,
  agentCalls,
  delayOf,
  glowOf,
  initial,
  observe,
  resultsOf,
  touch,
} from "../../components/Afterglow.ts";
import { FrameView, OutputView, metaOf } from "@mori/render/Cards";
import { statusText } from "@mori/render/Result";
import { labelText } from "../graph/layout.ts";
import * as Actions from "./Actions.ts";
import {
  Arrangement,
  Position,
  arrange,
  engines,
  frameSize,
  isEmpty,
  shownOf,
  sizeOf,
} from "./arrange.ts";
import { fileOf, storeOf } from "./store.ts";
import type { Store } from "./store.ts";
import type { Arranged } from "./arrange.ts";
import * as CanvasChanges from "./CanvasChanges.ts";
import * as Spec from "./spec.ts";
import * as Near from "./near.ts";
import * as CanvasPlace from "./place.ts";
import { stage } from "./stage.ts";
import * as Canvas from "@mori/protocol/Canvas";
import * as CanvasWrites from "@mori/view/CanvasWrites";
import * as Layout from "@mori/view/Layout";
import type { Place, Report } from "./stage.ts";
import "./canvas.css";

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
    /** Whether the snapshot is the notebook's, so its file is known. */
    named: Schema.Boolean,
  },
  /** The notebook's layout file changed, for a notebook that keeps its canvas there. */
  ChangedLayout: {},

  PickedArrangement: { arrangement: Arrangement },
  MeasuredNodes: { sizes: Schema.Array(Measured) },
  MovedNodes: {
    positions: Schema.Array(Schema.Struct({ id: Schema.String, ...Position.fields })),
  },
  PickedNodes: { ids: Schema.Array(Schema.String) },
  SelectedNode: { cell: Schema.NullOr(Schema.String) },
  OpenedNode: { cell: Schema.String },
  /** The camera came near these cards, which hold their output from now on. */
  NearedNodes: { ids: Schema.Array(Schema.String) },
  /** The node the next menu is about, or null for the canvas. */
  AimedMenu: { node: Schema.NullOr(Schema.String) },

  RequestedMenu: { at: Schema.Literals(["pointer", "controls"]) },
  ClosedMenu: {},
  /** Picked `action` in a menu of `node`, or of the canvas. */
  PickedAction: { node: Schema.NullOr(Schema.String), action: Schema.String },
  ClickedFrameSelection: {},
  ClickedRemoveFrame: { id: Schema.String },
  ClickedSpec: {},
  ChangedSpecDraft: { text: Schema.String },
  SubmittedSpec: {},
  TouchedCells,
  AgentFramed: { key: Schema.String, cells: Schema.Array(Schema.String) },
  StageFramed: { key: Schema.String },
});
type CanvasViewMessage = typeof CanvasViewMessage.Type;

const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number });

/** What the stage was last asked for, by an agent or from a menu, with its cells as named. */
const Requested = Schema.Struct({
  key: Schema.String,
  act: Schema.Literals(["frame", "read", "fit", "actual", "pick", "unpick"]),
  cells: Schema.Array(Schema.String),
});

/** Runs the stage on the canvas element and reports what it measures and what the user does. */
export const Stage = Mount.makeStream(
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
          empty: Schema.Boolean,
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
      movable: Schema.Boolean,
      arrangement: Schema.String,
      selected: Schema.NullOr(Schema.String),
      ready: Schema.Boolean,
      /** What this browser keeps the camera's place under. */
      key: Schema.String,
      request: Schema.NullOr(Requested),
    },
  },
  (node: HTMLElement, args, changes) =>
    Stream.callback<Report>(
      Effect.fnUntraced(function* (queue) {
        const offer = yield* offerNow(queue);
        const whole = yield* Near.Whole;
        // The notebook's file, which names the key, may come after the canvas mounts.
        let { key } = args;
        const running = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const places = {
              recall: () => CanvasPlace.recall(key),
              keep: (place: CanvasPlace.Place) => CanvasPlace.keep(key, place),
            };
            const started = stage(node, whole, places, (report) => {
              // Where someone dropped a node is kept before the page can go.
              if (report._tag === "Moved") {
                offer(report);
              } else {
                Queue.offerUnsafe(queue, report);
              }
            });
            started.update(args);
            return started;
          }),
          (started) => Effect.sync(() => started.dispose()),
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            key = next.key;
            running.update(next);
          }),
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
    case "Neared":
      return CanvasViewMessage.NearedNodes({ ids: report.ids });
    case "Aimed":
      return CanvasViewMessage.AimedMenu({ node: report.node });

    case "Framed":
      return CanvasViewMessage.StageFramed({ key: report.key });
  }
};

const Model = Schema.Struct({
  ...AfterglowFields,
  /** What this browser keeps the camera under, once the snapshot names the notebook's file. */
  key: Schema.NullOr(Schema.String),
  sizes: Schema.ReadonlyMap(
    Schema.String,
    Schema.Struct({ width: Schema.Finite, height: Schema.Finite }),
  ),
  /** The nodes that hold their live output, or are about to. */
  near: Schema.Array(Schema.String),
  /** Which menu is open, and the node a menu at the pointer is about. */
  menu: Schema.NullOr(Schema.Literals(["pointer", "controls"])),
  aimed: Schema.NullOr(Schema.String),
  /** The cells picked with Shift, a marquee or a menu, which Frame composes. */
  picked: Schema.Array(Schema.String),
  /** The spec editor's text while it is open. */
  draft: Schema.NullOr(Schema.String),
  /**
   * What the stage was last asked for. An agent names cells as it knows them, and a pane
   * that opens with its request reads it before its notebook, so the names resolve as it
   * draws.
   */
  request: Schema.NullOr(Requested),
  /** How many requests the menus made, which names the next one. */
  requests: Schema.Number,
  /** Why the spec editor's text can't apply. */
  problem: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

/** Where a notebook's camera is kept: its file on the host, or its id for one without a file. */
const keyOf = (props: View.Props, path: string | null) =>
  `${props.host}:${path ?? props.notebook}`;

interface Reads {
  readonly changes: Parameters<typeof CanvasChanges.of>[0];
}

const CanvasViewDef = Html.component({
  name: "CanvasView",
  props: View.Props,
  model: Model,
  message: CanvasViewMessage,
  events: View.Events,
  reads: { changes: CanvasChanges.CanvasChanges },
  // Requests and menus ended with the visit they were made in.
  restore: (model) => ({ ...model, request: null, menu: null, near: [] }),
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
    layout: {
      query: Layout.Live,
      args: ({ props, queries }) => fileOf(View.target(props), queries.notebook),
      onChange: () => CanvasViewMessage.ChangedLayout(),
    },
  },
});

/** The canvas to show: the notebook's with every change it does not hold yet on top. */
const canvasOf = (
  snapshot: Snapshot.Snapshot,
  { reads, props }: { readonly reads: Reads; readonly props: View.Props },
) =>
  CanvasWrites.shown(
    snapshot.canvas,
    CanvasChanges.of(reads.changes, View.target(props)).writes,
  );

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
 * The latest arrangements by their inputs, so a render that only changes a result, and
 * a switch back to a recent arrangement, reuse one.
 */
const kept = new Map<string, Arranged>();
const arrangedFor = (
  snapshot: Snapshot.Snapshot,
  canvas: Canvas.Canvas,
  model: Pick<Model, "sizes">,
): Arranged => {
  const free = freeOf(snapshot, canvas);
  const key = JSON.stringify([
    canvas.arrangement,
    snapshot.cells.map((cell) => {
      const { width, height } = sizeOf(cell, snapshot.operations, model.sizes);
      return [cell.id, cell.name, cell.engine, width, height];
    }),
    snapshot.edges.map((edge) => [edge.from, edge.to, edge.names]),
    canvas.arrangement === "free" ? [...free] : [],
    canvas.frames.map((frame) => [frame.id, model.sizes.get(Spec.nodeOf(frame.id))]),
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

/** An edge on the canvas. */
interface Link {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly names: ReadonlyArray<string>;
  readonly d: string;
  readonly tip: string;
  readonly label: { readonly x: number; readonly y: number } | null;
}

/** What an edge's name is drawn from, on the first edge that carries it. */
interface Label {
  readonly link: Link;
}

/** An arrangement as the stage and the edges take it, made once for each arrangement. */
const drawings = new WeakMap<
  Arranged,
  {
    readonly places: ReadonlyArray<Place>;
    readonly links: ReadonlyArray<Link>;
    readonly labels: ReadonlyArray<Label>;
  }
>();
const drawingOf = (
  arranged: Arranged,
  ids: ReadonlyArray<string>,
  // An empty card has a width of its own, so another arrangement comes with the output.
  empty: ReadonlySet<string>,
) => {
  const found = drawings.get(arranged);
  if (found !== undefined) {
    return found;
  }
  const links = arranged.routes.map(({ from, to, names, d, tip, label }) => ({
    key: JSON.stringify([from, to]),
    from,
    to,
    names,
    d,
    tip,
    label,
  }));
  // A value read by several cells is named once, on its first edge.
  const named = new Set<string>();
  const labels = links.flatMap((link) => {
    const value = JSON.stringify([link.from, link.names]);
    if (link.names.length === 0 || named.has(value)) {
      return [];
    }
    named.add(value);
    return [{ link }];
  });
  const places = ids.flatMap((id) => {
    const box = arranged.places.get(id);
    return box === undefined
      ? []
      : [
          {
            id,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            empty: empty.has(id),
          },
        ];
  });
  const drawing = { places, links, labels };
  drawings.set(arranged, drawing);
  return drawing;
};

const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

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
  switch (shownOf(cell, operations).kind) {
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

/**
 * How a node or an edge relates to the selected cell. The canvas dims those that don't,
 * so a selection draws only the ones that do again.
 */
type Relation = "selected" | "upstream" | "downstream" | undefined;

/** What changes how a card is drawn, compared one by one, so only changed cards draw. */
const Node = CanvasViewDef.fragment(
  (
    h,
    cell: Snapshot.Cell,
    /** The engine the card names, in a composite document. */
    named: string | null,
    host: string,
    notebook: string,
    operations: ReadonlyArray<string>,
    relation: Relation,
    glow: string | undefined,
    readsFrom: string,
    /** The height the card holds while its output waits, or null once it shows. */
    waiting: number | null,
  ) => {
    const selected = relation === "selected";
    const { kind, size, heavy, clipped } = shownOf(cell, operations);
    const logo = named === null ? undefined : cellLogo(named);
    const engine = named === null ? null : cellEngineLabel(named);
    const status = cell.status === "outdated" ? "outdated" : statusText(cell);
    const summary = summaryOf(cell, operations);
    // A name is cut to the letters that fit rather than by a clip, which the browser
    // would layer again for every card whenever a frame moves on the screen.
    const name = clip(cell.label, Math.floor((size.width - 150) / 7.3));

    return h.article
      .key(cell.id)
      .class("canvas-node")
      .attrs({
        "data-node": cell.id,
        "data-status": cell.status,
        "data-kind": kind,
        "data-heavy": heavy ? "" : undefined,
        "data-clipped": clipped ? "" : undefined,
        "data-pending": waiting === null ? undefined : "",
        "data-low": size.height <= 120 ? "" : undefined,
        "data-relation": relation,
        "data-live": selected ? "" : undefined,
        "aria-current": selected ? "true" : undefined,
        "aria-label": [cell.label, engine, status].filter(Boolean).join(", "),
        "aria-description": readsFrom === "" ? undefined : readsFrom,
        tabindex: selected ? "0" : "-1",
      })
      .style({
        width: `${size.width}px`,
        height: waiting === null ? undefined : `${waiting}px`,
        "--node-width": `${size.width}px`,
        "--node-height": `${size.height}px`,
        "--label-length": String(cell.label.length),
      })
      .children(
        h.header.class("canvas-node-head").children(
          h.span.class("canvas-node-mark").attr("aria-hidden", "true"),
          h.span
            .class("canvas-node-label")
            .attr("title", name === cell.label ? undefined : cell.label)
            .children(name),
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
        waiting === null
          ? // A live output keeps the browser's own menu, to copy from it.
            (selected
              ? h.div.class("canvas-node-body").on("contextmenu", () => undefined)
              : h.div.class("canvas-node-body")
            ).children(
              OutputView(
                h,
                {
                  target: { host, notebook },
                  operations,
                  selected: null,
                  form: "live",
                },
                cell,
              ),
            )
          : h.div.class("canvas-node-waiting").children(summary),
        h.div
          .class("canvas-node-summary")
          .attr("aria-hidden", "true")
          .children(
            h.span.class("canvas-node-summary-label").children(cell.label),
            h.span.class("canvas-node-summary-text").children(summary),
          ),
        glow !== undefined &&
          h.span
            .key(`glow-${glow}`)
            .class("canvas-node-glow")
            .attr("aria-hidden", "true")
            .style({ animationDelay: delayOf(cell.layer) }),
      );
  },
);

/** A frame whose tiles wait until the camera comes near, at the size it takes. */
const WaitingFrame = CanvasViewDef.fragment(
  (h, frame: Canvas.Frame, size: { readonly width: number; readonly height: number }) =>
    h.section
      .key(Spec.nodeOf(frame.id))
      .class("canvas-frame")
      .attrs({
        "data-node": Spec.nodeOf(frame.id),
        "data-heavy": "",
        "data-pending": "",
        "aria-label": `Frame: ${frame.title}`,
        tabindex: "-1",
      })
      .style({ width: `${size.width}px`, height: `${size.height}px` })
      .children(
        h.header
          .class("canvas-frame-head")
          .children(h.span.class("canvas-frame-title").children(frame.title)),
      ),
);

const LinkView = CanvasViewDef.fragment(
  (
    h,
    link: Link,
    crosses: boolean,
    relation: Relation,
    state: "flowing" | "outdated" | undefined,
  ) =>
    h.g
      .key(link.key)
      .class("canvas-edge")
      .attrs({
        "data-edge": link.key,
        "data-crosses": crosses ? "" : undefined,
        "data-relation": relation,
        "data-state": state,
      })
      .children(
        h.path.class("canvas-edge-line").attrs({ "data-line": "", d: link.d }),
        h.path.class("canvas-edge-tip").attrs({ "data-tip": "", d: link.tip }),
      ),
);

const LabelView = CanvasViewDef.fragment((h, { link }: Label, relation: Relation) =>
  h.g
    .key(`label-${link.key}`)
    .class("canvas-edge-label")
    .attrs({
      "data-edge-label": link.key,
      "data-relation": relation,
      "data-hidden": link.label === null ? "" : undefined,
    })
    .children(
      h.svgText
        .attrs({
          x: String(link.label?.x ?? 0),
          y: String(link.label?.y ?? 0),
          "text-anchor": "middle",
          dy: "0.35em",
        })
        .children(labelText(link.names)),
    ),
);

/** What the toolbar says about a canvas whose changes go nowhere, or are not taken. */
const noteOf = (store: Store): string | null => {
  switch (store._tag) {
    case "Shared":
      return null;
    case "Local":
      return `${store.reason} Changes stay in this browser.`;
    case "Held":
      return store.reason === null
        ? null
        : `The canvas cannot be changed now. ${store.reason}`;
  }
};

/** The picked cells, without picked frames. */
const pickedCells = (model: Model) =>
  model.picked.filter((id) => !id.startsWith("frame:"));

/** What the menus over the canvas offer now. */
const factsOf = (store: Store, canvas: Canvas.Canvas, model: Model): Actions.Facts => ({
  arrangement: canvas.arrangement,
  composite: store.snapshot.composite && engines(store.snapshot).length > 1,
  held: store._tag === "Held",
  picked: pickedCells(model),
});

const Toolbar = CanvasViewDef.fragment((h, model: Model, facts: Actions.Facts) =>
  h.div
    .class("canvas-toolbar")
    .attr("data-canvas-chrome", "")
    .children(
      h.div
        .class("canvas-arrangements")
        .attrs({ role: "radiogroup", "aria-label": "Arrangement" })
        .children(
          Actions.arrangements.map((option) =>
            h.button
              .key(option.id)
              .class("canvas-arrangement")
              .attrs({
                type: "button",
                role: "radio",
                "aria-label": option.label,
                "aria-checked": facts.arrangement === option.id ? "true" : "false",
                title: option.hint,
              })
              .disabled(facts.held || (option.id === "engines" && !facts.composite))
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
            facts.picked.length === 0
              ? "Frame"
              : `Frame ${facts.picked.length} selected cells`,
          title:
            facts.picked.length === 0
              ? "Shift-click or Shift-drag cells, then frame them as a view of their own"
              : "Frame the selected cells as a view of their own",
        })
        .disabled(facts.held || facts.picked.length === 0)
        .on("click", CanvasViewMessage.ClickedFrameSelection())
        .children(
          Icon(h, "frame", 15),
          h.span.children(
            facts.picked.length === 0 ? "Frame" : `Frame ${facts.picked.length}`,
          ),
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
    ),
);

/** A menu's items in their groups, a separator between each group. */
const Entries = CanvasViewDef.fragment(
  (
    h,
    parts: Pick<ContextMenuParts, "item" | "separator">,
    groups: ReadonlyArray<Actions.Group>,
  ) =>
    groups.flatMap((group, index) => [
      index > 0 &&
        parts.separator(h.div.class("md-separator").key(`separator-${group.name}`)),
      ...group.actions.map((action) =>
        parts
          .item({
            element: h.div.class("md-option").attrs({
              "data-tone": action.danger === true ? "danger" : undefined,
              "aria-current": action.checked === true ? "true" : undefined,
            }),
            value: action.value,
          })
          .children(
            Icon(h, action.icon, 15),
            h.span.class("md-option-text").children(action.label),
            action.checked === true &&
              h.span.class("md-option-check").children(Icon(h, "check", 14)),
          ),
      ),
    ]),
);

const itemsOf = (groups: ReadonlyArray<Actions.Group>) =>
  groups.flatMap((group) =>
    group.actions.map(({ value, label, disabled }) => ({
      value,
      label,
      disabled: disabled === true,
    })),
  );

/** The canvas's one control in a narrow pane: the overview, the cards in turn, and a menu. */
const Pill = CanvasViewDef.fragment(
  (h, store: Store, model: Model, groups: ReadonlyArray<Actions.Group>) => {
    const cells = store.snapshot.cells;
    const at = cells.findIndex((cell) => cell.id === h.props.selected);
    const count = `${cells.length} ${cells.length === 1 ? "cell" : "cells"}`;
    const keep = Popup.keeper(h);
    const step = (camera: "previous" | "next", label: string) =>
      h.button
        .class("canvas-pill-button")
        .attrs({ type: "button", "data-camera": camera, "aria-label": label })
        .children(Icon(h, "chevron-down", 18));
    return h.div
      .class("canvas-pill")
      .attrs({ "data-canvas-chrome": "", role: "toolbar", "aria-label": "Canvas" })
      .children(
        h.button
          .class("canvas-pill-button")
          .attrs({
            type: "button",
            "data-camera": "overview",
            "aria-label": "Show every card, or go back",
          })
          .children(Icon(h, "fit", 18)),
        step("previous", "Previous card"),
        h.button
          .class("canvas-pill-card")
          .attrs({
            type: "button",
            "data-camera": "selection",
            "aria-label":
              at === -1
                ? count
                : `Show ${cells[at]?.label}, card ${at + 1} of ${cells.length}`,
          })
          .children(
            h.span.class("canvas-pill-label").children(cells[at]?.label ?? count),
            at !== -1 &&
              h.span
                .class("canvas-pill-count")
                .children(`${at + 1} of ${cells.length}`),
          ),
        step("next", "Next card"),
        Menu(h, {
          key: "canvas-menu",
          props: {
            open: model.menu === "controls",
            items: itemsOf(groups),
            side: "top",
            align: "end",
            sideOffset: 8,
          },
          onEmit: {
            RequestedOpen: () => CanvasViewMessage.RequestedMenu({ at: "controls" }),
            RequestedClose: () => CanvasViewMessage.ClosedMenu(),
            Picked: ({ value }) =>
              CanvasViewMessage.PickedAction({ node: null, action: value }),
            Highlighted: () => undefined,
            RequestedQuery: () => undefined,
            Settled: () => undefined,
          },
          view: (menu) =>
            h.div.children(
              menu
                .trigger({
                  element: h.button
                    .class("canvas-pill-button")
                    .attrs({ "aria-label": "Canvas options" }),
                })
                .children(Icon(h, "more", 18)),
              menu
                .positioner(h.div.class("md-positioner"))
                .children(
                  menu
                    .popup(h.div.class("md-popup canvas-menu"))
                    .children(
                      ...keep("controls", menu, () => Entries(h, menu, groups)),
                    ),
                ),
            ),
        }),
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

/** A cell's upstream and downstream, computed once for each selection of a snapshot. */
const around = (snapshot: Snapshot.Snapshot, selected: string | null) => {
  const up =
    selected === null ? new Set<string>() : Snapshot.upstream(snapshot, selected);
  const down =
    selected === null ? new Set<string>() : Snapshot.downstream(snapshot, selected);
  return {
    node: (id: string): Relation =>
      selected === null
        ? undefined
        : id === selected
          ? "selected"
          : up.has(id)
            ? "upstream"
            : down.has(id)
              ? "downstream"
              : undefined,
    link: ({ from, to }: Link): Relation =>
      selected === null
        ? undefined
        : (to === selected || up.has(to)) && up.has(from)
          ? "upstream"
          : (from === selected || down.has(from)) && down.has(to)
            ? "downstream"
            : undefined,
  };
};

/** What each cell reads from which others, in words for a screen reader. */
const readings = (
  links: ReadonlyArray<Link>,
  cells: ReadonlyMap<string, Snapshot.Cell>,
) => {
  const reads = new Map<string, Array<string>>();
  for (const { from, to, names } of links) {
    const list = reads.get(to) ?? [];
    list.push(`reads ${names.join(", ")} from ${cells.get(from)?.label ?? from}`);
    reads.set(to, list);
  }
  return reads;
};

const Board = CanvasViewDef.fragment((h, store: Store, model: Model) => {
  const keep = Popup.keeper(h);
  const { snapshot } = store;
  const { host, notebook, selected } = h.props;
  const { operations } = snapshot;
  const canvas = canvasOf(snapshot, h);
  const arranged = arrangedFor(snapshot, canvas, model);
  const frames = canvas.frames.map((frame) => ({ frame, id: Spec.nodeOf(frame.id) }));
  const ids = [...snapshot.cells.map((cell) => cell.id), ...frames.map(({ id }) => id)];
  const { places, links, labels } = drawingOf(
    arranged,
    ids,
    new Set(
      snapshot.cells.flatMap((cell) => (isEmpty(cell, operations) ? [cell.id] : [])),
    ),
  );
  const byId = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const relation = around(snapshot, selected);
  const reads = readings(links, byId);
  const near = new Set(model.near);
  const linkState = (to: string) => {
    const status = byId.get(to)?.status;
    return status === "running" || status === "queued"
      ? "flowing"
      : status === "outdated"
        ? "outdated"
        : undefined;
  };
  // Cards that cost little are drawn at once and measured before the canvas shows.
  const ready = snapshot.cells.every(
    (cell) => model.sizes.has(cell.id) || shownOf(cell, operations).heavy,
  );
  const facts = factsOf(store, canvas, model);
  const own = Actions.canvasActions(facts);
  const aimedNode =
    model.aimed !== null && ids.includes(model.aimed) ? model.aimed : null;
  const aimed = aimedNode === null ? own : Actions.nodeActions(aimedNode, facts);
  const note =
    CanvasChanges.of(h.reads.changes, View.target(h.props)).problem ?? noteOf(store);

  return h.div
    .class("canvas")
    .attrs({
      "data-arrangement": canvas.arrangement,
      "data-selecting": selected === null ? undefined : "",
    })
    .onMount(
      Stage({
        places,
        links,
        free: canvas.arrangement === "free",
        movable: store._tag !== "Held",
        arrangement: canvas.arrangement,
        selected,
        ready: ready && model.key !== null,
        key: model.key ?? "",
        request:
          model.request === null
            ? null
            : {
                ...model.request,
                cells: model.request.cells.map(
                  (reference) => Bridge.cellOf(snapshot, reference)?.id ?? reference,
                ),
              },
      }).pipe(Mount.map(toMessage)),
    )
    .children(
      ContextMenu(h, {
        key: "canvas-context",
        props: { open: model.menu === "pointer", items: itemsOf(aimed) },
        onEmit: {
          RequestedOpen: () => CanvasViewMessage.RequestedMenu({ at: "pointer" }),
          RequestedClose: () => CanvasViewMessage.ClosedMenu(),
          Picked: ({ value }) =>
            CanvasViewMessage.PickedAction({ node: aimedNode, action: value }),
          Highlighted: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div.class("canvas-area").children(
            menu
              .trigger(
                h.div.class("canvas-viewport").attrs({
                  "data-canvas-viewport": "",
                  tabindex: "0",
                  role: "region",
                  "aria-label": "Results canvas",
                  "aria-describedby": "canvas-keys",
                }),
              )
              .children(
                h.div
                  .class("canvas-ground")
                  .attrs({ "data-canvas-ground": "", "aria-hidden": "true" }),
                h.div
                  .class("canvas-layer")
                  .attr("data-canvas-layer", "")
                  .children(
                    h.div
                      .class("canvas-sheet")
                      .attr("data-canvas-sheet", "")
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
                                .children(
                                  logo !== undefined && Logo(h, logo, 14),
                                  lane.title,
                                ),
                            );
                        }),
                        h.svg
                          .class("canvas-edges")
                          .attrs({ "aria-hidden": "true", width: "1", height: "1" })
                          .children(
                            links.map((link) =>
                              h.lazy(
                                LinkView,
                                link,
                                Composite.crosses(
                                  byId.get(link.from)?.engine ?? null,
                                  byId.get(link.to)?.engine ?? null,
                                ),
                                relation.link(link),
                                linkState(link.to),
                              ),
                            ),
                            labels.map((label) =>
                              h.lazy(LabelView, label, relation.link(label.link)),
                            ),
                          ),
                        snapshot.cells.map((cell) => {
                          const { heavy } = shownOf(cell, operations);
                          return h.lazy(
                            Node,
                            cell,
                            snapshot.composite ? cell.engine : null,
                            host,
                            notebook,
                            operations,
                            relation.node(cell.id),
                            glowOf(model.glowing, cell),
                            reads.get(cell.id)?.join("; ") ?? "",
                            heavy && !near.has(cell.id)
                              ? sizeOf(cell, operations, model.sizes).height
                              : null,
                          );
                        }),
                        frames.map(({ frame, id }) =>
                          near.has(id)
                            ? FrameView(
                                h,
                                {
                                  target: { host, notebook },
                                  operations,
                                  selected,
                                  form: "live",
                                },
                                snapshot.cells,
                                frame,
                                CanvasViewMessage.ClickedRemoveFrame({ id: frame.id }),
                              ).attr("data-heavy", "")
                            : WaitingFrame(h, frame, model.sizes.get(id) ?? frameSize),
                        ),
                        h.svg.class("canvas-guides").attrs({
                          "data-canvas-guides": "",
                          "aria-hidden": "true",
                          width: "1",
                          height: "1",
                        }),
                      ),
                  ),
                h.div
                  .class("canvas-marquee")
                  .attrs({ "data-canvas-marquee": "", "aria-hidden": "true" }),
              ),
            menu
              .positioner(h.div.class("md-positioner"))
              .children(
                menu
                  .popup(h.div.class("md-popup canvas-menu"))
                  .children(
                    ...keep("pointer", menu, () => [
                      h.div
                        .class("md-sheet-title")
                        .children(
                          byId.get(aimedNode ?? "")?.label ??
                            frames.find(({ id }) => id === aimedNode)?.frame.title ??
                            "Canvas",
                        ),
                      Entries(h, menu, aimed),
                    ]),
                  ),
              ),
          ),
      }),
      h.div
        .class("canvas-room")
        .attrs({ "data-canvas-room": "", "aria-hidden": "true" }),
      Toolbar(h, model, facts),
      Zoom(h),
      Pill(h, store, model, own),
      note !== null &&
        h.p
          .class("canvas-note")
          .attrs({ role: "status", "data-canvas-chrome": "" })
          .children(note),
      h.div
        .class("canvas-minimap")
        .attrs({
          "data-canvas-minimap": "",
          "data-canvas-chrome": "",
          "aria-hidden": "true",
        })
        .children(
          h.canvas,
          h.div.class("canvas-minimap-view").attr("data-map-view", ""),
        ),
      model.draft !== null && Editor(h, model.draft, model.problem),
      sx(h.p, stylex.attrs(kitStyles.srOnly))
        .attr("id", "canvas-keys")
        .children(
          "Arrow keys move between cells along the graph. Enter opens the cell in the Notebook view. Escape clears the selection. Plus and minus zoom, Shift 1 fits every cell. The Menu key opens a cell's actions.",
        ),
    );
});

/** The notebook's canvas and where it is kept, once its stream shows the notebook. */
const stored = (queries: {
  readonly notebook: AsyncResult.AsyncResult<Snapshot.Snapshot, unknown>;
  readonly layout: AsyncResult.AsyncResult<Layout.State, unknown>;
}) =>
  AsyncResult.isSuccess(queries.notebook)
    ? storeOf(queries.notebook.value, queries.layout)
    : undefined;

/** The store of a canvas that takes changes now, or undefined. */
const changeable = (queries: Parameters<typeof stored>[0]) => {
  const store = stored(queries);
  return store === undefined || store._tag === "Held" ? undefined : store;
};

/** Asks the app to make a change of the canvas, and to store it where `store` says. */
const changed = (props: View.Props, store: Store, patch: Canvas.Patch) =>
  CanvasChanges.CanvasChangesMessage.ChangedCanvas({
    target: View.target(props),
    patch,
    shared: store._tag === "Shared",
  });

const CanvasViewUpdate = CanvasViewDef.update(($, message) => {
  const arrangeAs = (arrangement: Arrangement) => {
    const store = changeable($.queries);
    if (store === undefined) {
      return $.model;
    }
    const { snapshot } = store;
    const canvas = canvasOf(snapshot, $);
    if (arrangement === canvas.arrangement) {
      return $.model;
    }
    // The first switch to Free keeps the places the user is looking at.
    const positions =
      arrangement === "free" && Object.keys(canvas.positions).length === 0
        ? Object.fromEntries(
            pointsOf(snapshot, canvas, arrangedFor(snapshot, canvas, $.model).places),
          )
        : {};
    return $.send(
      CanvasChanges.CanvasChanges,
      changed($.props, store, { arrangement, positions }),
    );
  };
  const framePicked = () => {
    const store = changeable($.queries);
    if (store === undefined) {
      return $.model;
    }
    const { snapshot } = store;
    // A frame names its cells by name, which every format keeps, or by id for a
    // cell without a name.
    const names = $.model.picked.flatMap((id) => {
      const cell = Snapshot.cell(snapshot, id);
      return cell === undefined ? [] : [cell.name === "_" ? cell.id : cell.name];
    });
    if (names.length === 0) {
      return $.model;
    }
    const frames = canvasOf(snapshot, $).frames;
    const title = `Frame ${frames.length + 1}`;
    const frame = Spec.frameOf(
      Spec.idFor(title, new Set(frames.map((entry) => entry.id))),
      title,
      names,
    );
    return $.evolve({
      picked: [],
      draft: $.model.draft === null ? null : Spec.print([...frames, frame]),
    }).send(CanvasChanges.CanvasChanges, changed($.props, store, { frames: [frame] }));
  };
  const removeFrame = (id: string) => {
    const store = changeable($.queries);
    if (store === undefined) {
      return $.model;
    }
    const { frames } = canvasOf(store.snapshot, $);
    return $.evolve({
      draft:
        $.model.draft === null
          ? null
          : Spec.print(frames.filter((frame) => frame.id !== id)),
    }).send(
      CanvasChanges.CanvasChanges,
      changed($.props, store, { remove_frames: [id] }),
    );
  };
  const toggleSpec = () => {
    const store = stored($.queries);
    return $.evolve({
      draft:
        $.model.draft === null
          ? Spec.print(store === undefined ? [] : canvasOf(store.snapshot, $).frames)
          : null,
      problem: null,
    });
  };
  /** Asks the stage for what a menu offers on `node`. */
  const request = (act: (typeof Requested.Type)["act"], node: string | null) =>
    $.evolve({
      requests: $.model.requests + 1,
      request: {
        key: `menu-${$.model.requests}`,
        act,
        cells: node === null ? [] : [node],
      },
    });

  return CanvasViewMessage.match(message, {
    TouchedCells: ({ cells, key }) => {
      const snapshot = Notebook.ready($.queries.notebook);
      return snapshot === undefined
        ? $.model
        : $.evolve(touch($.model, snapshot, cells, key));
    },
    AgentFramed: ({ key, cells }) =>
      $.model.request?.key === key
        ? $.model
        : $.evolve({ request: { key, act: "frame", cells } }),
    StageFramed: ({ key }) =>
      $.run(Bridge.FramedCanvas.make({ key }).pipe(Command.asNoop)),
    ChangedNotebook: ({ results, path, named }) => {
      const key = named ? keyOf($.props, path) : null;
      const next = $.evolve(observe($.model, results));
      return key === null ? next : next.evolve({ key });
    },
    ChangedLayout: () => {
      const target = View.target($.props);
      // Changes that had nowhere to go are kept once the document gets a layout file.
      return stored($.queries)?._tag === "Shared" &&
        !CanvasChanges.of($.reads.changes, target).shared
        ? $.send(
            CanvasChanges.CanvasChanges,
            CanvasChanges.CanvasChangesMessage.SharedCanvas({ target }),
          )
        : $.model;
    },

    MeasuredNodes: ({ sizes }) =>
      $.evolve({
        sizes: new Map(sizes.map(({ id, width, height }) => [id, { width, height }])),
      }),
    MovedNodes: ({ positions }) => {
      const store = changeable($.queries);
      if (store === undefined) {
        return $.model;
      }
      const { snapshot } = store;
      const canvas = canvasOf(snapshot, $);
      // A drag in another arrangement starts Free from the places on screen.
      const start =
        canvas.arrangement === "free"
          ? []
          : pointsOf(snapshot, canvas, arrangedFor(snapshot, canvas, $.model).places);
      return $.send(
        CanvasChanges.CanvasChanges,
        changed($.props, store, {
          arrangement: "free",
          positions: Object.fromEntries([
            ...start,
            ...positions.map(
              ({ id, x, y }) => [nodeKey(snapshot, id), { x, y }] as const,
            ),
          ]),
        }),
      );
    },
    PickedNodes: ({ ids }) => $.evolve({ picked: ids }),
    SelectedNode: ({ cell }) => $.emit(View.Events.Selected({ cell })),
    OpenedNode: ({ cell }) => $.emit(View.Events.Opened({ cell, view: "notebook" })),
    NearedNodes: ({ ids }) => $.evolve({ near: ids }),
    AimedMenu: ({ node }) =>
      $.model.aimed === node ? $.model : $.evolve({ aimed: node }),
    RequestedMenu: ({ at }) => $.evolve({ menu: at }),
    ClosedMenu: () => $.evolve({ menu: null }),
    ChangedSpecDraft: ({ text }) => $.evolve({ draft: text }),
    SubmittedSpec: () => {
      const parsed = Spec.parse($.model.draft ?? "");
      if ("problem" in parsed) {
        return $.evolve({ problem: parsed.problem });
      }
      const store = changeable($.queries);
      if (store === undefined) {
        return $.evolve({ problem: "The canvas cannot be changed now." });
      }
      const named = new Set(parsed.frames.map((frame) => frame.id));
      const removed = canvasOf(store.snapshot, $)
        .frames.map((frame) => frame.id)
        .filter((id) => !named.has(id));
      return $.evolve({ problem: null, draft: Spec.print(parsed.frames) }).send(
        CanvasChanges.CanvasChanges,
        changed($.props, store, { frames: parsed.frames, remove_frames: removed }),
      );
    },
    PickedArrangement: ({ arrangement }) => arrangeAs(arrangement),
    ClickedFrameSelection: framePicked,
    ClickedRemoveFrame: ({ id }) => removeFrame(id),
    ClickedSpec: toggleSpec,
    // A menu asks to close as it reports the pick, so the pick only acts.
    PickedAction: ({ node, action }) => {
      const arrangement = Actions.arrangementOf(action);
      if (arrangement !== undefined) {
        return arrangeAs(arrangement);
      }
      switch (action) {
        case "fit":
        case "actual":
        case "pick":
        case "unpick":
          return request(action, node);
        case "show":
          return request(node?.startsWith("frame:") ? "frame" : "read", node);
        case "open":
          return node === null
            ? $.model
            : $.emit(View.Events.Opened({ cell: node, view: "notebook" }));
        case "remove":
          return node === null ? $.model : removeFrame(node.slice("frame:".length));
        case "frame":
          return framePicked();
        case "spec":
          return toggleSpec();
        default:
          return $.model;
      }
    },
  });
});

export const CanvasView = CanvasViewDef.make({
  init: () => ({
    ...initial,
    key: null,
    sizes: new Map(),
    near: [],
    menu: null,
    aimed: null,
    picked: [],
    draft: null,
    problem: null,
    request: null,
    requests: 0,
  }),
  update: CanvasViewUpdate,
  subscriptions: ({ props }) => [
    agentCalls(props, (touched) => CanvasViewMessage.TouchedCells(touched)),
    Bridge.framing((framing) => CanvasViewMessage.AgentFramed(framing)),
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) =>
        snapshot.cells.length === 0
          ? h.p
              .class("view-empty")
              .children(
                snapshot.phase === "live"
                  ? "This document has no cells yet."
                  : "Reading the document…",
              )
          : Board(h, storeOf(snapshot, h.queries.layout), model),
    }),
});
