/**
 * Output wider than the page, in the production web build in Chromium and WebKit: each
 * kind of output scrolls or wraps by itself, and the page never moves sideways.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { implementation as Lua } from "@mori/lua/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
/** A cell for each kind of output, by the name of the cell. */
const kinds = {
  // A Lua value that displays as media keeps its type in a field.
  media: `function media(mimetype, data)
  local value = mori.md(data)
  value.mimetype = mimetype
  return value
end`,
  printed: `print(string.rep("a", 400))`,
  word: `string.rep("b", 400)`,
  prose: `string.rep("words that wrap ", 60)`,
  failed: `error(string.rep("c", 400) .. string.rep(" a/path", 40))`,
  json: `{ key = string.rep("d", 400), list = { 1, 2 } }`,
  html: `mori.html('<div style="width: 1600px">wide</div>')`,
  markdown: `mori.md("# " .. string.rep("H", 120) .. "\\n\\n" .. string.rep("e", 300)
  .. "\\n\\n|" .. string.rep(" a column |", 20) .. "\\n|" .. string.rep("---|", 20)
  .. "\\n\\n\`\`\`\\n" .. string.rep("code ", 80) .. "\\n\`\`\`\\n\\n[" .. string.rep("f", 200)
  .. "](https://example.com)\\n\\n\`" .. string.rep("g", 200) .. "\`")`,
  image: `media("image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="90"><rect width="1600" height="90"/></svg>')`,
  chart: `media("application/vnd.vegalite.v5+json", '{"width":1200,"height":80,"data":{"values":[{"a":1}]},"mark":"bar","encoding":{"x":{"field":"a"}}}')`,
  unknown: `media("application/" .. string.rep("h", 200), "data")`,
  rows: `(function()
  local row = {}
  for column = 1, 20 do row["column_" .. column] = column end
  return { row, row }
end)()`,
  a_cell_whose_name_goes_on_and_on_until_no_phone_has_the_room_for_it_in_one_line: `a_cell_whose_name_goes_on_and_on_until_no_phone_has_the_room_for_it_in_one_line = missing.value`,
  waits: `a_cell_whose_name_goes_on_and_on_until_no_phone_has_the_room_for_it_in_one_line`,
};
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-wide-"));
  await NodeFs.writeFile(
    NodePath.join(directory, "wide.lua"),
    Object.entries(kinds)
      .map(([name, code]) => `-- @cell ${name}\n${code}\n`)
      .join("\n"),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const lua = yield* serveHost({
        host: Lua.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-lua",
      });
      return yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "wide-output-test",
        discover: false,
        hosts: [{ id: "lua", name: "Lua", url: lua.api, token: lua.token }],
      });
    }).pipe(Scope.provide(scope)),
  );
  launch = served.open;
}, 120_000);

afterAll(async () => {
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});

/** How far the pane scrolls sideways, and the cells that reach past its edge. */
const past = (page: Playwright.Page) =>
  page
    .locator(".pane-body")
    .first()
    .evaluate((pane) => {
      const edge = pane.getBoundingClientRect().right;
      return {
        sideways: pane.scrollWidth - pane.clientWidth,
        cells: [...pane.querySelectorAll<HTMLElement>("[data-cell]")].flatMap((cell) =>
          cell.getBoundingClientRect().left + cell.scrollWidth > edge + 1
            ? [cell.dataset.cell]
            : [],
        ),
      };
    });

const still = { sideways: 0, cells: [] };

/** What the outputs that wait until they are near the screen draw then. */
const drawn = new Map([
  ["chart", "img"],
  ["html", "iframe"],
  ["rows", '[role="gridcell"]'],
]);

/** Scrolls to every cell, and stays until its output is drawn. */
const readAll = async (page: Playwright.Page) => {
  for (const name of Object.keys(kinds)) {
    const cell = page.locator(`[data-cell="${name}"]`).first();
    await cell.scrollIntoViewIfNeeded();
    const output = drawn.get(name);
    if (output !== undefined) {
      await cell.locator(output).first().waitFor({ state: "attached" });
    }
  }
};

it.each(["chromium", "webkit"] as const)(
  "scrolls wide output in its own box and never the page, in %s",
  async (name) => {
    const browser = await Playwright[name].launch();
    try {
      for (const phone of [true, false]) {
        const context = await browser.newContext({
          viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 850 },
          hasTouch: phone,
          isMobile: phone,
        });
        const page = await context.newPage();
        await page.goto(launch);
        await page.getByRole("link", { name: /^wide\.lua/ }).click();
        await page.getByRole("article").first().waitFor();
        // The host keeps the results, so only the first page finds something to run.
        const shown = page.locator('[data-cell="printed"] .console-line');
        const run = page.locator(".run-stale:enabled");
        await shown.or(run).first().waitFor();
        if ((await shown.count()) === 0) {
          await run.click();
        }
        await page.locator('[data-cell="waits"] .nb-reason').waitFor();
        await readAll(page);
        expect(await past(page), phone ? "a phone" : "a desktop").toEqual(still);

        for (const wide of [
          '[data-cell="printed"] .console-line',
          '[data-cell="word"] .media-text',
          '[data-cell="json"] .media-json',
          '[data-cell="failed"] .nb-error',
          '[data-cell="markdown"] table',
          '[data-cell="markdown"] pre',
        ]) {
          const reached = await page.locator(wide).evaluate((box) => {
            box.scrollLeft = box.scrollWidth;
            return box.scrollLeft + box.clientWidth - box.scrollWidth;
          });
          expect(Math.abs(reached), wide).toBeLessThanOrEqual(1);
        }
        if (phone) {
          const table = page.locator('[data-cell="rows"] .relation-table');
          const box = await table.boundingBox();
          expect(box).toMatchObject({ x: 0, width: 390 });

          const { origin, pathname } = new URL(page.url());
          for (const cell of ["word", "failed", "json", "markdown"]) {
            await page.goto(`${origin}${pathname}?view=results&cell=${cell}`);
            await page.locator(".results-output > *").first().waitFor();
            expect(await past(page), `the result of ${cell}`).toEqual(still);
          }
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
);
