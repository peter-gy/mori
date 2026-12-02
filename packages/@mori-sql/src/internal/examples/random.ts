/** A seeded generator, so every example database has the same rows on every machine. @module */

/** Draws from common distributions with a mulberry32 stream. */
export class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  /** A uniform number in `[0, 1)`. */
  next(): number {
    this.#state = (this.#state + 0x6d_2b_79_f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  /** A uniform number in `[low, high)`. */
  uniform(low: number, high: number): number {
    return low + (high - low) * this.next();
  }

  /** A uniform integer in `[low, high]`. */
  int(low: number, high: number): number {
    return low + Math.floor(this.next() * (high - low + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<A>(items: ReadonlyArray<A>): A {
    return items[Math.floor(this.next() * items.length)];
  }

  /** An item drawn with probability proportional to its weight. */
  weighted<A>(items: ReadonlyArray<readonly [A, number]>): A {
    const total = items.reduce((sum, [, weight]) => sum + weight, 0);
    let draw = this.next() * total;
    // Rounding can leave a sliver of the draw past the last weight, which then wins.
    let [picked] = items[0];

    for (const [item, weight] of items) {
      picked = item;
      draw -= weight;
      if (draw < 0) {
        break;
      }
    }

    return picked;
  }

  /** Draws like {@link weighted} from a fixed list, in logarithmic time per draw. */
  sampler<A>(items: ReadonlyArray<readonly [A, number]>): () => A {
    const totals: Array<number> = [];
    let total = 0;

    for (const [, weight] of items) {
      total += weight;
      totals.push(total);
    }

    return () => {
      const draw = this.next() * total;
      let low = 0;
      let high = totals.length - 1;

      while (low < high) {
        const middle = (low + high) >> 1;
        if (totals[middle] > draw) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }

      return items[low][0];
    };
  }

  /** A standard normal draw by the Box-Muller transform. */
  normal(mean = 0, deviation = 1): number {
    const u = 1 - this.next();
    const v = this.next();

    return mean + deviation * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** A log-normal draw whose median is `median`. */
  lognormal(median: number, spread: number): number {
    return median * Math.exp(this.normal(0, spread));
  }

  exponential(mean: number): number {
    return -mean * Math.log(1 - this.next());
  }

  /** A Poisson count, by inversion for small means and a normal approximation above. */
  poisson(mean: number): number {
    if (mean > 30) {
      return Math.max(0, Math.round(this.normal(mean, Math.sqrt(mean))));
    }

    const limit = Math.exp(-mean);
    let count = 0;
    let product = this.next();

    while (product > limit) {
      count++;
      product *= this.next();
    }

    return count;
  }
}

/** Rounds to `digits` decimal places. */
export const round = (value: number, digits = 2) => {
  const scale = 10 ** digits;

  return Math.round(value * scale) / scale;
};
