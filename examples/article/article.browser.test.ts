import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as NodeUtil from "node:util";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const directory = import.meta.dirname;
let browser: Playwright.Browser;
let output: string;

beforeAll(async () => {
  output = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-article-"));
  await NodeUtil.promisify(NodeChild.execFile)(
    "bun",
    ["publish.mjs", "tesseract.md", NodePath.join(output, "article.html")],
    { cwd: directory },
  );
  browser = await Playwright.chromium.launch();
}, 30_000);

afterAll(async () => {
  await browser?.close();
  if (output) {
    await NodeFs.rm(output, { recursive: true, force: true });
  }
});

const file = () => NodeUrl.pathToFileURL(NodePath.join(output, "article.html")).href;

it("links matrix edits and object rotations while the camera orbits independently offline", async () => {
  const page = await browser.newPage();
  try {
    const requests: Array<string> = [];
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) {
        requests.push(request.url());
      }
    });
    await page.context().setOffline(true);
    await page.goto(file());
    const drawing = page.locator("canvas");
    const matrix = page.getByRole("spinbutton", { name: "x from w" });
    const pixels = () =>
      page.evaluate(() => document.querySelector("canvas")?.toDataURL());
    await page.getByRole("button", { name: "Reset to identity" }).click();
    expect(await matrix.inputValue()).toBe("0");
    const initial = await pixels();
    await matrix.fill("0.5");
    await matrix.press("Enter");
    await expect.poll(pixels).not.toBe(initial);
    const afterEdit = await pixels();
    const bounds = await drawing.boundingBox();
    if (!bounds) {
      throw new Error("The drawing was not visible");
    }
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y);
    await page.mouse.up();
    await expect.poll(() => matrix.inputValue()).not.toBe("0.5");
    await expect.poll(pixels).not.toBe(afterEdit);
    const entries = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll("input"), (field) => field.value),
      );
    const transformed = await entries();
    const view = await pixels();
    const camera = page.getByRole("slider", { name: "Camera azimuth" });
    await camera.focus();
    await camera.press("ArrowRight");
    await expect.poll(pixels).not.toBe(view);
    expect(await entries()).toEqual(transformed);
    expect(requests).toEqual([]);
  } finally {
    await page.close();
  }
});

type Tool = {
  name: string;
  execute: (args?: { plane: "xw" | "yw"; degrees: number }) => {
    matrix: Array<Array<number>>;
    cameraDegrees: number;
  };
};
declare global {
  interface Window {
    projectionTools: Map<string, Tool>;
  }
}

it("exposes the same rotation to reader tools and releases tools with the figure", async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      window.projectionTools = new Map();
      Object.defineProperty(document, "modelContext", {
        value: {
          registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
            window.projectionTools.set(tool.name, tool);
            signal.addEventListener(
              "abort",
              () => window.projectionTools.delete(tool.name),
              { once: true },
            );
            return Promise.resolve();
          },
        },
      });
    });
    await page.goto(file());
    await page.getByRole("button", { name: "Reset to identity" }).click();
    const rotated = await page.evaluate(() =>
      window.projectionTools
        .get("rotate_tesseract")
        ?.execute({ plane: "xw", degrees: 90 }),
    );
    expect(rotated).toMatchObject({ cameraDegrees: 25 });
    expect(
      await page.evaluate(() =>
        window.projectionTools.get("inspect_tesseract")?.execute(),
      ),
    ).toEqual(rotated);
    expect(await page.getByRole("spinbutton", { name: "x from w" }).inputValue()).toBe(
      "-1",
    );
    const roundTrip = await page.evaluate(() => {
      const tool = window.projectionTools.get("rotate_tesseract");
      if (!tool) {
        throw new Error("The rotation tool is unavailable.");
      }
      // Compose turns about alternating planes, then undo them in reverse order.
      const moves = Array.from({ length: 32 }, (_, i) => ({
        plane: i % 2 === 0 ? ("xw" as const) : ("yw" as const),
        degrees: ((i * 97) % 721) - 360,
      }));
      for (const move of moves) {
        tool.execute(move);
      }
      for (const move of moves.reverse()) {
        tool.execute({ ...move, degrees: -move.degrees });
      }
      return window.projectionTools.get("inspect_tesseract")?.execute();
    });
    const expected = [
      [0, 0, 0, -1],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [1, 0, 0, 0],
    ];
    for (const [row, values] of expected.entries()) {
      for (const [column, value] of values.entries()) {
        expect(roundTrip?.matrix[row][column]).toBeCloseTo(value, 10);
      }
    }
    await page.locator("tesseract-figure").evaluate((figure) => figure.remove());
    expect(await page.evaluate(() => window.projectionTools.size)).toBe(0);
  } finally {
    await page.close();
  }
});
