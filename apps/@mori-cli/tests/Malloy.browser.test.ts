/**
 * Malloy notebooks in the production web build: a notebook whose query result fills
 * the table viewer and follows a parameter, and a composite notebook whose Malloy
 * cells read SQL and JavaScript tables, feed a Lua drawing, and link a Malloy query.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { ComposeHost, Engines } from "@mori/compose";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Malloy } from "@mori/malloy/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Sources from "../src/Sources.ts";
import * as Web from "../src/Web.ts";

const root = Path.resolve(import.meta.dirname, "../../..");
const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  // Grants name real paths, as a link resolves them.
  directory = await Fs.realpath(
    await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-malloy-browser-")),
  );
  const web = inject("web");
  const malloy = await FileHost.examples(
    Path.join(directory, "malloy"),
    Malloy.examples,
  );
  // Each viewport opens its own copy, so each starts from the file's parameters with
  // no runtime, while the composite links the original.
  for (const copy of ["desk.malloynb", "phone.malloynb"]) {
    await Fs.copyFile(Path.join(malloy, "shop.malloynb"), Path.join(malloy, copy));
  }
  const compose = Path.join(directory, "compose");

  await Fs.mkdir(compose);
  await Fs.copyFile(
    Path.join(root, "examples/compose/coffee.mori"),
    Path.join(compose, "coffee.mori"),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const malloyHost = yield* serveHost({
        host: Malloy.host({ root: malloy }),
        port: 0,
        discovery: false,
        name: "mori-malloy",
      });
      const grant: ComposeHost.Grant = {
        name: "mori-malloy",
        engine: "malloy",
        url: malloyHost.api,
        token: malloyHost.token,
        paths: [Path.join(malloy, "shop.malloynb")],
        operations: ["mori.value.read"],
      };
      yield* Effect.promise(() => Sources.seed(grant, "shop.malloynb", ["regulars"]));
      const composeHost = yield* serveHost({
        host: ComposeHost.layer({
          root: compose,
          state: Path.join(directory, "state"),
          engines: [Engines.sql, Engines.js, Engines.lua, Engines.malloy],
          grants: [grant],
        }),
        port: 0,
        discovery: false,
        name: "mori-compose",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "malloy-browser-test",
        discover: false,
        hosts: [
          {
            id: "malloy",
            name: "Malloy",
            engine: "malloy",
            url: malloyHost.api,
            token: malloyHost.token,
          },
          {
            id: "compose",
            name: "Composite",
            engine: "compose",
            url: composeHost.api,
            token: composeHost.token,
          },
        ],
      });
    }).pipe(Scope.provide(scope)),
  );

  launch = served.open;
  browser = await Playwright.chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await Fs.rm(directory, { recursive: true, force: true });
  }
});

it.each([
  { file: "desk.malloynb", width: 1440, height: 900 },
  { file: "phone.malloynb", width: 390, height: 844 },
])(
  "runs a Malloy notebook into the table viewer and follows its region at $width px",
  async ({ file, width, height }) => {
    const page = await browser.newPage({ viewport: { width, height } });

    try {
      await page.goto(launch);
      await page
        .getByRole("link", {
          name: new RegExp(`^${file.replace(".", String.raw`\.`)}`),
        })
        .click();
      const workspace = new URL(page.url());
      workspace.searchParams.set("panes", "notebook,inputs");
      await page.goto(workspace.toString());
      await page.getByRole("button", { name: /^Run document/ }).click();
      const regulars = page.getByRole("grid", { name: "Rows of regulars" });

      await regulars.getByRole("gridcell", { name: "Ben Moss", exact: true }).waitFor({
        timeout: 30_000,
      });
      // The compiled SQL waits under the result, closed until the reader opens it.
      const entry = page.locator(".console-media").first();
      await entry.scrollIntoViewIfNeeded();
      const compiled = entry.locator("iframe").contentFrame();
      const sql = compiled.locator("pre");
      await compiled.getByText("Compiled SQL").waitFor();
      expect(await sql.isVisible()).toBe(false);
      await compiled.getByText("Compiled SQL").click();
      await expect.poll(() => sql.isVisible()).toBe(true);
      expect(await sql.textContent()).toContain("SELECT");
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      // A phone opens Inputs as a sheet over the notebook.
      if (width === 390) {
        // The bar of views returns when the reader scrolls up.
        await page
          .locator(".pane-body")
          .first()
          .evaluate((pane) => pane.scrollBy(0, -60));
        await page
          .getByRole("navigation", { name: "Views" })
          .getByRole("button", { name: "Inputs" })
          .click();
      }
      const inputs = page.getByRole("region", { name: "Inputs view" });
      const region = inputs.getByRole("textbox", { name: "region" });

      await region.fill("East");
      await inputs.getByRole("button", { name: "Apply" }).click();
      await regulars
        .getByRole("gridcell", { name: "Chloe Moss", exact: true })
        .waitFor({
          timeout: 30_000,
        });
      expect(
        await regulars.getByRole("gridcell", { name: "Ben Moss", exact: true }).count(),
      ).toBe(0);
    } finally {
      await page.close();
    }
  },
  90_000,
);

it("draws a composite day whose Malloy cells read SQL, JavaScript, and a linked query", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    await page.goto(launch);
    await page.getByRole("link", { name: /^coffee\.mori/ }).click();
    await page.getByRole("button", { name: /^Run document/ }).click();
    const chart = page.getByRole("img", { name: "Cups sold by hour" });

    await chart.waitFor({ timeout: 60_000 });
    const svg = decodeURIComponent((await chart.getAttribute("src")) ?? "");
    expect(svg).toContain(">coffee</text>");
    expect(await chart.getAttribute("aria-description")).toMatch(
      /rush hours at 60 cups or more$/,
    );
    const loyal = page.getByRole("grid", { name: "Rows of loyal" });

    // A table reads its rows once someone is near its cell.
    await page.getByRole("article", { name: /: loyal$/ }).scrollIntoViewIfNeeded();
    await loyal
      .getByRole("gridcell", { name: "6", exact: true })
      .waitFor({ timeout: 30_000 });
    expect(await loyal.getByRole("gridcell", { name: "6", exact: true }).count()).toBe(
      1,
    );
  } finally {
    await page.close();
  }
}, 120_000);
