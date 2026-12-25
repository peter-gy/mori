/**
 * Unsent work in the production web build while the page's session is checked again, in
 * Chromium and partly in WebKit, against a JavaScript host: a launch link opened in the same tab, a gateway
 * that does not answer, and one that starts again and wants a new link.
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
const source = ["alpha", "beta"]
  .map((name, index) => `// @cell ${name}\nconst ${name} = ${index + 1};\n`)
  .join("\n");
const documents = [
  "linked",
  "arranged",
  "asked",
  "away",
  "chromium",
  "webkit",
  "restarted",
  "moved",
];
let browser: Playwright.Browser;
let directory: string;
let host: Effect.Success<ReturnType<typeof serveHost>>;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-gate-"));
  await Promise.all(
    documents.map((name) =>
      NodeFs.writeFile(NodePath.join(directory, `${name}.js`), source),
    ),
  );
  host = await Effect.runPromise(
    serveHost({
      host: Js.host({ root: directory }),
      port: 0,
      discovery: false,
      name: "mori-js",
    }).pipe(Scope.provide(scope)),
  );
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});

/** A gateway in front of the host that can stop, and start again at the same address. */
const gateway = async () => {
  let running = Scope.makeUnsafe();
  const start = async (launchKey: string, port: number) => {
    running = Scope.makeUnsafe();
    const served = await Effect.runPromise(
      Web.serve({
        port,
        web: inject("web"),
        launchKey,
        discover: false,
        hosts: [{ id: "js", name: "Gate", url: host.api, token: host.token }],
      }).pipe(Scope.provide(running)),
    );
    return served.open;
  };
  const stop = () => Effect.runPromise(Scope.close(running, Exit.void));
  const link = await start("first", 0);
  return {
    link,
    stop,
    startAgain: () => start("second", Number(new URL(link).port)),
  };
};

/** Opens a document in a page of its own, on a gateway of its own. */
const open = async (name: string, engine = browser) => {
  const served = await gateway();
  const page = await engine.newPage();
  await page.goto(served.link);
  const link = page.getByRole("link", { name: new RegExp(`^${name}\\.js`) });
  await link.click();
  const beta = page.getByRole("textbox", { name: "Code of beta" });
  await beta.waitFor();

  return {
    page,
    served,
    beta,
    link,
    gate: page.locator(".gate"),
    file: () => NodeFs.readFile(NodePath.join(directory, `${name}.js`), "utf8"),
    /** Opens a launch link in the page's own tab, where only the fragment changes. */
    follow: (launch: string) =>
      page.evaluate((hash) => {
        location.hash = hash;
      }, new URL(launch).hash),
    close: async () => {
      await page.close();
      await served.stop();
    },
  };
};

/** Holds the requests to `path` back until the test lets them go. */
const hold = async (page: Playwright.Page, path: RegExp) => {
  const released = Promise.withResolvers<void>();
  let count = 0;
  await page.route(path, async (route) => {
    count += 1;
    await released.promise;
    await route.continue();
  });
  return { release: () => released.resolve(), count: () => count };
};

it("keeps typed code when a launch link opens in the launcher's tab", async () => {
  const { page, served, beta, link, follow, close } = await open("linked");
  try {
    await beta.fill("const beta = 4711;");
    await page.goBack();
    await link.waitFor();

    const checked = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/session") &&
        response.request().method() === "GET",
    );
    await follow(served.link);
    await checked;
    await link.click();
    expect(await beta.inputValue()).toBe("const beta = 4711;");

    await page.reload();
    await beta.waitFor();
    expect(await beta.inputValue()).toBe("const beta = 4711;");
  } finally {
    await close();
  }
}, 60_000);

it("stores a canvas change that was on its way when a launch link opened", async () => {
  const { page, served, link, follow, close } = await open("arranged");
  const option = (name: string) => page.getByRole("radio", { name });
  try {
    const address = new URL(page.url());
    address.searchParams.set("panes", "canvas");
    await page.goto(address.href);
    await option("Across").waitFor();
    const writes = await hold(page, /\/app-config$/);
    await option("Across").click();
    await page.getByRole("link", { name: "All hosts" }).click();
    await link.waitFor();
    // Another change waits for the first, so only the page has it.
    await page.goBack();
    await option("Down").click();
    await page.getByRole("link", { name: "All hosts" }).click();
    await link.waitFor();

    const checked = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/session") &&
        response.request().method() === "GET",
    );
    await follow(served.link);
    await checked;
    writes.release();
    await expect.poll(writes.count).toBe(2);

    const other = await browser.newPage();
    await other.goto(served.link);
    await other.getByRole("link", { name: /^arranged\.js/ }).waitFor();
    await other.goto(address.href);
    await expect
      .poll(() =>
        other.getByRole("radio", { name: "Down" }).getAttribute("aria-checked"),
      )
      .toBe("true");
    await other.close();
  } finally {
    await close();
  }
}, 60_000);

it("runs code that was on its way when a launch link opened, once", async () => {
  const { page, served, beta, gate, file, follow, close } = await open("asked");
  try {
    const edits = await hold(page, /\/edits$/);
    const runs: Array<string> = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/runtime/runs")) {
        runs.push(request.headers()["idempotency-key"] ?? "");
      }
    });
    await beta.fill("const beta = 5;");
    await beta.press("Shift+Enter");
    await expect.poll(edits.count).toBe(1);

    const answers = await hold(page, /\/api\/session$/);
    await follow(served.link);
    await gate.waitFor();
    edits.release();
    await expect.poll(file, { timeout: 15_000 }).toContain("const beta = 5;");
    answers.release();
    await gate.waitFor({ state: "detached" });

    await expect.poll(() => new Set(runs).size).toBe(1);
    expect(edits.count()).toBe(1);
    expect(await beta.inputValue()).toBe("const beta = 5;");
    expect(await page.getByText("edited here").count()).toBe(0);
  } finally {
    await close();
  }
}, 60_000);

it("keeps typed code, focus and undo through Check again", async () => {
  const { page, served, beta, gate, follow, close } = await open("away");
  try {
    await beta.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("const beta = 6;");
    await page.route("**/api/session", (route) => route.abort());
    await follow(served.link);
    await gate.getByRole("heading", { name: "The gateway is not answering" }).waitFor();

    // Nothing under the gate takes the keyboard, and Escape does not open it.
    for (const key of ["Tab", "Tab", "Shift+Tab", "Escape", "Escape", "x"]) {
      await page.keyboard.press(key);
      expect(
        await page.evaluate(
          () => document.activeElement?.closest(".documents, .launcher") === null,
        ),
      ).toBe(true);
    }
    expect(
      await page.getByRole("dialog", { name: "Session with the gateway" }).isVisible(),
    ).toBe(true);

    await page.unroute("**/api/session");
    await gate.getByRole("button", { name: "Check again" }).click();
    await gate.waitFor({ state: "detached" });
    expect(await beta.inputValue()).toBe("const beta = 6;");
    expect(await beta.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.keyboard.press("ControlOrMeta+z");
    expect(await beta.inputValue()).not.toBe("const beta = 6;");
  } finally {
    await close();
  }
}, 60_000);

it.each(["chromium", "webkit"] as const)(
  "goes on typing where the caret was once someone signed in, in %s",
  async (name) => {
    const engine = name === "webkit" ? await Playwright.webkit.launch() : browser;
    const { page, served, beta, gate, follow, close } = await open(name, engine);
    const signIn = async () => {
      await follow("http://localhost/#key=wrong");
      await gate.getByLabel("Or paste the link here").fill(served.link);
      await gate.getByRole("button", { name: "Open", exact: true }).click();
      await gate.waitFor({ state: "detached" });
    };
    const select = (from: number, to: number) =>
      beta.evaluate(
        (field: HTMLTextAreaElement, range) => field.setSelectionRange(...range),
        [from, to] as const,
      );
    try {
      await beta.fill("const beta = 8;");
      await select(14, 14);
      await signIn();
      await page.keyboard.type("0");
      expect(await beta.inputValue()).toBe("const beta = 80;");

      await select(13, 15);
      await signIn();
      await page.keyboard.type("9");
      expect(await beta.inputValue()).toBe("const beta = 9;");
    } finally {
      await close();
      if (engine !== browser) {
        await engine.close();
      }
    }
  },
  60_000,
);

it("asks for the new link of a gateway that started again, over the typed code", async () => {
  const { page, served, beta, gate, file, close } = await open("restarted");
  try {
    await beta.fill("const beta = 7;");
    await served.stop();
    const link = await served.startAgain();

    await gate
      .getByRole("heading", { name: "Open mori from its launch link" })
      .waitFor({ timeout: 20_000 });
    const field = gate.getByLabel("Or paste the link here");
    await field.fill(served.link);
    await gate.getByRole("button", { name: "Open", exact: true }).click();
    await gate.getByRole("alert").waitFor();
    await field.fill(link);
    await gate.getByRole("button", { name: "Open", exact: true }).click();
    await gate.waitFor({ state: "detached" });

    expect(await beta.inputValue()).toBe("const beta = 7;");
    // The document follows its host again, so the code can go out.
    await expect
      .poll(() => page.locator(".ws-status-text").textContent(), { timeout: 15_000 })
      .toContain("Live");
    await beta.press("Shift+Enter");
    await expect.poll(file, { timeout: 15_000 }).toContain("const beta = 7;");
  } finally {
    await close();
  }
}, 90_000);

it("stores a canvas change made before the gateway started again", async () => {
  const { page, served, gate, follow, close } = await open("moved");
  const option = (name: string) => page.getByRole("radio", { name });
  try {
    const address = new URL(page.url());
    address.searchParams.set("panes", "canvas");
    await page.goto(address.href);
    await option("Across").waitFor();
    await served.stop();
    await option("Across").click();
    const link = await served.startAgain();
    await gate.waitFor({ timeout: 20_000 });

    const stored = page.waitForResponse(
      (response) => response.url().endsWith("/app-config") && response.ok(),
      { timeout: 30_000 },
    );
    await follow(link);
    await gate.waitFor({ state: "detached" });
    await stored;
    await page.reload();
    await expect
      .poll(() => option("Across").getAttribute("aria-checked"), { timeout: 15_000 })
      .toBe("true");
  } finally {
    await close();
  }
}, 90_000);
