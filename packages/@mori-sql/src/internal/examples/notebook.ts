/** Writes the story cells of an example database into its notebook sidecar. @module */
import * as Fs from "node:fs/promises";
import * as Protocol from "@mori/core/Protocol";
import { formatMarkdownCell } from "../../SqlCell.ts";

/** A cell the example adds before the database's generated overview and relation cells. */
export type Cell = Protocol.CellInput;

const cell = (name: string, code: string): Cell => ({
  id: Protocol.Schemas.CellId.make(name),
  name,
  code,
});

const dedent = (text: string) => {
  const lines = text
    .replace(/^\n/, "")
    .replace(/\n\s*$/, "")
    .split("\n");
  const margin = Math.min(
    ...lines.filter((line) => line.trim()).map((line) => line.search(/\S/)),
  );

  return lines.map((line) => line.slice(margin)).join("\n");
};

/** A Markdown cell. */
export const md = (name: string, markdown: string) =>
  cell(name, formatMarkdownCell(dedent(markdown)));

/** A parameter cell that Inputs lists, such as `since = '2024-01-01'`. */
export const parameter = (
  name: string,
  value: string | number | boolean,
  note?: string,
) =>
  cell(
    name,
    name +
      " = " +
      (typeof value === "string"
        ? "'" + value + "'"
        : typeof value === "boolean"
          ? value
            ? "True"
            : "False"
          : String(value)) +
      (note === undefined ? "" : "  # " + note),
  );

/**
 * A query cell that binds its result to `name`, so later queries can read it as a relation.
 * `{field}` placeholders read parameter cells.
 */
export const query = (name: string, sql: string) =>
  cell(
    name,
    name +
      ' = mo.sql(\n    f"""\n' +
      dedent(sql)
        .split("\n")
        .map((line) => (line ? "    " + line : line))
        .join("\n") +
      '\n    """\n)',
  );

/** Writes the cells into `<database>.mori.json`, ahead of the generated cells. */
export async function write(database: string, cells: ReadonlyArray<Cell>) {
  const sidecar = {
    version: 1,
    cells,
    order: cells.map(({ id }) => id),
    removed: [],
    appConfig: {},
  };

  await Fs.writeFile(database + ".mori.json", JSON.stringify(sidecar, null, 2) + "\n", {
    flag: "wx",
  });
}
