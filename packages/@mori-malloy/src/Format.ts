/**
 * Reads and writes Malloy notebook files and Malloy model files.
 *
 * A notebook is a `.malloynb` file in Malloy's own notebook format: a line starting
 * `>>>malloy` or `>>>markdown` begins a cell, and the cell's text follows it. The VS
 * Code extension and Malloy Publisher read the same files. A comment after the
 * delimiter may name the cell and carry its settings as JSON, and a `// @app` line
 * before the first cell carries the notebook's app config.
 *
 * ```text
 * >>>markdown
 * # Orders
 * >>>malloy // @cell base {"hide_code":true}
 * import "models/orders.malloy"
 * >>>malloy
 * run: orders -> by_month
 * ```
 *
 * A Malloy cell's code is the text after its delimiter. A Markdown cell's code starts
 * with its `>>>markdown` line, so a client edits the cell kind with the code, as in a
 * composite notebook's `%%md` cells. A code line that starts with `>>>` or a backslash
 * is written with one more backslash, and reading the file removes one, as the VS Code
 * extension does.
 *
 * A model is a plain `.malloy` file. {@link parseModel} gives each top-level statement
 * group its own cell, starting where a blank line is followed by a statement keyword
 * at the start of a line, with the comments and annotations directly above it.
 * {@link formatModel} joins the cells with one blank line, so an unchanged model file
 * writes out byte for byte.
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

/** What a cell evaluates: Malloy, Markdown, or Malloy SQL. */
export type Kind = "malloy" | "markdown" | "sql";

/** A cell's kind and the code its engine reads. */
export interface Split {
  readonly kind: Kind;
  /** Whether the code's first line is a delimiter, which the body leaves out. */
  readonly marked: boolean;
  readonly body: string;
}

const kindOf = (written: string | undefined): Kind =>
  written === "markdown" || written === "sql" ? written : "malloy";

// JSON may hold line separators such as U+2028, which `.` does not match.
const delimiter = /^>>>(malloy|markdown|sql)\b([^\n]*)$/;
const cellComment =
  /^\s*(?:\/\/|--)\s*@cell(?:[ \t]+([^\s{][^\s]*))?(?:[ \t]+(\{[^\n]*\}))?\s*$/;
const appMarker = /^\/\/ @app[ \t]+(\{[^\n]*\})[ \t]*$/;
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

/** Whether the text after a delimiter is blank or a cell comment. */
const isMarker = (rest = "") => rest.trim() === "" || cellComment.test(rest);

/**
 * A cell's kind and the code its engine reads.
 *
 * A first line of `>>>markdown` or `>>>sql` marks the cell, and its body starts on the
 * second line. A first line of `>>>malloy` is dropped the same way. A line that goes on
 * with other text than a cell comment is code, so the text is never dropped with it.
 */
export function split(code: string): Split {
  const end = code.indexOf("\n");
  const first = end === -1 ? code : code.slice(0, end);
  const found = delimiter.exec(first);

  if (found === null || !isMarker(found[2])) {
    return { kind: "malloy", marked: false, body: code };
  }

  return {
    kind: kindOf(found[1]),
    marked: true,
    body: end === -1 ? "" : code.slice(end + 1),
  };
}

const escape = (line: string) =>
  line.startsWith(">>>") || line.startsWith("\\") ? "\\" + line : line;

const unescape = (line: string) => (line.startsWith("\\") ? line.slice(1) : line);

/** The comment that names a cell and carries settings other than the defaults. */
function comment(cell: Protocol.CellInput): string {
  const config = cell.config ?? {};
  const settings = Object.fromEntries(
    (["column", "disabled", "hide_code", "expand_output"] as const).flatMap((key) =>
      config[key] === undefined || config[key] === Document.defaultConfig[key]
        ? []
        : [[key, config[key]]],
    ),
  );
  const named =
    cell.name !== undefined && cell.name !== "_" && /^[^\s{][^\s]*$/.test(cell.name);

  if (!named && Object.keys(settings).length === 0) {
    return "";
  }

  return (
    " // @cell" +
    (named ? " " + cell.name : "") +
    (Object.keys(settings).length > 0 ? " " + JSON.stringify(settings) : "")
  );
}

/** Writes cells and app config as a `.malloynb` notebook. */
export function format(contents: Contents): string {
  const header =
    Object.keys(contents.appConfig).length > 0
      ? "// @app " + JSON.stringify(contents.appConfig) + "\n"
      : "";

  return (
    header +
    contents.cells
      .map((cell) => {
        const { kind, marked, body } = split(cell.code);
        const lines = body === "" && !marked ? [] : body.split("\n").map(escape);

        return [">>>" + kind + comment(cell), ...lines].join("\n") + "\n";
      })
      .join("")
  );
}

/**
 * Reads a `.malloynb` notebook into cells with ids derived from their names and
 * positions.
 *
 * A named cell's id is its name when no earlier cell took it, and other cells are
 * numbered, so reopening an unchanged file yields the same ids. Text before the first
 * delimiter, other than blank lines and the app line, becomes a first Malloy cell.
 * Throws when a cell comment's settings are not valid JSON cell settings.
 */
export function parse(text: string): Contents {
  const lines = Document.normalize(text).split("\n");

  if (lines.at(-1) === "") {
    lines.pop();
  }

  let appConfig: Readonly<Record<string, Protocol.Json>> = {};
  const blocks: Array<{
    kind: Kind;
    name: string | undefined;
    settings: string | undefined;
    body: Array<string>;
  }> = [];
  const leading: Array<string> = [];

  for (const [index, line] of lines.entries()) {
    const found = delimiter.exec(line);
    const current = blocks.at(-1);

    if (found) {
      const marker = cellComment.exec(found[2] ?? "");

      blocks.push({
        kind: kindOf(found[1]),
        name: marker?.[1],
        settings: marker?.[2],
        // Another program may write text after the delimiter, which the cell keeps.
        body: isMarker(found[2]) ? [] : [(found[2] ?? "").trim()],
      });
    } else if (current) {
      current.body.push(unescape(line));
    } else if (index === 0 && appMarker.test(line)) {
      appConfig = decodeApp(appMarker.exec(line)?.[1]);
    } else {
      leading.push(unescape(line));
    }
  }

  if (leading.some((line) => line.trim() !== "")) {
    blocks.unshift({
      kind: "malloy",
      name: undefined,
      settings: undefined,
      body: leading,
    });
  }

  const used = new Set<string>();
  const cells = blocks.map((block, index): Protocol.CellInput => {
    const body = block.body.join("\n");
    let id = block.name !== undefined && !used.has(block.name) ? block.name : "";

    for (let n = index + 1; id === "" || used.has(id); n++) {
      id = "cell-" + n;
    }
    used.add(id);

    return {
      id: Protocol.Schemas.CellId.make(id),
      code:
        block.kind === "malloy"
          ? body
          : ">>>" + block.kind + (block.body.length > 0 ? "\n" + body : ""),
      name: block.name ?? "_",
      config: block.settings === undefined ? {} : decodeConfig(block.settings),
    };
  });

  return { cells, appConfig };
}

const statement = /^(?:source|query|run|given|type)\s*:|^import\b/;
const commentLine = /^(?:\/\/|--|#)/;

/**
 * The lines where top-level statements start, outside block comments and triple-quoted
 * SQL strings, at brace depth zero.
 */
function statementLines(lines: ReadonlyArray<string>): Array<number> {
  const starts: Array<number> = [];
  let depth = 0;
  let block = false;
  let triple = false;

  for (const [index, line] of lines.entries()) {
    if (depth === 0 && !block && !triple && statement.test(line)) {
      starts.push(index);
    }

    for (let i = 0; i < line.length; i++) {
      const rest = line.slice(i);

      if (block) {
        if (rest.startsWith("*/")) {
          block = false;
          i++;
        }
      } else if (triple) {
        if (rest.startsWith('"""')) {
          triple = false;
          i += 2;
        }
      } else if (rest.startsWith("//") || rest.startsWith("--")) {
        break;
      } else if (rest.startsWith("/*")) {
        block = true;
        i++;
      } else if (rest.startsWith('"""')) {
        triple = true;
        i += 2;
      } else if (line[i] === '"' || line[i] === "'" || line[i] === "`") {
        const quote = line[i];

        for (i++; i < line.length && line[i] !== quote; i++) {
          if (line[i] === "\\") {
            i++;
          }
        }
      } else if (line[i] === "#" && line.slice(0, i).trim() === "") {
        break;
      } else if (line[i] === "{") {
        depth++;
      } else if (line[i] === "}") {
        depth = Math.max(0, depth - 1);
      }
    }
  }

  return starts;
}

/** The first name a model cell defines, which names the cell. */
function firstName(code: string): string | undefined {
  return /^(?:source|query)\s*:\s*`?([A-Za-z_][\w]*)`?/m.exec(code)?.[1];
}

/**
 * Reads a Malloy model file into one cell per top-level statement group.
 *
 * Each cell's id and name is the first source or query it defines when no earlier
 * cell took that name, and other cells are numbered. A file without statements is
 * one cell.
 */
export function parseModel(text: string): Contents {
  const lines = Document.normalize(text).split("\n");

  if (lines.at(-1) === "") {
    lines.pop();
  }

  const boundaries = [0];

  for (const start of statementLines(lines)) {
    let top = start;

    while (top > 0 && commentLine.test(lines[top - 1] ?? "")) {
      top--;
    }

    // The blank line separates two cells, so the one above holds at least one line.
    if (top - 1 > (boundaries.at(-1) ?? 0) && (lines[top - 1] ?? "").trim() === "") {
      boundaries.push(top);
    }
  }

  const used = new Set<string>();
  const cells = boundaries.map((start, index): Protocol.CellInput => {
    const next = boundaries[index + 1];
    const code = lines
      .slice(start, next === undefined ? undefined : next - 1)
      .join("\n");
    const name = firstName(code);
    let id = name !== undefined && !used.has(name) ? name : "";

    for (let n = index + 1; id === "" || used.has(id); n++) {
      id = "cell-" + n;
    }
    used.add(id);

    return {
      id: Protocol.Schemas.CellId.make(id),
      code,
      name: name !== undefined && id === name ? name : "_",
      config: {},
    };
  });

  return { cells, appConfig: {} };
}

/** Writes cells as a Malloy model file, one blank line between cells. */
export function formatModel(contents: Contents): string {
  return contents.cells.map((cell) => cell.code).join("\n\n") + "\n";
}
