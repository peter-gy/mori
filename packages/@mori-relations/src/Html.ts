/**
 * Renders tabular records as a compact fallback HTML table for clients that do not
 * mount the interactive relation viewer.
 *
 * Shows at most {@link maxRows} rows and {@link maxColumns} columns, right-aligns
 * numeric columns (including columns with missing or null values), spells values as
 * `Text` does, and appends a dimension summary.
 *
 * @module
 */
import { Predicate } from "effect";
import * as Rows from "./Rows.ts";
import * as Text from "./Text.ts";

/** Maximum rows included in the HTML fallback table. */
export const maxRows = 50;

/** Maximum columns included in the HTML fallback table. */
export const maxColumns = 20;

/** The longest markup of one cell. Longer markup shows as clipped text. */
const maxHtmlChars = 1024;

/** A formatted cell value for {@link renderTable}. */
export interface FormattedCell {
  readonly text: string;
  /** When true, `text` is inserted as pre-sanitized HTML. */
  readonly html?: boolean | undefined;
}

/** Optional overrides for {@link renderTable}. */
export interface Options<Value = unknown> {
  /** Explicit column order. Defaults to keys seen across the first {@link maxRows} rows. */
  readonly columns?: ReadonlyArray<string> | undefined;
  /** Formats host-specific values, such as JS `html` values, and answers undefined for others. */
  readonly formatCell?: ((value: Value) => FormattedCell | undefined) | undefined;
}

const escapeHtml = (text: string) =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

const isNumeric = (value: unknown) =>
  Predicate.isNumber(value) || Rows.isNumberText(value);

/** A missing value, apart from the text that spells it. */
const missing: FormattedCell = {
  text: `<i style="opacity:0.6">${Text.missing}</i>`,
  html: true,
};

const defaultFormatCell = (value: unknown): FormattedCell => {
  const text = Rows.cell(value);

  return text === null ? missing : { text };
};

const cellBorder =
  "padding:3px 14px 3px 0;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);";

/**
 * Says below a table's output, as HTML or as text, why its rows were not kept, so a
 * reader knows why no viewer pages them. `cause` is the error or the reason itself.
 */
export function unviewed<
  M extends { readonly mimetype: string; readonly data: string },
>(media: M, cause: unknown): M {
  const reason = Predicate.isError(cause) ? cause.message : String(cause);
  const text = `${reason}, so this table has no viewer.`;

  return {
    ...media,
    data:
      media.data +
      (media.mimetype === "text/html"
        ? `<div style="opacity:0.7;font:12px/1.45 system-ui,-apple-system,sans-serif;margin-top:6px">${escapeHtml(text)}</div>`
        : `\n${text}`),
  };
}

/** What a drawn table shows: its shape, and its first cells as they are formatted. */
interface Drawing {
  readonly columns: ReadonlyArray<string>;
  /** How many rows the table has. */
  readonly rows: number;
  /** How many of them the drawing shows, which are the first ones. */
  readonly shown: number;
  readonly isNumeric: (column: number) => boolean;
  readonly cell: (row: number, column: number) => FormattedCell;
}

function draw({ columns, rows, shown: count, isNumeric, cell }: Drawing): string {
  const shown = columns.slice(0, maxColumns);
  const alignments = shown.map((_, column) =>
    isNumeric(column) ? "text-align:right;" : "text-align:left;",
  );

  const head = shown
    .map(
      (column, i) =>
        `<th style="${alignments[i]}padding:4px 14px 4px 0;border-bottom:1px solid currentColor;font-weight:600">${escapeHtml(column)}</th>`,
    )
    .join("");

  const body = Array.from(
    { length: count },
    (_, row) =>
      "<tr>" +
      alignments
        .map((alignment, column) => {
          const formatted = cell(row, column);
          const rendered =
            formatted.html === true && formatted.text.length <= maxHtmlChars
              ? formatted.text
              : escapeHtml(Text.clip(formatted.text));

          return `<td style="${cellBorder}${alignment}">${rendered}</td>`;
        })
        .join("") +
      "</tr>",
  ).join("");

  const summary =
    rows.toLocaleString("en-US") +
    (rows === 1 ? " row" : " rows") +
    " × " +
    columns.length.toLocaleString("en-US") +
    (columns.length === 1 ? " column" : " columns") +
    (rows > maxRows ? `, showing the first ${maxRows}` : "") +
    (columns.length > maxColumns ? ` and ${maxColumns} columns` : "");

  return (
    '<div style="font:13px/1.45 system-ui,-apple-system,sans-serif;overflow-x:auto">' +
    '<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">' +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` +
    `<div style="opacity:0.7;font-size:12px;margin-top:6px">${summary}</div></div>`
  );
}

/** Renders `records` as an HTML table of up to 50 rows and 20 columns. */
export function renderTable<Value>(
  records: ReadonlyArray<{ readonly [column: string]: Value }>,
  options: Options<Value> = {},
): string {
  const rows = records.slice(0, maxRows);
  const columns = options.columns ?? [
    ...new Set(rows.flatMap((row) => Object.keys(row))),
  ];
  const at = (row: number, column: number) => rows[row]?.[columns[column]];

  return draw({
    columns,
    rows: records.length,
    shown: rows.length,
    isNumeric: (column) =>
      rows.every((_, row) => {
        const value = at(row, column);

        return value === undefined || value === null || isNumeric(value);
      }),
    cell: (row, column) => {
      const value = at(row, column);

      return (
        (value === undefined ? undefined : options.formatCell?.(value)) ??
        defaultFormatCell(value)
      );
    },
  });
}

/**
 * Renders the first rows of columns an engine holds as an HTML table. `rows` is how many
 * the table has, of which the columns may hold only the first ones.
 */
export function renderColumns(
  columns: ReadonlyArray<Rows.Column>,
  rows: number,
): string {
  const held = columns.map(({ values }) =>
    "kind" in values ? values.values.length : values.length,
  );
  const shown = Math.min(rows, maxRows, ...held);
  const at = (row: number, column: number) => {
    const { values } = columns[column];

    return "kind" in values
      ? values.missing?.[row] === 1
        ? null
        : values.values[row]
      : values[row];
  };

  return draw({
    columns: columns.map(({ name }) => name),
    rows,
    shown,
    isNumeric: (column) =>
      Array.from({ length: shown }, (_, row) => at(row, column)).every(
        (value) => value === undefined || value === null || isNumeric(value),
      ),
    cell: (row, column) => defaultFormatCell(at(row, column)),
  });
}

/**
 * Shows columns an engine holds as a relation and, for clients without one, as an HTML
 * table. A table no snapshot can hold shows its first rows alone, with the reason. `rows`
 * is how many the table has, and the columns of such a table may hold only the first ones.
 */
export function present(columns: ReadonlyArray<Rows.Column>, rows: number) {
  const output = { mimetype: "text/html", data: renderColumns(columns, rows) };
  const reason = Rows.refusal(rows, columns.length);

  if (reason !== undefined) {
    return { output: unviewed(output, reason) };
  }
  try {
    return { output, rows: Rows.fromColumns(columns, rows) };
  } catch (error) {
    return { output: unviewed(output, error) };
  }
}
