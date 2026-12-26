/**
 * How menus, selects, dialogs and sheets leave the screen, in the production web build in
 * Chromium and WebKit, on a phone and in a wide window: with what they showed, at their
 * size, even when the page they were on goes first.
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
const source = Array.from(
  { length: 6 },
  (_, index) => `// @cell step${index}\nconst step${index} = ${index};\n`,
).join("\n");
let directory: string;
let launch: string;

const sizes = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  window: { viewport: { width: 1280, height: 850 } },
};

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-popups-"));
  await Promise.all(
    ["steps", "other"].map((name) =>
      NodeFs.writeFile(NodePath.join(directory, `${name}.js`), source),
    ),
  );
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
        web: inject("web"),
        launchKey: "popups-test",
        discover: false,
        hosts: [{ id: "js", name: "Steps", url: js.api, token: js.token }],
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

const popups = ":is(.md-popup, .md-dialog, .view-sheet)";

/** The popup that is open, once it has begun to show. The kit takes no key before that. */
const opened = (page: Playwright.Page) =>
  page.locator(`${popups}[data-open]:not([data-starting-style])`);

/** What a person sees of a popup. */
const seen = (popup: Playwright.Locator) =>
  popup.evaluate((node: HTMLElement) => ({
    text: node.textContent,
    typed: [...node.querySelectorAll("input")].map((field) => field.value),
    size: [node.offsetWidth, node.offsetHeight],
  }));

/** Opens a document from the launcher, on a screen of a size. */
const open = async (
  browser: Playwright.Browser,
  options: Playwright.BrowserContextOptions,
) => {
  const page = await browser.newPage(options);
  const touch = options.hasTouch === true;
  const press = (target: Playwright.Locator) => (touch ? target.tap() : target.click());
  await page.goto(launch);
  await press(page.getByRole("link", { name: /^steps\.js/ }));
  await page.getByRole("article").first().waitFor();
  const openMenu = async () => {
    await press(page.getByRole("button", { name: "Document actions" }));
    await page.getByRole("menuitem", { name: "Rename document" }).waitFor();
  };
  return { page, press, openMenu };
};

it.each(
  (["chromium", "webkit"] as const).flatMap((engine) =>
    (["phone", "window"] as const).map((size) => ({ engine, size })),
  ),
)(
  "keeps what a popup shows until it has left, in $engine on a $size",
  async ({ engine, size }) => {
    const browser = await Playwright[engine].launch();
    try {
      const { page, press, openMenu } = await open(browser, sizes[size]);
      // Exits take their time here, so that a slow machine sees them too.
      await page.addStyleTag({
        content: `${popups}[data-ending-style] { transition-duration: 20s !important; }`,
      });
      const shown = opened(page);
      const leaving = page.locator(`${popups}[data-ending-style]`);
      /** Closes the open popup, and compares it on its way out with what it was. */
      const leaves = async (what: string, close: () => Promise<void>) => {
        // It is at rest, at its full size, before it closes.
        await expect
          .poll(() => shown.evaluate((node) => node.getAnimations().length))
          .toBe(0);
        const before = await seen(shown);
        expect([what, before.text]).not.toEqual([what, ""]);
        await close();
        await leaving.waitFor();
        expect({ what, ...(await seen(leaving)) }).toEqual({ what, ...before });
        return async () => {
          await page.evaluate(() => {
            for (const animation of document.getAnimations()) {
              animation.finish();
            }
          });
          await expect.poll(() => leaving.count()).toBe(0);
        };
      };
      const escape = () => page.keyboard.press("Escape");
      const requests: Array<string> = [];
      page.on("request", (request) => {
        if (request.method() !== "GET") {
          requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
        }
      });

      await openMenu();
      const menu = await leaves("the document menu", escape);
      // It opens again before it has left.
      await openMenu();
      expect(await leaving.count()).toBe(0);
      const again = await leaves("the menu that opens a dialog", () =>
        press(page.getByRole("menuitem", { name: "Rename document" })),
      );
      await again();
      await menu();
      // A closed popup draws nothing.
      expect(
        await page
          .locator(".notebook-menu-anchor .md-popup")
          .first()
          .evaluate((node) => node.childNodes.length),
      ).toBe(0);

      const name = page.getByRole("textbox", { name: "Name" });
      await name.fill("a name nobody keeps");
      const dialog = await leaves("the Rename dialog", escape);
      // Its form is out of reach on its way out.
      requests.length = 0;
      await page.keyboard.press("Enter");
      expect(requests.filter((request) => /^(PATCH|PUT)/.test(request))).toEqual([]);
      await escape();
      await dialog();
      expect(await page.locator(".md-dialog").count()).toBe(0);

      if (size === "phone") {
        await press(
          page.getByRole("navigation", { name: "Views" }).getByRole("button", {
            name: "Inputs",
          }),
        );
        await page.getByRole("region", { name: "Inputs view" }).waitFor();
        const sheet = await leaves("the Inputs sheet", () =>
          press(page.getByRole("button", { name: "Close", exact: true })),
        );
        await sheet();
      }

      // A cell's menu, whose toolbar goes to the cell it adds on a phone.
      if (size === "phone") {
        await press(page.getByRole("button", { name: "step1", exact: true }));
      } else {
        await page.getByRole("article", { name: /step1/ }).hover();
      }
      const cells = await page.getByRole("article").count();
      await press(page.getByRole("button", { name: "Actions for step1" }));
      const cell = await leaves("a cell's menu", () =>
        press(page.getByRole("menuitem", { name: /^Add cell below/ })),
      );
      await expect.poll(() => page.getByRole("article").count()).toBe(cells + 1);
      expect(await seen(leaving)).toMatchObject({
        text: expect.stringContaining("Delete cell"),
      });
      await cell();

      // The list of documents, which leads to another page.
      await press(
        page
          .getByRole("combobox", { name: /^Document:/ })
          .or(page.getByRole("button", { name: /^Document:/ })),
      );
      const before = page.url();
      const documents = await leaves("the documents", () =>
        press(shown.getByRole("option", { name: /^other/ })),
      );
      await expect.poll(() => page.url()).not.toBe(before);
      await page.getByRole("article").first().waitFor();
      expect(await seen(leaving)).toMatchObject({
        text: expect.stringContaining("steps"),
      });
      await documents();
      // Nothing of it stays on the page.
      expect(await page.locator("body > [popover]").count()).toBe(0);
    } finally {
      await browser.close();
    }
  },
);

it.each(["chromium", "webkit"] as const)(
  "closes popups at once for someone who asks for less motion, in %s",
  async (engine) => {
    const browser = await Playwright[engine].launch();
    try {
      const { page, press, openMenu } = await open(browser, {
        ...sizes.phone,
        reducedMotion: "reduce",
      });
      await openMenu();
      await press(page.getByRole("menuitem", { name: "Rename document" }));
      await opened(page).getByRole("textbox", { name: "Name" }).waitFor();
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator(".md-dialog").count()).toBe(0);
      await openMenu();
      await press(page.getByRole("menuitem", { name: "Close document" }));
      await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
      await expect
        .poll(() =>
          page.locator(`${popups}:is([data-open], [data-ending-style])`).count(),
        )
        .toBe(0);
    } finally {
      await browser.close();
    }
  },
);
