import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { read } from "@mori/core/testing/ValueContract";
import * as Inline from "../../@mori-relations/src/Inline.ts";
import { Effect, Option, Schema } from "effect";
import type { Duration } from "effect";
import { Engines } from "../src/index.ts";
import type * as Launchers from "../src/internal/engines.ts";
import * as Python from "../src/Python.ts";
import * as Spool from "../src/Spool.ts";
import { data, document, follow, freshness, latest, open, until } from "./host.ts";

/**
 * A marimo checkout at the revision mori vendors. The Python engine runs a stock
 * `marimo edit` from it, so these cases run only where one is configured.
 */
const checkout = process.env["MARIMO_CHECKOUT"];
const live = describe.skipIf(checkout === undefined);
/** The engines of a document that runs Python, with the checkout that runs it. */
const engines = () => ({
  engines: [Engines.sql, Engines.python, Engines.js],
  python: { checkout: checkout ?? "" },
});

const chain = document({
  threshold: "%%sql\nthreshold = 500",
  plan: '%%python\nplan = {"threshold": threshold, "tier": "premium" if threshold > 400 else "standard"}\nplan',
  label: "%%js\nconst label = `${plan.tier} from ${plan.threshold}`;",
});

live("a composite notebook with a Python engine", () => {
  it("renders a typed table supplied by stock Python as an inline result", async () => {
    const source = await open(
      {
        "table.mori": document({
          table: `%%python
class _TypedTable:
    def _repr_mimebundle_(self):
        return {
            "application/vnd.dataresource+json": {
                "schema": {"fields": [
                    {"name": "id", "type": "integer"},
                    {"name": "label", "type": "string"},
                ]},
                "data": [{"id": 9007199254740993, "label": None}, {"id": 2, "label": ""}],
            },
            "text/html": "<table><tr><td>fallback</td></tr></table>",
        }
_TypedTable()`,
        }),
      },
      engines(),
    );
    const notebook = await source.notebook("table.mori");
    const stream = follow(notebook.client);
    try {
      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("table")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "table").output !== null);
      const output = latest(stream.state, "table").output;
      expect(output?.mimetype).toBe("application/vnd.marimo+mimebundle");
      const table = output && Inline.decode(output);
      expect(table?.columns).toEqual([
        { name: "id", type: "integer" },
        { name: "label", type: "string" },
      ]);
      expect(
        table?.query({
          kind: "page",
          offset: 0,
          limit: 10,
          sort: [{ column: 0, direction: "asc" }],
        }),
      ).toMatchObject({
        total: 2,
        rows: [
          ["2", ""],
          ["9007199254740993", null],
        ],
      });
    } finally {
      stream.close();
      await source.close();
    }
  }, 30_000);

  it("carries a DuckDB value through Python to JavaScript, outdated after an edit and current after a rerun", async () => {
    const s = await open({ "chain.mori": chain }, engines());

    try {
      const notebook = await s.notebook("chain.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);

      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ready");
      expect(stream.state.runtime?.marimo_version).toMatch(/^\d+\.\d+/);
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "label").outcome !== undefined, 30_000);

      const producer = latest(stream.state, "threshold");
      const middle = latest(stream.state, "plan");
      const consumer = latest(stream.state, "label");

      expect(middle.outcome).toEqual({ kind: "succeeded" });
      expect(middle.dependsOn).toEqual({
        threshold: { execution_id: producer.execution?.id, update: 0 },
      });
      expect(consumer.dependsOn).toEqual({
        plan: { execution_id: middle.execution?.id, update: 0 },
      });
      expect(consumer.variables.map((item) => [item.name, item.preview])).toEqual([
        ["label", "'premium from 500'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["plan", "current"],
          ["label", "current"],
        ]),
      );
      await until(() => stream.state.analysis?.cells["label"]?.parents?.length === 1);
      expect(stream.state.analysis?.cells["plan"]?.parents).toEqual(["threshold"]);
      expect(stream.state.analysis?.cells["label"]?.parents).toEqual(["plan"]);

      const edited = await notebook.replace("threshold", "%%sql\nthreshold = 300");

      await until(
        () =>
          stream.state.cells.get("threshold")?.etag === edited.cells["threshold"]?.etag,
      );
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "edited"],
          ["plan", "edited"],
          ["label", "edited"],
        ]),
      );

      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(
        () => latest(stream.state, "label").execution?.id !== consumer.execution?.id,
      );
      await until(() => latest(stream.state, "label").outcome !== undefined, 30_000);

      const rerun = latest(stream.state, "threshold");
      const replanned = latest(stream.state, "plan");
      const relabelled = latest(stream.state, "label");

      expect(replanned.dependsOn).toEqual({
        threshold: { execution_id: rerun.execution?.id, update: 0 },
      });
      expect(relabelled.dependsOn).toEqual({
        plan: { execution_id: replanned.execution?.id, update: 0 },
      });
      expect(relabelled.variables.map((item) => [item.name, item.preview])).toEqual([
        ["label", "'standard from 300'"],
      ]);
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["plan", "current"],
          ["label", "current"],
        ]),
      );
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("runs a Python cell once for each run, with the values of that run", async () => {
    const s = await open(
      {
        "again.mori": document({
          plan: "%%js\nconst plan = 5;",
          walk: "%%python\nwalk = 90",
          staffing: "%%python\nstaffing = walk + plan",
          verdict: "%%js\nconst verdict = staffing;",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("again.mori");
      const stream = follow(notebook.client);
      const all = ["plan", "walk", "staffing", "verdict"];

      try {
        await until(() => stream.state.ready);
        await notebook.start();
        for (const [plan, verdict] of [
          [5, "95"],
          [5, "95"],
          [7, "97"],
        ] as const) {
          await notebook.replace("plan", `%%js\nconst plan = ${plan};`);
          expect((await notebook.run(...all)).state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          await until(
            () => latest(stream.state, "verdict").variables[0]?.preview === verdict,
          );
        }
        // The kernel would run the reader of `walk` by itself, before `plan` is there.
        expect(
          [...stream.state.executions.values()].filter(
            (execution) => execution.cell_id === "staffing",
          ),
        ).toHaveLength(1);
      } finally {
        stream.close();
      }
    } finally {
      await s.close();
    }
  }, 60_000);

  it("runs a cell without a marker as Python", async () => {
    const s = await open(
      {
        "bare.mori": document({
          x: "x = 20 + 1\nplain = 2\nodd = {1}",
          y: "%%js\nconst y = x * 2;",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("bare.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("x")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "y").outcome !== undefined, 30_000);
      expect(latest(stream.state, "y").variables.map((item) => item.preview)).toEqual([
        "42",
      ]);
      const values = latest(stream.state, "x").variables;
      const held = values.find((variable) => variable.name === "x");
      const plain = values.find((variable) => variable.name === "plain");
      const odd = values.find((variable) => variable.name === "odd");
      if (!held || !plain || !odd) {
        throw new Error("Missing Python bindings");
      }
      const answer = (variable: typeof held) =>
        read(s.client.url.href, "compose", notebook.id, variable);

      expect(await (await answer(held)).json()).toBe(21);
      // No cell of another engine reads this one, and a client still can.
      expect(await (await answer(plain)).json()).toBe(2);
      const refused = await answer(odd);
      expect(refused.status).toBe(406);
      expect(await refused.json()).toMatchObject({
        encodings: [],
        detail:
          "odd is a set, which JSON cannot carry; convert it to a dict, list, str, number, bool, or None",
      });
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("reads a DuckDB table in Python as records and hands its plan to JavaScript", async () => {
    const s = await open(
      {
        "table.mori": document({
          threshold: "%%sql\nthreshold = 500",
          segments:
            '%%sql\nsegments = mo.sql(f"""SELECT revenue > {threshold} AS high, count(*) AS customers, avg(revenue)::DOUBLE AS mean FROM (VALUES (100), (700), (900)) AS t(revenue) GROUP BY high ORDER BY high""")',
          plan: '%%python\n_high = next(row for row in segments if row["high"])\nplan = {"customers": _high["customers"], "price": round(_high["mean"] / 24, 2)}\nplan',
          revenue: "%%js\nconst revenue = plan.customers * plan.price;",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("table.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("threshold")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "revenue").outcome !== undefined, 30_000);
      expect(latest(stream.state, "plan").outcome).toEqual({ kind: "succeeded" });
      expect(
        latest(stream.state, "revenue").variables.map((item) => item.preview),
      ).toEqual(["66.66"]);
      expect(latest(stream.state, "plan").dependsOn).toMatchObject({
        segments: {
          execution_id: latest(stream.state, "segments").execution?.id,
          update: 0,
        },
      });
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it.each([
    ["SELECT i FROM range(100001) t(i)", "100000-row"],
    ["SELECT repeat(chr(10), 9000000) AS text", "16777216-byte"],
  ])(
    "bounds Python records for %s",
    async (query, budget) => {
      const s = await open(
        {
          "limits.mori": document({
            rows: `%%sql\nrows = mo.sql(f"""${query}""")`,
            size: "%%python\nsize = len(rows)",
          }),
        },
        engines(),
      );
      try {
        const nb = await s.notebook("limits.mori");
        const stream = follow(nb.client);
        await until(() => stream.state.ready);
        await nb.start();
        await nb.run("size");
        await until(() => latest(stream.state, "size").outcome !== undefined, 30_000);
        expect(latest(stream.state, "size").outcome).toMatchObject({
          kind: "failed",
          error: { message: expect.stringContaining(budget + " records limit") },
        });
        stream.close();
      } finally {
        await s.close();
      }
    },
    120_000,
  );

  it("reads a clock time as UTC, wherever the server runs", async () => {
    const zone = process.env["TZ"];
    process.env["TZ"] = "Europe/Vienna";
    const s = await open(
      {
        "clock.mori": document({
          night:
            "%%sql\nSELECT TIMESTAMP '2026-03-29 02:30:00' AS ts, 1e300::DOUBLE AS far",
          seconds:
            '%%python\nfrom datetime import datetime\nseconds = [datetime.fromisoformat(night[0]["ts"]).timestamp(), night[0]["far"]]',
        }),
      },
      // A JavaScript or Lua cell would put the whole process in UTC.
      { ...engines(), engines: [Engines.sql, Engines.python] },
    );

    try {
      const notebook = await s.notebook("clock.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      await notebook.run("night");
      await until(() => latest(stream.state, "seconds").outcome !== undefined, 30_000);
      expect(latest(stream.state, "seconds").variables).toContainEqual(
        expect.objectContaining({
          name: "seconds",
          preview: `[${Date.UTC(2026, 2, 29, 2, 30) / 1000}.0, 1e+300]`,
        }),
      );
      stream.close();
    } finally {
      await s.close();
      if (zone === undefined) {
        delete process.env["TZ"];
      } else {
        process.env["TZ"] = zone;
      }
    }
  }, 120_000);

  it("keeps the revision of a module an edited import cell carries forward", async () => {
    const s = await open(
      {
        "import.mori": document({
          imports: "import math",
          tau: "%%python\ntau = math.tau",
          shown: "%%js\nconst shown = tau.toFixed(2);",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("import.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      await notebook.run("imports");
      await until(() => latest(stream.state, "shown").outcome !== undefined, 30_000);

      const first = latest(stream.state, "imports").execution?.id;
      const edited = await notebook.replace("imports", "import math\nimport json");

      await until(
        () => stream.state.cells.get("imports")?.etag === edited.cells["imports"]?.etag,
      );
      await notebook.run("imports");
      await until(() => latest(stream.state, "imports").execution?.id !== first);
      await until(() => latest(stream.state, "shown").outcome !== undefined, 30_000);

      const binding = [...stream.state.variables.values()].find(
        (variable) => variable.name === "math",
      );

      expect(binding?.revision).toEqual({ execution_id: first, update: 0 });
      expect(latest(stream.state, "tau").dependsOn).toEqual({
        math: { execution_id: first, update: 0 },
      });
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["imports", "current"],
          ["tau", "current"],
          ["shown", "current"],
        ]),
      );
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("keeps a Python ancestor that reads builtins current when a reader runs again", async () => {
    const s = await open(
      {
        "builtins.mori": document({
          base: "%%python\nbase = max(2, round(3.4))",
          total: "%%js\nconst total = base * 2;",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("builtins.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("base", "total")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const first = latest(stream.state, "base").execution?.id;

      expect((await notebook.run("total")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "total").variables[0]?.preview === "6");
      expect(latest(stream.state, "base").execution?.id).toBe(first);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("keeps a cell current past a state update its own thread made after it completed", async () => {
    const s = await open(
      {
        "state.mori": document({
          counter: "%%python\nimport marimo as mo\nget_n, set_n = mo.state(0)",
          bump: "%%python\ndef _later():\n    import time\n    time.sleep(0.5)\n    set_n(get_n() + 1)\n\nmo.Thread(target=_later).start()",
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("state.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("counter", "bump")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });

      const counted = () =>
        [...stream.state.variables.values()].find((item) => item.name === "get_n");

      await until(() => counted()?.revision.update === 1, 30_000);
      // The update and the republished completion that advances bump's entry are
      // separate reports, so bump reads as outdated until the second one arrives.
      await until(
        () => latest(stream.state, "bump").dependsOn?.["get_n"]?.update === 1,
      );
      expect(counted()?.revision.execution_id).toBe(
        latest(stream.state, "counter").execution?.id,
      );
      expect(freshness(stream.state).get("bump")).toBe("current");
      expect(freshness(stream.state).get("counter")).toBe("current");
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("answers a Python cell's input() through the protocol", async () => {
    const s = await open(
      {
        "ask.mori": document({
          name: '%%python\nname = input("Who is there? ")',
          greeting: '%%js\nconst greeting = "hello " + name;',
        }),
      },
      engines(),
    );

    try {
      const notebook = await s.notebook("ask.mori");
      const stream = follow(notebook.client);

      await until(() => stream.state.ready);
      await notebook.start();

      const run = data(
        await notebook.client.run({
          cells: [{ id: "name", etag: stream.state.cells.get("name")?.etag ?? "" }],
        }),
      ).id;

      await until(() => stream.state.inputs.size > 0, 30_000);

      const [asked] = [...stream.state.inputs.values()];

      expect(asked).toMatchObject({
        prompt: "Who is there? ",
        password: false,
        status: "pending",
        execution_id: latest(stream.state, "name").execution?.id,
      });

      const reply = data(
        await notebook.client.input(
          asked.id,
          { value: "Ada" },
          { idempotencyKey: "r" },
        ),
      );

      expect(reply.status).toBe("answered");
      expect((await notebook.finish(run)).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(stream.state.inputs.get(asked.id)?.status).toBe("answered");
      await until(() => latest(stream.state, "greeting").outcome !== undefined, 30_000);
      expect(
        latest(stream.state, "greeting").variables.map((item) => item.preview),
      ).toEqual(["'hello Ada'"]);

      const again = await notebook.client.input(asked.id, { value: "Bob" });

      expect(again.ok ? 200 : again.status).toBe(409);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);
});

/**
 * Runs generated code as marimo runs a cell, with `setup` before it, and answers the error
 * it raised, or nothing.
 */
async function evaluate(setup: string, code: string) {
  const script = [
    "import sys",
    "try:",
    "    exec(sys.stdin.read(), {})",
    "except Exception as error:",
    "    print(error)",
  ].join("\n");
  const child = NodeChild.spawn("uv", [
    "run",
    "--project",
    checkout ?? "",
    "python",
    "-c",
    script,
  ]);
  const output: Array<Buffer> = [];

  child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
  child.stdin.end(`${setup}\n${code}`);
  await new Promise((resolve) => {
    child.on("close", resolve);
  });

  return Buffer.concat(output).toString("utf8").trim();
}

live("the code that reads a Python value", () => {
  it.effect(
    "stops at the room the spool reserved, and gives it back",
    () =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() =>
          NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-python-spool-")),
        );
        const spool = yield* Spool.make({ directory, budget: 14, limit: 13 });
        const exported = (name: string, setup: string) =>
          Effect.gen(function* () {
            const file = yield* spool.files.export;
            const shown = yield* Effect.promise(() =>
              evaluate(setup, Python.exporting(name, file)),
            );

            return shown === "" ? yield* file.receive : shown;
          }).pipe(Effect.scoped);
        const value = yield* exported("x", 'x = "aaaaaaaaaa"');

        if (typeof value === "string") {
          throw new Error(value);
        }
        expect(Buffer.concat(value.chunks).toString()).toBe('"aaaaaaaaaa"');
        expect(spool.resident()).toBe(0);
        yield* spool.keep("revision:x", "x", value);
        expect(spool.resident()).toBe(12);

        expect(yield* exported("y", 'y = "bbb"')).toBe(
          "The spool's 14-byte budget has room for 2 more bytes, and y takes more",
        );
        expect(spool.resident()).toBe(12);
        yield* Effect.promise(() => NodeFs.rm(directory, { recursive: true }));
      }),
    120_000,
  );
});

/**
 * A Python engine whose requests a test can break: the next run's answer lost after
 * marimo received the run, or held past the engine's bound, and a `reset` written into
 * every open stream.
 */
function breakable() {
  let fault: "lose" | "hold" | null = null;
  const resets = new Set<() => void>();
  const ports = new Set<string>();

  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "object" && "url" in input ? input.url : input,
    );
    const running =
      init?.method === "POST" &&
      url.pathname.endsWith("/runtime/runs") &&
      fault !== null;

    ports.add(url.port);

    if (running && fault === "lose") {
      fault = null;
      await fetch(input, init);

      throw new Error("The connection reset before the answer arrived");
    }

    if (running && fault === "hold") {
      fault = null;
      void fetch(input, init);

      return Promise.withResolvers<Response>().promise;
    }

    const response = await fetch(input, init);

    if (!url.pathname.endsWith("/events") || response.body === null) {
      return response;
    }

    const reader = response.body.getReader();
    let opened: ReadableStreamDefaultController<Uint8Array> | null = null;
    const reset = () => {
      try {
        opened?.enqueue(new TextEncoder().encode("event: reset\ndata: {}\n\n"));
      } catch {
        // The stream closed meanwhile, so there is nothing left to reset.
      }
    };
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        opened = controller;
        resets.add(reset);
      },
      pull: async (controller) => {
        const chunk = await reader.read();

        if (chunk.done) {
          resets.delete(reset);
          controller.close();
        } else {
          controller.enqueue(chunk.value);
        }
      },
      cancel: async () => {
        resets.delete(reset);
        await reader.cancel();
      },
    });

    return new Response(body, { status: response.status, headers: response.headers });
  };

  const python: Launchers.PythonOptions = {
    checkout: checkout ?? "",
    fetch: fetcher,
    bound: "3 seconds",
  };

  return {
    options: python,
    /** Breaks the next run request. */
    arm: (next: "lose" | "hold") => {
      fault = next;
    },
    /** Writes a `reset` into every stream the engine has open. */
    reset: () => {
      for (const reset of resets) {
        reset();
      }
    },
    /** The ports of every process the engine sent requests to. */
    ports: () => new Set(ports),
  };
}

/** The fields of a child's stream frames that {@link controlled} follows. */
const FrameData = Schema.Struct({
  id: Schema.optional(Schema.String),
  notebook: Schema.optional(Schema.Struct({ name: Schema.String })),
  cell: Schema.optional(Schema.Struct({ id: Schema.String })),
  run: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      state: Schema.Struct({ status: Schema.String }),
    }),
  ),
});
const decodeFrameData = Schema.decodeUnknownOption(Schema.fromJsonString(FrameData));

/** One frame of a server-sent event stream, with the fields {@link FrameData} names. */
const frameOf = (text: string) => ({
  event: /^event: (\S+)$/m.exec(text)?.[1],
  data: Option.getOrUndefined(
    decodeFrameData(
      text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice("data: ".length))
        .join("\n"),
    ),
  ),
});

/**
 * A Python engine whose private marimo's streams and answers a test controls. The
 * opening snapshot of a child's stream can put its `document` frame first, every
 * child's stream can end before its snapshot, and the answer to a cancellation can wait
 * until the stream has shown the run completed and removed.
 */
function controlled(options: {
  readonly documentFirst?: boolean;
  readonly endBeforeReady?: boolean;
  readonly holdCancelUntilRemoved?: boolean;
  readonly bound: Duration.Input;
}) {
  const ports = new Set<string>();
  /** Each child notebook's cells: those its opening snapshot held, and those it holds. */
  const children: Array<{ name: string; opened: Set<string>; cells: Set<string> }> = [];
  /** Completed runs, each with a way to remove it on the stream that showed it. */
  const completed = new Map<string, () => void>();
  /** Cancellations whose answer waits for their run's removal. */
  const holding = new Map<string, () => void>();
  /** Runs this stream removed early, whose own removal it drops later. */
  const removed = new Set<string>();
  /** Held cancellations whose run's removal is on its way to the engine. */
  const releasing = new Set<string>();

  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "object" && "url" in input ? input.url : input,
    );
    ports.add(url.port);
    const cancelled = /\/runtime\/runs\/([^/]+)$/.exec(url.pathname)?.[1];
    const response = await fetch(input, init);

    if (init?.method === "DELETE" && cancelled !== undefined) {
      if (options.holdCancelUntilRemoved === true && response.status < 300) {
        const id = decodeURIComponent(cancelled);
        const remove = completed.get(id);

        if (remove === undefined) {
          await new Promise<void>((resolve) => {
            holding.set(id, resolve);
          });
        } else {
          remove();
        }
      }
      return response;
    }

    if (!url.pathname.endsWith("/events") || response.body === null) {
      return response;
    }

    if (options.endBeforeReady === true && url.pathname.includes("/notebooks/")) {
      await response.body.cancel();
      return new Response("", { status: 200, headers: response.headers });
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const encoder = new TextEncoder();
    const child = { name: "", opened: new Set<string>(), cells: new Set<string>() };
    if (url.pathname.includes("/notebooks/")) {
      children.push(child);
    }
    let snapshot = true;
    let buffer = "";
    let opening: Array<string> | null = options.documentFirst === true ? [] : null;

    const body = new ReadableStream<Uint8Array>({
      // A pull that enqueues nothing is not repeated, so it reads until a frame passes.
      pull: async (controller) => {
        const emit = (text: string) =>
          controller.enqueue(encoder.encode(text + "\n\n"));
        const removal = (id: string) => () => {
          removed.add(id);
          emit(`event: run.removed\ndata: ${JSON.stringify({ id })}`);
          releasing.add(id);
        };

        // The stream pulls again once its reader took the removal, and the answer is
        // released a moment later, after the engine applied the frames it read.
        for (const id of releasing) {
          const release = holding.get(id);
          holding.delete(id);
          releasing.delete(id);
          setTimeout(() => release?.(), 50);
        }

        for (let passed = false; !passed;) {
          const chunk = await reader.read();

          if (chunk.done) {
            controller.close();
            return;
          }
          buffer += chunk.value;
          const texts = buffer.split("\n\n");
          buffer = texts.pop() ?? "";

          for (const text of texts) {
            const { event, data } = frameOf(text);
            const id = event === "run" ? data?.run?.id : data?.id;
            const cell = data?.cell?.id;

            if (event === "notebook") {
              child.name = data?.notebook?.name ?? "";
            } else if (event === "cell" && cell !== undefined) {
              child.cells.add(cell);
              if (snapshot) {
                child.opened.add(cell);
              }
            } else if (event === "cell.removed" && id !== undefined) {
              child.cells.delete(id);
            } else if (event === "ready") {
              snapshot = false;
            } else if (
              event === "run.removed" &&
              typeof id === "string" &&
              removed.has(id)
            ) {
              continue;
            }

            if (opening !== null) {
              opening.push(text);

              if (event === "ready") {
                const first = opening.filter(
                  (held) => frameOf(held).event === "document",
                );
                const rest = opening.filter((held) => !first.includes(held));
                opening = null;
                [...first, ...rest].forEach(emit);
                passed = true;
              }
              continue;
            }
            emit(text);
            passed = true;

            if (
              event === "run" &&
              id !== undefined &&
              data?.run?.state.status === "completed"
            ) {
              completed.set(id, removal(id));
              if (holding.has(id)) {
                removal(id)();
              }
            }
          }
        }
      },
      cancel: async () => {
        await reader.cancel();
      },
    });

    return new Response(body, { status: response.status, headers: response.headers });
  };

  const python: Launchers.PythonOptions = {
    checkout: checkout ?? "",
    fetch: fetcher,
    bound: options.bound,
  };

  return { options: python, ports: () => new Set(ports), children: () => children };
}

/** The notebook record a create answers with. */
const decodeCreated = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, name: Schema.String })),
);

/** Whether nothing listens on a loopback port any more. */
const closed = (port: string) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => false,
    () => true,
  );

live("a child notebook of the private marimo", () => {
  it("is stopped with its composite runtime and deleted with its notebook, each request under its own key", async () => {
    const requests: Array<{
      readonly method: string;
      readonly path: string;
      readonly key: string | null;
      readonly status: number;
    }> = [];
    /** The notebooks the engine created in the private marimo, by name. */
    const created = new Map<string, string>();
    const recording: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(
        typeof input === "object" && "url" in input ? input.url : input,
      );
      const response = await fetch(input, init);
      requests.push({
        method: init?.method ?? "GET",
        path: url.pathname,
        key: new Headers(init?.headers).get("idempotency-key"),
        status: response.status,
      });
      if (init?.method === "POST" && url.pathname.endsWith("/notebooks")) {
        const record = Option.getOrUndefined(
          decodeCreated(await response.clone().text()),
        );
        if (record !== undefined) {
          created.set(record.name, record.id);
        }
      }
      return response;
    };
    const python = { checkout: checkout ?? "", fetch: recording };
    const s = await open(
      { "value.mori": document({ value: "%%python\nvalue = 1" }) },
      { engines: [Engines.python], python },
    );
    try {
      const notebook = await s.notebook("value.mori");
      const stream = follow(notebook.client);
      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const sent = (method: string, path: string) =>
        requests.filter(
          (request) => request.method === method && request.path.endsWith(path),
        );
      // The startup probe creates a notebook of its own, named for the probe, and the
      // child that runs the cells is the one whose runtime the engine started.
      const children = [...created].flatMap(([name, id]) =>
        !name.startsWith("mori-probe") &&
        sent("PUT", `/notebooks/${id}/runtime`).length > 0
          ? [id]
          : [],
      );
      expect(children).toHaveLength(1);

      const [child] = children;
      const answered = (method: string, path: string) =>
        sent(method, path).find((request) => request.status < 300);

      data(await notebook.client.stop());
      await until(
        () => answered("DELETE", `/notebooks/${child}/runtime`) !== undefined,
        30_000,
      );
      data(await notebook.client.delete());
      await until(
        () => answered("DELETE", `/notebooks/${child}`) !== undefined,
        30_000,
      );

      const stop = answered("DELETE", `/notebooks/${child}/runtime`);
      const deleted = answered("DELETE", `/notebooks/${child}`);
      expect(stop?.key).toEqual(expect.any(String));
      expect(deleted?.key).toEqual(expect.any(String));
      expect(stop?.key).not.toBe(deleted?.key);
      const keys = requests.flatMap((request) =>
        request.key === null ? [] : [request.key],
      );
      expect(new Set(keys).size).toBe(keys.length);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);
});

live("the private marimo's process generations", () => {
  const message = expect.stringMatching(
    /^(?:The python engine lost its records: )?The Python engine stopped\. Run the cell again to start a new Python process\.$/,
  );
  for (const fault of ["lose", "hold", "reset"] as const) {
    it(`retires the process when ${fault === "reset" ? "a stream resets" : fault === "lose" ? "a run's answer is lost" : "a run outlasts its bound"}, and the next runtime runs on a fresh one`, async () => {
      const python = breakable();
      const s = await open(
        { "chain.mori": chain },
        { engines: [Engines.sql, Engines.python, Engines.js], python: python.options },
      );

      try {
        const notebook = await s.notebook("chain.mori");
        const stream = follow(notebook.client);

        await until(() => stream.state.ready);
        await notebook.start();
        expect((await notebook.run("threshold")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });

        const before = python.ports();

        if (fault === "reset") {
          python.reset();
        } else {
          python.arm(fault);

          const edited = await notebook.replace("threshold", "%%sql\nthreshold = 301");

          await until(
            () =>
              stream.state.cells.get("threshold")?.etag ===
              edited.cells["threshold"]?.etag,
          );
          expect((await notebook.run("threshold")).state).toMatchObject({
            outcome: { kind: "failed", message },
          });
        }

        await until(() => stream.state.runtime?.state.status === "ended", 30_000);
        expect(stream.state.runtime?.state).toMatchObject({
          outcome: { kind: "failed", message },
        });

        for (const port of before) {
          await until(() => closed(port), 30_000);
        }

        await notebook.start();
        await until(() => stream.state.runtime?.state.status === "ready", 30_000);
        expect((await notebook.run("threshold")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        await until(() => freshness(stream.state).get("label") === "current", 30_000);

        const fresh = [...python.ports()].filter((port) => !before.has(port));

        expect(fresh).toHaveLength(1);
        stream.close();
      } finally {
        await s.close();
      }
    }, 120_000);
  }
});

live("a child notebook's stream", () => {
  it("assembles a child's opening snapshot whose document frame comes before its cells", async () => {
    const python = controlled({ documentFirst: true, bound: "10 seconds" });
    const s = await open(
      { "value.mori": document({ value: "%%python\nvalue = 1" }) },
      { engines: [Engines.python], python: python.options },
    );

    try {
      const notebook = await s.notebook("value.mori");
      const stream = follow(notebook.client);
      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await notebook.replace("value", "%%python\nvalue = 2");
      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      // The child's document is the projection alone, without the cell marimo opened it with.
      const child = python
        .children()
        .find((held) => !held.name.startsWith("mori-probe"));
      expect(child?.opened.size).toBeGreaterThan(0);
      expect([...(child?.opened ?? [])].filter((id) => child?.cells.has(id))).toEqual(
        [],
      );
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("gives up on a child at once when its stream ends before the snapshot", async () => {
    const python = controlled({ endBeforeReady: true, bound: "30 seconds" });
    const s = await open(
      { "value.mori": document({ value: "%%python\nvalue = 1" }) },
      { engines: [Engines.python], python: python.options },
    );

    try {
      const notebook = await s.notebook("value.mori");
      const stream = follow(notebook.client);
      await until(() => stream.state.ready);
      const started = performance.now();
      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ended", 60_000);
      // The bound is 30 seconds, which a wait for the snapshot would outlast.
      expect(performance.now() - started).toBeLessThan(15_000);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("keeps the process after cancelling a run the child completed and removed before answering", async () => {
    const python = controlled({ holdCancelUntilRemoved: true, bound: "3 seconds" });
    const s = await open(
      {
        "slow.mori": document({
          slow: "%%python\nimport time\ntime.sleep(5)\nslow = 1",
          value: "%%python\nvalue = 1",
        }),
      },
      { engines: [Engines.python], python: python.options },
    );

    try {
      const notebook = await s.notebook("slow.mori");
      const stream = follow(notebook.client);
      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const before = python.ports();
      const run = data(
        await notebook.client.run({
          cells: [{ id: "slow", etag: stream.state.cells.get("slow")?.etag ?? "" }],
        }),
      );
      await until(
        () => latest(stream.state, "slow").execution?.state.status === "running",
      );
      data(await notebook.client.cancel({ runId: run.id }));
      expect((await notebook.finish(run.id)).state).toMatchObject({
        status: "completed",
      });

      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(stream.state.runtime?.state.status).toBe("ready");
      expect(python.ports()).toEqual(before);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);
});
