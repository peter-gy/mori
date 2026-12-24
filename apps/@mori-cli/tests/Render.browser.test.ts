/**
 * Renders of `mori demo`'s notebooks through the gateway render endpoint, drawn by
 * resvg or by headless Chromium from the production web build: every host's
 * representative output, a frame, the canvas, the dark theme, and an output that tries
 * to reach the network.
 *
 * Pixels depend on fonts and the platform's rasterizer, so the checks are perceptual:
 * the image's size, how much of it differs from the page, and the colors it holds.
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { discoverHosts } from "@marimo-team/client/node";
import { PNG } from "pngjs";
import * as Shell from "@mori/agent/Shell";
import type * as Api from "@mori/render/Api";
import * as Cache from "@mori/render/Cache";
import { Effect, Exit, Schema, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vite-plus/test";
import * as Web from "../src/Web.ts";

const root = NodePath.resolve(import.meta.dirname, "../../..");
const main = NodePath.join(root, "apps/@mori-cli/src/main.ts");
const checkout = process.env.MARIMO_CHECKOUT;

let directory: string;
let demo: NodeChild.ChildProcess | undefined;
let origin: string;
let session: string;
let hosts: ReadonlyMap<string, string>;
let listener: NodeHttp.Server;
let requested: Array<string> = [];
let probe: string;

const Reply = Schema.Struct({
  render: Schema.Struct({
    format: Schema.String,
    mime_type: Schema.String,
    width: Schema.optionalKey(Schema.Number),
    height: Schema.optionalKey(Schema.Number),
    scale: Schema.optionalKey(Schema.Number),
    renderer: Schema.String,
    alt: Schema.String,
    notes: Schema.Array(Schema.String),
    cached: Schema.Boolean,
    partial: Schema.Boolean,
    clipped: Schema.Boolean,
    next_offset: Schema.optionalKey(Schema.Number),
  }),
  data: Schema.String,
});
const Hosts = Schema.Array(Schema.Struct({ id: Schema.String, engine: Schema.String }));

/** Runs `mori agent` against the demo's hosts, under one name so its edits know its reads. */
async function agent(tool: string, params: unknown) {
  const child = NodeChild.spawn(
    "bun",
    [main, "agent", "--name", "renderer", tool, JSON.stringify(params)],
    {
      cwd: directory,
      env: { ...process.env, XDG_STATE_HOME: directory },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  const code = await new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
  });
  expect(code, output).toBe(0);
  return output;
}

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-render-"));
  listener = NodeHttp.createServer((request, response) => {
    requested.push(request.url ?? "");
    response.end("seen");
  });
  await new Promise<void>((resolve) => {
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  probe = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;

  const child = NodeChild.spawn(
    "bun",
    [
      main,
      "demo",
      "examples",
      "--port",
      "0",
      "--no-discovery",
      "--print-launch-link",
      "--web",
      inject("web"),
      ...(checkout ? ["--marimo", checkout] : []),
    ],
    {
      cwd: directory,
      env: { ...process.env, XDG_STATE_HOME: directory, MARIMO_CHECKOUT: "" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  demo = child;
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  const launch = await new Promise<string>((resolve, reject) => {
    const timer = setInterval(() => {
      const link = /web\s+(http:\/\/\S+#key=\S+)/.exec(output)?.[1];
      if (link !== undefined) {
        clearInterval(timer);
        resolve(link);
      }
    }, 100);
    child.once("exit", () => {
      clearInterval(timer);
      reject(new Error(`mori demo exited:\n${output}`));
    });
  });
  const url = new URL(launch);
  origin = url.origin;
  const key = decodeURIComponent(url.hash.replace("#key=", ""));
  const started = await fetch(`${origin}/api/session`, {
    method: "POST",
    headers: { origin, authorization: `Bearer ${key}` },
  });
  session = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
    await started.json(),
  ).token;
  const listed = await fetch(`${origin}/api/hosts`, {
    headers: { origin, authorization: `Bearer ${session}` },
  });
  hosts = new Map(
    Schema.decodeUnknownSync(Hosts)(await listed.json()).map((host) => [
      host.engine,
      host.id,
    ]),
  );
}, 300_000);

afterAll(async () => {
  if (demo !== undefined && demo.exitCode === null) {
    const exited = new Promise<void>((resolve) => {
      demo?.once("exit", () => resolve());
    });
    demo.kill("SIGTERM");
    await exited;
  }
  await new Promise<void>((resolve) => {
    listener.close(() => resolve());
  });
  await NodeFs.rm(directory, { recursive: true, force: true });
});

/** The headless browsers this process started, each a child of it. */
const browsers = () =>
  NodeChild.execFileSync("ps", ["-axo", "ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .filter(
      (line) =>
        line.trim().startsWith(`${process.pid} `) && /headless[_-]shell/.test(line),
    ).length;

/** How many handlers this process has for the signals that stop it. */
const handlers = () =>
  ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => process.listenerCount(signal));

/** A session on a gateway this process serves. */
async function sessionOf(served: {
  readonly origin: string;
  readonly launchKey: string;
}) {
  const key = await fetch(`${served.origin}/api/session`, {
    method: "POST",
    headers: { origin: served.origin, authorization: `Bearer ${served.launchKey}` },
  });
  return Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
    await key.json(),
  ).token;
}

/** Renders through the demo gateway's endpoint, as the web app would. */
async function render(engine: string, body: typeof Api.Body.Type) {
  const response = await fetch(`${origin}/api/hosts/${hosts.get(engine)}/render`, {
    method: "POST",
    headers: { origin, authorization: `Bearer ${session}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const reply = Schema.decodeUnknownSync(Schema.fromJsonString(Reply))(text);
  return { ...reply.render, image: PNG.sync.read(Buffer.from(reply.data, "base64")) };
}

/** The share of pixels that differ from the top left one, the page's surface. */
function inked(image: PNG) {
  const [r, g, b] = image.data;
  let differs = 0;
  for (let at = 0; at < image.data.length; at += 4) {
    const delta =
      Math.abs((image.data[at] ?? 0) - (r ?? 0)) +
      Math.abs((image.data[at + 1] ?? 0) - (g ?? 0)) +
      Math.abs((image.data[at + 2] ?? 0) - (b ?? 0));
    if (delta > 48) {
      differs += 1;
    }
  }
  return differs / (image.width * image.height);
}

/** The share of pixels close to `color`, a hex color. */
function share(image: PNG, color: string, tolerance = 40) {
  const value = Number.parseInt(color.slice(1), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  let near = 0;
  for (let at = 0; at < image.data.length; at += 4) {
    if (
      Math.abs((image.data[at] ?? 0) - r) +
        Math.abs((image.data[at + 1] ?? 0) - g) +
        Math.abs((image.data[at + 2] ?? 0) - b) <=
      tolerance
    ) {
      near += 1;
    }
  }
  return near / (image.width * image.height);
}

describe("the render endpoint", () => {
  it.skipIf(!checkout)(
    "draws the canvas a marimo notebook keeps in a file beside it",
    async () => {
      const target = { host: "marimo", notebook: "queueing.py" };
      const show = { kind: "canvas" } as const;
      await agent("notebook_edit", {
        ...target,
        edit: {
          kind: "canvas",
          patch: {
            arrangement: "across",
            frames: [{ id: "note", title: "Notes", layout: { row: [] } }],
          },
        },
      });
      const alt = expect.stringContaining("1 frame, arranged across");
      expect(await render("python", { notebook: "queueing.py", show })).toMatchObject({
        renderer: "chromium",
        alt,
      });
      // The agent draws in this process and keeps its pictures apart from the machine's,
      // but not its browser, which it would otherwise download here.
      await NodeFs.mkdir(NodePath.join(directory, "mori"), { recursive: true });
      await NodeFs.symlink(
        NodePath.join(Cache.root(), "browsers"),
        NodePath.join(directory, "mori", "browsers"),
      );
      vi.stubEnv("XDG_STATE_HOME", directory);
      vi.stubEnv("XDG_CACHE_HOME", directory);
      const drawn = await Effect.runPromise(
        Shell.run(
          {
            name: "painter",
            reads: NodePath.join(directory, "painter.json"),
            web: inject("web"),
          },
          ["notebook_render", JSON.stringify({ ...target, show })],
        ),
      ).finally(() => vi.unstubAllEnvs());
      expect(drawn.ok, drawn.output).toBe(true);
      expect(drawn.output).toContain("1 frame, arranged across");
    },
  );

  it("draws a SQL result's table with its rows in Chromium", async () => {
    await agent("notebook_run", {
      host: "mori-sql",
      notebook: "ecommerce_analytics.duckdb",
    });
    const table = await render("sql", {
      notebook: "ecommerce_analytics.duckdb",
      show: { kind: "cell", cell: "monthly", width: 600 },
    });
    // The page's 16 pixel margin frames the 600 pixel output, at twice the size.
    expect(table).toMatchObject({ renderer: "chromium", width: 1264, scale: 2 });
    expect(table.notes.join(" ")).toContain("data_query");
    expect(inked(table.image)).toBeGreaterThan(0.03);
    // The rows' ink and the column profiles' green bars.
    expect(share(table.image, "#383840", 60)).toBeGreaterThan(0.002);
    expect(share(table.image, "#98c8c0", 40)).toBeGreaterThan(0.002);
    // Every row and profile arrived, so the picture answers the next request.
    expect(table).toMatchObject({ partial: false, cached: false });
    const again = await render("sql", {
      notebook: "ecommerce_analytics.duckdb",
      show: { kind: "cell", cell: "monthly", width: 600 },
    });
    expect(again.cached).toBe(true);
  });

  it("draws a Markdown cell's frame, in light and dark", async () => {
    const light = await render("sql", {
      notebook: "ecommerce_analytics.duckdb",
      show: { kind: "cell", cell: "intro" },
    });
    expect(light.renderer).toBe("chromium");
    expect(inked(light.image)).toBeGreaterThan(0.02);
    const dark = await render("sql", {
      notebook: "ecommerce_analytics.duckdb",
      show: { kind: "cell", cell: "intro" },
      theme: "dark",
    });
    expect([...dark.image.data.subarray(0, 3)]).toEqual([0x16, 0x1a, 0x22]);
    expect(inked(dark.image)).toBeGreaterThan(0.02);
  });

  it("draws a Lua scene with resvg", async () => {
    await agent("notebook_run", { host: "mori-lua", notebook: "automata.lua" });
    const scene = await render("lua", {
      notebook: "automata.lua",
      show: { kind: "cell", cell: "pattern" },
    });
    expect(scene).toMatchObject({ renderer: "resvg", scale: 2 });
    expect(scene.alt).toContain("Rule 30");
    expect(inked(scene.image)).toBeGreaterThan(0.1);
  });

  it("draws a Lua scene that crashes resvg in Chromium instead", async () => {
    await agent("notebook_run", { host: "mori-lua", notebook: "physics.lua" });
    const scene = await render("lua", {
      notebook: "physics.lua",
      show: { kind: "cell", cell: "scene" },
    });
    expect(scene).toMatchObject({ renderer: "chromium", format: "png" });
    expect(scene.alt).toContain("Bouncing balls");
    expect(scene.notes.join(" ")).toContain("resvg panicked");
    // The box's pale floor, the chart theme's wash, and the balls on it.
    expect(share(scene.image, "#f4f5f8", 12)).toBeGreaterThan(0.2);
    expect(inked(scene.image)).toBeGreaterThan(0.02);
  });

  it("draws a JavaScript chart with resvg", async () => {
    await agent("notebook_run", { host: "mori-js", notebook: "pricing.js" });
    const chart = await render("js", {
      notebook: "pricing.js",
      show: { kind: "cell", cell: "trend", width: 480 },
    });
    expect(chart).toMatchObject({ renderer: "resvg", width: 960 });
    expect(inked(chart.image)).toBeGreaterThan(0.01);
  });

  it("draws a JavaScript chart in the dark theme's colors with resvg", async () => {
    await agent("notebook_run", { host: "mori-js", notebook: "pricing.js" });
    const chart = await render("js", {
      notebook: "pricing.js",
      show: { kind: "cell", cell: "trend", width: 480 },
      theme: "dark",
    });
    expect(chart.renderer).toBe("resvg");
    expect([...chart.image.data.subarray(0, 3)]).toEqual([0x16, 0x1a, 0x22]);
    // The title in the dark ink and the first series in the dark seafoam, and none
    // of the light ink, which would vanish on the dark surface.
    expect(share(chart.image, "#e4e7f3", 30)).toBeGreaterThan(0.001);
    expect(share(chart.image, "#2eb090", 30)).toBeGreaterThan(0.001);
    expect(share(chart.image, "#111a4a", 20)).toBe(0);
  });

  it("draws a Malloy query's rows in Chromium", async () => {
    await agent("notebook_run", { host: "mori-malloy", notebook: "shop.malloynb" });
    const result = await render("malloy", {
      notebook: "shop.malloynb",
      show: { kind: "cell", cell: "regions" },
    });
    expect(result.renderer).toBe("chromium");
    expect(share(result.image, "#383840", 60)).toBeGreaterThan(0.002);
  });

  it.skipIf(!checkout)("draws a Python chart with resvg", async () => {
    const chart = await render("python", {
      notebook: "carbon_budget.py",
      show: { kind: "cell", cell: "emissions_chart" },
    });
    expect(chart.renderer).toBe("resvg");
    // The three pathways' lines in the chart theme's first three series colors.
    expect(share(chart.image, "#009172")).toBeGreaterThan(0.001);
    expect(share(chart.image, "#5366ce")).toBeGreaterThan(0.001);
    expect(share(chart.image, "#d16022")).toBeGreaterThan(0.001);
  });

  it("draws a cell's error", async () => {
    const target = { host: "mori-js", notebook: "automata.js" };
    await agent("notebook_read", target);
    await agent("notebook_edit", {
      ...target,
      edit: {
        kind: "cells",
        changes: [
          {
            kind: "create_cell",
            cell: {
              id: "broken",
              code: 'const cups = (() => {\n  throw new Error("no cups left");\n})();',
            },
          },
          {
            kind: "create_cell",
            cell: { id: "after", code: "const left = cups - 1;" },
          },
        ],
        run: true,
      },
    });
    const error = await render("js", {
      notebook: "automata.js",
      show: { kind: "cell", cell: "broken", width: 400 },
    });
    expect(error).toMatchObject({ renderer: "chromium", width: 864 });
    expect(share(error.image, "#c2391f", 80)).toBeGreaterThan(0.001);
    // The cell downstream says it was skipped, and why, in its picture and its alt.
    const skipped = await render("js", {
      notebook: "automata.js",
      show: { kind: "cell", cell: "after", width: 400 },
    });
    // Cells without a name go by the names they define.
    expect(skipped.alt).toBe(
      "left: Skipped: cups failed upstream with Error: no cups left",
    );
    expect(skipped.notes.join(" ")).toContain("left did not run.");
    expect(inked(skipped.image)).toBeGreaterThan(0.01);
  });

  it("draws a frame and the whole canvas", async () => {
    const target = { host: "mori-compose", notebook: "coffee.mori" };
    await agent("notebook_run", target);
    await agent("notebook_read", target);
    await agent("notebook_edit", {
      ...target,
      edit: {
        kind: "canvas",
        patch: {
          frames: [
            {
              id: "day",
              title: "The day",
              layout: { row: ["chart", { column: ["rushes"] }] },
            },
          ],
        },
      },
    });
    const frame = await render("compose", {
      notebook: "coffee.mori",
      show: { kind: "frame", frame: "day" },
    });
    expect(frame.renderer).toBe("chromium");
    expect(Math.max(frame.image.width, frame.image.height)).toBeLessThanOrEqual(1568);
    expect(inked(frame.image)).toBeGreaterThan(0.03);
    // A patch that widens a tile draws the frame again rather than answering the old one.
    await agent("notebook_edit", {
      ...target,
      edit: {
        kind: "canvas",
        patch: {
          frames: [
            {
              id: "day",
              title: "The day",
              layout: { row: [{ cell: "chart", width: 900 }, { column: ["rushes"] }] },
            },
          ],
        },
      },
    });
    const wider = await render("compose", {
      notebook: "coffee.mori",
      show: { kind: "frame", frame: "day" },
    });
    expect(wider.cached).toBe(false);
    expect(wider.image.width).not.toBe(frame.image.width);
    const canvas = await render("compose", {
      notebook: "coffee.mori",
      show: { kind: "canvas" },
    });
    expect(canvas.renderer).toBe("chromium");
    expect(canvas.image.width).toBeLessThanOrEqual(1568);
    expect(canvas.notes.join(" ")).toMatch(/Drawn at \d+% zoom/);
    expect(inked(canvas.image)).toBeGreaterThan(0.02);
    // Cells stacked in one column make a tall canvas, which draws at a readable zoom in
    // bands rather than shrinking to fit one image.
    const read = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({ cells: Schema.Array(Schema.Struct({ name: Schema.String })) }),
      ),
    )(await agent("notebook_read", target));
    await agent("notebook_edit", {
      ...target,
      edit: {
        kind: "canvas",
        patch: {
          arrangement: "free",
          positions: Object.fromEntries(
            [...read.cells.map((cell) => cell.name), "frame:day"].map((name, index) => [
              name,
              { x: 0, y: index * 420 },
            ]),
          ),
        },
      },
    });
    const top = await render("compose", {
      notebook: "coffee.mori",
      show: { kind: "canvas" },
    });
    expect(top).toMatchObject({ clipped: true, notes: ["Drawn at 80% zoom."] });
    expect(top.image.height).toBe(1568);
    const below = await render("compose", {
      notebook: "coffee.mori",
      show: { kind: "canvas" },
      offset: top.next_offset ?? 0,
    });
    expect(inked(below.image)).toBeGreaterThan(0.005);
  });

  it("says when a table's rows did not load, and stops waiting with its caller", async () => {
    await agent("notebook_run", {
      host: "mori-sql",
      notebook: "ecommerce_analytics.duckdb",
    });
    const scope = await Effect.runPromise(Scope.make());
    // A host whose table queries the test answers, refuses, or leaves open.
    let tables: "answer" | "refuse" | "hold" = "refuse";
    const held = Promise.withResolvers<void>();
    const dropped = Promise.withResolvers<void>();
    let target = { url: "", token: "" };
    for await (const found of discoverHosts({
      stateDir: NodePath.join(directory, "marimo"),
    })) {
      if (found.name === "mori-sql") {
        target = { url: found.url, token: found.token };
      }
    }
    const upstream = new URL(target.url);
    const proxy = NodeHttp.createServer((request, response) => {
      const query = /\/extensions\/mori\.relation\/.*\/query$/.test(request.url ?? "");
      if (query && tables !== "answer") {
        if (tables === "refuse") {
          response.writeHead(503).end("{}");
        } else {
          response.once("close", () => dropped.resolve());
          held.resolve();
        }
        return;
      }
      const forwarded = NodeHttp.request(
        {
          host: upstream.hostname,
          port: upstream.port,
          path: request.url,
          method: request.method,
          headers: { ...request.headers, host: upstream.host },
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      response.once("close", () => forwarded.destroy());
      forwarded.once("error", () => response.destroy());
      request.pipe(forwarded);
    });
    try {
      await new Promise<void>((resolve) => {
        proxy.listen(0, "127.0.0.1", resolve);
      });
      const address = proxy.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const served = await Effect.runPromise(
        Web.serve({
          port: 0,
          web: inject("web"),
          discover: false,
          hosts: [
            {
              id: "sql",
              name: "SQL",
              url: `http://127.0.0.1:${port}${upstream.pathname}`,
              token: target.token,
            },
          ],
        }).pipe(Scope.provide(scope)),
      );
      const token = await sessionOf(served);
      const draw = (signal: AbortSignal | null = null) =>
        fetch(`${served.origin}/api/hosts/sql/render`, {
          method: "POST",
          headers: { origin: served.origin, authorization: `Bearer ${token}` },
          body: JSON.stringify({
            notebook: "ecommerce_analytics.duckdb",
            show: { kind: "cell", cell: "monthly" },
          }),
          signal,
        });
      const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Reply));

      const partial = decode(await (await draw()).text()).render;
      expect(partial).toMatchObject({ partial: true, cached: false });
      expect(partial.notes.join(" ")).toContain("the host answered 503");

      tables = "hold";
      const caller = new AbortController();
      const leaving = draw(caller.signal);
      await held.promise;
      caller.abort();
      await expect(leaving).rejects.toThrow();
      await dropped.promise;

      tables = "answer";
      const whole = decode(await (await draw()).text()).render;
      expect(whole).toMatchObject({ partial: false, cached: false });
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      proxy.closeAllConnections();
      proxy.close();
    }
  });

  it("closes the render browser once it sits idle, and with its gateway", async () => {
    // A gateway in this process, on the demo's hosts, whose browser idles a second.
    const scope = await Effect.runPromise(Scope.make());
    const before = handlers();

    try {
      const served = await Effect.runPromise(
        Web.serve({
          port: 0,
          web: inject("web"),
          stateDir: NodePath.join(directory, "marimo"),
          idle: "1 second",
        }).pipe(Scope.provide(scope)),
      );
      const own = served.origin;
      const token = await sessionOf(served);
      const auth = { origin: own, authorization: `Bearer ${token}` };
      const listed = Schema.decodeUnknownSync(Hosts)(
        await (await fetch(`${own}/api/hosts`, { headers: auth })).json(),
      );
      const sql = listed.find((host) => host.engine === "sql")?.id ?? "";
      const drawn = await fetch(`${own}/api/hosts/${sql}/render`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          notebook: "ecommerce_analytics.duckdb",
          show: { kind: "cell", cell: "intro" },
        }),
      });
      expect(drawn.status).toBe(200);
      expect(browsers()).toBe(1);
      // The process decides how it stops, and the browser closes with its scope.
      expect(handlers()).toEqual(before);
      await expect.poll(browsers, { timeout: 10_000, interval: 250 }).toBe(0);
      await fetch(`${own}/api/hosts/${sql}/render`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          notebook: "ecommerce_analytics.duckdb",
          show: { kind: "cell", cell: "intro" },
          theme: "dark",
        }),
      });
      expect(browsers()).toBe(1);
    } finally {
      const from = performance.now();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      // Chromium left to itself can take ten seconds, which whoever ends mori waits for.
      expect(performance.now() - from).toBeLessThan(5000);
    }
    expect(browsers()).toBe(0);
  });

  it("renders output that reaches for the network without letting it", async () => {
    requested = [];
    const target = { host: "mori-js", notebook: "orbits.js" };
    await agent("notebook_read", target);
    const markup = [
      `<img src="${probe}/img">`,
      `<link rel="stylesheet" href="${probe}/css">`,
      `<script>fetch("${probe}/fetch")</script>`,
      `<meta http-equiv="refresh" content="0;url=${probe}/refresh">`,
      `<iframe src="${probe}/frame"></iframe>`,
      `<svg xmlns="http://www.w3.org/2000/svg"><image href="${probe}/svg" width="10" height="10"/></svg>`,
      "<p>still here</p>",
    ].join("");
    await agent("notebook_edit", {
      ...target,
      edit: {
        kind: "cells",
        changes: [
          {
            kind: "create_cell",
            cell: { id: "probe", code: `html\`${markup}\`` },
          },
        ],
        run: true,
      },
    });
    const probed = await render("js", {
      notebook: "orbits.js",
      show: { kind: "cell", cell: "probe" },
    });
    expect(probed.renderer).toBe("chromium");
    expect(inked(probed.image)).toBeGreaterThan(0.001);
    expect(requested).toEqual([]);
  });
});
