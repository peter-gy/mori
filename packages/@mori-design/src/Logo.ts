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
import cpp from "./logos/cpp.svg";
import duckdb from "./logos/duckdb.svg";
import hurl from "./logos/hurl.svg";
import javascript from "./logos/javascript.svg";
import lua from "./logos/lua.svg";
import malloy from "./logos/malloy.svg";
import marimo from "./logos/marimo.svg";
import mojo from "./logos/mojo.svg";
import python from "./logos/python.svg";
import r from "./logos/r.svg";
import sqlite from "./logos/sqlite.svg";

/** A logo mori can draw. */
export type LogoName =
  | "cpp"
  | "duckdb"
  | "hurl"
  | "javascript"
  | "lua"
  | "malloy"
  | "marimo"
  | "mojo"
  | "python"
  | "r"
  | "sqlite";

const sources: Record<LogoName, string> = {
  cpp,
  duckdb,
  hurl,
  javascript,
  lua,
  malloy,
  marimo,
  mojo,
  python,
  r,
  sqlite,
};

const labels: Record<LogoName, string> = {
  cpp: "C++",
  duckdb: "DuckDB",
  hurl: "Hurl",
  javascript: "JavaScript",
  lua: "Lua",
  malloy: "Malloy",
  marimo: "marimo",
  mojo: "Mojo",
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

/** Whether `name` is a logo mori can draw, such as an engine declares by name. */
export const isLogo = (name: string): name is LogoName => Object.hasOwn(sources, name);

/** The name a logo stands for, such as `DuckDB` for `duckdb`. */
export const logoLabel = (name: LogoName): string => labels[name];
