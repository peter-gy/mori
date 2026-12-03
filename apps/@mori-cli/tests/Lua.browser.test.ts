/**
 * Lua notebooks in the production web build: a live input that redraws an animated
 * SVG, and a composite notebook whose SQL table a Lua cell draws.
 */
import * as Child from "node:child_process";
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Util from "node:util";
import { ComposeHost, Engines, Format } from "@mori/compose";
import * as Protocol from "@mori/core/Protocol";
import { LuaHost, writeExamples } from "@mori/lua";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const root = Path.resolve(import.meta.dirname, "../../..");
const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;

const sales = Format.encode({
  cells: Object.entries({
    sales:
      "%%sql\nSELECT * FROM (VALUES ('north', 120), ('south', 80), ('east', 150), ('west', 60)) AS t(region, units)",
    bars: [
      "%%lua",
      "local most = select(2, draw.extent(sales, 'units'))",
      "local x = draw.scale(0, most, 70, 380)",
      "local chart = draw.canvas(400, 30 + 28 * #sales, {",
      "  title = 'Units by region',",
      "  description = string.format('%d regions, the largest selling %d units.', #sales, most),",
      "})",
      "for i, row in ipairs(sales) do",
      "  local y = 4 + (i - 1) * 28",
      "  chart:text(62, y + 15, row.region, { anchor = 'end', size = 14, weight = 600 })",
      "  chart:rect(70, y, x(row.units) - 70, 20, { fill = draw.palette[i], radius = 2 })",
      "  chart:text(x(row.units) + 6, y + 15, tostring(row.units), { fill = draw.muted })",
      "end",
      "chart",
    ].join("\n"),
  }).map(([id, code]) => ({ id: Protocol.Schemas.CellId.make(id), name: id, code })),
});

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-lua-browser-"));
  const web = Path.join(directory, "web");
  const lua = await writeExamples(Path.join(directory, "lua"));
  // Each viewport opens its own copy, so each starts from a fresh runtime.
  await Fs.copyFile(Path.join(lua, "physics.lua"), Path.join(lua, "phone.lua"));
  const compose = Path.join(directory, "compose");

  await Fs.mkdir(compose);
  await Fs.writeFile(Path.join(compose, "sales.mori"), sales);
  await Fs.writeFile(Path.join(compose, "styles.mori"), sales);
  await Util.promisify(Child.execFile)(
    Path.join(root, "node_modules/.bin/vp"),
    ["build", "--outDir", web],
    { cwd: Path.join(root, "apps/@mori-web") },
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const luaHost = yield* serveHost({
        host: LuaHost.layer({ root: lua }),
        port: 0,
        discovery: false,
        name: "mori-lua",
      });
      const composeHost = yield* serveHost({
        host: ComposeHost.layer({
          root: compose,
          state: Path.join(directory, "state"),
          engines: [Engines.sql(), Engines.js(), Engines.lua()],
        }),
        port: 0,
        discovery: false,
        name: "mori-compose",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "lua-browser-test",
        discover: false,
        hosts: [
          {
            id: "lua",
            name: "Lua",
            engine: "lua",
            url: luaHost.api,
            token: luaHost.token,
          },
          {
            id: "compose",
            name: "Composite",
            engine: "compose",
            url: composeHost.api,
            token: composeHost.token,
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

it.each([
  { file: "physics.lua", width: 1440, height: 900 },
  { file: "phone.lua", width: 390, height: 844 },
])(
  "redraws the animated scene when a live input changes at $width px",
  async ({ file, width, height }) => {
    const page = await browser.newPage({ viewport: { width, height } });
    const runs: Array<number> = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.endsWith("/runtime/runs")) {
        runs.push(response.status());
      }
    });

    try {
      await page.goto(launch);
      await page.getByRole("link", { name: new RegExp(`^${file}`) }).click();
      const workspace = new URL(page.url());
      workspace.searchParams.set("panes", "notebook,inputs");
      await page.goto(workspace.toString());
      const inputs = page.getByRole("region", { name: "Inputs view" });
      const gravity = inputs.getByRole("spinbutton", { name: "gravity" });
      await page.getByRole("button", { name: /^Run notebook/ }).click();
      const scene = page.getByRole("img", { name: "Bouncing balls at gravity 240" });
      await scene.waitFor();

      const svg = decodeURIComponent((await scene.getAttribute("src")) ?? "");
      expect(svg).toContain("steps(120) infinite");
      expect(await scene.getAttribute("aria-description")).toContain("radius 12 units");
      const box = await scene.boundingBox();
      expect(box?.width).toBeGreaterThan(300);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);

      await gravity.focus();
      const started = performance.now();
      await gravity.press("ArrowUp");
      await page.getByRole("img", { name: "Bouncing balls at gravity 250" }).waitFor();
      expect(performance.now() - started).toBeLessThan(2000);
      expect(runs).toEqual([202]);
      expect(await gravity.inputValue()).toBe("250");
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("draws the table a SQL cell produces in a Lua cell of a composite notebook", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    await page.goto(launch);
    await page.getByRole("link", { name: /^sales\.mori/ }).click();
    await page.getByRole("button", { name: /^Run notebook/ }).click();
    const chart = page.getByRole("img", { name: "Units by region" });
    await chart.waitFor({ timeout: 30_000 });

    expect(await chart.getAttribute("aria-description")).toBe(
      "4 regions, the largest selling 150 units.",
    );
    const svg = decodeURIComponent((await chart.getAttribute("src")) ?? "");
    expect(svg).toContain(">east</text>");
    expect(svg).toContain('width="310"');
  } finally {
    await page.close();
  }
}, 60_000);

it("renders each drawn text at the size, weight, and color its style sets", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    await page.goto(launch);
    await page.getByRole("link", { name: /^styles\.mori/ }).click();
    await page.getByRole("button", { name: /^Run notebook/ }).click();
    const chart = page.getByRole("img", { name: "Units by region" });
    await chart.waitFor({ timeout: 30_000 });
    const svg = decodeURIComponent((await chart.getAttribute("src")) ?? "");

    // The image hides its document, so an inline copy exposes the computed styles.
    const styles = await page.evaluate((markup) => {
      const holder = document.createElement("div");
      holder.innerHTML = markup.slice(markup.indexOf("<svg"));
      document.body.append(holder);
      const style = (content: string) => {
        const text = [...holder.querySelectorAll("text")].find(
          (element) => element.textContent === content,
        );
        const computed = text ? getComputedStyle(text) : null;

        return (
          computed && {
            size: computed.fontSize,
            weight: computed.fontWeight,
            fill: computed.fill,
          }
        );
      };
      const found = { region: style("east"), units: style("150") };
      holder.remove();

      return found;
    }, svg);

    expect(styles.region).toEqual({
      size: "14px",
      weight: "600",
      fill: "rgb(59, 62, 71)",
    });
    expect(styles.units).toEqual({
      size: "12px",
      weight: "400",
      fill: "rgb(111, 115, 125)",
    });
  } finally {
    await page.close();
  }
}, 60_000);
