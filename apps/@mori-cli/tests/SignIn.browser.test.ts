/**
 * The production web build in Chromium on a public origin whose reverse proxy signs people
 * in: a browser without a session goes to the proxy's entry and comes back with a launch
 * link, to the address it asked for.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import type { AddressInfo } from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { pipeline } from "node:stream";
import { implementation as Js } from "@mori/js/host";
import { Effect, Exit, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, beforeEach, expect, inject, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
let browser: Playwright.Browser;
let directory: string;
let host: Effect.Success<ReturnType<typeof serveHost>>;
let proxy: NodeHttp.Server;
/** The address people use. It is no loopback name, so the gateway counts it as public. */
let origin: string;
let running = Scope.makeUnsafe();
/** The gateway's port on this machine, and the key of its launch link. */
let port = 0;
let launchKey = "";
/** Where the entry was asked to send people back to. */
let asked: Array<string | null> = [];
let isOpenToAll = true;

const start = async (key: string, at: number) => {
  running = Scope.makeUnsafe();
  const served = await Effect.runPromise(
    Web.serve({
      port: at,
      web: inject("web"),
      launchKey: key,
      publicOrigins: [origin],
      signIn: "/open",
      discover: false,
      hosts: [{ id: "js", name: "JavaScript", url: host.api, token: host.token }],
    }).pipe(Scope.provide(running)),
  );
  port = Number(new URL(served.open).port);
  launchKey = key;
};

/** Hands out the launch link at `/open`, and passes everything else to the gateway. */
const forward: NodeHttp.RequestListener = (request, response) => {
  const url = new URL(request.url ?? "/", origin);
  if (url.pathname === "/open") {
    const to = url.searchParams.get("to");
    asked.push(to);
    if (isOpenToAll) {
      response.writeHead(302, { location: `${to ?? "/"}#key=${launchKey}` }).end();
    } else {
      response.writeHead(403, { "content-type": "text/plain" }).end("Not for you.");
    }
    return;
  }
  const { method, headers } = request;
  const upstream = NodeHttp.request(
    { host: "127.0.0.1", port, path: request.url, method, headers },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      // An answer that breaks off breaks off for the browser too.
      pipeline(answer, response, () => undefined);
    },
  );
  upstream.on("error", () => response.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
};

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-sign-in-"));
  await NodeFs.writeFile(
    NodePath.join(directory, "rates.js"),
    "// @cell rate\nconst rate = 2;\n",
  );
  host = await Effect.runPromise(
    serveHost({
      host: Js.host({ root: directory }),
      port: 0,
      discovery: false,
      name: "mori-js",
    }).pipe(Scope.provide(scope)),
  );
  proxy = NodeHttp.createServer(forward);
  await new Promise<void>((resolve) => {
    proxy.listen(0, "127.0.0.1", resolve);
  });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- A listening TCP server has one.
  origin = `http://mori.localhost:${(proxy.address() as AddressInfo).port}`;
  await start("first", 0);
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  proxy?.closeAllConnections();
  proxy?.close();
  await Effect.runPromise(Scope.close(running, Exit.void));
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  asked = [];
  isOpenToAll = true;
});

/** Opens the document of the plain address, and waits for its cell. */
const openDocument = async (page: Playwright.Page) => {
  await page.goto(origin);
  await page.getByRole("link", { name: /^rates\.js/ }).click();
  const code = page.getByRole("textbox", { name: "Code of rate" });
  await code.waitFor();
  return code;
};

it("signs a browser in at the plain address and at a document's", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await openDocument(page);
    expect(asked).toEqual(["/"]);

    // Another tab has no session of its own.
    const address = new URL(page.url());
    address.searchParams.set("panes", "canvas");
    const other = await context.newPage();
    await other.goto(address.href);
    await other.getByRole("region", { name: "Canvas view" }).waitFor();
    expect(asked).toEqual(["/", address.pathname + address.search]);
    expect(other.url()).toBe(address.href);
  } finally {
    await context.close();
  }
}, 60_000);

it("asks an entry that lets nobody in once, and then leaves it to the person", async () => {
  isOpenToAll = false;
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.getByText("Not for you.").waitFor();
    await page.goto(origin);
    const button = page.getByRole("button", { name: "Sign in" });
    await button.waitFor();
    expect(asked).toEqual(["/"]);

    isOpenToAll = true;
    await button.click();
    await page.getByRole("link", { name: /^rates\.js/ }).waitFor();
    expect(asked).toEqual(["/", "/"]);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps typed code when the session ends, and signs in again on request", async () => {
  const page = await browser.newPage();
  try {
    const code = await openDocument(page);
    await code.fill("const rate = 7;");
    await Effect.runPromise(Scope.close(running, Exit.void));
    await start("second", port);

    const gate = page.getByRole("dialog", { name: "Session with the gateway" });
    await gate
      .getByRole("heading", { name: "Your session has ended" })
      .waitFor({ timeout: 20_000 });
    expect(asked).toEqual(["/"]);
    await gate.getByRole("button", { name: "Sign in" }).click();
    await gate.waitFor({ state: "detached" });
    await expect.poll(() => code.inputValue()).toBe("const rate = 7;");
  } finally {
    await page.close();
  }
}, 90_000);
