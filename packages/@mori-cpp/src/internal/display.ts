/**
 * Turns what a C++ cell shows into one output.
 *
 * A cell can show several things in a row, such as a number, a chart and its last
 * expression. One thing keeps its own form, so a table can be paged and a drawing is an
 * image. Several become one page in the order the cell showed them.
 *
 * @module
 */
import * as Png from "@mori/core/Png";
import * as Chart from "@mori/design/Chart";
import * as Plot from "@mori/design/Plot";
import { present, renderColumns } from "@mori/relations/Html";
import { marked } from "marked";
import * as Values from "./values.ts";

interface Series {
  readonly name: string;
  readonly values: Values.Value;
}

/** A chart, which later calls of the cell add to. */
interface Drawing {
  readonly kind: "plot";
  readonly series: Array<Series>;
  readonly x: Values.Value;
  readonly options: Map<string, string>;
}

/** One thing a cell showed. */
export type Item =
  | { readonly kind: "value"; readonly value: Values.Value }
  | { readonly kind: "stat"; readonly label: string; readonly text: string }
  | { readonly kind: "md" | "html" | "svg"; readonly text: string }
  | {
      readonly kind: "image";
      readonly width: number;
      readonly height: number;
      readonly pixels: Uint8Array;
    }
  | Drawing;

/** Reads an item as the program wrote it. */
export function read(bytes: Uint8Array): Item {
  const from = Values.reader(bytes);
  const kind = from.text();

  switch (kind) {
    case "value":
      return { kind, value: from.value() };
    case "stat":
      return { kind, label: from.text(), text: from.text() };
    case "md":
    case "html":
    case "svg":
      return { kind, text: from.text() };
    case "image":
      return { kind, width: from.count(), height: from.count(), pixels: from.rest() };
    case "plot": {
      const name = from.text();

      return {
        kind,
        series: [{ name, values: from.value() }],
        x: from.value(),
        options: new Map(),
      };
    }
    default:
      throw new Error(`The program showed something of the unknown kind ${kind}`);
  }
}

/** Changes a chart the program showed before. */
export function note(item: Item | undefined, bytes: Uint8Array): void {
  if (item?.kind !== "plot") {
    return;
  }
  const from = Values.reader(bytes);
  const what = from.text();

  if (what === "series") {
    item.series.push({ name: from.text(), values: from.value() });
  } else {
    item.options.set(what, from.text());
  }
}

const escape = (text: string) =>
  text.replaceAll(
    /[&<>"]/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] ?? "&quot;",
  );

/** The numbers or texts of a list. */
const items = (value: Values.Value): ReadonlyArray<unknown> =>
  value.kind === "numbers"
    ? value.items.map(Number)
    : value.kind === "list"
      ? value.items.map((item) => (item.kind === "plain" ? item.value : null))
      : [];

const draws = { bar: Plot.bar, line: Plot.line, scatter: Plot.scatter } as const;

function drawing({ series, x, options }: Drawing): string {
  const columns = series.map(({ values }) => items(values));
  const across = items(x);
  const length = Math.max(...columns.map((column) => column.length));
  const rows = Array.from({ length }, (_, row) => ({
    // Without x values a point goes by its number, from one as people count.
    x: across.length === 0 ? row + 1 : across[row],
    ...Object.fromEntries(columns.map((column, at) => [`y${at}`, column[row] ?? null])),
  }));
  const mark = options.get("mark");
  const draw = mark === "bar" || mark === "scatter" ? draws[mark] : draws.line;
  const [first] = series;
  // One series names the chart, and several need a legend.
  const title = options.get("title") ?? (series.length === 1 ? first?.name : undefined);
  const text = (name: string) => options.get(name) || undefined;

  return draw(rows, {
    x: "x",
    y: series.map((_, at) => `y${at}`),
    labels: Object.fromEntries(series.map(({ name }, at) => [`y${at}`, name])),
    ...definedOnly({
      title: title || undefined,
      xlabel: text("xlabel"),
      ylabel: text("ylabel"),
    }),
  });
}

const definedOnly = (options: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(Object.entries(options).filter((entry) => entry[1] !== undefined));

/** A result in large type under its name. */
const stat = (label: string, text: string) =>
  `<dl class="stat"><dt>${escape(label)}</dt><dd>${escape(text)}</dd></dl>`;

const style = `<style>.shown{display:flex;flex-wrap:wrap;gap:20px 40px}.shown>*{flex:1 1 100%;min-width:0}.shown>.stat{flex:0 1 auto;margin:0}.stat dt{color:${Chart.light.muted};font-size:13px}.stat dd{margin:2px 0 0;color:${Chart.light.ink};font-size:30px;font-weight:600;line-height:1.15;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.shown>pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}@media (prefers-color-scheme:dark){.stat dt{color:${Chart.dark.muted}}.stat dd{color:${Chart.dark.ink}}}</style>`;

const page = (body: string) => ({
  output: { mimetype: "text/html", data: `${style}<div class="shown">${body}</div>` },
});

const markdown = (text: string) =>
  `<div class="markdown">${marked.parse(text, { async: false })}</div>`;

/** An image in a hurry: a slider that draws one waits for this. */
const png = ({ width, height, pixels }: Extract<Item, { kind: "image" }>) =>
  Png.encode(width, height, pixels, 1).toString("base64");

/** An item among others. */
function part(item: Item): string {
  switch (item.kind) {
    case "value":
      return item.value.kind === "table"
        ? `<div>${renderColumns(Values.columns(item.value), item.value.rows)}</div>`
        : `<pre>${escape(Values.describe(item.value, 10_000))}</pre>`;
    case "stat":
      return stat(item.label, item.text);
    case "md":
      return markdown(item.text);
    case "html":
    case "svg":
      return `<div>${item.text}</div>`;
    case "image":
      return `<div><img alt="Drawing" src="data:image/png;base64,${png(item)}" style="display:block;max-width:100%;height:auto"></div>`;
    case "plot":
      return `<div>${drawing(item)}</div>`;
  }
}

/** The output of a cell that showed `shown`. */
export function output(all: ReadonlyArray<Item>) {
  // The iterator that `v.erase(…)` returns is a value like any other, and says nothing.
  const shown = all.filter(
    (item) => item.kind !== "value" || item.value.kind !== "refused",
  );
  const [only, ...more] = shown;

  if (only === undefined) {
    return { output: null };
  }
  if (more.length > 0) {
    return page(shown.map(part).join(""));
  }
  switch (only.kind) {
    case "value":
      return only.value.kind === "table"
        ? present(Values.columns(only.value), only.value.rows)
        : {
            output: {
              mimetype: "text/plain",
              // The core shows the start of a long text and keeps the rest to read.
              data: Values.describe(only.value, 10_000_000),
            },
          };
    case "stat":
      return page(part(only));
    case "md":
      return { output: { mimetype: "text/markdown", data: only.text } };
    case "html":
      return { output: { mimetype: "text/html", data: only.text } };
    case "svg":
      return { output: { mimetype: "image/svg+xml", data: only.text } };
    case "image":
      return { output: { mimetype: "image/png", data: png(only) } };
    case "plot":
      return { output: { mimetype: "image/svg+xml", data: drawing(only) } };
  }
}
