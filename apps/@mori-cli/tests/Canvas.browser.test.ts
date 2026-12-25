/**
 * The canvas and the graph under a finger, in the production web build in Chromium: a
 * notebook of sixty cells opens where its reader can start, holds the outputs near the
 * camera alone, and moves without changing the page.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { implementation as Js } from "@mori/js/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const count = 60;
/** Every third cell is a table, a page of HTML, or a value, each reading the one before. */
const source = Array.from({ length: count }, (_, at) => {
  const name = `c${at}`;
  const before = at === 0 ? "1" : `Number(c${at - 1}.length ?? 1)`;
  const code = [
    `const ${name} = Array.from({ length: 40 }, (_, id) => ({ id, score: id * ${before} }));\n${name};`,
    `const ${name} = String(${before});\nhtml\`<p>Page ${at}</p>\`;`,
    `const ${name} = "value " + ${before};\n${name};`,
  ][at % 3];
  return `// @cell ${name}\n${code}\n`;
}).join("\n");

const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-canvas-"));
  // Moves and runs change the notebook a case works on, so each case has its own.
  for (const name of ["look", "gestures", "drag", "graph", "return"]) {
    await NodeFs.writeFile(NodePath.join(directory, `${name}.js`), source);
  }
  launch = await Effect.runPromise(
    Effect.gen(function* () {
      const served = yield* serveHost({
        host: Js.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      const gateway = yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "browser-key",
        discover: false,
        hosts: [
          {
            id: "js",
            name: "JavaScript",
            url: served.api,
            token: served.token,
            engine: "js",
          },
        ],
      });
      return gateway.open;
    }).pipe(Scope.provide(scope)),
  );
  browser = await Playwright.chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

/** The transform of the element `selector` names, in the page. */
const transformOf = (page: Playwright.Page, selector: string) =>
  page.locator(selector).evaluate((element) => {
    const { a, e, f } = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return { scale: a, x: e, y: f };
  });

interface Point {
  readonly x: number;
  readonly y: number;
}

/** A phone that shows `view` of a notebook once all of its cells ran. */
async function phone(file: string, view: "canvas" | "graph") {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  /** What went wrong on the page, for a document that does not open. */
  const trouble: Array<string> = [];
  page.on("pageerror", (error) => trouble.push(String(error)));
  page.on("requestfailed", (request) =>
    trouble.push(`${request.url()} ${request.failure()?.errorText}`),
  );
  page.on("response", (response) => {
    if (response.status() >= 400) {
      trouble.push(`${response.url()} ${response.status()}`);
    }
  });
  await page.goto(launch);
  const path = await page
    .getByRole("link", { name: new RegExp(`^${file}\\.js`) })
    .getAttribute("href");
  const address = new URL(path ?? "", launch);
  // Both views get a tab of their own.
  address.searchParams.set("panes", view === "canvas" ? "canvas,graph" : "graph");
  await page.goto(address.toString());
  const run = page.getByRole("button", { name: /^Run (document|stale)/ });
  await run.waitFor().catch(async (error: unknown) => {
    const shows = await page.locator("body").innerText();
    throw new Error(
      [`${page.url()} offers no Run and shows:`, shows, ...trouble].join("\n"),
      { cause: error },
    );
  });
  await run.click();
  await expect
    .poll(
      () =>
        page
          .locator(
            view === "canvas"
              ? ".canvas-node[data-status]"
              : ".graph-node[data-status]",
          )
          .evaluateAll(
            (nodes) =>
              nodes.filter((node) => node.getAttribute("data-status") === "current")
                .length,
          ),
      { timeout: 30_000 },
    )
    .toBe(count);
  const session = await context.newCDPSession(page);
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd",
    points: ReadonlyArray<Point>,
  ) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    });
  return {
    context,
    trouble,
    page,
    card: (at: number) => page.locator(`[data-node]`).nth(at),
    /** Moves fingers from `from` to `to`, and lifts them unless they stay. */
    slide: async (
      from: ReadonlyArray<Point>,
      to: ReadonlyArray<Point>,
      { stay = false } = {},
    ) => {
      await send("touchStart", from);
      for (let step = 1; step <= 10; step++) {
        await send(
          "touchMove",
          from.map((point, at) => ({
            x: point.x + ((to[at]?.x ?? point.x) - point.x) * (step / 10),
            y: point.y + ((to[at]?.y ?? point.y) - point.y) * (step / 10),
          })),
        );
      }
      if (!stay) {
        await send("touchEnd", []);
      }
    },
    lift: () => send("touchEnd", []),
    /** The names of the selected cards. */
    selected: () =>
      page
        .locator('[data-node][aria-current="true"] .canvas-node-label')
        .allTextContents(),
    hold: async (at: Point, time: number) => {
      await send("touchStart", [at]);
      await page.waitForTimeout(time);
      await send("touchEnd", []);
    },
    /**
     * Waits until the camera holds still and returns how the canvas is drawn. A touch
     * reaches the page with its next frame, so the first look can come too early.
     */
    rested: async () => {
      const first = page.locator("[data-node]").first();
      let last = "";
      await expect
        .poll(
          async () => {
            const now = JSON.stringify(await first.boundingBox());
            const still = now === last;
            last = now;
            return (
              still &&
              (await page.locator(".canvas[data-ready][data-moving]").count()) === 0
            );
          },
          { interval: 120, timeout: 10_000 },
        )
        .toBe(true);
      const layer = await transformOf(page, "[data-canvas-layer]");
      const sheet = await transformOf(page, "[data-canvas-sheet]");
      return { x: layer.x, y: layer.y, layer: layer.scale, zoom: sheet.scale };
    },
  };
}

const boxOf = async (locator: Playwright.Locator) => {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected the element on the page");
  }
  return box;
};

it("opens a phone on the first card and holds only the outputs near the camera", async () => {
  const { context, page, card, rested, slide, trouble } = await phone("look", "canvas");
  try {
    const { zoom, layer } = await rested();
    // The first card is as wide as the screen, less its margins.
    expect((await boxOf(card(0))).width).toBeGreaterThan(300);
    // The sheet is drawn at the camera's zoom, so nothing scales the text it holds.
    expect(layer).toBe(1);
    expect(zoom).toBeGreaterThan(0.5);
    // Forty cells have an output worth waiting for.
    const waiting = page.locator("[data-node][data-pending]");
    await expect.poll(() => page.locator(".relation-table").count()).toBeGreaterThan(0);
    expect(await waiting.count()).toBeGreaterThan(20);
    expect(await page.locator(".relation-table, iframe").count()).toBeLessThan(16);

    // The overview shows every card by name, without an output more.
    await page.getByRole("button", { name: "Show every card, or go back" }).click();
    await expect.poll(async () => (await rested()).zoom).toBeLessThan(0.2);
    for (const at of [0, count - 1]) {
      const box = await boxOf(card(at));
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
    }

    // Moving on brings the outputs of the cards the camera comes to.
    await page.getByRole("button", { name: "Next card" }).click();
    await expect.poll(async () => (await rested()).zoom).toBeGreaterThan(0.5);
    await slide([{ x: 20, y: 600 }], [{ x: 20, y: 300 }]);
    await rested();

    // Each control of the canvas takes a finger.
    for (const button of await page.locator(".canvas-pill button").all()) {
      const box = await boxOf(button);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    // The page asks for nothing a gateway refuses, such as a layout file for a document
    // that keeps its canvas itself.
    expect(trouble.filter((line) => / [45]\d\d$/.test(line))).toEqual([]);
  } finally {
    await context.close();
  }
}, 120_000);

it("pinches and pans without changing the page, then draws itself sharp", async () => {
  const { context, page, card, rested, slide, lift } = await phone(
    "gestures",
    "canvas",
  );
  try {
    // The outputs near the camera arrive before the gesture starts.
    await rested();
    await expect.poll(() => page.locator(".relation-table").count()).toBeGreaterThan(0);
    await page.waitForTimeout(1500);

    // Two fingers zoom around the point between them, which stays on the same spot of
    // the card under it.
    const start = await rested();
    const before = await boxOf(card(0));
    const middle = {
      x: before.x + before.width / 2,
      y: before.y + before.height / 2,
    };
    await slide(
      [
        { x: middle.x - 40, y: middle.y },
        { x: middle.x + 40, y: middle.y },
      ],
      [
        { x: middle.x - 60, y: middle.y + 20 },
        { x: middle.x + 60, y: middle.y + 20 },
      ],
    );
    const zoomed = await rested();
    const after = await boxOf(card(0));
    expect(zoomed.zoom / start.zoom).toBeCloseTo(1.5, 1);
    expect(zoomed.layer).toBe(1);
    expect(Math.abs(after.x + after.width / 2 - middle.x)).toBeLessThan(3);
    expect(Math.abs(after.y + after.height / 2 - middle.y - 20)).toBeLessThan(3);

    // One finger that starts on a card pans, and changes nothing on the canvas. What an
    // output loads as it comes into view is its own.
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      document.body.dataset.changes = "0";
      new MutationObserver((records) => {
        const { dataset } = document.body;
        const ours = records.filter(
          ({ target }) => target.parentElement?.closest(".canvas-node-output") === null,
        );
        dataset.changes = String(Number(dataset.changes) + ours.length);
      }).observe(document.querySelector("[data-canvas-viewport]") ?? document.body, {
        attributes: true,
        childList: true,
        subtree: true,
      });
    });
    const from = await boxOf(card(0));
    await slide([{ x: 200, y: 460 }], [{ x: 140, y: 360 }], { stay: true });
    const changes = await page.locator("body").getAttribute("data-changes");
    const panned = await boxOf(card(0));
    await lift();
    expect(changes).toBe("0");
    expect(panned.x - from.x).toBeLessThan(-40);
    expect(panned.y - from.y).toBeLessThan(-80);
    expect(await page.locator(".canvas").getAttribute("data-arrangement")).toBe("down");
  } finally {
    await context.close();
  }
}, 120_000);

it("selects with a tap, goes to a card and back with two, and moves only a selected card", async () => {
  const { context, page, card, rested, slide, hold, selected } = await phone(
    "drag",
    "canvas",
  );
  try {
    await rested();
    const arrangement = () => page.locator(".canvas").getAttribute("data-arrangement");
    const head = async () => {
      const box = await boxOf(card(0).locator(".canvas-node-head"));
      return { x: box.x + 60, y: box.y + box.height / 2 };
    };
    await page.getByRole("button", { name: "Show every card, or go back" }).click();
    await expect.poll(async () => (await rested()).zoom).toBeLessThan(0.2);
    const far = await rested();

    // A tap in the overview goes to the card it hits.
    const small = await boxOf(card(0));
    await page.touchscreen.tap(small.x + small.width / 2, small.y + small.height / 2);
    await expect.poll(async () => (await rested()).zoom).toBeGreaterThan(0.5);
    await expect.poll(selected).toEqual(["c0"]);
    // Two taps on the card it shows go back to where the camera was.
    const twice = await head();
    await page.touchscreen.tap(twice.x, twice.y);
    await page.touchscreen.tap(twice.x, twice.y);
    await expect.poll(async () => (await rested()).zoom).toBeCloseTo(far.zoom, 2);

    // A long press names what the card offers, and a menu is no tap.
    await page.getByRole("button", { name: "Next card" }).click();
    await expect.poll(async () => (await rested()).zoom).toBeGreaterThan(0.5);
    await page.getByRole("button", { name: "Previous card" }).click();
    await expect.poll(selected).toEqual(["c0"]);
    await rested();
    const held = await head();
    await hold(held, 800);
    await page.getByRole("menuitem", { name: "Open in Notebook" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("menuitem", { name: "Open in Notebook" }).waitFor({
      state: "detached",
    });

    // The selected card moves under a finger, and Free keeps it there.
    expect(await arrangement()).toBe("down");
    const from = await head();
    await slide([from], [{ x: from.x + 40, y: from.y + 120 }]);
    await expect.poll(arrangement).toBe("free");
    await rested();
    const to = await head();
    expect(to.y - from.y).toBeGreaterThan(80);
  } finally {
    await context.close();
  }
}, 120_000);

it("fits the graph to a phone, with nodes a finger hits and its legend folded", async () => {
  const { context, page } = await phone("graph", "graph");
  try {
    const legend = page.getByRole("list", { name: "Legend" });
    expect(await legend.isVisible()).toBe(false);
    const drawing = await boxOf(page.locator(".graph-svg"));
    expect(drawing.x).toBeGreaterThanOrEqual(0);
    expect(drawing.x + drawing.width).toBeLessThanOrEqual(390);
    for (const at of [0, 1, count - 1]) {
      const node = await boxOf(page.locator(".graph-node-hit").nth(at));
      expect(node.height).toBeGreaterThanOrEqual(44);
      expect(node.width).toBeGreaterThan(200);
    }

    await page.getByRole("button", { name: "Legend" }).click();
    await legend.waitFor();
    await page.locator(".graph-node").nth(1).tap();
    await expect
      .poll(() => page.locator(".graph-node").nth(1).getAttribute("aria-pressed"))
      .toBe("true");
  } finally {
    await context.close();
  }
}, 120_000);

it("brings the canvas and the graph back to where the reader left them", async () => {
  const { context, page, card, rested, slide, selected } = await phone(
    "return",
    "canvas",
  );
  try {
    await rested();
    const pane = page.locator(".ws-panes > .pane .pane-body");
    /** Scrolls up a little, as a person does to bring the bars back. */
    const showBars = async () => {
      await page.waitForTimeout(400);
      await pane.evaluate((node) => {
        node.scrollTop -= 80;
      });
      await page.waitForTimeout(400);
    };
    const show = async (view: string) => {
      await showBars();
      await page
        .getByRole("navigation", { name: "Views" })
        .getByRole("button", { name: view })
        .tap();
    };
    await page.getByRole("button", { name: "Next card" }).click();
    await expect.poll(selected).toEqual(["c1"]);
    await rested();
    // The ground above the card, since a finger on the selected card moves it.
    await slide([{ x: 200, y: 120 }], [{ x: 150, y: 220 }]);
    await rested();
    const left = await boxOf(card(1));

    await show("Graph");
    const last = page.locator(".graph-node").nth(count - 1);
    await last.waitFor();
    // The graph shows the selected cell with its first frames, before anyone can scroll.
    await page.waitForTimeout(300);
    await pane.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    // The next tab press scrolls up by this much first.
    const scrolled = (await boxOf(last)).y + 80;
    expect(scrolled).toBeLessThan(800);

    await show("Canvas");
    await rested();
    await expect
      .poll(async () => {
        const box = await boxOf(card(1));
        return Math.hypot(box.x - left.x, box.y - left.y);
      })
      .toBeLessThan(4);

    await show("Graph");
    await expect
      .poll(async () => Math.abs((await boxOf(last)).y - scrolled))
      .toBeLessThan(4);

    // A cell selected meanwhile comes into view instead.
    await show("Canvas");
    await rested();
    await page.getByRole("button", { name: "Next card" }).click();
    await expect.poll(selected).toEqual(["c2"]);
    await show("Graph");
    const chosen = page.locator('.graph-node[aria-pressed="true"]');
    await expect
      .poll(async () => {
        const { y, height } = await boxOf(chosen);
        return y > 40 && y + height < 800;
      })
      .toBe(true);
  } finally {
    await context.close();
  }
}, 120_000);
