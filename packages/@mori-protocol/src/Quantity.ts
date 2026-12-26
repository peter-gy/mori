/**
 * Reads the number in a text that a person reads, such as `$1,004,515` or `12.5%`, and
 * writes another number the same way.
 *
 * A program shows its results as text. To move one, a client needs the number in it, how
 * finely it is shown, and the text of any other number in the same form.
 *
 * @example
 * ```ts
 * import * as Quantity from "@mori/protocol/Quantity";
 *
 * const pot = Quantity.read("$1,004,515"); // value 1004515, unit 1
 * pot && Quantity.write(pot, 1_000_000); // "$1,000,000"
 * Quantity.typed("1m"); // 1000000
 * ```
 *
 * @module
 */

/** A number and the form it is shown in. */
export interface Quantity {
  readonly value: number;
  /** The distance between two numbers that show different texts. */
  readonly unit: number;
  readonly before: string;
  readonly after: string;
  /** What separates the thousands, or empty. */
  readonly group: string;
  readonly decimals: number;
  /** The power of ten behind an `e`, or null without one. */
  readonly exponent: number | null;
  /** What the shown digits are multiplied with, such as 1000 before a `k`. */
  readonly scale: number;
  /** The minus sign, which may stand before the text in front of the number. */
  readonly minus: string;
  readonly signed: "none" | "first" | "number";
}

const scales = new Map([
  ["k", 1e3],
  ["K", 1e3],
  ["M", 1e6],
  ["m", 1e6],
  ["bn", 1e9],
  ["B", 1e9],
  ["b", 1e9],
  ["T", 1e12],
]);

const separators = ",'’_ \u{a0}\u{202f}\u{2009}";
const number = new RegExp(
  String.raw`(?<whole>\d{1,3}(?:(?<group>[${separators}])\d{3})(?:\k<group>\d{3})*(?!\d)|\d+|(?=\.\d))(?:\.(?<fraction>\d+))?(?:e(?<exponent>[+-]?\d+))?`,
  "iu",
);
const signs = /[-−+]$/u;

/**
 * Reads the one number in `text`, or answers undefined for a text with none or several.
 *
 * `k`, `M`, `B`, `bn` and `T` right behind a number multiply it. A percent sign does not,
 * so `12%` holds 12.
 */
export function read(text: string): Quantity | undefined {
  const found = number.exec(text);

  if (found?.groups === undefined) {
    return undefined;
  }
  const { whole = "", group = "", fraction = "", exponent } = found.groups;
  let before = text.slice(0, found.index);
  const after = text.slice(found.index + found[0].length);

  // A letter or digit that touches the number makes it a name, a date or a version.
  if (/[\p{L}\d.:/]$/u.test(before) || /\d/.test(before + after)) {
    return undefined;
  }
  const suffix = /^\s?(?<letters>k|K|M|bn|B|T)(?!\p{L})/u.exec(after)?.groups?.[
    "letters"
  ];
  const scale = suffix === undefined ? 1 : (scales.get(suffix) ?? 1);
  let minus = "-";
  let signed: Quantity["signed"] = "none";
  let negative = false;
  const own = signs.exec(before);

  if (own !== null) {
    before = before.slice(0, -1);
    signed = "number";
  } else if (/^[-−+]\P{L}*$/u.test(before)) {
    before = before.slice(1);
    signed = "first";
  }
  if (signed !== "none") {
    const sign = own?.[0] ?? text[0] ?? "-";

    negative = sign !== "+";
    minus = negative ? sign : "-";
  } else if (before.length > 0) {
    // `$5` turns into `-$5`, as an accountant writes it.
    signed = "first";
  }
  const power = exponent === undefined ? null : Number(exponent);
  const magnitude =
    Number(
      `${whole.replaceAll(group || ",", "") || "0"}.${fraction || "0"}e${power ?? 0}`,
    ) * scale;

  return Number.isFinite(magnitude)
    ? {
        value: negative ? -magnitude : magnitude,
        unit: 10 ** ((power ?? 0) - fraction.length) * scale,
        before,
        after,
        group: group || (whole.length < 4 ? "," : ""),
        decimals: fraction.length,
        exponent: power,
        scale,
        minus,
        signed,
      }
    : undefined;
}

const grouped = (whole: string, group: string) =>
  group === "" ? whole : whole.replaceAll(/\B(?=(\d{3})+(?!\d))/g, group);

/** Writes `value` in the form of `like`, rounded as `like` is. */
export function write(like: Quantity, value: number): string {
  const size = Math.abs(value) / like.scale;
  const text =
    like.exponent === null
      ? size.toFixed(Math.min(like.decimals, 100))
      : size.toExponential(Math.min(like.decimals, 100));
  const [whole = "0", ...rest] = text.split(/(?=[.e])/);
  const shown = grouped(whole, like.group) + rest.join("");
  const sign = value < 0 && /[1-9]/.test(text) ? like.minus : "";

  return like.signed === "first"
    ? sign + like.before + shown + like.after
    : like.before + sign + shown + like.after;
}

/**
 * Reads what a person typed as a number, such as `1,000,000`, `$1m` or `12 %`, or answers
 * undefined.
 */
export function typed(text: string): number | undefined {
  const trimmed = text.trim();
  const { value } =
    read(trimmed.replace(/(?<=\d)\s?m$/u, "M").replace(/(?<=\d)\s?b$/u, "B")) ?? {};

  return value;
}
