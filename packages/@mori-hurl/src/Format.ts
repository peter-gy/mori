/**
 * Reads and writes Hurl notebook files.
 *
 * A notebook file is a plain Hurl file that stock `hurl` runs from top to bottom. A
 * comment line of the form `# @cell` starts a cell, and may name it and carry its
 * settings as JSON. An optional `# @app` line first carries the notebook's app config.
 * The text between two markers is the cell's code.
 *
 * ```hurl
 * # @cell releases
 * GET {{github}}/repos/marimo-team/marimo/releases
 * HTTP 200
 *
 * # @cell latest {"hide_code":true}
 * GET {{github}}/repos/marimo-team/marimo/releases/latest
 * HTTP 200
 * ```
 *
 * {@link format} separates cells with one blank line, and {@link parse} reads that
 * separator back, so a file the host wrote reads back to the same cells and writes
 * out byte for byte. A code line that looks like a marker, such as one inside a
 * multiline string, is written with a backslash before its `@`, and reading the file removes it
 * again. A notebook without cells is written as its `# @app` line, so the file still
 * starts like a notebook.
 *
 * @module
 */
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { Schema } from "effect";

/** The cells and app config a notebook file holds. */
export interface Contents {
  readonly cells: ReadonlyArray<Protocol.CellInput>;
  readonly appConfig: Readonly<Record<string, Protocol.Json>>;
}

const marker = /^# @cell(?:[ \t]+([^\s{][^\s]*))?(?:[ \t]+(\{.*\}))?[ \t]*$/;
const appMarker = /^# @app[ \t]+(\{.*\})[ \t]*$/;
const settingsFields = Protocol.Schemas.CellConfig.fields;
const decodeConfig = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      column: Schema.optionalKey(settingsFields.column),
      disabled: Schema.optionalKey(settingsFields.disabled),
      hide_code: Schema.optionalKey(settingsFields.hide_code),
      expand_output: Schema.optionalKey(settingsFields.expand_output),
    }),
  ),
);
const decodeApp = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

/** Whether `line` starts a cell. Code lines like it are written escaped. */
export const isMarker = (line: string): boolean => marker.test(line);

/** A comment line with any backslashes before an `@cell` that may follow them. */
const markerLike = /^# (\\*)(@cell.*)$/;

/** Adds a backslash to a code line that is a marker or an escaped one. */
function encode(line: string): string {
  const found = markerLike.exec(line);

  return found !== null && isMarker("# " + found[2])
    ? "# \\" + (found[1] ?? "") + found[2]
    : line;
}

/** Removes the backslash {@link encode} added. */
function decode(line: string): string {
  const found = markerLike.exec(line);

  return found !== null && found[1] !== "" && isMarker("# " + found[2])
    ? "# " + (found[1] ?? "").slice(1) + found[2]
    : line;
}

/** Writes a cell's marker line, leaving out the anonymous name and default settings. */
function markerLine(cell: Protocol.CellInput): string {
  const config = cell.config ?? {};
  const settings = Object.fromEntries(
    (["column", "disabled", "hide_code", "expand_output"] as const).flatMap((key) =>
      config[key] === undefined || config[key] === Document.defaultConfig[key]
        ? []
        : [[key, config[key]]],
    ),
  );
  const name = cell.name === undefined || cell.name === "_" ? "" : " " + cell.name;
  const json = Object.keys(settings).length > 0 ? " " + JSON.stringify(settings) : "";

  return "# @cell" + name + json;
}

/**
 * Writes cells and app config as a notebook file.
 *
 * Names must be single words without whitespace. Other names are written as
 * anonymous cells.
 */
export function format(contents: Contents): string {
  const header =
    Object.keys(contents.appConfig).length > 0 || contents.cells.length === 0
      ? "# @app " + JSON.stringify(contents.appConfig) + "\n\n"
      : "";

  return (
    header +
    contents.cells
      .map((cell) => {
        const name = cell.name !== undefined && /^[^\s{]\S*$/.test(cell.name);

        return (
          markerLine(name ? cell : { ...cell, name: "_" }) +
          "\n" +
          cell.code.split("\n").map(encode).join("\n") +
          "\n"
        );
      })
      .join("\n")
  );
}

/**
 * Reads a notebook file into cells with ids derived from their names and positions.
 *
 * A named cell's id is its name when no earlier cell took it, and other cells are
 * numbered, so reopening an unchanged file yields the same ids. Text before the first
 * marker becomes an anonymous first cell, and a file without markers is one cell.
 * Throws when a marker's settings are not valid JSON cell settings.
 */
export function parse(text: string): Contents {
  const lines = Document.normalize(text).split("\n");
  let appConfig: Readonly<Record<string, Protocol.Json>> = {};
  let start = 0;
  const app = appMarker.exec(lines[0] ?? "");

  if (app) {
    appConfig = decodeApp(app[1]);
    start = lines[1] === "" ? 2 : 1;
  }

  const blocks: Array<{
    marked: boolean;
    name: string | undefined;
    settings: string | undefined;
    body: Array<string>;
  }> = [];
  let current: (typeof blocks)[number] | undefined;

  for (const line of lines.slice(start)) {
    const found = marker.exec(line);

    if (found) {
      current = { marked: true, name: found[1], settings: found[2], body: [] };
      blocks.push(current);
    } else if (current) {
      current.body.push(decode(line));
    } else {
      current = {
        marked: false,
        name: undefined,
        settings: undefined,
        body: [decode(line)],
      };
      blocks.push(current);
    }
  }

  const used = new Set<string>();

  const cells = blocks.flatMap((block, index): Array<Protocol.CellInput> => {
    const joined = block.body.join("\n");
    const code = joined.endsWith("\n") ? joined.slice(0, -1) : joined;

    if (!block.marked && !code.trim()) {
      return [];
    }

    let id = block.name !== undefined && !used.has(block.name) ? block.name : "";

    for (let n = index + 1; id === "" || used.has(id); n++) {
      id = "cell-" + n;
    }
    used.add(id);

    return [
      {
        id: Protocol.Schemas.CellId.make(id),
        code,
        name: block.name ?? "_",
        config: block.settings === undefined ? {} : decodeConfig(block.settings),
      },
    ];
  });

  return { cells, appConfig };
}
