/**
 * The real host and real clients under seeded faults, on one virtual clock.
 *
 * Each seed makes a list of steps: what people do, what the network, the disk, the
 * engine and the host's process do to them, and in which order everything lands. After
 * the last step the faults stop, and the world has to come to rest with every client
 * showing what the host holds and the files holding what was reported saved.
 *
 * ```sh
 * bunx vp test run --project pure packages/@mori-clients/tests/Simulation.test.ts
 * MORI_SIM_SEEDS=500 bunx vp test run ...          # seeds 1 to 500
 * MORI_SIM_SEEDS=500-900 bunx vp test run ...      # a slice of a long run
 * MORI_SIM_SEEDS=42-42 bunx vp test run ...        # one seed again
 * ```
 *
 * A failure names its seed, the shortest list of steps found that still fails, and what
 * happened.
 */
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { assert, beforeAll, describe, it } from "@effect/vitest";
import * as Files from "@mori/core/Files";
import { Arbitrary, Effect, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { vi } from "vite-plus/test";
import * as World from "./simulation/World.ts";

vi.mock("node:fs/promises", async () => (await import("./simulation/Disk.ts")).module);
vi.mock(
  "node:timers/promises",
  async () => (await import("./simulation/Disk.ts")).timers,
);

/** Each item as often as its weight says. */
const weighted = <A extends string>(weights: Readonly<Record<A, number>>) => {
  // SAFETY: the entries of a record have its keys.
  // @ts-expect-error `Object.entries` answers strings.
  const entries: ReadonlyArray<readonly [A, number]> = Object.entries<number>(weights);

  return entries.flatMap(([item, weight]) =>
    Array.from({ length: weight }, () => item),
  );
};
const actions = weighted<World.Action>({
  run: 8,
  edit: 8,
  save: 7,
  start: 4,
  create: 3,
  delete: 2,
  move: 2,
  cancel: 4,
  interrupt: 2,
  stop: 2,
  restart: 2,
  execute: 3,
  ask: 2,
  show: 1,
  reply: 5,
  commit: 2,
  type: 5,
  emit: 5,
  configure: 2,
  read: 2,
  look: 10,
  editFromRead: 3,
  again: 5,
  open: 3,
  close: 1,
  rename: 2,
  createNotebook: 3,
  deleteNotebook: 3,
});
const faults = weighted<World.Fault>({
  lose: 3,
  loseReply: 5,
  deaf: 3,
  giveUp: 6,
  cut: 5,
  cutWithin: 2,
  end: 2,
  stall: 1,
  twice: 3,
  gateway: 2,
  diskFull: 3,
  crashEngine: 2,
  resetEngine: 1,
  stopHost: 1,
  killHost: 1,
});
const kinds = weighted<World.Step["_tag"]>({
  Flow: 6,
  Act: 10,
  Deliver: 5,
  Wait: 3,
  Fault: 4,
  Outside: 2,
});
const waits = [10, 50, 500, 2000, 6000, 21_000, 46_000, 61_000, 301_000];
const outside = ["write", "write", "replace", "replace", "delete", "guide"] as const;

/** Numbers in [0, 1) that only the seed decides. */
const numbers = (seed: number) => {
  let state = seed;

  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const integer = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999_999 }));

/**
 * How many steps a world has at most. The generator also needs it as its `size`, which
 * otherwise keeps every world to ten steps.
 */
const longest = 90;

/** Two integers seed a step, because one falls near its bounds more often than not. */
const Seeds = Schema.Struct({
  setting: Schema.Tuple([integer, integer]),
  steps: Schema.Array(Schema.Tuple([integer, integer])).check(
    Schema.isMaxLength(longest),
  ),
});

/** Picks evenly, as two integers decide. */
const choices = ([a, b]: readonly [number, number]) => {
  const next = numbers(a * 1_000_003 + b);
  const index = (below: number) => Math.floor(next() * below);

  return {
    index,
    pick: <A>(items: ReadonlyArray<A>, otherwise: A): A =>
      items[index(items.length)] ?? otherwise,
  };
};

const stepOf = (seeds: readonly [number, number]): World.Step => {
  const { index, pick } = choices(seeds);

  switch (pick(kinds, "Flow")) {
    case "Act":
      return {
        _tag: "Act",
        client: index(3),
        action: pick(actions, "run"),
        a: index(12),
        b: index(36),
      };
    case "Deliver":
      return { _tag: "Deliver", pick: index(24) };
    case "Wait":
      return { _tag: "Wait", ms: pick(waits, 10) };
    case "Fault":
      return { _tag: "Fault", fault: pick(faults, "lose"), pick: index(24) };
    case "Outside":
      return {
        _tag: "Outside",
        how: pick(outside, "write"),
        pick: index(24),
        after: index(20),
      };
    case "Flow":
      return { _tag: "Flow", count: 1 + index(40) };
  }
};

/** Every list that lacks one run of `items`: a half first, then ever shorter ones. */
const shorter = <A>(items: ReadonlyArray<A>): Array<ReadonlyArray<A>> => {
  const lists: Array<ReadonlyArray<A>> = [];

  for (let size = items.length; size >= 1; size = Math.floor(size / 2)) {
    for (let from = 0; from < items.length; from += size) {
      lists.push([...items.slice(0, from), ...items.slice(from + size)]);
    }
  }
  return lists;
};

const scenario = Arbitrary.map(
  Arbitrary.schema(Seeds, {
    shrink: ({ setting, steps }) =>
      shorter(steps).map((fewer) => ({ setting, steps: fewer })),
  }),
  ({ setting, steps }) => {
    const { index, pick } = choices(setting);

    return {
      setting: {
        history: pick([1000, 1000, 3, 0], 1000),
        backlog: pick([1000, 1000, 40, 12], 1000),
        delay: pick([0, 5, 700], 0),
        started: index(4) > 0,
        terse: index(2) === 0,
      },
      steps: steps.map(stepOf),
    };
  },
);

const temporary = () =>
  NodeFs.realpathSync(NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "mori-sim-")));

/** Plays a scenario, and answers the world's trace. Fails with what did not hold. */
const play = (scene: {
  readonly setting: World.Setting;
  readonly steps: ReadonlyArray<World.Step>;
}) =>
  Effect.gen(function* () {
    const clock = yield* TestClock.make();

    return yield* Effect.tryPromise({
      try: async () => {
        const root = temporary();
        const next = numbers(scene.steps.length);
        const random = vi.spyOn(Math, "random").mockImplementation(next);
        const bytes = vi
          .spyOn(globalThis.crypto, "getRandomValues")
          .mockImplementation((array) => {
            if (Predicate.isUint8Array(array)) {
              array.forEach((_, index) => {
                array[index] = Math.floor(next() * 256);
              });
            }
            return array;
          });
        const world = new World.World(root, clock, scene.setting);

        try {
          await world.begin(3);
          for (const each of scene.steps) {
            await world.step(each);
          }
          await world.end();

          return world.trace;
        } finally {
          await world.abandon();
          random.mockRestore();
          bytes.mockRestore();
          NodeFs.rmSync(root, { recursive: true, force: true });
        }
      },
      catch: (error) => error,
    });
  }).pipe(Effect.scoped);

/** How long a failure is made shorter, in milliseconds. */
const shrinkFor = 60_000;

/** The seeds to play: `MORI_SIM_SEEDS` as a count or a range, or a few by default. */
const seeds = (() => {
  const [, first, last] =
    /^(\d+)(?:-(\d+))?$/.exec(process.env["MORI_SIM_SEEDS"] ?? "20") ?? [];
  const from = last === undefined ? 1 : Number(first);

  return Array.from({ length: Number(last ?? first) - from + 1 }, (_, n) => from + n);
})();

// The first save of a process loads the C library and probes the file system. It comes
// before the first world, so every world makes the same calls.
beforeAll(async () => {
  const root = temporary();
  try {
    const file = NodePath.join(root, "a.mock");
    NodeFs.writeFileSync(file, "before");
    await Files.replaceAt(file, "after", "before");
  } finally {
    NodeFs.rmSync(root, { recursive: true, force: true });
  }
});

/** How many failing seeds a run lists before it stops. */
const enough = 20;

describe("simulation", () => {
  it.live(
    "plays the same steps the same way",
    () =>
      Effect.gen(function* () {
        const scenes = yield* Arbitrary.sampleEffect(scenario, {
          count: 3,
          size: longest,
          seed: 7,
        });

        for (const scene of scenes) {
          assert.strictEqual(yield* play(scene), yield* play(scene));
        }
      }),
    60_000,
  );

  it.live(
    "keeps every promise whatever the network, the disk and the processes do",
    () =>
      Effect.gen(function* () {
        const failures: Array<string> = [];

        for (const seed of seeds) {
          let deadline = Number.POSITIVE_INFINITY;
          const result = yield* Arbitrary.checkEffect(
            scenario,
            (scene) =>
              performance.now() > deadline
                ? true
                : play(scene).pipe(
                    Effect.as(true),
                    Effect.tapError(() =>
                      Effect.sync(() => {
                        deadline = Math.min(deadline, performance.now() + shrinkFor);
                      }),
                    ),
                  ),
            // The first failure is made short, and the others are only listed.
            {
              runs: 1,
              size: longest,
              seed,
              maxShrinks: failures.length === 0 ? 10_000 : 0,
            },
          );

          if (result._tag !== "Falsified") {
            continue;
          }
          const { failure, shrunkInput } = result;
          const why = failure._tag === "PropertyError" ? String(failure.error) : "";

          failures.push(
            failures.length === 0
              ? [
                  `Seed ${seed} fails. Play it again with MORI_SIM_SEEDS=${seed}-${seed}.`,
                  JSON.stringify(shrunkInput.setting),
                  ...shrunkInput.steps.map((each) => JSON.stringify(each)),
                  "",
                  why,
                ].join("\n")
              : `Seed ${seed} fails too: ${why.split("\n\n")[0]}`,
          );

          if (failures.length === enough) {
            break;
          }
        }

        if (failures.length > 0) {
          return yield* Effect.die(new Error(failures.join("\n\n")));
        }
      }),
    120_000 + seeds.length * 5000,
  );
});
