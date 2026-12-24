/**
 * How a link follows a source that moves while it reads: the names of one link come from
 * one state of the source, their readers run once for it, and a link that ends while it
 * resolves lets go of its source.
 */
import { Clock, Duration, Effect } from "effect";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { until } from "@mori/core/testing/Served";
import { Sources } from "../src/Sources.ts";
import { linked } from "./linked.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 200);
  });

const pair = {
  growth: "const growth = 2;",
  ceiling:
    "const ceiling = await new Promise((resolve) => setTimeout(() => resolve(growth * 10), 300));",
};
const names = "rate = growth\nlimit = ceiling";

/** Runs `before` ahead of the `nth` read of the source's `name`. */
const beforeReading = (name: string, before: () => Promise<void>, nth = 1) => {
  const send = globalThis.fetch.bind(globalThis);
  let reads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { url } = new Request(input, init);
    if (url.includes("/value") && url.includes(`name=${name}`) && ++reads === nth) {
      await before();
    }
    return send(input, init);
  });
};

it("samples every name again when the source reruns between two of them", async () => {
  const link = await linked({ names, source: pair });
  await link.source.run("growth");
  beforeReading("ceiling", async () => {
    await link.source.replace("growth", "const growth = 3;");
    await link.source.run("growth");
  });

  expect((await link.runLink())._tag).toBe("Success");
  const samples = Object.values(link.state()?.names ?? {}).map(
    (name) => name.samples.at(-1)?.source_revision.execution_id,
  );
  const { variables } = await link.source.state();
  expect(samples).toEqual(
    ["growth", "ceiling"].map(
      (name) => variables.find((variable) => variable.name === name)?.execution_id,
    ),
  );
}, 30_000);

it("runs the readers of two names once when one source run moves both", async () => {
  const link = await linked({ names, source: pair, readers: ["reader"] });
  link.admit(true);
  await link.source.run("growth");
  expect((await link.runLink())._tag).toBe("Success");

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length > 0);
  link.complete(link.requests[0]?.run ?? null);
  await settle();

  expect(link.requests.map((request) => request.cells)).toEqual([["reader"]]);
}, 30_000);

it("never holds one name of a source cell beside an older one of the same cell", async () => {
  const link = await linked({
    names: "rate = growth\nlow = low\nhigh = high",
    source: {
      growth: "const growth = 2;",
      low: "const low = 1;",
      bounds: "const high = 10;",
    },
    readers: ["reader"],
  });
  link.admit(true);
  await link.source.run("growth", "low", "bounds");
  // While the link reads the first of two names that moved, the source moves the second
  // of them and the third with it.
  beforeReading(
    "growth",
    async () => {
      await link.source.replace("low", "const low = 2;");
      await link.source.replace("bounds", "const high = 20;");
      await link.source.run("low", "bounds");
    },
    2,
  );
  expect((await link.runLink())._tag).toBe("Success");

  await link.source.replace("growth", "const growth = 3;");
  await link.source.replace("low", "const low = 1.5;");
  await link.source.run("growth", "low");
  await until(async () => link.requests.length > 0);

  // The readers of the first request would read what the link holds as it asks.
  const { variables } = await link.source.state();
  expect(link.requests[0]?.held).toEqual(
    Object.fromEntries(
      ["growth", "low", "high"].map((name) => [
        name,
        variables.find((variable) => variable.name === name)?.execution_id,
      ]),
    ),
  );
}, 30_000);

it("holds back a name of a source run while the read of another fails", async () => {
  const link = await linked({ names, source: pair, readers: ["reader"] });
  link.admit(true);
  await link.source.run("growth");
  let refusals = 0;
  const send = globalThis.fetch.bind(globalThis);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (refusals > 0 && new Request(input, init).url.includes("name=growth")) {
      refusals -= 1;
      return new Response(null, { status: 503 });
    }
    return send(input, init);
  });
  await link.runLink();
  refusals = 1;

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length > 0, 10_000);

  const { variables } = await link.source.state();
  expect(link.requests[0]?.held).toEqual(
    Object.fromEntries(
      variables.map((variable) => [variable.name, variable.execution_id]),
    ),
  );
}, 30_000);

it("closes a source it resolved after another run of its cell replaced it", async () => {
  const opened: Array<{ closed: boolean }> = [];
  let hold: Promise<void> | undefined;
  class Counted extends Sources {
    override async resolve(...args: Parameters<Sources["resolve"]>) {
      const waiting = hold;
      const resolution = await super.resolve(...args);
      if (resolution.status !== "resolved") {
        return resolution;
      }
      const entry = { closed: false };
      opened.push(entry);
      await waiting;
      const { binding } = resolution;
      return {
        ...resolution,
        binding: {
          ...binding,
          // The source stops admitting the first binding, so the link resolves again.
          admitted: () => opened.indexOf(entry) > 0 && binding.admitted(),
          close: () => {
            entry.closed = true;
            binding.close();
          },
        },
      };
    }
  }
  const link = await linked({ catalog: (...args) => new Counted(...args) });
  const released = Promise.withResolvers<void>();
  hold = released.promise;
  await link.source.run("growth");
  const first = link.runLink();
  await until(async () => opened.length === 1);
  hold = Promise.resolve();
  released.resolve();
  const second = Promise.withResolvers<void>();
  hold = second.promise;
  await first;
  await until(async () => opened.length === 2);
  hold = undefined;
  await link.runLink();
  second.resolve();
  await until(async () => opened.length === 3);
  await settle();

  expect(opened.map(({ closed }) => closed)).toEqual([true, true, false]);
}, 30_000);

/** A clock on which every wait takes a fiftieth of its time. */
const hurried = (): Clock.Clock => {
  const clock = Effect.runSync(Clock.Clock);

  return {
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => clock.sleep(Duration.divideUnsafe(duration, 50)),
  };
};

it("keeps reading a new value until its quiet source answers", async () => {
  const link = await linked({ readers: ["reader"], clock: hurried() });
  link.admit(true);
  await link.source.run("growth");
  const send = globalThis.fetch.bind(globalThis);
  let refusals = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (refusals > 0 && new Request(input, init).url.includes("/value")) {
      refusals -= 1;
      return new Response(null, { status: 500 });
    }
    return send(input, init);
  });
  await link.runLink();
  refusals = 9;

  // The source binds the value once and then stays quiet.
  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.state()?.message !== null);
  expect(link.state()).toMatchObject({
    message: "Source read returned HTTP 500",
    names: { rate: { state: "disconnected" } },
  });

  await until(async () => link.requests.length === 1, 20_000);
  expect(refusals).toBe(0);
  expect(link.state()).toMatchObject({
    message: null,
    names: { rate: { state: "held" } },
  });
}, 30_000);

it("asks again for its readers after a request broke while its source is quiet", async () => {
  const link = await linked({ readers: ["reader"], clock: hurried() });
  link.admit(true);
  await link.source.run("growth");
  await link.runLink();

  link.breakNext();
  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");

  await until(async () => link.requests.length === 1, 10_000);
}, 30_000);
