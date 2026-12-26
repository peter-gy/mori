/**
 * Draws bar, line, and scatter charts as SVG from rows of plain objects.
 *
 * `y` may name several columns, which draws one bar group, line, or point series per
 * column with a legend. The charts draw in `@mori/design/Chart`'s colors and carry its
 * stylesheet, so they follow the reader's light or dark theme, and they scale to their
 * container. JavaScript's `chart` helpers and C++'s `plot` draw with them.
 *
 * @example
 * ```ts
 * import * as Plot from "@mori/design/Plot";
 *
 * const svg = Plot.line([{ x: 1, y: 2 }, { x: 2, y: 5 }], { x: "x", y: "y" });
 * ```
 *
 * @module
 */
import { Predicate, Schema } from "effect";
import * as Chart from "./Chart.ts";

const { axis, grid, ink, muted } = Chart.light;
const colors = Chart.light.series;

const Options = Schema.Struct({
  x: Schema.String,
  y: Schema.Union([Schema.String, Schema.NonEmptyArray(Schema.String)]),
  title: Schema.optionalKey(Schema.String),
  /** What the axes measure. */
  xlabel: Schema.optionalKey(Schema.String),
  ylabel: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  /** The least and the greatest value that the y axis has to show, instead of its own. */
  extent: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite])),
  /** Labels for the series, by column name. */
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

type Options = typeof Options.Type;

const escape = (text: string) =>
  text.replaceAll(
    /[&<>"]/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] ?? "&quot;",
  );

const Rows = Schema.Array(Schema.Record(Schema.String, Schema.Unknown));

type Rows = typeof Rows.Type;

function decode(kind: string, rows: unknown, options: unknown) {
  const decodedRows = Schema.decodeUnknownOption(Rows)(rows);
  const decodedOptions = Schema.decodeUnknownOption(Options)(options);

  if (decodedRows._tag === "None" || decodedOptions._tag === "None") {
    throw new TypeError(
      "chart." + kind + "(rows, { x, y }) expects an array of objects and column names",
    );
  }

  return { rows: decodedRows.value, options: decodedOptions.value };
}

/**
 * Rounds a number for a label, which nobody copies, to three decimals, one from 100, and none for an integer.
 * A number below one keeps three significant digits instead, so it never reads as 0.
 */
function formatNumber(value: number): string {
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

/** Rounds a step to 1, 2, or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;

  return nice * power;
}

/** Evenly spaced round values covering `[low, high]`. */
function ticks(low: number, high: number, count = 5) {
  if (low === high) {
    const pad = Math.abs(low) || 1;

    return ticks(low - pad, high + pad, count);
  }

  const step = niceStep(high - low, count);
  const first = Math.floor(low / step);
  const steps = Math.ceil(high / step) - first;

  // Beyond 2^53 a step can be smaller than the space between two numbers, so ticks are
  // counted, and those that round to the same number are one. Adding zero turns a
  // rounded -0 into 0, so the axis never labels it "-0".
  const values = new Set<number>();

  for (let index = 0; Number.isFinite(steps) && index <= steps; index++) {
    values.add((first + index) * step + 0);
  }

  return [...values];
}

const minute = 60_000;
const day = 24 * 60 * minute;
const intervals = [
  1000,
  5000,
  15_000,
  30_000,
  ...[1, 5, 15, 30, 60, 180, 360, 720].map((minutes) => minutes * minute),
  ...[1, 2, 7, 14].map((days) => days * day),
];
const months = [1, 2, 3, 6];

/** Round moments in UTC within `[low, high]`, about `count` of them. */
function dateTicks(low: number, high: number, count: number): ReadonlyArray<number> {
  const raw = (high - low) / count;
  const interval = intervals.find((length) => length >= raw);

  if (raw <= 1000 || !Number.isFinite(raw)) {
    return [low];
  }
  if (interval !== undefined) {
    const first = Math.ceil(low / interval);

    return Array.from(
      { length: Math.floor(high / interval) - first + 1 },
      (_, index) => (first + index) * interval,
    );
  }
  const years = raw / (365 * day);
  const every =
    months.find((length) => length * 30.5 * day >= raw) ??
    12 * Math.max(1, niceStep(years, 1));
  const start = new Date(low);
  const from = Math.floor((start.getUTCFullYear() * 12 + start.getUTCMonth()) / every);

  return Array.from({ length: count + 3 }, (_, index) =>
    new Date(0).setUTCFullYear(0, (from + index) * every, 1),
  ).filter((value) => value >= low && value <= high);
}

/** Dates as the shortest ISO 8601 text that tells them apart. */
function dateLabels(values: ReadonlyArray<number>): ReadonlyArray<string> {
  const texts = values.map((value) => new Date(value).toISOString());

  if (texts.every((text) => text.endsWith("T00:00:00.000Z"))) {
    return texts.map((text) => text.slice(0, -14));
  }
  const time = texts.every((text) => text.endsWith(":00.000Z")) ? -8 : -5;

  return texts.map((text, index) =>
    index > 0 && texts[index - 1]?.slice(0, -13) === text.slice(0, -13)
      ? text.slice(-13, time)
      : text.slice(0, time).replace("T", " "),
  );
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Labels for an axis, with as many digits as tell its ticks apart. */
function axisLabels(values: ReadonlyArray<number>): ReadonlyArray<string> {
  const short = values.map((value) =>
    Math.abs(value) >= 10_000
      ? compact.format(value)
      : // A value such as the year 2024 reads better without a separator.
        formatNumber(value).replaceAll(",", ""),
  );

  if (new Set(short).size === values.length) {
    return short;
  }
  const gap = Math.abs((values[1] ?? 0) - (values[0] ?? 0)) || 1;
  const maximumFractionDigits = Math.min(
    100,
    Math.max(0, -Math.floor(Math.log10(gap) + 1e-9)),
  );

  return values.map((value) =>
    value.toLocaleString("en-US", { maximumFractionDigits }),
  );
}

function numberOf(value: unknown): number | null {
  if (Predicate.isNumber(value)) {
    return Number.isFinite(value) ? value : null;
  }

  if (Predicate.isDate(value)) {
    return value.getTime();
  }

  return null;
}

const textOf = (value: unknown) =>
  Predicate.isDate(value)
    ? Number.isNaN(value.getTime())
      ? ""
      : (dateLabels([value.getTime()])[0] ?? "")
    : Predicate.isString(value) || Predicate.isNumber(value)
      ? String(value)
      : "";

interface Frame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function frame(options: Options, series: number): Frame {
  const width = options.width ?? 640;
  const height = options.height ?? 300;
  const top =
    (options.title === undefined ? 12 : 34) +
    (options.ylabel === undefined ? 0 : 16) +
    (series > 1 ? 20 : 0);
  const bottom = height - (options.xlabel === undefined ? 30 : 48);

  return { width, height, left: 52, right: width - 16, top, bottom };
}

/**
 * A chart's SVG, whose root names what it is in `aria-roledescription`, such as
 * "bar chart", as screen readers and agents' overviews read it.
 */
function svg(kind: string, options: Options, area: Frame, body: string): string {
  const title =
    options.title === undefined
      ? ""
      : '<text x="' +
        area.left +
        '" y="18" font-size="13" font-weight="600" fill="' +
        ink +
        '">' +
        escape(options.title) +
        "</text>";
  const label = (text: string | undefined, at: string) =>
    text === undefined
      ? ""
      : `<text ${at} font-size="11" fill="${muted}">${escape(text)}</text>`;
  const labels =
    label(
      options.ylabel,
      `x="${area.left}" y="${options.title === undefined ? 14 : 34}"`,
    ) +
    label(
      options.xlabel,
      `x="${(area.left + area.right) / 2}" y="${area.height - 8}" text-anchor="middle"`,
    );

  const drawing =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    area.width +
    " " +
    area.height +
    '" width="' +
    area.width +
    '" height="' +
    area.height +
    '" role="img" aria-roledescription="' +
    kind +
    '" aria-label="' +
    escape(options.title ?? "Chart") +
    '" style="max-width:100%;height:auto;font-family:system-ui,-apple-system,sans-serif">' +
    Chart.style +
    title +
    labels +
    body +
    "</svg>";

  return drawing;
}

function legend(options: Options, columns: ReadonlyArray<string>, area: Frame): string {
  if (columns.length < 2) {
    return "";
  }

  let x = area.left;
  const y = area.top - 14;

  return columns
    .map((column, index) => {
      const name = options.labels?.[column] ?? column;
      const item =
        '<rect x="' +
        x +
        '" y="' +
        (y - 8) +
        '" width="10" height="10" fill="' +
        colors[index % colors.length] +
        '"/><text x="' +
        (x + 14) +
        '" y="' +
        y +
        '" font-size="11" fill="' +
        muted +
        '">' +
        escape(name) +
        "</text>";

      x += 26 + name.length * 6.5;

      return item;
    })
    .join("");
}

/** Horizontal gridlines and value labels for the y scale. */
function yAxis(
  values: ReadonlyArray<number>,
  scale: (value: number) => number,
  area: Frame,
) {
  const labels = axisLabels(values);

  return values
    .map(
      (value, index) =>
        '<line x1="' +
        area.left +
        '" x2="' +
        area.right +
        '" y1="' +
        scale(value) +
        '" y2="' +
        scale(value) +
        '" stroke="' +
        (value === 0 ? axis : grid) +
        '" stroke-width="1"/><text x="' +
        (area.left - 8) +
        '" y="' +
        (scale(value) + 4) +
        '" font-size="11" text-anchor="end" fill="' +
        muted +
        '">' +
        labels[index] +
        "</text>",
    )
    .join("");
}

function xLabel(text: string, at: number, area: Frame) {
  return (
    '<text x="' +
    at +
    '" y="' +
    (area.bottom + 18) +
    '" font-size="11" text-anchor="middle" fill="' +
    muted +
    '">' +
    escape(text) +
    "</text>"
  );
}

const columnsOf = (options: Options) =>
  Predicate.isString(options.y) ? [options.y] : [...options.y];

function linear(low: number, high: number, from: number, to: number) {
  return (value: number) => from + ((value - low) / (high - low || 1)) * (to - from);
}

/** The marks of a chart in its SVG's own coordinates, and how its y axis measures. */
export interface Drawn {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  /** Where each series has each of its points, or null for a gap. */
  readonly points: ReadonlyArray<
    ReadonlyArray<{ readonly x: number; readonly y: number } | null>
  >;
  /** The values at the ends of the y axis, and where those are. */
  readonly axis: {
    readonly low: number;
    readonly high: number;
    readonly bottom: number;
    readonly top: number;
    /** The least and the greatest value it was made for, which make the same axis again. */
    readonly extent: readonly [number, number];
  };
}

/** A chart as data: one value of each series for each `x`. */
export interface Data {
  readonly mark: "bar" | "line" | "scatter";
  readonly x: ReadonlyArray<number | string>;
  readonly series: ReadonlyArray<{
    readonly name: string;
    readonly values: ReadonlyArray<number | null>;
  }>;
  readonly title?: string;
  readonly xlabel?: string;
  readonly ylabel?: string;
}

/** Draws a chart from data, on the y axis that `extent` makes when it is given. */
export function chart(
  { mark, x, series, title, xlabel, ylabel }: Data,
  extent?: readonly [number, number],
): Drawn {
  const [first, ...rest] = series.map((_, at) => `y${at}`);

  const draw = { bar: drawBars, line: drawLine, scatter: drawPoints }[mark];

  return draw(
    x.map((value, row) => ({
      x: value,
      ...Object.fromEntries(series.map(({ values }, at) => [`y${at}`, values[row]])),
    })),
    {
      x: "x",
      y: [first ?? "y0", ...rest],
      labels: Object.fromEntries(series.map(({ name }, at) => [`y${at}`, name])),
      ...(title !== undefined && { title }),
      ...(xlabel !== undefined && { xlabel }),
      ...(ylabel !== undefined && { ylabel }),
      ...(extent !== undefined && { extent }),
    },
  );
}

/** Bars per category, grouped when `y` names several columns. Bars start at zero. */
export const bar = (rows: unknown, options: unknown): string =>
  drawBars(rows, options).svg;

function drawBars(rows: unknown, options: unknown): Drawn {
  const decoded = decode("bar", rows, options);
  const columns = columnsOf(decoded.options);
  const area = frame(decoded.options, columns.length);
  const values = decoded.rows.flatMap((row) =>
    columns.flatMap((column) => numberOf(row[column]) ?? []),
  );
  const extent =
    decoded.options.extent ??
    ([Math.min(0, ...values), Math.max(0, ...values)] as const);
  const scaleTicks = ticks(...extent);
  const axis = axisOf(scaleTicks, extent, area);
  const y = linear(axis.low, axis.high, axis.bottom, axis.top);
  const band = (area.right - area.left) / Math.max(1, decoded.rows.length);
  const gap = Math.min(12, band * 0.2);
  const width = (band - gap) / columns.length;
  const every = Math.ceil(
    decoded.rows.length / Math.max(1, Math.floor((area.right - area.left) / 60)),
  );
  const bars = decoded.rows
    .map((row, index) => {
      const start = area.left + index * band + gap / 2;
      const rects = columns
        .map((column, series) => {
          const value = numberOf(row[column]) ?? 0;
          const top = Math.min(y(value), y(0));

          return (
            '<rect x="' +
            (start + series * width) +
            '" y="' +
            top +
            '" width="' +
            Math.max(1, width - 1) +
            '" height="' +
            Math.abs(y(value) - y(0)) +
            '" fill="' +
            colors[series % colors.length] +
            '"><title>' +
            escape(textOf(row[decoded.options.x]) + ": " + formatNumber(value)) +
            "</title></rect>"
          );
        })
        .join("");

      return (
        rects +
        (index % every === 0
          ? xLabel(textOf(row[decoded.options.x]), start + (band - gap) / 2, area)
          : "")
      );
    })
    .join("");

  const drawn = svg(
    "bar chart",
    decoded.options,
    area,
    yAxis(scaleTicks, y, area) + bars + legend(decoded.options, columns, area),
  );
  const points = columns.map((column, series) =>
    decoded.rows.map((row, index) => {
      const value = numberOf(row[column]);

      return value === null
        ? null
        : {
            x: area.left + index * band + gap / 2 + (series + 0.5) * width,
            y: y(value),
          };
    }),
  );

  return { svg: drawn, width: area.width, height: area.height, points, axis };
}

/** The x positions of rows: a linear scale when x is numeric, evenly spaced otherwise. */
function xScale(rows: Rows, key: string, area: Frame) {
  const numbers = rows.map((row) => numberOf(row[key]));
  const numeric = numbers.every((value) => value !== null) && numbers.length > 0;

  if (numeric) {
    const present = numbers.flatMap((value) => value ?? []);
    const low = Math.min(...present);
    const high = Math.max(...present);
    const scale = linear(low, high, area.left, area.right);
    const isTime = rows.every((row) => Predicate.isDate(row[key]));
    const shown = isTime
      ? dateTicks(low, high, 6)
      : ticks(low, high, 6).filter((value) => value >= low && value <= high);
    const texts = isTime ? dateLabels(shown) : axisLabels(shown);
    const labels = shown
      .map((value, index) => xLabel(texts[index] ?? "", scale(value), area))
      .join("");

    return { at: (index: number) => scale(numbers[index] ?? low), labels };
  }

  const step = (area.right - area.left) / Math.max(1, rows.length - 1);
  const every = Math.ceil(rows.length / 8);
  const labels = rows
    .map((row, index) =>
      index % every === 0
        ? xLabel(textOf(row[key]), area.left + index * step, area)
        : "",
    )
    .join("");

  return { at: (index: number) => area.left + index * step, labels };
}

/** The y axis whose ticks are `values`. */
const axisOf = (
  values: ReadonlyArray<number>,
  extent: readonly [number, number],
  { bottom, top }: Frame,
) => ({
  extent,
  low: values[0] ?? 0,
  high: values.at(-1) ?? 1,
  bottom,
  top,
});

const drawLine = (rows: unknown, options: unknown) => plot("line", rows, options);
const drawPoints = (rows: unknown, options: unknown) => plot("scatter", rows, options);

function plot(kind: "line" | "scatter", rows: unknown, options: unknown): Drawn {
  const decoded = decode(kind, rows, options);
  const columns = columnsOf(decoded.options);
  const area = frame(decoded.options, columns.length);
  const values = decoded.rows.flatMap((row) =>
    columns.flatMap((column) => numberOf(row[column]) ?? []),
  );
  const extent =
    decoded.options.extent ?? ([Math.min(...values), Math.max(...values)] as const);
  const scaleTicks = ticks(...extent);
  const axis = axisOf(scaleTicks, extent, area);
  const y = linear(axis.low, axis.high, axis.bottom, axis.top);
  const x = xScale(decoded.rows, decoded.options.x, area);
  const marks = columns
    .map((column, series) => {
      const color = colors[series % colors.length] ?? ink;
      const points = decoded.rows.flatMap((row, index) => {
        const value = numberOf(row[column]);

        return value === null ? [] : [{ x: x.at(index), y: y(value), value }];
      });

      if (kind === "line") {
        return (
          '<polyline fill="none" stroke="' +
          color +
          '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="' +
          points
            .map((point) => point.x.toFixed(1) + "," + point.y.toFixed(1))
            .join(" ") +
          '"/>'
        );
      }

      return points
        .map(
          (point) =>
            '<circle cx="' +
            point.x.toFixed(1) +
            '" cy="' +
            point.y.toFixed(1) +
            '" r="3.5" fill="' +
            color +
            '" fill-opacity="0.75"><title>' +
            formatNumber(point.value) +
            "</title></circle>",
        )
        .join("");
    })
    .join("");

  const drawn = svg(
    kind === "line" ? "line chart" : "scatter plot",
    decoded.options,
    area,
    yAxis(scaleTicks, y, area) +
      x.labels +
      marks +
      legend(decoded.options, columns, area),
  );
  const points = columns.map((column) =>
    decoded.rows.map((row, index) => {
      const value = numberOf(row[column]);

      return value === null ? null : { x: x.at(index), y: y(value) };
    }),
  );

  return { svg: drawn, width: area.width, height: area.height, points, axis };
}

/** One line per `y` column across the rows, in row order. */
export const line = (rows: unknown, options: unknown): string =>
  drawLine(rows, options).svg;

/** One point per row and `y` column. */
export const scatter = (rows: unknown, options: unknown): string =>
  drawPoints(rows, options).svg;
