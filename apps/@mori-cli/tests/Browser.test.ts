/**
 * The production web build in a real browser, served by `mori web`'s gateway with a
 * JavaScript host: launching from the printed link, editing and running a cell from
 * the keyboard, and keeping a cell's HTML in a frame that can't reach the page.
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as NodeUtil from "node:util";
import { JsHost } from "@mori/js";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const root = NodeUrl.fileURLToPath(new URL("../../..", import.meta.url));
const execFile = NodeUtil.promisify(NodeChild.execFile);

const notebook = [
  "// @cell rate",
  "const rate = 2;",
  "",
  "// @cell doubled",
  "rate * 2",
  "",
  "// @cell page",
  'html`<p>Rendered in a frame at ${rate}</p><img src="x" onerror="parent.document.title = \'reached\'">`',
  "",
].join("\n");

/**
 * Forty value cells, each followed by a cell that renders HTML, more than a pane
 * shows at once.
 */
const long = Array.from(
  { length: 40 },
  (_, index) =>
    `// @cell c${index}\nconst c${index} = ${index};\n\n// @cell h${index}\nhtml\`<p>Output ${index}</p>\`\n`,
).join("\n");

let scope: Scope.Closeable;
let browser: Playwright.Browser;
let open: string;
let directory: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-browser-"));
  const web = NodePath.join(directory, "web");
  const notebooks = NodePath.join(directory, "notebooks");

  await NodeFs.mkdir(notebooks);
  await NodeFs.writeFile(NodePath.join(notebooks, "model.js"), notebook);
  await NodeFs.writeFile(NodePath.join(notebooks, "long.js"), long);
  await NodeFs.writeFile(NodePath.join(notebooks, "conflict.js"), notebook);
  await execFile(
    NodePath.join(root, "node_modules/.bin/vp"),
    ["build", "--outDir", web, "--emptyOutDir"],
    { cwd: NodePath.join(root, "apps/@mori-web") },
  );

  scope = await Effect.runPromise(Scope.make());
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: JsHost.layer({ root: notebooks }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });

      return yield* Web.serve({
        port: 0,
        web,
        launchKey: "browser-key",
        discover: false,
        hosts: [
          {
            id: "js",
            name: "JavaScript",
            url: js.api,
            token: js.token,
            engine: "js",
          },
        ],
      });
    }).pipe(Scope.provide(scope)),
  );

  open = served.open;
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

it("launches, edits and runs a cell from the keyboard, and isolates HTML output", async () => {
  const page = await browser.newPage();
  const errors: Array<string> = [];

  page.on("pageerror", (error) => errors.push(error.message));

  try {
    await page.goto(open);
    await expect.poll(() => page.url()).not.toContain("key=");
    await page.getByRole("link", { name: /^model\.js/ }).click();

    const notebookPane = page.getByRole("region", { name: "Notebook view" });
    const code = notebookPane.getByRole("textbox", { name: "Code of rate" });

    await code.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("const rate = 5;");
    await page.keyboard.press("Shift+Enter");

    const doubled = notebookPane.getByRole("article", { name: /doubled/ });

    await expect
      .poll(() => doubled.locator(".media-text").textContent(), { timeout: 30_000 })
      .toBe("10");

    const frame = page.frameLocator("iframe.media-html");

    await expect
      .poll(() => frame.getByText("Rendered in a frame at 5").count(), {
        timeout: 30_000,
      })
      .toBe(1);
    expect(
      await page.locator("iframe.media-html").getAttribute("sandbox"),
    ).not.toContain("allow-same-origin");
    expect(
      await page
        .locator("iframe.media-html")
        .evaluate((element: HTMLIFrameElement) => element.contentDocument === null),
    ).toBe(true);

    const output = page.frames().find((candidate) => candidate !== page.mainFrame());

    expect(await output?.evaluate(() => globalThis.origin)).toBe("null");
    expect(
      await output?.evaluate(() => {
        try {
          return parent.document.title;
        } catch {
          return "refused";
        }
      }),
    ).toBe("refused");
    expect(await page.title()).not.toBe("reached");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 120_000);

it("mounts a long notebook's editors and output frames as they come near", async () => {
  const page = await browser.newPage();

  try {
    await page.goto(open);
    await page.getByRole("link", { name: /^long\.js/ }).click();

    const notebookPane = page.getByRole("region", { name: "Notebook view" });

    await page.getByRole("button", { name: /^Run stale/ }).click();
    await expect
      .poll(
        () =>
          page.frameLocator("iframe.media-html").first().getByText("Output 0").count(),
        { timeout: 30_000 },
      )
      .toBe(1);

    const editors = notebookPane.getByRole("textbox");
    const frames = page.locator("iframe.media-html");

    expect(await editors.count()).toBeLessThan(40);
    expect(await frames.count()).toBeLessThan(40);
    expect(
      await notebookPane.getByRole("textbox", { name: "Code of c39" }).count(),
    ).toBe(0);

    await notebookPane
      .getByRole("article", { name: "Cell 79: c39" })
      .scrollIntoViewIfNeeded();

    await expect
      .poll(() => notebookPane.getByRole("textbox", { name: "Code of c39" }).count())
      .toBe(1);
    await expect
      .poll(() =>
        page.frameLocator("iframe.media-html").last().getByText("Output 39").count(),
      )
      .toBe(1);
    expect(await frames.count()).toBeLessThan(40);
  } finally {
    await page.close();
  }
}, 120_000);

it("keeps edits, reloads the file, or overwrites it when a save finds an external change", async () => {
  const page = await browser.newPage();
  const path = NodePath.join(directory, "notebooks", "conflict.js");
  try {
    await page.goto(open);
    await page.getByRole("link", { name: /^conflict\.js/ }).click();
    const code = page.getByRole("textbox", { name: "Code of rate" });
    const keepEditing = page.getByRole("button", { name: "Keep editing" });
    const edit = async (value: number) => {
      await code.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.insertText(`const rate = ${value};`);
      await page.keyboard.press("Shift+Enter");
      await keepEditing.waitFor();
    };
    await code.waitFor();
    const external = notebook.replace("rate = 2", "rate = 9");
    await NodeFs.writeFile(path, external);
    await edit(4);
    await keepEditing.click();
    await keepEditing.waitFor({ state: "hidden" });
    expect(await code.inputValue()).toBe("const rate = 4;");
    expect(await NodeFs.readFile(path, "utf8")).toBe(external);

    await edit(5);
    await page.getByRole("button", { name: "Reload the file" }).click();
    await expect.poll(() => code.inputValue()).toBe("const rate = 9;");
    expect(await NodeFs.readFile(path, "utf8")).toBe(external);

    await NodeFs.writeFile(path, notebook.replace("rate = 2", "rate = 10"));
    await edit(6);
    await page.getByRole("button", { name: "Save this revision over it" }).click();
    await keepEditing.waitFor({ state: "hidden" });
    await expect.poll(() => NodeFs.readFile(path, "utf8")).toContain("const rate = 6;");
  } finally {
    await page.close();
  }
}, 120_000);
