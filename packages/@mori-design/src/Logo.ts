/**
 * The logos of the languages, databases, and hosts behind mori's engines.
 *
 * The SVGs keep their own colors, so draw them on a light surface such as the tile
 * `EngineMark` draws. Vite inlines files this small into the bundle as data URLs, so a
 * logo costs no request. The package README names each logo's source and license.
 *
 * @module
 */
import type { Html } from "@effect/ui/html";
import duckdb from "./logos/duckdb.svg";
import javascript from "./logos/javascript.svg";
import marimo from "./logos/marimo.svg";
import python from "./logos/python.svg";
import sqlite from "./logos/sqlite.svg";

/** A logo mori can draw. */
export type LogoName = "duckdb" | "javascript" | "marimo" | "python" | "sqlite";

const sources: Record<LogoName, string> = {
  duckdb,
  javascript,
  marimo,
  python,
  sqlite,
};

const labels: Record<LogoName, string> = {
  duckdb: "DuckDB",
  javascript: "JavaScript",
  marimo: "marimo",
  python: "Python",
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
    title: labels[name],
    width: String(size),
    height: String(size),
    draggable: "false",
    "data-logo": name,
  });

/**
 * The logo of the engine a composite cell's marker names: DuckDB for `sql`, JavaScript
 * for `js`, and Python for `python`. Markers that name no engine, such as `md`, have
 * none.
 */
export function cellLogo(marker: string): LogoName | undefined {
  switch (marker) {
    case "sql":
      return "duckdb";
    case "js":
      return "javascript";
    case "python":
      return "python";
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

/**
 * The logo of the database a file holds, judged by its extension: `.duckdb` for
 * DuckDB, and `.sqlite`, `.sqlite3`, or `.db` for SQLite. Other files have none.
 */
export function databaseLogo(path: string): LogoName | undefined {
  if (/\.duckdb$/i.test(path)) {
    return "duckdb";
  }

  if (/\.(sqlite3?|db)$/i.test(path)) {
    return "sqlite";
  }

  return undefined;
}
