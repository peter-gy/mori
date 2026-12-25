/**
 * Says what the pages of a browser test showed when a case fails.
 *
 * A page that does not open fails a test with the name of whatever it waited for, which
 * says nothing about the cause. Vitest runs this file before each file of the browser
 * project. It follows every page that Chromium and WebKit open, and after a failure it
 * prints each page's address and text, the requests that failed or were refused, and the
 * errors the page threw.
 *
 * @module
 */
import * as Playwright from "playwright";
import { beforeEach } from "vite-plus/test";

/** A page a case opened, or one its file shares between cases. */
interface Seen {
  readonly page: Playwright.Page;
  /** What went wrong and where the page went, the latest last. */
  readonly events: Array<string>;
  /** The page's text as it closed, or undefined while it is open. */
  shown: string | undefined;
}

/** How many events of a page a failure prints. */
const remembered = 30;

let pages: Array<Seen> = [];

const textOf = (page: Playwright.Page) =>
  page
    .locator("body")
    .innerText({ timeout: 1000 })
    .catch((error: unknown) => `(no text: ${String(error).split("\n", 1)[0]})`);

const follow = (page: Playwright.Page) => {
  const seen: Seen = { page, events: [], shown: undefined };
  const start = performance.now();
  const add = (event: string) => {
    seen.events.push(`${((performance.now() - start) / 1000).toFixed(1)} s ${event}`);
    if (seen.events.length > remembered) {
      seen.events.shift();
    }
  };
  pages.push(seen);
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      add(`went to ${frame.url()}`);
    }
  });
  page.on("pageerror", (error) => add(`threw ${String(error)}`));
  page.on("requestfailed", (request) =>
    add(`${request.method()} ${request.url()} ${request.failure()?.errorText}`),
  );
  page.on("response", (response) => {
    if (response.status() >= 400) {
      add(`${response.request().method()} ${response.url()} ${response.status()}`);
    }
  });
  // A case closes its pages before Vitest says that it failed.
  const close = page.close.bind(page);
  page.close = async (options) => {
    seen.shown ??= await textOf(page);
    await close(options);
  };
};

for (const engine of [Playwright.chromium, Playwright.webkit]) {
  const launch = engine.launch.bind(engine);
  engine.launch = async (options) => {
    const browser = await launch(options);
    browser.on("context", (context) => {
      context.on("page", follow);
      const close = context.close.bind(context);
      context.close = async (closing) => {
        for (const seen of pages.filter(({ page }) => page.context() === context)) {
          seen.shown ??= await textOf(seen.page);
        }
        await close(closing);
      };
    });
    return browser;
  };
}

beforeEach(({ onTestFailed }) => {
  pages = pages.filter(({ page }) => !page.isClosed());
  onTestFailed(async () => {
    for (const { page, events, shown } of pages) {
      const text = shown ?? (await textOf(page));
      process.stderr.write(
        `\nThe page at ${page.url()} showed:\n${text}\nIt went through:\n${events.join("\n")}\n`,
      );
    }
  });
});
