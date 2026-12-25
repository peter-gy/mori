import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { Client } from "@mori/clients/Client";
import * as Host from "@mori/core/Host";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Sql, Workspace } from "@mori/sql/host";
import { Effect, Exit, Layer, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scenarios = [
  { engine: "duckdb", database: "ecommerce_analytics", width: 1440, height: 900 },
  { engine: "sqlite", database: "research_graph", width: 390, height: 844 },
] as const;
const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;
const resultCell = "inspect-skewed";
const revise = new Map<string, () => Promise<void>>();
const extras = Array.from({ length: 28 }, (_, i) => "extra_" + i);
const fixture = `
  CREATE TABLE skewed (id INTEGER PRIMARY KEY, metric INTEGER, label VARCHAR, ${extras.map((name) => name + " INTEGER").join(", ")});
  INSERT INTO skewed
  WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i < 149)
  SELECT i, CASE WHEN i < 100 THEN i WHEN i < 120 THEN -500 ELSE 1000 END,
    CASE WHEN i < 100 THEN 'head' WHEN i < 120 THEN NULL ELSE 'tail' END,
    ${extras.map(() => "i").join(", ")}
  FROM seq;
  CREATE VIEW skewed_view AS SELECT * FROM skewed;
`;

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-catalog-browser-"));
  const web = inject("web");
  const paths = scenarios.map(({ engine, database }) =>
    Path.join(directory, `${database}.${engine}`),
  );
  await FileHost.examples(directory, Sql.examples);
  const { host } = await Effect.runPromise(
    Workspace.make({ files: paths, readWrite: true, pollIntervalMs: 0 }).pipe(
      Scope.provide(scope),
    ),
  );
  const upstream = await Effect.runPromise(
    serveHost({
      host: Layer.succeed(Host.Service, host),
      port: 0,
      discovery: false,
      name: "Catalog",
    }).pipe(Scope.provide(scope)),
  );
  const client = new Client(upstream.api, { token: upstream.token });
  const events = client.events({ kinds: ["notebook"] });
  const ids = await new Promise<Array<string>>((resolve, reject) => {
    const seen: Array<string> = [];
    events.subscribe((event) => {
      if (event.event === "notebook") {
        seen.push(event.data.notebook.id);
      } else if (event.event === "ready") {
        events.close();
        resolve(seen);
      }
    }, reject);
  });
  expect(ids).toHaveLength(scenarios.length);
  for (const id of ids) {
    const handle = await Effect.runPromise(host.notebook(id));
    const notebook = client.notebook(id);
    const runtime = await notebook.start();
    if (!runtime.ok) {
      throw new Error(runtime.problem.title);
    }
    await Effect.runPromise(handle.awaitRuntime(runtime.data.id));
    const execute = async (code: string) => {
      const run = await notebook.execute({ code });
      if (!run.ok) {
        throw new Error(run.problem.title);
      }
      expect(
        (await Effect.runPromise(handle.awaitRun(run.data.id)))?.state,
      ).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    };
    const runResult = async () => {
      const run = await notebook.run({ cells: [{ id: resultCell }] });
      if (!run.ok) {
        throw new Error(run.problem.title);
      }
      expect(
        (await Effect.runPromise(handle.awaitRun(run.data.id)))?.state,
      ).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    };
    await execute(fixture);
    const edit = await notebook.edit([
      {
        kind: "create_cell",
        cell: {
          id: resultCell,
          code: 'result = mo.sql(f"""\nSELECT * FROM skewed;\n""")',
        },
      },
    ]);
    expect(edit.ok).toBe(true);
    await runResult();
    revise.set(id, async () => {
      await execute("UPDATE skewed SET metric = 2000 WHERE id >= 120;");
      await runResult();
    });
  }
  const served = await Effect.runPromise(
    Web.serve({
      port: 0,
      web,
      launchKey: "catalog-overview-test",
      discover: false,
      hosts: [{ id: "sql", name: "Catalog", url: upstream.api, token: upstream.token }],
    }).pipe(Scope.provide(scope)),
  );
  launch = served.open;
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await Fs.rm(directory, { recursive: true, force: true });
  }
});

function isCatalogRead(request: Playwright.Request) {
  return (
    request.method() === "POST" &&
    new URL(request.url()).pathname.endsWith("/catalog/query")
  );
}

it.each(scenarios)(
  "summarizes the full $engine view and browses its columns at $width px",
  async ({ engine, database: file, width, height }) => {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(8000);
    const reads: Array<Playwright.Request> = [];
    page.on("request", (request) => {
      if (isCatalogRead(request)) {
        reads.push(request);
      }
    });

    try {
      await page.goto(launch);
      await page
        .getByRole("link", { name: new RegExp(`^${file}\\.${engine}`) })
        .click();
      const workspace = new URL(page.url());
      workspace.searchParams.set("panes", "database");
      await page.goto(workspace.toString());
      const database = page.getByRole("region", { name: "Database view" });
      const started = performance.now();
      await database.getByRole("button", { name: /skewed_view/ }).click();
      // Choosing a relation shows its rows as a live catalog relation.
      const full = database.getByRole("region", {
        name: "Table output for skewed_view",
      });
      await full.getByText(/of 150 rows/).waitFor();
      // data_query (`table`) addresses retained execution tables, so workspace_read omits catalog relations.
      expect(await full.getAttribute("data-relation-query")).toBeNull();
      // The table mounts the rows that fit, also on a phone that turns on its side.
      const mounted = () => full.getByRole("row").count();
      expect(await mounted()).toBeLessThan(80);
      if (width < height) {
        await page.setViewportSize({ width: height, height: width });
        await full.getByText(/^1–\d+ of 150 rows$/).waitFor();
        expect(await mounted()).toBeLessThan(40);
        await page.setViewportSize({ width, height });
      }

      // A header names its column and type, and describes the summary under its bars.
      const metric = full.getByRole("columnheader", { name: "metric, INTEGER" });
      // Header distributions load as their columns scroll into view.
      await full
        .getByRole("button", { name: "Sort by metric" })
        .scrollIntoViewIfNeeded();
      await expect
        .poll(() => metric.getAttribute("aria-description"))
        .toBe("-500 – 1,000");
      const profileReads = reads.filter((request) =>
        request.postData()?.includes('"kind":"profile"'),
      );
      expect(profileReads.length).toBeGreaterThan(0);
      expect(profileReads.length).toBeLessThan(10);
      const firstProfileMs = performance.now() - started;
      const initialReads = [...reads];

      await full
        .getByRole("button", { name: "Column metric: summary and filters" })
        .click();
      const panel = full.getByRole("dialog", { name: "Column metric" });
      // The panel's histogram draws its minimum and maximum at either end.
      await expect
        .poll(() =>
          panel
            .getByRole("group", { name: "Distribution of metric" })
            .getAttribute("aria-description"),
        )
        .toBe("-500 – 1,000");
      await panel
        .getByRole("button", { name: "Filter metric: 850 – 1,000, 30 rows" })
        .click();
      await full.getByText(/of 30 rows · 150 total/).waitFor();
      await expect.poll(() => metric.getAttribute("aria-description")).toBe("1,000");
      await page.keyboard.press("Escape");
      await expect.poll(() => panel.count()).toBe(0);
      // A bar's bounds read as one range and leave together.
      await full
        .getByRole("button", { name: "Remove filter metric 850 – 1000" })
        .click();
      await full.getByText(/of 150 rows/).waitFor();

      const lastColumn = full.getByRole("columnheader", { name: "extra_27, INTEGER" });
      // A wide table draws the columns in view. End brings the last one with its summary.
      const grid = full.getByRole("grid");
      expect(await lastColumn.count()).toBe(0);
      await grid.focus();
      await grid.press("ArrowDown");
      await grid.press("End");
      await expect
        .poll(() => lastColumn.getAttribute("aria-description"))
        .toBe("0 – 149");
      await grid.press("ControlOrMeta+End");
      await full.getByRole("gridcell", { name: "149", exact: true }).first().waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        width,
      );

      // Columns and Definition sit one tab away, however many rows the relation has.
      await database.getByRole("tab", { name: /^Columns/ }).click();
      const columnsPanel = database.getByRole("tabpanel");
      await columnsPanel
        .getByRole("rowheader", { name: "extra_27", exact: true })
        .waitFor();
      await expect.poll(() => full.isVisible()).toBe(false);
      await database.getByRole("tab", { name: "Definition" }).click();
      await database
        .getByRole("tabpanel")
        .getByText(/CREATE VIEW/)
        .waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        width,
      );
      // A long definition wraps inside the pane rather than widening it.
      expect(
        await database.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBe(0);
      await database.getByRole("tab", { name: "Data" }).click();
      await full.getByText(/of 150 rows/).waitFor();

      await database.getByRole("button", { name: "Preview rows", exact: true }).click();
      const preview = database.getByRole("region", {
        name: "Preview · first 100 rows",
      });
      await preview.getByText(/of 100 rows/).waitFor();
      expect(await full.count()).toBe(0);
      await preview.getByRole("button", { name: "Dismiss" }).click();
      await full.getByText(/of 150 rows/).waitFor();
      const output = process.env.MORI_CATALOG_EVIDENCE;
      if (output) {
        await grid.evaluate((node) => {
          node.scrollLeft = 0;
        });
        await expect
          .poll(() => metric.getAttribute("aria-description"))
          .toBe("-500 – 1,000");
        await page.screenshot({
          path: Path.join(output, `catalog-${engine}-${width}.png`),
        });
        const measured = await Promise.all(
          initialReads.map(async (request) => {
            const response = await request.response();
            return {
              profile: request.postData()?.includes('"kind":"profile"') ?? false,
              bytes: response?.ok() ? (await response.body()).byteLength : 0,
              timeMs: request.timing().responseEnd,
            };
          }),
        );
        await Fs.writeFile(
          Path.join(output, `catalog-${engine}-${width}.json`),
          JSON.stringify(
            {
              engine,
              width,
              firstProfileMs,
              initialReads: measured,
            },
            null,
            2,
          ),
        );
      }

      const { promise: gate, resolve: release } = Promise.withResolvers<void>();
      const delayedProfile = (request: Playwright.Request) =>
        isCatalogRead(request) &&
        request.postData()?.includes('"kind":"profile"') === true &&
        request.postData()?.includes('"search":"tail"') === true;
      await page.route("**/mori.sql/notebooks/*/catalog/query", async (route) => {
        if (delayedProfile(route.request())) {
          await gate;
          await route.abort().catch(() => undefined);
        } else {
          await route.continue();
        }
      });
      try {
        const startedProfile = page.waitForRequest(delayedProfile);
        await full.getByRole("button", { name: "Search rows" }).click();
        await full.getByRole("searchbox", { name: "Search rows" }).fill("tail");
        const request = await startedProfile;
        const cancelled = page.waitForEvent(
          "requestfailed",
          (failed) => failed === request,
        );
        // A narrow pane shows the relation in the list's place, and Back leads to the list.
        if (await database.getByRole("button", { name: "All relations" }).isVisible()) {
          await page.goBack();
          const row = database.getByRole("button", { name: /skewed_view/ });
          await expect
            .poll(() => row.evaluate((node) => node === document.activeElement))
            .toBe(true);
        }
        await database.getByRole("button", { name: /^skewed\s*table$/ }).click();
        expect((await cancelled).failure()?.errorText).toMatch(/abort|cancel/i);
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }

      const notebookId = workspace.pathname.split("/").at(-1);
      const rerun = notebookId === undefined ? undefined : revise.get(notebookId);
      if (rerun === undefined) {
        throw new Error("Expected the fixture notebook");
      }
      workspace.searchParams.set("panes", "results");
      workspace.searchParams.set("cell", resultCell);
      await page.goto(workspace.toString());
      const results = page.getByRole("region", { name: "Results view" });
      const summary = results.getByRole("button", {
        name: "Column metric: summary and filters",
      });
      const resultPanel = results.getByRole("dialog", { name: "Column metric" });
      const range = () =>
        resultPanel
          .getByRole("group", { name: "Distribution of metric" })
          .getAttribute("aria-description");
      await summary.click();
      await expect.poll(range).toBe("-500 – 1,000");
      await rerun();
      // A rerun with the same columns keeps the grid and its open panel, which
      // follows the new result.
      await expect.poll(range).toBe("-500 – 2,000");
    } finally {
      await page.close();
    }
  },
  30_000,
);
