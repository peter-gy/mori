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

/** The number nearest to a whole count of steps from the origin. */
function pointAt(origin: number, step: number, count: bigint) {
  const start = decimal(origin);
  const increment = decimal(step);
  const exponent = Math.min(start.exponent, increment.exponent);
  const exact = scaled(start, exponent) + scaled(increment, exponent) * count;
  return Number(String(exact) + "e" + String(exponent));
}

/** The whole steps from the origin that end closest below or at a value. */
function stepsTo(value: number, origin: number, step: number) {
  const point = decimal(value);
  const start = decimal(origin);
  const increment = decimal(step);
  const exponent = Math.min(point.exponent, start.exponent, increment.exponent);
  const distance = scaled(point, exponent) - scaled(start, exponent);
  const unit = scaled(increment, exponent);
  const steps = distance / unit;
  return distance < 0n && distance % unit !== 0n ? steps - 1n : steps;
}

/** The steps from the origin to a value on the grid, or undefined for one off it. */
function stepsOf(value: number, origin: number, step: number) {
  const below = stepsTo(value, origin, step);
  return [below, below + 1n].find((count) => pointAt(origin, step, count) === value);
}

/** The value a whole number of positive steps above the origin. */
export const at = (origin: number, step: number, count: number) =>
  pointAt(origin, step, BigInt(count));

/** How many whole steps fit between two finite bounds. */
export function count(min: number, max: number, step: number) {
  const below = stepsTo(max, min, step);

  // The point just past a bound can round to the bound itself.
  return Number(pointAt(min, step, below + 1n) <= max ? below + 1n : below);
}

/**
 * Whether a finite value is an integer number of positive steps from the origin.
 *
 * A grid such as `1 / 3` apart has points that no JSON number holds, so a point counts
 * as the number nearest to it.
 */
export function contains(value: number, origin: number, step: number) {
  return stepsOf(value, origin, step) !== undefined;
}

/**
 * Move a finite value by a whole number of positive steps, stopping at the last reachable
 * value in bounds. With `min`, the grid starts there, and a value off it goes to the next
 * place on it first.
 */
export function advance(
  value: number,
  step: number,
  count: number,
  min?: number,
  max?: number,
) {
  const origin = min ?? value;
  // Off the grid, the way up starts at the place below.
  const at =
    stepsOf(value, origin, step) ??
    stepsTo(value, origin, step) + (count < 0 ? 1n : 0n);
  // Without `min`, the count is of steps from the value, and the least number ends it.
  const first = min === undefined ? stepsTo(-Number.MAX_VALUE, origin, step) + 1n : 0n;
  const below = stepsTo(max ?? Number.MAX_VALUE, origin, step);
  // The point just past a bound can round to the bound itself.
  const last =
    pointAt(origin, step, below + 1n) <= (max ?? Number.MAX_VALUE) ? below + 1n : below;
  const requested = at + BigInt(count);
  return pointAt(
    origin,
    step,
    requested < first ? first : requested > last ? last : requested,
  );
}
