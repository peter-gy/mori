/**
 * How a value reads, wherever a person or an agent meets it: in a table, in JSON, in
 * what `data_query` answers, and in an export. Every engine spells its values here, or in
 * its own language by the same rule, so one value never reads two ways.
 *
 * | Value                    | Text                                                       |
 * | ------------------------ | ---------------------------------------------------------- |
 * | number                   | every digit, as the shortest text that reads back          |
 * | integer, decimal         | every digit, with a decimal's scale                        |
 * | date                     | `2026-01-02`                                               |
 * | time of day              | `03:04:05.678`                                             |
 * | clock time, without zone | `2026-01-02 03:04:05.678`                                  |
 * | instant                  | `2026-01-02T03:04:05.678Z`, in UTC                         |
 * | bytes                    | `0x61ff`                                                   |
 * | missing                  | null, which a drawn table shows as {@link missing}         |
 * | text                     | itself, whole. {@link clip} cuts it in a drawn preview     |
 *
 * A fraction of a second holds the digits it needs and no trailing zeros. A clock time
 * has no `Z`, because nobody said which instant it was. The two forms are how SQL engines
 * and JSON spell them. Only labels that no one copies, such as a chart's, round a number.
 *
 * @module
 */
import { Predicate } from "effect";

/** How many units of a clock's count make a second, such as 1,000,000 for microseconds. */
export type Unit = 1 | 1000 | 1_000_000 | 1_000_000_000;

/** What a drawn table shows for a missing value. */
export const missing = "null";

/** How many characters of one value a drawn preview shows. */
const previewLength = 256;

/** A value's text in a drawn preview: whole, or its start and an ellipsis. */
export function clip(text: string): string {
  if (text.length <= previewLength) {
    return text;
  }
  const last = text.charAt(previewLength - 1);

  return text.slice(0, previewLength - (/[\uD800-\uDBFF]/.test(last) ? 1 : 0)) + "…";
}

/** Bytes in hexadecimal. */
export const bytes = (value: Uint8Array): string =>
  "0x" +
  (typeof value.toHex === "function"
    ? value.toHex()
    : Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join(""));

/** A number with every digit it needs to read back. */
export const number = (value: number): string =>
  Object.is(value, -0) ? "-0" : String(value);

/** The double that a single-precision number reads as, such as 0.1 for the nearest single. */
export function single(value: number): number {
  for (let digits = 1; digits < 9 && Number.isFinite(value); digits++) {
    const short = Number(value.toPrecision(digits));

    if (Math.fround(short) === value) {
      return short;
    }
  }
  return value;
}

const pad = (part: number, length = 2) =>
  String(Math.trunc(part)).padStart(length, "0");

/** The day of a date in UTC, where a year before 1 counts back as SQL engines write it. */
export function day(date: Date): string {
  const year = date.getUTCFullYear();
  const text = `${pad(year > 0 ? year : 1 - year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

  return year > 0 ? text : `${text} (BC)`;
}

const fraction = (rest: bigint, unit: Unit) =>
  rest === 0n
    ? ""
    : "." +
      String(rest)
        .padStart(String(unit).length - 1, "0")
        .replace(/0+$/, "");

/** The time of day `ticks` after midnight. */
export function time(ticks: bigint, unit: Unit): string {
  const scale = BigInt(unit);
  const seconds = Number(ticks / scale);

  return `${pad(seconds / 3600)}:${pad((seconds / 60) % 60)}:${pad(seconds % 60)}${fraction(ticks % scale, unit)}`;
}

/** What SQL engines count to for `infinity`. */
const endless = 2n ** 63n - 1n;

/**
 * The moment `ticks` after 1970 began: an instant in UTC when `isInstant`, and otherwise
 * a clock time whose zone nobody knows.
 */
export function moment(ticks: bigint, unit: Unit, isInstant: boolean): string {
  if (ticks === endless || ticks === -endless) {
    return ticks > 0n ? "infinity" : "-infinity";
  }
  const scale = BigInt(unit);
  const perDay = 86_400n * scale;
  const rest = ((ticks % perDay) + perDay) % perDay;
  const date = new Date(Number((ticks - rest) / perDay) * 86_400_000);

  return Number.isNaN(date.getTime())
    ? String(ticks)
    : `${day(date)}${isInstant ? "T" : " "}${time(rest, unit)}${isInstant ? "Z" : ""}`;
}

/** A JavaScript date, which is an instant. */
export const instant = (date: Date): string =>
  Number.isNaN(date.getTime())
    ? "Invalid Date"
    : moment(BigInt(date.getTime()), 1000, true);

/**
 * The text of a value that JSON has no form for: an instant, bytes, a number that is not
 * finite, or an integer beyond ±(2⁵³ − 1), which most readers would round. Undefined for
 * any other value.
 */
export function special(value: unknown): string | undefined {
  if (Predicate.isDate(value)) {
    return instant(value);
  }
  if (Predicate.isUint8Array(value)) {
    return bytes(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? undefined : number(value);
  }
  return typeof value === "bigint" && !Number.isSafeInteger(Number(value))
    ? String(value)
    : undefined;
}

/** The text of one value of an engine's column. */
export const scalar = (
  value: string | number | bigint | boolean | Date | Uint8Array,
): string =>
  special(value) ?? (typeof value === "number" ? number(value) : String(value));

/** The text of a value in a drawn preview, which spells only the bytes it shows. */
export const preview = (value: Parameters<typeof scalar>[0]): string =>
  clip(
    scalar(Predicate.isUint8Array(value) ? value.subarray(0, previewLength) : value),
  );
