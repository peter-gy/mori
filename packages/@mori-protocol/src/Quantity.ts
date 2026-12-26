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
  readonly signed: "none" | "first" | "number" | "parentheses";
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
 * `k`, `M`, `B`, `bn` and `T` right behind a number multiply it. After a space they are a
 * unit, as in `300 K` for kelvin, and a percent sign is one too, so `12%` holds 12. A number
 * in parentheses of its own, such as `(20.0)`, is a loss.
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
  const suffix = /^(?<letters>k|K|M|bn|B|T)(?!\p{L})/u.exec(after)?.groups?.["letters"];
  const scale = suffix === undefined ? 1 : (scales.get(suffix) ?? 1);
  let minus = "-";
  let signed: Quantity["signed"] = "none";
  let negative = false;
  const own = signs.exec(before);

  if (/^\P{L}*\(\P{L}*$/u.test(before) && /^[^\p{L}(]*\)\P{L}*$/u.test(after)) {
    return loss(text);
  }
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

/** Reads an amount that its own parentheses mark as a loss. */
function loss(text: string): Quantity | undefined {
  const inside = read(text.replace("(", "").replace(/\)(?=[^)]*$)/u, ""));

  return inside && { ...inside, value: -inside.value, signed: "parentheses" };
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
  const negative = value < 0 && /[1-9]/.test(text);
  const sign = negative ? like.minus : "";

  if (like.signed === "parentheses") {
    const amount = like.before + shown + like.after;

    return negative ? `(${amount})` : amount;
  }

  return like.signed === "first"
    ? sign + like.before + shown + like.after
    : like.before + sign + shown + like.after;
}

const typedSuffix = /^\s?(?<letters>\p{L}+)/u;

/** The letters of a unit or a multiple right after a number, or empty. */
const lettersOf = ({ after }: Quantity) =>
  typedSuffix.exec(after)?.groups?.["letters"] ?? "";

/** Whether two texts name the same unit. People write a million as `m` and as `M`. */
const same = (a: string, b: string) =>
  a === b || (a.toLowerCase() === "m" && b.toLowerCase() === "m");

/**
 * Reads what a person typed over `shown` as a number in the terms of its `value`, such as
 * `1,000,000`, `$1m` or `12 %`, or answers undefined.
 *
 * A bare number means what is on screen: `350` over `300 K` is 350 kelvin, and `2.5` over
 * `$1.2M` is 2.5 million. Letters that the shown number has too mean the same there. Any
 * other `k`, `m`, `bn`, `b` or `t` multiplies.
 */
export function typed(text: string, shown?: Quantity): number | undefined {
  // Its letters stand apart, so that none of them multiplies yet.
  const amount = read(text.trim().replace(/(?<=\d)(?=\p{L}(?!\d|[+-]\d))/u, " "));

  if (amount === undefined) {
    return undefined;
  }
  const letters = lettersOf(amount);
  const unit = shown === undefined ? "" : lettersOf(shown);

  if (shown !== undefined && (letters === "" || same(letters, unit))) {
    return amount.value * shown.scale;
  }

  return amount.value * (scales.get(letters) ?? scales.get(letters.toUpperCase()) ?? 1);
}
