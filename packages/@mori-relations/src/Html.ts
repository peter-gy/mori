/**
 * Renders tabular records as a compact fallback HTML table for clients that do not
 * mount the interactive relation viewer.
 *
 * Shows at most {@link maxRows} rows and {@link maxColumns} columns, right-aligns
 * numeric columns (including columns with missing or null values), truncates cell text
 * at {@link maxCellChars} characters with an ellipsis, and appends a dimension summary.
 *
 * @module
 */
import { Predicate } from "effect";
import * as Rows from "./Rows.ts";

/** Maximum rows included in the HTML fallback table. */
export const maxRows = 50;

/** Maximum columns included in the HTML fallback table. */
export const maxColumns = 20;

/** Maximum character length of one rendered cell before truncation. */
export const maxCellChars = 1024;

/** A formatted cell value for {@link renderTable}. */
export interface FormattedCell {
  readonly text: string;
  /** When true and within {@link maxCellChars}, `text` is inserted as pre-sanitized HTML. */
  readonly html?: boolean | undefined;
}

/** Optional overrides for {@link renderTable}. */
export interface Options<Value = unknown> {
  /** Explicit column order. Defaults to keys seen across the first {@link maxRows} rows. */
  readonly columns?: ReadonlyArray<string> | undefined;
  /** Custom value formatter for host-specific values (such as JS `html` values). */
  readonly formatCell?: ((value: Value) => FormattedCell) | undefined;
}

const escapeHtml = (text: string) =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

/**
 * Spells a number for reading, to three decimals, one from 100, and none for an integer.
 * A number below one keeps three significant digits instead, so it never reads as 0.
 */
export function formatNumber(value: number): string {
  const size = Math.abs(value);

  if (!Number.isFinite(value)) {
    return String(value);
  }
  if (size !== 0 && size < 1e-6) {
    return value.toExponential(2);
  }
  return value.toLocaleString(
    "en-US",
    size !== 0 && size < 1
      ? { maximumSignificantDigits: 3 }
      : { maximumFractionDigits: Number.isInteger(value) ? 0 : size >= 100 ? 1 : 3 },
  );
}

/** Spells a number from JSON text, whole when it is an integer JavaScript would round. */
function formatText({ text }: Rows.NumberText) {
  const value = Number(text);

  return Number.isInteger(value) && !Number.isSafeInteger(value)
    ? text
    : formatNumber(value);
}

const isNumeric = (value: unknown) =>
  Predicate.isNumber(value) || Rows.isNumberText(value);

const defaultFormatCell = (value: unknown): FormattedCell => ({
  text:
    value === undefined || value === null
      ? ""
      : Predicate.isNumber(value)
        ? formatNumber(value)
        : Rows.isNumberText(value)
          ? formatText(value)
          : (Rows.cell(value) ?? ""),
});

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

/** Renders `records` as an HTML table of up to 50 rows and 20 columns. */
export function renderTable<Value>(
  records: ReadonlyArray<{ readonly [column: string]: Value }>,
  options: Options<Value> = {},
): string {
  const rows = records.slice(0, maxRows);
  const columns = options.columns ?? [
    ...new Set(rows.flatMap((row) => Object.keys(row))),
  ];
  const shown = columns.slice(0, maxColumns);
  const format = options.formatCell ?? defaultFormatCell;

  const numeric = new Set(
    shown.filter((column) =>
      rows.every(
        (row) =>
          row[column] === undefined || row[column] === null || isNumeric(row[column]),
      ),
    ),
  );
  const align = (column: string) =>
    numeric.has(column) ? "text-align:right;" : "text-align:left;";

  const head = shown
    .map(
      (column) =>
        `<th style="${align(column)}padding:4px 14px 4px 0;border-bottom:1px solid currentColor;font-weight:600">${escapeHtml(column)}</th>`,
    )
    .join("");

  const body = rows
    .map(
      (row) =>
        "<tr>" +
        shown
          .map((column) => {
            const cell = format(row[column]);
            const rendered =
              cell.text.length > maxCellChars
                ? `${escapeHtml(cell.text.slice(0, maxCellChars))}…`
                : cell.html === true
                  ? cell.text
                  : escapeHtml(cell.text);

            return `<td style="${cellBorder}${align(column)}">${rendered}</td>`;
          })
          .join("") +
        "</tr>",
    )
    .join("");

  const summary =
    records.length.toLocaleString("en-US") +
    (records.length === 1 ? " row" : " rows") +
    " × " +
    columns.length.toLocaleString("en-US") +
    (columns.length === 1 ? " column" : " columns") +
    (records.length > maxRows ? `, showing the first ${maxRows}` : "") +
    (columns.length > maxColumns ? ` and ${maxColumns} columns` : "");

  return (
    '<div style="font:13px/1.45 system-ui,-apple-system,sans-serif;overflow-x:auto">' +
    '<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">' +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` +
    `<div style="opacity:0.7;font-size:12px;margin-top:6px">${summary}</div></div>`
  );
}
