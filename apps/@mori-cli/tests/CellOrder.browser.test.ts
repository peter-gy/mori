/**
 * Moving and deleting notebook cells in the production web build, in Chromium, against
 * a JavaScript host: dragging with a mouse and a finger, moving from the keyboard,
 * cancelling with Escape, losing a race to another client, and undoing a deletion.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeChild from "node:child_process";
import * as NodeUtil from "node:util";
import { JsHost } from "@mori/js";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const root = NodePath.resolve(import.meta.dirname, "../../..");
const scope = Scope.makeUnsafe();
const names = ["alpha", "beta", "gamma", "delta"];
const source = names
  .map((name, index) => `// @cell ${name}\nconst ${name} = ${index + 1};\n`)
  .join("\n");
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-cell-order-"));
  const web = NodePath.join(directory, "web");
  const notebooks = NodePath.join(directory, "notebooks");
  await NodeFs.mkdir(notebooks);
  await Promise.all([
    ...["mouse", "touch", "keyboard", "escape", "race", "undo"].map((name) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
    NodeUtil.promisify(NodeChild.execFile)(
      NodePath.join(root, "node_modules/.bin/vp"),
      ["build", "--outDir", web],
      { cwd: NodePath.join(root, "apps/@mori-web") },
    ),
  ]);
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: JsHost.layer({ root: notebooks }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "cell-order-test",
        discover: false,
        hosts: [{ id: "js", name: "Cells", url: js.api, token: js.token }],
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

/** The cells the host saved, in their saved order. */
const saved = async (notebook: string) =>
  (
    await NodeFs.readFile(
      NodePath.join(directory, "notebooks", `${notebook}.js`),
      "utf8",
    )
  )
    .split("\n")
    .filter((line) => line.startsWith("// @cell "))
    .map((line) => line.slice("// @cell ".length));

/** The cells the page shows, top to bottom. */
const shown = (page: Playwright.Page) =>
  page
    .locator("[data-cell]")
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-cell")));

const open = async (page: Playwright.Page, notebook: string) => {
  await page.goto(launch);
  await page.getByRole("link", { name: new RegExp(`^${notebook}\\.js`) }).click();
  await page.getByRole("article", { name: "Cell 4: delta" }).waitFor();
  return page.getByRole("region", { name: "Notebook view" });
};

const centerOf = async (locator: Playwright.Locator) => {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected a visible element");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** How far a cell's middle travels to pass the middle of `past`. */
const distance = async (pane: Playwright.Locator, from: string, past: string) => {
  const start = await centerOf(pane.locator(`[data-cell="${from}"]`));
  const end = await centerOf(pane.locator(`[data-cell="${past}"]`));
  return end.y - start.y + Math.sign(end.y - start.y) * 12;
};

/** Presses a handle, drags it `by` pixels down, and returns the pointer's position. */
const lift = async (
  page: Playwright.Page,
  pane: Playwright.Locator,
  cell: string,
  by: number,
) => {
  const handle = await centerOf(pane.getByRole("button", { name: `Move ${cell}` }));
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x, handle.y + by, { steps: 12 });
};

it("drags a cell with the mouse and keeps the order after a reload", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "mouse");
    await lift(page, pane, "alpha", await distance(pane, "alpha", "gamma"));
    await page.mouse.up();
    await pane.getByRole("article", { name: "Cell 3: alpha" }).waitFor();
    await expect
      .poll(() => saved("mouse"))
      .toEqual(["beta", "gamma", "alpha", "delta"]);
    await page.reload();
    await pane.getByRole("article", { name: "Cell 3: alpha" }).waitFor();
    expect(await shown(page)).toEqual(["beta", "gamma", "alpha", "delta"]);
  } finally {
    await page.close();
  }
}, 60_000);

it("lifts a cell under a resting finger and drags it", async () => {
  const context = await browser.newContext({ hasTouch: true });
  const page = await context.newPage();
  try {
    const pane = await open(page, "touch");
    const cdp = await context.newCDPSession(page);
    const start = await centerOf(pane.getByRole("button", { name: "Move delta" }));
    const by = await distance(pane, "delta", "beta");
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: start.x, y }],
      });
    await touch("touchStart", start.y);
    await page.waitForTimeout(400);
    for (let step = 1; step <= 12; step++) {
      await touch("touchMove", start.y + (by * step) / 12);
    }
    await touch("touchEnd", start.y + by);
    await pane.getByRole("article", { name: "Cell 2: delta" }).waitFor();
    await expect
      .poll(() => saved("touch"))
      .toEqual(["alpha", "delta", "beta", "gamma"]);
    await page.reload();
    await pane.getByRole("article", { name: "Cell 2: delta" }).waitFor();
  } finally {
    await context.close();
  }
}, 60_000);

it("moves a cell from the keyboard and keeps focus on its handle", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "keyboard");
    const handle = pane.getByRole("button", { name: "Move alpha" });
    await handle.focus();
    await page.keyboard.press("Space");
    await expect.poll(() => handle.getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await pane
      .getByRole("status")
      .filter({ hasText: "alpha, position 3 of 4." })
      .waitFor({ state: "attached" });
    await page.keyboard.press("Space");
    await pane.getByRole("article", { name: "Cell 3: alpha" }).waitFor();
    await pane
      .getByRole("status")
      .filter({ hasText: "Moved alpha to position 3 of 4." })
      .waitFor({ state: "attached" });
    await expect
      .poll(() => handle.evaluate((button) => document.activeElement === button))
      .toBe(true);
    await expect
      .poll(() => saved("keyboard"))
      .toEqual(["beta", "gamma", "alpha", "delta"]);

    await page.keyboard.press("Alt+ArrowUp");
    await pane.getByRole("article", { name: "Cell 2: alpha" }).waitFor();
    await expect
      .poll(() => saved("keyboard"))
      .toEqual(["beta", "alpha", "gamma", "delta"]);
  } finally {
    await page.close();
  }
}, 60_000);

it("puts a dragged cell back on Escape without an edit", async () => {
  const page = await browser.newPage();
  const edits: Array<string> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/edits")) {
      edits.push(request.url());
    }
  });
  try {
    const pane = await open(page, "escape");
    await lift(page, pane, "alpha", await distance(pane, "alpha", "delta"));
    await expect
      .poll(() => pane.locator(".nb-cells").getAttribute("data-sorting"))
      .toBe("pointer");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect
      .poll(() => pane.locator(".nb-cells").getAttribute("data-sorting"))
      .toBeNull();
    await page.waitForTimeout(400);
    expect(await shown(page)).toEqual(names);
    expect(edits).toEqual([]);
    expect(await saved("escape")).toEqual(names);
  } finally {
    await page.close();
  }
}, 60_000);

it("rolls a drag back when another client reordered first, and keeps their order", async () => {
  const dragging = await browser.newPage();
  const peer = await browser.newPage();
  try {
    const pane = await open(dragging, "race");
    const other = await open(peer, "race");
    await lift(dragging, pane, "alpha", await distance(pane, "alpha", "gamma"));

    await other.getByRole("button", { name: "Move delta" }).focus();
    await peer.keyboard.press("Alt+ArrowUp");
    await expect.poll(() => saved("race")).toEqual(["alpha", "beta", "delta", "gamma"]);

    await dragging.mouse.up();
    await pane
      .getByRole("note")
      .getByText("Another client changed the order first, so alpha went back.")
      .waitFor();
    await expect
      .poll(() => shown(dragging))
      .toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(await saved("race")).toEqual(["alpha", "beta", "delta", "gamma"]);

    await pane.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => saved("race")).toEqual(["beta", "delta", "gamma", "alpha"]);
  } finally {
    await peer.close();
    await dragging.close();
  }
}, 60_000);

it("deletes a cell and restores it in place with Undo", async () => {
  const page = await browser.newPage();
  try {
    const pane = await open(page, "undo");
    await pane.getByRole("button", { name: "Actions for beta" }).click();
    await page.getByRole("menuitem", { name: "Delete cell" }).click();
    await pane.getByRole("note").getByText("Deleted beta.").waitFor();
    await expect.poll(() => saved("undo")).toEqual(["alpha", "gamma", "delta"]);

    await pane.getByRole("button", { name: "Undo" }).click();
    await pane.getByRole("article", { name: "Cell 2: beta" }).waitFor();
    await expect.poll(() => saved("undo")).toEqual(names);
    expect(await pane.getByRole("textbox", { name: "Code of beta" }).inputValue()).toBe(
      "const beta = 2;",
    );
  } finally {
    await page.close();
  }
}, 60_000);
