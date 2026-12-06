/**
 * The outlined icons of the design, drawn from [Lucide](https://lucide.dev) on its
 * 24 unit grid.
 *
 * Each name says what the icon means in mori and maps to the Lucide icon that says it
 * best, so a meaning keeps one icon across the app. The table ships with every page,
 * so it holds only icons a view draws.
 *
 * @module
 */
import type { IconNode } from "lucide";
import {
  AppWindow,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Blend,
  Braces,
  Calendar,
  ChartNoAxesGantt,
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Code,
  Columns2,
  Copy,
  Database,
  Ellipsis,
  Eye,
  EyeOff,
  FilePlus,
  FileText,
  Files,
  Focus,
  Frame,
  GripVertical,
  Import,
  Kanban,
  LayoutDashboard,
  LayoutGrid,
  ListTree,
  Maximize,
  Maximize2,
  Minus,
  Move,
  Network,
  NotebookText,
  Pause,
  PenLine,
  Play,
  Plug,
  Plus,
  Power,
  RotateCcw,
  RotateCcwClock,
  Save,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Spline,
  Square,
  SquareTerminal,
  Table2,
  Trash,
  TriangleExclamationPoint,
  Workflow,
  X,
  Zap,
} from "lucide";
import type { Html } from "effect/ui/html";

/** Lucide's Network turned on its diagonal, so the layers run left to right. */
const NetworkAcross: IconNode = [
  ["rect", { x: "16", y: "16", width: "6", height: "6", rx: "1" }],
  ["rect", { x: "16", y: "2", width: "6", height: "6", rx: "1" }],
  ["rect", { x: "2", y: "9", width: "6", height: "6", rx: "1" }],
  ["path", { d: "M16 5h-3a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h3" }],
  ["path", { d: "M12 12H8" }],
];

const icons = {
  "chevron-down": ChevronDown,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "arrow-right": ArrowRight,
  grip: GripVertical,
  play: Play,
  stop: Square,
  restart: RotateCcw,
  save: Save,
  interrupt: Pause,
  plus: Plus,
  close: X,
  check: Check,
  alert: TriangleExclamationPoint,
  split: Columns2,
  expand: Maximize2,
  document: FileText,
  "new-document": FilePlus,
  duplicate: Files,
  rename: PenLine,
  import: Import,
  join: Blend,
  notebook: NotebookText,
  results: Table2,
  database: Database,
  graph: Workflow,
  flow: Spline,
  lineage: ListTree,
  runs: ChartNoAxesGantt,
  variables: Braces,
  freshness: RotateCcwClock,
  server: Server,
  browser: AppWindow,
  terminal: SquareTerminal,
  agent: Sparkles,
  plug: Plug,
  bolt: Zap,
  sliders: SlidersHorizontal,
  more: Ellipsis,
  code: Code,
  trash: Trash,
  eye: Eye,
  "eye-off": EyeOff,
  copy: Copy,
  power: Power,
  fold: ChevronsDownUp,
  unfold: ChevronsUpDown,
  search: Search,
  calendar: Calendar,
  clock: Clock,
  canvas: LayoutDashboard,
  "layers-down": Network,
  "layers-across": NetworkAcross,
  lanes: Kanban,
  grid: LayoutGrid,
  move: Move,
  minus: Minus,
  frame: Frame,
  fit: Maximize,
  focus: Focus,
} satisfies Record<string, IconNode>;

/** Play and stop read as media controls, so they are drawn solid. */
const solid: ReadonlySet<IconName> = new Set(["play", "stop"]);

/** The icons {@link Icon} draws. */
export type IconName = keyof typeof icons;

/** Whether `name` is one of the icons {@link Icon} draws. */
export const isIconName = (name: string): name is IconName =>
  Object.hasOwn(icons, name);

type Shape = "path" | "circle" | "rect" | "line" | "polyline" | "polygon" | "ellipse";

/** The elements {@link Icon} needs from the caller's `h`. */
export type IconH<Msg> = Pick<Html.H<Msg>, "svg" | Shape>;

const shape = <Msg>(h: IconH<Msg>, [tag, node]: IconNode[number]) => {
  const attrs = Object.fromEntries(
    Object.entries(node).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, String(value)]],
    ),
  );
  switch (tag) {
    case "path":
      return h.path.attrs(attrs);
    case "circle":
      return h.circle.attrs(attrs);
    case "rect":
      return h.rect.attrs(attrs);
    case "line":
      return h.line.attrs(attrs);
    case "polyline":
      return h.polyline.attrs(attrs);
    case "polygon":
      return h.polygon.attrs(attrs);
    case "ellipse":
      return h.ellipse.attrs(attrs);
    default:
      return null;
  }
};

/** An outlined icon in the current text color. Decorative unless the caller labels it. */
export const Icon = <Msg>(h: IconH<Msg>, name: IconName, size = 16) =>
  h.svg
    .class("md-icon")
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      "aria-hidden": "true",
      "data-solid": solid.has(name) ? "" : undefined,
    })
    .children(icons[name].map((node) => shape(h, node)));
