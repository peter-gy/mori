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
import { ComposeHost, Engines, writeExamples } from "@mori/compose";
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
  'html`<p>Rendered in a frame at ${rate}</p><img src="/output-image.png" onerror="parent.document.title = \'reached\'">`',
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
let upstream: { api: string; token: string };

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-browser-"));
  const web = NodePath.join(directory, "web");
  const notebooks = NodePath.join(directory, "notebooks");
  const manual = NodePath.join(directory, "manual");

  await NodeFs.mkdir(notebooks);
  await NodeFs.mkdir(manual);
  const checkout = process.env.MARIMO_CHECKOUT;
  const composite = NodePath.join(directory, "composite");

  if (checkout) {
    await writeExamples(composite);
  }
  await NodeFs.writeFile(NodePath.join(notebooks, "model.js"), notebook);
  await NodeFs.writeFile(NodePath.join(notebooks, "long.js"), long);
  await NodeFs.writeFile(NodePath.join(notebooks, "conflict.js"), notebook);
  await NodeFs.writeFile(
    NodePath.join(notebooks, "variables.js"),
    "// @cell rate\nconst rate = 2;\n",
  );
  await NodeFs.writeFile(
    NodePath.join(notebooks, "large-output.js"),
    '// @cell output\n"abc🌱".repeat(7000) + "end of output";\n',
  );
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

      upstream = yield* serveHost({
        host: JsHost.layer({ root: manual }),
        port: 0,
        discovery: false,
        name: "manual-fixture",
      });

      const compose = checkout
        ? yield* serveHost({
            host: ComposeHost.layer({
              root: composite,
              state: NodePath.join(directory, "state"),
              engines: [Engines.sql(), Engines.python({ checkout }), Engines.js()],
            }),
            port: 0,
            discovery: false,
            name: "mori-compose",
          })
        : undefined;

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
          ...(compose === undefined
            ? []
            : [
                {
                  id: "compose",
                  name: "Composite",
                  url: compose.api,
                  token: compose.token,
                  engine: "compose",
                },
              ]),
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

it("serves the marks' and fonts' notices with the built app", async () => {
  const response = await fetch(new URL("/THIRD-PARTY-NOTICES.txt", open));
  expect(response.status).toBe(200);
  const notices = await response.text();
  for (const notice of [
    "Copyright (c) 2015 konpa",
    "redrawn from marimo's MarimoIcon",
    "Copyright 2026 Marimo. All rights reserved.",
    "Apache License",
    "Copyright 2016 The Inter Project Authors",
    "Copyright 2020 The JetBrains Mono Project Authors",
    "SIL OPEN FONT LICENSE",
  ]) {
    expect(notices).toContain(notice);
  }
});

it("launches, edits and runs a cell from the keyboard, and isolates HTML output", async () => {
  const page = await browser.newPage();
  const errors: Array<string> = [];
  const imageRequests: Array<string> = [];

  await page.route("**/output-image.png", (route) => {
    imageRequests.push(route.request().url());

    return route.fulfill({ status: 204 });
  });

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
    expect(imageRequests).toEqual([]);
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

it("accepts a launch link in an already-open tab", async () => {
  const page = await browser.newPage();

  try {
    const origin = new URL(open).origin;
    await page.goto(origin);
    await page
      .getByRole("heading", { name: "Open mori from its launch link" })
      .waitFor();
    await page.goto(open);
    await page.getByRole("link", { name: /^model\.js/ }).waitFor();
    expect(page.url()).toBe(origin + "/");
  } finally {
    await page.close();
  }
}, 120_000);

it("retries a launch exchange after the address bar has been cleared", async () => {
  const page = await browser.newPage();

  try {
    await page.route("**/api/session", (route) => route.abort(), { times: 1 });
    await page.goto(open);
    await page.getByRole("heading", { name: "The gateway is not answering" }).waitFor();
    expect(new URL(page.url()).hash).toBe("");
    await page.getByRole("button", { name: "Check again" }).click();
    await page.getByRole("link", { name: /^model\.js/ }).waitFor();
  } finally {
    await page.close();
  }
}, 120_000);

it("selects the cell that bound a variable with the keyboard", async () => {
  const page = await browser.newPage();

  try {
    await page.goto(open);
    const notebook = page.getByRole("link", { name: /^variables\.js/ });
    const path = await notebook.getAttribute("href");

    if (path === null) {
      throw new Error("Expected a workspace link");
    }

    const workspace = new URL(path, open);
    workspace.searchParams.set("panes", "variables,graph");
    await page.goto(workspace.toString());
    await page.getByRole("button", { name: /^Run stale/ }).click();

    const boundBy = page
      .getByRole("region", { name: "Variables view" })
      .getByRole("button", { name: "rate", exact: true });
    await boundBy.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await boundBy.evaluate((button) => button === document.activeElement)).toBe(
      true,
    );
    await page.keyboard.press("Enter");
    const graph = page.getByRole("region", { name: "Graph view" });
    const graphCell = graph.getByRole("button", { name: /^rate,/ });
    await expect.poll(() => graphCell.getAttribute("aria-pressed")).toBe("true");
    expect(await boundBy.getAttribute("aria-pressed")).toBe("true");
    await boundBy.press("Space");
    await expect.poll(() => graphCell.getAttribute("aria-pressed")).toBe("false");
  } finally {
    await page.close();
  }
}, 120_000);

async function openAddHost(page: Playwright.Page) {
  await page.getByRole("button", { name: "Add host" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a host" });
  await dialog.locator(".md-dialog[data-open]:not([data-starting-style])").waitFor();
  return dialog;
}

it("keeps focus in the host field selected while the dialog opens", async () => {
  const page = await browser.newPage();

  try {
    await page.goto(open);
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const field = document.querySelector<HTMLInputElement>(
          'dialog:popover-open input[name="name"]',
        );
        if (field) {
          observer.disconnect();
          field.focus();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    const dialog = await openAddHost(page);
    await page.keyboard.insertText("Selected host");
    expect(await dialog.getByLabel("Name").inputValue()).toBe("Selected host");
  } finally {
    await page.close();
  }
}, 120_000);

it("keeps the Add host form open when the token is refused", async () => {
  const page = await browser.newPage();

  try {
    await page.goto(open);
    const dialog = await openAddHost(page);
    const url = dialog.getByLabel("API URL");
    expect(await url.evaluate((field) => field === document.activeElement)).toBe(true);
    await url.fill(upstream.api);
    await dialog.getByLabel("Name").fill("Verified host");
    await dialog.getByLabel("Token").fill("incorrect-test-token");
    await dialog.getByRole("button", { name: "Add host" }).click();
    await expect
      .poll(() => dialog.getByRole("alert").textContent())
      .toContain("The host refused the token");
    expect(await url.inputValue()).toBe(upstream.api);
    expect(await dialog.getByLabel("Name").inputValue()).toBe("Verified host");

    await dialog.getByLabel("Token").fill(upstream.token);
    await dialog.getByRole("button", { name: "Add host" }).click();
    await page.getByRole("heading", { name: "Verified host" }).waitFor();
  } finally {
    await page.close();
  }
}, 120_000);

it("downloads the full UTF-8 text behind a bounded preview after reload", async () => {
  const page = await browser.newPage();

  try {
    await page.goto(open);
    await page.getByRole("link", { name: /^large-output\.js/ }).click();
    await page.getByRole("button", { name: /^Run stale/ }).click();
    const downloadButton = page.getByRole("button", { name: "Download full text" });
    await downloadButton.waitFor();
    await page.reload();
    await downloadButton.waitFor();

    const preview = await page.locator("pre.media-text").textContent();
    expect(Buffer.byteLength(preview ?? "", "utf8")).toBeLessThanOrEqual(16 * 1024);
    expect(preview?.startsWith("abc🌱")).toBe(true);
    expect(preview).not.toContain("end of output");
    expect(preview).not.toContain("�");

    const downloading = page.waitForEvent("download");
    await downloadButton.click();
    const download = await downloading;
    expect(await NodeFs.readFile(await download.path(), "utf8")).toBe(
      "abc🌱".repeat(7000) + "end of output",
    );
  } finally {
    await page.close();
  }
}, 120_000);

it("proxies Vite's API to the gateway named by the development environment", async () => {
  const origin = new URL(open).origin;
  const dev = NodeChild.spawn(
    NodePath.join(root, "node_modules/.bin/vp"),
    ["dev", "--host", "127.0.0.1", "--port", "0", "--strictPort"],
    {
      cwd: NodePath.join(root, "apps/@mori-web"),
      env: { ...process.env, MORI_GATEWAY_URL: origin, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = new Promise<void>((resolve) => {
    dev.once("close", () => resolve());
  });
  let output = "";
  const read = (chunk: Buffer) => {
    output += chunk.toString();
  };
  dev.stdout.on("data", read);
  dev.stderr.on("data", read);

  try {
    const listening = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/;
    await expect.poll(() => output, { timeout: 10_000 }).toMatch(listening);
    expect(output).toContain(`mori dev proxies /api to ${origin}`);
    const address = listening.exec(output)?.[1];
    const response = await fetch(`${address}/api/hosts`);

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "session-required" });
  } finally {
    dev.kill("SIGTERM");
    await exited;
  }
}, 30_000);

it.skipIf(!process.env.MARIMO_CHECKOUT)(
  "runs a DuckDB threshold through Python and JavaScript and answers Python input",
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(open);
      await page.getByRole("link", { name: /tier\.mori/ }).click();

      const notebook = page.getByRole("region", { name: "Notebook view" });
      const cell = (name: string) =>
        notebook.getByRole("article", { name: new RegExp(`^Cell [0-9]+: ${name}$`) });
      await cell("threshold").getByRole("button", { name: "Run cell" }).click();
      await cell("plan").getByText("premium, 5% off", { exact: true }).waitFor();
      await cell("tier").getByText("premium, 5% off", { exact: true }).waitFor();

      const greeting = cell("greeting");
      await greeting.getByRole("button", { name: "Run cell" }).click();
      const answer = greeting.getByRole("textbox", { name: "Who is this plan for?" });
      await answer.pressSequentially("Ada");
      expect(await answer.inputValue()).toBe("Ada");
      await greeting.getByRole("button", { name: "Send", exact: true }).click();
      await greeting.getByText("Welcome, Ada", { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  },
  120_000,
);
