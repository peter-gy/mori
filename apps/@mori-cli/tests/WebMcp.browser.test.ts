/**
 * The web app as a WebMCP provider, in the production build in Chromium with the
 * W3C polyfill standing in for the browser's own `document.modelContext`: the tools a
 * workspace and the launcher register, calls that change what every pane shows, and a
 * delete or a manual run that waits for the person. One case runs on Chromium's own
 * WebMCP, which its `WebMCPTesting` feature turns on.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as AgentTools from "@mori/agent/Tools";
import * as WebMcp from "@mori/agent/WebMcp";
import * as Host from "@mori/core/Host";
import * as Relations from "@mori/protocol/Relations";
import { make as hurlHost } from "@mori/hurl/host";
import * as GitHub from "@mori/hurl/testing/GitHub";
import { implementation as Js } from "@mori/js/host";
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
const files = [
  "tools",
  "run",
  "show",
  "first",
  "keep",
  "twice",
  "leave",
  "frame",
  "native",
];
/** Two different tables and a scalar in the same document. */
const records = [
  "// @cell records",
  'Array.from({ length: 680 }, (_, score) => ({ group: score % 2 ? "odd" : "even", score, note: "sample" }));',
  "",
  "// @cell rate",
  "const rate = 2;",
  "",
  "// @cell second",
  "Array.from({ length: 5 }, (_, n) => ({ n }));",
  "",
].join("\n");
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
let native: Playwright.Browser;
let directory: string;
let launch: string;
/** A gateway that starts with no hosts, and the host a case adds to it. */
let empty: string;
let memory: { readonly api: string; readonly token: string };

beforeAll(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-webmcp-"));
  const notebooks = NodePath.join(directory, "notebooks");
  await NodeFs.mkdir(notebooks);
  await Promise.all(
    files.map((name) =>
      NodeFs.writeFile(NodePath.join(notebooks, `${name}.js`), source),
    ),
  );
  await NodeFs.writeFile(NodePath.join(notebooks, "records.js"), records);
  await NodeFs.writeFile(NodePath.join(notebooks, "tiles.js"), records);
  const requests = NodePath.join(directory, "requests");
  await NodeFs.mkdir(requests);
  await NodeFs.writeFile(
    NodePath.join(requests, "repo.hurl"),
    [
      "# @cell repo",
      "GET {{github}}/repos/marimo-team/marimo",
      "HTTP 200",
      "",
      "# @cell issue",
      "POST {{github}}/repos/marimo-team/marimo/issues",
      '{"title": "Hello"}',
      "HTTP 201",
      "",
    ].join("\n"),
  );
  await NodeFs.writeFile(
    NodePath.join(requests, "held.hurl"),
    [
      "# @cell issue",
      "POST {{github}}/repos/marimo-team/marimo/issues",
      '{"title": "Hello"}',
      "HTTP 201",
      "[Captures]",
      'number: jsonpath "$.number"',
      "",
      "# @cell follow",
      "GET {{github}}/repos/marimo-team/marimo/issues/{{number}}",
      "HTTP 200",
      "",
    ].join("\n"),
  );
  const served = await Effect.runPromise(
    Effect.gen(function* () {
      const js = yield* serveHost({
        host: Js.host({ root: notebooks }),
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
      const github = yield* Effect.acquireRelease(
        Effect.promise(() => GitHub.serve()),
        (served) => Effect.promise(() => served.close()),
      );
      const hurl = yield* serveHost({
        host: hurlHost({ variables: { github: github.url } }).host({ root: requests }),
        port: 0,
        discovery: false,
        name: "mori-hurl",
      });
      // Six hosts in all, as many as a browser opens connections to one origin, so
      // a page that kept a stream open per host would starve its own requests.
      const more = yield* Effect.forEach([1, 2, 3], (index) =>
        serveHost({
          host: scripted,
          port: 0,
          discovery: false,
          name: `memory-${index}`,
        }),
      );
      const bare = yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "webmcp-empty",
        discover: false,
        hosts: [],
      });
      const served = yield* Web.serve({
        port: 0,
        web: inject("web"),
        launchKey: "webmcp-test",
        discover: false,
        hosts: [
          { id: "js", name: "Scripts", url: js.api, token: js.token },
          { id: "memory", name: "Memory", url: memory.api, token: memory.token },
          { id: "hurl", name: "Requests", url: hurl.api, token: hurl.token },
          ...more.map((served, index) => ({
            id: `memory-${index + 1}`,
            name: `Memory ${index + 1}`,
            url: served.api,
            token: served.token,
          })),
        ],
      });
      return { served, bare, memory: { api: memory.api, token: memory.token } };
    }).pipe(Scope.provide(scope)),
  );
  launch = served.served.open;
  empty = served.bare.open;
  memory = served.memory;
  browser = await Playwright.chromium.launch();
  native = await Playwright.chromium.launch({
    args: ["--enable-features=WebMCPTesting"],
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await native?.close();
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
const open = async (url = launch) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript({ path: polyfill });
  await page.goto(url);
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

/** What workspace_show and workspace_read answer. */
const Shown = Schema.Struct({
  cell: Schema.NullOr(Schema.String),
  panes: Schema.Array(Schema.String),
  canvas: Schema.NullOr(
    Schema.Struct({
      arrangement: Schema.NullOr(Schema.String),
      cells: Schema.Array(Schema.String),
    }),
  ),
});

/** A table workspace_read lists: its pane and the parameters of data_query (`table`). */
const ShownTable = Schema.Struct({
  pane: Schema.String,
  index: Schema.Number,
  node: Schema.NullOr(Schema.String),
  execution_id: Schema.String,
  revision: Schema.String,
  query: Relations.Query,
});

/** The tables workspace_read lists. */
const tablesRead = async (page: Playwright.Page) =>
  Schema.decodeUnknownSync(Schema.Struct({ tables: Schema.Array(ShownTable) }))(
    await call(page, "workspace_read"),
  ).tables;

/** The text of each row a grid shows, cell by cell. */
const gridRows = (grid: Playwright.Locator) =>
  grid
    .locator('[role="row"]:has([role="gridcell"])')
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll('[role="gridcell"]')].map((cell) => cell.textContent),
      ),
    );

/** The ids of the cells `names` names in the workspace's notebook. */
const ids = async (page: Playwright.Page, names: ReadonlyArray<string>) => {
  const read = Schema.decodeUnknownSync(
    Schema.Struct({
      cells: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    }),
  )(await call(page, "notebook_read"));
  return names.map((name) => read.cells.find((cell) => cell.name === name)?.id ?? name);
};

/** The names the catalog lists as attached to `path` on the host `js`. */
const attached = async (page: Playwright.Page, path: string) =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      hosts: Schema.Array(
        Schema.Struct({
          notebooks: Schema.Array(
            Schema.Struct({
              path: Schema.NullOr(Schema.String),
              attached: Schema.optionalKey(Schema.Array(Schema.String)),
            }),
          ),
        }),
      ),
    }),
  )(await call(page, "catalog", { host: "js" })).hosts.flatMap((host) =>
    host.notebooks.flatMap((notebook) =>
      notebook.path === path ? (notebook.attached ?? []) : [],
    ),
  );

it("registers the notebook's tools with its host and notebook bound", async () => {
  const page = await open();
  try {
    await workspace(page, "tools");
    const registered = await tools(page);
    const toolkit = new Map(Object.entries(AgentTools.toolkit.tools));

    expect(registered.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["notebook_read", "notebook_run", "workspace_show"]),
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
      if (tool.name !== "catalog") {
        const fields = Schema.decodeUnknownSync(
          Schema.Struct({
            properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
          }),
        )(tool.inputSchema);
        expect(
          Object.keys(fields.properties ?? {}).filter((field) => target.has(field)),
        ).toEqual([]);
      }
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
    for (const tool of registered) {
      expect(tool.annotations?.untrustedContentHint, tool.name).toBe(true);
    }
    expect(
      Object.keys(
        Schema.decodeUnknownSync(
          Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Json) }),
        )(registered.find((tool) => tool.name === "notebook_save")?.inputSchema)
          .properties,
      ),
    ).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

it("runs the notebook through notebook_run and the Notebook view shows its run", async () => {
  const page = await open();
  try {
    const pane = await workspace(page, "run");
    await expect
      .poll(() => pane.getByRole("article").first().getAttribute("data-status"), {
        timeout: 30_000,
      })
      .not.toBe("current");

    const result = await call(page, "notebook_run");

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
    await call(page, "runtime_control", { action: { kind: "stop" } });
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
    const decoded = Schema.decodeUnknownSync(Shown)(shown);

    expect(decoded.panes).toEqual(["notebook", "canvas"]);
    expect(decoded.canvas?.cells).toEqual(
      expect.arrayContaining(await ids(page, ["doubled", "page"])),
    );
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
      .toContain("notebook_manage");
    const listed = (await tools(page)).map((tool) => tool.name);
    expect(listed).toEqual(expect.arrayContaining(["catalog"]));
    expect(
      listed.filter(
        (name) => !["catalog", "notebook_create", "notebook_manage"].includes(name),
      ),
    ).toEqual([]);

    await call(page, "notebook_manage", {
      host: "memory",
      notebook: "Scratch",
      action: { kind: "open" },
    });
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
    // Nobody is asked about a delete that could not go ahead.
    expect(await call(page, "notebook_delete")).toMatchObject({
      problem: { title: "Read it first" },
    });
    await call(page, "notebook_read");
    const pending = call(page, "notebook_delete");
    const dialog = page.getByRole("dialog", {
      name: "An agent asks to delete this document",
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
      Schema.decodeUnknownSync(Catalog)(await call(page, "catalog")).hosts.map(
        (host) => host.id,
      );

    expect(await hosts()).toHaveLength(6);
    expect(await hosts()).toHaveLength(6);
    await workspace(page, "first");
  } finally {
    await page.close();
  }
}, 60_000);

it("registers the launcher's tools as the catalog of a host added later offers them", async () => {
  const page = await open(empty);
  try {
    await expect
      .poll(async () => (await tools(page)).map((tool) => tool.name), {
        timeout: 30_000,
      })
      .toEqual(["catalog"]);

    await page.getByRole("button", { name: "Add host" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a host" });
    await dialog.getByLabel("API URL").fill(memory.api);
    await dialog.getByLabel("Name").fill("Memory");
    await dialog.getByLabel("Token").fill(memory.token);
    await dialog.getByRole("button", { name: "Add host" }).click();

    await expect
      .poll(async () => (await tools(page)).map((tool) => tool.name), {
        timeout: 30_000,
      })
      .toContain("notebook_manage");
  } finally {
    await page.close();
  }
}, 60_000);

it("closes the agent's stream of a notebook when the person leaves it", async () => {
  const page = await open();
  try {
    await workspace(page, "leave");
    await call(page, "notebook_read");
    expect(await attached(page, "leave.js")).toContain("Browser agent");

    await page.getByRole("link", { name: "All hosts" }).click();
    await expect
      .poll(() => attached(page, "leave.js"), { timeout: 30_000 })
      .not.toContain("Browser agent");
  } finally {
    await page.close();
  }
}, 60_000);

it("declines a delete request that a newer one replaces", async () => {
  const page = await open();
  try {
    await workspace(page, "twice");
    const dialog = page.getByRole("dialog", {
      name: "An agent asks to delete this document",
    });
    await call(page, "notebook_read");
    const first = call(page, "notebook_delete");
    await dialog.waitFor({ timeout: 30_000 });
    const second = call(page, "notebook_delete");

    expect(await first).toMatchObject({ problem: { type: "urn:mori:agent:declined" } });
    await dialog.getByRole("button", { name: "Keep it" }).click();
    expect(await second).toMatchObject({
      problem: { type: "urn:mori:agent:declined" },
    });
  } finally {
    await page.close();
  }
}, 60_000);

it("answers workspace_show with the cells the camera rests on when frames lag", async () => {
  const page = await open();
  try {
    await workspace(page, "frame");
    await call(page, "workspace_show", { panes: ["notebook", "canvas"] });
    const canvas = page.getByRole("region", { name: "Results canvas" });
    await canvas.hover();
    await page.mouse.wheel(20_000, 20_000);
    await expect
      .poll(
        async () =>
          Schema.decodeUnknownSync(Shown)(await call(page, "workspace_read")).canvas
            ?.cells,
      )
      .toEqual([]);

    // The camera moves at once and the browser draws no frame until the call answers,
    // as when frames run late on a busy machine.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(`window.requestAnimationFrame = () => 0`);
    const shown = Schema.decodeUnknownSync(Shown)(
      await call(page, "workspace_show", { cells: ["doubled", "page"] }),
    );

    expect(shown.canvas?.cells).toEqual(
      expect.arrayContaining(await ids(page, ["doubled", "page"])),
    );
  } finally {
    await page.close();
  }
}, 60_000);

it("registers on Chromium's own WebMCP and answers a call", async () => {
  const page = await native.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(launch);
    expect(await page.evaluate("typeof document.modelContext.registerTool")).toBe(
      "function",
    );
    await workspace(page, "native");

    expect(await call(page, "notebook_read")).toMatchObject({
      notebook: { path: "native.js" },
    });
    expect(
      (await tools(page)).find((tool) => tool.name === "notebook_read")?.annotations,
    ).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
  } finally {
    await page.close();
  }
}, 60_000);

it("asks the person before an agent runs a manual cell, an unknown one, or code that may write", async () => {
  const page = await open();
  try {
    await workspace(page, "repo");
    const declined = { problem: { type: "urn:mori:agent:declined" } };
    const decline = async (name: string, input: Schema.Json, title: string) => {
      const pending = call(page, name, input);
      const dialog = page.getByRole("dialog", { name: title });
      await dialog.waitFor({ timeout: 30_000 });
      await dialog.getByRole("button", { name: "Don't run" }).click();
      expect(await pending).toMatchObject(declined);
      await dialog.waitFor({ state: "hidden" });
    };

    await decline(
      "notebook_run",
      { cells: ["issue"] },
      "An agent asks to run a manual cell",
    );
    await decline(
      "notebook_run",
      { cells: ["nowhere"] },
      "An agent asks to run a manual cell",
    );
    await decline(
      "notebook_execute",
      {
        code: 'POST {{github}}/repos/marimo-team/marimo/issues\n{"title": "Again"}\nHTTP 201',
      },
      "An agent asks to run code",
    );
    expect(await call(page, "notebook_run", { cells: ["repo"] })).toMatchObject({
      run: { outcome: "succeeded" },
    });
    const read = Schema.decodeUnknownSync(
      Schema.Struct({
        cells: Schema.Array(
          Schema.Struct({ name: Schema.String, status: Schema.String }),
        ),
      }),
    )(await call(page, "notebook_read"));
    expect(read.cells.find((cell) => cell.name === "issue")?.status).toBe("unexecuted");
  } finally {
    await page.close();
  }
}, 90_000);

it("lists the cells a manual cell holds in the Runs view, apart from the cells it can run", async () => {
  const page = await open();
  try {
    await workspace(page, "held");
    await call(page, "workspace_show", { panes: ["runs"] });
    const stale = page
      .getByRole("region", { name: "Runs view" })
      .getByRole("region", { name: "Needs a run" });
    const waiting = stale.locator('[data-reason="waiting"]');
    await waiting
      .getByRole("listitem")
      .filter({ hasText: "Keeps its last result until you run issue" })
      .getByText("follow", { exact: true })
      .waitFor();
    expect(await waiting.getByRole("button", { name: /^Run / }).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("reads the rows a person filtered in one pane through workspace_read and data_query", async () => {
  const page = await open();
  try {
    await workspace(page, "records");
    await call(page, "notebook_run");
    const [cell, other, second] = await ids(page, ["records", "rate", "second"]);
    // The tool reports what the page shows, and the page follows the run on a stream of
    // its own.
    await page.getByRole("region", { name: "Table output for records" }).waitFor();
    const opened = await call(page, "workspace_show", {
      cell,
      panes: ["notebook", "results"],
    });
    expect(opened).toMatchObject({
      tables: [
        { pane: "notebook", index: 0, node: null },
        { pane: "results", index: 1, node: null },
      ],
    });
    const results = page.getByRole("region", { name: "Results view" });
    const table = results.getByRole("region", { name: "Table output for records" });
    const grid = table.getByRole("grid", { name: "Rows of records" });
    await table.getByText(/^1–\d+ of 680 rows$/).waitFor();

    await table.getByRole("button", { name: "Search rows" }).click();
    await table.getByRole("searchbox", { name: "Search rows" }).fill("odd");
    await table.getByText(/^1–\d+ of 340 rows · 680 total$/).waitFor();
    await table
      .getByRole("button", { name: "Column score: summary and filters" })
      .click();
    const summary = table.getByRole("dialog", { name: "Column score" });
    await summary
      .getByRole("combobox", { name: "Filter operator for score" })
      .selectOption("gte");
    await summary.getByRole("textbox", { name: "Filter value for score" }).fill("3");
    await summary.getByRole("button", { name: "Add filter" }).click();
    await summary.getByRole("button", { name: "Descending" }).click();
    await page.keyboard.press("Escape");
    await table
      .getByRole("button", { name: "Column note: summary and filters" })
      .click();
    await table
      .getByRole("dialog", { name: "Column note" })
      .getByRole("button", { name: "Hide column" })
      .click();
    await table.getByText(/^1–\d+ of 339 rows · 680 total$/).waitFor();
    await expect
      .poll(() => grid.getByRole("gridcell").nth(1).textContent())
      .toBe("679");

    // Each pane keeps its own query, even when both show the same cell.
    await expect
      .poll(async () => (await tablesRead(page)).map((shown) => shown.pane))
      .toEqual(["notebook", "results"]);
    const [plain, filtered] = await tablesRead(page);
    expect(plain?.query).toMatchObject({ kind: "page", search: "", filters: [] });
    expect(filtered?.query).toMatchObject({
      kind: "page",
      search: "odd",
      filters: [{ column: 1, op: "gte", value: "3" }],
      sort: [{ column: 1, direction: "desc" }],
      columns: [0, 1],
    });
    if (filtered === undefined) {
      throw new Error("Expected the Results pane's table");
    }
    const address = {
      source: {
        kind: "table",
        execution_id: filtered.execution_id,
        revision: filtered.revision,
        query: Schema.encodeSync(Relations.Query)(filtered.query),
      },
    };
    const read = Schema.decodeUnknownSync(Relations.Page)(
      await call(page, "data_query", address),
    );
    expect(read.total).toBe(339);
    const shown = await gridRows(grid);
    expect(shown.length).toBeGreaterThan(4);
    expect(shown).toEqual(
      read.rows.slice(0, shown.length).map((row) => row.map(String)),
    );

    // A rerun replaces the execution, so the old entry fails and a new read names it.
    const article = page
      .getByRole("region", { name: "Notebook view" })
      .getByRole("article", { name: /records/ });
    await article.hover();
    await article.getByRole("button", { name: "Run cell", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await tablesRead(page)).find((shown) => shown.pane === "results")
            ?.execution_id,
      )
      .not.toBe(filtered.execution_id);
    const refused = Schema.decodeUnknownSync(
      Schema.Struct({ problem: Schema.Struct({ status: Schema.Number }) }),
    )(await call(page, "data_query", address));
    expect([404, 412]).toContain(refused.problem.status);
    const again = (await tablesRead(page)).find((shown) => shown.pane === "results");
    expect(again?.query).toEqual(filtered.query);

    await table.getByRole("button", { name: "Jump to row", exact: true }).click();
    const jump = table.getByRole("spinbutton", { name: "Jump to row" });
    await jump.fill("51");
    await jump.press("Enter");
    await table.getByText(/^51–\d+ of 339 rows · 680 total$/).waitFor();
    const [, scrolled] = await tablesRead(page);
    if (scrolled === undefined) {
      throw new Error("Expected the scrolled table");
    }
    expect(scrolled.query).toMatchObject({ offset: 50 });
    const next = Schema.decodeUnknownSync(Relations.Page)(
      await call(page, "data_query", {
        source: {
          kind: "table",
          execution_id: scrolled.execution_id,
          revision: scrolled.revision,
          query: Schema.encodeSync(Relations.Query)(scrolled.query),
        },
      }),
    );
    expect(next.rows[0]?.map(String)).toEqual(["odd", "579"]);
    await grid
      .locator('[aria-rowindex="52"]')
      .getByRole("gridcell", { name: "579", exact: true })
      .waitFor();

    const changed = await call(page, "workspace_show", {
      cell: second,
      panes: ["notebook", "notebook"],
    });
    expect(changed).toMatchObject({
      tables: [
        { pane: "notebook", index: 0 },
        { pane: "notebook", index: 1 },
      ],
    });
    const copies = await tablesRead(page);
    expect(copies[0]?.execution_id).not.toBe(again?.execution_id);
    expect(copies[0]?.execution_id).toBe(copies[1]?.execution_id);
    expect(await call(page, "workspace_show", { cell: other })).toMatchObject({
      tables: [],
    });
  } finally {
    await page.close();
  }
}, 90_000);

it("reports each copy of the selected table in a Canvas frame and a cell", async () => {
  const page = await open();
  try {
    await workspace(page, "tiles");
    await call(page, "notebook_run");
    const [cell] = await ids(page, ["records"]);
    const edited = await call(page, "notebook_edit", {
      edit: {
        kind: "canvas",
        patch: { frames: [{ id: "totals", title: "Totals", layout: "records" }] },
      },
    });
    expect(edited).toMatchObject({ canvas: { frames: [{ id: "totals" }] } });
    await call(page, "workspace_show", { cell, panes: ["canvas"] });
    await expect
      .poll(() => tablesRead(page))
      .toMatchObject([
        { pane: "canvas", index: 0, node: cell },
        { pane: "canvas", index: 0, node: "frame:totals" },
      ]);
  } finally {
    await page.close();
  }
}, 60_000);
