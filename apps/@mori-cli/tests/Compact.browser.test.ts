/**
 * The frame around a document on phones and tablets, in the production web build with
 * touch, in Chromium: one view at a time, sheets and the ways to close them, bars that
 * slide away, panes sized by hand, and controls a finger can hit.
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
import { darkPalette, lightPalette } from "./colors.ts";

const scope = Scope.makeUnsafe();
const source = [
  "// @cell rate\nconst rate = 2;\n",
  ...Array.from(
    { length: 24 },
    (_, index) => `// @cell step${index}\nconst step${index} = rate * ${index};\n`,
  ),
].join("\n");
/** A document whose first screen is one output in a frame. */
const framed = [
  '// @cell tall {"hide_code":true}',
  'html`<div style="height: 1600px; background: #36a37c">tall</div>`',
  "",
].join("\n");
/** A value with a slider. */
const live =
  "// @cell level\nconst level = mori.live(3, { min: 0, max: 10, step: 1 });\n";
let browser: Playwright.Browser;
let directory: string;
let launch: string;

const phone = { width: 390, height: 844 };
const side = { width: 844, height: 390 };
const tablet = { width: 820, height: 1180 };

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-compact-"));
  const notebooks = NodePath.join(directory, "notebooks");
  await NodeFs.mkdir(notebooks);
  await Promise.all(
    ["steps", "other", "draft"].map((name) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
  );
  await NodeFs.writeFile(NodePath.join(notebooks, "framed.js"), framed);
  await NodeFs.writeFile(NodePath.join(notebooks, "live.js"), live);
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: Js.host({ root: notebooks }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      return yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "compact-test",
        discover: false,
        hosts: [{ id: "js", name: "Steps", url: js.api, token: js.token }],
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

/** Runs `test` on a touch screen of a size, on the launcher. */
const on = async (
  viewport: Playwright.ViewportSize,
  test: (page: Playwright.Page) => Promise<void>,
) => {
  const context = await browser.newContext({
    viewport,
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(launch);
    await page.getByRole("link", { name: /^steps\.js/ }).waitFor();
    await test(page);
  } finally {
    await context.close();
  }
};

/** Opens the document, with `search` in its address. */
const open = async (page: Playwright.Page, search = "") => {
  const link = page.getByRole("link", { name: /^steps\.js/ });
  if (search === "") {
    await link.tap();
  } else {
    // The app follows the link itself, so its history starts at the launcher.
    await link.evaluate((anchor, query) => {
      anchor.setAttribute("href", (anchor.getAttribute("href") ?? "") + query);
    }, search);
    await link.tap();
  }
  await page.getByRole("navigation", { name: /^(Views|Document)$/ }).waitFor();
  await page.locator(".pane").first().waitFor();
};

const views = (page: Playwright.Page) =>
  page
    .getByRole("region", { name: / view$/ })
    .evaluateAll((panes) => panes.map((pane) => pane.getAttribute("aria-label")));

const searchOf = (page: Playwright.Page) =>
  Object.fromEntries(new URL(page.url()).searchParams);

const tab = (page: Playwright.Page, name: string | RegExp) =>
  page.getByRole("navigation", { name: "Views" }).getByRole("button", { name });

/** Moves a finger from a point by `by` pixels in steps, then lifts it. */
const swipe = async (
  page: Playwright.Page,
  from: { readonly x: number; readonly y: number },
  by: { readonly x?: number; readonly y?: number },
) => {
  const touch = await page.context().newCDPSession(page);
  const steps = 10;
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [from],
  });
  for (let step = 1; step <= steps; step += 1) {
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: from.x + ((by.x ?? 0) * step) / steps,
          y: from.y + ((by.y ?? 0) * step) / steps,
        },
      ],
    });
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

const middle = async (locator: Playwright.Locator, down = 0.5) => {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected a visible element");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height * down };
};

it("shows one view on a phone and keeps the document's panes", async () => {
  await on(phone, async (page) => {
    await open(page, "?panes=notebook,graph,runs");
    await expect.poll(() => views(page)).toEqual(["Notebook view"]);

    await tab(page, "Graph").tap();
    await expect.poll(() => views(page)).toEqual(["Graph view"]);
    expect(searchOf(page)).toEqual({ panes: "notebook,graph,runs", view: "graph" });

    // The views of the panes come first, and More lists the ones without a tab.
    await tab(page, "More views").tap();
    await page.getByRole("menuitem", { name: /^Variables/ }).tap();
    await expect.poll(() => views(page)).toEqual(["Variables view"]);
    await tab(page, "Variables, more views").waitFor();
    expect(searchOf(page).panes).toBe("notebook,graph,runs");

    await page.goBack();
    await expect.poll(() => views(page)).toEqual(["Graph view"]);
    await page.goBack();
    await expect.poll(() => views(page)).toEqual(["Notebook view"]);

    // The same address in a wide window shows every pane.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect
      .poll(() => views(page))
      .toEqual(["Notebook view", "Graph view", "Runs view"]);
  });
});

/** Waits until the sheet of a view stopped moving, and returns where its top is. */
const restingSheet = async (page: Playwright.Page) => {
  let top = Number.NaN;
  await expect
    .poll(
      async () => {
        const now = (await page.locator(".view-sheet").boundingBox())?.y ?? Number.NaN;
        const rests = now === top;
        top = now;
        return rests;
      },
      { interval: 100 },
    )
    .toBe(true);
  return top;
};

it("opens Inputs over the view that shows its results", async () => {
  await on(phone, async (page) => {
    await open(page);
    const inputs = page.getByRole("region", { name: "Inputs view" });
    const notebook = page.getByRole("region", { name: "Notebook view" });

    await tab(page, "Inputs").tap();
    await inputs.waitFor();
    expect(await views(page)).toEqual(["Notebook view", "Inputs view"]);
    await page.getByRole("heading", { name: "Inputs", exact: true }).waitFor();

    // The view above still scrolls, until its last cell is clear of the sheet at rest.
    const top = await restingSheet(page);
    await expect
      .poll(async () => {
        await notebook.locator(".pane-body").evaluate((pane) => {
          pane.scrollTop = pane.scrollHeight;
        });
        const last = await notebook.getByRole("article").last().boundingBox();
        return last === null ? Number.NaN : last.y + last.height - top;
      })
      .toBeLessThanOrEqual(0);

    await page.goBack();
    await inputs.waitFor({ state: "detached" });
    expect(await views(page)).toEqual(["Notebook view"]);

    // Closing it by hand leaves nothing for Back to open again.
    await tab(page, "Inputs").tap();
    await page.getByRole("button", { name: "Close", exact: true }).tap();
    await inputs.waitFor({ state: "detached" });
    await tab(page, "Inputs").tap();
    await expect
      .poll(async () => (await page.locator(".view-sheet").boundingBox())?.y ?? 0)
      .toBeLessThan(phone.height * 0.6);
    await page.waitForTimeout(300);
    await swipe(page, await middle(page.locator(".view-sheet-head"), 0.2), { y: 320 });
    await inputs.waitFor({ state: "detached" });
    await page.goBack();
    await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
  });
});

/** What the pane keeps free at its foot, and where the caret's line ends in it. */
const foot = (page: Playwright.Page) =>
  page.locator(".ws-panes > .pane .pane-body").evaluate((pane) => {
    const field = pane.querySelector<HTMLTextAreaElement>("textarea:focus");
    const style = field === null ? null : getComputedStyle(field);
    const lines = field?.value.slice(0, field.selectionStart).split("\n").length ?? 0;
    return {
      ends: pane.getBoundingClientRect().bottom,
      reserved: Number.parseFloat(getComputedStyle(pane).paddingBottom),
      caret:
        field === null || style === null
          ? Number.NaN
          : field.getBoundingClientRect().top +
            Number.parseFloat(style.paddingTop) +
            lines * Number.parseFloat(style.lineHeight),
    };
  });

it("reserves what the open sheet covers, and keeps the caret above it and the keyboard", async () => {
  for (const { screen, covers } of [
    { screen: phone, covers: true },
    // On its side the sheet is a panel beside the view.
    { screen: side, covers: false },
  ]) {
    await on(screen, async (page) => {
      await open(page);
      await tab(page, "Inputs").tap();
      for (const keyboard of [0, 160]) {
        // The app writes the height of the on-screen keyboard here.
        await page.locator(".app").evaluate((app, height) => {
          app.style.setProperty("--keyboard-inset", `${height}px`);
        }, keyboard);
        const sheet = await restingSheet(page);
        const field = page.locator(".ws-panes > .pane textarea").last();
        await field.evaluate((node: HTMLTextAreaElement) => {
          node.focus({ preventScroll: true });
          node.setSelectionRange(node.value.length, node.value.length);
        });
        await expect
          .poll(async () => {
            const { caret, ends } = await foot(page);
            return caret - (covers ? sheet : ends);
          })
          .toBeLessThan(0);
        const { ends, reserved } = await foot(page);
        expect(ends).toBeCloseTo(screen.height - keyboard, 0);
        expect(reserved).toBeCloseTo(covers ? ends - sheet : 0, 0);
      }
    });
  }
});

/** Waits until a sheet of the phone has come all the way up. */
const settled = async (sheet: Playwright.Locator) => {
  await expect
    .poll(() =>
      sheet.evaluate((node) => {
        const { bottom } = node.getBoundingClientRect();
        return node.getAnimations().length > 0 ? "moving" : Math.round(bottom);
      }),
    )
    .toBe(phone.height);
};

it("closes a menu's sheet with a swipe, Escape and Back, and stays on the page", async () => {
  await on(phone, async (page) => {
    await open(page);
    const url = page.url();
    const menu = page.getByRole("menu");
    const actions = page.getByRole("button", { name: "Document actions" });

    await actions.tap();
    await settled(menu);
    expect((await menu.boundingBox())?.width).toBe(phone.width);
    for (const item of await menu.getByRole("menuitem").all()) {
      expect((await item.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    }
    await page.goBack();
    await menu.waitFor({ state: "hidden" });
    expect(page.url()).toBe(url);

    await actions.tap();
    await settled(menu);
    // A short pull springs back, and a long one closes.
    await swipe(page, await middle(menu, 0.03), { y: 60 });
    await settled(menu);
    await swipe(page, await middle(menu, 0.03), { y: 320 });
    await menu.waitFor({ state: "hidden" });

    await actions.tap();
    await settled(menu);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    expect(page.url()).toBe(url);

    // Three sheets came and went, and one Back leads to the launcher.
    await page.goBack();
    await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
  });
});

/** Stops the next sheet of a role that rises or leaves, however slow the machine is. */
const holdNext = (page: Playwright.Page, role: string) =>
  page.evaluate((wanted) => {
    const hold = () => {
      const rises = [...document.querySelectorAll(`[role="${wanted}"]`)].flatMap(
        (sheet) => sheet.getAnimations(),
      );
      for (const rise of rises) {
        document.removeEventListener("transitionrun", hold);
        rise.pause();
        rise.currentTime = 80;
      }
    };
    document.addEventListener("transitionrun", hold);
  }, role);

/** Pulls a sheet a little and lets it go. Returns how far it was from the finger. */
const pull = (sheet: Playwright.Locator) =>
  sheet.evaluate(async (node) => {
    const top = () => node.getBoundingClientRect().top;
    const from = top();
    const send = (type: string, y?: number) =>
      node.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: y === undefined ? [] : [{ clientX: 200, clientY: from + 12 + y }],
        }),
      );
    send("touchstart", 0);
    const strays = [20, 40, 60].map((by) => {
      send("touchmove", by);
      return Math.abs(top() - from - by);
    });
    // A finger that rests before it lifts does not flick the sheet away.
    await new Promise((resolve) => {
      setTimeout(resolve, 150);
    });
    send("touchend");
    return Math.max(...strays);
  });

it("raises a sheet from below the window, and keeps it under the finger that pulls it", async () => {
  await on(phone, async (page) => {
    await open(page);
    const menu = page.getByRole("menu");
    const dialog = page.getByRole("dialog", { name: "Rename document" });
    for (const { role, sheet, by } of [
      {
        role: "menu",
        sheet: menu,
        by: page.getByRole("button", { name: "Document actions" }),
      },
      {
        role: "dialog",
        sheet: dialog,
        by: page.getByRole("menuitem", { name: "Rename document" }),
      },
    ]) {
      await holdNext(page, role);
      await by.tap();
      await expect
        .poll(() =>
          sheet.evaluate((node) =>
            node.getAnimations().some(({ playState }) => playState === "paused"),
          ),
        )
        .toBe(true);
      const box = await sheet.boundingBox();
      expect(box?.y).toBeLessThan(phone.height);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(phone.height + 20);
      expect(await pull(sheet)).toBeLessThan(1);
      await settled(sheet);
      expect(await pull(sheet)).toBeLessThan(1);
      await settled(sheet);
    }
  });
});

/** Pulls a sheet by more than half its height. WebKit takes no finger from outside. */
const pullShut = (sheet: Playwright.Locator) =>
  sheet.evaluate((node) => {
    const { top, height } = node.getBoundingClientRect();
    for (const [type, y] of [
      ["touchstart", 0],
      ["touchmove", height * 0.3],
      ["touchmove", height * 0.6],
      ["touchend", undefined],
    ] as const) {
      node.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          touches: y === undefined ? [] : [{ clientX: 200, clientY: top + 12 + y }],
        }),
      );
    }
  });

it.each(["chromium", "webkit"] as const)(
  "selects the cell someone taps while a sheet still leaves, in %s",
  async (engine) => {
    const own = await Playwright[engine].launch();
    try {
      const page = await own.newPage({ viewport: phone, hasTouch: true });
      await page.goto(launch);
      await open(page);
      const menu = page.getByRole("menu");
      // Its title goes with the form as soon as it closes.
      const dialog = page.locator(".md-dialog");
      const openMenu = async () => {
        await page.getByRole("button", { name: "Document actions" }).tap();
        await settled(menu);
      };
      const openDialog = async () => {
        await openMenu();
        await page.getByRole("menuitem", { name: "Rename document" }).tap();
        await settled(dialog);
      };
      const outside = () => page.touchscreen.tap(200, 100);
      const escape = () => page.keyboard.press("Escape");
      const back = () => page.goBack();
      let taps = 0;
      for (const { role, sheet, show, closes } of [
        {
          role: "menu",
          sheet: menu,
          show: openMenu,
          closes: { outside, escape, back, pull: () => pullShut(menu) },
        },
        {
          role: "dialog",
          sheet: dialog,
          show: openDialog,
          closes: {
            outside,
            escape,
            back,
            pull: () => pullShut(dialog),
            button: () => dialog.getByRole("button", { name: "Cancel" }).tap(),
          },
        },
      ]) {
        for (const [way, close] of Object.entries(closes)) {
          const cell = `step${taps % 2}`;
          taps += 1;
          await show();
          await holdNext(page, role);
          await close();
          await sheet.and(page.locator("[data-ending-style]")).waitFor();
          await page.getByRole("button", { name: cell, exact: true }).tap();
          const toolbar = page.getByRole("toolbar", { name: `Actions for ${cell}` });
          await toolbar.waitFor({ timeout: 5000 }).catch(() => {
            throw new Error(`No toolbar after a ${role} closed by ${way}`);
          });
          await sheet.evaluate((node) => {
            for (const exit of node.getAnimations()) {
              exit.finish();
            }
          });
          await sheet.waitFor({ state: "hidden" });
          expect([way, await toolbar.isVisible()]).toEqual([way, true]);
          expect(new URL(page.url()).searchParams.has("cell")).toBe(true);
        }
      }
      // The sheets left no step behind.
      await page.goBack();
      await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
    } finally {
      await own.close();
    }
  },
);

it("forgets a pull that closed a sheet once the sheet opens again, in WebKit", async () => {
  const webkit = await Playwright.webkit.launch();
  try {
    const page = await webkit.newPage({ viewport: phone, hasTouch: true });
    await page.goto(launch);
    await page.getByRole("link", { name: /^steps\.js/ }).tap();
    const menu = page.getByRole("menu");
    const actions = page.getByRole("button", { name: "Document actions" });
    // Playwright can only tap in WebKit, so the page gets the events of a finger itself.
    const finger = (by: number) =>
      menu.evaluate(async (sheet, distance) => {
        const box = sheet.getBoundingClientRect();
        const send = (type: string, y: number) =>
          sheet.dispatchEvent(
            Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
              touches: type === "touchend" ? [] : [{ clientX: 200, clientY: y }],
            }),
          );
        send("touchstart", box.top + 12);
        for (let step = 1; step <= 8 && distance > 0; step += 1) {
          send("touchmove", box.top + 12 + (distance * step) / 8);
          // The browser collects its memory sooner or later. This makes it sooner.
          for (let round = 0; round < 8; round += 1) {
            Array.from({ length: 200_000 }, (_, index) => ({ index }));
          }
          await new Promise((resolve) => {
            setTimeout(resolve, 10);
          });
        }
        send("touchend", 0);
      }, by);
    const open = async () => {
      await actions.tap();
      await settled(menu);
    };
    await open();
    await finger(400);
    await menu.waitFor({ state: "hidden" });
    await open();
    await finger(0);
    await page.waitForTimeout(500);
    expect(await menu.isVisible()).toBe(true);
  } finally {
    await webkit.close();
  }
});

it("closes a dialog's sheet with Back, and one Back after it leaves the page", async () => {
  await on(phone, async (page) => {
    await open(page);
    await page.getByRole("button", { name: "Document actions" }).tap();
    await page.getByRole("menuitem", { name: "Rename document" }).tap();
    const dialog = page.getByRole("dialog", { name: "Rename document" });
    await settled(dialog);
    await page.goBack();
    await dialog.waitFor({ state: "hidden" });
    expect(await views(page)).toEqual(["Notebook view"]);
    await page.goBack();
    await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
  });
});

/** The lower edge of the header and the upper edge of the bar of views. */
const bars = (page: Playwright.Page) =>
  page.evaluate(() => {
    const top = document.querySelector(".ws-bar")?.getBoundingClientRect();
    const bottom = document.querySelector(".view-bar")?.getBoundingClientRect();
    return [Math.round(top?.bottom ?? -1), Math.round(bottom?.top ?? -1)];
  });
const inPlace = [48, phone.height - 56];
const away = [0, phone.height];

/** Reads on by `distance` pixels with a finger, or back when it is negative. */
const read = (page: Playwright.Page, distance: number) =>
  swipe(page, { x: 200, y: distance > 0 ? 640 : 240 }, { y: -distance });

it("slides the bars away while a view scrolls down, without moving its content", async () => {
  await on(phone, async (page) => {
    await open(page);
    await page.getByRole("article").nth(8).waitFor({ state: "attached" });
    const body = page.locator(".pane-body");
    const shown = await bars(page);
    expect(shown[0]).toBeLessThanOrEqual(48);

    const shifts = await page.evaluateHandle(() => {
      const seen = { total: 0 };
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if ("value" in entry && typeof entry.value === "number") {
            seen.total += entry.value;
          }
        }
      }).observe({ type: "layout-shift" });
      return seen;
    });
    await read(page, 400);
    const height = await body.evaluate((pane) => pane.scrollHeight);
    await expect.poll(() => bars(page)).toEqual([0, phone.height]);
    expect(await body.evaluate((pane) => pane.scrollHeight)).toBe(height);
    expect(await shifts.evaluate(({ total }) => total)).toBeLessThan(0.01);

    await read(page, -60);
    await expect.poll(() => bars(page)).toEqual(shown);
    // The end of a document is never hidden under a bar that is on its way.
    await body.evaluate((pane) => {
      pane.scrollTop = pane.scrollHeight;
    });
    await expect.poll(() => bars(page)).toEqual(shown);
  });
});

it("has the bars in place in every view it shows, and at a place it returns to", async () => {
  await on(phone, async (page) => {
    await open(page, "?panes=notebook,canvas");
    await page.getByRole("article").nth(8).waitFor({ state: "attached" });
    const body = page.locator(".pane-body");
    await tab(page, "Canvas").tap();
    await expect.poll(() => views(page)).toEqual(["Canvas view"]);
    await tab(page, "Notebook").tap();
    await page.getByRole("article").nth(8).waitFor({ state: "attached" });
    await read(page, 400);
    await expect.poll(() => bars(page)).toEqual(away);
    const left = await body.evaluate((pane) => pane.scrollTop);

    // The canvas doesn't scroll, so nothing a person does there could bring them back.
    await page.goBack();
    await expect.poll(() => views(page)).toEqual(["Canvas view"]);
    await expect.poll(() => bars(page)).toEqual(inPlace);

    // The page scrolls the notebook to the place itself, which is no reading on.
    await page.goForward();
    await expect.poll(() => views(page)).toEqual(["Notebook view"]);
    await expect
      .poll(() => body.evaluate((pane, top) => Math.abs(pane.scrollTop - top), left))
      .toBeLessThan(80);
    await page.waitForTimeout(400);
    expect(await bars(page)).toEqual(inPlace);

    await read(page, 200);
    await expect.poll(() => bars(page)).toEqual(away);
  });
});

it("slides the bars away for a finger that lands on an output's frame", async () => {
  await on(phone, async (page) => {
    await page.getByRole("link", { name: /^framed\.js/ }).tap();
    await page.getByRole("button", { name: /^Run document/ }).tap();
    const frame = page.locator("iframe.media-html");
    await frame.contentFrame().getByText("tall").waitFor();
    await expect
      .poll(async () => (await frame.boundingBox())?.height ?? 0)
      .toBeGreaterThan(1500);
    // A reload forgets the taps so far, and the first swipe starts inside the frame.
    await page.reload();
    await frame.contentFrame().getByText("tall").waitFor();
    await expect
      .poll(async () => (await frame.boundingBox())?.height ?? 0)
      .toBeGreaterThan(1500);
    expect(await bars(page)).toEqual(inPlace);
    await read(page, 300);
    await expect.poll(() => bars(page)).toEqual(away);
  });
});

it("brings the bars back to a view that has nothing left to scroll", async () => {
  await on(phone, async (page) => {
    await open(page);
    await page.getByRole("article").nth(8).waitFor({ state: "attached" });
    const body = page.locator(".pane-body");
    const height = await body.evaluate((pane) => pane.scrollHeight);

    // The window grows, as when the keyboard closes or the phone turns.
    await read(page, 400);
    await expect.poll(() => bars(page)).toEqual(away);
    await page.setViewportSize({ width: phone.width, height: height + 200 });
    await expect.poll(() => bars(page)).toEqual([48, height + 200 - 56]);
    await page.setViewportSize(phone);

    // The content shrinks, as when its outputs are cleared.
    await read(page, 400);
    await expect.poll(() => bars(page)).toEqual(away);
    await body.evaluate((pane) => {
      for (const cell of pane.querySelectorAll("article")) {
        cell.remove();
      }
    });
    await expect.poll(() => bars(page)).toEqual(inPlace);
  });
});

it("returns to the place in a view that a person left", async () => {
  await on(phone, async (page) => {
    await open(page);
    const body = page.locator(".pane-body");
    await page.getByRole("article").nth(8).waitFor({ state: "attached" });
    // At the end of a view its bars are in place.
    await body.evaluate((pane) => {
      pane.scrollTop = pane.scrollHeight;
    });
    await expect
      .poll(() => body.evaluate((pane) => pane.scrollTop))
      .toBeGreaterThan(500);
    const left = await body.evaluate((pane) => pane.scrollTop);
    await tab(page, "Graph").tap();
    await expect.poll(() => views(page)).toEqual(["Graph view"]);
    await tab(page, "Notebook").tap();
    await expect
      .poll(() => body.evaluate((pane, top) => Math.abs(pane.scrollTop - top), left))
      .toBeLessThan(80);
  });
});

it("puts the views in a rail beside a phone on its side", async () => {
  await on(side, async (page) => {
    await open(page);
    const pane = await page.locator(".pane-body").boundingBox();
    const bar = await page.locator(".ws-bar").boundingBox();
    const rail = await page.getByRole("navigation", { name: "Views" }).boundingBox();
    expect(bar?.height).toBeLessThanOrEqual(44);
    expect(rail?.width).toBeLessThanOrEqual(72);
    expect(pane?.height).toBe(side.height);
    await page.getByRole("link", { name: "All hosts" }).tap();
    await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
  });
});

/** The controls a finger can't hit in 44 by 44 pixels around their center. */
const smallTargets = (page: Playwright.Page, within: string) =>
  page.evaluate((selector) => {
    return [...document.querySelectorAll<HTMLElement>(selector)].flatMap((root) =>
      [...root.querySelectorAll<HTMLElement>("a[href], button, input, select")].flatMap(
        (control) => {
          // The edge of the window would cut off a control that is half out of it.
          control.scrollIntoView({ block: "center", behavior: "instant" });
          const box = control.getBoundingClientRect();
          if (box.width === 0) {
            return [];
          }
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          /** How far the control catches a finger from its center in one direction. */
          const reach = (dx: number, dy: number) => {
            let far = 0;
            while (far < 44) {
              const at = document.elementFromPoint(x + dx * far, y + dy * far);
              if (at === null || !control.contains(at)) {
                break;
              }
              far += 1;
            }
            return far;
          };
          const wide = reach(-1, 0) + reach(1, 0) >= 44;
          const high = reach(0, -1) + reach(0, 1) >= 44;
          return wide && high
            ? []
            : [
                `${control.getAttribute("aria-label") ?? control.textContent} ${box.width}x${box.height}`,
              ];
        },
      ),
    );
  }, within);

it.each([
  ["a phone", phone],
  ["a phone on its side", side],
  ["a tablet", tablet],
] as const)(
  "gives a finger 44 pixels for every control of the frame on %s",
  async (_, size) => {
    await on(size, async (page) => {
      expect(await smallTargets(page, ".launcher")).toEqual([]);
      expect(
        await page
          .getByRole("searchbox")
          .evaluate((field) => Number.parseFloat(getComputedStyle(field).fontSize)),
      ).toBeGreaterThanOrEqual(16);
      await open(page);
      expect(await smallTargets(page, ".ws-bar, .view-bar, .pane-head")).toEqual([]);
      await page.getByRole("button", { name: "Document actions" }).tap();
      await page.getByRole("menuitem", { name: "Rename document" }).tap();
      await page.getByRole("dialog").waitFor();
      await page.waitForTimeout(300);
      expect(await smallTargets(page, ".md-dialog")).toEqual([]);
    });
  },
);

it("sizes and folds panes on a tablet with a finger and the keyboard", async () => {
  await on(tablet, async (page) => {
    await open(page, "?panes=notebook,graph");
    const graph = page.getByRole("region", { name: "Graph view" });
    const width = async () => Math.round((await graph.boundingBox())?.width ?? 0);
    const line = page.getByRole("separator", { name: "Resize Notebook and Graph" });
    await graph.waitFor();
    // One header row holds the document and its controls.
    expect((await page.locator(".ws-bar").boundingBox())?.height).toBeLessThanOrEqual(
      53,
    );
    expect(await width()).toBe(410);

    const grip = () => middle(page.locator(".pane-divider-grip"));
    await swipe(page, await grip(), { x: 120 });
    await expect.poll(width).toBe(290);
    await swipe(page, await grip(), { x: 260 });
    await page.locator(".pane-divider[data-folded]").waitFor({ state: "attached" });
    expect(await graph.isVisible()).toBe(false);
    expect(searchOf(page).panes).toBe("notebook,graph");

    const { x, y } = await grip();
    await page.touchscreen.tap(x, y);
    await expect.poll(() => graph.isVisible()).toBe(true);
    const opened = await width();
    await line.focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(width).toBeGreaterThan(opened);
  });
});

it("lets go of the line between panes where the pointer left it, in WebKit", async () => {
  const webkit = await Playwright.webkit.launch();
  try {
    const page = await webkit.newPage({ viewport: tablet });
    // Frames come late, as on a busy tablet, so one always waits when the pointer lifts.
    await page.addInitScript(() => {
      globalThis.requestAnimationFrame = (draw) =>
        window.setTimeout(() => draw(performance.now()), 60);
      globalThis.cancelAnimationFrame = (frame) => window.clearTimeout(frame);
    });
    await page.goto(launch);
    const link = page.getByRole("link", { name: /^steps\.js/ });
    const address = new URL((await link.getAttribute("href")) ?? "", launch);
    address.search = "?panes=notebook,graph";
    await page.goto(address.href);
    const line = page.getByRole("separator", { name: "Resize Notebook and Graph" });
    await page.getByRole("region", { name: "Graph view" }).waitFor();
    const widths = () =>
      page
        .locator(".ws-panes > .pane")
        .evaluateAll((panes) =>
          panes.map((pane) => Math.round(pane.getBoundingClientRect().width)),
        );
    const drag = async (over: number, to: number, rest = 0) => {
      // The line of a folded pane lies on the edge of the window.
      const at = await line.evaluate((node) => node.getBoundingClientRect().left);
      await page.mouse.move(Math.min(at + 1, tablet.width - 2), 500);
      await page.mouse.down();
      await page.waitForTimeout(rest);
      await page.mouse.move(over, 500);
      await page.waitForTimeout(150);
      await page.mouse.move(to, 500);
      await page.mouse.up();
    };
    expect(await widths()).toEqual([410, 410]);

    await drag(300, 20);
    await expect.poll(widths).toEqual([0, 820]);
    await drag(200, 500);
    await expect.poll(widths).toEqual([499, 321]);
    // A press that rests on selected text would drag the text, and take the pointer along.
    await page.evaluate(() => {
      document.getSelection()?.selectAllChildren(document.body);
    });
    await drag(600, 800, 250);
    await expect.poll(widths).toEqual([820, 0]);
    // The line is 2 pixels right of the pointer that takes it.
    await drag(700, 408);
    await expect.poll(widths).toEqual([410, 410]);

    // A pane that is added takes its share, whatever was dragged before.
    await page.getByRole("button", { name: "Add a pane" }).first().click();
    await expect.poll(widths).toEqual([273, 273, 273]);

    // Back takes that pane away under a line that is still held, before a frame drew it.
    await page.mouse.move(274, 500);
    await page.mouse.down();
    await page.mouse.move(400, 500);
    await page.goBack();
    await page
      .getByRole("region", { name: "Inputs view" })
      .waitFor({ state: "detached" });
    await page.waitForTimeout(150);
    expect(await widths()).toEqual([410, 410]);
    await page.mouse.up();
    await page.waitForTimeout(150);
    expect(await widths()).toEqual([410, 410]);
  } finally {
    await webkit.close();
  }
});

it("leaves a mouse the slider and the text in the Inputs sheet of a narrow window", async () => {
  const page = await browser.newPage({ viewport: { width: 700, height: 800 } });
  try {
    await page.goto(launch);
    await page.getByRole("link", { name: /^live\.js/ }).click();
    await page.getByRole("button", { name: /^Run document/ }).click();
    await tab(page, "Inputs").click();
    const sheet = page.locator(".view-sheet");
    const slider = sheet.getByRole("slider", { name: "level" });
    await slider.waitFor();
    await page.waitForTimeout(400);
    const drag = async (target: Playwright.Locator, from: number, to: number) => {
      const box = await target.boundingBox();
      if (box === null) {
        throw new Error("Expected something to drag");
      }
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * from, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * to, y, { steps: 8 });
      await page.mouse.up();
    };
    await drag(slider, 0.1, 0.9);
    await expect.poll(() => slider.getAttribute("aria-valuenow")).toBe("9");

    await drag(sheet.getByText("level", { exact: true }).first(), 0, 1);
    expect(await page.evaluate(() => getSelection()?.toString())).toContain("leve");

    // The head of the sheet still takes the mouse, beside the button in its middle.
    const { x, y } = await middle(page.locator(".view-sheet-head"));
    await page.mouse.move(x - 120, y);
    await page.mouse.down();
    await page.mouse.move(x - 120, y + 340, { steps: 8 });
    await page.mouse.up();
    await sheet.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
});

it("keeps a renamed document among the ones opened last", async () => {
  await on(phone, async (page) => {
    const recent = page.getByRole("region", { name: "Recent" });
    const rename = async (name: string) => {
      await page.getByRole("menuitem", { name: "Rename document" }).tap();
      const dialog = page.getByRole("dialog", { name: "Rename document" });
      await dialog.getByRole("textbox", { name: "Name" }).fill(name);
      await dialog.getByRole("textbox", { name: "Path" }).fill(name);
      await dialog.getByRole("button", { name: "Rename document" }).tap();
      await dialog.waitFor({ state: "hidden" });
    };
    await page.getByRole("link", { name: /^draft\.js/ }).tap();
    await page.getByRole("article").first().waitFor();
    await page.getByRole("button", { name: "Document actions" }).tap();
    await rename("chapter.js");
    await page.getByRole("combobox", { name: "Document: chapter.js" }).waitFor();
    await page.getByRole("link", { name: "All hosts" }).tap();
    await recent.getByRole("link", { name: /^chapter\.js/ }).waitFor();

    // The launcher renames it too, and nobody has opened it since.
    await recent.getByRole("button", { name: "Document actions for chapter.js" }).tap();
    await rename("book.js");
    await recent.getByRole("link", { name: /^book\.js/ }).waitFor();
    await page.reload();
    await recent.getByRole("link", { name: /^book\.js/ }).waitFor();
    expect(await recent.getByRole("link").count()).toBe(1);
  });
});

it("puts the documents opened last at the top of a phone's launcher", async () => {
  await on(phone, async (page) => {
    const recent = page.getByRole("region", { name: "Recent" });
    expect(await recent.count()).toBe(0);
    await page.getByRole("link", { name: /^other\.js/ }).tap();
    await page.getByRole("article").first().waitFor();
    await page.getByRole("link", { name: "All hosts" }).tap();
    await recent.getByRole("link", { name: /^other\.js/ }).waitFor();

    const host = page.getByRole("region", { name: "Steps" });
    await host.getByRole("button", { name: /^Steps/ }).tap();
    await expect.poll(() => host.getByRole("link").count()).toBe(0);
    await page.reload();
    await recent.getByRole("link", { name: /^other\.js/ }).waitFor();
    expect(await host.getByRole("link").count()).toBe(0);
    // A search looks into folded hosts too.
    await page.getByRole("searchbox").fill("steps.js");
    await host.getByRole("link", { name: /^steps\.js/ }).waitFor();
  });
});

it("offers itself to a home screen", async () => {
  await on(phone, async (page) => {
    const found = await page.evaluate(async () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
      const manifest: {
        readonly display: string;
        readonly icons: ReadonlyArray<{
          readonly src: string;
          readonly purpose: string;
        }>;
      } = await (await fetch(link?.href ?? "")).json();
      const icons = await Promise.all(
        [
          ...manifest.icons.map(({ src }) => src),
          document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
            ?.href ?? "",
        ].map(async (src) => {
          const picture = new Image();
          picture.src = src;
          await picture.decode();
          return picture.naturalWidth;
        }),
      );
      return {
        display: manifest.display,
        purposes: manifest.icons.map(({ purpose }) => purpose),
        icons,
        themes: [
          ...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
        ].map(({ content, media }) => [media, content]),
      };
    });
    expect(found).toEqual({
      display: "standalone",
      purposes: ["any", "any", "maskable"],
      icons: [192, 512, 512, 180],
      themes: [
        ["(prefers-color-scheme: light)", lightPalette.surface],
        ["(prefers-color-scheme: dark)", darkPalette.surface],
      ],
    });
  });
});
