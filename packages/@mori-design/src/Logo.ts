/**
 * The logos of the languages, databases, and hosts behind mori's engines.
 *
 * The SVGs keep their own colors, so draw them on a light surface such as the tile
 * `EngineMark` draws. Vite inlines files this small into the bundle as data URLs, so a
 * logo costs no request. The package README names each logo's source and license.
 *
 * @module
 */
import type { Html } from "effect/ui/html";
import duckdb from "./logos/duckdb.svg";
import hurl from "./logos/hurl.svg";
import javascript from "./logos/javascript.svg";
import lua from "./logos/lua.svg";
import malloy from "./logos/malloy.svg";
import marimo from "./logos/marimo.svg";
import python from "./logos/python.svg";
import r from "./logos/r.svg";
import sqlite from "./logos/sqlite.svg";

/** A logo mori can draw. */
export type LogoName =
  | "duckdb"
  | "hurl"
  | "javascript"
  | "lua"
  | "malloy"
  | "marimo"
  | "python"
  | "r"
  | "sqlite";

const sources: Record<LogoName, string> = {
  duckdb,
  hurl,
  javascript,
  lua,
  malloy,
  marimo,
  python,
  r,
  sqlite,
};

const labels: Record<LogoName, string> = {
  duckdb: "DuckDB",
  hurl: "Hurl",
  javascript: "JavaScript",
  lua: "Lua",
  malloy: "Malloy",
  marimo: "marimo",
  python: "Python",
  r: "R",
  sqlite: "SQLite",
};

/**
 * A logo at `size` pixels, titled with its name.
 *
 * The logo is decorative unless `label` is given, so pass one when the logo is the
 * only name on screen.
 */
export const Logo = <Msg>(
  h: Pick<Html.H<Msg>, "img">,
  name: LogoName,
  size: number,
  label?: string,
) =>
  h.img.class("md-logo").attrs({
    src: sources[name],
    alt: label ?? "",
    "aria-hidden": label === undefined ? "true" : undefined,
    title: labels[name],
    width: String(size),
    height: String(size),
    draggable: "false",
    "data-logo": name,
  });

/**
 * The logo of the engine a composite cell's marker names: DuckDB for `sql`, JavaScript
 * for `js`, Lua for `lua`, Malloy for `malloy`, Hurl for `hurl`, R for `r`, and Python
 * for `python`. Markers that name no engine, such as `md`, have none.
 */
export function cellLogo(marker: string): LogoName | undefined {
  switch (marker) {
    case "sql":
      return "duckdb";
    case "js":
      return "javascript";
    case "lua":
      return "lua";
    case "malloy":
      return "malloy";
    case "hurl":
      return "hurl";
    case "python":
      return "python";
    case "r":
      return "r";
    default:
      return undefined;
  }
}

/** The display name of a composite cell's marker kind. */
export function cellEngineLabel(engine: string): string {
  const logo = cellLogo(engine);

  return logo !== undefined
    ? labels[logo]
    : engine === "md"
      ? "Markdown"
      : engine === "link"
        ? "Link"
        : `%%${engine}`;
}

/** The file format or language identified by a notebook's path. */
export function notebookFileLogo(path: string): LogoName | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  switch (extension) {
    case "duckdb":
      return "duckdb";
    case "sqlite":
    case "sqlite3":
    case "db":
      return "sqlite";
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "lua":
      return "lua";
    case "malloy":
    case "malloynb":
      return "malloy";
    case "hurl":
      return "hurl";
    case "py":
      return "python";
    case "r":
      return "r";
    default:
      return undefined;
  }
}
