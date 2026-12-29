import * as Served from "@mori/core/testing/Served";
import * as Relations from "@mori/protocol/Relations";
import * as Mojo from "@mori/mojo/host";
import { describe, expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.mojo];

describe.skipIf(!Served.installed(Mojo.implementation))("%%mojo cells", () => {
  it("hand a list of structs to JavaScript and SQL", async () => {
    const source = await open(
      {
        "falls.mori": document({
          fall: [
            "%%mojo",
            "@fieldwise_init",
            "struct Fall(Copyable, Movable):",
            "    var second: Int",
            "    var meters: Float64",
          ].join("\n"),
          falls: "%%mojo\nvar falls = [Fall(1, 4.5), Fall(2, 18.0)]\nfalls",
          last: "%%js\nconst last = falls.at(-1).meters;",
          far: "%%sql\nSELECT second FROM falls WHERE meters > 10",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("falls.mori");
    const stream = follow(notebook.client);

    try {
      await until(() => stream.state.ready);
      await notebook.start();
      await notebook.run("fall");
      await until(
        () =>
          latest(stream.state, "last").outcome !== undefined &&
          latest(stream.state, "far").outcome !== undefined,
      );
      const shown = latest(stream.state, "falls").output;

      expect(
        Relations.detach(shown ?? null).descriptor?.columns.map(({ name }) => name),
      ).toEqual(["second", "meters"]);
      expect(latest(stream.state, "last").variables[0]?.preview).toBe("18");
      expect(latest(stream.state, "far").output?.data).toMatch(/<td[^>]*>2</);
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);

  it("read a SQL table and a JavaScript object in one run", async () => {
    const source = await open(
      {
        "sales.mori": document({
          sales:
            "%%sql\nSELECT * FROM (VALUES ('cup', 3), ('jug', NULL)) t(item, units)",
          terms: '%%js\nconst terms = { price: 2.5, items: ["cup", "jug"] };',
          total: [
            "%%mojo",
            "var total = 0.0",
            "for sale in sales:",
            "    if sale.item in terms.items:",
            "        total += terms.price * sale.units.or_else(4)",
          ].join("\n"),
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("sales.mori");
    const stream = follow(notebook.client);
    const total = () => latest(stream.state, "total").variables[0]?.preview;

    try {
      await notebook.start();
      await notebook.run("sales", "terms");
      await until(() => total() === "17.5");
      await notebook.replace(
        "terms",
        '%%js\nconst terms = { price: 1, items: ["jug"] };',
      );
      await notebook.run("terms");
      await until(() => total() === "4.0");
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);

  it("count the rows of a SQL table that has none", async () => {
    const source = await open(
      {
        "none.mori": document({
          sales: "%%sql\nSELECT 1 AS units WHERE false",
          count: "%%mojo\nvar count = len(sales)",
          units: "%%mojo\nvar units = 0.0\nfor sale in sales:\n    units += sale.units",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("none.mori");
    const stream = follow(notebook.client);

    try {
      await notebook.start();
      await notebook.run("sales");
      await until(() => latest(stream.state, "count").variables[0]?.preview === "0");
      await notebook.replace("sales", "%%sql\nSELECT 4 AS units");
      await notebook.run("sales");
      await until(() => latest(stream.state, "units").variables[0]?.preview === "4.0");
      expect(latest(stream.state, "count").variables[0]?.preview).toBe("1");
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);

  it("compile against the type a value of another engine has now", async () => {
    const source = await open(
      {
        "size.mori": document({
          size: "%%js\nconst size = 2;",
          twice: "%%mojo\nvar twice = 2.0 * size",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("size.mori");
    const stream = follow(notebook.client);
    const twice = () => latest(stream.state, "twice");

    try {
      await notebook.start();
      await notebook.run("size");
      await until(() => twice().variables[0]?.preview === "4.0");
      await notebook.replace("size", '%%js\nconst size = "large";');
      await notebook.run("size");
      await until(() => twice().outcome?.kind === "failed");
      await notebook.replace("size", "%%js\nconst size = 3;");
      await notebook.run("size");
      await until(() => twice().variables[0]?.preview === "6.0");
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);

  it("place a compile error on its line below the marker", async () => {
    const source = await open(
      {
        "broken.mori": document({
          broken: "%%mojo\nvar fine = 1\nvar bad = nowhere + fine",
          beside: "%%js\nconst beside = 2;",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("broken.mori");
    const stream = follow(notebook.client);

    try {
      await until(
        () => (stream.state.analysis?.cells["broken"]?.diagnostics.length ?? 0) > 0,
      );
      expect(stream.state.analysis?.cells["broken"]?.diagnostics[0]).toMatchObject({
        message: expect.stringContaining("nowhere"),
        range: { start: { line: 2, character: 10 }, end: { line: 2, character: 17 } },
      });
      await notebook.start();
      await notebook.run("broken", "beside");
      await until(() => latest(stream.state, "beside").outcome !== undefined);
      expect(latest(stream.state, "broken").outcome).toMatchObject({ kind: "failed" });
      expect(latest(stream.state, "beside").outcome).toMatchObject({
        kind: "succeeded",
      });
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);
});
