/**
 * Turns R outputs into protocol media and relation snapshots: normalizes `svglite` SVG
 * documents so `@mori/design/Chart` themes them in light and dark modes, renders
 * fallback HTML tables for records, and builds `@mori/relations` snapshots.
 *
 * @module
 */
import * as Chart from "@mori/design/Chart";
import * as Rows from "@mori/relations";
import { Predicate } from "effect";
import type { Schema } from "effect";

/** A JSON record, as one row of a data frame holds it. */
export type Row = { readonly [column: string]: Schema.Json };

const escapeXml = (text: string) =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

const shapes = new Set([
  "line",
  "polyline",
  "polygon",
  "path",
  "rect",
  "circle",
  "ellipse",
]);

/** Normalizes a `#RRGGBB` color to lowercase `#rrggbb` so Chart.style matches it. */
function normalizeColor(raw: string): string {
  const trimmed = raw.trim();

  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;

    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }

  return trimmed;
}

/**
 * Post-processes an `svglite` SVG document so `@mori/design/Chart` rules adapt its
 * light tokens to dark mode in both browsers and `resvg`.
 *
 * `svglite` emits inline `style='fill: #XXXXXX; stroke: #XXXXXX;'` declarations with
 * uppercase hex and sets default `fill: none; stroke: #000000;` in an author stylesheet
 * rule. Inline styles and author rules both beat SVG presentation attributes, so this
 * lifts `fill` and `stroke` out of inline `style` into lowercase presentation
 * attributes, replaces the `.svglite` fill/stroke rule with explicit shape defaults,
 * drops the `<?xml ...?>` preamble, adds `<title>` when `alt` is given, and injects
 * `Chart.style`.
 */
export function themeSvg(raw: string, alt?: string): string {
  // Strip XML declaration and normalize root <svg> dimensions from pt to px-scale units.
  let svg = raw.trim().replace(/^<\?xml[^>]*\?>\s*/i, "");

  // Remove fill/stroke from svglite's author CSS rule so presentation attributes work.
  svg = svg.replace(
    /(\.svglite\s+line[^{]*\{)([^}]*)\}/,
    (_match, head: string, body: string) => {
      const cleaned = body
        .replaceAll(/^\s*fill\s*:\s*none\s*;\s*$/gm, "")
        .replaceAll(/^\s*stroke\s*:\s*#000000\s*;\s*$/gm, "");

      return `${head}${cleaned}}`;
    },
  );

  // Lift fill and stroke from inline style attributes into presentation attributes.
  svg = svg.replaceAll(
    /<(line|polyline|polygon|path|rect|circle|ellipse|text|tspan)\b([^>]*?)(\/?)>/g,
    (full, tag: string, attrs: string, close: string) => {
      const styleMatch = /\sstyle=(?:'([^']*)'|"([^"]*)")/.exec(attrs);
      let fill: string | undefined;
      let stroke: string | undefined;
      let restAttrs = attrs;

      if (styleMatch !== null) {
        const declarations = (styleMatch[1] ?? styleMatch[2] ?? "")
          .split(";")
          .map((part) => part.trim())
          .filter((part) => part !== "");
        const kept: Array<string> = [];

        for (const decl of declarations) {
          const colon = decl.indexOf(":");

          if (colon === -1) {
            kept.push(decl);
            continue;
          }
          const prop = decl.slice(0, colon).trim().toLowerCase();
          const val = decl.slice(colon + 1).trim();

          if (prop === "fill") {
            fill = normalizeColor(val);
          } else if (prop === "stroke") {
            stroke = normalizeColor(val);
          } else if (prop === "font-family") {
            kept.push('font-family: "Inter", sans-serif');
          } else {
            kept.push(`${prop}: ${val}`);
          }
        }

        const replacement = kept.length > 0 ? ` style='${kept.join("; ")};'` : "";

        restAttrs =
          attrs.slice(0, styleMatch.index) +
          replacement +
          attrs.slice(styleMatch.index + styleMatch[0].length);
      }

      // Normalize any existing fill/stroke presentation attributes to lowercase hex.
      restAttrs = restAttrs.replaceAll(
        /\b(fill|stroke)=(['"])([^'"]*)\2/g,
        (_m, attr: string, quote: string, val: string) =>
          `${attr}=${quote}${normalizeColor(val)}${quote}`,
      );

      const hasFill = /\bfill=/.test(restAttrs);
      const hasStroke = /\bstroke=/.test(restAttrs);
      const extra: Array<string> = [];

      if (fill !== undefined && !hasFill) {
        extra.push(`fill="${fill}"`);
      } else if (!hasFill && shapes.has(tag)) {
        extra.push('fill="none"');
      }

      if (stroke !== undefined && !hasStroke) {
        extra.push(`stroke="${stroke}"`);
      } else if (!hasStroke && shapes.has(tag)) {
        extra.push('stroke="#000000"');
      }

      if (extra.length === 0 && styleMatch === null) {
        return full;
      }

      const trimmed = restAttrs.trimEnd();

      return `<${tag}${trimmed}${extra.length > 0 ? " " + extra.join(" ") : ""}${close}>`;
    },
  );

  // Use unitless/px width and height matching viewBox so resvg and <img> scale consistently.
  svg = svg.replace(/<svg\b([^>]*)>/i, (root, attrs: string) => {
    const viewBox = /viewBox=['"]0\s+0\s+([0-9.]+)\s+([0-9.]+)['"]/.exec(attrs);
    let updated = attrs;

    if (viewBox !== null) {
      const w = Math.round(Number(viewBox[1]));
      const h = Math.round(Number(viewBox[2]));

      updated = updated
        .replace(/\bwidth=['"][^'"]*['"]/, `width="${w}"`)
        .replace(/\bheight=['"][^'"]*['"]/, `height="${h}"`);
    }
    const titleTag =
      alt !== undefined && alt.trim() !== ""
        ? `<title>${escapeXml(alt.trim())}</title>`
        : "";
    const styleTag = svg.includes(Chart.stylesheet) ? "" : Chart.style;

    return `<svg${updated}>${titleTag}${styleTag}`;
  });

  return svg;
}

const shownRows = 50;
const shownColumns = 20;

const cellText = (value: Schema.Json | undefined) =>
  value === undefined || value === null
    ? ""
    : Predicate.isNumber(value)
      ? value.toLocaleString("en-US", { maximumFractionDigits: 4 })
      : Predicate.isString(value)
        ? value
        : JSON.stringify(value);

/** Renders records as an HTML table of the first 50 rows, for clients without relations. */
function table(records: ReadonlyArray<Row>, columns: ReadonlyArray<string>): string {
  const shown = columns.slice(0, shownColumns);
  const rows = records.slice(0, shownRows);
  const numeric = new Set(
    shown.filter((column) =>
      rows.every(
        (row) =>
          row[column] === undefined ||
          row[column] === null ||
          Predicate.isNumber(row[column]),
      ),
    ),
  );
  const align = (column: string) =>
    numeric.has(column) ? "text-align:right" : "text-align:left";
  const head = shown
    .map(
      (column) =>
        `<th style="${align(column)};padding:4px 14px 4px 0;border-bottom:1px solid currentColor;font-weight:600">${escapeXml(column)}</th>`,
    )
    .join("");
  const body = rows
    .map(
      (row) =>
        "<tr>" +
        shown
          .map(
            (column) =>
              `<td style="${align(column)};padding:3px 14px 3px 0;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent)">${escapeXml(cellText(row[column]).slice(0, 1024))}</td>`,
          )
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
    (records.length > shownRows ? ", showing the first " + shownRows : "");

  return (
    '<div style="font:13px/1.45 system-ui,sans-serif;overflow-x:auto">' +
    '<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">' +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` +
    `<div style="opacity:0.7;font-size:12px;margin-top:6px">${summary}</div></div>`
  );
}

/** Builds a `@mori/relations` snapshot and HTML fallback from R data.frame columns and rows. */
export function relation(columns: ReadonlyArray<string>, records: ReadonlyArray<Row>) {
  return {
    output: { mimetype: "text/html", data: table(records, columns) },
    rows: Rows.fromRecords(records),
  };
}
