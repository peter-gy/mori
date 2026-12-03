/**
 * The outlined icons of the design, drawn at 24 units with a 1.75 stroke.
 *
 * The table ships with every page, so it holds only icons a view draws.
 *
 * @module
 */
import type { Html } from "effect/ui/html";

const icons = {
  "chevron-down": "M6 9l6 6 6-6",
  "arrow-up": "M12 19V5M5.5 11.5L12 5l6.5 6.5",
  "arrow-down": "M12 5v14M5.5 12.5L12 19l6.5-6.5",
  grip: "M8.5 5h.1M15.5 5h.1M8.5 12h.1M15.5 12h.1M8.5 19h.1M15.5 19h.1",
  "arrow-right": "M5 12h14M13 6l6 6-6 6",
  play: "M8 5.5v13l10.5-6.5z",
  stop: "M7 7h10v10H7z",
  restart: "M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3.7h3.7",
  save: "M5 4.5h11l3 3v12H5zM8 4.5V9h7V4.5M8 19.5v-6h8v6",
  interrupt: "M9 6.5v11M15 6.5v11",
  plus: "M12 5v14M5 12h14",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert:
    "M12 8.5v4.5M12 16.5v.01M10.3 4.1L2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.1a2 2 0 0 0-3.4 0z",
  split: "M4 5h16v14H4zM12 5v14",
  notebook: "M6 4h11.5a.5.5 0 0 1 .5.5v15a.5.5 0 0 1-.5.5H6zM9 8.5h6M9 12h6M9 15.5h3.5",
  results: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9",
  database:
    "M4.5 6a7.5 2.5 0 1 0 15 0 7.5 2.5 0 1 0-15 0zM4.5 6v12a7.5 2.5 0 0 0 15 0V6M4.5 12a7.5 2.5 0 0 0 15 0",
  graph:
    "M5 3.5h5v4H5zM14 10h5v4h-5zM5 16.5h5v4H5zM10 5.5h1.5a2.5 2.5 0 0 1 2.5 2.5v2M10 18.5h1.5a2.5 2.5 0 0 0 2.5-2.5v-2",
  flow: "M6 4v16M6 6.5h12M6 12h9M6 17.5h6",
  lineage: "M5 5h14M5 12h9M5 19h5M5 5v14M16 10l2 2-2 2",
  runs: "M4 6.5h8M8 12h12M6 17.5h7",
  variables:
    "M8.5 4.5c-2 0-2.5 1.2-2.5 3s-.6 3.5-2 4.5c1.4 1 2 2.7 2 4.5s.5 3 2.5 3M15.5 4.5c2 0 2.5 1.2 2.5 3s.6 3.5 2 4.5c-1.4 1-2 2.7-2 4.5s-.5 3-2.5 3",
  freshness:
    "M12 7.5V12l3 2M20.5 12A8.5 8.5 0 1 1 12 3.5a8.5 8.5 0 0 1 7.4 4.3M20 3.5v4.5h-4.5",
  server: "M4 4.5h16v6H4zM4 13.5h16v6H4zM7.5 7.5h.01M7.5 16.5h.01",
  browser: "M3.5 5h17v14h-17zM3.5 9h17M6.5 7h.01M9 7h.01",
  terminal: "M3.5 5h17v14h-17zM7.5 10l3 2.5-3 2.5M13 15h3.5",
  agent:
    "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z M18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z",
  plug: "M9 3.5v4M15 3.5v4M6.5 7.5h11V11a5.5 5.5 0 0 1-11 0zM12 16.5v4",
  bolt: "M13 3L5.5 13.5H11l-1 7.5L17.5 10.5H12z",
  sliders: "M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4",
  more: "M5.5 12h1M11.5 12h1M17.5 12h1",
  code: "M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5",
  trash: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5",
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 14.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5z",
  "eye-off":
    "M4 4l16 16M10.2 5.7A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.5M6.6 7.4C4 9.2 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.7 0 3.1-.5 4.3-1.1M10 10a2.75 2.75 0 0 0 3.9 3.9",
  copy: "M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9",
  pencil: "M4.5 19.5l1-4 10-10 3 3-10 10zM13.5 7.5l3 3",
  power: "M12 4v7M7.4 7a7 7 0 1 0 9.2 0",
  fold: "M7 4.5l5 5 5-5M7 19.5l5-5 5 5",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  calendar: "M4.5 6h15v13.5h-15zM4.5 10h15M8.5 4v4M15.5 4v4",
  clock: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2",
  unfold: "M7 9.5l5-5 5 5M7 14.5l5 5 5-5",
  canvas:
    "M4 4.5h7v6H4zM13 13.5h7v6h-7zM14.5 4.5H20v5M4 14.5v5h5.5M11 7.5h3M7.5 10.5v3M16.5 10.5v3",
  "layers-down":
    "M8 3.5h8v4H8zM4 16.5h7v4H4zM13 16.5h7v4h-7zM12 7.5v3M7.5 16.5V13h9v3.5",
  "layers-across":
    "M3.5 8v8h4V8zM16.5 4v7h4V4zM16.5 13v7h4v-7zM7.5 12h3M16.5 7.5H13v9h3.5",
  lanes: "M4 4v16M12 4v16M20 4v16M6.5 7h3v3h-3zM14.5 13h3v3h-3zM9.5 8.5c3 0 3 6 5 6",
  grid: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z",
  move: "M12 3.5v17M3.5 12h17M9.5 6L12 3.5 14.5 6M9.5 18l2.5 2.5 2.5-2.5M6 9.5L3.5 12 6 14.5M18 9.5l2.5 2.5-2.5 2.5",
  minus: "M5 12h14",
  frame: "M8 3.5v17M16 3.5v17M3.5 8h17M3.5 16h17",
  fit: "M4 9V4.5h4.5M15.5 4.5H20V9M20 15v4.5h-4.5M8.5 19.5H4V15",
  focus:
    "M4 8.5V4.5h4M16 4.5h4v4M20 15.5v4h-4M8 19.5H4v-4M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
} as const;

/** The icons {@link Icon} draws. */
export type IconName = keyof typeof icons;

/** Whether `name` is one of the icons {@link Icon} draws. */
export const isIconName = (name: string): name is IconName =>
  Object.hasOwn(icons, name);

/** An outlined icon in the current text color. Decorative unless the caller labels it. */
export const Icon = <Msg>(
  h: Pick<Html.H<Msg>, "svg" | "path">,
  name: IconName,
  size = 16,
) =>
  h.svg
    .class("md-icon")
    .attrs({
      viewBox: "0 0 24 24",
      width: String(size),
      height: String(size),
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs(
        name === "play" ? { d: icons[name], fill: "currentColor" } : { d: icons[name] },
      ),
    );
