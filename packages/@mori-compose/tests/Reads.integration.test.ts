/**
 * A cell that starts to read another engine's value gets the value that is there. The
 * cell that made it stays as it ran.
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { Context, Effect, Fiber, Logger } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { data, document, follow, latest, open, until } from "./host.ts";
import type { OpenOptions } from "./host.ts";

/** A marimo checkout, without which the cases with Python do not run. */
const checkout = process.env["MARIMO_CHECKOUT"];

/** A producer whose value differs each time it runs, and a reader in another engine. */
interface Pair {
  readonly producer: string;
  readonly reader: string;
}

const pairs = {
  "JavaScript to Lua": {
    producer: "%%js\nconst k = Math.random();",
    reader: "%%lua\nlocal seen = k",
  },
  "Lua to JavaScript": {
    producer: "%%lua\nlocal k = math.random()",
    reader: "%%js\nconst seen = k;",
  },
  "SQL to JavaScript": {
    producer: '%%sql\nk = mo.sql(f"""SELECT random() AS v""")',
    reader: "%%js\nconst seen = k[0].v;",
  },
} satisfies Readonly<Record<string, Pair>>;

/** A Python value whose items never end once `arm` ran, with a cell beside its reader. */
const endless = {
  // marimo looks at the items for its preview, so they are endless only once armed.
  box: "box = []",
  a: "import time as _time\nclass _Slow(dict):\n    def items(self):\n        while box:\n            _time.sleep(0.01)\n        return super().items()\nk = _Slow(a=1)",
  arm: "box.append(1)",
  b: "%%js\nconst seen = k.a;",
  after: "after = 5",
};

/** Opens a document of `cells` and follows it. */
const setup = async (
  cells: Readonly<Record<string, string>>,
  options: OpenOptions = { engines: [Engines.sql, Engines.js, Engines.lua] },
) => {
  const s = await open({ "a.mori": document(cells) }, options);
  const notebook = await s.notebook("a.mori");
  const stream = follow(notebook.client);

  await until(() => stream.state.ready);
  await notebook.start();

  return {
    s,
    notebook,
    stream,
    /** Runs cells and waits until the stream shows how each ended. */
    run: async (...ids: Array<string>) => {
      const run = await notebook.run(...ids);

      await until(() => stream.state.runs.get(run.id)?.state.status === "completed");

      return run;
    },
    add: async (id: string, code: string) => {
      data(
        await notebook.client.edit([
          { kind: "create_cell", cell: { id, name: id, code } },
        ]),
      );
      await until(() => stream.state.analysis?.cells[id]?.parents?.length === 1);
    },
    close: async () => {
      stream.close();
      await s.close();
    },
  };
};

const preview = (state: Parameters<typeof latest>[0], cell: string) =>
  latest(state, cell).variables[0]?.preview;

/** Adds two readers to a producer that ran, one after the other, and looks at all three. */
const grows = async ({ producer, reader }: Pair, options?: OpenOptions) => {
  const { stream, run, add, close } = await setup({ a: producer }, options);

  try {
    await run("a");
    const made = latest(stream.state, "a").execution?.id;

    await add("b", reader);
    expect((await run("b")).state).toMatchObject({ outcome: { kind: "succeeded" } });
    await add("c", reader.replace("seen", "again"));
    await run("c");

    expect(latest(stream.state, "a").execution?.id).toBe(made);
    expect(latest(stream.state, "b").dependsOn).toMatchObject({
      k: { execution_id: made, update: 0 },
    });
    // Every reader of a revision gets the same value, also of a view that evaluates
    // again on each read.
    expect(preview(stream.state, "c")).toBe(preview(stream.state, "b"));
    if (!producer.startsWith("%%sql")) {
      expect(Number(preview(stream.state, "b"))).toBe(
        Number(preview(stream.state, "a")),
      );
    }
  } finally {
    await close();
  }
};

it.each(Object.entries(pairs))(
  "reads the value that is there for a newly added reader, %s",
  async (_, pair) => grows(pair),
  60_000,
);

describe.skipIf(checkout === undefined)("with a Python engine", () => {
  it.each([
    ["from Python", "import random\nk = random.random()", "%%js\nconst seen = k;"],
    ["to Python", "%%js\nconst k = Math.random();", "seen = k"],
  ])(
    "reads the value that is there for a newly added reader, %s",
    async (_, producer, reader) =>
      grows(
        { producer, reader },
        {
          engines: [Engines.js, Engines.python],
          python: { checkout: checkout ?? "" },
        },
      ),
    120_000,
  );
});

it("leaves a producer's side effect at one when a reader is added", async () => {
  const { stream, run, add, close } = await setup({
    a: "%%js\nglobalThis.effects = (globalThis.effects ?? 0) + 1;\nconst k = 1;",
    effects: "%%js\nconst effects = globalThis.effects;",
  });

  try {
    await run("a");
    await add("b", "%%lua\nlocal seen = k + 1");
    await run("b");
    await run("effects");

    expect(preview(stream.state, "b")).toBe("2");
    expect(preview(stream.state, "effects")).toBe("1");
  } finally {
    await close();
  }
}, 60_000);

it("gives the first reader what a cell of the producer's engine would see, and the next one the same", async () => {
  const { stream, run, add, close } = await setup({
    a: "%%js\nconst k = [1];",
    grow: "%%js\nk.push(1);",
  });

  try {
    // Running a cell runs the cells that read from it, so the list has two numbers now.
    await run("a");
    const made = latest(stream.state, "a").execution?.id;

    await add("b", "%%lua\nlocal seen = #k");
    await run("b");
    expect(preview(stream.state, "b")).toBe("2");

    // JavaScript gives a value that is changed in place no new revision.
    await run("grow");
    await add("c", "%%lua\nlocal again = #k");
    await run("c");
    expect(preview(stream.state, "c")).toBe("2");
    expect(latest(stream.state, "a").execution?.id).toBe(made);
  } finally {
    await close();
  }
}, 60_000);

it.each([
  ["a function", "() => 1", "is function, which JSON cannot hold"],
  ["a number beyond 2^53", "2n ** 60n", "is an integer beyond"],
])(
  "fails the reader of %s with the reason, and leaves the producer alone",
  async (_, value, reason) => {
    const { stream, run, close } = await setup({
      a: `%%js\nconst k = ${value};`,
      b: "%%lua\nlocal seen = k",
    });

    try {
      await run("a");
      const made = latest(stream.state, "a").execution?.id;

      for (const cell of ["b", "b"]) {
        await run(cell);
        expect(latest(stream.state, cell).execution?.state).toMatchObject({
          started_at: expect.any(String),
          depends_on: { k: { execution_id: made, update: 0 } },
          outcome: {
            kind: "failed",
            error: {
              kind: "transfer",
              message: expect.stringMatching(/^k cannot cross to another engine: /),
              related: [{ cell_id: "a", message: "Defines k" }],
            },
          },
        });
      }
      const { outcome } = latest(stream.state, "b");

      expect(outcome?.kind === "failed" && outcome.error.message).toContain(reason);
      expect(latest(stream.state, "a").execution?.id).toBe(made);
    } finally {
      await close();
    }
  },
  60_000,
);

it("cancels a run whose engine never answers a read, and blames the read for what follows", async () => {
  const { notebook, stream, run, close } = await setup({
    a: "%%js\nlet endless = true;\nconst k = { get v() { while (endless) {} return 1; } };",
    b: "%%lua\nlocal seen = k.v",
    c: "%%lua\nlocal free = 1",
    d: "%%js\nconst innocent = 1;",
  });

  try {
    const submitted = data(await notebook.client.run({ cells: [{ id: "a" }] }));

    await until(() => latest(stream.state, "a").outcome !== undefined);
    data(await notebook.client.cancel({ runId: submitted.id }));
    await until(
      () => stream.state.runs.get(submitted.id)?.state.status === "completed",
      5000,
    );
    expect(stream.state.runs.get(submitted.id)?.state).toMatchObject({
      outcome: { kind: "cancelled" },
    });
    expect(latest(stream.state, "b").execution?.state).toMatchObject({
      started_at: null,
      outcome: { kind: "cancelled" },
    });

    // Nobody needs JavaScript yet, so the other engines go on.
    expect((await run("c")).state).toMatchObject({ outcome: { kind: "succeeded" } });
    expect(stream.state.runtime?.state.status).toBe("ready");

    // The next JavaScript cell needs the engine, which cannot be freed without its values.
    const blamed = expect.stringContaining("Reading a value did not end");

    expect((await run("d")).state).toMatchObject({
      outcome: { kind: "failed", message: blamed },
    });
    expect(latest(stream.state, "d").outcome).toMatchObject({
      kind: "failed",
      error: { message: blamed },
    });
    await until(() => stream.state.runtime?.state.status === "ended");
    await notebook.start();
    expect((await run("d")).state).toMatchObject({ outcome: { kind: "succeeded" } });
  } finally {
    await close();
  }
}, 60_000);

it("keeps the runtime of everybody else when a client leaves a slow read", async () => {
  const { s, notebook, stream, run, close } = await setup({
    a: "%%js\nconst kept = 41;",
    slow: "%%js\nconst slow = { get v() { const end = performance.now() + 1500; while (performance.now() < end) {} return 1; } };",
  });

  try {
    await run("a", "slow");
    const runtime = stream.state.runtime?.id;
    const revision = latest(stream.state, "slow").variables[0]?.revision;
    const handle = await Effect.runPromise(s.host.notebook(notebook.id));
    const left = Effect.runFork(
      handle.readValue("slow", revision ?? { execution_id: "", update: 0 }),
    );

    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    await Effect.runPromise(Fiber.interrupt(left));
    await new Promise((resolve) => {
      setTimeout(resolve, 2000);
    });
    expect(stream.state.runtime).toMatchObject({
      id: runtime,
      state: { status: "ready" },
    });
    await run("a");
    expect(preview(stream.state, "a")).toBe("41");
  } finally {
    await close();
  }
}, 60_000);

it("ends a run whose engine goes down as it is read", async () => {
  const { stream, run, close } = await setup({
    a: "%%js\nconst k = { get v() { process.exit(3); } };",
    b: "%%lua\nlocal seen = k.v",
  });

  try {
    const { state } = await run("a");

    expect(state).toMatchObject({ outcome: { kind: "failed" } });
    expect(latest(stream.state, "a").outcome).toEqual({ kind: "succeeded" });
    expect(latest(stream.state, "b").execution?.state).toMatchObject({
      started_at: null,
      outcome: { kind: "cancelled" },
    });
  } finally {
    await close();
  }
}, 60_000);

/** The blobs under the spool of a host. */
const blobsOf = async (root: string) => {
  const state = NodePath.join(root, ".state");

  return (await NodeFs.readdir(state, { recursive: true }))
    .filter((path) => /spool.sha256.*\.(json|arrow)$/.test(path))
    .map((path) => NodePath.join(state, path));
};

it("keeps one value of a number that somebody moves many times", async () => {
  const { s, notebook, stream, run, close } = await setup({
    k: "%%js\nconst k = mori.live(1, { min: 0, max: 100, step: 1 });",
    r: "%%lua\nlocal r = k * 2",
  });

  try {
    await run("k");
    const handle = await Effect.runPromise(s.host.notebook(notebook.id));

    for (let value = 2; value <= 12; value++) {
      const [binding] = await Effect.runPromise(handle.bindings);

      if (binding === undefined) {
        throw new Error("The document has no live value");
      }
      const { id, runtime_id, revision } = binding;

      await Effect.runPromise(
        s.host.commitBinding({
          key: null,
          notebookId: notebook.id,
          body: { id, runtime_id, revision, value },
        }),
      );
      await until(() => preview(stream.state, "r") === String(value * 2));
    }
    await until(async () => (await blobsOf(s.root)).length === 1);
  } finally {
    await close();
  }
}, 60_000);

it.each([
  ["can cross", "{ v: 1 }", "a.f = () => 1; a.v = 2;", "succeeded"],
  ["cannot cross", "{ v: 1, f: () => 1 }", "delete a.f; a.v = 2;", "failed"],
])(
  "gives every cell of a run the first answer for a value that %s, though a cell changes it in place",
  async (_, made, change, kind) => {
    const { stream, run, close } = await setup({
      a: `%%js\nconst a = ${made};`,
      x: "%%lua\nlocal x = 1",
      b: `%%js\nconst b = x + 1; ${change}`,
      y: "%%lua\nlocal y = a.v * 100 + b",
      z: "%%lua\nlocal z = a.v",
    });

    try {
      await run("a", "x", "b", "y", "z");
      const [y, z] = [latest(stream.state, "y"), latest(stream.state, "z")];

      expect([y.outcome?.kind, z.outcome?.kind]).toEqual([kind, kind]);
      expect([y, z].map(({ variables }) => variables[0]?.preview)).toEqual(
        kind === "succeeded" ? ["102", "1"] : [undefined, undefined],
      );
    } finally {
      await close();
    }
  },
  60_000,
);

it("logs nothing for a value that cannot cross", async () => {
  const logged: Array<string> = [];
  const logger = Logger.make<unknown, void>(({ message }) => {
    logged.push(JSON.stringify(message));
  });
  const { run, close } = await setup(
    { a: "%%js\nconst f = () => 1;", b: "%%lua\nlocal seen = f" },
    {
      engines: [Engines.js, Engines.lua],
      observers: Context.make(Logger.CurrentLoggers, new Set([logger])),
    },
  );

  try {
    expect((await run("a")).state).toMatchObject({ outcome: { kind: "failed" } });
    expect(logged.filter((line) => line.includes("call_failed"))).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

describe.skipIf(checkout === undefined)("of a Python engine", () => {
  const python = { checkout: checkout ?? "" };

  it("says that a name is not bound when its cell ran without binding it", async () => {
    const { stream, run, close } = await setup(
      { a: "if False:\n    k = 1", b: "%%js\nconst seen = k;" },
      { engines: [Engines.js, Engines.python], python },
    );

    try {
      await run("a");
      expect(latest(stream.state, "a").outcome).toEqual({ kind: "succeeded" });
      expect(latest(stream.state, "b")).toMatchObject({
        dependsOn: { k: null },
        outcome: {
          kind: "failed",
          error: {
            message:
              "k is not bound, because the cell that defines it ran without binding it",
          },
        },
      });
    } finally {
      await close();
    }
  }, 120_000);

  it("makes a value again whose file a Python reader found gone", async () => {
    const { s, stream, run, add, close } = await setup(
      { a: "%%js\nconst k = 7;", first: "%%lua\nlocal first = k" },
      {
        engines: [Engines.js, Engines.lua, Engines.python],
        python,
        onCellChange: "lazy",
      },
    );

    try {
      await run("a", "first");
      const made = latest(stream.state, "a").execution?.id;

      for (const path of await blobsOf(s.root)) {
        await NodeFs.unlink(path);
      }
      await add("late", "late = k + 1");
      await run("late");
      expect(latest(stream.state, "late").outcome).toMatchObject({
        kind: "failed",
        error: { kind: "transfer" },
      });

      await run("late");
      expect(preview(stream.state, "late")).toBe("8");
      expect(latest(stream.state, "a").execution?.id).not.toBe(made);
    } finally {
      await close();
    }
  }, 120_000);

  it("leaves the process free when a run is cancelled as its read is on the way", async () => {
    const reached = Promise.withResolvers<void>();
    // marimo admits the read, and its answer takes a moment to arrive.
    const slow: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "object" && "url" in input ? input.url : String(input);

      if (!url.endsWith("/runtime/execute")) {
        return fetch(input, init);
      }
      const { signal: _, ...rest } = init ?? {};
      const answer = await fetch(input, rest);

      reached.resolve();
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      return answer;
    };
    const { notebook, stream, run, close } = await setup(endless, {
      engines: [Engines.js, Engines.python],
      python: { ...python, fetch: slow },
      onCellChange: "lazy",
    });

    try {
      await run("box", "a");
      await run("arm");
      const submitted = data(await notebook.client.run({ cells: [{ id: "b" }] }));

      await reached.promise;
      // The code is at the value by now, and nobody knows its run yet.
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      data(await notebook.client.cancel({ runId: submitted.id }));
      await until(
        () => stream.state.runs.get(submitted.id)?.state.status === "completed",
      );
      const next = await Promise.race([
        run("after"),
        new Promise((resolve) => {
          setTimeout(resolve, 8000, "the process is busy");
        }),
      ]);

      expect(next).toMatchObject({ state: { outcome: { kind: "succeeded" } } });
    } finally {
      await close();
    }
  }, 120_000);

  it("cancels a read again that marimo did not interrupt", async () => {
    const reading = Promise.withResolvers<void>();
    const admitted = new Map<
      string,
      { readonly text: string; readonly init: object }
    >();
    let cancels = 0;
    // The kernel misses the first interrupt, as it can when a run is just starting.
    const deaf: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "object" && "url" in input ? input.url : String(input);
      const missed = admitted.get(url.split("/").at(-1) ?? "");

      if (missed !== undefined && init?.method === "DELETE") {
        cancels += 1;
        if (cancels === 1) {
          return new Response(missed.text, missed.init);
        }
      }
      const answer = await fetch(input, init);

      if (url.endsWith("/runtime/execute")) {
        const text = await answer.clone().text();

        admitted.set(JSON.parse(text).id, {
          text,
          init: { status: answer.status, headers: answer.headers },
        });
        reading.resolve();
      }

      return answer;
    };
    const { notebook, stream, run, close } = await setup(endless, {
      engines: [Engines.js, Engines.python],
      python: { ...python, fetch: deaf },
      onCellChange: "lazy",
    });

    try {
      await run("box", "a");
      await run("arm");
      const submitted = data(await notebook.client.run({ cells: [{ id: "b" }] }));

      await reading.promise;
      // Before the code is at the value, it ends by itself once its file is gone.
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      data(await notebook.client.cancel({ runId: submitted.id }));
      await until(
        () => stream.state.runs.get(submitted.id)?.state.status === "completed",
      );
      const next = await Promise.race([
        run("after"),
        new Promise((resolve) => {
          setTimeout(resolve, 8000, "the process is busy");
        }),
      ]);

      expect(next).toMatchObject({ state: { outcome: { kind: "succeeded" } } });
      expect(cancels).toBe(2);
    } finally {
      await close();
    }
  }, 120_000);
});
