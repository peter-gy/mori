/**
 * Draws server-rendered pages in Playwright's headless Chromium shell, installed into
 * mori's cache on first use.
 *
 * Each capture gets a fresh browser context that loads mori's render page, built with
 * the web app, around the server's markup and state. The context answers the page's
 * own scripts and styles from the build and aborts every other request, blocks service
 * workers, downloads and popups, and emulates the requested color scheme. Output HTML
 * enters only through the web's sandboxed frames, whose policy runs none of its
 * scripts. Chromium keeps its own sandbox on, which on Linux needs unprivileged user
 * namespaces, as Ubuntu allows once `kernel.apparmor_restrict_unprivileged_userns` is 0.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { HtmlServer } from "effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import type * as Playwright from "playwright-core";
import * as Browser from "./Browser.ts";
import * as Cache from "./Cache.ts";
import * as Png from "./Png.ts";
import * as Raster from "./Raster.ts";
import { RenderProblem } from "./Raster.ts";

/** Where the driver finds the web build and keeps its browser. */
export interface Options {
  /** The built web app, whose `render.html` hydrates renders. */
  readonly web: string;
  /** Where Chromium is installed. Defaults to `browsers` in mori's cache. */
  readonly browsers?: string | undefined;
  /** Told when the first render installs Chromium, which takes a while. */
  readonly onInstall?: ((directory: string) => void) | undefined;
}

/** The origin the render page loads from. `.invalid` never resolves, and nothing leaves the context. */
const origin = "http://render.mori.invalid";

/** The gateway path of a relation query, with the host path it forwards. */
const relationQuery =
  /^\/api\/hosts\/[A-Za-z0-9_-]+\/marimo(\/extensions\/mori\.relation\/notebooks\/[^/]+\/executions\/[^/]+\/query)$/;

/** How long the page's relation queries stay quiet before a capture. */
const quiet = 150;

/** The viewport a capture lays out in: wide enough for the widest cell or frame. */
const viewport = { width: 1700, height: 1200 };

/**
 * The board a canvas lays out on. The Canvas view fits its camera to the window, so the
 * window is the board, and its long edge fits an image at one device pixel per CSS pixel.
 */
const board = { width: 1520, height: 950 };

const types = new Map([
  [".js", "text/javascript"],
  [".css", "text/css"],
  [".woff2", "font/woff2"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".json", "application/json"],
]);

const require = NodeModule.createRequire(import.meta.url);

/** Chromium's flags: a small heap per page and no GPU, which a headless capture never needs. */
const args = [
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--js-flags=--max-old-space-size=256",
  "--renderer-process-limit=4",
];

const isProblem = Schema.is(RenderProblem);

const problem = (title: string, cause: unknown, next: string) =>
  new RenderProblem({
    title,
    detail: cause instanceof Error ? cause.message : String(cause),
    next,
  });

/** The headless shell is missing from `browsers`. */
const missing = (cause: unknown) =>
  cause instanceof Error && /Executable doesn't exist|install/i.test(cause.message);

/**
 * Builds a driver that launches Playwright's headless shell from `browsers`, and
 * installs it there with Playwright's own installer when it is missing.
 */
export function driver(options: Options): Browser.Driver {
  const browsers = options.browsers ?? NodePath.join(Cache.root(), "browsers");
  const web = options.web;
  const files = new Map<string, Uint8Array>();
  const read = (file: string) =>
    Effect.tryPromise({
      try: async () => {
        const known = files.get(file);
        if (known !== undefined) {
          return known;
        }
        const bytes = new Uint8Array(await NodeFs.readFile(file));
        files.set(file, bytes);
        return bytes;
      },
      catch: (cause) =>
        problem(
          "The render page is missing",
          cause,
          "Build the web app with `bun run --cwd apps/@mori-web build`, then render again.",
        ),
    });

  // Playwright reads where browsers live when it loads, so the path is set first.
  const playwright = Effect.promise(() => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
    return import("playwright-core");
  });

  const install = Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        options.onInstall?.(browsers);
        const cli = NodePath.join(
          NodePath.dirname(require.resolve("playwright-core/package.json")),
          "cli.js",
        );
        const child = NodeChild.spawn(
          process.execPath,
          [cli, "install", "chromium-headless-shell"],
          {
            env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers },
            stdio: ["ignore", "ignore", "pipe"],
          },
        );
        let errors = "";
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          errors += chunk;
        });
        child.once("error", reject);
        child.once("exit", (code) =>
          code === 0 ? resolve() : reject(new Error(errors || `exit code ${code}`)),
        );
      }),
    catch: (cause) =>
      problem(
        "Chromium did not install",
        cause,
        "Render with format html, or check the network and render again.",
      ),
  });

  const capture =
    (browser: Playwright.Browser) => (page: Raster.Page, options: Raster.Options) =>
      Effect.gen(function* () {
        const template = new TextDecoder().decode(
          yield* read(NodePath.join(web, "render.html")),
        );
        const markup = template.replace(
          '<div id="render"></div>',
          page.canvas === undefined
            ? `<div id="render">${page.html}</div><script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>`
            : `<div id="render"></div><script type="application/json" id="canvas">${JSON.stringify(page.canvas).replaceAll("<", String.raw`\u003c`)}</script>`,
        );
        const attempt = (scale: number) =>
          Effect.tryPromise({
            try: (signal) =>
              shoot(browser, web, markup, page, { ...options, scale }, read, signal),
            catch: (cause) =>
              isProblem(cause)
                ? cause
                : problem(
                    "The browser did not render the page",
                    cause,
                    "Render it with format html, or read the output with notebook_read (`output`).",
                  ),
          });
        const first = yield* attempt(options.scale);
        if (!("refit" in first)) {
          return first;
        }
        const second = yield* attempt(first.refit);
        return "refit" in second
          ? yield* problem(
              "The layout did not fit an image",
              "It was wider than an image may be at any scale tried.",
              "Render its frames or cells on their own.",
            )
          : second;
      });

  const launch = Effect.gen(function* () {
    const { chromium } = yield* playwright;
    const browser = yield* Effect.tryPromise({
      // Playwright turns Chromium's sandbox off by default, and renders keep it on.
      try: () => chromium.launch({ headless: true, chromiumSandbox: true, args }),
      catch: (cause) =>
        missing(cause)
          ? new Browser.Missing({ detail: String(cause) })
          : problem(
              "Chromium did not start",
              cause,
              "Render with format html instead. On Linux, Chromium's sandbox needs unprivileged user namespaces.",
            ),
    });
    return {
      capture: capture(browser),
      close: Effect.promise(() => browser.close().catch(() => undefined)),
      exited: Effect.callback<void>((resume) => {
        browser.once("disconnected", () => resume(Effect.void));
      }),
    } satisfies Browser.Instance;
  });

  return { launch, install };
}

/** The margin the Canvas view keeps around the nodes when it fits them, in CSS pixels. */
const fitMargin = 56;

/** The tallest board a canvas lays out on, a few image bands, in CSS pixels. */
const maxBoardHeight = 12_000;

/** The zoom at which content `width` canvas units wide fills an image's width. */
const boardZoom = (width: number) =>
  (Png.longEdge - 2 * fitMargin) / Math.max(1, width);

/**
 * Presses Zoom to fit once the stage has the window's size, waits for the camera to
 * come to rest, and reads the zoom it chose and the size of the nodes it framed in
 * canvas units.
 */
const fitCanvas = (tab: Playwright.Page) =>
  tab.evaluate(async () => {
    // The stage reads a new window size from a resize observer, which reports it
    // before the next frame paints.
    for (const _ of [1, 2]) {
      await new Promise((resolve) => {
        requestAnimationFrame(resolve);
      });
    }
    document.querySelector<HTMLElement>('[data-camera="fit"]')?.click();
    // The camera flies to its fit, so read it once it holds still for a few frames.
    const layer = document.querySelector<HTMLElement>("[data-canvas-layer]");
    const transform = () => (layer === null ? "" : getComputedStyle(layer).transform);
    let last = transform();
    let still = 0;
    for (let waited = 0; waited < 10_000 && still < 4; waited += 100) {
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      const now = transform();
      still = now === last ? still + 1 : 0;
      last = now;
    }
    const zoom = layer === null ? 1 : new DOMMatrixReadOnly(last).a;
    const boxes = [...document.querySelectorAll("[data-canvas-layer] [data-node]")].map(
      (node) => node.getBoundingClientRect(),
    );
    const left = Math.min(...boxes.map((box) => box.left));
    const right = Math.max(...boxes.map((box) => box.right));
    const top = Math.min(...boxes.map((box) => box.top));
    const bottom = Math.max(...boxes.map((box) => box.bottom));
    return {
      zoom,
      content:
        boxes.length === 0
          ? { width: 0, height: 0 }
          : { width: (right - left) / zoom, height: (bottom - top) / zoom },
    };
  });

/** Loads `document` in a fresh context, waits for it to settle, and screenshots its band. */
async function shoot(
  browser: Playwright.Browser,
  web: string,
  markup: string,
  page: Raster.Page,
  options: Raster.Options,
  read: (file: string) => Effect.Effect<Uint8Array, RenderProblem>,
  signal: AbortSignal,
): Promise<Raster.Image | { readonly refit: number }> {
  const context = await browser.newContext({
    viewport: page.canvas === undefined ? viewport : board,
    deviceScaleFactor: options.scale,
    colorScheme: options.theme,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const close = () => context.close().catch(() => undefined);
  // Relation queries in flight and when the last one ended, so the capture waits for
  // the column profiles a table loads once it hydrates.
  const queries = { open: 0, settled: Date.now() };
  signal.addEventListener("abort", () => void close(), { once: true });
  try {
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        await route.abort("blockedbyclient");
        return;
      }
      if (url.pathname === "/") {
        await route.fulfill({ status: 200, contentType: "text/html", body: markup });
        return;
      }
      // A table's rows and column profiles, which the page reads through the gateway
      // path the web uses. Nothing else reaches the host.
      const query = relationQuery.exec(url.pathname)?.[1];
      if (query !== undefined && route.request().method() === "POST") {
        if (page.relay === undefined) {
          await route.abort("blockedbyclient");
          return;
        }
        queries.open += 1;
        const answer = await page
          .relay(query, route.request().postData() ?? "")
          .finally(() => {
            queries.open -= 1;
            queries.settled = Date.now();
          });
        await route.fulfill({
          status: answer.status,
          contentType: answer.type,
          body: answer.body,
        });
        return;
      }
      const relative = NodePath.normalize(decodeURIComponent(url.pathname)).replace(
        /^[/\\]+/,
        "",
      );
      if (!relative.startsWith("assets") || relative.includes("..")) {
        await route.abort("blockedbyclient");
        return;
      }
      const body = await Effect.runPromise(
        Effect.result(read(NodePath.join(web, relative))),
      );
      if (body._tag === "Failure") {
        await route.abort("blockedbyclient");
        return;
      }
      await route.fulfill({
        status: 200,
        contentType:
          types.get(NodePath.extname(relative)) ?? "application/octet-stream",
        body: Buffer.from(body.success),
      });
    });
    const tab = await context.newPage();
    tab.on("popup", (popup) => void popup.close());
    await tab.goto(`${origin}/`, { waitUntil: "load" });
    await tab.waitForFunction(
      () => document.documentElement.dataset.ready !== undefined,
    );
    while (queries.open > 0 || Date.now() - queries.settled < quiet) {
      await tab.waitForTimeout(25);
    }
    const ready = await tab.evaluate(() => ({
      ready: document.documentElement.dataset.ready,
      cause: document.documentElement.dataset.cause ?? "",
    }));
    if (ready.ready !== "true") {
      throw new RenderProblem({
        title: "The render page failed",
        detail: ready.cause,
        next: "Render it with format html, or read the output with notebook_read (`output`).",
      });
    }
    let zoom: number | undefined;
    if (page.canvas !== undefined) {
      // The stage fitted its camera to the nodes' first sizes. Tables and charts have
      // their final sizes now, so fit again, as a person would press Zoom to fit.
      const fitted = await fitCanvas(tab);
      zoom = fitted.zoom;
      // A canvas whose fit leaves its text small lays out on a board as large as the
      // content at a readable zoom, as wide as an image may be and banded below.
      const at = Math.min(Raster.readableZoom, boardZoom(fitted.content.width));
      if (fitted.zoom < at - 0.01) {
        await tab.setViewportSize({
          width: Math.ceil(fitted.content.width * at + 2 * fitMargin),
          height: Math.min(
            maxBoardHeight,
            Math.ceil(fitted.content.height * at + 2 * fitMargin),
          ),
        });
        zoom = (await fitCanvas(tab)).zoom;
      }
    }
    const root = tab.locator(".render-root").first();
    const box = await root.boundingBox();
    if (box === null) {
      throw new Error("The render page shows nothing.");
    }
    // A layout wider than an image may be draws again at the scale that fits it.
    const fits = Math.floor((Png.longEdge / box.width) * 100) / 100;
    if (box.width * options.scale > Png.longEdge + 0.5) {
      return { refit: fits };
    }
    const band = Png.cut(
      Math.round(box.height * options.scale),
      options.scale,
      options.offset,
    );
    const png = new Uint8Array(
      await tab.screenshot({
        type: "png",
        fullPage: true,
        animations: "disabled",
        clip: {
          x: box.x,
          y: box.y + band.top / options.scale,
          width: box.width,
          height: band.height / options.scale,
        },
      }),
    );
    const size = Png.size(png) ?? { width: 0, height: 0 };
    return {
      png,
      width: size.width,
      height: size.height,
      scale: options.scale,
      clipped: band.clipped,
      next: band.next,
      total: Math.round(box.height),
      zoom,
    };
  } finally {
    await close();
  }
}

/**
 * Draws SVG with resvg and pages in a shared headless Chromium, started on the first
 * page and installed into mori's cache first when it is missing.
 */
export const layer = (
  options: Options & Browser.Options,
): Layer.Layer<Raster.Service> =>
  Layer.effect(
    Raster.Service,
    Effect.gen(function* () {
      const browser = yield* Browser.make(driver(options), options);
      return Raster.make(browser.page);
    }),
  );
