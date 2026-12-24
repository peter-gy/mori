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
 * The web build is read whole on the first render and kept, so every page is drawn by
 * the files whose digest {@link Raster.Interface.build} reports. A table whose rows or
 * profiles don't arrive still draws, and the image says what is missing from it. An
 * interrupted capture closes its context and aborts the queries it relayed.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { HtmlServer } from "effect/ui/html";
import { Duration, Effect, Exit, Layer, Schema } from "effect";
import type { Scope } from "effect";
import type * as Playwright from "playwright-core";
import * as Browser from "./Browser.ts";
import * as Cache from "./Cache.ts";
import * as Media from "./Media.ts";
import * as Png from "./Png.ts";
import * as Raster from "./Raster.ts";
import { RenderProblem } from "./Problem.ts";
import * as Version from "./internal/version.ts";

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

/** How long Playwright's installer may take, in milliseconds. */
const installTimeout = 10 * 60_000;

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

/** The web build's files, read once they are first needed and again after a failure. */
const load = (web: string) =>
  Effect.cachedWithTTL(
    Effect.tryPromise({
      try: async () => {
        const files = await Version.read(web);
        const template = files.get("render.html");
        if (template === undefined) {
          throw new Error(`${web} holds no render.html.`);
        }
        return {
          files,
          template: new TextDecoder().decode(template),
          digest: Version.digest(files),
        };
      },
      catch: (cause) =>
        problem(
          "The render page is missing",
          cause,
          "Build the web app with `bun run --cwd apps/@mori-web build`, then render again.",
        ),
    }),
    (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  );

type Build = Effect.Success<Effect.Success<ReturnType<typeof load>>>;

/**
 * Builds a driver that launches Playwright's headless shell from `browsers`, installs it
 * there with Playwright's own installer when it is missing, and draws with `build`.
 */
function driver(
  options: Options,
  build: Effect.Effect<Build, RenderProblem>,
): Browser.Driver {
  const browsers = options.browsers ?? NodePath.join(Cache.root(), "browsers");

  // Playwright reads where browsers live when it loads, so the path is set first.
  const playwright = Effect.promise(() => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
    return import("playwright-core");
  });

  const install = Effect.tryPromise({
    try: (signal) =>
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
            timeout: installTimeout,
            // Closing the renderer ends an install under way.
            signal,
          },
        );
        let errors = "";
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
          errors += chunk;
        });
        child.once("error", reject);
        child.once("exit", (code, signal) =>
          code === 0
            ? resolve()
            : reject(new Error(errors || `It ended with ${signal ?? `code ${code}`}.`)),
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
        const { files, template } = yield* build;
        const markup = template.replace('<div id="render"></div>', () =>
          page.canvas === undefined
            ? `<div id="render">${page.html}</div><script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>`
            : `<div id="render"></div><script type="application/json" id="canvas">${JSON.stringify(page.canvas).replaceAll("<", String.raw`\u003c`)}</script>`,
        );
        const attempt = (scale: number) =>
          Effect.gen(function* () {
            const context = yield* opened(browser, page, { ...options, scale });
            return yield* Effect.tryPromise({
              try: (signal) =>
                shoot(context, files, markup, page, { ...options, scale }, signal),
              catch: failed,
            });
          }).pipe(Effect.scoped);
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
    const { browser, close } = yield* Effect.tryPromise({
      try: async (signal) => {
        const launched = await chromium.launch({
          headless: true,
          // Playwright turns Chromium's sandbox off by default, and renders keep it on.
          chromiumSandbox: true,
          args,
          // By default Playwright ends the process on Ctrl-C once Chromium closed, before
          // hosts in this process removed their records and stopped their engines.
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
        });
        // Without the id the browser closes as it would on its own.
        const leader = await processOf(launched).catch(() => undefined);
        const close = closing(launched, leader);
        if (signal.aborted) {
          await close();
        }
        return { browser: launched, close };
      },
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
      close: Effect.promise(close),
      exited: Effect.callback<void>((resume) => {
        browser.once("disconnected", () => resume(Effect.void));
        // One that exited right after its launch sends no event any more.
        if (!browser.isConnected()) {
          resume(Effect.void);
        }
      }),
    } satisfies Browser.Instance;
  });

  return { launch, install };
}

/** The id of the browser's main process, which leads a process group of its own. */
async function processOf(browser: Playwright.Browser): Promise<number | undefined> {
  const devtools = await browser.newBrowserCDPSession();
  const { processInfo } = await devtools.send("SystemInfo.getProcessInfo");
  await devtools.detach();

  return processInfo.find(({ type }) => type === "browser")?.id;
}

/**
 * Closes `browser` by ending its processes.
 *
 * Chromium asks its network service to exit and waits up to ten seconds for it. On macOS
 * the service can ignore that, and then whoever ends `mori` waits as long. A capture has
 * its pixels by now and the profile is thrown away, so nothing is lost. Playwright, told
 * first that the browser closes, removes the profile once the processes are gone.
 */
const closing =
  (browser: Playwright.Browser, leader: number | undefined) =>
  async (): Promise<void> => {
    // The id of a browser that already exited may belong to another program by now.
    const runs = browser.isConnected();
    const closed = browser.close().catch(() => undefined);

    if (runs && leader !== undefined) {
      try {
        process.kill(-leader, "SIGKILL");
      } catch {
        // It ended already, or leads no group here, and closes as it would on its own.
      }
    }
    await closed;
  };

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

const failed = (cause: unknown) =>
  isProblem(cause)
    ? cause
    : problem(
        "The browser did not render the page",
        cause,
        "Render it with format html, or read the output with notebook_read (`output`).",
      );

/**
 * A fresh browser context, closed with its scope. A context that opens after its render
 * was interrupted closes at once.
 */
const opened = (
  browser: Playwright.Browser,
  page: Raster.Page,
  options: Raster.Options,
): Effect.Effect<Playwright.BrowserContext, RenderProblem, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async (signal) => {
        const context = await browser.newContext({
          viewport: page.canvas === undefined ? viewport : board,
          deviceScaleFactor: options.scale,
          colorScheme: options.theme,
          ...(page.zone !== undefined && { timezoneId: page.zone }),
          reducedMotion: "reduce",
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        if (signal.aborted) {
          await context.close();
        }
        return context;
      },
      catch: failed,
    }),
    (context) => Effect.promise(() => context.close().catch(() => undefined)),
    { interruptible: true },
  );

/** Answers the queries of a page whose render reaches no host. */
const unrelayed: Raster.Relay = () =>
  Promise.reject(new Error("the render reaches no host"));

/** Loads `markup` in `context`, waits for it to settle, and screenshots its band. */
async function shoot(
  context: Playwright.BrowserContext,
  files: Version.Files,
  markup: string,
  page: Raster.Page,
  options: Raster.Options,
  signal: AbortSignal,
): Promise<Raster.Image | { readonly refit: number }> {
  // Relation queries in flight and when the last one ended, so the capture waits for
  // the column profiles a table loads once it hydrates.
  const queries = { open: 0, settled: Date.now() };
  // Why relation queries went unanswered, which leaves a hole in the picture.
  const unanswered: Array<string> = [];
  const ended = new AbortController();
  const relayed = AbortSignal.any([signal, ended.signal]);
  const relay = page.relay ?? unrelayed;
  const answer = async (route: Playwright.Route) => {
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
      queries.open += 1;
      const body = route.request().postData() ?? "";
      const reply = await relay(query, body, relayed)
        .catch((error: unknown) => {
          unanswered.push(
            `a table's query failed with ${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .finally(() => {
          queries.open -= 1;
          queries.settled = Date.now();
        });
      if (reply === undefined) {
        await route.abort("failed");
        return;
      }
      if (reply.status >= 400) {
        unanswered.push(`the host answered ${reply.status} to a table's query`);
      }
      await route.fulfill({
        status: reply.status,
        contentType: reply.type,
        body: reply.body,
      });
      return;
    }
    const name = decodeURIComponent(url.pathname.slice(1));
    const body = name.startsWith("assets/") ? files.get(name) : undefined;
    if (body === undefined) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: types.get(NodePath.extname(name)) ?? "application/octet-stream",
      body: Buffer.from(body),
    });
  };
  try {
    // A page that closed no longer takes its answer.
    await context.route("**/*", (route) => answer(route).catch(() => undefined));
    const tab = await context.newPage();
    tab.on("popup", (popup) => void popup.close());
    await tab.goto(`${origin}/`, { waitUntil: "load" });
    await tab.waitForFunction(
      () => document.documentElement.dataset.ready !== undefined,
    );
    const quieted = async () => {
      while (queries.open > 0 || Date.now() - queries.settled < quiet) {
        await tab.waitForTimeout(25);
      }
    };
    await quieted();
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
      await quieted();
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
    const incomplete = await tab.locator(Media.incomplete).count();
    const size = Png.size(png) ?? { width: 0, height: 0 };
    return {
      png,
      width: size.width,
      height: size.height,
      scale: options.scale,
      clipped: band.clipped,
      next: band.next,
      total: Math.round(box.height),
      missing:
        unanswered.length === 0 && incomplete > 0
          ? ["a table never showed its rows"]
          : [...new Set(unanswered)],
      zoom,
    };
  } finally {
    ended.abort();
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
      const build = yield* load(options.web);
      const browser = yield* Browser.make(driver(options, build), options);
      return yield* Raster.make({
        page: browser.page,
        // Without a web build every page fails, and a failure is never kept.
        build: Effect.match(build, {
          onSuccess: ({ digest }) => digest,
          onFailure: () => "none",
        }),
      });
    }),
  );
