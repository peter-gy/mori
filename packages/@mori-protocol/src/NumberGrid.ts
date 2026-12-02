/** Decimal stepping shared by numeric runtime bindings and their editors. @module */
import * as Decimal from "./Decimal.ts";

/** JSON numbers are decimal on the wire. Scale to a common exponent before stepping. */
function decimal(value: number) {
  const parsed = Decimal.parse(String(value));
  if (parsed === undefined) {
    throw new RangeError(`${value} is not a finite number`);
  }
  return { coefficient: parsed.coefficient, exponent: Number(parsed.exponent) };
}

function scaled(value: ReturnType<typeof decimal>, exponent: number) {
  return value.coefficient * 10n ** BigInt(value.exponent - exponent);
}

/** Whether a finite value is an integer number of positive steps from the origin. */
export function contains(value: number, origin: number, step: number) {
  const point = decimal(value);
  const start = decimal(origin);
  const increment = decimal(step);
  const exponent = Math.min(point.exponent, start.exponent, increment.exponent);
  return (
    (scaled(point, exponent) - scaled(start, exponent)) %
      scaled(increment, exponent) ===
    0n
  );
}

/** Move a finite, on-grid value by a whole number of steps, stopping at the last reachable value in bounds. */
export function advance(
  value: number,
  step: number,
  count: number,
  min?: number,
  max?: number,
) {
  const base = decimal(value);
  const increment = decimal(step);
  const lower = decimal(min ?? -Number.MAX_VALUE);
  const upper = decimal(max ?? Number.MAX_VALUE);
  const exponent = Math.min(
    base.exponent,
    increment.exponent,
    lower.exponent,
    upper.exponent,
  );
  const start = scaled(base, exponent);
  const unit = scaled(increment, exponent);
  const first = (scaled(lower, exponent) - start) / unit;
  const last = (scaled(upper, exponent) - start) / unit;
  const requested = BigInt(count);
  const offset = requested < first ? first : requested > last ? last : requested;
  const next = Number(String(start + unit * offset) + "e" + String(exponent));
  return min === undefined || contains(next, min, step) ? next : value;
}
