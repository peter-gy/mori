/**
 * Showing and hiding code, keeping a cell's toolbar clear of the code controls, and
 * changing inputs without moving the page, in the production web build in Chromium:
 * against a JavaScript host with a live value and a SQL host with the DuckDB
 * example's parameter cells.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { implementation as Js } from "@mori/js/host";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Sql, Workspace } from "@mori/sql/host";
import { Effect, Exit, Schema, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
const source = [
  "// @cell speed",
  "const speed = mori.live(3, { min: 0, max: 10, step: 1 });",
  "",
  "// @cell bars",
  'html`<svg width="320" height="120" viewBox="0 0 320 120"><rect width="${speed * 30}" height="120" fill="#36a37c"/></svg>`',
  "",
  "// @cell rows",
  "const rows = Array.from({ length: 40 }, (_, index) => ({ index, value: index * speed }));",
  "",
  "// @cell total",
  "speed * 10",
  "",
  "// @cell venue",
  'const venue = "Conference on Human Factors in Computing Systems";',
  "",
  "// @cell title",
  'const title = mori.live("Proceedings of the Conference on Human Factors in Computing Systems");',
  "",
].join("\n");
/** A notebook whose first cell sits right under the notebook's code controls. */
const hidden = [
  "// @cell base",
  "const base = 3;",
  "",
  '// @cell total {"hide_code":true}',
  "base * 10",
  "",
].join("\n");
/** The layout shifts a rerun may add up to: a few pixels of one small element. */
const threshold = 0.01;
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-stability-"));
  const web = inject("web");
  const notebooks = NodePath.join(directory, "notebooks");
  const databases = NodePath.join(directory, "databases");
  await Promise.all([NodeFs.mkdir(notebooks), NodeFs.mkdir(databases)]);
  await Promise.all([
    ...[1440, 390].map((width) =>
      NodeFs.writeFile(NodePath.join(notebooks, `hidden-${width}.js`), hidden),
    ),
    ...["toggle", "inputs", "fields", "frame"].map((name) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
    FileHost.examples(databases, Sql.examples),
  ]);
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: Js.host({ root: notebooks }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      const sql = yield* serveHost({
        host: Workspace.layer({
          files: [NodePath.join(databases, "ecommerce_analytics.duckdb")],
          pollIntervalMs: 0,
        }),
        port: 0,
        discovery: false,
        name: "mori-sql",
      });
      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "cell-stability-test",
        discover: false,
        hosts: [
          { id: "js", name: "Scripts", url: js.api, token: js.token },
          { id: "sql", name: "Databases", url: sql.api, token: sql.token },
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
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});

/**
 * Opens a notebook from the launcher, runs its stale cells, and waits until every cell
 * is current, so a test measures a notebook whose run has reached the page.
 *
 * Each test opens a notebook no other test opens, so its cells start stale. The button
 * is marked stale once the stream has replayed the notebook and the page knows what to
 * run, and its click waits until the button is enabled.
 */
const run = async (page: Playwright.Page, notebook: RegExp) => {
  await page.goto(launch);
  await page.getByRole("link", { name: notebook }).click();
  const pane = page.getByRole("region", { name: "Notebook view" });
  const button = page.getByRole("button", { name: /^Run (document|stale)/ });
  const current = () =>
    pane
      .getByRole("article")
      .evaluateAll(
        (cells) =>
          cells.length > 0 &&
          cells.every((cell) => cell.getAttribute("data-status") === "current"),
      );
  await expect
    .poll(() => button.getAttribute("data-stale"), { timeout: 30_000 })
    .not.toBeNull();
  await button.click();
  // A two-core CI runner takes several seconds to run every query of a SQL notebook,
  // and a page whose events arrive apart draws them seconds later.
  await expect.poll(current, { timeout: 60_000 }).toBe(true);
  return pane;
};

/**
 * Hands the page each event of its notebook streams in a chunk of its own, 50 ms after
 * the one before. A loaded runner splits the stream this way, and the page then draws
 * between any two events of one change and falls seconds behind a notebook's run.
 */
const spaceEvents = (page: Playwright.Page) =>
  page.addInitScript(`(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      const type = response.headers.get("content-type") ?? "";
      if (!type.startsWith("text/event-stream") || response.body === null) return response;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buffer = "";
      const body = new ReadableStream({
        async pull(controller) {
          for (;;) {
            const end = buffer.indexOf("\\n\\n");
            if (end >= 0) {
              await new Promise((resolve) => setTimeout(resolve, 50));
              controller.enqueue(encoder.encode(buffer.slice(0, end + 2)));
              buffer = buffer.slice(end + 2);
              return;
            }
            const { done, value } = await reader.read();
            if (done) {
              if (buffer) controller.enqueue(encoder.encode(buffer));
              controller.close();
              return;
            }
            buffer += decoder.decode(value, { stream: true });
          }
        },
        cancel: (reason) => reader.cancel(reason),
      });
      return new Response(body, response);
    };
  })()`);

/** Where `locator` draws on the page. */
const box = async (locator: Playwright.Locator) => {
  const bounds = await locator.boundingBox();
  if (bounds === null) {
    throw new Error(`${locator} is not on the page`);
  }
  return bounds;
};

/** How opaque `locator` draws, through every element that fades it. */
const opacity = (locator: Playwright.Locator) =>
  locator.evaluate((node) => {
    let opacity = 1;
    for (let at: Element | null = node; at !== null; at = at.parentElement) {
      opacity *= Number(getComputedStyle(at).opacity);
    }
    return String(opacity);
  });

/** The cell lines `notebook` saved with its settings, by cell name. */
const saved = async (notebook: string) =>
  (await NodeFs.readFile(NodePath.join(directory, "notebooks", notebook), "utf8"))
    .split("\n")
    .filter((line) => line.startsWith("// @cell "));

/**
 * Starts adding up the layout shifts the page reports, and, inside the given cells
 * only, counts the loading placeholders their tables draw, the times their frames load
 * their document again, which blanks them, and every status the cells pass through,
 * from now on.
 */
const watch = async (
  page: Playwright.Page,
  cells: ReadonlyArray<Playwright.Locator>,
) => {
  const handles = await Promise.all(cells.map((cell) => cell.elementHandle()));
  await page.evaluate((nodes) => Reflect.set(window, "watched", nodes), handles);
  await page.evaluate(`(() => {
    const seen = { shift: 0, placeholders: 0, reloads: 0, statuses: [], last: performance.now() };
    window.seen = seen;
    const loaded = new WeakSet(window.watched.flatMap((cell) => [...cell.querySelectorAll("iframe")]));
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        seen.shift += entry.value;
        seen.last = performance.now();
      }
    }).observe({ type: "layout-shift" });
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && window.watched.includes(record.target))
          seen.statuses.push(record.target.getAttribute("data-status"));
        for (const node of record.addedNodes)
          if (node.nodeType === 1) seen.placeholders += node.matches(".relation-loading") ? 1 : node.querySelectorAll(".relation-loading").length;
      }
    });
    for (const cell of window.watched) {
      cell.addEventListener("load", ({ target }) => {
        if (target.tagName !== "IFRAME") return;
        if (loaded.has(target) && !target.hasAttribute("data-incoming")) seen.reloads++;
        loaded.add(target);
      }, true);
      observer.observe(cell, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-status"] });
    }
  })()`);
};

const Seen = Schema.Struct({
  shift: Schema.Number,
  placeholders: Schema.Number,
  reloads: Schema.Number,
  statuses: Schema.Array(Schema.String),
  last: Schema.Number,
});
const seen = async (page: Playwright.Page) =>
  Schema.decodeUnknownSync(Seen)(await page.evaluate("window.seen"));

/**
 * Waits until the page has gone a second without a layout shift, as outputs scrolled
 * into view finish loading, then counts from zero.
 */
const settle = async (page: Playwright.Page) => {
  const quiet = async () =>
    Schema.decodeUnknownSync(Schema.Number)(
      await page.evaluate("performance.now() - window.seen.last"),
    );
  await expect.poll(quiet, { timeout: 15_000 }).toBeGreaterThan(1000);
  await page.evaluate(
    "window.seen.shift = 0; window.seen.placeholders = 0; window.seen.reloads = 0; window.seen.statuses = []",
  );
};

it("shows and hides the code of an executed cell", async () => {
  const page = await browser.newPage();
  try {
    const pane = await run(page, /^toggle\.js/);
    const bars = pane.getByRole("article", { name: "Cell 2: bars" });
    const total = pane.getByRole("article", { name: "Cell 4: total" });
    await bars.locator("iframe").waitFor();
    await expect.poll(() => total.locator(".nb-output").textContent()).toBe("30");

    // A chart folds its code. The eye shows it in this view.
    await expect
      .poll(() => bars.getByRole("textbox", { name: "Code of bars" }).count())
      .toBe(0);
    await bars.hover();
    await bars.getByRole("button", { name: "Show code" }).click();
    await bars.getByRole("textbox", { name: "Code of bars" }).waitFor();
    await bars.getByRole("button", { name: "Hide code" }).click();
    await expect
      .poll(() => bars.getByRole("textbox", { name: "Code of bars" }).count())
      .toBe(0);

    // Hiding a value's code writes hide_code. The eye is the cell's one code control:
    // it stays in view without the pointer, and H on it shows the code again.
    const eye = total.getByRole("button", { name: /\b(Show|Hide) code\b/i });
    const source = total.getByRole("textbox", { name: "Code of total" });
    await total.hover();
    await total.getByRole("button", { name: "Hide code" }).click();
    await expect
      .poll(() => saved("toggle.js"))
      .toContain('// @cell total {"hide_code":true}');
    await expect.poll(() => source.count()).toBe(0);
    await page.mouse.move(1, 1);
    await eye.blur();
    expect(await eye.count()).toBe(1);
    expect(await eye.getAttribute("aria-label")).toBe("Show code");
    expect(await eye.getAttribute("aria-pressed")).toBe("false");
    await expect.poll(() => opacity(eye)).toBe("1");
    await total.getByRole("button", { name: "Actions for total" }).click();
    await page.getByRole("menuitem", { name: "Copy code" }).waitFor();
    expect(await page.getByRole("menuitem", { name: /(Show|Hide) code/ }).count()).toBe(
      0,
    );
    await page.keyboard.press("Escape");
    await eye.focus();
    await page.keyboard.press("h");
    await source.waitFor();
    expect(await eye.getAttribute("aria-label")).toBe("Hide code");
    expect(await eye.getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => saved("toggle.js")).toContain("// @cell total");
    expect(await saved("toggle.js")).not.toContain('// @cell total {"hide_code":true}');
  } finally {
    await page.close();
  }
}, 60_000);

it("shows a cell's toolbar while the pointer is over its frame output", async () => {
  // Desktop Chrome isolates sites and runs a sandboxed frame in a process of its own,
  // where the page loses its hover while the pointer is over the frame.
  const isolated = await Playwright.chromium.launch({
    args: ["--site-per-process", "--enable-features=IsolateSandboxedIframes"],
  });
  try {
    const page = await isolated.newPage({ viewport: { width: 1440, height: 900 } });
    const pane = await run(page, /^frame\.js/);
    const bars = pane.getByRole("article", { name: "Cell 2: bars" });
    const frame = bars.locator("iframe");
    await frame.waitFor();
    const toolbar = bars.getByRole("button", { name: "Show code" });
    const shown = () => opacity(toolbar);

    const bounds = await box(frame);
    const over = () =>
      page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, {
        steps: 4,
      });
    await page.mouse.move(1, 1);
    await expect.poll(shown).toBe("0");
    await over();
    await expect.poll(shown).toBe("1");
    await page.mouse.move(1, 1, { steps: 4 });
    await expect.poll(shown).toBe("0");
    await over();
    await expect.poll(shown).toBe("1");
    await toolbar.click();
    const source = bars.getByRole("textbox", { name: "Code of bars" });
    await source.waitFor();
    // H works on the eye that keeps focus after the click.
    await page.keyboard.press("h");
    await expect.poll(() => source.count()).toBe(0);
  } finally {
    await isolated.close();
  }
}, 60_000);

it.each([
  { width: 1440, touch: false },
  { width: 390, touch: true },
])(
  "keeps a cell's toolbar clear of the code controls at $width px",
  async ({ width, touch }) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      hasTouch: touch,
    });
    try {
      // A narrow top bar folds Run document into its menu, so the run starts wide.
      const pane = await run(page, new RegExp(`^hidden-${width}\\.js`));
      await page.setViewportSize({ width, height: 900 });
      const base = pane.getByRole("article", { name: "Cell 1: base" });
      const total = pane.getByRole("article", { name: "Cell 2: total" });
      await expect
        .poll(() => total.locator(".nb-output").textContent(), { timeout: 15_000 })
        .toBe("30");
      const controls = [pane.getByRole("button", { name: /^(Show|Hide) all code$/ })];

      for (const [cell, name] of [
        [base, "base"],
        [total, "total"],
      ] as const) {
        // A compact window has the tools of the selected cell in a dock at its foot.
        const holder =
          width < 760
            ? pane.getByRole("toolbar", { name: `Actions for ${name}` })
            : cell;
        await (width < 760
          ? cell.getByRole("button", { name, exact: true }).click()
          : cell.hover());
        const tools = [
          holder.getByRole("button", { name: /^(Show|Hide) code$/ }),
          holder.getByRole("button", { name: "Run cell" }),
          holder.getByRole("button", { name: `Actions for ${name}` }),
        ];
        for (const tool of tools) {
          const a = await box(tool);
          if (touch) {
            expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44);
          }
          for (const control of controls) {
            const b = await box(control);
            expect(
              a.x < b.x + b.width &&
                b.x < a.x + a.width &&
                a.y < b.y + b.height &&
                b.y < a.y + a.height,
              `${await tool.getAttribute("aria-label")} of ${name} overlaps ${await control.textContent()}`,
            ).toBe(false);
          }
        }
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("keeps the page still while a live value changes", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    const pane = await run(page, /^inputs\.js/);
    const bars = pane.getByRole("article", { name: "Cell 2: bars" });
    const rows = pane.getByRole("article", { name: "Cell 3: rows" });
    const total = pane.getByRole("article", { name: "Cell 4: total" });
    await bars.locator("iframe").waitFor();
    await expect.poll(() => total.locator(".nb-output").textContent()).toBe("30");
    await rows.scrollIntoViewIfNeeded();
    await watch(page, [bars, rows, total]);
    await settle(page);

    const speed = page
      .getByRole("region", { name: "Inputs view" })
      .getByRole("spinbutton", { name: "speed" });
    for (const value of ["40", "50", "60"]) {
      await speed.focus();
      await page.keyboard.press("ArrowUp");
      await expect.poll(() => total.locator(".nb-output").textContent()).toBe(value);
    }
    await NodeTimers.setTimeout(500);

    const { shift, placeholders, reloads } = await seen(page);
    expect(shift).toBeLessThan(threshold);
    expect(placeholders).toBe(0);
    expect(reloads).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the page still while a SQL parameter changes", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let held = Promise.withResolvers<void>();
  try {
    await spaceEvents(page);
    const pane = await run(page, /^ecommerce_analytics\.duckdb/);
    const retention = pane.getByRole("article", { name: /: retention$/ });
    const output = retention.locator(".nb-output");
    const parameter = pane
      .getByRole("article", { name: /: months_after$/ })
      .getByRole("spinbutton", { name: "months_after" });
    // A table reads its rows once someone is near it.
    await retention.scrollIntoViewIfNeeded();
    await output.locator(".relation-data-row").first().waitFor();
    await watch(page, [retention]);
    await settle(page);

    // A loaded runner answers a rerun's first page well after the new table arrives.
    // The route holds each page query until the test has looked at the retained table.
    let entered = Promise.withResolvers<void>();
    await page.route("**/extensions/mori.relation/**/query", async (route) => {
      entered.resolve();
      await held.promise;
      await route.continue();
    });

    const start = Number(await parameter.inputValue());
    for (const value of [start + 1, start + 2].map(String)) {
      entered = Promise.withResolvers<void>();
      held = Promise.withResolvers<void>();
      await page.evaluate("window.seen.statuses = []");
      await parameter.focus();
      await page.keyboard.press("ArrowUp");
      await expect.poll(() => parameter.inputValue()).toBe(value);

      // The rerun asks for the first page of its new table. Until it arrives, the
      // retention cell keeps showing the rows it had.
      await entered.promise;
      expect(await output.locator(".relation-data-row").count()).toBeGreaterThan(0);
      expect((await seen(page)).placeholders).toBe(0);
      held.resolve();

      // Each step reruns every query that reads months_after, which takes several
      // seconds on a CI runner. The statuses recorded since the key press show that
      // the cell left and came back to current in this rerun.
      await expect
        .poll(
          async () => {
            const { statuses } = await seen(page);
            return (
              statuses.some((status) => status !== "current") &&
              (await retention.getAttribute("data-status")) === "current" &&
              (await output.locator(".relation-scroll[data-stale]").count()) === 0
            );
          },
          { timeout: 30_000 },
        )
        .toBe(true);
    }
    await NodeTimers.setTimeout(500);

    const { shift, placeholders, reloads } = await seen(page);
    expect(shift).toBeLessThan(threshold);
    expect(placeholders).toBe(0);
    expect(reloads).toBe(0);
  } finally {
    held.resolve();
    await page.close();
  }
}, 120_000);

it("shows a long text value whole in the Inputs pane", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await run(page, /^fields\.js/);
    const inputs = page.getByRole("region", { name: "Inputs view" });
    for (const name of ["venue", "title"]) {
      const field = inputs.getByRole("textbox", { name, exact: true });
      await field.waitFor();
      const hidden = await field.evaluate(
        (node) =>
          node.scrollWidth - node.clientWidth + node.scrollHeight - node.clientHeight,
      );
      expect(hidden).toBeLessThanOrEqual(1);
    }
  } finally {
    await page.close();
  }
}, 60_000);
