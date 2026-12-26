/**
 * Finds the input that gives a wanted result, by running a function many times.
 *
 * Results are often rounded, move in steps, or turn around, so {@link search} uses no
 * proof from slopes. It walks away from the present input in both directions until the
 * result passes the target, and halves that stretch down to the nearest input that reaches
 * it. A result that jumps over the target there is no answer, so the walk goes on.
 *
 * Many inputs can show the same rounded result. Of the ones beside each other that do, the
 * answer is the one whose result is nearest to the target, and among equals the one a person
 * would write: with the fewest decimals, and then the nearest to the present input.
 *
 * An answer other than an input that gives the target says what the search has shown. Only
 * when it tried every input there is, as on a small grid, is it {@link Shown | proven} how
 * far the results go. {@link say} puts exactly that into words.
 *
 * @example
 * ```ts
 * import * as Search from "@mori/core/Search";
 *
 * Search.search({
 *   evaluate: (monthly) => ({ result: Math.round(monthly * 1004.515), within: 0.5 }),
 *   range: { min: 0, max: 2000, step: 10, continuous: true },
 *   from: 1000,
 *   target: 1_000_000,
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
  readonly evaluate: (input: number) => Reading | null;
  readonly range: Range;
  /** The present input, near which the search looks first. */
  readonly from: number;
  readonly target: number;
  /**
   * Whether every result within reach of the target is as good as the target, as for a hand
   * that points at a pixel. Otherwise the nearest one wins.
   */
  readonly rough?: boolean;
}

/** A result, and how far from the target it may lie and still count as the target. */
export interface Reading {
  readonly result: number;
  readonly within: number;
}

/** An input with the result it gives. */
export interface Point {
  readonly input: number;
  readonly result: number;
}

/**
 * What stands behind an answer without the target: `proven` when every input was tried,
 * `tried` when some were, and `rushed` when time ran out before the search was through.
 */
export type Shown = "proven" | "tried" | "rushed";

export type Answer =
  /** An input that gives the target. */
  | ({ readonly kind: "found" } & Point)
  /**
   * No input that was tried gives the target. This one comes nearest, and is the present one
   * when no other is better. The kind is `most` when every result lies below the target,
   * `least` when every one lies above it, and `closest` otherwise.
   */
  | ({ readonly kind: "closest" | "most" | "least"; readonly shown: Shown } & Point)
  /** Every input that was tried gives the same result. */
  | { readonly kind: "unrelated"; readonly shown: Shown }
  /** The present input gives no result. */
  | { readonly kind: "none" };

/**
 * An answer without the target in words for a person: what is known of `input`, whose
 * nearest result reads `text`.
 */
export function say(
  { kind, shown }: Pick<Exclude<Answer, { kind: "found" | "none" }>, "kind" | "shown">,
  input: string,
  text: string,
): string {
  if (shown === "rushed") {
    return `Time ran out. The closest so far is ${text}`;
  }
  const proven = shown === "proven";

  switch (kind) {
    case "most":
      return proven
        ? `The most ${input} can reach is ${text}`
        : `Found nothing above ${text}`;
    case "least":
      return proven
        ? `The least ${input} can reach is ${text}`
        : `Found nothing below ${text}`;
    case "closest":
      return proven
        ? `${text} is the closest ${input} can reach`
        : `Found nothing closer than ${text}`;
    case "unrelated":
      return proven
        ? `${input} does not change this result`
        : `Found no value of ${input} that changes this result`;
  }
}

/** Thrown by an evaluation that finds the time of the whole search used up. */
export class Spent extends Data.TaggedError("Spent") {}

/** How many inputs a look at the whole range takes. */
const overview = 64;
/** The most inputs that are tried one by one. Time ends most searches of so many. */
const each = 20_000;
/** How many peaks and valleys are looked at more closely. */
const summits = 8;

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
export function search({
  evaluate,
  range,
  from,
  target,
  rough = false,
}: Question): Answer {
  const places = placesOf(range, from);
  const { here, first, last } = places;
  /** Results lose their last digits on the way, so the target counts within those too. */
  const least = Math.abs(target) * 1e-14;
  /** A stretch this short is not worth halving once its end gives the target. */
  const fine = range.continuous ? range.step / 1000 : 1;
  /** A stretch this short is one place. Beside zero, halving would go on for long. */
  const dust = range.continuous ? range.step * 1e-13 : 1;
  /** From one place to the next, when places are tried one by one. */
  const pace = range.continuous ? range.step : 1;
  const known = new Map<number, Reading | null>();

  const read = (place: number) => {
    let reading = known.get(place);

    if (reading === undefined) {
      reading = evaluate(places.inputAt(place));
      known.set(place, reading);
    }

    return reading;
  };
  const at = (place: number) => read(place)?.result ?? null;
  const hits = (place: number) => {
    const reading = read(place);

    return (
      reading !== null &&
      Math.abs(reading.result - target) <= Math.max(reading.within, least)
    );
  };
  const away = (place: number) => Math.abs(place - here);
  const pointAt = (place: number): Point => ({
    input: places.inputAt(place),
    result: at(place) ?? Number.NaN,
  });

  /** The place nearest to `a`, which lacks `holds`, that has it, as `b` does. */
  const edge = (
    a: number,
    b: number,
    holds: (place: number) => boolean,
    enough: (place: number) => boolean = () => true,
  ) => {
    let [without, having] = [a, b];

    for (;;) {
      const middle = places.between(without, having);

      const width = Math.abs(having - without);

      if (middle === null || width <= dust || (width <= fine && enough(having))) {
        return { without, having };
      }
      if (holds(middle)) {
        having = middle;
      } else {
        without = middle;
      }
    }
  };

  /** Whether a place lies below the target, or null for one without a result. */
  const isBelow = (place: number) => {
    const result = at(place);

    return result === null ? null : result < target;
  };

  /** How far a result that counts as the target is from it, or infinite for any other. */
  const miss = (place: number) => {
    if (!hits(place)) {
      return Number.POSITIVE_INFINITY;
    }
    const off = Math.abs((at(place) ?? 0) - target);
    // A thousandth of what counts as the target is noise.
    const noise = Math.max((read(place)?.within ?? 0) / 1000, least);

    return rough || off <= noise ? 0 : off;
  };

  /** The decimal with the fewest digits beside `place` that misses the target by `most`. */
  const decimal = (place: number, most: number) => {
    const start = Math.ceil(-Math.log10(range.step));

    for (let digits = start; digits < start + 17; digits++) {
      const unit = 10 ** Math.abs(digits);
      const short = [Math.floor, Math.ceil]
        .flatMap((round) => {
          const near =
            digits < 0 ? round(place / unit) * unit : round(place * unit) / unit;

          return near >= first && near <= last && miss(near) <= most ? [near] : [];
        })
        .sort((a, b) => away(a) - away(b))[0];

      if (short !== undefined) {
        return short;
      }
    }

    return null;
  };
  /** The decimal with the fewest digits beside `place` that is as good. */
  const plain = (place: number) => decimal(place, miss(place)) ?? place;

  /** The best of the places on a grid that show the target, from `place` on. */
  const along = (place: number) => {
    const side = Math.sign(place - here);
    let best = place;

    for (
      let next = place + side;
      miss(best) > 0 && next >= first && next <= last && hits(next);
      next += side
    ) {
      if (miss(next) < miss(best)) {
        best = next;
      }
    }

    return best;
  };

  /**
   * The place that gives the target between `a` and `b`, whose ends lie on both sides of
   * it, or null when the result jumps over it. It is in the stretch nearest to `a`.
   */
  const cross = (a: number, b: number): number | null => {
    const below = isBelow(a);
    const { without, having } = edge(
      a,
      b,
      (place) => hits(place) || isBelow(place) === !below,
      hits,
    );

    if (!range.continuous) {
      return hits(having) ? along(having) : null;
    }
    if (!hits(having)) {
      // Only a round number may give a target that has to be met to the last digit.
      return decimal(having, Number.MAX_VALUE);
    }
    if (miss(having) === 0) {
      return plain(having);
    }
    // The target itself lies between two inputs on either side of it.
    const beyond = isBelow(having) === below ? b : having;
    const pair = edge(
      beyond === b ? having : without,
      beyond,
      (place) => isBelow(place) === !below,
      (place) => miss(place) === 0,
    );
    const best = [having, pair.without, pair.having].reduce((x, y) =>
      miss(y) < miss(x) ? y : x,
    );

    return plain(best);
  };

  /** The place whose result is nearest to the target, and nearest to here among equals. */
  const nearest = (among: Iterable<number>) => {
    let best = here;
    let distance = Number.POSITIVE_INFINITY;

    for (const place of among) {
      const result = known.get(place)?.result ?? null;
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

  /** The nearest place that gives the target along `order`, which leads away from here. */
  const walk = (order: ReadonlyArray<number>): number | null => {
    const reached = { left: here, right: here };
    let found: number | null = null;

    for (const place of order) {
      const side = place < here ? "left" : "right";

      if (found !== null && away(reached[side]) >= away(found)) {
        continue;
      }
      const result = at(place);

      if (result === null) {
        continue;
      }
      const before = at(reached[side]) ?? 0;

      if (hits(place) || result < target !== before < target) {
        const next = cross(reached[side], place);

        if (next !== null && (found === null || away(next) < away(found))) {
          found = next;
        }
      }
      reached[side] = place;
    }

    return found;
  };

  /**
   * Follows the slope at the present input for a few inputs, which finds the answer of an
   * even relation in a handful of runs. It only proposes, and {@link cross} decides.
   */
  const slide = (): number | null => {
    const aside = places.near(here + (here < last ? pace : -pace));
    let [a, b] = [here, aside];

    for (let step = 0; step < 6 && a !== b; step++) {
      const [from, to] = [at(a), at(b)];

      if (from === null || to === null || from === to) {
        return null;
      }
      if (hits(b) || to < target !== (at(here) ?? 0) < target) {
        return cross(here, b);
      }
      [a, b] = [b, places.near(b + ((target - to) * (b - a)) / (to - from))];
    }

    return null;
  };

  /** Looks closer at the peaks and valleys that come nearest to the target. */
  const climb = (): number | null => {
    const sorted = [...known.keys()].sort((a, b) => a - b);
    const off = (place: number | undefined) => {
      const result = place === undefined ? undefined : known.get(place)?.result;

      return result === undefined
        ? Number.POSITIVE_INFINITY
        : Math.abs(result - target);
    };
    const tops = sorted
      .filter(
        (place, index) =>
          off(place) < Number.POSITIVE_INFINITY &&
          off(place) <= off(sorted[index - 1]) &&
          off(place) <= off(sorted[index + 1]),
      )
      .sort((a, b) => off(a) - off(b))
      .slice(0, summits);

    for (let top of tops) {
      const index = sorted.indexOf(top);
      let [left, right] = [sorted[index - 1] ?? top, sorted[index + 1] ?? top];

      while (right - left > fine) {
        const start = top;

        for (const beside of [left, right]) {
          const middle = places.between(top, beside);

          if (middle === null) {
            continue;
          }
          const result = at(middle);

          if (
            hits(middle) ||
            (result !== null && result < target !== (at(top) ?? 0) < target)
          ) {
            const found = cross(top, middle);

            if (found !== null) {
              return found;
            }
          }
          if (off(middle) < off(top)) {
            [left, right] = middle < top ? [left, top] : [top, right];
            top = middle;
            break;
          }
          if (beside === left) {
            left = middle;
          } else {
            right = middle;
          }
        }
        if (start === top && off(left) === off(top) && off(right) === off(top)) {
          break;
        }
      }
    }

    return null;
  };

  /** What the inputs that were tried say, when none of them gives the target. */
  const best = (shown: Shown): Answer => {
    const now = at(here);
    const results = [...known.values()].flatMap((reading) => reading?.result ?? []);

    // An input without a result is a change too.
    if (
      shown !== "rushed" &&
      results.length === known.size &&
      results.every((result) => result === now)
    ) {
      return { kind: "unrelated", shown };
    }

    return {
      kind: results.every((result) => result < target)
        ? "most"
        : results.every((result) => result > target)
          ? "least"
          : "closest",
      shown,
      ...pointAt(nearest(known.keys())),
    };
  };

  const awayFrom = (order: Iterable<number>) =>
    [...new Set(order)]
      .filter((place) => place !== here)
      .sort((a, b) => away(a) - away(b));
  const whole = Array.from({ length: overview + 1 }, (_, part) =>
    places.near(first + ((last - first) * part) / overview),
  );
  /** Every place of a grid, or the steps of a range that has more. */
  const steps = function* () {
    if ((last - first) / pace <= each) {
      for (let place = first; place < last; place += pace) {
        yield places.near(place);
      }
      yield last;
    }
  };

  try {
    if (at(here) === null) {
      return { kind: "none" };
    }
    if (hits(here)) {
      return { kind: "found", ...pointAt(here) };
    }
    const found =
      slide() ??
      walk(outward()) ??
      walk(awayFrom([...whole, ...known.keys()])) ??
      walk(awayFrom([...steps(), ...known.keys()])) ??
      (range.continuous ? climb() : null);

    if (found !== null) {
      return { kind: "found", ...pointAt(found) };
    }

    return best(!range.continuous && known.size > last ? "proven" : "tried");
  } catch (error) {
    if (!Predicate.isTagged(error, "Spent")) {
      throw error;
    }
    const near = nearest(known.keys());

    if ((known.get(near) ?? null) === null) {
      return { kind: "none" };
    }

    return hits(near) ? { kind: "found", ...pointAt(near) } : best("rushed");
  }
}
