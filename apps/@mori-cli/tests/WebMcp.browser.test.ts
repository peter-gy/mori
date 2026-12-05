/**
 * The web app as a WebMCP provider, in the production build in Chromium with the
 * W3C polyfill standing in for the browser's own `document.modelContext`: the tools a
 * workspace and the launcher register, calls that change what every pane shows, and a
 * delete that waits for the person.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as AgentTools from "@mori/agent/Tools";
import * as WebMcp from "@mori/agent/WebMcp";
import * as Host from "@mori/core/Host";
import { JsHost } from "@mori/js";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import * as Playwright from "playwright";
import { afterAll, beforeAll, expect, inject, it } from "vite-plus/test";
import * as Fixture from "../../../packages/@mori-core/tests/fixtures.ts";
import * as MockBackend from "../../../packages/@mori-core/tests/MockBackend.ts";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";

const scope = Scope.makeUnsafe();
const source = [
  "// @cell rate",
  "const rate = 2;",
  "",
  "// @cell doubled",
  "rate * 2",
  "",
  "// @cell page",
  "html`<p>Rate ${rate}</p>`",
  "",
].join("\n");
/** Each case opens notebooks no other case opens, so its cells start stale. */
const files = ["tools", "run", "show", "first", "keep"];
// The polyfill's standalone build installs `document.modelContext` as soon as it runs.
const polyfill = NodePath.join(
  NodePath.dirname(NodeUrl.fileURLToPath(import.meta.resolve("@w3c/webmcp-polyfill"))),
  "polyfill.js",
);
/** A host with one scripted notebook, which offers notebook.open as the core does. */
const scripted = Layer.effect(
  Host.Service,
  Effect.gen(function* () {
    const host = yield* Host.make();
    const { backend } = MockBackend.make();
    yield* host.addProject(Fixture.project, { backend });
    yield* host.registerNotebook({
      projectId: Fixture.projectId,
      name: "Scratch",
      backend,
      cells: [Fixture.cell("note", "show note")],
    });
    return host;
  }),
);
let browser: Playwright.Browser;
let directory: string;
let launch: string;

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-webmcp-"));
  const notebooks = NodePath.join(directory, "notebooks");
  await NodeFs.mkdir(notebooks);
  await Promise.all(
    files.map((name) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: JsHost.layer({ root: notebooks }),
        port: 0,
        discovery: false,
        name: "mori-js",
      });
      const memory = yield* serveHost({
        host: scripted,
        port: 0,
        discovery: false,
        name: "memory",
      });
      // Six hosts in all, as many as a browser opens connections to one origin, so
      // a page that kept a stream open per host would starve its own requests.
      const more = yield* Effect.forEach([1, 2, 3, 4], (index) =>
        serveHost({
          host: scripted,
          port: 0,
          discovery: false,
          name: `memory-${index}`,
        }),
      );
      return yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "webmcp-test",
        discover: false,
        hosts: [
          { id: "js", name: "Scripts", url: js.api, token: js.token },
          { id: "memory", name: "Memory", url: memory.api, token: memory.token },
          ...more.map((served, index) => ({
            id: `memory-${index + 1}`,
            name: `Memory ${index + 1}`,
            url: served.api,
            token: served.token,
          })),
        ],
      });
    }).pipe(Scope.provide(scope)),
  );
  launch = served.open;
  browser = await Playwright.chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (directory) {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});

const Listed = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    inputSchema: Schema.Json,
    annotations: Schema.optionalKey(
      Schema.Struct({
        readOnlyHint: Schema.optionalKey(Schema.Boolean),
        untrustedContentHint: Schema.optionalKey(Schema.Boolean),
        consequentialHint: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
);

/** A page whose agent is the polyfill's `document.modelContext`. */
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript({ path: polyfill });
  await page.goto(launch);
  return page;
};

/** The tools the page registers now, as an in-page agent lists them. */
const tools = async (page: Playwright.Page) =>
  Schema.decodeUnknownSync(Listed)(
    await page.evaluate(
      `document.modelContext.getTools().then((tools) => tools.map(({ name, inputSchema, annotations }) => ({ name, inputSchema, annotations })))`,
    ),
  );

/** Waits until the page registers `name`, then calls it with `input` as an agent does. */
const call = async (page: Playwright.Page, name: string, input: Schema.Json = {}) => {
  await expect
    .poll(async () => (await tools(page)).map((tool) => tool.name), { timeout: 30_000 })
    .toContain(name);
  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
    await page.evaluate(
      `document.modelContext.getTools().then((tools) => document.modelContext.executeTool(tools.find((tool) => tool.name === ${JSON.stringify(name)}), ${JSON.stringify(input)}))`,
    ),
  );
};

/** Opens `notebook` from the launcher and waits for the workspace's tools. */
const workspace = async (page: Playwright.Page, notebook: string) => {
  await page.getByRole("link", { name: new RegExp(`^${notebook}`) }).click();
  await expect
    .poll(async () => (await tools(page)).map((tool) => tool.name), { timeout: 30_000 })
    .toContain("workspace_read");
  return page.getByRole("region", { name: "Notebook view" });
};

const target = new Set(["host", "notebook"]);

it("registers the notebook's tools with its host and notebook bound", async () => {
  const page = await open();
  try {
    await workspace(page, "tools");
    const registered = await tools(page);
    const toolkit = new Map(Object.entries(AgentTools.toolkit.tools));

    expect(registered.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["notebook_read", "runtime_run", "workspace_show"]),
    );
    expect(registered.map((tool) => tool.name)).not.toContain("notebook_create");
    for (const tool of registered) {
      const declared = toolkit.get(tool.name);
      if (declared === undefined) {
        expect(["workspace_read", "workspace_show"]).toContain(tool.name);
      } else {
        expect(tool.inputSchema, tool.name).toEqual(
          WebMcp.inputOf(declared, { host: "js", notebook: "tools" }).schema,
        );
      }
      const fields = Schema.decodeUnknownSync(
        Schema.Struct({
          properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
        }),
      )(tool.inputSchema);
      expect(
        Object.keys(fields.properties ?? {}).filter((field) => target.has(field)),
      ).toEqual([]);
    }
    expect(
      registered.find((tool) => tool.name === "notebook_read")?.annotations,
    ).toEqual({
      readOnlyHint: true,
      untrustedContentHint: true,
      consequentialHint: false,
    });
    expect(
      registered.find((tool) => tool.name === "notebook_delete")?.annotations
        ?.consequentialHint,
    ).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it("runs the notebook through runtime_run and the Notebook view shows its run", async () => {
  const page = await open();
  try {
    const pane = await workspace(page, "run");
    await expect
      .poll(() => pane.getByRole("article").first().getAttribute("data-status"), {
        timeout: 30_000,
      })
      .not.toBe("current");

    const result = await call(page, "runtime_run");

    expect(result).toMatchObject({ run: { status: "completed" } });
    await expect
      .poll(
        () =>
          pane
            .getByRole("article")
            .evaluateAll((cells) =>
              cells.map((cell) => cell.getAttribute("data-status")),
            ),
        { timeout: 30_000 },
      )
      .toEqual(["current", "current", "current"]);
    await call(page, "runtime_stop");
  } finally {
    await page.close();
  }
}, 90_000);

it("shows a cell in every pane and frames the canvas on workspace_show", async () => {
  const page = await open();
  try {
    const pane = await workspace(page, "show");

    const shown = await call(page, "workspace_show", {
      cell: "doubled",
      panes: ["notebook", "canvas"],
      cells: ["doubled", "page"],
    });
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({
        cell: Schema.String,
        panes: Schema.Array(Schema.String),
        canvas: Schema.NullOr(
          Schema.Struct({ arrangement: Schema.NullOr(Schema.String) }),
        ),
      }),
    )(shown);

    expect(decoded.panes).toEqual(["notebook", "canvas"]);
    expect(decoded.canvas).not.toBeNull();
    expect(new URL(page.url()).searchParams.get("cell")).toBe(decoded.cell);
    await expect
      .poll(() => pane.locator("[data-selected]").getAttribute("data-cell"))
      .toBe(decoded.cell);
    await expect
      .poll(() =>
        page
          .getByRole("region", { name: "Results canvas" })
          .locator(`[data-node="${decoded.cell}"]`)
          .getAttribute("aria-current"),
      )
      .toBe("true");
    expect(await call(page, "workspace_read")).toMatchObject({
      cell: decoded.cell,
      panes: ["notebook", "canvas"],
    });
  } finally {
    await page.close();
  }
}, 60_000);

it("swaps the tools when the tab moves to another notebook", async () => {
  const page = await open();
  try {
    await workspace(page, "first");
    await page.evaluate(
      `window.toolchanges = 0; document.modelContext.addEventListener("toolchange", () => { window.toolchanges += 1; })`,
    );

    await page.getByRole("link", { name: "All hosts" }).click();
    await expect
      .poll(async () => (await tools(page)).map((tool) => tool.name), {
        timeout: 30_000,
      })
      .toContain("notebook_open");
    const listed = (await tools(page)).map((tool) => tool.name);
    expect(listed).toEqual(expect.arrayContaining(["catalog_read", "guide_read"]));
    expect(
      listed.filter(
        (name) =>
          !["catalog_read", "guide_read", "notebook_create", "notebook_open"].includes(
            name,
          ),
      ),
    ).toEqual([]);

    await call(page, "notebook_open", { host: "memory", notebook: "Scratch" });
    await expect
      .poll(async () => (await tools(page)).map((tool) => tool.name), {
        timeout: 30_000,
      })
      .toContain("workspace_read");

    expect(await call(page, "workspace_read")).toMatchObject({ host: "memory" });
    expect(await call(page, "notebook_read")).toMatchObject({
      host: "memory",
      notebook: { name: "Scratch" },
    });
    expect(await page.evaluate("window.toolchanges")).toBeGreaterThan(1);
  } finally {
    await page.close();
  }
}, 90_000);

it("waits for the person before a delete and answers declined when they refuse", async () => {
  const page = await open();
  try {
    await workspace(page, "keep");
    const pending = call(page, "notebook_delete");
    const dialog = page.getByRole("dialog", {
      name: "An agent asks to delete this notebook",
    });

    await dialog.waitFor({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Keep it" }).click();

    expect(await pending).toMatchObject({
      problem: { type: "urn:mori:agent:declined" },
      outcome: "refused",
    });
    await dialog.waitFor({ state: "hidden" });
    expect(await call(page, "notebook_read")).toMatchObject({
      notebook: { path: "keep.js" },
    });
  } finally {
    await page.close();
  }
}, 60_000);

it("reads every host's catalog from the launcher, again and again", async () => {
  const page = await open();
  try {
    const Catalog = Schema.Struct({
      hosts: Schema.Array(Schema.Struct({ id: Schema.String })),
    });
    const hosts = async () =>
      Schema.decodeUnknownSync(Catalog)(await call(page, "catalog_read")).hosts.map(
        (host) => host.id,
      );

    expect(await hosts()).toHaveLength(6);
    expect(await hosts()).toHaveLength(6);
    await workspace(page, "first");
  } finally {
    await page.close();
  }
}, 60_000);
