import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Sql, Workspace } from "@mori/sql/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const engines = ["duckdb", "sqlite"] as const;
const databases = { duckdb: "ecommerce_analytics", sqlite: "research_graph" } as const;
/** A relation cell of each example database, which the tests edit as a SQL cell. */
const relations = { duckdb: "Code of shop__orders", sqlite: "Code of papers" } as const;
const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;
/**
 * Drafts of the generated `mo.sql` cell whose code is `code`, each with another query
 * in place of its SQL, keeping the code around it as the host declares the cell.
 */
const wrapper = (code: string) => {
  const head = code.slice(0, code.indexOf('f"""') + 4);
  const tail = code.slice(code.lastIndexOf('"""'));
  return (sql: string) => `${head}\n${sql}\n${tail}`;
};

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-browser-"));
  const web = inject("web");
  const paths = engines.map((engine) =>
    Path.join(directory, `${databases[engine]}.${engine}`),
  );
  await FileHost.examples(directory, Sql.examples);
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const upstream = yield* serveHost({
        host: Workspace.layer({ files: paths, pollIntervalMs: 0 }),
        port: 0,
        discovery: false,
        name: "SQL authoring",
      });
      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "sql-editor-test",
        discover: false,
        hosts: [
          {
            id: "sql",
            name: "SQL authoring",
            url: upstream.api,
            token: upstream.token,
          },
        ],
      });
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

/** Scrolls to the cell the tests edit, since an editor mounts once someone is near it. */
const reach = async (pane: Playwright.Locator, engine: (typeof engines)[number]) => {
  const label = relations[engine].replace("Code of ", "");
  await pane
    .getByRole("article", { name: new RegExp(`: ${label}$`) })
    .scrollIntoViewIfNeeded();
};

/** Whether a request reads a database's schema, not the catalog of a host. */
const isSchema = (path: string) => /\/mori\.sql\/.+\/catalog$/.test(path);

it.each(engines)(
  "completes scoped SQL and session metadata in the %s editor",
  async (engine) => {
    const page = await browser.newPage();
    let catalogReads = 0;
    let scratchRuns = 0;
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (isSchema(path)) {
        catalogReads++;
      }
      if (request.method() === "POST" && path.endsWith("/execute")) {
        scratchRuns++;
      }
    });

    try {
      await page.goto(launch);
      const metadata = page.waitForResponse(
        (response) => isSchema(response.url()) && response.ok(),
      );
      await page
        .getByRole("link", { name: new RegExp(`^${databases[engine]}\\.${engine}`) })
        .click();
      await metadata;
      const pane = page.getByRole("region", { name: "Notebook view" });
      await reach(pane, engine);
      const editor = pane.getByRole("textbox", {
        name: relations[engine],
        exact: true,
      });
      const original = await editor.inputValue();
      const wrap = wrapper(original);
      const completions = page.getByRole("listbox", { name: "SQL completions" });

      const prompt = async (marked: string) => {
        const source = wrap(marked);
        const caret = source.indexOf("¦");
        await editor.fill(source.replace("¦", ""));
        await editor.evaluate((field: HTMLTextAreaElement, position) => {
          field.setSelectionRange(position, position);
        }, caret);
        await editor.press("Control+Space");
      };

      const initialReads = catalogReads;
      await prompt(
        'WITH seed("net amount") AS (SELECT 42), totals AS (SELECT * FROM seed) SELECT d."n¦" FROM (SELECT t.* FROM totals AS t) d',
      );
      await completions.getByRole("option", { name: /^net amount/ }).waitFor();
      await editor.press("Tab");
      const completed = wrap(
        'WITH seed("net amount") AS (SELECT 42), totals AS (SELECT * FROM seed) SELECT d."net amount" FROM (SELECT t.* FROM totals AS t) d',
      );
      expect(await editor.inputValue()).toBe(completed);
      expect(
        await editor.evaluate((field: HTMLTextAreaElement) => field.selectionStart),
      ).toBe(completed.indexOf(" FROM (SELECT"));

      await prompt("WITH totals AS (SELECT 42 AS amount) SELECT * FROM tot¦");
      await completions
        .getByRole("option", { name: /^totals Common table expression/ })
        .waitFor();
      await editor.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      expect(await editor.inputValue()).toContain("FROM tot\n");
      await editor.press("Enter");
      expect(await editor.inputValue()).toContain("FROM totals\n");
      expect(scratchRuns).toBe(0);
      expect(catalogReads).toBe(initialReads);

      const create = 'CREATE TEMP VIEW "session sales" AS SELECT 42 AS "net collected"';
      const draft = wrap(create + ";\nSELECT * FROM missing_relation");
      await editor.fill(draft);
      await editor.evaluate((field: HTMLTextAreaElement, sql) => {
        const start = field.value.indexOf(sql);
        field.setSelectionRange(start, start + sql.length);
      }, create);
      // The run changes the catalog's query key, so the page aborts the catalog read
      // it superseded, and Chromium keeps no body for an aborted response.
      const refreshed = page.waitForResponse(async (response) => {
        if (!isSchema(response.url()) || !response.ok()) {
          return false;
        }
        return response.text().then(
          (text) => text.includes("net collected"),
          () => false,
        );
      });
      await editor.press("Control+Enter");
      await refreshed;
      await prompt('SELECT s."net¦" FROM "session sales" AS s');
      await completions.getByRole("option", { name: /^net collected/ }).waitFor();
      await editor.press("Enter");
      expect(await editor.inputValue()).toBe(
        wrap('SELECT s."net collected" FROM "session sales" AS s'),
      );
      expect(scratchRuns).toBe(1);

      const typed = await editor.inputValue();
      await page.reload();
      await expect.poll(() => editor.inputValue()).toBe(typed);
      await editor.press("Escape");
      await expect.poll(() => editor.inputValue()).toBe(original);
    } finally {
      await page.close();
    }
  },
  30_000,
);

const selectSql = async (
  editor: Playwright.Locator,
  wrap: (sql: string) => string,
  sql: string,
) => {
  await editor.fill(wrap(sql));
  await editor.evaluate((field: HTMLTextAreaElement, selection) => {
    const start = field.value.indexOf(selection);
    field.setSelectionRange(start, start + selection.length);
  }, sql);
  await editor.press("Control+Enter");
};

const openEditor = async (page: Playwright.Page, engine: (typeof engines)[number]) => {
  await page.goto(launch);
  await page
    .getByRole("link", { name: new RegExp(`^${databases[engine]}\\.${engine}`) })
    .click();
  const pane = page.getByRole("region", { name: "Notebook view" });
  await reach(pane, engine);
  const editor = pane.getByRole("textbox", {
    name: relations[engine],
    exact: true,
  });
  await editor.waitFor();
  return { pane, editor, wrap: wrapper(await editor.inputValue()) };
};

it.each(engines)(
  "shows completed, rejected, and cancelled selections in the %s notebook",
  async (engine) => {
    const page = await browser.newPage();
    try {
      const { pane, editor, wrap } = await openEditor(page, engine);
      const original = await editor.inputValue();
      if (engine === "sqlite") {
        expect(await pane.getByRole("button", { name: "Live preview" }).count()).toBe(
          0,
        );
      }
      const result = pane.getByRole("region", { name: "Selected SQL result" });
      const canCancel = result.getByRole("button", { name: "Cancel", exact: true });

      await selectSql(editor, wrap, "SELECT 12345 AS picked_value");
      await result.getByText("12,345", { exact: true }).waitFor();
      expect(await canCancel.count()).toBe(0);

      await selectSql(editor, wrap, "CREATE TABLE denied_selection(i INTEGER)");
      await result
        .getByText(/Persistent changes require a read-write workspace/)
        .waitFor();
      expect(await canCancel.count()).toBe(0);

      await page.route("**/runtime/execute", (route) =>
        route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          json: {
            type: "urn:marimo:problem:forbidden",
            title: "Forbidden",
            status: 403,
            detail: "This notebook refuses scratch requests.",
          },
        }),
      );
      await selectSql(editor, wrap, "SELECT 54321");
      await result.getByText("This notebook refuses scratch requests.").waitFor();
      expect(await canCancel.count()).toBe(0);
      await page.unroute("**/runtime/execute");

      const longQuery =
        engine === "duckdb"
          ? "SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)"
          : "WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM seq WHERE i < 999999999) SELECT sum(i) FROM seq";
      await selectSql(editor, wrap, longQuery);
      await canCancel.click();
      await result.getByText("Cancelled", { exact: true }).waitFor();
      expect(await canCancel.count()).toBe(0);
      await result.getByRole("button", { name: "Dismiss" }).click();
      expect(await result.count()).toBe(0);
      const typed = await editor.inputValue();
      await page.reload();
      await expect.poll(() => editor.inputValue()).toBe(typed);
      await editor.press("Escape");
      await expect.poll(() => editor.inputValue()).toBe(original);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("shows that a selected result expired after the filtered stream reconnects", async () => {
  const page = await browser.newPage();
  const receipt = Promise.withResolvers<unknown>();
  const replay = Promise.withResolvers<void>();
  let connections = 0;
  try {
    const { pane, editor, wrap } = await openEditor(page, "duckdb");
    const result = pane.getByRole("region", { name: "Selected SQL result" });
    await page.route("**/runtime/execute", async (route) => {
      const response = await route.fetch();
      const actual: unknown = await response.json();
      if (typeof actual !== "object" || actual === null || !("id" in actual)) {
        throw new Error("Expected the host to return a run receipt");
      }
      // The notebook's shared stream never saw this receipt. The filtered stream
      // supplies its progress, then resets after the host evicts the result.
      const run = { ...actual, id: "run-test-evicted" };
      receipt.resolve(run);
      await route.fulfill({ response, json: run });
    });
    await page.route(
      (url) => url.pathname.endsWith("/events") && url.searchParams.has("run_id"),
      async (route) => {
        connections += 1;
        if (connections === 1) {
          const run = await receipt.promise;
          await route.fulfill({
            contentType: "text/event-stream",
            body: `event: run\ndata: ${JSON.stringify({ run })}\n\nid: initial\nevent: ready\ndata: {}\n\n`,
          });
        } else {
          await replay.promise;
          await route.fulfill({
            contentType: "text/event-stream",
            body: "event: reset\ndata: {}\n\nid: resumed\nevent: ready\ndata: {}\n\n",
          });
        }
      },
    );
    await selectSql(editor, wrap, "SELECT 67890");
    await result.getByText("Connecting to the SQL run…").waitFor();
    await expect.poll(() => connections).toBe(2);
    expect(
      await result.getByRole("button", { name: "Cancel", exact: true }).count(),
    ).toBe(0);
    replay.resolve();
    await result.getByText("Result is no longer available.").waitFor();
    expect(
      await result.getByRole("button", { name: "Cancel", exact: true }).count(),
    ).toBe(0);
    await result.getByRole("button", { name: "Dismiss" }).click();
    expect(await result.count()).toBe(0);
  } finally {
    receipt.resolve(null);
    replay.resolve();
    await page.close();
  }
}, 30_000);

it("previews the latest opted-in DuckDB draft and keeps edits out of the notebook", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const submitted: Array<string> = [];
  let mutations = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/preview")) {
      submitted.push(request.postData() ?? "");
    } else if (
      request.method() !== "GET" &&
      (/\/(execute|edit|save|runs)$/.test(path) || request.method() === "PATCH")
    ) {
      mutations += 1;
    }
  });
  try {
    const { pane, editor, wrap } = await openEditor(page, "duckdb");
    const original = await editor.inputValue();
    const toggle = pane
      .getByRole("article")
      .filter({
        has: page.getByRole("textbox", { name: relations.duckdb, exact: true }),
      })
      .getByRole("button", { name: "Live preview", exact: true });
    const panel = pane.getByRole("region", { name: "Live SQL preview" });
    const result = panel.locator("iframe").contentFrame();
    await editor.fill(wrap("SELECT 111 AS amount"));
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    expect(await panel.count()).toBe(0);
    expect(submitted).toEqual([]);

    await editor.press("Control+Shift+Period");
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    await editor.fill(wrap("SELECT 222 AS amount"));
    await editor.fill(wrap("WITH n AS (SELECT 333 AS amount) SELECT amount FROM n"));
    await result.getByRole("cell", { name: "333", exact: true }).waitFor();
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toContain("333");

    const requested = page.waitForRequest((request) =>
      request.url().endsWith("/preview"),
    );
    await editor.fill(
      wrap("SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)"),
    );
    await requested;
    await editor.fill(wrap("FROM (VALUES (444)) AS n(amount)"));
    await result.getByRole("cell", { name: "444", exact: true }).waitFor();

    await editor.fill(wrap("/* draft */ CREATE TABLE denied_live(n INTEGER)"));
    await panel
      .getByText("Live preview requires a single read-only DuckDB query.")
      .waitFor();
    expect(await result.getByRole("cell", { name: "444", exact: true }).count()).toBe(
      0,
    );

    await editor.press("Control+Period");
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    const count = submitted.length;
    await editor.fill(wrap("SELECT 555 AS amount"));
    await page.reload();
    await expect.poll(() => editor.inputValue()).toBe(wrap("SELECT 555 AS amount"));
    await editor.press("Escape");
    await expect.poll(() => editor.inputValue()).toBe(original);
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    expect(submitted).toHaveLength(count);
    expect(mutations).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);
