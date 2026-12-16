import { expect, it } from "@effect/vitest";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

const byText = (a: string, b: string) => a.localeCompare(b);

const chain = notebookFile({
  price: "const price = 4;",
  quantity: "const quantity = 3;",
  total: "const total = price * quantity;",
  label: "`Total: ${total}`",
  other: "const other = 'independent';",
});

it("reruns every cell that reads from a cell that runs", async () => {
  const s = await open(implementation, { "chain.js": chain });

  try {
    const notebook = await s.notebook("chain.js");

    await notebook.start();
    const first = await notebook.run("price", "quantity");

    expect(first.state).toMatchObject({ outcome: { kind: "succeeded" } });
    expect(result(await notebook.state(), "label").output?.data).toBe("Total: 12");
    await notebook.replace("price", "const price = 5;");
    await notebook.run("price");
    const state = await notebook.state();

    expect(result(state, "label").output?.data).toBe("Total: 15");
    expect(result(state, "other").execution).toBeUndefined();
    expect(
      state.executions.find((item) => item.cell_id === "total")?.state,
    ).toMatchObject({
      depends_on: {
        price: {
          execution_id: result(state, "price").execution?.id,
          update: 0,
        },
        quantity: { execution_id: result(state, "quantity").execution?.id, update: 0 },
      },
    });
  } finally {
    await s.close();
  }
});

it("runs ancestors whose results are not current before a requested cell", async () => {
  const s = await open(implementation, { "chain.js": chain });

  try {
    const notebook = await s.notebook("chain.js");

    await notebook.start();
    await notebook.run("label");
    let state = await notebook.state();

    expect(state.executions.map((item) => item.cell_id ?? "").toSorted(byText)).toEqual(
      ["label", "price", "quantity", "total"],
    );
    const quantity = result(state, "quantity").execution?.id;

    await notebook.replace("price", "const price = 1;");
    await notebook.run("label");
    state = await notebook.state();
    expect(result(state, "label").output?.data).toBe("Total: 3");
    expect(result(state, "quantity").execution?.id).toBe(quantity);
  } finally {
    await s.close();
  }
});

it("leaves readers outdated when the notebook runs lazily", async () => {
  const s = await open(implementation, { "chain.js": chain }, { onCellChange: "lazy" });

  try {
    const notebook = await s.notebook("chain.js");

    await notebook.start();
    await notebook.run("label");
    const before = result(await notebook.state(), "label").execution?.id;

    await notebook.replace("quantity", "const quantity = 10;");
    await notebook.run("quantity");
    let state = await notebook.state();

    expect(result(state, "label").execution?.id).toBe(before);
    expect(result(state, "label").output?.data).toBe("Total: 12");
    await notebook.run("label");
    state = await notebook.state();
    expect(result(state, "label").output?.data).toBe("Total: 40");
  } finally {
    await s.close();
  }
});

it("forgets the names of a deleted cell", async () => {
  const s = await open(implementation, { "chain.js": chain });

  try {
    const notebook = await s.notebook("chain.js");

    await notebook.start();
    await notebook.run("other");
    await notebook.client.edit([{ kind: "delete_cell", id: "other", base_etag: "*" }]);
    await notebook.run("price");
    expect((await notebook.state()).variables.map((item) => item.name)).not.toContain(
      "other",
    );
    expect((await notebook.execute("other")).state).toMatchObject({
      outcome: { kind: "failed" },
    });
  } finally {
    await s.close();
  }
});

it("forgets a deleted cell's names before the next scratch execution", async () => {
  const s = await open(implementation, { "chain.js": chain });

  try {
    const notebook = await s.notebook("chain.js");

    await notebook.start();
    await notebook.run("other");
    await notebook.client.edit([{ kind: "delete_cell", id: "other", base_etag: "*" }]);
    expect((await notebook.execute("other")).state).toMatchObject({
      outcome: { kind: "failed" },
    });
  } finally {
    await s.close();
  }
});

it("reruns a planned cell whose run was cancelled before it started", async () => {
  const s = await open(implementation, {
    "cancel.js": notebookFile({
      wait: "await new Promise(() => {});",
      seed: "const seed = 1;",
      reader: "const reader = seed + 1;",
    }),
  });

  try {
    const notebook = await s.notebook("cancel.js");

    await notebook.start();
    await notebook.run("seed");
    const submitted = data(
      await notebook.client.run({ cells: [{ id: "wait" }, { id: "seed" }] }),
    );

    await until(async () =>
      (await notebook.state()).executions.some(
        (item) => item.cell_id === "wait" && item.state.status === "running",
      ),
    );
    data(await notebook.client.cancel({ runId: submitted.id }));
    await notebook.finish(submitted.id);
    expect((await notebook.state()).variables.map((item) => item.name)).toEqual([]);
    expect((await notebook.run("reader")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const state = await notebook.state();
    const seed = result(state, "seed");

    expect(seed.outcome).toEqual({ kind: "succeeded" });
    expect(result(state, "reader").execution?.state).toMatchObject({
      depends_on: { seed: { execution_id: seed.execution?.id, update: 0 } },
    });
    expect(state.variables.map((item) => item.name).toSorted(byText)).toEqual([
      "reader",
      "seed",
    ]);
  } finally {
    await s.close();
  }
});

it("outdates the readers of a value scratch code changed in place", async () => {
  const s = await open(
    implementation,
    {
      "mutate.js": notebookFile({
        list: "const list = [1];",
        size: "const size = list.length;",
        label: '"size " + size',
      }),
    },
    { onCellChange: "lazy" },
  );

  try {
    const notebook = await s.notebook("mutate.js");

    await notebook.start();
    await notebook.run("label");
    const scratch = await notebook.execute("list.push(2);\nlist.length");
    let state = await notebook.state();
    const list = state.variables.find((item) => item.name === "list");

    expect(
      state.outputs.find(
        (item) =>
          item.execution_id ===
          state.executions.find((execution) => execution.run_id === scratch.id)?.id,
      )?.media?.data,
    ).toBe("2");
    expect(list).toMatchObject({ preview: "[ 1, 2 ]", revision: { update: 1 } });
    await notebook.run("label");
    state = await notebook.state();
    expect(result(state, "label").output?.data).toBe("size 2");
  } finally {
    await s.close();
  }
});

it("reruns a result that read a name while no cell defined it", async () => {
  const s = await open(
    implementation,
    {
      "guard.js": notebookFile({
        guard: 'const guard = typeof later === "undefined" ? "missing" : later;',
        shown: "guard",
      }),
    },
    { onCellChange: "lazy" },
  );

  try {
    const notebook = await s.notebook("guard.js");

    await notebook.start();
    await notebook.run("shown");
    expect(result(await notebook.state(), "shown").output?.data).toBe("missing");
    expect(result(await notebook.state(), "guard").execution?.state).toMatchObject({
      depends_on: { later: null },
    });
    await notebook.add("later", 'const later = "present";');
    await notebook.run("later");
    await notebook.run("shown");
    expect(result(await notebook.state(), "shown").output?.data).toBe("present");
  } finally {
    await s.close();
  }
});

it("runs the cells between two requested cells when the notebook runs lazily", async () => {
  const s = await open(
    implementation,
    {
      "between.js": notebookFile({
        source: "globalThis.runs = (globalThis.runs ?? 0) + 1;\nconst source = runs;",
        double: "const double = source * 2;",
        last: "double + 1",
      }),
    },
    { onCellChange: "lazy" },
  );

  try {
    const notebook = await s.notebook("between.js");

    await notebook.start();
    await notebook.run("last");
    expect(result(await notebook.state(), "last").output?.data).toBe("3");
    await notebook.run("source", "last");
    const state = await notebook.state();

    expect(result(state, "double").variables[0]?.preview).toBe("4");
    expect(result(state, "last").output?.data).toBe("5");
  } finally {
    await s.close();
  }
});

it("fails every member of a cycle with its own diagnostic", async () => {
  const s = await open(implementation, {
    "cycle.js": notebookFile({
      first: "const first = second + 1;",
      second: "const second = first + 1;",
    }),
  });

  try {
    const notebook = await s.notebook("cycle.js");

    await notebook.start();
    await notebook.run("first");
    const state = await notebook.state();

    for (const id of ["first", "second"]) {
      expect(result(state, id).outcome).toMatchObject({
        kind: "failed",
        error: { kind: "cycle-dependencies" },
      });
    }
  } finally {
    await s.close();
  }
});
