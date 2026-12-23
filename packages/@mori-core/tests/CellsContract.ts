/**
 * The behavior engines built with `Cells.implement` share once their values include
 * records, functions, and live bindings, as JavaScript, Lua, and R do, checked through
 * the stock client against each engine's own cells.
 *
 * The cases are the same for every engine. A {@link Subject} gives the cell code each
 * case runs, so a reader sees what an engine is asked to do in its own language:
 *
 * ```ts
 * CellsContract.suite("Lua", {
 *   implementation,
 *   extension: "lua",
 *   comment: "--",
 *   chain: { rate: "local rate = 2", ... },
 *   ...
 * });
 * ```
 *
 * Tests of other workspace packages import it as `@mori/core/testing/CellsContract`.
 *
 * @module
 */
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type * as Engine from "../src/Engine.ts";
import type * as Protocol from "../src/Protocol.ts";
import { cellFile, data, open, result, until } from "./Served.ts";
import type { Notebook } from "./Served.ts";
import * as Console from "../src/Console.ts";
import { read, table } from "./ValueContract.ts";

/** An engine under test and the cells it runs in each case, in its own language. */
export interface Subject {
  readonly implementation: Pick<Engine.Implementation, "host">;
  /** The extension of the engine's document files, such as `lua`. */
  readonly extension: string;
  /** The line comment its cell markers start with, such as `--`. */
  readonly comment: string;
  /** Cells of a dependency chain. */
  readonly chain: {
    /** Binds `rate` to 2. */
    readonly rate: string;
    /** Binds `rate` to 5. */
    readonly rerate: string;
    /** Binds `doubled` to `rate * 2`. */
    readonly doubled: string;
    /** Binds `tripled` to `rate * 3`. */
    readonly tripled: string;
    /** Shows `<rate> and <doubled>`, such as `2 and 4`. */
    readonly label: string;
    /** Binds `other` to 7. */
    readonly other: string;
  };
  /** Cells whose values a client reads. */
  readonly values: {
    /** Binds `price` to 17. */
    readonly price: string;
    /** Binds `rows` to the records `{ x: 7 }` and `{ x: 9 }`. */
    readonly rows: string;
    /** Binds `fn` to a function, which has no encoding a client can read. */
    readonly fn: string;
  };
  /** Cells around a runtime binding. */
  readonly live: {
    /** Binds `gravity` to a live 9.8 between 0 and 20 in steps of 0.1. */
    readonly gravity: string;
    /** Binds `fall` to `gravity * 2`. */
    readonly fall: string;
    /** Shows `Fall: <fall>` with one decimal, such as `Fall: 19.6`. */
    readonly label: string;
    /** Binds `gravity` to a plain 7. */
    readonly fixed: string;
  };
  /** Cells that print. */
  readonly console: {
    /** Prints `tick` and a line break until it is interrupted. */
    readonly flood: string;
    /** Prints `before` and a line break, then shows `after`. */
    readonly once: string;
  };
}

const named = (variables: ReadonlyArray<Protocol.Variable>, name: string) => {
  const found = variables.find((item) => item.name === name);

  if (found === undefined) {
    throw new Error("Missing " + name);
  }

  return found;
};

/** The notebook's runtime, which the test started. */
const running = async (notebook: Notebook) => {
  const runtime = await notebook.runtime();

  if (runtime === null) {
    throw new Error("The notebook has no runtime");
  }

  return runtime;
};

/** Registers the shared cases for the engine `name`. */
export const suite = (name: string, subject: Subject) => {
  const { implementation, extension, chain, values } = subject;
  const { fixed, ...live } = subject.live;
  const file = cellFile(subject.comment);
  const path = (base: string) => base + "." + extension;

  describe(`the ${name} engine's cells`, () => {
    it("runs the cells that read a cell, and only what an edit made stale", async () => {
      const s = await open(implementation, {
        [path("chain")]: file({
          rate: chain.rate,
          doubled: chain.doubled,
          label: chain.label,
          other: chain.other,
        }),
      });

      try {
        const notebook = await s.notebook(path("chain"));

        await notebook.start();
        await notebook.run("rate", "other");
        let state = await notebook.state();
        const other = result(state, "other").execution?.id;

        expect(result(state, "label").output?.data).toBe("2 and 4");

        await notebook.replace("rate", chain.rerate);
        await notebook.run("rate");
        state = await notebook.state();
        expect(result(state, "label").output?.data).toBe("5 and 10");
        expect(result(state, "other").execution?.id).toBe(other);
      } finally {
        await s.close();
      }
    });

    it("runs only the requested cells and their stale ancestors when lazy", async () => {
      const s = await open(
        implementation,
        {
          [path("lazy")]: file({
            rate: chain.rate,
            doubled: chain.doubled,
            tripled: chain.tripled,
          }),
        },
        { onCellChange: "lazy" },
      );

      try {
        const notebook = await s.notebook(path("lazy"));

        await notebook.start();
        await notebook.run("doubled");
        const state = await notebook.state();

        expect(result(state, "rate").outcome).toEqual({ kind: "succeeded" });
        expect(result(state, "doubled").variables[0]?.preview).toBe("4");
        expect(result(state, "tripled").execution).toBeUndefined();
      } finally {
        await s.close();
      }
    });

    it("serves a JSON value or records as an Arrow table at the published revision", async () => {
      const s = await open(implementation, { [path("values")]: file(values) });

      try {
        const notebook = await s.notebook(path("values"));

        await notebook.start();
        await notebook.run("price", "rows", "fn");
        const variables = (await notebook.state()).variables;
        const price = await read(
          s.url,
          s.token,
          notebook.id,
          named(variables, "price"),
        );

        expect(price.status).toBe(200);
        expect(price.headers.get("mori-capture")).toBe("sample");
        expect(price.headers.get("cache-control")).toBe("no-store");
        expect(await price.json()).toBe(17);

        const refused = await read(
          s.url,
          s.token,
          notebook.id,
          named(variables, "price"),
          "application/json;q=0, */*;q=1",
        );

        expect(refused.status).toBe(406);
        expect(await refused.json()).toMatchObject({ encodings: ["json"] });

        const rows = await read(s.url, s.token, notebook.id, named(variables, "rows"));

        expect(rows.headers.get("content-type")).toContain(
          "application/vnd.apache.arrow.stream",
        );
        expect((await table(rows)).getChild("x")?.toArray()).toEqual(
          new Float64Array([7, 9]),
        );
        expect(
          (await read(s.url, s.token, notebook.id, named(variables, "fn"))).status,
        ).toBe(406);

        await notebook.run("price");
        const stale = await read(
          s.url,
          s.token,
          notebook.id,
          named(variables, "price"),
        );

        expect(stale.status).toBe(412);
        expect(await stale.json()).toMatchObject({
          type: "urn:mori:problem:stale-revision",
          variable: { name: "price" },
        });
      } finally {
        await s.close();
      }
    });

    it("declares live values when the runtime starts and runs their readers on commit", async () => {
      const s = await open(implementation, { [path("scene")]: file(live) });

      try {
        const notebook = await s.notebook(path("scene"));

        await notebook.start();
        await notebook.run("gravity");
        let state = await notebook.state();
        const bound = result(state, "gravity").execution?.id;

        expect(result(state, "label").output?.data).toContain("Fall: 19.6");

        const runtime = await running(notebook);
        const committed = await Effect.runPromise(
          s.host.commitBinding({
            key: "adjust-1",
            notebookId: notebook.id,
            body: { id: "gravity", runtime_id: runtime.id, revision: 0, value: 10 },
          }),
        );

        expect(committed).toMatchObject({ id: "gravity", revision: 1, value: 10 });
        await until(
          async () =>
            result(await notebook.state(), "label").output?.data.includes(
              "Fall: 20.0",
            ) ?? false,
        );
        state = await notebook.state();
        expect(result(state, "gravity").execution?.id).toBe(bound);
        expect(named(state.variables, "gravity").revision).toEqual({
          execution_id: bound,
          update: 1,
        });
      } finally {
        await s.close();
      }
    });

    it("binds the committed value when the live cell runs again and resets on restart", async () => {
      const s = await open(implementation, { [path("scene")]: file(live) });

      try {
        const notebook = await s.notebook(path("scene"));

        await notebook.start();
        const runtime = await running(notebook);

        await Effect.runPromise(
          s.host.commitBinding({
            key: "adjust-before-run",
            notebookId: notebook.id,
            body: { id: "gravity", runtime_id: runtime.id, revision: 0, value: 5 },
          }),
        );
        await notebook.run("gravity");
        expect(result(await notebook.state(), "label").output?.data).toContain(
          "Fall: 10.0",
        );

        await notebook.restart();
        await notebook.run("gravity");
        expect(result(await notebook.state(), "label").output?.data).toContain(
          "Fall: 19.6",
        );
      } finally {
        await s.close();
      }
    });

    it("keeps a value committed at any moment of its cell's rerun", async () => {
      const s = await open(implementation, { [path("scene")]: file(live) });

      try {
        const notebook = await s.notebook(path("scene"));

        await notebook.start();
        await notebook.run("gravity");
        const runtime = await running(notebook);
        const cell = (await notebook.state()).cells.find(({ id }) => id === "gravity");

        for (let turns = 0; turns < 20; turns++) {
          const value = turns + 1;
          const rerun = await notebook.client.run({
            cells: [{ id: "gravity", etag: cell?.etag ?? "" }],
          });

          await Effect.runPromise(Effect.repeat(Effect.yieldNow, { times: turns * 2 }));
          await Effect.runPromise(
            s.host.commitBinding({
              key: `turn-${turns}`,
              notebookId: notebook.id,
              body: { id: "gravity", runtime_id: runtime.id, revision: turns, value },
            }),
          );
          await notebook.finish(data(rerun).id);
          await until(async () => {
            const { output } = result(await notebook.state(), "label");

            return output?.data.includes(`Fall: ${(value * 2).toFixed(1)}`) ?? false;
          });
          // The revision the stream shows is the one the engine holds.
          const gravity = named((await notebook.state()).variables, "gravity");
          const held = await read(s.url, s.token, notebook.id, gravity);

          expect([held.status, await held.json()]).toEqual([200, value]);
        }
      } finally {
        await s.close();
      }
    });

    it("withdraws a live value once its cell runs without declaring it, until a restart", async () => {
      const s = await open(implementation, { [path("scene")]: file(live) });

      try {
        const notebook = await s.notebook(path("scene"));

        await notebook.start();
        await notebook.run("gravity");
        const runtime = await running(notebook);
        const commit = (key: string, runtimeId: Protocol.RuntimeId) =>
          Effect.runPromise(
            s.host
              .commitBinding({
                key,
                notebookId: notebook.id,
                body: { id: "gravity", runtime_id: runtimeId, revision: 0, value: 10 },
              })
              .pipe(
                Effect.map((binding) => binding.value),
                Effect.catchTag("NotFoundProblem", () => Effect.succeed("not found")),
              ),
          );
        const shown = async () =>
          result(await notebook.state(), "label").output?.data ?? "";

        await notebook.replace("gravity", fixed);
        await notebook.run("gravity");
        expect(await shown()).toContain("Fall: 14.0");
        expect(await commit("late", runtime.id)).toBe("not found");
        expect(await shown()).toContain("Fall: 14.0");

        // A live value declared while the runtime runs binds what its source says.
        await notebook.replace("gravity", live.gravity);
        await notebook.run("gravity");
        expect(await shown()).toContain("Fall: 19.6");
        expect(await commit("early", runtime.id)).toBe("not found");

        await notebook.restart();
        expect(await commit("again", (await running(notebook)).id)).toBe(10);
      } finally {
        await s.close();
      }
    });

    it("withdraws a live value whose cell was deleted, though it never ran", async () => {
      const s = await open(implementation, { [path("scene")]: file(live) });

      try {
        const notebook = await s.notebook(path("scene"));

        await notebook.start();
        const runtime = await running(notebook);
        const cell = (await notebook.state()).cells.find(({ id }) => id === "gravity");

        if (cell === undefined) {
          throw new Error("The document has no live cell");
        }
        await notebook.client.edit([
          { kind: "delete_cell", id: cell.id, base_etag: "*" },
        ]);
        await notebook.run("fall");
        const refused = await Effect.runPromise(
          Effect.flip(
            s.host.commitBinding({
              key: "late",
              notebookId: notebook.id,
              body: { id: "gravity", runtime_id: runtime.id, revision: 0, value: 10 },
            }),
          ),
        );

        expect(refused._tag).toBe("NotFoundProblem");
      } finally {
        await s.close();
      }
    });

    it("bounds what a loop that prints forever sends, and stays interruptible", async () => {
      const s = await open(implementation, {
        [path("loud")]: file({ kept: chain.rate, flood: subject.console.flood }),
        [path("quiet")]: file({ rate: chain.rate }),
      });

      try {
        const loud = await s.notebook(path("loud"));
        const quiet = await s.notebook(path("quiet"));

        await Promise.all([loud.start(), quiet.start()]);
        await loud.run("kept");
        const kept = result(await loud.state(), "kept").execution?.id;
        const flooding = loud.run("flood");
        const printed = async () =>
          Buffer.byteLength(result(await loud.state(), "flood").console);

        await until(async () => (await printed()) >= Console.limit, 20_000);
        // The other document answers while the loop goes on printing.
        expect((await quiet.run("rate")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });

        const handle = await Effect.runPromise(s.host.notebook(loud.id));

        await Effect.runPromise(handle.interrupt("stop"));
        expect((await flooding).state).toMatchObject({
          outcome: { kind: "cancelled" },
        });
        const state = await loud.state();
        const flood = result(state, "flood");
        const entries = state.consoles.filter(
          (item) => item.execution_id === flood.execution?.id,
        );

        expect(flood.console).toMatch(/^(\[1\] "tick"|tick)\n/);
        // The host's own notice about dropped text comes on top of the limit.
        expect(await printed()).toBeLessThan(Console.limit + Console.batch);
        expect(entries.length).toBeLessThan(2000);
        // The namespace survived the interrupt.
        expect(result(state, "kept").execution?.id).toBe(kept);
      } finally {
        await s.close();
      }
    });

    it("restarts under a cell that never ends, whose run is cancelled", async () => {
      const s = await open(implementation, {
        [path("loud")]: file({ rate: chain.rate, flood: subject.console.flood }),
      });

      try {
        const notebook = await s.notebook(path("loud"));

        await notebook.start();
        const flooding = notebook.run("flood");

        await until(
          async () => result(await notebook.state(), "flood").console !== "",
          20_000,
        );
        await notebook.restart();
        expect((await flooding).state).toMatchObject({
          outcome: { kind: "cancelled" },
        });
        expect((await notebook.run("rate")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
      } finally {
        await s.close();
      }
    });

    it("publishes what a cell printed before its result", async () => {
      const s = await open(implementation, {
        [path("once")]: file({ once: subject.console.once }),
      });

      try {
        const notebook = await s.notebook(path("once"));

        await notebook.start();
        for (let run = 0; run < 5; run++) {
          await notebook.run("once");
          const once = result(await notebook.state(), "once");

          expect(once.console).toBe("before\n");
          expect(once.output?.data).toBe("after");
        }
      } finally {
        await s.close();
      }
    });
  });
};
