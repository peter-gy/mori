/**
 * Inputs, Runs, Variables and Results on a phone, in the production web build and
 * Chromium with a touch screen, against a JavaScript host.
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

const scope = Scope.makeUnsafe();
/** A live value whose cell takes a while to run, one of each other input, and a parameter. */
const inputs = `// @cell speed
const speed = mori.live(3, { min: 0, max: 20, step: 1 });

// @cell armed
const armed = mori.live(true);

// @cell caption
const caption = mori.live("a caption");

// @cell rate
const rate = 40;

// @cell product
await new Promise((resolve) => setTimeout(resolve, 60));
speed * 2 + rate
`;
/** 120 cells in a chain. */
const many = Array.from(
  { length: 120 },
  (_, index) =>
    `// @cell step_${index}\nconst step_${index} = ${index === 0 ? "1" : `step_${index - 1} + 1`};\n`,
).join("\n");
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-data-views-"));
  const web = inject("web");
  // Each test has a document of its own, which no other test ran.
  for (const name of [
    "slide",
    "scroll",
    "hold",
    "type-view",
    "type-sheet",
    "range",
    "red-notebook",
    "red-inputs",
    "red-sheet",
  ]) {
    await NodeFs.writeFile(NodePath.join(directory, `${name}.js`), inputs);
  }
  await NodeFs.writeFile(NodePath.join(directory, "many.js"), many);
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: Js.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "data-views-test",
        discover: false,
        hosts: [{ id: "js", name: "Data", url: js.api, token: js.token }],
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

/** Opens `view` of a document on a phone and runs every cell. */
const open = async (document: string, view: string) => {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await page.goto(launch);
  const href = await page
    .getByRole("link", { name: new RegExp(`^${document}\\.js`) })
    .getAttribute("href");
  const workspace = new URL(href ?? "", launch);
  workspace.searchParams.set("panes", view);
  await page.goto(workspace.href);
  const run = page.getByRole("button", { name: /^Run(?!s|time)/ }).first();
  await run.click();
  const pane = page.locator(".pane-body");
  await pane.waitFor();
  return { page, pane };
};

/** The controls in the pane that catch a finger in less than 44 pixels, with their size. */
const small = (pane: Playwright.Locator) =>
  pane.evaluate((node) =>
    [
      ...node.querySelectorAll<HTMLElement>(
        "button, input, select, textarea, [role=slider]",
      ),
    ].flatMap((element) => {
      const box = element.getBoundingClientRect();
      if (box.width === 0) {
        return [];
      }
      // A label around a switch is its target, and so is a pseudo element that covers more.
      const target = element.matches("[role=switch]")
        ? (element.closest("label")?.getBoundingClientRect() ?? box)
        : box;
      const cover = getComputedStyle(element, "::after");
      const height = Math.max(
        target.height,
        cover.position === "absolute" ? Number.parseFloat(cover.height) || 0 : 0,
      );
      const width = Math.max(
        target.width,
        cover.position === "absolute" ? Number.parseFloat(cover.width) || 0 : 0,
      );
      return width < 43.5 || height < 43.5
        ? [
            `${element.getAttribute("aria-label") ?? element.textContent} ${width}x${height}`,
          ]
        : [];
    }),
  );

/** A finger on the page, through the browser's own touch input. */
const finger = async (page: Playwright.Page) => {
  const session = await page.context().newCDPSession(page);
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd",
    at?: { readonly x: number; readonly y: number },
  ) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at === undefined ? [] : [at],
    });
  return {
    down: (x: number, y: number) => send("touchStart", { x, y }),
    move: (x: number, y: number) => send("touchMove", { x, y }),
    up: () => send("touchEnd"),
  };
};

const boxOf = async (locator: Playwright.Locator) => {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error("Expected a visible element");
  }
  return box;
};

it("follows a finger on a live slider with one commit at a time and the last value", async () => {
  const { page, pane } = await open("slide", "inputs");
  try {
    const slider = pane.getByRole("slider", { name: "speed" });
    const field = pane.getByRole("spinbutton", { name: "speed" });
    await slider.waitFor({ timeout: 30_000 });
    await expect.poll(() => small(pane)).toEqual([]);
    const committed: Array<unknown> = [];
    let out = 0;
    let most = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/bindings/speed/commit")) {
        committed.push(request.postDataJSON().value);
        most = Math.max(most, ++out);
      }
    });
    const ended = (request: Playwright.Request) => {
      if (request.url().endsWith("/bindings/speed/commit")) {
        out -= 1;
      }
    };
    page.on("requestfinished", ended);
    page.on("requestfailed", ended);

    const box = await boxOf(slider);
    const y = box.y + box.height / 2;
    const thumb = 28;
    const at = (value: number) =>
      box.x + thumb / 2 + ((box.width - thumb) * value) / 20;
    // What the slider shows as each move ends, before the page draws a frame.
    await slider.evaluate((node) => {
      const moves: Array<readonly [number, number]> = [];
      Object.assign(window, { moves });
      window.addEventListener("pointermove", ({ clientX }) => {
        moves.push([clientX, Number(node.getAttribute("aria-valuenow"))]);
      });
    });
    const touch = await finger(page);
    await touch.down(at(3), y);
    for (let value = 4; value <= 18; value++) {
      await touch.move(at(value), y);
      await page.waitForTimeout(16);
    }
    await touch.up();

    await expect.poll(() => field.inputValue()).toBe("18");
    await expect.poll(() => committed.at(-1)).toBe(18);
    const moves = await page.evaluate<Array<readonly [number, number]>>("window.moves");
    expect(moves.length).toBeGreaterThan(5);
    expect(moves.filter(([x, shown]) => Math.abs(at(shown) - x) > 10)).toEqual([]);
    expect(most).toBe(1);
    // The finger passed 15 values, and each commit waited for the run before it.
    expect(committed.length).toBeLessThan(12);
    expect(await field.getAttribute("inputmode")).toBe("decimal");
  } finally {
    await page.close();
  }
}, 60_000);

it("scrolls the page instead when a finger crosses a slider upward", async () => {
  const { page, pane } = await open("scroll", "inputs");
  try {
    const slider = pane.getByRole("slider", { name: "speed" });
    await slider.waitFor({ timeout: 30_000 });
    const before = await slider.getAttribute("aria-valuenow");
    const box = await boxOf(slider);
    const touch = await finger(page);
    const x = box.x + box.width - 20;
    const y = box.y + box.height / 2;
    await touch.down(x, y);
    for (let by = 10; by <= 80; by += 10) {
      await touch.move(x, y - by);
    }
    await touch.up();
    await page.waitForTimeout(200);
    expect(await slider.getAttribute("aria-valuenow")).toBe(before);
  } finally {
    await page.close();
  }
}, 60_000);

it("repeats a held step button and edits the source once", async () => {
  const { page, pane } = await open("hold", "inputs");
  try {
    const field = pane.getByRole("spinbutton", { name: "rate" });
    await field.waitFor({ timeout: 30_000 });
    let edits = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/edits")) {
        edits += 1;
      }
    });
    const box = await boxOf(pane.getByRole("button", { name: "Increase rate" }));
    const touch = await finger(page);
    await touch.down(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => Number(await field.inputValue())).toBeGreaterThan(50);
    expect(edits).toBe(0);
    await touch.up();
    const last = await field.inputValue();
    const file = NodePath.join(directory, "hold.js");
    await expect
      .poll(() => NodeFs.readFile(file, "utf8"))
      .toContain(`const rate = ${last};`);
    expect(edits).toBe(1);
  } finally {
    await page.close();
  }
}, 60_000);

it.each(["view", "sheet"])(
  "keeps a focused field above the keyboard with Inputs as a %s",
  async (form) => {
    const { page } = await open(`type-${form}`, "inputs");
    try {
      if (form === "sheet") {
        const url = new URL(page.url());
        url.searchParams.set("panes", "graph");
        url.searchParams.set("sheet", "inputs");
        await page.goto(url.href);
      }
      const inputs = page.getByRole("region", { name: "Inputs view" });
      const field = inputs.getByRole("textbox", { name: "caption" });
      await field.waitFor({ timeout: 30_000 });
      // The field rests on the bar at the bottom before the keyboard takes its room.
      await field.evaluate((node) => node.scrollIntoView({ block: "end" }));
      await field.tap();
      await page.setViewportSize({ width: 390, height: 508 });
      const covered = () =>
        field.evaluate((node) => {
          const { left, width, top, bottom } = node.getBoundingClientRect();
          return [top + 2, bottom - 2].filter(
            (y) => document.elementFromPoint(left + width / 2, y) !== node,
          );
        });
      await expect.poll(covered).toEqual([]);
      expect(await field.evaluate((node) => node === document.activeElement)).toBe(
        true,
      );
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("keeps a number out of range at its field and says the range", async () => {
  const { page, pane } = await open("range", "inputs");
  try {
    const field = pane.getByRole("spinbutton", { name: "speed" });
    const alert = pane.getByRole("alert");
    await field.waitFor({ timeout: 30_000 });
    await expect.poll(() => field.getAttribute("aria-busy")).toBeNull();
    const refused = async () => {
      expect(await field.inputValue()).toBe("99");
      expect(await field.getAttribute("aria-invalid")).toBe("true");
      expect(await field.getAttribute("aria-description")).toContain(
        "Enter a number from 0 to 20.",
      );
      expect(await alert.textContent()).toBe("Enter a number from 0 to 20.");
    };
    await field.tap();
    await field.fill("99");
    await field.press("Enter");
    await alert.waitFor();
    await refused();
    // It stays once the person looks elsewhere.
    await field.blur();
    await page.waitForTimeout(300);
    await refused();
    // Escape drops it, and so does another value.
    await field.focus();
    await field.press("Escape");
    await expect.poll(() => field.inputValue()).toBe("3");
    expect(await alert.count()).toBe(0);
    expect(await field.getAttribute("aria-invalid")).toBeNull();
    await field.tap();
    await field.fill("99");
    await field.blur();
    await alert.waitFor();
    await pane.getByRole("button", { name: "Increase speed" }).tap();
    await expect.poll(() => field.inputValue()).toBe("4");
    await expect.poll(() => alert.count()).toBe(0);
    // A correction commits without another word.
    await field.tap();
    await field.fill("99");
    await field.press("Enter");
    await alert.waitFor();
    await field.fill("7");
    await expect.poll(() => alert.count()).toBe(0);
    await field.press("Enter");
    await expect
      .poll(() =>
        pane.getByRole("slider", { name: "speed" }).getAttribute("aria-valuenow"),
      )
      .toBe("7");
  } finally {
    await page.close();
  }
}, 60_000);

it.each(["notebook", "inputs", "sheet"])(
  "draws a refused number and its border in red in the %s",
  async (place) => {
    const { page } = await open(
      `red-${place}`,
      place === "notebook" ? "notebook" : "inputs",
    );
    try {
      if (place === "sheet") {
        const url = new URL(page.url());
        url.searchParams.set("panes", "graph");
        url.searchParams.set("sheet", "inputs");
        await page.goto(url.href);
      }
      const view =
        place === "notebook"
          ? page.locator(".pane-body")
          : page.getByRole("region", { name: "Inputs view" });
      const red = "rgb(194, 57, 31)";
      // A live value draws its own border. A parameter's stands around its buttons too.
      for (const [name, text] of [
        ["speed", "99"],
        ["rate", "abc"],
        // An integer this large is no exact number, so the literal cannot hold it.
        ["rate", "9007199254740993"],
      ] as const) {
        const field = view.getByRole("spinbutton", { name });
        await field.waitFor({ timeout: 30_000 });
        await expect.poll(() => field.getAttribute("aria-busy")).toBeNull();
        const drawn = () =>
          field.evaluate((node) => {
            const style = getComputedStyle(node);
            const group = node.closest(".nudge-group");
            return {
              text: style.color,
              border:
                group === null
                  ? style.borderTopColor
                  : getComputedStyle(group).boxShadow.replace(/\) .*/, ")"),
              focus: style.outlineStyle === "none" ? null : style.outlineColor,
            };
          });
        const before = await drawn();
        expect(before.text).not.toBe(red);
        expect(before.border).not.toBe(red);
        await field.tap();
        await field.fill(text);
        await field.press("Enter");
        await expect.poll(drawn).toEqual({ text: red, border: red, focus: red });
        await field.blur();
        await expect.poll(drawn).toEqual({ text: red, border: red, focus: null });
        // The reason stands under the control, so it takes no room from the name.
        const reason = await boxOf(view.getByRole("alert"));
        const box = await boxOf(field);
        expect(reason.y).toBeGreaterThanOrEqual(box.y + box.height);
        await field.focus();
        await field.press("Escape");
        await field.blur();
        await expect.poll(drawn).toEqual(before);
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("mounts the runs, names and results near the screen, with targets for a finger", async () => {
  const { page, pane } = await open("many", "runs");
  try {
    await pane.getByRole("button", { name: "Show all 120 executions" }).waitFor({
      timeout: 30_000,
    });
    const count = (selector: string) => pane.locator(selector).count();
    expect(await count(".lane")).toBe(12);
    expect(await small(pane)).toEqual([]);
    await pane.getByRole("button", { name: "Show all 120 executions" }).click();
    await expect.poll(() => count(".lane")).toBeGreaterThan(12);
    expect(await count(".lane")).toBeLessThan(60);

    const show = async (view: string) => {
      const url = new URL(page.url());
      url.searchParams.set("panes", view);
      await page.goto(url.href);
    };
    await show("variables");
    await pane
      .getByRole("button", { name: "Details of step_0", exact: true })
      .waitFor();
    expect(await count(".vars-row")).toBeLessThan(40);
    expect(await small(pane)).toEqual([]);
    // The last name is there once the pane scrolls to its end.
    await expect
      .poll(async () => {
        await pane.evaluate((node) => node.scrollTo(0, node.scrollHeight));
        return pane.getByRole("button", { name: "Details of step_119" }).count();
      })
      .toBe(1);
    expect(await count(".vars-row")).toBeLessThan(40);
  } finally {
    await page.close();
  }
}, 60_000);
