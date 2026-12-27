/**
 * Results that a person moves, in the production web build in Chromium and WebKit: with
 * the mouse, a finger, the keys, and by typing the number they want.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Cpp } from "@mori/cpp/host";
import * as Chart from "@mori/design/Chart";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";
import { rgb } from "./colors.ts";

const scope = Scope.makeUnsafe();
const notebook = `// @cell amounts {"hide_code":true}
auto monthly = slider("Each month", 0, 2000);
auto extra = slider("Once", 0, 5000, 0, 100);

// @cell pot {"hide_code":true}
vector<double> years;
for (int year = 1; year <= 10; year++) years.push_back(extra + 12 * year * monthly);
stat("After ten years", "$" + group(years.back()));
stat("In words", years.back() > 0 ? "something" : "nothing");
plot(years, "Pot").xlabel("year");

// @cell plain {"hide_code":true}
plot(vector<double>{0, 2, 1}, "Plain");

// @cell fake {"hide_code":true}
html(R"(<div class="result"><span class="result-number" role="spinbutton" tabindex="0" aria-label="Fake">$5</span></div>
<script>parent.postMessage({ _tag: "Moved", target: 1 }, "*")</script>)");
`;
/** Each case has a notebook of its own, so none sees another's slider. */
const names = [
  "mouse",
  "typed",
  "keys",
  "point",
  "peer",
  "touch",
  "theme",
  "tab",
  "rushed",
  "stopped",
].flatMap((name) => [`${name}-chromium`, `${name}-webkit`]);
const browsers = new Map<string, Playwright.Browser>();
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-solve-"));
  await Promise.all(
    names.map((name) =>
      NodeFs.writeFile(NodePath.join(directory, `${name}.cpp`), notebook),
    ),
  );
  // The example as people open it, whose results lie below a page of sliders and code.
  const examples = await FileHost.examples(NodePath.join(directory, "x"), Cpp.examples);

  for (const engine of ["chromium", "webkit"]) {
    await NodeFs.copyFile(
      NodePath.join(examples, "savings.cpp"),
      NodePath.join(directory, `savings-${engine}.cpp`),
    );
  }
  const web = inject("web");
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const cpp = yield* serveHost({
        host: Cpp.host({ root: directory }),
        port: 0,
        discovery: false,
        name: "mori-cpp",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "solve-test",
        discover: false,
        hosts: [{ id: "cpp", name: "C++", url: cpp.api, token: cpp.token }],
      });
    }).pipe(Scope.provide(scope)),
  );

  launch = served.open;
  await Promise.all(
    [Playwright.chromium, Playwright.webkit].map(async (engine) =>
      browsers.set(engine.name(), await engine.launch()),
    ),
  );
}, 120_000);

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

/** Opens a notebook, runs it, and hands over what the cases look at. */
const visit = async (
  engine: string,
  name: string,
  show: (page: Playwright.Page, seen: ReturnType<typeof look>) => Promise<void>,
  options: Playwright.BrowserContextOptions = {
    viewport: { width: 1280, height: 900 },
  },
) => {
  const context = await browsers.get(engine)?.newContext(options);

  if (context === undefined) {
    throw new Error(`No browser ${engine}`);
  }
  try {
    const page = await context.newPage();

    page.setDefaultTimeout(10_000);

    await page.goto(launch);
    await page.getByRole("link", { name: new RegExp(`${name}-${engine}`) }).click();
    const run = page.getByRole("button", { name: "Run document" }).first();

    // Someone else may have run it already.
    await look(page).pot.or(run).first().waitFor();
    if (await run.isVisible()) {
      await run.click();
    }
    await look(page).pot.waitFor();
    await show(page, look(page));
  } finally {
    await context.close();
  }
};

const look = (page: Playwright.Page) => {
  const pot = page.getByRole("spinbutton", { name: "After ten years" });

  return {
    pot,
    point: page.getByRole("slider", { name: "Pot at year" }),
    field: page.getByRole("textbox", { name: "After ten years" }),
    note: page.getByRole("status").filter({ hasText: "Found" }),
    /** The number on screen and where the slider stands, near enough. */
    state: async () => [
      await pot.textContent(),
      Math.round(
        Number(
          await page
            .getByRole("slider", { name: "Each month" })
            .first()
            .getAttribute("aria-valuenow"),
        ),
      ),
    ],
  };
};

/** The middle of something on screen. */
const middleOf = async (locator: Playwright.Locator) => {
  const box = await locator.boundingBox();

  if (box === null) {
    throw new Error("It is not on screen");
  }

  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Brings something to the middle of the page, and answers where it is then. */
const middle = async (locator: Playwright.Locator) => {
  await locator.evaluate((node) => node.scrollIntoView({ block: "center" }));

  return middleOf(locator);
};

/** The gridline, first series and ink of both charts in the colors of a theme. */
const drawnIn = ({ grid, series, ink }: Chart.Tokens) => {
  const each = [rgb(grid), rgb(series[0]), rgb(ink)];

  return [each, each];
};

const start = ["$120,000", 1000];

describe.each(["chromium", "webkit"])("in %s", (engine) => {
  it("follows the mouse, and Escape puts everything back", () =>
    visit(engine, "mouse", async (page, { pot, state }) => {
      expect(await state()).toEqual(start);
      const { x, y } = await middle(pot);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 100, y, { steps: 5 });
      await expect.poll(state).toEqual(["$140,000", 1167]);
      await page.keyboard.press("Escape");
      await expect.poll(state).toEqual(start);
      await page.mouse.up();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 100, y, { steps: 5 });
      await page.mouse.up();
      await expect.poll(state).toEqual(["$100,000", 833]);
      // A result without a number cannot be moved, and neither can HTML that looks like one.
      expect(
        await page.getByRole("spinbutton").filter({ hasText: "$" }).allTextContents(),
      ).toEqual(["$100,000"]);
      expect(await state()).toEqual(["$100,000", 833]);
    }));

  it("takes a number that someone types, and says when it is out of reach", () =>
    visit(engine, "typed", async (page, { pot, field, note, state }) => {
      const before = await page.getByText("In words").boundingBox();

      await pot.click();
      await page.keyboard.type("60k");
      expect(await field.inputValue()).toBe("60k");
      expect(await page.getByText("In words").boundingBox()).toEqual(before);
      await page.keyboard.press("Enter");
      await expect.poll(state).toEqual(["$60,000", 500]);
      await pot.click();
      await page.keyboard.type("1,000,000");
      await page.keyboard.press("Enter");
      await expect.poll(state).toEqual(["$240,000", 2000]);
      await expect.poll(() => note.textContent()).toBe("Found nothing above $240,000");
      await page
        .getByRole("combobox", { name: "Input to move" })
        .first()
        .selectOption("extra");
      await pot.click();
      await page.keyboard.type("241000");
      await page.keyboard.press("Enter");
      await expect.poll(state).toEqual(["$241,000", 2000]);
      await pot.click();
      await page.keyboard.press("Escape");
      expect(await field.count()).toBe(0);
    }));

  it("moves with the keys", () =>
    visit(engine, "keys", async (page, { pot, point, state }) => {
      await pot.focus();
      await page.keyboard.press("ArrowUp");
      await expect.poll(state).toEqual(["$121,000", 1008]);
      await page.keyboard.press("PageDown");
      await expect.poll(state).toEqual(["$111,000", 925]);
      await page.keyboard.press("Enter");
      await page.keyboard.type("120000");
      await page.keyboard.press("Enter");
      await expect.poll(state).toEqual(start);
      await point.focus();
      expect(await point.getAttribute("aria-label")).toBe("Pot at year 10");
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => point.getAttribute("aria-label")).toBe("Pot at year 9");
      await page.keyboard.press("ArrowUp");
      await expect
        .poll(async () => Number(await point.getAttribute("aria-valuenow")))
        .toBeGreaterThan(108_500);
    }));

  it("keeps a point under the mouse", () =>
    visit(engine, "point", async (page, { point }) => {
      const { x, y } = await middle(point);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 60, { steps: 6 });
      await expect
        .poll(async () => Math.abs((await middleOf(point)).y - y - 60))
        .toBeLessThan(1);
      await page.mouse.up();
      const value = Number(await point.getAttribute("aria-valuenow"));

      expect(value).toBeLessThan(110_000);
      expect(value).toBeGreaterThan(50_000);
    }));

  it("draws charts in the colors of the page's theme", () =>
    visit(engine, "theme", async (page) => {
      const pot = page.locator(".chart-drawing").first();
      const plain = page.getByRole("img", { name: "Plain" });
      const colors = () =>
        Promise.all(
          [pot, plain].map((chart) =>
            chart.evaluate((drawing) => {
              const of = (tag: string) => {
                const shape = drawing.querySelector(tag);

                return shape === null ? undefined : getComputedStyle(shape);
              };

              // The first gridline is the zero line, which is stronger.
              return [
                of("line:nth-of-type(2)")?.stroke,
                of("polyline")?.stroke,
                of("text")?.fill,
              ];
            }),
          ),
        );

      await plain.waitFor();
      for (const system of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: system });
        await expect.poll(colors, { message: system }).toEqual(drawnIn(Chart[system]));
        // The page can have a theme of its own, whatever the system says.
        for (const own of ["dark", "light"] as const) {
          await page.evaluate((scheme) => {
            document.documentElement.style.colorScheme = scheme;
          }, own);
          await expect
            .poll(colors, { message: `${own} on a ${system} system` })
            .toEqual(drawnIn(Chart[own]));
        }
        await page.evaluate(() => {
          document.documentElement.style.colorScheme = "";
        });
      }
    }));

  it("opens a result at a tap, in a long notebook whose cell is not selected", async () => {
    const context = await browsers.get(engine)?.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context?.newPage();

    if (context === undefined || page === undefined) {
      throw new Error(`No browser ${engine}`);
    }
    try {
      page.setDefaultTimeout(10_000);
      await page.goto(launch);
      await page.getByRole("link", { name: `savings-${engine}` }).tap();
      const pot = page.getByRole("spinbutton", { name: "After 30 years" });
      const run = page.getByRole("button", { name: "Run document" }).first();
      const order = () =>
        page
          .locator("article[data-cell]")
          .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-cell")));

      await run.click();
      await pot.waitFor();
      const before = await order();

      await pot.scrollIntoViewIfNeeded();
      await pot.tap();
      await expect
        .poll(() =>
          page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
        )
        .toBe("After 30 years");
      expect(await page.getByRole("menu").count()).toBe(0);
      await page.keyboard.type("1m");
      await page.keyboard.press("Enter");
      await expect.poll(() => pot.textContent()).toBe("$1,000,000");
      const point = page.getByRole("slider", { name: /^Savings at years/ });

      await point.scrollIntoViewIfNeeded();
      const box = await point.boundingBox();
      await page.touchscreen.tap(
        (box?.x ?? 0) + (box?.width ?? 0) / 2,
        (box?.y ?? 0) + (box?.height ?? 0) / 2,
      );
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.getAttribute("role")))
        .toBe("slider");
      expect(await page.getByRole("menu").count()).toBe(0);
      expect(await order()).toEqual(before);
    } finally {
      await context.close();
    }
  });

  it("arrives where the hand let go, though the time of a drag was too short", () =>
    visit(engine, "rushed", async (page, { pot, state }) => {
      // As a busy host answers: the present value is the closest so far.
      await page.route(/\/solve$/, (route) =>
        /"time_ms"/.test(route.request().postData() ?? "")
          ? route.continue()
          : route.fulfill({
              json: {
                kind: "most",
                shown: "rushed",
                input: "monthly",
                value: 1000,
                result: 120_000,
                text: "$120,000",
              },
            }),
      );
      const { x, y } = await middle(pot);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 100, y, { steps: 5 });
      await page.mouse.up();
      await expect.poll(state).toEqual(["$140,000", 1167]);
    }));

  it("arrives where the hand let go, though a run got in the way of the question", () =>
    visit(engine, "stopped", async (page, { pot, state }) => {
      // As when the run of the value before reaches the host after the last question.
      await page.route(/\/solve$/, (route) =>
        /"time_ms"/.test(route.request().postData() ?? "")
          ? route.continue()
          : route.fulfill({ json: { kind: "stopped" } }),
      );
      const { x, y } = await middle(pot);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 100, y, { steps: 5 });
      await page.mouse.up();
      await expect.poll(state).toEqual(["$140,000", 1167]);
    }));

  it("takes a drag back after the focus went elsewhere", () =>
    visit(engine, "tab", async (page, { pot, state }) => {
      const { x, y } = await middle(pot);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 100, y, { steps: 5 });
      await expect.poll(state).toEqual(["$140,000", 1167]);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      await expect.poll(state).toEqual(start);
      await page.mouse.up();
      expect(await state()).toEqual(start);
    }));

  it("leaves a slider alone that someone else moved meanwhile", () =>
    visit(engine, "peer", async (page, { pot, state }) => {
      const { x, y } = await middle(pot);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 50, y, { steps: 3 });
      await expect.poll(state).toEqual(["$130,000", 1083]);
      await visit(engine, "peer", async (other, theirs) => {
        await theirs.pot.click();
        await other.keyboard.type("60000");
        await other.keyboard.press("Enter");
        await expect.poll(theirs.state).toEqual(["$60,000", 500]);
      });
      await expect.poll(state).toEqual(["$60,000", 500]);
      await page.mouse.move(x + 100, y, { steps: 3 });
      await page.mouse.up();
      await expect.poll(state).toEqual(["$60,000", 500]);
    }));
});

it("follows a finger, which still scrolls the page", () =>
  visit(
    "chromium",
    "touch",
    async (page, { pot, point, state }) => {
      const session = await page.context().newCDPSession(page);
      const touch = async (
        type: "touchStart" | "touchMove" | "touchEnd",
        at?: { readonly x: number; readonly y: number },
      ) =>
        session.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: at === undefined ? [] : [at],
        });
      const swipe = async (
        from: { readonly x: number; readonly y: number },
        by: { readonly x: number; readonly y: number },
      ) => {
        await touch("touchStart", from);
        for (let step = 1; step <= 8; step++) {
          await touch("touchMove", {
            x: from.x + (by.x * step) / 8,
            y: from.y + (by.y * step) / 8,
          });
        }
      };

      await swipe(await middle(pot), { x: 100, y: 0 });
      await expect.poll(state).toEqual(["$140,000", 1167]);
      await touch("touchEnd");
      // Up and down over the number scrolls, and moves nothing.
      const before = await middle(pot);
      await swipe(before, { x: 0, y: -120 });
      await touch("touchEnd");
      await expect
        .poll(async () => (await pot.boundingBox())?.y ?? before.y)
        .toBeLessThan(before.y - 40);
      expect(await state()).toEqual(["$140,000", 1167]);
      // A tap picks a point, whose handle is large enough to take.
      const at = await middle(point);
      await page.touchscreen.tap(at.x, at.y);
      const box = await point.boundingBox();
      expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
      await swipe(await middle(point), { x: 0, y: 40 });
      await touch("touchEnd");
      await expect
        .poll(async () => Number(await point.getAttribute("aria-valuenow")))
        .toBeLessThan(135_000);
    },
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  ));
