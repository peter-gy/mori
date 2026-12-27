import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.r];

it("hands SQL tables into R for modeling and ggplot2, then returns R tables to SQL and JS", async () => {
  const source = await open(
    {
      "sales.mori": document({
        sales:
          "%%sql\nSELECT * FROM (VALUES ('north', 120), ('south', 80), ('east', 150)) AS t(region, units)",
        shares: [
          "%%r",
          "shares <- data.frame(",
          "  region = sales$region,",
          "  share = round(sales$units / sum(sales$units), 4)",
          ")",
          "shares",
        ].join("\n"),
        chart: [
          "%%r",
          "ggplot2::ggplot(shares, ggplot2::aes(x = region, y = share, fill = region)) +",
          "  ggplot2::geom_col() +",
          "  scale_fill_mori() +",
          '  ggplot2::labs(title = "Share by region", alt = "Bar chart of regional shares") +',
          "  theme_mori()",
        ].join("\n"),
        top: "%%js\nconst top = shares.reduce((a, b) => (a.share > b.share ? a : b)).region;",
        ranked: "%%sql\nSELECT region FROM shares ORDER BY share DESC",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("sales.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("sales");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(
      () =>
        latest(stream.state, "top").outcome !== undefined &&
        latest(stream.state, "ranked").outcome !== undefined &&
        latest(stream.state, "chart").outcome !== undefined,
    );
    expect(latest(stream.state, "chart").output).toMatchObject({
      mimetype: "image/svg+xml",
    });
    expect(latest(stream.state, "chart").output?.data).toContain(
      "<title>Bar chart of regional shares</title>",
    );
    expect(latest(stream.state, "chart").output?.data).toContain(
      "@media (prefers-color-scheme: dark)",
    );
    expect(latest(stream.state, "top").variables[0]?.preview).toBe("'east'");
    expect(latest(stream.state, "ranked").outcome).toMatchObject({ kind: "succeeded" });
    expect(latest(stream.state, "shares").variables[0]).toMatchObject({
      name: "shares",
      type: "data.frame",
    });
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("runs cells that share a file in document order, though no name connects them", async () => {
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-file-"));
  const path = JSON.stringify(NodePath.join(directory, "shared.txt"));
  const writes = (name: string, text: string) =>
    `%%js\nconst ${name} = process.getBuiltinModule("node:fs").writeFileSync(${path}, "${text}\\n");`;
  const source = await open(
    {
      "shared.mori": document({
        write: writes("first", "first"),
        read: `%%r\nfound <- readLines(${path})\nfound`,
        again: writes("second", "second"),
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("shared.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("write", "read", "again");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(() => latest(stream.state, "read").variables.length > 0);
    expect(latest(stream.state, "read").variables[0]?.preview).toContain("first");
    expect(await NodeFs.readFile(NodePath.join(directory, "shared.txt"), "utf8")).toBe(
      "second\n",
    );
  } finally {
    stream.close();
    await source.close();
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
}, 60_000);

it("runs trials.mori across DuckDB, R, and Lua", async () => {
  const trials = await NodeFs.readFile(
    NodePath.resolve(import.meta.dirname, "../../../examples/compose/trials.mori"),
    "utf8",
  );
  const source = await open(
    { "trials.mori": trials },
    { engines: [Engines.sql, Engines.r, Engines.lua] },
  );
  const notebook = await source.notebook("trials.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();

    const cells = [...stream.state.cells.keys()];
    const run = await notebook.run(...cells);

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(() =>
      cells.every((id) => latest(stream.state, id).outcome !== undefined),
    );
    for (const id of cells) {
      expect({ id, outcome: latest(stream.state, id).outcome }).toEqual({
        id,
        outcome: { kind: "succeeded" },
      });
    }
    expect(latest(stream.state, "forest").output?.data).toContain(
      "<title>Forest plot of the drug&#39;s effect on systolic blood pressure",
    );
    expect(latest(stream.state, "pressure").output?.data).toContain(
      "Animated dot plot of 204 patients",
    );
  } finally {
    stream.close();
    await source.close();
  }
}, 90_000);

it("reads another engine's value by name and leaves R's calls to R's functions", async () => {
  const source = await open(
    {
      "names.mori": document({
        canvas: "%%lua\nlocal c = draw.canvas(120, 60)\nc",
        n: "%%lua\nlocal n = 4",
        total: "%%r\ntotal <- sum(c(10, 20, 30))\ntotal",
        counted: [
          "%%r",
          "library(dplyr)",
          "counted <- summarise(data.frame(x = 1:3), k = n())$k + n",
          "counted",
        ].join("\n"),
      }),
    },
    { engines: [Engines.lua, Engines.r] },
  );
  const notebook = await source.notebook("names.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("canvas", "n", "total", "counted");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(() =>
      ["total", "counted"].every(
        (id) => latest(stream.state, id).outcome !== undefined,
      ),
    );
    expect(latest(stream.state, "total").output?.data).toBe("60");
    expect(latest(stream.state, "counted").output?.data).toBe("7");
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("round-trips records and scalars between Lua and R", async () => {
  const source = await open(
    {
      "scores.mori": document({
        scores:
          "%%lua\nlocal scores = { { name = 'ada', score = 3.5 }, { name = 'bo', score = 5 }, { name = 'cy', score = 4 } }",
        ranked: [
          "%%r",
          "ranked <- scores[order(-scores$score), ]",
          "ranked$rank <- seq_len(nrow(ranked))",
          "best <- max(scores$score)",
          "ranked",
        ].join("\n"),
        podium:
          "%%lua\nlocal podium = ranked[1].name .. ' ranks ' .. ranked[1].rank .. ' of ' .. #ranked .. ' with ' .. best\npodium",
      }),
    },
    { engines: [Engines.lua, Engines.r] },
  );
  const notebook = await source.notebook("scores.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("scores", "ranked", "podium");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(() => latest(stream.state, "podium").outcome !== undefined);
    expect(latest(stream.state, "podium").output?.data).toBe("bo ranks 1 of 3 with 5");
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

const checkout = process.env["MARIMO_CHECKOUT"];

describe.skipIf(checkout === undefined)("with Python", () => {
  it("round-trips records and objects between Python and R", async () => {
    const source = await open(
      {
        "prices.mori": document({
          prices: [
            "%%python",
            "prices = [{'item': 'tea', 'eur': 3.5}, {'item': 'cake', 'eur': 4.0}]",
            "config = {'tax': 0.2}",
          ].join("\n"),
          taxed: "%%r\ntaxed <- dplyr::mutate(prices, gross = eur * (1 + config$tax))",
          total:
            "%%python\ntotal = round(sum(row['gross'] for row in taxed), 2)\ntotal",
        }),
      },
      { engines: [Engines.python, Engines.r], python: { checkout: checkout ?? "" } },
    );
    const notebook = await source.notebook("prices.mori");
    const stream = follow(notebook.client);

    try {
      await until(() => stream.state.ready);
      await notebook.start();
      const run = await notebook.run("prices", "taxed", "total");

      expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
      await until(() => latest(stream.state, "total").outcome !== undefined);
      expect(latest(stream.state, "taxed").variables[0]).toMatchObject({
        name: "taxed",
        type: "data.frame",
      });
      expect(latest(stream.state, "total").output?.data).toContain("9.0");
    } finally {
      stream.close();
      await source.close();
    }
  }, 120_000);
});
