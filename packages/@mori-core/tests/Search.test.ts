/** The search finds the nearest input for a result, and says when there is none. */
import * as Vitest from "@effect/vitest";
import * as Results from "@mori/protocol/Results";
import * as Search from "../src/Search.ts";

const continuous = { min: 0, max: 2000, step: 10, continuous: true } as const;
const steps = { min: 0, max: 100, step: 1, continuous: false } as const;

const ask = (
  evaluate: (input: number) => number | null,
  range: Search.Range,
  from: number,
  target: number,
  within = 0,
) => {
  let runs = 0;
  const answer = Search.search({
    evaluate: (input) => {
      runs += 1;

      const result = evaluate(input);

      return result === null ? null : { result, within };
    },
    range,
    from,
    target,
  });

  return { answer, runs };
};

const savings = (monthly: number) => {
  let pot = 0;

  for (let month = 0; month < 360; month++) {
    pot = pot * 1.005 + monthly;
  }

  return Math.round(pot);
};

const wave = (x: number) => Number((100 * Math.sin(1.3 * x)).toFixed(2));
const peak = (x: number) => (x === 71 ? 9 : 4);
/** Flat around 50, and 10 from `left` below it and from `right` above it. */
const bowl = (left: number, right: number) => (x: number) =>
  x <= 50 - left || x >= 50 + right ? 10 : 0;
const hill = (x: number) => 1000 - (x - 50) ** 2;
const years = (monthly: number) => Math.ceil((1000 - monthly) / 100);

Vitest.it("finds the monthly amount for a million", () => {
  const { answer, runs } = ask(savings, continuous, 1000, 1_000_000);

  Vitest.expect(answer).toEqual({ kind: "found", input: 995.505, result: 1_000_000 });
  Vitest.expect(runs).toBeLessThan(60);
});

Vitest.it("keeps to the steps of an input", () => {
  const { answer } = ask(
    savings,
    { ...continuous, continuous: false },
    1000,
    1_000_000,
  );

  Vitest.expect(answer).toMatchObject({
    kind: "closest",
    shown: "proven",
    input: 1000,
  });
  Vitest.expect(ask((x) => x * x, steps, 3, 49).answer).toMatchObject({
    kind: "found",
    input: 7,
  });
});

Vitest.it("stays on the side of a curve that the input is on", () => {
  Vitest.expect(ask(hill, steps, 40, 0).answer).toMatchObject({ kind: "closest" });
  // The nearer of two inputs, 40 and 60, on either side.
  Vitest.expect(ask(hill, steps, 52, 900).answer).toMatchObject({ input: 60 });
  Vitest.expect(ask(hill, steps, 48, 900).answer).toMatchObject({ input: 40 });
  Vitest.expect(ask(hill, steps, 40, 900).answer).toMatchObject({ input: 40 });
  Vitest.expect(ask(hill, steps, 45, 900).answer).toMatchObject({ input: 40 });
  Vitest.expect(ask(hill, steps, 55, 900).answer).toMatchObject({ input: 60 });
  Vitest.expect(ask(hill, steps, 90, 5000).answer).toEqual({
    kind: "most",
    shown: "proven",
    input: 50,
    result: 1000,
  });
});

Vitest.it("finds the top of a curve between two samples", () => {
  const { answer } = ask((x) => -((x - 777.7) ** 2), continuous, 100, 5);

  Vitest.expect(answer.kind).toBe("most");
  Vitest.expect(answer).toHaveProperty("input", Vitest.expect.closeTo(777.7, 1));
});

Vitest.it("takes the nearest of the inputs that give a step", () => {
  Vitest.expect(ask(years, continuous, 100, 5).answer).toMatchObject({
    kind: "found",
    input: Vitest.expect.closeTo(500, 1),
  });
  Vitest.expect(ask(years, continuous, 900, 5).answer).toMatchObject({
    kind: "found",
    input: 590,
  });
});

Vitest.it("says how far the result goes", () => {
  Vitest.expect(ask((x) => x * 2, continuous, 1000, 9000).answer).toEqual({
    kind: "most",
    shown: "tried",
    input: 2000,
    result: 4000,
  });
  Vitest.expect(ask((x) => x * 2 + 5, continuous, 1000, 1).answer).toEqual({
    kind: "least",
    shown: "tried",
    input: 0,
    result: 5,
  });
});

Vitest.it("says when the input does nothing", () => {
  Vitest.expect(ask(() => 4, continuous, 1000, 5).answer).toEqual({
    kind: "unrelated",
    shown: "tried",
  });
  Vitest.expect(ask(() => null, continuous, 1000, 5).answer).toEqual({ kind: "none" });
});

Vitest.it("says so when time runs out", () => {
  let runs = 0;
  const answer = Search.search({
    evaluate: (x) => {
      if (++runs > 5) {
        throw new Search.Spent();
      }

      return { result: x < 1900 ? 0 : 9, within: 0 };
    },
    range: continuous,
    from: 1000,
    target: 9,
  });

  // Every result so far was the same, which says nothing about the others.
  Vitest.expect(answer).toMatchObject({ kind: "most", shown: "rushed", input: 1000 });
});

Vitest.it("agrees with trying every input", () => {
  const curves = [
    (x: number) => x,
    (x: number) => -3 * x + 20,
    (x: number) => Math.floor(x / 7),
    (x: number) => (x < 30 ? null : x),
    (x: number) => (x > 60 ? 100 : x),
  ];

  for (const curve of curves) {
    for (let from = 30; from <= 60; from += 7) {
      for (let target = -40; target <= 110; target += 5) {
        const all = Array.from({ length: 101 }, (_, x) => ({ x, y: curve(x) }));
        const least = Math.min(
          ...all.map(({ y }) => (y === null ? Infinity : Math.abs(y - target))),
        );
        const { answer } = ask(curve, steps, from, target);

        Vitest.expect(
          "result" in answer ? Math.abs(answer.result - target) : null,
          `${curve} from ${from} to ${target}`,
        ).toBe(least);
      }
    }
  }
});

Vitest.it("goes on where a result jumps over the target", () => {
  const pole = { min: 0, max: 10, step: 0.1, continuous: true };

  Vitest.expect(ask((x) => 1 / (x - 5), pole, 1, 2).answer).toMatchObject({
    kind: "found",
    result: Vitest.expect.closeTo(2, 9),
  });
  // A result with all its digits is only met by the number itself.
  Vitest.expect(ask((x) => 1 / (x - 5), pole, 1, 2).answer).toMatchObject({
    input: 5.5,
  });
  Vitest.expect(
    ask((x) => (x < 5 ? 0 : x < 7 ? 10 : 12 - x), pole, 1, 4).answer,
  ).toMatchObject({ kind: "found", input: 8 });
});

Vitest.it("tries every step of a grid before it says how far results go", () => {
  Vitest.expect(ask(wave, steps, 86, -13).answer).toMatchObject({ input: 75 });
  Vitest.expect(ask(wave, steps, 86, 120).answer).toMatchObject({
    kind: "most",
    shown: "proven",
    input: 93,
  });
  Vitest.expect(ask(peak, steps, 20, 9).answer).toMatchObject({
    kind: "found",
    input: 71,
  });
});

Vitest.it("takes the nearer of two inputs on either side of a flat place", () => {
  Vitest.expect(ask(bowl(16, 14), steps, 50, 10).answer).toMatchObject({ input: 64 });
  Vitest.expect(ask(bowl(14, 16), steps, 50, 10).answer).toMatchObject({ input: 36 });
});

/** Rounds to so many digits, as a text shows a result. */
const to = (digits: number) => (y: number) => Number(y.toFixed(digits));
/** The input that {@link ask} finds, or what it says instead. */
const input = (...question: Parameters<typeof ask>) => {
  const { answer } = ask(...question);

  return answer.kind === "found" ? answer.input : answer.kind;
};

Vitest.it("takes the value that a person would pick", () => {
  const kelvin = { min: 250, max: 400, step: 1, continuous: true };
  const hundred = { min: 0, max: 100, step: 1, continuous: true };

  Vitest.expect(input(to(1), kelvin, 300, 350, 1e-9)).toBe(350);
  Vitest.expect(input((x) => to(1)(2 * x), hundred, 20, 100, 1e-9)).toBe(50);
  Vitest.expect(input(to(1), hundred, 5, 20, 1e-9)).toBe(20);
  // Without rounding the nearest result is the target itself.
  Vitest.expect(input((x) => 3 * x, hundred, 20, 90, 1e-7)).toBe(30);
  Vitest.expect(input((x) => 3 * x, hundred, 20, 90, 0.5)).toBe(30);
  // On a grid 29, 30 and 31 give 11.6, 12 and 12.4. A hand takes the first.
  Vitest.expect(input((x) => 0.4 * x, steps, 20, 12.1, 0.6)).toBe(30);
  Vitest.expect(
    Search.search({
      evaluate: (x) => ({ result: 0.4 * x, within: 0.6 }),
      range: steps,
      from: 20,
      target: 12.1,
      rough: true,
    }),
  ).toMatchObject({ kind: "found", input: 29 });
  Vitest.expect(input((x) => x / 3, hundred, 20, 10.1, 1e-7)).toBeCloseTo(30.3, 9);
});

Vitest.it("ends beside zero, where numbers are finest", () => {
  const { answer, runs } = ask((x) => (x > 0 ? 9 : 0), continuous, 1000, 4);

  Vitest.expect(answer).toMatchObject({ kind: "closest", shown: "tried" });
  Vitest.expect(runs).toBeLessThan(500);
});

Vitest.it("claims nothing about a grid that is too large to try", () => {
  const range = { min: 0, max: 50_000, step: 1, continuous: false };
  const { answer, runs } = ask((x) => (x === 31_337 ? 9 : 4), range, 20, 9);

  Vitest.expect(answer).toEqual({ kind: "unrelated", shown: "tried" });
  Vitest.expect(runs).toBeLessThan(200);
});

/** Numbers from 0 to 1 that are the same for the same seed. */
const random = (seed: number) => {
  let state = seed;

  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    return (state >>> 8) / 2 ** 24;
  };
};

type Relation = (x: number) => number | null;

/** A relation with turns, steps, poles, gaps or a lone peak, and rounded now and then. */
const relation = (next: () => number, max: number) => {
  const [a, b, c] = [next() * 20 - 10, next() * max, 0.2 + next() * 3];
  const kinds: ReadonlyArray<Relation> = [
    (x) => a * x + b,
    (x) => a * (x - b) ** 2,
    (x) => 50 * Math.sin((c * x * 20) / max) + a * x,
    (x) => Math.floor((x * c * 5) / max) * a,
    (x) => 1 / (x - b),
    (x) => (x < b ? a : a + 5 + x),
    (x) => (Math.abs(x - b) < max / 8 ? null : a * x),
    (x) => (Math.round((x / max) * 40) === Math.round(c * 10) ? 99 : a),
    () => a,
  ];
  const curve = kinds[Math.floor(next() * kinds.length)] ?? (() => null);
  const digits = [null, 0, 1][Math.floor(next() * 3)] ?? null;
  const rounded: Relation = (x) => {
    const y = curve(x);

    return y === null || !Number.isFinite(y)
      ? null
      : digits === null
        ? y
        : Number(y.toFixed(digits));
  };

  return rounded;
};
/** Whether what {@link Results.say} says is so, given every result there is. */
const isTrue = (said: string, results: ReadonlyArray<number | null>, text: number) => {
  const all = results.flatMap((result) => result ?? []);

  return said.startsWith("The most")
    ? all.every((result) => result <= text)
    : said.startsWith("The least")
      ? all.every((result) => result >= text)
      : said.includes("does not change")
        ? results.every((result) => result === results[0])
        : null;
};

Vitest.it("says only what is so, over random relations", () => {
  const seen = new Map<string, number>();

  for (let seed = 1; seed <= 6000; seed++) {
    const next = random(seed);
    const continuous = next() < 0.4;
    const max = [10, 40, 100, 300][Math.floor(next() * 4)] ?? 10;
    const range = { min: 0, max, step: continuous ? max / 100 : 1, continuous };
    const curve = relation(next, max);
    const rough = next() < 0.3;
    const count = continuous ? 4000 : max;
    const results = Array.from({ length: count + 1 }, (_, at) =>
      curve((at * max) / count),
    );
    const from = Math.round(next() * max);
    const spread = results.flatMap((result) => result ?? []);
    const target =
      next() < 0.4
        ? (spread[Math.floor(next() * spread.length)] ?? 1)
        : (next() - 0.5) * 300;
    // As the C++ engine has it: a result is the target or it is not, but for the last
    // digits of floating-point numbers.
    const within = rough ? next() : Math.abs(target) * 1e-12;
    const budget =
      next() < 0.25 ? 1 + Math.floor(next() * 30) : Number.POSITIVE_INFINITY;
    let runs = 0;
    const answer = Search.search({
      evaluate: (x) => {
        if (++runs > budget) {
          throw new Search.Spent();
        }
        const result = curve(x);

        return result === null ? null : { result, within };
      },
      range,
      from,
      target,
      rough,
    });
    const about = `seed ${seed}: ${JSON.stringify({ range, from, target, within, budget, answer })}`;
    const off = (result: number | null) =>
      result === null ? Number.POSITIVE_INFINITY : Math.abs(result - target);
    const nearest = Math.min(...results.map(off));
    const reach = Math.max(within, Math.abs(target) * 1e-14);

    seen.set(
      answer.kind + ("shown" in answer ? ` ${answer.shown}` : ""),
      (seen.get(answer.kind + ("shown" in answer ? ` ${answer.shown}` : "")) ?? 0) + 1,
    );
    if (answer.kind === "none") {
      Vitest.expect(curve(from) === null || budget < 2, about).toBe(true);
      continue;
    }
    if (answer.kind !== "unrelated") {
      Vitest.expect(curve(answer.input), about).toBe(answer.result);
      Vitest.expect(answer.input >= 0 && answer.input <= max, about).toBe(true);
      Vitest.expect(continuous || Number.isInteger(answer.input), about).toBe(true);
      // The input never goes to a worse place than it is at.
      Vitest.expect(off(answer.result), about).toBeLessThanOrEqual(
        Math.max(off(curve(from)), reach),
      );
    }
    if (answer.kind === "found") {
      Vitest.expect(off(answer.result), about).toBeLessThanOrEqual(reach);
      if (answer.input !== from && budget === Number.POSITIVE_INFINITY) {
        const missed = (x: number) => {
          const far = off(curve(x));

          return far > reach
            ? Number.POSITIVE_INFINITY
            : rough || far <= Math.max(within / 1000, Math.abs(target) * 1e-14)
              ? 0
              : far;
        };
        const own = missed(answer.input);

        // No value beside it does better, and none with fewer decimals does as well.
        for (const x of [answer.input - 1, answer.input + 1]) {
          if (!continuous && x >= 0 && x <= max) {
            Vitest.expect(missed(x), about).toBeGreaterThanOrEqual(own);
          }
        }
        const decimals = String(answer.input).split(".")[1]?.length ?? 0;

        for (let fewer = max < 100 ? 1 : 0; continuous && fewer < decimals; fewer++) {
          const unit = 10 ** fewer;

          for (const round of [Math.floor, Math.ceil]) {
            const short = round(answer.input * unit) / unit;

            if (short >= 0 && short <= max) {
              Vitest.expect(missed(short), `${short} ${about}`).toBeGreaterThan(own);
            }
          }
        }
      }
      continue;
    }
    if (budget === Number.POSITIVE_INFINITY && !continuous) {
      Vitest.expect(answer.shown, about).toBe("proven");
      Vitest.expect(nearest, about).toBeGreaterThan(reach);
      if (answer.kind !== "unrelated") {
        Vitest.expect(off(answer.result), about).toBe(nearest);
      }
    }
    const text = "result" in answer ? answer.result : (curve(from) ?? 0);
    const said = Results.say(
      answer.kind === "unrelated" ? answer : { ...answer, text: String(text) },
      "X",
    );

    if (answer.shown === "proven") {
      Vitest.expect(
        isTrue(said, results, text) ?? nearest === off(text),
        `${said} ${about}`,
      ).toBe(true);
    } else {
      Vitest.expect(said, about).toMatch(/^(Found no|Time ran out)/);
    }
    Vitest.expect(said.startsWith("Time ran out"), about).toBe(
      answer.shown === "rushed",
    );
  }
  // Every kind of answer came up, so none of the checks above was idle.
  Vitest.expect([...seen.keys()].toSorted()).toEqual([
    "closest proven",
    "closest rushed",
    "closest tried",
    "found",
    "least proven",
    "least rushed",
    "least tried",
    "most proven",
    "most rushed",
    "most tried",
    "none",
    "unrelated proven",
    "unrelated tried",
  ]);
});
