/**
 * Charts in the production web build under the light and the dark theme: a
 * JavaScript `chart.bar`, a Lua drawing with axes, and a Vega-Lite chart drawn as
 * the web draws one. In each theme, a chart's title reads as text, its first series
 * reads as a mark, and its gridlines stay quieter than the data, against what the
 * chart is drawn on. A canvas card without an output says so in legible text.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { ComposeHost, Engines, Format } from "@mori/compose";
import * as Protocol from "@mori/core/Protocol";
import * as Vega from "@mori/render/Vega";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;
let vega: string;

const notebook = Format.encode({
  cells: Object.entries({
    bars: [
      "%%js",
      "chart.bar(",
      "  [{ day: 'Mon', cups: 30, teas: 12 }, { day: 'Tue', cups: 42, teas: 18 }, { day: 'Wed', cups: 25, teas: 20 }],",
      "  { x: 'day', y: ['cups', 'teas'], title: 'Cups and teas by day' },",
      ")",
    ].join("\n"),
    drawing: [
      "%%lua",
      "local c = draw.canvas(360, 200, { title = 'Squares' })",
      "local x, y = draw.scale(0, 10, 40, 340), draw.scale(0, 100, 170, 30)",
      "c:axes(x, y, { x = 'x', grid = true })",
      "local points = {}",
      "for i = 0, 10 do points[#points + 1] = { x(i), y(i * i) } end",
      "c:path(points, { stroke = draw.series[1], width = 2 })",
      "c:text(40, 18, 'Squares of x', { fill = draw.ink, size = 14, weight = 700 })",
      "c",
    ].join("\n"),
    ggplot: [
      "%%r",
      ".df <- data.frame(day = c('Mon', 'Tue', 'Wed'), cups = c(30, 42, 25))",
      "ggplot2::ggplot(.df, ggplot2::aes(x = day, y = cups, fill = day)) +",
      "  ggplot2::geom_col() +",
      "  scale_fill_mori() +",
      "  ggplot2::labs(title = 'Cups in R', alt = 'Cups in R') +",
      "  theme_mori()",
    ].join("\n"),
  }).map(([id, code]) => ({ id: Protocol.Schemas.CellId.make(id), name: id, code })),
});

/** The relative luminance of a computed `rgb(…)` color. */
function luminance(color: string) {
  const [r = 0, g = 0, b = 0] = (color.match(/\d+(\.\d+)?/g) ?? []).map((part) => {
    const channel = Number(part) / 255;
    return channel * 255 <= 10.31
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast ratio between two computed `rgb(…)` colors. */
function contrast(a: string, b: string) {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** The text of an image's SVG source. */
const source = async (image: Playwright.Locator) =>
  decodeURIComponent((await image.getAttribute("src")) ?? "");

/** The computed colors of a chart's title, first series and a gridline, and what it sits on. */
interface Painted {
  readonly title: string;
  readonly series: string;
  readonly grid: string;
  readonly background: string;
}

/**
 * Lays an SVG inline in the page, where its stylesheet sees the page's color scheme
 * as the image's does, and reads the colors `pick` finds in it.
 */
const paint = (
  page: Playwright.Page,
  svg: string,
  kind: "js" | "lua" | "r" | "vega",
  background: string,
) =>
  page.evaluate(
    ({ svg, kind, background }) => {
      const holder = document.createElement("div");
      holder.innerHTML = svg.slice(svg.indexOf("<svg"));
      document.body.append(holder);
      const root = holder.querySelector("svg");
      const lines = [...(root?.querySelectorAll("line") ?? [])];
      // A gridline spans the plot, and the widest such line below the top is the baseline.
      const spans = lines.map((line) =>
        Math.abs(Number(line.getAttribute("x2")) - Number(line.getAttribute("x1"))),
      );
      const widest = Math.max(...spans);
      const topmost = lines
        .filter((_line, index) => spans[index] === widest)
        .sort((a, b) => Number(a.getAttribute("y1")) - Number(b.getAttribute("y1")))[0];
      const elements =
        kind === "js"
          ? {
              title: root?.querySelector("text"),
              series: root?.querySelector("rect"),
              grid: topmost,
            }
          : kind === "lua"
            ? {
                title: [...(root?.querySelectorAll("text") ?? [])].find(
                  (text) => text.textContent === "Squares of x",
                ),
                series: root?.querySelector("polyline"),
                grid: topmost,
              }
            : kind === "r"
              ? {
                  title: [...(root?.querySelectorAll("text") ?? [])].find(
                    (text) => text.textContent === "Cups in R",
                  ),
                  series: [...(root?.querySelectorAll("rect") ?? [])].find(
                    (rect) => rect.getAttribute("fill") === "#009172",
                  ),
                  grid: [...(root?.querySelectorAll("polyline") ?? [])].find(
                    (line) => line.getAttribute("stroke") === "#e6ebe6",
                  ),
                }
              : {
                  title: root?.querySelector(".role-title-text text"),
                  series: root?.querySelector(".role-mark path"),
                  grid: root?.querySelector(".role-axis-grid line"),
                };
      const [title, series, grid, paper] = [
        elements.title,
        elements.series,
        elements.grid,
        root?.querySelector("rect"),
      ].map((element) => (element ? getComputedStyle(element) : undefined));
      const painted = {
        title: title?.fill ?? "",
        series: (kind === "lua" ? series?.stroke : series?.fill) ?? "",
        grid: grid?.stroke ?? "",
        // A Lua canvas fills itself with the theme's paper first.
        background: kind === "lua" ? (paper?.fill ?? "") : background,
      };
      holder.remove();
      return painted;
    },
    { svg, kind, background },
  );

/** The first opaque background behind `image` in the app. */
const surfaceOf = (image: Playwright.Locator) =>
  image.evaluate((element) => {
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) {
        return color;
      }
    }
    return getComputedStyle(document.body).backgroundColor;
  });

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-theme-browser-"));
  const compose = Path.join(directory, "compose");
  await Fs.mkdir(compose);
  // Each theme opens its own copy, so each starts from a fresh run.
  await Fs.writeFile(Path.join(compose, "light.mori"), notebook);
  await Fs.writeFile(Path.join(compose, "dark.mori"), notebook);
  await Fs.writeFile(Path.join(compose, "idle.mori"), notebook);
  vega = await Vega.svg({
    mimetype: "application/vnd.vegalite.v5+json",
    data: JSON.stringify({
      title: "Rides by hour",
      data: {
        values: [
          { hour: 7, rides: 12 },
          { hour: 8, rides: 30 },
          { hour: 9, rides: 18 },
        ],
      },
      mark: "bar",
      encoding: {
        x: { field: "hour", type: "ordinal" },
        y: { field: "rides", type: "quantitative" },
      },
    }),
  });
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* serveHost({
        host: ComposeHost.layer({
          root: compose,
          state: Path.join(directory, "state"),
          engines: [Engines.js, Engines.lua, Engines.r],
        }),
        port: 0,
        discovery: false,
        name: "mori-compose",
      });
      return yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "theme-browser-test",
        discover: false,
        hosts: [
          {
            id: "compose",
            name: "Composite",
            engine: "compose",
            url: host.api,
            token: host.token,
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

describe.each(["light", "dark"] as const)("in the %s theme", (theme) => {
  it("draws every chart's title, first series and gridlines legibly", async () => {
    const context = await browser.newContext({
      colorScheme: theme,
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    try {
      await page.goto(launch);
      await page.getByRole("link", { name: new RegExp(`^${theme}\\.mori`) }).click();
      await page.getByRole("button", { name: /^Run document/ }).click();
      const bars = page.getByRole("img", { name: "Cups and teas by day" });
      const drawing = page.getByRole("img", { name: "Squares" });
      const ggplot = page.getByRole("img", { name: "Cups in R" });
      await bars.waitFor({ timeout: 30_000 });
      await drawing.waitFor({ timeout: 30_000 });
      await ggplot.waitFor({ timeout: 30_000 });
      const surface = await surfaceOf(bars);

      const charts: ReadonlyArray<readonly [string, Painted]> = [
        ["js", await paint(page, await source(bars), "js", surface)],
        ["lua", await paint(page, await source(drawing), "lua", surface)],
        ["r", await paint(page, await source(ggplot), "r", surface)],
        ["vega", await paint(page, vega, "vega", surface)],
      ];

      for (const [kind, painted] of charts) {
        const title = contrast(painted.title, painted.background);
        const series = contrast(painted.series, painted.background);
        const grid = contrast(painted.grid, painted.background);
        expect(
          title,
          `${kind} title ${painted.title} on ${painted.background}`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          series,
          `${kind} series ${painted.series} on ${painted.background}`,
        ).toBeGreaterThanOrEqual(3);
        expect(
          grid,
          `${kind} gridline ${painted.grid} on ${painted.background}`,
        ).toBeGreaterThan(1.1);
        expect(grid, `${kind} gridline against its series`).toBeLessThan(series);
      }
    } finally {
      await context.close();
    }
  }, 90_000);

  it("shows a field's hint and the handle that moves a cell legibly", async () => {
    const context = await browser.newContext({ colorScheme: theme });
    const page = await context.newPage();
    try {
      await page.goto(launch);
      const field = page.getByPlaceholder("Filter documents or hosts");
      await field.waitFor({ timeout: 30_000 });
      const hint = await field.evaluate(
        (node) => getComputedStyle(node, "::placeholder").color,
      );
      expect(contrast(hint, await surfaceOf(field))).toBeGreaterThanOrEqual(4.5);
      await page.getByRole("link", { name: /^idle\.mori/ }).click();
      const handle = page.locator(".nb-handle").first();
      await handle.waitFor({ state: "attached", timeout: 30_000 });
      const grip = await handle.evaluate((node) => getComputedStyle(node).color);
      expect(contrast(grip, await surfaceOf(handle))).toBeGreaterThanOrEqual(4.5);
    } finally {
      await context.close();
    }
  }, 60_000);

  it("says legibly on a canvas card that it has no output yet", async () => {
    const context = await browser.newContext({
      colorScheme: theme,
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    try {
      await page.goto(launch);
      await page.getByRole("link", { name: /^idle\.mori/ }).click();
      const url = new URL(page.url());
      url.searchParams.set("panes", "canvas");
      await page.goto(url.href);
      const says = page.locator(
        ".canvas-node :is(.canvas-node-empty, .canvas-node-waiting)",
      );
      await says.first().waitFor({ timeout: 30_000 });
      for (const text of await says.all()) {
        const color = await text.evaluate((node) => getComputedStyle(node).color);
        const surface = await surfaceOf(text);
        expect(
          contrast(color, surface),
          `${await text.textContent()} in ${color} on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    } finally {
      await context.close();
    }
  }, 60_000);
});
