/**
 * Finds the input that gives a wanted result, by running a function many times.
 *
 * Results are often rounded, move in steps, or turn around, so {@link search} uses no
 * slopes. It walks away from the present input in both directions until the result passes
 * the target, and halves that stretch down to the nearest input that reaches it. When
 * nothing passes the target, it looks for the greatest or the least result there is.
 *
 * @example
 * ```ts
 * import * as Search from "@mori/core/Search";
 *
 * Search.search({
 *   evaluate: (monthly) => Math.round(monthly * 1004.515),
 *   range: { min: 0, max: 2000, step: 10, continuous: true },
 *   from: 1000,
 *   target: 1_000_000,
 *   within: 0.5,
 * }); // { kind: "found", input: 995.505, result: 1000000 }
 * ```
 *
 * @module
 */
import * as NumberGrid from "@mori/protocol/NumberGrid";
import { Data, Predicate } from "effect";

/** The inputs a search may choose. */
export interface Range {
  readonly min: number;
  readonly max: number;
  /** The distance between two inputs, or the pace of a continuous one. */
  readonly step: number;
  /** Whether an input between two steps will do. */
  readonly continuous: boolean;
}

export interface Question {
  /** The result for an input, or null when there is none. It may throw {@link Spent}. */
  readonly evaluate: (input: number) => number | null;
  readonly range: Range;
  /** The present input, which the answer stays as close to as it can. */
  readonly from: number;
  readonly target: number;
  /** How far from the target a result may lie and still count as the target. */
  readonly within: number;
}

/** An input with the result it gives. */
export interface Point {
  readonly input: number;
  readonly result: number;
}

export type Answer =
  /** The nearest input that gives the target. */
  | ({ readonly kind: "found" } & Point)
  /**
   * The result jumps over the target, or time ran out. This input comes closest among the
   * ones near the present input, also when one far away gives the target itself.
   */
  | ({ readonly kind: "closest" } & Point)
  /** The target lies beyond every result. This input gives the greatest or the least. */
  | ({ readonly kind: "most" | "least" } & Point)
  /** Every input gives the same result. */
  | { readonly kind: "unrelated" }
  /** The present input gives no result. */
  | { readonly kind: "none" };

/** Thrown by an evaluation that finds the time of the whole search used up. */
export class Spent extends Data.TaggedError("Spent") {}

/** What a stretch with the target between its ends gives, and where. */
interface Crossing {
  readonly answer: Answer;
  readonly place: number;
}

/** How many inputs a look at the whole range takes. */
const overview = 64;

/** Places on a range, which a search walks and halves. Grid places are whole numbers. */
interface Places {
  readonly first: number;
  readonly last: number;
  readonly here: number;
  readonly inputAt: (place: number) => number;
  /** The place halfway between two, or null when they are as good as neighbors. */
  readonly between: (a: number, b: number) => number | null;
  /** The place nearest to any position. */
  readonly near: (position: number) => number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

function placesOf({ min, max, step, continuous }: Range, from: number): Places {
  if (continuous) {
    return {
      first: min,
      last: max,
      here: clamp(from, min, max),
      inputAt: (place) => place,
      between: (a, b) => {
        const middle = a + (b - a) / 2;

        return middle === a || middle === b ? null : middle;
      },
      near: (position) => clamp(position, min, max),
    };
  }
  const last = NumberGrid.count(min, max, step);

  return {
    first: 0,
    last,
    here: clamp(Math.round((from - min) / step), 0, last),
    inputAt: (place) => NumberGrid.at(min, step, place),
    between: (a, b) => (Math.abs(a - b) < 2 ? null : Math.trunc((a + b) / 2)),
    near: (position) => clamp(Math.round(position), 0, last),
  };
}

/** Searches the range for the input whose result is the target. */
export function search({ evaluate, range, from, target, within }: Question): Answer {
  const places = placesOf(range, from);
  const { here, first, last } = places;
  /** Results lose their last digits on the way, so the target counts within those too. */
  const near = Math.max(within, Math.abs(target) * 1e-14);
  /** A stretch this short is not worth halving once its end gives the target. */
  const fine = range.continuous ? range.step / 1000 : 1;
  const known = new Map<number, number | null>();

  const at = (place: number) => {
    let result = known.get(place);

    if (result === undefined) {
      result = evaluate(places.inputAt(place));
      known.set(place, result);
    }

    return result;
  };
  const hits = (result: number | null) =>
    result !== null && Math.abs(result - target) <= near;
  const away = (place: number) => Math.abs(place - here);
  const pointAt = (place: number): Point => ({
    input: places.inputAt(place),
    result: at(place) ?? Number.NaN,
  });

  /** The place nearest to `a`, which lacks `holds`, that has it, as `b` does. */
  const edge = (
    a: number,
    b: number,
    holds: (result: number | null) => boolean,
    enough: (result: number | null) => boolean = () => true,
  ) => {
    let [without, having] = [a, b];

    for (;;) {
      const middle = places.between(without, having);

      if (
        middle === null ||
        (Math.abs(having - without) <= fine && enough(at(having)))
      ) {
        return { without, having };
      }
      if (holds(at(middle))) {
        having = middle;
      } else {
        without = middle;
      }
    }
  };

  /** The shortest decimal beside `place` that `fits`, or `place` itself. */
  const plain = (place: number, fits: (result: number | null) => boolean) => {
    if (range.continuous) {
      const start = Math.ceil(-Math.log10(range.step));

      for (let digits = start; digits < start + 14; digits++) {
        const unit = 10 ** Math.abs(digits);
        const candidate = [Math.round, Math.floor, Math.ceil]
          .map((round) =>
            digits < 0 ? round(place / unit) * unit : round(place * unit) / unit,
          )
          .find(
            (short) =>
              short >= first &&
              short <= last &&
              Math.abs(short - place) <= range.step / 100 &&
              fits(at(short)),
          );

        if (candidate !== undefined) {
          return candidate;
        }
      }
    }

    return place;
  };

  /** What the stretch from `a` to `b` gives, whose ends lie on both sides of the target. */
  const cross = (a: number, b: number): Crossing => {
    const below = (at(a) ?? 0) < target;
    const passes = (result: number | null) =>
      hits(result) || (result !== null && result < target !== below);
    const { without, having } = edge(a, b, passes, hits);

    if (hits(at(having))) {
      const place = plain(having, hits);

      return { answer: { kind: "found", ...pointAt(place) }, place };
    }
    const place = nearest([without, having]);

    return { answer: { kind: "closest", ...pointAt(place) }, place };
  };

  /** The place whose result is nearest to the target, and nearest to here among equals. */
  const nearest = (among: Iterable<number>) => {
    let best = here;
    let distance = Number.POSITIVE_INFINITY;

    for (const place of among) {
      const result = known.get(place) ?? null;
      const off =
        result === null ? Number.POSITIVE_INFINITY : Math.abs(result - target);

      if (off < distance || (off === distance && away(place) < away(best))) {
        best = place;
        distance = off;
      }
    }

    return best;
  };

  /** Places from here outward, twice as far each time, and then in even steps. */
  const outward = () => {
    const width = last - first;
    const some = new Set<number>();

    for (let distance = width / 1024; distance < width / 8; distance *= 2) {
      for (const side of [-1, 1]) {
        some.add(places.near(here + side * distance));
      }
    }
    for (let part = 0; part <= 16; part++) {
      some.add(places.near(first + (width * part) / 16));
    }
    some.delete(here);

    return [...some].sort((a, b) => away(a) - away(b));
  };

  /** The nearest crossing among `order`, which leads away from here. */
  const crossing = (order: ReadonlyArray<number>) => {
    const reached = { left: here, right: here };
    let found: Crossing | null = null;

    for (const place of order) {
      const side = place < here ? "left" : "right";

      if (found !== null && away(reached[side]) >= away(found.place)) {
        continue;
      }
      const result = at(place);

      if (result === null) {
        continue;
      }
      const before = at(reached[side]) ?? 0;

      if (hits(result) || result < target !== before < target) {
        const next = cross(reached[side], place);

        if (
          found === null ||
          (next.answer.kind === "found" && found.answer.kind !== "found") ||
          (next.answer.kind === found.answer.kind &&
            away(next.place) < away(found.place))
        ) {
          found = next;
        }
      }
      reached[side] = place;
      if (found?.answer.kind === "found" && away(place) > away(found.place)) {
        break;
      }
    }

    return found?.answer ?? null;
  };

  /** Closes in on the greatest or least result around the best place there is. */
  const extreme = (): Answer => {
    const most = (at(here) ?? 0) < target;
    const better = (a: number | null, b: number | null) =>
      b === null || (a !== null && (most ? a > b : a < b));

    for (let round = 0; round < 60; round++) {
      const best = nearest(known.keys());
      const sorted = [...known.keys()].sort((a, b) => a - b);
      const place = sorted.indexOf(best);
      const middles = [sorted[place - 1], sorted[place + 1]].flatMap((beside) => {
        const middle =
          beside === undefined || Math.abs(beside - best) <= fine
            ? null
            : places.between(best, beside);

        return middle === null ? [] : [middle];
      });

      if (middles.length === 0) {
        break;
      }
      const top = at(best);

      for (const middle of middles) {
        const result = at(middle);

        if (result !== null && (hits(result) || result < target !== most)) {
          return cross(best, middle).answer;
        }
      }
      if (middles.every((middle) => at(middle) === top)) {
        break;
      }
    }
    const best = nearest(known.keys());
    const top = at(best);
    const same = (result: number | null) => !better(top, result);
    const place = best === here ? here : edge(here, best, same).having;

    return { kind: most ? "most" : "least", ...pointAt(plain(place, same)) };
  };

  try {
    const now = at(here);

    if (now === null) {
      return { kind: "none" };
    }
    if (hits(now)) {
      return { kind: "found", ...pointAt(here) };
    }
    const crossed = crossing(outward());

    if (crossed !== null) {
      return crossed;
    }
    const all = Array.from({ length: overview + 1 }, (_, part) =>
      places.near(first + ((last - first) * part) / overview),
    );
    const later = crossing(
      [...new Set([...all, ...known.keys()])]
        .filter((place) => place !== here)
        .sort((a, b) => away(a) - away(b)),
    );

    if (later !== null) {
      return later;
    }

    return [...known.values()].every((result) => result === null || result === now)
      ? { kind: "unrelated" }
      : extreme();
  } catch (error) {
    if (!Predicate.isTagged(error, "Spent")) {
      throw error;
    }
    const best = pointAt(nearest(known.keys()));

    return Number.isNaN(best.result)
      ? { kind: "none" }
      : { kind: hits(best.result) ? "found" : "closest", ...best };
  }
}
