/**
 * The notebook on a phone, in the production web build in Chromium against a JavaScript
 * and a SQL host: a long document that mounts only what a reader reaches, targets a finger can
 * hit, a dock that keeps the keyboard open, and tables under a finger.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Js } from "@mori/js/host";
import { implementation as Sql, Workspace } from "@mori/sql/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
const cells = 120;
const long = Array.from(
  { length: cells },
  (_, index) => `// @cell c${index}\nconst c${index} = ${index};\n`,
).join("\n");
const short = [
  "// @cell first",
  "const first = 1;",
  "",
  "// @cell second",
  "const second = 2;",
  "",
].join("\n");
/** A value to slide, one to switch, and a number to step. */
const live = [
  "// @cell level",
  "const level = mori.live(3, { min: 0, max: 10, step: 1 });",
  "",
  "// @cell loud",
  "const loud = mori.live(true);",
  "",
  "// @cell size",
  "const size = 4;",
  "",
].join("\n");
/** A cell higher than a phone, between two short ones. */
const tall = [
  "// @cell before",
  "const before = 1;",
  "",
  "// @cell tall",
  ...Array.from({ length: 60 }, (_, index) => `const line${index} = ${index};`),
  "",
  "// @cell after",
  "const after = 2;",
  "",
].join("\n");
/** HTML outputs, which wait in frames until someone is near them. */
const pictures = Array.from(
  { length: 12 },
  (_, index) =>
    `// @cell picture${index}\nhtml\`<svg width="300" height="200"><rect width="${100 + index}" height="200"/></svg>\`;\n`,
).join("\n");
/** Cells with empty lines between their statements, more than a phone shows at once. */
const spaced = Array.from({ length: 16 }, (_, index) =>
  [
    `// @cell s${index}`,
    `const a${index} = "text ${index}";`,
    "",
    `const b${index} = a${index}.length * ${index};`,
    "",
    "",
    `const c${index} = b${index} + 1;`,
    "",
  ].join("\n"),
).join("\n");
/** A table with far more columns than a phone shows, whose first row counts them. */
const wide = [
  "// @cell wide",
  "Array.from({ length: 200 }, (_, row) =>",
  "  Object.fromEntries(",
  "    Array.from({ length: 100 }, (_, column) => [`col_${column}`, row * 1000 + column]),",
  "  ),",
  ");",
  "",
].join("\n");
/** Cells with names longer than a phone is wide: one fails, one gets skipped. */
const named = [
  "// @cell a_cell_that_fails_with_a_name_longer_than_a_phone_is_wide",
  "const a_cell_that_fails_with_a_name_longer_than_a_phone_is_wide = missing.value;",
  "",
  "// @cell a_cell_that_reads_it_with_a_name_longer_than_a_phone_is_wide",
  "a_cell_that_fails_with_a_name_longer_than_a_phone_is_wide + 1;",
  "",
].join("\n");
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-touch-"));
  const web = inject("web");
  const notebooks = NodePath.join(directory, "notebooks");
  const databases = NodePath.join(directory, "databases");
  await Promise.all([NodeFs.mkdir(notebooks), NodeFs.mkdir(databases)]);
  await FileHost.examples(databases, Sql.examples);
  await Promise.all(
    Object.entries({
      long,
      dock: short,
      targets: short,
      caret: tall,
      live,
      pictures,
      named,
      wide,
      spaced,
    }).map(([name, source]) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
  );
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
        launchKey: "notebook-touch-test",
        discover: false,
        hosts: [
          { id: "js", name: "Cells", url: js.api, token: js.token },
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

/** Opens `notebook` on a phone and hands its page to `visit`. */
const onPhone = async (
  notebook: string,
  visit: (page: Playwright.Page) => Promise<void>,
  engine = browser,
) => {
  const context = await engine.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(launch);
    await page.getByRole("link", { name: new RegExp(notebook) }).tap();
    await page.getByRole("article").first().waitFor();
    await visit(page);
  } finally {
    await context.close();
  }
};

it(
  "shortens a long name before the word for a cell's state",
  () =>
    onPhone("named", async (page) => {
      const states = page.locator(".nb-caption .nb-status");
      const whole = () =>
        states.evaluateAll((nodes) =>
          nodes.map((node) => {
            const { left, right } = node.getBoundingClientRect();
            const cut = node.scrollWidth > node.clientWidth + 1;
            return [node.textContent, !cut && left >= 0 && right <= innerWidth];
          }),
        );
      await expect.poll(whole).toEqual([
        ["not run", true],
        ["not run", true],
      ]);
      await page
        .getByRole("button", { name: /^Run(?!s|time)/ })
        .first()
        .tap();
      await expect.poll(whole, { timeout: 30_000 }).toEqual([
        ["failed", true],
        ["skipped", true],
      ]);
    }),
  60_000,
);

it("mounts the editors a reader reaches, and keeps the rest as text", () =>
  onPhone("long", async (page) => {
    const editors = page.locator("textarea.md-code-input");
    await expect.poll(() => page.getByRole("article").count()).toBe(cells);
    // Searching the page finds code the browser has not drawn.
    expect(await page.evaluate('window.find("const c119 = 119;")')).toBe(true);
    await page.evaluate("getSelection().removeAllRanges()");
    await page.locator(".pane-body").evaluate((pane) => {
      pane.scrollTop = 0;
    });
    expect(await editors.count()).toBeLessThan(cells / 3);

    await page.locator('[data-cell="c119"]').scrollIntoViewIfNeeded();
    await expect
      .poll(() => page.locator('[data-cell="c119"] textarea').count())
      .toBe(1);
  }));

it("gives every control of the notebook a target of 44 pixels", () =>
  onPhone("targets", async (page) => {
    await page.getByRole("button", { name: "first", exact: true }).tap();
    await page.getByRole("toolbar", { name: "Actions for first" }).waitFor();
    const small = await page.locator(".nb button").evaluateAll((buttons) =>
      buttons.flatMap((button) => {
        const { width, height } = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return width === 0 ||
          style.pointerEvents === "none" ||
          (width >= 44 && height >= 44)
          ? []
          : [
              `${button.getAttribute("aria-label") ?? button.textContent} ${width}x${height}`,
            ];
      }),
    );
    expect(small).toEqual([]);
    // Nothing reaches past the pane, which would let a finger drag it sideways.
    expect(
      await page
        .locator(".pane-body")
        .evaluate((pane) => pane.scrollWidth - pane.clientWidth),
    ).toBe(0);
  }));

it("runs the cell someone types in without closing the keyboard", () =>
  onPhone("dock", async (page) => {
    const editor = page.getByRole("textbox", { name: "Code of second" });
    const dock = page.getByRole("toolbar", { name: "Actions for second" });
    await editor.tap();
    await dock.waitFor();
    // At the foot of the pane, clear of the bar that switches views.
    const pane = await page.locator(".pane-body").boundingBox();
    const bar = await page.locator(".view-bar").boundingBox();
    const foot = await dock.boundingBox();
    expect(pane).not.toBeNull();
    expect((foot?.y ?? 0) + (foot?.height ?? 0)).toBeCloseTo(bar?.y ?? 0, 0);
    await editor.fill("const second = 5;");
    await dock.getByRole("button", { name: "Save and run" }).tap();
    await expect
      .poll(() => page.locator('[data-cell="second"]').getAttribute("data-status"), {
        timeout: 30_000,
      })
      .toBe("current");
    expect(await editor.evaluate((field) => field === document.activeElement)).toBe(
      true,
    );
    // The page saves once the host took the run.
    await expect
      .poll(() =>
        NodeFs.readFile(NodePath.join(directory, "notebooks", "dock.js"), "utf8"),
      )
      .toContain("const second = 5;");
  }));

it("keeps a table's place until it is near, then gives a finger rows to hit", () =>
  onPhone("ecommerce_analytics", async (page) => {
    const run = page.locator(".run-stale");
    await expect.poll(() => run.getAttribute("data-stale")).not.toBeNull();
    await run.tap();
    const outline = page.locator(".relation-table[data-outline]").last();
    await outline.waitFor({ state: "attached", timeout: 30_000 });
    const cell = await outline.evaluate(
      (node) => node.closest("[data-cell]")?.getAttribute("data-cell") ?? "",
    );
    const far = page.locator(`[data-cell="${cell}"]`);
    const table = far.locator(".relation-table");
    const height = () => table.evaluate((node) => node.getBoundingClientRect().height);
    const outlined = await height();

    await far.scrollIntoViewIfNeeded();
    await expect.poll(() => table.getAttribute("data-outline")).toBeNull();
    const grid = table.getByRole("grid");
    await grid.locator(".relation-data-row").first().waitFor();
    expect(Math.abs((await height()) - outlined)).toBeLessThanOrEqual(1);

    const row = await grid.locator(".relation-data-row").first().boundingBox();
    expect(row?.height).toBe(44);

    // The first column stays while the others scroll under it.
    const label = grid.locator(".relation-data-row td").first();
    const scrolled = await grid.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
      return node.scrollLeft;
    });
    expect(scrolled).toBeGreaterThan(44);
    const left = (await grid.boundingBox())?.x ?? 0;
    await expect
      .poll(async () => Math.abs(((await label.boundingBox())?.x ?? -999) - left))
      .toBeLessThanOrEqual(1);
  }));

it("draws a cell near the reader that stands out of order", () =>
  onPhone("long", async (page) => {
    const moved = page.locator('[data-cell="c100"]');
    const editor = moved.locator("textarea");
    expect(await editor.count()).toBe(0);
    // A cell under a finger that drags it stands away from its neighbours.
    await moved.evaluate((node) => {
      const top = 300 - node.getBoundingClientRect().top;
      node.style.transform = `translateY(${top}px)`;
    });
    await page.locator(".pane-body").evaluate((pane) => {
      pane.scrollTop = 40;
    });
    await editor.waitFor();
    expect(await page.locator('[data-cell="c99"] textarea').count()).toBe(0);
  }));

it("opens a notebook without asking for a layout before the browser makes one", () =>
  onPhone("pictures", async (page) => {
    const shown = page.locator('[data-cell="picture0"] iframe');
    await page.locator(".run-stale").tap();
    await shown.waitFor({ timeout: 30_000 });
    await page.addInitScript(() => {
      let changed = false;
      const changes = new MutationObserver(() => {
        changed = true;
        requestAnimationFrame(() => {
          changed = false;
        });
      });
      changes.observe(document, { childList: true, subtree: true });
      const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
      Object.defineProperty(Element.prototype, "scrollHeight", {
        configurable: true,
        get(this: Element) {
          if (changed || changes.takeRecords().length > 0) {
            document.documentElement.dataset.forced = new Error("read").stack;
          }
          const read: unknown = height?.get?.call(this);
          return Number(read);
        },
      });
    });
    await page.reload();
    await shown.waitFor({ timeout: 30_000 });
    expect(await page.locator("html").getAttribute("data-forced")).toBeNull();
  }));

it.each(["chromium", "webkit"] as const)(
  "fills a phone with the columns of a wide table wherever it rests, in %s",
  async (name) => {
    const engine = name === "webkit" ? await Playwright.webkit.launch() : browser;
    try {
      await onPhone(
        "wide",
        async (page) => {
          const grid = page.getByRole("grid");
          const row = grid.locator(".relation-data-row").first();
          // The host keeps the result, so only the first engine finds something to run.
          const run = page.locator(".run-stale:enabled");
          await row.or(run).first().waitFor();
          if ((await row.count()) === 0) {
            await run.tap();
          }
          await row.waitFor({ timeout: 30_000 });
          /** The cells of the first row in view, by their text, or "gap" for one. */
          const view = () =>
            grid.evaluate((node) => {
              const { left, right } = node.getBoundingClientRect();
              return [
                ...node.querySelectorAll(
                  ".relation-data-row:nth-child(1) > td:not(.relation-filler)",
                ),
              ].flatMap((cell) => {
                const box = cell.getBoundingClientRect();
                return box.right <= left + 1 || box.left >= right - 1
                  ? []
                  : [cell.matches(".relation-gap") ? "gap" : (cell.textContent ?? "")];
              });
            });
          const last: Array<number> = [];
          for (const part of [0, 0.3, 0.5, 0.8, 1]) {
            await grid.evaluate((node, share) => {
              node.scrollLeft = (node.scrollWidth - node.clientWidth) * share;
            }, part);
            await expect.poll(view).not.toContain("gap");
            last.push(Number((await view()).at(-1)));
          }
          expect(last.at(-1)).toBe(99);
          // The first column stays in view all the while, and keeps its summary.
          await expect
            .poll(() =>
              grid
                .getByRole("columnheader", { name: /^col_0,/ })
                .getAttribute("aria-description"),
            )
            .toBe("0 – 199K");
          for (const [index, part] of [0, 0.3, 0.5, 0.8].entries()) {
            expect(Math.abs((last[index] ?? 0) - (3 + part * 96))).toBeLessThan(3);
          }
        },
        engine,
      );
    } finally {
      if (engine !== browser) {
        await engine.close();
      }
    }
  },
);

/** The lines drawn under a cell's text field, and those in the field. */
const lines = (cell: Playwright.Locator) =>
  cell.locator(".md-code-stack").evaluate((stack) => ({
    drawn: [...stack.querySelectorAll(".md-code-line")].map((line) =>
      (line.textContent ?? "").replace(/\n$/, ""),
    ),
    typed: stack.querySelector("textarea")?.value.split("\n"),
  }));

it.each(["chromium", "webkit"] as const)(
  "draws the lines a cell has once they are in color, in %s",
  async (name) => {
    const engine = name === "webkit" ? await Playwright.webkit.launch() : browser;
    try {
      await onPhone(
        "spaced",
        async (page) => {
          const cells = Array.from({ length: 16 }, (_, index) =>
            page.locator(`[data-cell="s${index}"]`),
          );
          for (const cell of cells) {
            await cell.scrollIntoViewIfNeeded();
            await cell.locator(".md-tok-keyword").first().waitFor();
          }
          for (const cell of cells) {
            const { drawn, typed } = await lines(cell);
            expect(drawn).toEqual(typed);
          }
        },
        engine,
      );
    } finally {
      if (engine !== browser) {
        await engine.close();
      }
    }
  },
);

/** Where the caret's line is, and what is free between the header and the dock. */
const caret = (page: Playwright.Page) =>
  page.evaluate(() => {
    const field = document.querySelector<HTMLTextAreaElement>("textarea:focus");
    const header = document.querySelector<HTMLElement>(".ws-bar");
    const dock = document.querySelector<HTMLElement>("[data-dock]");
    if (field === null || header === null || dock === null) {
      return null;
    }
    const style = getComputedStyle(field);
    const height = Number.parseFloat(style.lineHeight);
    const line = field.value.slice(0, field.selectionStart).split("\n").length - 1;
    const top =
      field.getBoundingClientRect().top +
      Number.parseFloat(style.paddingTop) +
      line * height;
    return {
      line,
      top,
      bottom: top + height,
      // The height counts while the header is away too, since scrolling up shows it.
      header: header.offsetHeight,
      dock: dock.getBoundingClientRect().top,
    };
  });

it(
  "keeps the line someone edits between the header and the dock",
  () =>
    onPhone("caret", async (page) => {
      const editor = page.getByRole("textbox", { name: /^Code of tall/ });
      /** Waits until the caret is on a line `expected` accepts and nothing covers it. */
      const free = async (step: string, expected: (line: number) => boolean) => {
        await expect
          .poll(
            async () => {
              const at = await caret(page);
              return (
                at !== null &&
                expected(at.line) &&
                at.top >= at.header &&
                at.bottom <= at.dock
              );
            },
            { message: step, timeout: 5000 },
          )
          .toBe(true)
          .catch(async (error: unknown) => {
            throw new Error(`${step}: ${JSON.stringify(await caret(page))}`, {
              cause: error,
            });
          });
      };
      const lineNow = async () => (await caret(page))?.line ?? -1;
      const press = async (key: string, times: number) => {
        for (let time = 0; time < times; time++) {
          await page.keyboard.press(key);
        }
      };
      /** Waits until the bars and the page hold still, as a finger does before it taps. */
      const still = async () => {
        let last = "";
        await expect
          .poll(
            async () => {
              const at = JSON.stringify(await caret(page));
              const same = at === last;
              last = at;
              return same;
            },
            { interval: 150, timeout: 5000 },
          )
          .toBe(true);
      };
      /** Taps the code `inset` pixels inside an edge of the window's visible code. */
      const tapAt = async (edge: "top" | "bottom", inset: number) => {
        await still();
        const at = await caret(page);
        const box = await editor.boundingBox();
        if (at === null || box === null) {
          throw new Error("Expected a focused editor");
        }
        await page.touchscreen.tap(
          80,
          edge === "top"
            ? Math.max(at.header, box.y) + inset
            : Math.min(at.dock, box.y + box.height) - inset,
        );
      };

      await editor.tap();
      for (const height of [844, 464]) {
        // The on-screen keyboard leaves the page this much.
        await page.setViewportSize({ width: 390, height });
        await free(`the window is ${height} high`, () => true);

        await press("ArrowUp", 60);
        await free("the first line by key", (line) => line === 0);
        await press("ArrowDown", 45);
        await free("a line below by key", (line) => line === 45);
        await press("ArrowUp", 30);
        await free("a line above by key", (line) => line === 15);

        // Someone reads on, away from the caret, and then goes on typing.
        const before = await lineNow();
        await page.locator(".pane-body").evaluate((pane) => pane.scrollBy(0, 900));
        await page.keyboard.type(" ");
        await free("typing after scrolling away", (line) => line === before);

        const above = await lineNow();
        await tapAt("bottom", 6);
        await free("a line below by tap", (line) => line > above);
        const below = await lineNow();
        await tapAt("top", 6);
        await free("a line above by tap", (line) => line < below);
      }
    }),
  90_000,
);

it(
  "leaves a resting finger to a slider, a stepper and the code someone edits",
  () =>
    onPhone("live", async (page) => {
      await page.locator(".run-stale").tap();
      const slider = page.locator('[data-cell="level"]').getByRole("slider");
      await slider.waitFor({ timeout: 30_000 });
      await page.locator('[data-cell="loud"]').getByRole("switch").waitFor();
      const touch = await page.context().newCDPSession(page);
      /** Rests a finger on `target` for longer than a long press takes. */
      const rest = async (target: Playwright.Locator) => {
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        if (box === null) {
          throw new Error(`${target} is not on the page`);
        }
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [point],
        });
        await page.waitForTimeout(900);
        const menus = await page.getByRole("menu").count();
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        return menus;
      };

      expect(await rest(slider), "the slider").toBe(0);
      const more = page
        .locator('[data-cell="size"] .nb-params')
        .getByRole("button")
        .last();
      expect(await rest(more), "the stepper").toBe(0);
      const editor = page.getByRole("textbox", { name: /^Code of size/ });
      await editor.tap();
      expect(await rest(editor), "the code").toBe(0);
      // Elsewhere on a cell a resting finger still opens its menu.
      expect(await rest(page.locator('[data-cell="loud"] .nb-caption'))).toBe(1);
    }),
  60_000,
);
