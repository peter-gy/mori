/**
 * Reads and writes documents stored as plain source files whose comment lines mark
 * the cells.
 *
 * A line of the form `<comment> @cell` starts a cell, and may name it and carry its
 * settings as JSON. An optional `<comment> @app` line first carries the document's
 * app config. The text between two markers is the cell's code, so the file stays a
 * program its language runs from top to bottom.
 *
 * ```js
 * // @cell growth
 * const growth = 0.08;
 *
 * // @cell forecast {"hide_code":true}
 * const forecast = [1, 2, 3].map((year) => 100 * (1 + growth) ** year);
 * ```
 *
 * {@link Format.encode} separates cells with one blank line, and {@link Format.decode}
 * reads that separator back, so a file the host wrote reads back to the same cells and
 * writes out byte for byte. A code line that looks like a marker, such as one inside a
 * multiline string, is written with a backslash before its `@`, and reading the file
 * removes it again. A document without cells is written as its `@app` line, so the
 * file still starts like a document.
 *
 * @example
 * ```ts
 * import * as CellFile from "@mori/core/CellFile";
 *
 * const format = CellFile.make("--");
 * const { cells } = format.decode("-- @cell n\nlocal n = 3\n");
 * ```
 *
 * @module
 */
import { Schema } from "effect";
import * as Document from "./Document.ts";
import type * as DocumentFile from "./DocumentFile.ts";
import * as Protocol from "./Protocol.ts";

/** How a host writes, reads, and recognizes the files of one comment syntax. */
export interface Format {
  /**
   * Writes cells and app config as a document file.
   *
   * Names must be single words without whitespace. Other names are written as
   * anonymous cells.
   */
  readonly encode: (content: DocumentFile.Content) => string;
  /**
   * Reads a document file into cells with ids derived from their names and positions.
   *
   * A named cell's id is its name when no earlier cell took it, and other cells are
   * numbered, so reopening an unchanged file yields the same ids. Text before the first
   * marker becomes an anonymous first cell, and a file without markers is one cell.
   * Throws when a marker's settings are not valid JSON cell settings.
   */
  readonly decode: (text: string) => DocumentFile.Content;
  /** Whether text, such as a file's first bytes, starts with a cell or app marker. */
  readonly isDocument: (text: string) => boolean;
}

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

const escape = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`);

/** The format of files whose line comments start with `comment`, such as `//` or `#`. */
export function make(comment: string): Format {
  const prefix = comment + " ";
  const quoted = escape(prefix);
  // JSON may hold line separators such as U+2028, which `.` does not match.
  const marker = new RegExp(
    "^" +
      quoted +
      String.raw`@cell(?:[ \t]+([^\s{][^\s]*))?(?:[ \t]+(\{[^\n]*\}))?[ \t]*$`,
  );
  const appMarker = new RegExp(
    "^" + quoted + String.raw`@app[ \t]+(\{[^\n]*\})[ \t]*$`,
  );
  /** A comment line with any backslashes before an `@cell` that may follow them. */
  const markerLike = new RegExp("^" + quoted + String.raw`(\\*)(@cell[^\n]*)$`);
  const isMarker = (line: string) => marker.test(line);

  /** Adds a backslash to a code line that is a marker or an escaped one. */
  const encodeLine = (line: string) => {
    const found = markerLike.exec(line);

    return found !== null && isMarker(prefix + found[2])
      ? prefix + "\\" + (found[1] ?? "") + found[2]
      : line;
  };

  /** Removes the backslash `encodeLine` added. */
  const decodeLine = (line: string) => {
    const found = markerLike.exec(line);

    return found !== null && found[1] !== "" && isMarker(prefix + found[2])
      ? prefix + (found[1] ?? "").slice(1) + found[2]
      : line;
  };

  /** Writes a cell's marker line, leaving out the anonymous name and default settings. */
  const markerLine = (cell: Protocol.CellInput) => {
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

    return prefix + "@cell" + name + json;
  };

  const encode = (content: DocumentFile.Content) => {
    const header =
      Object.keys(content.appConfig).length > 0 || content.cells.length === 0
        ? prefix + "@app " + JSON.stringify(content.appConfig) + "\n\n"
        : "";

    return (
      header +
      content.cells
        .map((cell) => {
          const named = cell.name !== undefined && /^[^\s{]\S*$/.test(cell.name);

          return (
            markerLine(named ? cell : { ...cell, name: "_" }) +
            "\n" +
            cell.code.split("\n").map(encodeLine).join("\n") +
            "\n"
          );
        })
        .join("\n")
    );
  };

  const decode = (text: string) => {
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
        current.body.push(decodeLine(line));
      } else {
        current = {
          marked: false,
          name: undefined,
          settings: undefined,
          body: [decodeLine(line)],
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
  };

  const isDocument = (text: string) => {
    const first = Document.normalize(text).split("\n", 1)[0] ?? "";

    return isMarker(first) || first.startsWith(prefix + "@app ");
  };

  return { encode, decode, isDocument };
}
