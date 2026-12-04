/**
 * `conference.mori` in `mori demo` and the production web build: one run reaches every
 * engine of the composite and every host its links read, and the `in_person` live
 * value redraws the Lua map. Without a marimo checkout, only the Python cells and the
 * marimo link fail.
 */
import * as Child from "node:child_process";
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Util from "node:util";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const root = Path.resolve(import.meta.dirname, "../../..");
const main = Path.join(root, "apps/@mori-cli/src/main.ts");
const checkout = process.env.MARIMO_CHECKOUT;
const demos = new Set<Child.ChildProcess>();
let browser: Playwright.Browser;
let directory: string;
let web: string;

beforeAll(async () => {
  directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-conference-browser-"));
  web = Path.join(directory, "web");
  await Util.promisify(Child.execFile)(
    Path.join(root, "node_modules/.bin/vp"),
    ["build", "--outDir", web],
    { cwd: Path.join(root, "apps/@mori-web") },
  );
  browser = await Playwright.chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all(
    [...demos].map(
      (child) =>
        new Promise<void>((resolve) => {
          child.once("exit", () => resolve());
          child.kill("SIGTERM");
        }),
    ),
  );
  if (directory) {
    await Fs.rm(directory, { recursive: true, force: true });
  }
});

/** Starts `mori demo` in a fresh directory and answers its launch link. */
async function demo(name: string, marimo: string | undefined) {
  const cwd = await Fs.mkdtemp(Path.join(directory, `${name}-`));
  const args = [main, "demo", "examples", "--port", "0", "--no-discovery"];
  const child = Child.spawn(
    "bun",
    [
      ...args,
      "--print-launch-link",
      "--web",
      web,
      ...(marimo ? ["--marimo", marimo] : []),
    ],
    {
      cwd,
      env: { ...process.env, XDG_STATE_HOME: cwd, MARIMO_CHECKOUT: "" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  demos.add(child);
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));

  return new Promise<string>((resolve, reject) => {
    const timer = setInterval(() => {
      const link = /web\s+(http:\/\/\S+#key=\S+)/.exec(output)?.[1];

      if (link !== undefined) {
        clearInterval(timer);
        resolve(link);
      }
    }, 100);
    child.once("exit", () => {
      clearInterval(timer);
      reject(new Error("mori demo exited:\n" + output));
    });
  });
}

/** Opens `conference.mori` beside the Inputs pane and runs every cell. */
async function run(page: Playwright.Page, launch: string) {
  await page.goto(launch);
  await page.getByRole("link", { name: /^conference\.mori/ }).click();
  const workspace = new URL(page.url());
  workspace.searchParams.set("panes", "notebook,inputs");
  await page.goto(workspace.toString());
  await page.getByRole("button", { name: /^Run notebook/ }).click();
  await page.getByRole("img", { name: /^259 journeys to ETH Zurich$/ }).waitFor({
    timeout: 120_000,
  });
}

const cell = (page: Playwright.Page, id: string) =>
  page.getByRole("article", { name: new RegExp(`^Cell \\d+: ${id}$`) });

/**
 * Waits until a cell shows `content`, in its own markup or in HTML output that renders
 * in a frame of its own. The notebook mounts outputs near the viewport, so the cell
 * scrolls into view first.
 */
async function shows(page: Playwright.Page, id: string, content: string | RegExp) {
  const article = cell(page, id);
  const frame = article.locator("iframe").first();
  const count = async () => {
    await article.scrollIntoViewIfNeeded();

    return (
      (await article.getByText(content).count()) +
      ((await frame.count())
        ? await frame.contentFrame().getByText(content).count()
        : 0)
    );
  };

  await expect.poll(count, { timeout: 30_000 }).toBeGreaterThan(0);
}

/** Checks the cells every engine but Python runs, and the links to every other host. */
async function expectEnginesAndLinks(page: Playwright.Page) {
  await shows(page, "intro", "Next year's conference");
  await page
    .getByRole("grid", { name: "Rows of travel" })
    .getByRole("gridcell", { name: "University of Melbourne", exact: true })
    .waitFor();
  await page
    .getByRole("grid", { name: "Rows of break_order" })
    .getByRole("gridcell", { name: "Espresso beans", exact: true })
    .waitFor();
  await shows(page, "attending", /259 of 432 people travel/);

  const links = {
    graph: "research_graph.sqlite",
    subscription: "pricing.js",
    pattern: "automata.lua",
    shop: "shop.malloynb",
    catalog: "catalog.malloy",
    cafe: "coffee.mori",
  };
  for (const [id, source] of Object.entries(links)) {
    await shows(
      page,
      id,
      new RegExp(`${source.replace(".", String.raw`\.`)} · .* · resolved`),
    );
  }
  // The café's busiest hour comes from coffee.mori, and the badge's rule from automata.lua.
  await shows(page, "verdict", /the café's busiest hour pours 78/);
  // Every reader ran from the values it now shows, so no cell needs another run.
  await page.getByRole("button", { name: "Run stale 0" }).waitFor();
  const badge = cell(page, "badge").getByRole("img");
  await badge.scrollIntoViewIfNeeded();
  expect(await badge.getAttribute("aria-description")).toBe(
    "Rule 30 grown from one cell above the conference name.",
  );
}

it.skipIf(!checkout)(
  "runs every engine and reads every host, and the live share redraws the map",
  async () => {
    const launch = await demo("python", checkout);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    try {
      await run(page, launch);
      await expectEnginesAndLinks(page);
      await shows(page, "growth", /grow by \d+% a year/);
      await shows(page, "fair_share", "One trip spends");
      await shows(page, "budget", /carbon_budget\.py · marimo · resolved/);

      const share = page
        .getByRole("region", { name: "Inputs view" })
        .getByRole("spinbutton", { name: "in_person" });
      await share.focus();
      const started = performance.now();
      await share.press("ArrowUp");
      await page.getByRole("img", { name: /^281 journeys to ETH Zurich$/ }).waitFor();
      expect(performance.now() - started).toBeLessThan(2000);
      await shows(page, "fair_share", "One trip spends");
      await page.getByRole("button", { name: "Run stale 0" }).waitFor();
    } finally {
      await page.close();
    }
  },
  300_000,
);

it("runs every other engine and link when the demo has no marimo checkout", async () => {
  const launch = await demo("plain", undefined);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  try {
    await run(page, launch);
    await expectEnginesAndLinks(page);
    for (const id of ["growth", "fair_share"]) {
      await shows(page, id, "This host has no python engine");
    }
    await shows(page, "budget", /No grant admits a notebook/);
  } finally {
    await page.close();
  }
}, 300_000);
