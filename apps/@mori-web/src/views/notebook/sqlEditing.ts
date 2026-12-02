/** SQL selection, comments, and catalog-aware completion for notebook editors. @module */
import type * as Sql from "@mori/protocol/Sql";
import * as Completion from "@mori/sql/Completion";

/** The editable SQL span, including the body of a generated marimo wrapper. */
function sqlBody(code: string) {
  const head =
    /^\s*(?:#[^\n]*\n\s*)*(?:[a-z_]\w*\s*=\s*)?mo\.sql\(\s*([rf]{0,2})("""|'''|"|')/i.exec(
      code,
    );
  if (!head) {
    return { start: 0, end: code.length, wrapped: false };
  }
  const [, prefix, delimiter] = head;
  const start = head[0].length;
  let end = start;
  while (end < code.length && !code.startsWith(delimiter, end)) {
    end += code[end] === "\\" ? 2 : 1;
  }
  return {
    start,
    end: Math.min(end, code.length),
    wrapped: true,
    delimiter,
    raw: prefix.toLowerCase().includes("r"),
    formatted: prefix.toLowerCase().includes("f"),
  };
}

/** Returns the selected SQL text when the selection lies inside the SQL body. */
export function selectedSql(code: string, from: number, to: number): string {
  const { start, end, wrapped } = sqlBody(code);
  if (from < start || to > end || from >= to) {
    return "";
  }
  const selected = code.slice(from, to);
  return (
    wrapped
      ? selected
          .replaceAll(String.raw`\\`, "\\")
          .replaceAll(String.raw`\"`, '"')
          .replaceAll("{{", "{")
          .replaceAll("}}", "}")
      : selected
  ).trim();
}

/** The edit that toggles line comments over the selection. */
export function toggleComments(code: string, from: number, to: number) {
  const body = sqlBody(code);
  if (from < body.start || to > body.end) {
    return undefined;
  }
  const first = Math.max(
    body.start,
    from === 0 ? 0 : code.lastIndexOf("\n", from - 1) + 1,
  );
  const lastBreak = code.indexOf("\n", Math.max(from, to - 1));
  const last = lastBreak === -1 ? body.end : Math.min(lastBreak, body.end);
  const lines = code.slice(first, last).split("\n");
  const uncomment =
    lines.some((line) => line.trim()) &&
    lines.every((line) => !line.trim() || /^\s*--/.test(line));
  const changed = lines
    .map((line) => {
      if (lines.length > 1 && !line.trim()) {
        return line;
      }
      return uncomment
        ? line.replace(/^(\s*)-- ?/, "$1")
        : line.replace(/^(\s*)/, "$1-- ");
    })
    .join("\n");
  const result = code.slice(0, first) + changed + code.slice(last);
  if (from === to) {
    const caret = Math.max(
      first,
      Math.min(
        last + changed.length - (last - first),
        from + changed.length - (last - first),
      ),
    );
    return { code: result, start: caret, end: caret };
  }
  return { code: result, start: first, end: first + changed.length };
}

/** Finds SQL completions in the editable body and maps their spans back to notebook source. */
export function suggestions(
  code: string,
  caret: number,
  catalog: Sql.Catalog | undefined,
  bindings: ReadonlyArray<string>,
  explicit: boolean,
) {
  const body = sqlBody(code);
  if (caret < body.start || caret > body.end) {
    return undefined;
  }
  if (!body.wrapped || body.delimiter === undefined) {
    return Completion.suggestions(code, caret, catalog, bindings, explicit);
  }

  const escapes = new Map([
    ["\\", "\\"],
    ['"', '"'],
    ["'", "'"],
    ["n", "\n"],
    ["r", "\r"],
    ["t", "\t"],
  ]);
  const offsets: Array<number> = [];
  let sql = "";
  for (let i = body.start; i < body.end; i++) {
    offsets.push(i);
    const char = code[i];
    const next = i + 1 < body.end ? code[i + 1] : "";
    const decoded = !body.raw && char === "\\" ? escapes.get(next) : undefined;
    if (decoded !== undefined) {
      sql += decoded;
      i++;
    } else {
      sql += char;
      if (body.formatted && (char === "{" || char === "}") && char === next) {
        i++;
      }
    }
  }
  offsets.push(body.end);
  const options = Completion.suggestions(
    sql,
    offsets.indexOf(caret),
    catalog,
    bindings,
    explicit,
  );
  if (!options) {
    return undefined;
  }

  const delimiter = body.delimiter;
  const encode = (text: string) => {
    if (!body.raw) {
      text = text
        .replaceAll("\\", String.raw`\\`)
        .replaceAll(delimiter, ("\\" + delimiter[0]).repeat(delimiter.length));
    }
    return body.formatted ? text.replaceAll("{", "{{").replaceAll("}", "}}") : text;
  };
  return {
    from: offsets[options.from],
    to: offsets[options.to],
    choices: options.choices
      .filter(({ text }) => !body.raw || !text.includes(delimiter))
      .map((choice) => ({ ...choice, text: encode(choice.text) })),
  };
}
