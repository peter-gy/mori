/** The search finds the nearest input for a result, and says when there is none. */
import * as Vitest from "@effect/vitest";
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

  Vitest.expect(answer).toMatchObject({ kind: "closest", input: 1000 });
  Vitest.expect(ask((x) => x * x, steps, 3, 49).answer).toMatchObject({
    kind: "found",
    input: 7,
  });
});

Vitest.it("stays on the side of a curve that the input is on", () => {
  Vitest.expect(ask(hill, steps, 40, 0).answer).toMatchObject({ kind: "closest" });
  Vitest.expect(ask(hill, steps, 40, 900).answer).toMatchObject({ input: 40 });
  Vitest.expect(ask(hill, steps, 45, 900).answer).toMatchObject({ input: 40 });
  Vitest.expect(ask(hill, steps, 55, 900).answer).toMatchObject({ input: 60 });
  Vitest.expect(ask(hill, steps, 90, 5000).answer).toEqual({
    kind: "most",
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
    input: 599.9,
  });
});

Vitest.it("says how far the result goes", () => {
  Vitest.expect(ask((x) => x * 2, continuous, 1000, 9000).answer).toEqual({
    kind: "most",
    input: 2000,
    result: 4000,
  });
  Vitest.expect(ask((x) => x * 2 + 5, continuous, 1000, 1).answer).toEqual({
    kind: "least",
    input: 0,
    result: 5,
  });
});

Vitest.it("says when the input does nothing", () => {
  Vitest.expect(ask(() => 4, continuous, 1000, 5).answer).toEqual({
    kind: "unrelated",
  });
  Vitest.expect(ask(() => null, continuous, 1000, 5).answer).toEqual({ kind: "none" });
});

Vitest.it("answers the best it has when time runs out", () => {
  let runs = 0;
  const { answer } = ask(
    (x) => {
      if (++runs > 5) {
        throw new Search.Spent();
      }

      return x;
    },
    continuous,
    1000,
    1500,
  );

  Vitest.expect(answer.kind).toBe("closest");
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
