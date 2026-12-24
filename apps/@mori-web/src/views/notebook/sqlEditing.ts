/** SQL selection, comments, and catalog-aware completion for notebook editors. @module */
import type * as Sql from "@mori/protocol/Sql";
import * as Syntax from "@mori/protocol/Syntax";
import * as Completion from "@mori/sql-language/Completion";
import * as Snapshot from "@mori/view/Snapshot";

/** Returns the selected SQL text when the selection lies inside the SQL span. */
export function selectedSql(
  code: string,
  frame: Snapshot.SqlFrame,
  from: number,
  to: number,
): string {
  const span = Snapshot.sqlSpan(frame, code);

  if (span === undefined || from < span.start || to > span.end || from >= to) {
    return "";
  }

  return Syntax.decode(code.slice(from, to), frame.quoted).text.trim();
}

/** The edit that toggles line comments over the selection. */
export function toggleComments(
  code: string,
  frame: Snapshot.SqlFrame,
  from: number,
  to: number,
) {
  const body = Snapshot.sqlSpan(frame, code);
  if (body === undefined || from < body.start || to > body.end) {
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

/** Finds SQL completions in the SQL span and maps their spans back to the cell's code. */
export function suggestions(
  code: string,
  frame: Snapshot.SqlFrame,
  caret: number,
  catalog: Sql.Catalog | undefined,
  bindings: ReadonlyArray<string>,
  explicit: boolean,
) {
  const body = Snapshot.sqlSpan(frame, code);
  if (body === undefined || caret < body.start || caret > body.end) {
    return undefined;
  }
  const { text, offsets } = Syntax.decode(
    code.slice(body.start, body.end),
    frame.quoted,
  );
  const options = Completion.suggestions(
    text,
    offsets.indexOf(caret - body.start),
    catalog,
    bindings,
    explicit,
  );
  if (!options) {
    return undefined;
  }
  const quote = frame.quoted?.quote;
  const last = offsets[options.to] === body.end - body.start;
  /** Whether a raw string can hold `text`, which must not close it. */
  const fits = (text: string, delimiter: string) =>
    !text.includes(delimiter) && !(last && text.endsWith(delimiter[0] ?? ""));

  return {
    from: body.start + (offsets[options.from] ?? 0),
    to: body.start + (offsets[options.to] ?? 0),
    choices: options.choices
      .filter(
        ({ text }) => quote === undefined || frame.quoted?.escapes || fits(text, quote),
      )
      .map((choice) => ({
        ...choice,
        text: Syntax.encode(choice.text, frame.quoted, last),
      })),
  };
}
