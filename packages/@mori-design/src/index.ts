/**
 * mori's design tokens and styled primitives for `effect/ui` views.
 *
 * Import `@mori/design/style.css` once in an app's entry module. It loads Inter and
 * JetBrains Mono from the package, defines the tokens as CSS custom properties on
 * `:root`, and styles the classes these view functions emit and the parts of
 * `effect/ui/kit` components drawn with `md-*` classes, such as `md-popup` and
 * `md-option` for a `Select`.
 *
 * Each function returns the element's builder, so callers chain attributes, handlers
 * and children as on any `h` element.
 *
 * @example
 * ```ts
 * import "@mori/design/style.css";
 * import { Button, Icon, Tag } from "@mori/design";
 *
 * // In a view:
 * Button(h, { variant: "primary" })
 *   .on("click", Message.ClickedRunStale())
 *   .children(Icon(h, "play"), "Run stale");
 * Tag(h, "outdated").children("edited");
 * ```
 *
 * @module
 */
import type { Html } from "effect/ui/html";
import { Icon } from "./Icon.ts";
import type { IconH, IconName } from "./Icon.ts";
import { Logo } from "./Logo.ts";
import type { LogoName } from "./Logo.ts";

export { Icon, isIconName } from "./Icon.ts";
export type { IconName } from "./Icon.ts";
export { Logo, cellEngineLabel, cellLogo, notebookFileLogo } from "./Logo.ts";
export type { LogoName } from "./Logo.ts";
export { TipButton, TipButtonEvents } from "./TipButton.ts";

/** A result state, as every view colors it. */
export type Tone =
  | "current"
  | "running"
  | "queued"
  | "outdated"
  | "failed"
  | "skipped"
  | "unexecuted";

/** How much a button stands out: one `primary` per surface, `accent` for the rare urgent one. */
export type Variant = "primary" | "secondary" | "quiet" | "control" | "accent";

/** A button of the design, `type="button"` unless the caller changes it. */
export const Button = <Msg>(
  h: Pick<Html.H<Msg>, "button">,
  options: { readonly variant?: Variant; readonly size?: "sm" | "md" } = {},
) =>
  h.button.class("md-button").attrs({
    type: "button",
    "data-variant": options.variant ?? "quiet",
    "data-size": options.size ?? "md",
  });

/** A square button that shows only an icon, named by `label` for assistive technology. */
export const IconButton = <Msg>(
  h: Pick<Html.H<Msg>, "button"> & IconH<Msg>,
  options: { readonly label: string; readonly icon: IconName },
) =>
  h.button
    .class("md-icon-button")
    .attrs({ type: "button", "aria-label": options.label, title: options.label })
    .children(Icon(h, options.icon));

/** A white surface with a hairline edge, for grouped content. */
export const Card = <Msg>(h: Pick<Html.H<Msg>, "section">) =>
  h.section.class("md-card");

/** A small rounded label, colored by a result state when given one. */
export const Tag = <Msg>(h: Pick<Html.H<Msg>, "span">, tone?: Tone) =>
  h.span.class("md-tag").attr("data-tone", tone);

/** A dot in a result state's color. Running dots pulse. */
export const Dot = <Msg>(h: Pick<Html.H<Msg>, "span">, tone: Tone) =>
  h.span.class("md-dot").attrs({ "data-tone": tone, "aria-hidden": "true" });

/** A keyboard key, such as `⌘↵`. */
export const Kbd = <Msg>(h: Pick<Html.H<Msg>, "kbd">) => h.kbd.class("md-kbd");

/** A small uppercase label for a group or a column. */
export const Label = <Msg>(h: Pick<Html.H<Msg>, "span">) => h.span.class("md-label");

/** How the design names and draws an engine. */
export interface Engine {
  readonly id:
    | "sql"
    | "js"
    | "python"
    | "lua"
    | "malloy"
    | "hurl"
    | "r"
    | "compose"
    | "other";
  readonly label: string;
  /**
   * The logos of what runs the engine's cells, such as its databases or its host.
   * Empty for an engine the design doesn't know, which {@link EngineMark} draws as a
   * server.
   */
  readonly logos: ReadonlyArray<LogoName>;
}

/**
 * The design's name and logos for an engine id such as `sql`, `js`, or `python`.
 *
 * Python runs in marimo, marimo's reference host, so its logos are Python's and
 * marimo's. Composite notebooks list their engines in their catalog record.
 */
export function engineOf(engine: string): Engine {
  switch (engine) {
    case "sql":
      return { id: "sql", label: "SQL", logos: ["duckdb", "sqlite"] };
    case "js":
    case "javascript":
      return { id: "js", label: "JavaScript", logos: ["javascript"] };
    case "python":
      return { id: "python", label: "Python", logos: ["python", "marimo"] };
    case "lua":
      return { id: "lua", label: "Lua", logos: ["lua"] };
    case "malloy":
      return { id: "malloy", label: "Malloy", logos: ["malloy", "duckdb"] };
    case "hurl":
      return { id: "hurl", label: "Hurl", logos: ["hurl"] };
    case "r":
      return { id: "r", label: "R", logos: ["r"] };
    case "compose":
      return { id: "compose", label: "Composite", logos: [] };
    default:
      return {
        id: "other",
        label: engine === "unknown" || engine === "other" ? "Custom host" : engine,
        logos: [],
      };
  }
}

/** A tile with the logos of an engine, such as DuckDB and SQLite for `sql`. */
export const EngineMark = <Msg>(
  h: Pick<Html.H<Msg>, "span" | "img"> & IconH<Msg>,
  engine: string,
  size: "sm" | "md" = "md",
) => {
  const { id, label, logos } = engineOf(engine);
  const pixels = size === "sm" ? 14 : 18;

  return h.span
    .class("md-engine")
    .attrs({ "data-engine": id, "data-size": size, title: label })
    .children(
      ...(logos.length === 0
        ? [Icon(h, "server", pixels)]
        : logos.map((logo) => Logo(h, logo, pixels))),
    );
};

/** mori's wordmark: three trees of a grove beside the name. */
export const Wordmark = <Msg>(h: Pick<Html.H<Msg>, "span" | "svg" | "circle">) =>
  h.span.class("md-wordmark").children(
    h.svg
      .attrs({
        viewBox: "0 0 20 20",
        width: "20",
        height: "20",
        "aria-hidden": "true",
      })
      .children(
        h.circle.attrs({
          cx: "6",
          cy: "13",
          r: "4",
          fill: "var(--color-indigo-navy)",
        }),
        h.circle.attrs({
          cx: "14",
          cy: "13",
          r: "4",
          fill: "var(--color-indigo-navy)",
        }),
        h.circle.attrs({
          cx: "10",
          cy: "6.5",
          r: "4",
          fill: "var(--color-seafoam-600)",
        }),
      ),
    "mori",
  );
