/**
 * What a first visit costs: the scripts each page loads, the requests it sends and when,
 * and what shows before the app runs.
 *
 * `load.json` records each page's scripts in Brotli kilobytes. A page may grow by three
 * percent before the test names the scripts that grew. Record a deliberate change with
 *
 * ```sh
 * MORI_RECORD_LOAD=1 bunx vp test run --project browser apps/@mori-cli/tests/Load.browser.test.ts
 * ```
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { ComposeHost, Engines, Format } from "@mori/compose";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Exit, Schema, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";
import { darkPalette, lightPalette, rgb } from "./colors.ts";

const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;

const record = Path.join(import.meta.dirname, "load.json");
const Sizes = Schema.Record(Schema.String, Schema.Number);
const decodeRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Sizes)),
);
const measured = new Map<string, typeof Sizes.Type>();

const notebook = Format.encode({
  cells: Object.entries({
    cups: "%%js\nconst cups = 42;\ncups",
    twice: "%%js\ncups * 2",
  }).map(([id, code]) => ({ id: Protocol.Schemas.CellId.make(id), name: id, code })),
});

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-load-browser-"));
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const hosts = [];
      for (const id of ["one", "two"]) {
        const root = Path.join(directory, id);
        yield* Effect.promise(async () => {
          await Fs.mkdir(root);
          await Fs.writeFile(Path.join(root, "cups.mori"), notebook);
        });
        const host = yield* serveHost({
          host: ComposeHost.layer({
            root,
            state: Path.join(directory, `${id}-state`),
            engines: [Engines.js],
          }),
          port: 0,
          discovery: false,
          name: id,
        });
        hosts.push({
          id,
          name: id,
          url: host.api,
          token: host.token,
          engine: "compose",
        });
      }
      return yield* Web.serve({
        web: inject("web"),
        port: 0,
        discover: false,
        stateDir: Path.join(directory, "web-state"),
        hosts,
      });
    }).pipe(Scope.provide(scope)),
  );
  launch = served.open;
  browser = await Playwright.chromium.launch();
});

afterAll(async () => {
  if (process.env.MORI_RECORD_LOAD !== undefined) {
    await Fs.writeFile(
      record,
      `${JSON.stringify(Object.fromEntries(measured), null, 2)}\n`,
    );
  }
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await Fs.rm(directory, { recursive: true, force: true });
});

const row = 'a[href*="/n/"]';

/** A page whose tab holds a session, before it opened anything, and the document's address. */
async function tab(options: Playwright.BrowserContextOptions = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    ...options,
  });
  const first = await context.newPage();
  await first.goto(launch);
  const href = await first.locator(row).first().getAttribute("href");
  const session = await first.evaluate(() => Object.entries(sessionStorage));
  await first.close();
  await context.addInitScript((entries) => {
    for (const [key, value] of entries) {
      sessionStorage.setItem(key, value);
    }
  }, session);
  const page = await context.newPage();
  const { origin } = new URL(launch);
  return {
    page,
    pages: { launcher: `${origin}/`, document: `${origin}${href ?? ""}` },
    close: () => context.close(),
  };
}

const drawn = { launcher: row, document: "article" } as const;

/** Waits for the last thing a page loads by itself. */
const settled = {
  launcher: (page: Playwright.Page) => page.locator(row).nth(1).waitFor(),
  document: (page: Playwright.Page) =>
    page.locator(".md-code-tokens [class^='md-tok-']").first().waitFor(),
};

/** The scripts that came with a page, in Brotli kilobytes by the name of their chunk. */
async function scriptsOf(name: "launcher" | "document") {
  const { page, pages, close } = await tab();
  const sizes = new Map<string, number>();
  page.on("response", (response) => {
    const file = /\/assets\/(.+)-[\w-]{8}\.js$/.exec(new URL(response.url()).pathname);
    if (file?.[1] !== undefined) {
      const bytes = Number(response.headers()["content-length"] ?? 0);
      sizes.set(file[1], (sizes.get(file[1]) ?? 0) + bytes);
    }
  });
  try {
    // What a page loads once it is idle is for later, so here it is never idle.
    await page.addInitScript(() => {
      window.requestIdleCallback = () => 0;
    });
    await page.goto(pages[name]);
    await page.waitForSelector(drawn[name]);
    await settled[name](page);
    return Object.fromEntries(
      [...sizes]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([file, bytes]) => [file, Number((bytes / 1000).toFixed(1))]),
    );
  } finally {
    await close();
  }
}

const sum = (sizes: typeof Sizes.Type) =>
  Object.values(sizes).reduce((total, size) => total + size, 0);

describe("the scripts of a first visit", () => {
  it.each(["launcher", "document"] as const)(
    "stay within the %s's record",
    async (name) => {
      const sizes = await scriptsOf(name);
      measured.set(name, sizes);
      if (process.env.MORI_RECORD_LOAD !== undefined) {
        return;
      }
      const kept = decodeRecord(await Fs.readFile(record, "utf8"))[name] ?? {};
      const grown = Object.entries(sizes)
        .map(([file, size]) => ({ file, size, by: size - (kept[file] ?? 0) }))
        .filter(({ by }) => by > 0.5)
        .toSorted((a, b) => b.by - a.by)
        .map(
          ({ file, size, by }) =>
            `${file} is ${size.toFixed(1)} kB, ${by.toFixed(1)} kB more than recorded`,
        );
      expect(sum(sizes), grown.join("\n")).toBeLessThan(sum(kept) * 1.03);
    },
  );
});

/** Opens a page whose scripts do not arrive until `release`. */
async function held(
  name: "launcher" | "document",
  options?: Playwright.BrowserContextOptions,
) {
  const { page, pages, close } = await tab(options);
  const scripts = Promise.withResolvers<void>();
  await page.route("**/assets/*.js", async (route) => {
    await scripts.promise;
    await route.continue();
  });
  const asked: Array<string> = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) {
      asked.push(pathname.replace(/\/notebooks\/[^/]+/, "/notebooks/*"));
    }
  });
  await page.goto(pages[name], { waitUntil: "commit" });
  return { page, asked, release: scripts.resolve, close };
}

describe("before the app runs", () => {
  it.each([
    [
      "launcher",
      [
        "/api/hosts",
        "/api/hosts/one/catalog",
        "/api/hosts/two/catalog",
        "/api/session",
      ],
    ],
    [
      "document",
      [
        "/api/hosts",
        "/api/hosts/one/catalog",
        "/api/hosts/one/marimo/notebooks/*/events",
        "/api/notebook-links",
        "/api/session",
      ],
    ],
  ] as const)("asks for what the %s shows, once", async (name, expected) => {
    const { page, asked, release, close } = await held(name);
    try {
      await expect.poll(() => asked.toSorted()).toEqual(expected);
      release();
      await page.waitForSelector(drawn[name]);
      // The app took every answer and asked for none of them again.
      expect(asked.toSorted()).toEqual(expected);
    } finally {
      release();
      await close();
    }
  });

  it("asks early for the page a launch link opens too", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const asked: Array<string> = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/")) {
        asked.push(`${request.method()} ${pathname}`);
      }
    });
    try {
      await page.goto(launch);
      await page.waitForSelector(row);
      expect(asked.toSorted()).toEqual([
        "GET /api/hosts",
        "GET /api/hosts/one/catalog",
        "GET /api/hosts/two/catalog",
        "GET /api/session",
        "POST /api/session",
      ]);
      expect(new URL(page.url()).hash).toBe("");
    } finally {
      await context.close();
    }
  });

  const phone = { width: 390, height: 844 };
  const turned = { width: 844, height: 390 };
  const desk = { width: 1440, height: 900 };

  it.each([
    ["launcher", ".app-home svg", phone],
    ["launcher", ".notebook-filter", phone],
    ["launcher", ".notebook-filter", turned],
    ["launcher", "h1", desk],
    ["document", ".ws-bar .app-home svg", phone],
    ["document", ".ws-bar .app-home svg", turned],
    ["document", ".ws-bar .app-home svg", desk],
  ] as const)(
    "shows the %s's %s where the app draws it at %o",
    async (name, part, viewport) => {
      const { page, release, close } = await held(name, { viewport });
      try {
        const shell = page.locator(`#shell ${part}`).filter({ visible: true });
        await shell.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const before = await shell.boundingBox();
        release();
        await page.waitForSelector(drawn[name]);
        expect(await page.locator("#shell").count()).toBe(0);
        expect(await page.locator(part).first().boundingBox()).toEqual(before);
      } finally {
        release();
        await close();
      }
    },
  );

  it.each(["launcher", "document"] as const)(
    "moves nothing of the %s while it loads",
    async (name) => {
      const { page, pages, close } = await tab();
      try {
        await page.addInitScript(() => {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if ("value" in entry) {
                document.documentElement.dataset.shift = String(
                  Number(document.documentElement.dataset.shift ?? 0) +
                    Number(entry.value),
                );
              }
            }
          }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(pages[name]);
        await page.waitForSelector(drawn[name]);
        await settled[name](page);
        const shift = await page.locator("html").getAttribute("data-shift");
        expect(Number(shift ?? 0)).toBeLessThan(0.05);
      } finally {
        await close();
      }
    },
  );

  it.each([
    ["light", rgb(lightPalette.canvas)],
    ["dark", rgb(darkPalette.canvas)],
  ] as const)("stands on the ground of the %s theme", async (colorScheme, ground) => {
    const { page, release, close } = await held("launcher", { colorScheme });
    try {
      const shell = page.locator("#shell");
      await shell.waitFor();
      expect(
        await shell.evaluate((element) => getComputedStyle(element).backgroundColor),
      ).toBe(ground);
      // A page that waits long says so, and one that is quick never does.
      const waiting = page.getByRole("status");
      expect(await waiting.isVisible()).toBe(false);
      await waiting.waitFor();
      expect(await waiting.textContent()).toBe("Opening mori…");
    } finally {
      release();
      await close();
    }
  });
});

describe("the launcher's buttons", () => {
  it.each([
    ["Document actions for cups.mori", "menu"],
    ["New document", "dialog"],
    ["Add host", "dialog"],
  ] as const)(
    "open with the first press of %s and take focus back",
    async (name, role) => {
      const { page, pages, close } = await tab({
        viewport: { width: 1280, height: 800 },
      });
      try {
        await page.goto(pages.launcher);
        const button = page.getByRole("button", { name }).first();
        await button.focus();
        await page.keyboard.press("Enter");
        const opened = page.getByRole(role);
        await opened.waitFor();
        await expect
          .poll(() =>
            opened.evaluate((element) => element.contains(document.activeElement)),
          )
          .toBe(true);

        await page.keyboard.press("Escape");
        await opened.waitFor({ state: "hidden" });
        await expect
          .poll(() => button.evaluate((element) => element === document.activeElement))
          .toBe(true);
      } finally {
        await close();
      }
    },
  );
});

it("leaves every line of code in its place when the colors arrive", async () => {
  const { page, pages, close } = await tab({ viewport: { width: 390, height: 844 } });
  const colors = Promise.withResolvers<void>();
  const lines = () =>
    page.locator(".md-code-line").evaluateAll((all) =>
      all.map((line) => {
        const { top, height } = line.getBoundingClientRect();
        return [top, height];
      }),
    );
  try {
    await page.route(/highlighter\.worker/, async (route) => {
      await colors.promise;
      await route.continue();
    });
    await page.goto(pages.document);
    await page.locator(".md-code-line", { hasText: "const cups" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const before = await lines();
    expect(await page.locator("[class^='md-tok-']").count()).toBe(0);

    colors.resolve();
    await page.locator(".md-tok-keyword", { hasText: "const" }).first().waitFor();
    expect(await lines()).toEqual(before);
  } finally {
    colors.resolve();
    await close();
  }
});

it("colors code beside the page, and keeps the colors around what someone types", async () => {
  const { page, pages, close } = await tab({ viewport: { width: 1280, height: 800 } });
  const scripts: Array<string> = [];
  page.on("request", (request) => {
    if (request.frame().url() !== "" && request.resourceType() === "script") {
      scripts.push(new URL(request.url()).pathname);
    }
  });
  try {
    await page.goto(pages.document);
    await settled.document(page);
    expect(page.workers()).toHaveLength(1);
    expect(scripts.filter((path) => /highlighter-|\/sql-/.test(path))).toEqual([]);

    const editor = page.getByRole("textbox", { name: "Code of cups", exact: true });
    const line = page.locator(".md-code-line", { hasText: "const cups" });
    await editor.fill((await editor.inputValue()).replace("42", "4200"));
    await line.locator(".md-tok-number", { hasText: "4200" }).waitFor();
    expect(await line.locator(".md-tok-keyword").textContent()).toBe("const");
  } finally {
    await close();
  }
});
