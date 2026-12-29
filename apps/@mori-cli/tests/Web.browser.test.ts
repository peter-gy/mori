/**
 * The production web build in a real browser, served by `mori web`'s gateway with a
 * JavaScript host: launching from the printed link, editing and running a cell from
 * the keyboard, and keeping a cell's HTML in a frame that can't reach the page.
 */
import * as NodeChild from "node:child_process";
import { once } from "node:events";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { Client } from "@mori/clients/Client";
import { NotebookSession } from "@mori/clients/Session";
import * as DocumentFile from "@mori/core/DocumentFile";
import * as Backend from "@mori/core/Backend";
import * as Host from "@mori/core/Host";
import { Schemas } from "@mori/protocol/Schemas";
import * as Fixture from "../../../packages/@mori-core/tests/fixtures.ts";
import * as MockBackend from "../../../packages/@mori-core/tests/MockBackend.ts";
import { ComposeHost, Engines, examples, Marimo } from "@mori/compose";
import { implementation as Js } from "@mori/js/host";
import * as FileHost from "@mori/core/FileHost";
import { implementation as Lua } from "@mori/lua/host";
import { Workspace } from "@mori/sql/host";
import * as AgentHandlers from "@mori/agent/Handlers";
import * as AgentLocal from "@mori/agent/Local";
import * as AgentReads from "@mori/agent/Reads";
import * as AgentTools from "@mori/agent/Tools";
import type * as Gateway from "@mori/gateway/Gateway";
import { Effect, Exit, Layer, Schema, Scope, Stream } from "effect";
import * as Playwright from "playwright";
import {
  afterAll,
  beforeAll,
  expect,
  inject,
  it,
  onTestFinished,
} from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";
import * as Web from "../src/Web.ts";
import { lightPalette, rgb } from "./colors.ts";

const root = NodeUrl.fileURLToPath(new URL("../../..", import.meta.url));
const responds = (suffix: string) => (response: Playwright.Response) =>
  new URL(response.url()).pathname.endsWith(suffix);

/** The gateway's answer when it can't reach a host, as during a host restart. */
const unreachable = {
  status: 502,
  contentType: "application/json",
  body: JSON.stringify({
    code: "host-unreachable",
    error: "Could not reach review. It may have stopped.",
  }),
};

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

/** A live value that the JavaScript and composite inputs notebooks declare. */
const live = "const speed = mori.live(3, { min: 0, max: 10, step: 1 });";

/**
 * Forty value cells, each followed by a cell that renders HTML, more than a pane
 * shows at once.
 */
const long = Array.from(
  { length: 40 },
  (_, index) =>
    `// @cell c${index}\nconst c${index} = ${index};\n\n// @cell h${index}\nhtml\`<p>Output ${index}</p>\`\n`,
).join("\n");

/** A value, a table, a number and HTML, each reading `rate`, for the Canvas view. */
const canvasNotebook = [
  "// @cell rate",
  "const rate = 2;",
  "",
  "// @cell scores",
  "const scores = Array.from({ length: 40 }, (_, id) => ({ id, score: id * rate }));",
  "scores;",
  "",
  "// @cell doubled",
  "rate * 2",
  "",
  "// @cell page",
  "html`<p>Canvas frame at ${rate}</p>`",
  "",
].join("\n");

/** The JavaScript notebooks a case can ask its host to serve, by file name. */
const notebooks = {
  "model.js": notebook,
  "conflict.js": notebook,
  "slider.js": notebook,
  "slider-conflict.js": notebook,
  "slider-quick.js": notebook,
  "live.js": [
    "// @cell rate",
    "const rate = 2;",
    "",
    "// @cell speed",
    live,
    "",
    "// @cell product",
    "`product ${rate * speed}`",
    "",
  ].join("\n"),
  "records.js":
    '// @cell records\nconst records = Array.from({ length: 680 }, (_, score) => ({ group: score % 2 ? "odd" : "even", score, note: score === 2 ? null : "sample" }));\nrecords;\n',
  "long.js": long,
  "canvas.js": canvasNotebook,
  "canvas-left.js": canvasNotebook,
  "unnamed.js":
    canvasNotebook + '\n// @cell\n"first unnamed"\n\n// @cell\n"second unnamed"\n',
  "variables.js": "// @cell rate\nconst rate = 2;\n",
  "runs.js":
    "// @cell rate\nconst rate = 2;\n\n// @cell doubled\nrate * 2\n\n// @cell wait\nawait new Promise((resolve) => setTimeout(resolve, 60_000));\n",
  "large-output.js": '// @cell output\n"abc🌱".repeat(7000) + "end of output";\n',
  "named-source.js":
    '// @cell second {"column":1,"disabled":true,"hide_code":true}\n"original"\n\n// @cell first\n42\n',
  "named-settings.js":
    '// @app {"title":"Source","mori.guide":"Use metric units."}\n\n// @cell sample\n42\n',
} as const;

/** The hosts a case starts behind its own gateway. */
interface Hosts {
  /** JavaScript notebooks for the `js` host, by file name. */
  readonly js?: ReadonlyArray<keyof typeof notebooks>;
  /** The Lua examples as the `game` host. */
  readonly lua?: boolean;
  /** Scripted image outputs and two memory projects as the `images` host. */
  readonly images?: boolean;
  /** The composite examples and three notebooks of the tests as the `compose` host. */
  readonly compose?: boolean;
  /** marimo's own server with the carbon budget example as the `python` host. */
  readonly python?: boolean;
  /** A DuckDB and a SQLite host over CSV files, for the SQL workbench. */
  readonly sql?: boolean;
  /** A JavaScript host the gateway does not know, for adding by hand. */
  readonly manual?: boolean;
}

/** What one case serves, stopped and removed when the case finishes. */
interface Site {
  /** The gateway's launch link. */
  readonly open: string;
  readonly origin: string;
  /** The case's own directory, holding every file its hosts serve. */
  readonly directory: string;
  readonly scope: Scope.Closeable;
  readonly javascript: { readonly api: string; readonly token: string } | undefined;
  readonly upstream: { readonly api: string; readonly token: string } | undefined;
  readonly stock: Marimo.Server | undefined;
}

let browser: Playwright.Browser;
const web = inject("web");
const checkout = process.env.MARIMO_CHECKOUT;

beforeAll(async () => {
  browser = await Playwright.chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

/**
 * Makes a directory and a scope for the current case, which close and go away when the
 * case finishes, whether it passed or failed.
 */
const own = async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-web-case-"),
  );
  const scope = await Effect.runPromise(Scope.make());
  onTestFinished(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await NodeFs.rm(directory, { recursive: true, force: true });
  });
  return { directory, scope };
};

/** The image host's outputs, named by the code of the cell that shows them. */
const images = new Map([
  [
    "plain",
    '<svg xmlns="http://www.w3.org/2000/svg"><title>Mass &amp; énergie</title><desc>Measured at 20 °C.</desc><g><title>Nested mark</title></g></svg>',
  ],
  [
    "encoded",
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><title>Mass &amp; énergie</title><desc>Measured at 20 °C.</desc><g><title>Nested mark</title></g></svg>',
    ).toString("base64"),
  ],
  ["invalid", "<svg><g>\ud800</g></svg>"],
  [
    "large",
    '<svg xmlns="http://www.w3.org/2000/svg"><!--' +
      "x".repeat(24_000) +
      "--><title>Late title</title></svg>",
  ],
  [
    "untitled",
    '<svg xmlns="http://www.w3.org/2000/svg"><g><title>Nested mark</title></g></svg>',
  ],
]);

const imageHost = Layer.effect(
  Host.Service,
  Effect.gen(function* () {
    const host = yield* Host.make();
    const mock = MockBackend.make();
    const backend: Backend.Make = (context) =>
      mock.backend({
        ...context,
        report: (event) =>
          context.report(
            event._tag === "OutputDisplayed" && event.media
              ? Backend.Event.OutputDisplayed({
                  ...event,
                  media: {
                    mimetype: "image/svg+xml",
                    data: images.get(event.media.data) ?? "",
                  },
                })
              : event,
          ),
      });
    yield* host.addProject(Fixture.project, { backend });
    yield* host.addProject(
      { ...Fixture.project, id: Schemas.ProjectId.make("drafts"), name: "Drafts" },
      { backend },
    );
    yield* host.registerNotebook({
      projectId: Fixture.projectId,
      name: "Image samples",
      backend,
      cells: [...images.keys()].map((id) => Fixture.cell(id, "show " + id)),
    });
    return host;
  }),
);

/** Writes the composite notebooks: the examples and the cases' own three. */
const writeComposite = async (composite: string) => {
  await FileHost.examples(composite, examples);
  const write = (name: string, cells: ReadonlyArray<{ name: string; code: string }>) =>
    NodeFs.writeFile(
      NodePath.join(composite, name),
      DocumentFile.encode("# mori-compose notebook v1", {
        cells: cells.map((cell) => ({ id: Schemas.CellId.make(cell.name), ...cell })),
      }),
    );
  await write("inputs.mori", [
    { name: "rate", code: "%%sql\nrate = 2" },
    { name: "speed", code: `%%js\n${live}` },
    { name: "product", code: "%%js\n`product ${rate * speed}`" },
  ]);
  await write("engines.mori", [
    { name: "width", code: "%%sql\nwidth = 3" },
    { name: "area", code: "%%js\nconst area = width * width" },
  ]);
  await write("prompt.mori", [
    {
      name: "greeting",
      code: '%%python\ncustomer = input("Who is this plan for? ")\nprint(f"Welcome, {customer}")',
    },
  ]);
};

/** Writes the CSV files each SQL workbench case opens, in a directory per engine. */
const writeSelections = async (directory: string, engine: "duckdb" | "sqlite") => {
  const sources = NodePath.join(directory, engine);
  await NodeFs.mkdir(sources);
  const files = [
    [
      engine + "-selection.csv",
      '"record""id","Sort by",label\n7,2,match\n4,2,match\n9,3,MATCH\n6,,match\n3,5,match\n8,4,other\n',
    ],
    [engine + "-typed.csv", "id\n1\n"],
    [engine + "-export.csv", "id\n1\n"],
    [engine + "-preview.csv", "city,score\nVienna,21\nBudapest,19\nGraz,17\n"],
    [engine + "-inventory.csv", '"record""id","stock"\n7,231\n5,789\n'],
  ];
  if (engine === "duckdb") {
    files.push(
      ["scroll.csv", "id\n1\n"],
      ["scroll-cap.csv", "id\n1\n"],
      ["truncated.csv", "id\n1\n"],
    );
  }
  await Promise.all(
    files.map(([name, text]) => NodeFs.writeFile(NodePath.join(sources, name), text)),
  );
  return sources;
};

/**
 * Starts the hosts a case names, each over files in the case's own directory, behind a
 * gateway of its own. Everything stops when the case finishes.
 */
const serve = async (hosts: Hosts): Promise<Site> => {
  const { directory, scope } = await own();
  const files = NodePath.join(directory, "notebooks");
  await NodeFs.mkdir(files);
  await Promise.all(
    (hosts.js ?? []).map((name) =>
      NodeFs.writeFile(NodePath.join(files, name), notebooks[name]),
    ),
  );
  const composite = NodePath.join(directory, "composite");
  const python = NodePath.join(directory, "python");
  const manual = NodePath.join(directory, "manual");
  if (hosts.manual === true) {
    await NodeFs.mkdir(manual);
  }
  if (hosts.compose === true) {
    await writeComposite(composite);
  }
  if (hosts.python === true) {
    await NodeFs.mkdir(python);
    await NodeFs.copyFile(
      NodePath.join(root, "examples/python/carbon_budget.py"),
      NodePath.join(python, "carbon_budget.py"),
    );
  }
  const lua =
    hosts.lua === true
      ? await FileHost.examples(NodePath.join(directory, "lua"), Lua.examples)
      : "";
  const selections =
    hosts.sql === true
      ? await Promise.all(
          (["duckdb", "sqlite"] as const).map(async (engine) => ({
            engine,
            sources: await writeSelections(directory, engine),
          })),
        )
      : [];

  return Effect.runPromise(
    Effect.gen(function* () {
      const listed: Array<Gateway.ManagedHost> = [];
      if (hosts.images === true) {
        const served = yield* serveHost({
          host: imageHost,
          port: 0,
          discovery: false,
          name: "images",
        });
        listed.push({
          id: "images",
          name: "Images",
          url: served.api,
          token: served.token,
          engine: "custom",
        });
      }
      if (hosts.lua === true) {
        const served = yield* serveHost({
          host: Lua.host({ root: lua }),
          port: 0,
          discovery: false,
          name: "mori-lua",
        });
        listed.push({
          id: "game",
          name: "mori-lua",
          url: served.api,
          token: served.token,
          engine: "lua",
        });
      }
      const javascript =
        hosts.js === undefined
          ? undefined
          : yield* serveHost({
              host: Js.host({ root: files }),
              port: 0,
              discovery: false,
              name: "mori-js",
            });
      if (javascript !== undefined) {
        listed.push({
          id: "js",
          name: "JavaScript",
          url: javascript.api,
          token: javascript.token,
          engine: "js",
        });
      }
      const stock =
        hosts.python === true && checkout !== undefined
          ? yield* Marimo.serve({
              checkout,
              notebooks: python,
              state: NodePath.join(directory, "python-state"),
            })
          : undefined;
      if (stock !== undefined) {
        listed.push({ id: "python", name: "Python", ...stock, engine: "python" });
      }
      if (hosts.compose === true && checkout !== undefined) {
        const served = yield* serveHost({
          host: ComposeHost.layer({
            root: composite,
            state: NodePath.join(directory, "state"),
            engines: [Engines.sql, Engines.python, Engines.js, Engines.lua],
            python: { checkout },
          }),
          port: 0,
          discovery: false,
          name: "mori-compose",
        });
        listed.push({
          id: "compose",
          name: "Composite",
          url: served.api,
          token: served.token,
          engine: "compose",
        });
      }
      for (const { engine, sources } of selections) {
        const served = yield* serveHost({
          host: Workspace.layer({
            directory: sources,
            dataEngine: engine,
            cellFormat: "raw",
          }),
          port: 0,
          discovery: false,
          name: engine + "-selection",
        });
        listed.push({
          id: engine + "-selection",
          name: engine + " selection",
          url: served.api,
          token: served.token,
          engine: "sql",
        });
      }
      const upstream =
        hosts.manual === true
          ? yield* serveHost({
              host: Js.host({ root: manual }),
              port: 0,
              discovery: false,
              name: "manual-fixture",
            })
          : undefined;
      const gateway = yield* Web.serve({
        port: 0,
        web,
        launchKey: "browser-key",
        discover: false,
        hosts: listed,
      });
      return {
        open: gateway.open,
        origin: new URL(gateway.open).origin,
        directory,
        scope,
        javascript,
        upstream,
        stock,
      };
    }).pipe(Scope.provide(scope)),
  );
};

async function startSqlHost(project: string, stateHome: string, port: number) {
  const child = NodeChild.spawn(
    "bun",
    [
      NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url)),
      "serve",
      "sql",
      project,
      "--port",
      String(port),
      "--cell-format",
      "raw",
    ],
    {
      cwd: root,
      env: { ...process.env, XDG_STATE_HOME: stateHome },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  };

  try {
    const listening = await new Promise<number>((resolve, reject) => {
      let output = "";
      child.once("error", reject);
      child.once("exit", () =>
        reject(new Error("The SQL host stopped before listening.")),
      );
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const address = /http:\/\/127\.0\.0\.1:(\d+)\/api\/marimo\/v1/.exec(output);
        if (address?.[1] !== undefined) {
          resolve(Number(address[1]));
        }
      });
    });

    return { port: listening, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

it.each(["unchanged", "saved", "replaced"] as const)(
  "checks the bookmark for a %s SQL notebook after the host process restarts",
  async (revision) => {
    const { directory, scope } = await own();
    const project = NodePath.join(directory, "project");
    const stateHome = NodePath.join(directory, "state");
    await Promise.all([NodeFs.mkdir(project), NodeFs.mkdir(stateHome)]);
    const file = NodePath.join(project, "review.sql");
    await NodeFs.writeFile(
      file,
      DocumentFile.encode("# mori-sql notebook v1", {
        cells: [{ ...Fixture.cell("review", "select 42"), name: "review" }],
      }),
    );

    const gateway = await Effect.runPromise(
      Web.serve({
        port: 0,
        web,
        stateDir: NodePath.join(stateHome, "marimo"),
      }).pipe(Scope.provide(scope)),
    );
    const page = await browser.newPage();
    const streams = new Set<string>();
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/hosts\/[^/]+\/marimo\/notebooks\/[^/]+\/events$/.test(path)) {
        streams.add(path);
      }
    });
    let host = await startSqlHost(project, stateHome, 0);

    try {
      await page.goto(gateway.open);
      const row = page.getByRole("link", { name: /^review\.sql/ });
      const transient = await row.getAttribute("href", { timeout: 5000 });
      if (transient === null) {
        throw new Error("Expected the launcher to link to the discovered notebook");
      }
      expect(transient).toMatch(/^\/h\//);
      await page.goto(
        new URL(transient + "?panes=database,notebook&cell=review", gateway.origin)
          .href,
      );

      const database = page
        .getByRole("region", { name: "Database view" })
        .getByRole("searchbox", { name: "Search database" });
      const cell = page.getByRole("article", { name: /review/ });
      await cell.waitFor({ timeout: 5000 });
      await database.waitFor({ timeout: 5000 });
      const bookmark = new URL(page.url());
      expect(bookmark.pathname).toMatch(/^\/source\//);
      expect(
        await cell
          .getByRole("button", { name: "review", exact: true })
          .getAttribute("aria-pressed"),
      ).toBe("true");

      const editor = cell.getByRole("textbox", { name: "Code of review" });
      const save = async (code: string) => {
        await editor.fill(code);
        const [response] = await Promise.all([
          page.waitForResponse(responds("/save")),
          cell.getByRole("button", { name: "Save and run" }).click(),
        ]);
        return response;
      };
      const code = revision === "unchanged" ? "select 42" : "select 73";
      if (revision !== "unchanged") {
        const before = await NodeFs.stat(file, { bigint: true });
        expect((await save(code)).status()).toBe(200);
        expect((await NodeFs.stat(file, { bigint: true })).ino).not.toBe(before.ino);
        expect(
          DocumentFile.decode(
            "# mori-sql notebook v1",
            await NodeFs.readFile(file, "utf8"),
          ).cells[0]?.code,
        ).toBe(code);
      }

      if (revision === "replaced") {
        const replacement = file + ".tmp";
        const stored = await NodeFs.readFile(file, "utf8");
        await NodeFs.writeFile(replacement, stored);
        await NodeFs.rename(replacement, file);
        // The text is the one the host knows, so the save asks nothing. The bookmark
        // names the file it was made for, which this one is not.
        expect((await save("select 89")).status()).toBe(200);
        expect(await NodeFs.readFile(file, "utf8")).toBe(
          stored.replace("select 73", "select 89"),
        );
      }

      await host.stop();
      host = await startSqlHost(project, stateHome, host.port);
      // While the host restarts, the gateway can answer the pane's first catalog read
      // with 502. The pane reads it again instead of stopping at an error.
      let reads = 0;
      if (revision !== "replaced") {
        await page.route("**/mori.sql/notebooks/*/catalog", (route) =>
          reads++ === 0 ? route.fulfill(unreachable) : route.fallback(),
        );
      }
      await page.goto(bookmark.href);

      if (revision === "replaced") {
        await page.getByRole("heading", { name: "Document unavailable" }).waitFor();
        expect(streams.size).toBe(1);
        await page.getByRole("link", { name: "All hosts" }).click();
        await row.click();
        expect(await editor.inputValue()).toBe("select 89");
        expect(new URL(page.url()).pathname).toMatch(/^\/source\//);
        expect(new URL(page.url()).pathname).not.toBe(bookmark.pathname);
        expect((await save("select 97")).status()).toBe(200);
        await page.goto(bookmark.href);
        await page.getByRole("heading", { name: "Document unavailable" }).waitFor();
        return;
      }

      await cell.waitFor({ timeout: 5000 });
      await database.waitFor({ timeout: 5000 });
      expect(reads).toBeGreaterThan(1);
      expect(
        await cell
          .getByRole("button", { name: "review", exact: true })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(await editor.inputValue()).toBe(code);
      expect(
        await page
          .getByRole("region", { name: /^(Database|Notebook) view$/ })
          .evaluateAll((panes) => panes.map((pane) => pane.getAttribute("aria-label"))),
      ).toEqual(["Database view", "Notebook view"]);
      expect(new URL(page.url()).pathname).toBe(bookmark.pathname);
      expect(new URL(page.url()).searchParams.get("panes")).toBe("database,notebook");
      expect(new URL(page.url()).searchParams.get("cell")).toBe("review");
      const [before, after] = [...streams].map((path) => path.split("/"));
      expect(after?.[3]).not.toBe(before?.[3]);
      expect(after?.[6]).not.toBe(before?.[6]);

      if (revision === "saved") {
        expect((await save("select 89")).status()).toBe(200);
        await page.goto(bookmark.href);
        expect(await editor.inputValue()).toBe("select 89");
      }

      await page.goto(new URL(transient, gateway.origin).href);
      await page.getByRole("heading", { name: "Document unavailable" }).waitFor();
    } finally {
      await page.close();
      await host.stop();
    }
  },
  // Restarting the SQL host takes several seconds on a loaded two-core CI runner.
  90_000,
);

it("offers Retry once the database schema keeps failing to load", async () => {
  const site = await serve({ sql: true });
  const page = await browser.newPage();
  let reads = 0;
  try {
    await page.route("**/mori.sql/notebooks/*/catalog", (route) => {
      reads += 1;
      return route.fulfill(unreachable);
    });
    await page.goto(site.open);
    await page.getByRole("link", { name: /^duckdb-preview[.]csv/ }).click();
    const database = page.getByRole("region", { name: "Database view" });
    await database
      .getByText("Could not read the database schema.")
      .waitFor({ timeout: 10_000 });
    expect(reads).toBeGreaterThanOrEqual(4);

    await page.unroute("**/mori.sql/notebooks/*/catalog");
    await database.getByRole("button", { name: "Retry" }).click();
    await database
      .getByRole("searchbox", { name: "Search database" })
      .waitFor({ timeout: 5000 });
  } finally {
    await page.close();
  }
}, 20_000);

it("serves the icons', marks' and fonts' notices with the built app", async () => {
  const site = await serve({});
  const response = await fetch(new URL("/THIRD-PARTY-NOTICES.txt", site.open));
  expect(response.status).toBe(200);
  const notices = await response.text();
  for (const notice of [
    "Copyright (c) 2015 konpa",
    "redrawn from marimo's MarimoIcon",
    "Copyright 2026 Marimo. All rights reserved.",
    "Copyright (c) 2025 Material Extensions",
    "Apache License",
    "Copyright (c) 2026 Lucide Icons and Contributors",
    "Copyright 2016 The Inter Project Authors",
    "Copyright 2020 The JetBrains Mono Project Authors",
    "SIL OPEN FONT LICENSE",
  ]) {
    expect(notices).toContain(notice);
  }
});

it("launches, edits and runs a cell from the keyboard, and isolates HTML output", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage();
  const errors: Array<string> = [];
  const imageRequests: Array<string> = [];

  await page.route("**/output-image.png", (route) => {
    imageRequests.push(route.request().url());

    return route.fulfill({ status: 204 });
  });

  page.on("pageerror", (error) => errors.push(error.message));

  try {
    await page.goto(site.open);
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

it.skipIf(process.env.MARIMO_CHECKOUT === undefined)(
  "runs an edited stock Python cell on the first click and preserves a peer edit",
  async () => {
    const site = await serve({ python: true });
    const { stock } = site;
    if (stock === undefined) {
      throw new Error("Expected a stock Python host");
    }
    const page = await browser.newPage();
    const peer = await browser.newPage();
    let stream: NotebookSession | undefined;
    try {
      await page.goto(site.open);
      const [following] = await Promise.all([
        page.waitForRequest((request) =>
          /\/python\/marimo\/notebooks\/[^/]+\/events$/.test(
            new URL(request.url()).pathname,
          ),
        ),
        page.getByRole("link", { name: /^carbon_budget/ }).click(),
      ]);
      const path = new URL(following.url()).pathname;
      const segment = path.split("/").at(-2) ?? "";
      stream = new NotebookSession(
        new Client(stock.url, { token: stock.token }).notebook(
          decodeURIComponent(segment),
        ),
      );
      const ready = await stream.ready;
      expect(ready.runtime).toBeNull();
      const known = new Set(ready.cells.keys());
      const pane = page.getByRole("region", { name: "Notebook view" });
      await pane.getByRole("article").first().waitFor();
      const [savedCreation] = await Promise.all([
        page.waitForResponse(responds("/save")),
        pane.getByRole("button", { name: "Add a cell", exact: true }).click(),
      ]);
      expect(savedCreation.status()).toBe(200);
      // Both clients find the new cell by the id the host gave it.
      const created = [
        ...(
          await stream.waitFor((state) =>
            [...state.cells.keys()].some((id) => !known.has(id)),
          )
        ).cells.keys(),
      ].find((id) => !known.has(id));
      const cell = pane.locator(`article[data-cell="${created}"]`);
      const editor = cell.getByRole("textbox", { name: /^Code of / });
      const source = 'print("Hello, " + input("Name? "))';
      await editor.fill(source);
      // The operations this page sends to this notebook, by their path under it.
      const writes: Array<string> = [];
      const under = `/notebooks/${segment}/`;
      page.on("request", (request) => {
        const requested = new URL(request.url()).pathname;
        const at = requested.indexOf(under);
        if (request.method() !== "GET" && at >= 0) {
          writes.push(requested.slice(at + under.length));
        }
      });
      const [edit, run, save] = await Promise.all([
        page.waitForResponse(responds("/edits")),
        page.waitForResponse(responds("/runtime/runs")),
        page.waitForResponse(responds("/save")),
        cell.getByRole("button", { name: "Save and run" }).click(),
      ]);
      expect([edit.status(), run.status(), save.status()]).toEqual([200, 202, 200]);
      expect(writes).toEqual(["edits", "runtime", "runtime/runs", "save"]);
      const saved = await stream.waitFor(
        (state) =>
          state.document?.etag === state.document?.saved_etag &&
          [...state.cells.values()].some((cell) => cell.code === source),
      );
      const authored = [...saved.cells.values()].find((cell) => cell.code === source);
      expect(saved.runtime?.state.status).toBe("ready");
      expect(run.request().postDataJSON()).toEqual({
        cells: [{ id: authored?.id, etag: authored?.etag }],
      });
      expect(await save.request().headerValue("if-match")).toBe(
        `"${saved.document?.etag}"`,
      );

      const prompt = cell.getByRole("textbox", { name: "Name?", exact: true });
      await prompt.fill("Ada");
      await cell.getByRole("button", { name: "Send" }).click();
      await cell.getByText("Hello, Ada").waitFor();

      await peer.goto(site.open);
      await peer.getByRole("link", { name: /^carbon_budget/ }).click();
      const peerCell = peer
        .getByRole("region", { name: "Notebook view" })
        .locator(`article[data-cell="${created}"]`);
      // The cell is the document's last, and its editor mounts once someone is near it.
      await peerCell.scrollIntoViewIfNeeded();
      const peerEditor = peerCell.getByRole("textbox", { name: /^Code of / });
      await expect.poll(() => peerEditor.inputValue()).toBe(source);
      await editor.fill('print("Stale draft")');
      await peerEditor.fill('print("Peer edit")');
      const [peerRun, peerSave] = await Promise.all([
        peer.waitForResponse(responds("/runtime/runs")),
        peer.waitForResponse(responds("/save")),
        peerCell.getByRole("button", { name: "Save and run" }).click(),
      ]);
      expect([peerRun.status(), peerSave.status()]).toEqual([202, 200]);
      await peerCell.getByText("Peer edit", { exact: true }).waitFor();
      writes.length = 0;
      const [rejected] = await Promise.all([
        page.waitForResponse(responds("/edits")),
        cell.getByRole("button", { name: "Save and run" }).click(),
      ]);
      expect(rejected.status()).toBe(412);
      await cell.getByText("changed elsewhere", { exact: true }).waitFor();
      expect(await editor.inputValue()).toBe('print("Stale draft")');
      expect(await peerEditor.inputValue()).toBe('print("Peer edit")');
      expect(writes).toEqual(["edits"]);
    } finally {
      stream?.close();
      await peer.close();
      await page.close();
    }
  },
  60_000,
);

it("opens the game and its inputs together, runs its scene, and navigates directly to a view", async () => {
  const site = await serve({ lua: true, js: ["model.js"] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const streams: Array<string> = [];
  const runs: Array<number> = [];
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (/\/notebooks\/[^/]+\/events$/.test(path)) {
      streams.push(path);
    }
    if (path.endsWith("/runtime/runs")) {
      runs.push(response.status());
    }
  });
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^physics\.lua/ }).click();
    const game = page.getByRole("region", { name: "Notebook view" });
    const inputs = page.getByRole("region", { name: "Inputs view" });
    await page.getByRole("button", { name: /^Run document/ }).click();
    // The notebook mounts each output as its cell comes near the visible part.
    await game.getByRole("article", { name: /: scene$/ }).scrollIntoViewIfNeeded();
    const ball = game.getByRole("img", { name: "Bouncing balls at gravity 240" });
    await ball.waitFor();
    // The bar of views returns when the reader scrolls up.
    await page
      .locator(".pane-body")
      .first()
      .evaluate((pane) => pane.scrollBy(0, -60));
    // Inputs lies over the game, which stays in sight.
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("button", { name: "Inputs" })
      .click();
    await inputs.waitFor();
    expect(streams).toHaveLength(1);
    expect(runs).toEqual([202]);
    expect(await ball.getAttribute("aria-description")).toContain("radius 12 units");
    const radius = inputs.getByRole("spinbutton", { name: "radius" });
    await radius.focus();
    await radius.press("ArrowUp");
    await expect
      .poll(() => ball.getAttribute("aria-description"))
      .toContain("radius 13 units");

    await page.getByRole("link", { name: "All hosts" }).click();
    await page
      .getByRole("button", { name: "Document actions for physics.lua" })
      // The document is among the ones opened last, and in its host's list.
      .first()
      .focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Inputs" }).click();
    await inputs.waitFor();
    expect(new URL(page.url()).searchParams.get("panes")).toBe("inputs");
    expect(await game.count()).toBe(0);

    await page.getByRole("link", { name: "All hosts" }).click();
    await page.getByRole("button", { name: "Document actions for model.js" }).click();
    await page.getByRole("menuitem", { name: "Graph" }).waitFor();
    await page.getByRole("menuitem", { name: "Inputs" }).click();
    await inputs.getByRole("spinbutton", { name: "rate" }).waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

it("mounts a long notebook's editors and output frames as they come near", async () => {
  const site = await serve({ js: ["long.js"] });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^long\.js/ }).click();

    const notebookPane = page.getByRole("region", { name: "Notebook view" });

    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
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
  const site = await serve({ js: ["conflict.js"] });
  const page = await browser.newPage();
  const path = NodePath.join(site.directory, "notebooks", "conflict.js");
  try {
    await page.goto(site.open);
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

it("filters the notebook catalog while keeping a direct link to each match", async () => {
  const site = await serve({ js: ["model.js", "slider-conflict.js"] });
  const page = await browser.newPage();
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^model\.js/ }).waitFor();
    const filter = page.getByRole("searchbox", { name: "Filter documents or hosts" });
    await filter.fill("SLIDER-CONFLICT");
    const match = page.getByRole("link", { name: /^slider-conflict\.js/ });
    await match.waitFor();
    expect(await page.getByRole("link", { name: /^model\.js/ }).count()).toBe(0);
    await filter.fill("not-a-served-notebook");
    await page.getByText("No documents match your filter.").waitFor();
    await filter.fill("");
    await match.click();
    await expect.poll(() => page.title()).toBe("slider-conflict.js · mori");
  } finally {
    await page.close();
  }
}, 30_000);

it.each([390, 1440])(
  "keeps every host's header and actions apart at %i px",
  async (width) => {
    const sites = [
      await serve({
        images: true,
        lua: true,
        js: ["model.js"],
        python: true,
        compose: true,
      }),
      await serve({ sql: true }),
    ];
    for (const link of sites.map((site) => site.open)) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });

      try {
        await page.goto(link);
        // A phone lists its hosts in sections, a wider window in cards.
        const hosts = page.locator(".host-card, .host-section");
        await hosts.first().waitFor();
        await expect.poll(() => page.getByText("Reading the catalog…").count()).toBe(0);
        const collisions = await hosts.evaluateAll((cards) =>
          cards.flatMap((card) => {
            const title = card.querySelector("h2")?.textContent ?? "";
            const bounds = card.getBoundingClientRect();
            const parts = [
              ...card.querySelectorAll(
                ".host-mark, .host-card-name, .host-card-meta, .host-card-head > .md-tag, .host-card-description, .host-card-actions .md-button",
              ),
            ].flatMap((part) => {
              const box = part.getBoundingClientRect();
              const name = part.className + " " + (part.textContent ?? "").trim();

              return box.width > 0 && box.height > 0 ? [{ name, box }] : [];
            });
            const outside = parts.flatMap(({ name, box }) =>
              box.left < bounds.left ||
              box.right > bounds.right ||
              box.top < bounds.top ||
              box.bottom > bounds.bottom
                ? [`${title}: ${name} leaves the card`]
                : [],
            );
            const overlapping = parts.flatMap((a, index) =>
              parts
                .slice(index + 1)
                .flatMap((b) =>
                  a.box.left < b.box.right - 0.5 &&
                  b.box.left < a.box.right - 0.5 &&
                  a.box.top < b.box.bottom - 0.5 &&
                  b.box.top < a.box.bottom - 0.5
                    ? [`${title}: ${a.name} overlaps ${b.name}`]
                    : [],
                ),
            );

            return [...outside, ...overlapping];
          }),
        );

        expect(collisions).toEqual([]);
        expect(
          await page.locator(".host-card-actions .md-button").count(),
        ).toBeGreaterThan(0);
      } finally {
        await page.close();
      }
    }
  },
  60_000,
);

it("accepts a launch link in an already-open tab", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage();

  try {
    const origin = new URL(site.open).origin;
    await page.goto(origin);
    await page
      .getByRole("heading", { name: "Open mori from its launch link" })
      .waitFor();
    await page.goto(site.open);
    await page.getByRole("link", { name: /^model\.js/ }).waitFor();
    expect(page.url()).toBe(origin + "/");
  } finally {
    await page.close();
  }
}, 120_000);

it("retries a launch exchange after the address bar has been cleared", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage();

  try {
    await page.route("**/api/session", (route) => route.abort());
    await page.goto(site.open);
    await page.getByRole("heading", { name: "The gateway is not answering" }).waitFor();
    expect(new URL(page.url()).hash).toBe("");
    await page.unroute("**/api/session");
    // Nobody has to ask for the next try.
    await page.getByRole("link", { name: /^model\.js/ }).waitFor();
  } finally {
    await page.close();
  }
}, 120_000);

it("opens a document whose first check of the session got lost", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    const link = page.getByRole("link", { name: /^model\.js/ });
    const address = new URL((await link.getAttribute("href")) ?? "", site.open);
    let lost = 0;
    await page.route(
      "**/api/session",
      (route) => {
        lost += 1;
        return route.abort("connectionreset");
      },
      { times: 1 },
    );
    await page.goto(address.toString());
    await page.getByRole("button", { name: /^Run (document|stale)/ }).waitFor();
    expect(lost).toBe(1);
  } finally {
    await page.close();
  }
}, 60_000);

/** Waits until `target` has stayed in one place for a few frames. */
async function settled(target: Playwright.Locator) {
  let last = "";
  await expect
    .poll(
      async () => {
        const box = JSON.stringify(await target.boundingBox());
        const same = box === last;
        last = box;
        return same;
      },
      // Nodes glide to their places for up to a few seconds after their outputs arrive.
      { interval: 300, timeout: 10_000 },
    )
    .toBe(true);
}

/**
 * Opens `file` with `panes` and waits until every node shows its output, after running
 * the notebook unless another page of the case already has.
 */
async function openCanvas(
  page: Playwright.Page,
  site: Site,
  panes: string,
  { file = "canvas.js", run = true } = {},
) {
  await page.goto(site.open);
  const link = page.getByRole("link", {
    name: new RegExp(`^${file.replace(".", String.raw`\.`)}`),
  });
  const path = await link.getAttribute("href");
  if (path === null) {
    throw new Error("Expected a workspace link");
  }
  const workspace = new URL(path, site.open);
  workspace.searchParams.set("panes", panes);
  await page.goto(workspace.toString());
  const canvas = page.getByRole("region", { name: "Canvas view" });
  if (run) {
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
  }
  await expect
    .poll(
      () =>
        canvas
          .getByRole("article", { name: /^doubled,/ })
          .locator(".media-text")
          .textContent(),
      { timeout: 30_000 },
    )
    .toMatch(/^\d+$/);
  // Wait for the run to bring every node up to date.
  await expect
    .poll(
      () =>
        canvas
          .locator(
            '.canvas-node:is([data-status="outdated"], [data-status="queued"], [data-status="running"])',
          )
          .count(),
      { timeout: 30_000 },
    )
    .toBe(0);
  // Outputs that just arrived resize their nodes, which glide to their places.
  await settled(canvas.getByRole("article", { name: /^page,/ }));
  return canvas;
}

/** Patches a notebook's canvas through the agent toolkit, as `mori mcp` would. */
const configureAsAgent = (site: Site, notebook: string, canvas: Schema.Json) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const toolkit = yield* AgentTools.toolkit;
      const results = yield* toolkit.handle("notebook_edit", {
        host: "direct",
        notebook,
        edit: { kind: "canvas", patch: canvas },
      });
      return yield* Stream.runLast(results);
    }).pipe(
      Effect.provide(
        AgentHandlers.layer.pipe(
          Layer.provideMerge(AgentReads.memory),
          Layer.provideMerge(
            AgentLocal.layer({
              url: site.javascript?.api ?? "",
              token: site.javascript?.token ?? "",
              name: "canvas-agent",
            }),
          ),
        ),
      ),
      Effect.scoped,
    ),
  );

it("shows each cell's live output on the canvas and lays it out down or across", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas");
    const node = (name: string) =>
      canvas.getByRole("article", { name: new RegExp(`^${name},`) });

    await expect
      .poll(
        () =>
          node("page")
            .frameLocator("iframe.media-html")
            .getByText("Canvas frame at 2")
            .count(),
        {
          timeout: 30_000,
        },
      )
      .toBe(1);
    await node("scores").locator(".relation-table").waitFor();

    const box = async (name: string) => {
      const found = await node(name).boundingBox();
      if (found === null) {
        throw new Error(`${name} is not on the canvas`);
      }
      return found;
    };
    // Down: the cells that read rate sit below it.
    expect(
      await canvas.getByRole("radio", { name: "Down" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect((await box("rate")).y + (await box("rate")).height).toBeLessThan(
      (await box("doubled")).y,
    );

    await canvas.getByRole("radio", { name: "Across" }).click();
    await expect
      .poll(
        async () =>
          (await box("rate")).x + (await box("rate")).width < (await box("doubled")).x,
      )
      .toBe(true);
    expect(
      await canvas.getByRole("radio", { name: "Across" }).getAttribute("aria-checked"),
    ).toBe("true");

    await canvas.getByRole("radio", { name: "Down" }).click();
    await expect
      .poll(
        async () =>
          (await box("rate")).y + (await box("rate")).height < (await box("doubled")).y,
      )
      .toBe(true);
  } finally {
    await page.close();
  }
}, 120_000);

it("keeps a node dropped in the free arrangement where it was after a reload", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas");
    const doubled = canvas.getByRole("article", { name: /^doubled,/ });

    await canvas.getByRole("radio", { name: "Free" }).click();
    await settled(doubled);
    const start = await doubled.locator("header").boundingBox();
    if (start === null) {
      throw new Error("doubled is not on the canvas");
    }
    await page.mouse.move(start.x + 20, start.y + start.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(
        start.x + 20 + step * 15,
        start.y + start.height / 2 + step * 10,
      );
    }
    await page.mouse.up();
    const dropped = await doubled.boundingBox();
    expect(dropped?.x).toBeGreaterThan(start.x + 60);

    // The camera is kept once it rests, half a second after it last moved.
    await page.waitForTimeout(800);
    await page.reload();
    await expect
      .poll(
        () => canvas.getByRole("radio", { name: "Free" }).getAttribute("aria-checked"),
        {
          timeout: 30_000,
        },
      )
      .toBe("true");
    await expect
      .poll(async () => {
        const again = await doubled.boundingBox();
        return again !== null && dropped !== null
          ? Math.round(Math.abs(again.x - dropped.x) + Math.abs(again.y - dropped.y))
          : undefined;
      })
      .toBeLessThan(2);
  } finally {
    await page.close();
  }
}, 120_000);

it("shows a person's drag and an agent's frame in every browser on the notebook", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const first = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const second = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(first, site, "canvas");
    const other = await openCanvas(second, site, "canvas", { run: false });
    const doubled = canvas.getByRole("article", { name: /^doubled,/ });

    // A person drags a node in the first browser, which switches the canvas to Free.
    const start = await doubled.locator("header").boundingBox();
    if (start === null) {
      throw new Error("doubled is not on the canvas");
    }
    await first.mouse.move(start.x + 20, start.y + start.height / 2);
    await first.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await first.mouse.move(
        start.x + 20 + step * 15,
        start.y + start.height / 2 + step * 10,
      );
    }
    await first.mouse.up();

    // An agent adds a frame through the same notebook, as `mori mcp` would.
    const configured = await configureAsAgent(site, "canvas.js", {
      frames: [{ id: "pair", title: "The pair", layout: { row: ["rate", "doubled"] } }],
    });
    expect(configured._tag === "Some" && !configured.value.isFailure).toBe(true);

    for (const view of [canvas, other]) {
      await view
        .getByRole("region", { name: "Frame: The pair" })
        .waitFor({ timeout: 30_000 });
      await expect
        .poll(
          () => view.getByRole("radio", { name: "Free" }).getAttribute("aria-checked"),
          {
            timeout: 30_000,
          },
        )
        .toBe("true");
    }
    const Stored = Schema.Struct({
      arrangement: Schema.String,
      positions: Schema.Record(Schema.String, Schema.Struct({ x: Schema.Number })),
      frames: Schema.Array(Schema.Struct({ id: Schema.String })),
    });
    const canvasOf = Schema.decodeUnknownSync(Schema.Struct({ canvas: Stored }));
    const read = canvasOf(
      configured._tag === "Some" ? configured.value.encodedResult : null,
    ).canvas;
    expect(read.frames.map((frame) => frame.id)).toEqual(["pair"]);
    await second.screenshot({
      path: NodePath.join(
        process.env.MORI_CHECKS ?? NodeOs.tmpdir(),
        "canvas-two-browsers-and-agent.png",
      ),
    });
  } finally {
    await first.close();
    await second.close();
  }
}, 120_000);

it("draws an agent's frame to the right of the cells in every arrangement", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas");
    const frame = canvas.getByRole("region", { name: "Frame: The pair" });
    /** How far the frame's left edge sits past every cell's right edge on screen. */
    const clearance = async () => {
      const cells = await Promise.all(
        (await canvas.getByRole("article").all()).map((node) => node.boundingBox()),
      );
      const shown = await frame.boundingBox();
      const right = Math.max(...cells.map((box) => (box?.x ?? 0) + (box?.width ?? 0)));
      return (shown?.x ?? -Infinity) - right;
    };

    const placed = await configureAsAgent(site, "canvas.js", {
      arrangement: "down",
      positions: { "frame:pair": { right_of: "cells" } },
      frames: [{ id: "pair", title: "The pair", layout: { row: ["rate", "doubled"] } }],
    });
    expect(placed._tag === "Some" && !placed.value.isFailure).toBe(true);
    await frame.waitFor({ timeout: 30_000 });
    await expect.poll(clearance, { timeout: 30_000 }).toBeGreaterThan(0);

    // The place follows the cells when the arrangement moves them.
    await configureAsAgent(site, "canvas.js", { arrangement: "across" });
    await expect
      .poll(() =>
        page.getByRole("radio", { name: "Across" }).getAttribute("aria-checked"),
      )
      .toBe("true");
    await settled(canvas.getByRole("article", { name: /^page,/ }));
    await expect.poll(clearance, { timeout: 30_000 }).toBeGreaterThan(0);

    // A person's drag switches the canvas to Free, and the frame keeps its place.
    const doubled = canvas.getByRole("article", { name: /^doubled,/ });
    // The drag starts where the node rests, after it glides to its place across.
    await settled(doubled);
    const start = await doubled.locator("header").boundingBox();
    if (start === null) {
      throw new Error("doubled is not on the canvas");
    }
    await page.mouse.move(start.x + 20, start.y + start.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(start.x + 20 + step * 20, start.y + start.height / 2);
    }
    await page.mouse.up();
    await expect
      .poll(() =>
        page.getByRole("radio", { name: "Free" }).getAttribute("aria-checked"),
      )
      .toBe("true");
    await expect.poll(clearance, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.screenshot({
      path: NodePath.join(
        process.env.MORI_CHECKS ?? NodeOs.tmpdir(),
        "canvas-agent-frame-beside-cells.png",
      ),
    });
  } finally {
    await page.close();
  }
}, 120_000);

it("puts dragged nodes back and keeps the arrangement when the browser cancels the drag", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas");
    const doubled = canvas.getByRole("article", { name: /^doubled,/ });
    const start = await doubled.locator("header").boundingBox();
    if (start === null) {
      throw new Error("doubled is not on the canvas");
    }
    await page.mouse.move(start.x + 20, start.y + start.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 8; step++) {
      await page.mouse.move(
        start.x + 20 + step * 15,
        start.y + start.height / 2 + step * 10,
      );
    }
    // The browser takes the pointer over, as it does for a system gesture.
    await canvas.locator("[data-canvas-viewport]").evaluate((viewport) => {
      viewport.dispatchEvent(
        new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }),
      );
    });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const again = await doubled.locator("header").boundingBox();
        return again === null
          ? undefined
          : Math.round(Math.abs(again.x - start.x) + Math.abs(again.y - start.y));
      })
      .toBeLessThan(2);
    expect(
      await canvas.getByRole("radio", { name: "Down" }).getAttribute("aria-checked"),
    ).toBe("true");
  } finally {
    await page.close();
  }
}, 120_000);

it("frames the unnamed cell it was given, not the first cell of its name", async () => {
  const site = await serve({ js: ["unnamed.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas", { file: "unnamed.js" });
    const second = canvas.getByRole("article").filter({ hasText: "second unnamed" });
    await expect.poll(() => second.count(), { timeout: 30_000 }).toBe(1);

    await second.locator("header").click({ modifiers: ["Shift"] });
    await canvas.getByRole("button", { name: "Frame 1 selected cells" }).click();
    const frame = canvas.getByRole("region", { name: "Frame: Frame 1" });

    await expect
      .poll(() => frame.getByText("second unnamed").count(), { timeout: 30_000 })
      .toBeGreaterThan(0);
    expect(await frame.getByText("first unnamed").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 120_000);

it("stores every canvas change of someone who leaves the document at once", async () => {
  const site = await serve({ js: ["canvas-left.js"] });
  const page = await browser.newPage();
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^canvas-left\.js/ }).click();
    await page.getByRole("region", { name: "Notebook view" }).waitFor();
    const address = new URL(page.url());
    address.searchParams.set("panes", "canvas");
    await page.goto(address.href);
    const option = (name: string) => page.getByRole("radio", { name });
    await option("Across").waitFor();
    await page.route(/\/app-config$/, async (route) => {
      await page.waitForTimeout(300);
      await route.continue();
    });
    await option("Across").click();
    await option("Document").click();
    await page.getByRole("link", { name: "All hosts" }).click();
    await page.getByRole("link", { name: /^canvas-left\.js/ }).waitFor();
    await page.waitForTimeout(1500);

    // A page of its own has only what the host stored.
    const other = await browser.newPage();
    await other.goto(site.open);
    await other.getByRole("link", { name: /^canvas-left\.js/ }).waitFor();
    await other.goto(address.href);
    await expect
      .poll(() =>
        other.getByRole("radio", { name: "Document" }).getAttribute("aria-checked"),
      )
      .toBe("true");
    await other.close();

    // Coming back, the canvas takes the next change too.
    await page.goBack();
    const stored = page.waitForResponse(/\/app-config$/);
    await option("Down").click();
    expect((await stored).status()).toBe(200);
    await page.reload();
    await expect.poll(() => option("Down").getAttribute("aria-checked")).toBe("true");
    expect(await page.locator(".canvas-toolbar-note").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("stores every canvas change of someone who reloads the page at once", async () => {
  const site = await serve({ js: ["canvas-left.js"] });
  const page = await browser.newPage();
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^canvas-left\.js/ }).click();
    await page.getByRole("region", { name: "Notebook view" }).waitFor();
    const address = new URL(page.url());
    address.searchParams.set("panes", "canvas");
    await page.goto(address.href);
    const option = (name: string) => page.getByRole("radio", { name });
    const stored = async (name: string) => {
      // Another browser has only what the host stored.
      const other = await browser.newPage();
      await other.goto(site.open);
      await other.getByRole("link", { name: /^canvas-left\.js/ }).waitFor();
      await other.goto(address.href);
      await expect
        .poll(() => other.getByRole("radio", { name }).getAttribute("aria-checked"))
        .toBe("true");
      await other.close();
    };
    await option("Across").waitFor();

    // The second change waits for the first one's answer.
    await option("Across").click();
    await option("Document").click();
    await page.reload();
    await expect
      .poll(() => option("Document").getAttribute("aria-checked"))
      .toBe("true");
    await stored("Document");

    // The host gets the change only from the page that loaded again.
    const sent = page.waitForRequest(/\/app-config$/);
    await page.route(/\/app-config$/, () => {}, { times: 1 });
    await option("Down").click();
    await sent;
    await page.reload();
    await expect.poll(() => option("Down").getAttribute("aria-checked")).toBe("true");
    await stored("Down");
  } finally {
    await page.close();
  }
}, 60_000);

it("shares the selection between Canvas and Notebook and opens a cell from the canvas", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  try {
    const canvas = await openCanvas(page, site, "canvas,notebook");
    const notebook = page.getByRole("region", { name: "Notebook view" });
    const node = (name: string) =>
      canvas.getByRole("article", { name: new RegExp(`^${name},`) });

    await node("rate").click();
    await expect
      .poll(() =>
        notebook
          .getByRole("button", { name: "rate", exact: true })
          .getAttribute("aria-pressed"),
      )
      .toBe("true");
    expect(new URL(page.url()).searchParams.get("cell")).toBe("rate");

    const doubledLabel = notebook.getByRole("button", { name: "doubled", exact: true });
    await doubledLabel.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => node("doubled").getAttribute("aria-current")).toBe("true");
    expect(await node("rate").getAttribute("aria-current")).toBeNull();

    // Escape clears the selection, and Enter opens the selected cell in the notebook.
    await node("doubled").focus();
    await page.keyboard.press("Escape");
    await expect.poll(() => new URL(page.url()).searchParams.get("cell")).toBeNull();

    await page.getByRole("button", { name: "Close this pane" }).last().click();
    await notebook.waitFor({ state: "detached" });
    await node("page").click();
    await page.keyboard.press("Enter");
    await notebook.waitFor();
    const url = new URL(page.url());
    expect(url.searchParams.get("panes")).toBe("canvas,notebook");
    expect(url.searchParams.get("cell")).toBe("page");
  } finally {
    await page.close();
  }
}, 120_000);

it("composes chosen outputs into a frame that follows the notebook", async () => {
  const site = await serve({ js: ["canvas.js"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const answer = Promise.withResolvers<void>();

  try {
    const canvas = await openCanvas(page, site, "canvas,notebook");
    const node = (name: string) =>
      canvas.getByRole("article", { name: new RegExp(`^${name},`) });

    await node("doubled").click({ modifiers: ["Shift"] });
    await node("page").click({ modifiers: ["Shift"] });
    await canvas.getByRole("button", { name: "Frame 2 selected cells" }).click();
    const frame = canvas.getByRole("region", { name: "Frame: Frame 1" });
    const tile = (name: string) =>
      frame.getByRole("group", { name: new RegExp(`^${name},`) });
    await expect
      .poll(() => tile("doubled").locator(".media-text").textContent(), {
        timeout: 30_000,
      })
      .toBe("4");
    await expect
      .poll(() =>
        tile("page")
          .frameLocator("iframe.media-html")
          .getByText("Canvas frame at 2")
          .count(),
      )
      .toBe(1);

    // The spec rewrites the frame: a column of the table above the value.
    await canvas.getByRole("button", { name: "Spec" }).click();
    await canvas.getByRole("textbox", { name: "Canvas spec" }).fill(
      JSON.stringify({
        frames: [{ title: "Scores", layout: { column: ["scores", "doubled"] } }],
      }),
    );
    await canvas.getByRole("button", { name: "Apply" }).click();
    const scores = canvas.getByRole("region", { name: "Frame: Scores" });
    await scores.locator(".relation-table").waitFor();
    expect(await canvas.getByRole("region", { name: "Frame: Frame 1" }).count()).toBe(
      0,
    );

    await canvas
      .getByRole("textbox", { name: "Canvas spec" })
      .fill('{ "frames": [{ "title": "Broken" }] }');
    await canvas.getByRole("button", { name: "Apply" }).click();
    await canvas.getByRole("alert").waitFor();
    await canvas.getByRole("button", { name: "Close the spec editor" }).click();

    // A rerun reaches the frame's tile through the event stream. The host's answer to
    // the run is held until the tile shows the new value, as on a loaded machine where
    // the output arrives first.
    const answered = Promise.withResolvers<void>();
    await page.route(
      "**/runtime/runs",
      async (route) => {
        const response = await route.fetch();
        await answer.promise;
        await route.fulfill({ response });
        answered.resolve();
      },
      { times: 1 },
    );
    const code = page
      .getByRole("region", { name: "Notebook view" })
      .getByRole("textbox", { name: "Code of rate" });
    await code.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("const rate = 3;");
    await page.keyboard.press("Shift+Enter");
    const doubled = scores
      .getByRole("group", { name: /^doubled,/ })
      .locator(".media-text");
    await expect.poll(() => doubled.textContent(), { timeout: 30_000 }).toBe("6");
    answer.resolve();
    await answered.promise;
    // The editor is read only until the host answers the run.
    await expect.poll(() => code.isEditable(), { timeout: 30_000 }).toBe(true);
    expect(await doubled.textContent()).toBe("6");
  } finally {
    answer.resolve();
    await page.close();
  }
}, 120_000);

it("selects the cell that bound a variable with the keyboard", async () => {
  const site = await serve({ js: ["variables.js"] });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    const notebook = page.getByRole("link", { name: /^variables\.js/ });
    const path = await notebook.getAttribute("href");

    if (path === null) {
      throw new Error("Expected a workspace link");
    }

    const workspace = new URL(path, site.open);
    workspace.searchParams.set("panes", "variables,graph");
    await page.goto(workspace.toString());
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();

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

it("offers every view but Database without a catalog, names an unregistered pane, and keeps Graph's legend clear on a phone", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 844 } });

  try {
    await page.goto(site.open);
    const path = await page
      .getByRole("link", { name: /^model\.js/ })
      .getAttribute("href");
    if (path === null) {
      throw new Error("Expected a workspace link");
    }
    const workspace = new URL(path, site.open);
    workspace.searchParams.set("panes", "graph,flow");
    workspace.searchParams.set("cell", "rate");
    await page.goto(workspace.toString());

    await page.getByText('No view is registered as "flow".').waitFor();
    const graph = page.getByRole("region", { name: "Graph view" });
    await expect
      .poll(() =>
        graph.getByRole("button", { name: /^rate,/ }).getAttribute("aria-pressed"),
      )
      .toBe("true");
    expect(await graph.getByRole("region", { name: "Selected cell" }).count()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await graph.boundingBox())?.width).toBe(390);
    await graph.getByRole("button", { name: "Legend" }).click();
    const legend = await graph.getByRole("list", { name: "Legend" }).boundingBox();
    const drawing = await graph.locator(".graph-scroll").boundingBox();
    if (legend === null || drawing === null) {
      throw new Error("Expected the legend and the drawing on screen");
    }
    expect(legend.y + legend.height).toBeLessThanOrEqual(drawing.y);

    await page.setViewportSize({ width: 1100, height: 844 });
    await graph.getByRole("combobox", { name: "View: Graph" }).click();
    const offered = (title: string) =>
      page.getByRole("option", { name: new RegExp(`^${title}\\b`) }).count();
    for (const title of [
      "Notebook",
      "Inputs",
      "Results",
      "Canvas",
      "Graph",
      "Runs",
      "Variables",
    ]) {
      expect(await offered(title), title).toBe(1);
    }
    for (const title of ["Flow", "Lineage", "Freshness"]) {
      expect(await offered(title), title).toBe(0);
    }
  } finally {
    await page.close();
  }
}, 60_000);

it("runs one cell that needs a run from Runs and cancels a run in progress", async () => {
  const site = await serve({ js: ["runs.js"] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  try {
    await page.goto(site.open);
    const path = await page
      .getByRole("link", { name: /^runs\.js/ })
      .getAttribute("href");
    if (path === null) {
      throw new Error("Expected a workspace link");
    }
    const workspace = new URL(path, site.open);
    workspace.searchParams.set("panes", "runs");
    await page.goto(workspace.toString());
    const runs = page.getByRole("region", { name: "Runs view" });
    const stale = runs.getByRole("region", { name: "Needs a run" });
    const never = stale.locator('[data-reason="unexecuted"]');
    await expect
      .poll(() => never.getByRole("button", { name: /^Run / }).count())
      .toBe(3);

    // The host starts a runtime, then runs doubled with rate, which it reads.
    await never.getByRole("button", { name: "Run rate", exact: true }).click();
    await expect
      .poll(() => never.getByRole("button", { name: /^Run / }).allTextContents(), {
        timeout: 30_000,
      })
      .toHaveLength(1);
    expect(await never.getByRole("button", { name: "Run wait" }).count()).toBe(1);
    const history = runs.getByRole("region", { name: "Recent runs" });
    await history.getByRole("article").filter({ hasText: "rate" }).first().waitFor();
    // No row moves when a count changes, since the counts sit in fixed columns.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

    await never.getByRole("button", { name: "Run wait", exact: true }).click();
    const running = history.getByRole("article").filter({ hasText: "wait" }).first();
    await running.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => running.getAttribute("data-status")).toBe("completed");
    await running.locator("header").getByText("cancelled", { exact: true }).waitFor();

    // In the notebook the cell's header and the line beside it say so too, and the line
    // does under the pointer as well.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.mouse.move(0, 0);
    workspace.searchParams.set("panes", "notebook");
    await page.goto(workspace.toString());
    const cell = page.locator('article[data-status="cancelled"]');
    await cell.waitFor();
    const line = () =>
      cell
        .locator(".nb-state")
        .evaluate((node) => getComputedStyle(node).backgroundColor);
    await expect.poll(line).toBe(rgb(lightPalette.toneUnexecuted));
    const header = cell.locator(".nb-caption");
    expect(await header.getByText("cancelled", { exact: true }).count()).toBe(1);
    await expect
      .poll(() => header.evaluate((node) => getComputedStyle(node).opacity))
      .toBe("1");
    await cell.hover();
    // The color would change over the length of its transition.
    await page.waitForTimeout(400);
    expect(await line()).toBe(rgb(lightPalette.toneUnexecuted));
  } finally {
    await page.close();
  }
}, 60_000);

it.skipIf(process.env.MARIMO_CHECKOUT === undefined)(
  "names the engine that bound each variable and the transfer the selected cell read",
  async () => {
    const site = await serve({ compose: true });
    const page = await browser.newPage();

    try {
      await page.goto(site.open);
      const path = await page
        .getByRole("link", { name: /^engines\.mori/ })
        .getAttribute("href");

      if (path === null) {
        throw new Error("Expected a workspace link");
      }

      const workspace = new URL(path, site.open);
      workspace.searchParams.set("panes", "variables");
      await page.goto(workspace.toString());
      await page.getByRole("button", { name: /^Run (document|stale)/ }).click();

      const variables = page.getByRole("region", { name: "Variables view" });
      const origin = (name: string) =>
        variables
          .getByRole("row")
          .filter({ has: page.getByRole("cell", { name, exact: false }) })
          .getByRole("img");
      // The first run starts the DuckDB and JavaScript engines, which takes several
      // seconds on a CI runner. Each label appears once its engine binds the variable.
      await expect
        .poll(() => origin("width").getAttribute("alt"), { timeout: 60_000 })
        .toBe("DuckDB");
      await expect
        .poll(() => origin("area").getAttribute("alt"), { timeout: 30_000 })
        .toBe("JavaScript");

      // Selecting the cell shows the bytes JavaScript received from DuckDB for it.
      await variables.getByRole("button", { name: "area", exact: true }).click();
      const selected = variables.getByRole("region", { name: "Selected cell" });
      await selected.getByText(/^Transfer · \d+ B JSON, loaded in /).waitFor();
      await selected.getByRole("button", { name: "width", exact: true }).click();
      await expect
        .poll(() => new URL(page.url()).searchParams.get("cell"))
        .toBe("width");
    } finally {
      await page.close();
    }
  },
  90_000,
);

it.skipIf(process.env.MARIMO_CHECKOUT === undefined)(
  "spreads a composite notebook's engine logos in its launcher row on hover",
  async () => {
    const site = await serve({ compose: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    try {
      await page.goto(site.open);
      const row = page.getByRole("link", { name: /^checkout\.mori/ });
      const engines = ["DuckDB", "Python", "Lua", "JavaScript"];
      // A logo is in view when the topmost element at its center is the logo itself.
      const uncovered = (name: string) =>
        row.getByRole("img", { name, exact: true }).evaluate((logo) => {
          const box = logo.getBoundingClientRect();
          return (
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) ===
            logo
          );
        });

      await row.waitFor();
      expect(await uncovered("Lua")).toBe(false);
      expect(await uncovered("JavaScript")).toBe(false);
      // The toast region sits in the top layer from the start.
      const popovers = page.locator(":popover-open");
      const resting = await popovers.count();

      await row.getByRole("img", { name: "DuckDB", exact: true }).hover();
      for (const name of engines) {
        await expect.poll(() => uncovered(name)).toBe(true);
      }
      expect(await page.getByRole("dialog").count()).toBe(0);
      expect(await page.getByRole("tooltip").count()).toBe(0);
      expect(await popovers.count()).toBe(resting);
    } finally {
      await page.close();
    }
  },
  60_000,
);

async function openAddHost(page: Playwright.Page) {
  await page.getByRole("button", { name: "Add host" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a host" });
  await dialog
    .and(page.locator(".md-dialog[data-open]:not([data-starting-style])"))
    .waitFor();
  return dialog;
}

it("keeps focus in the host field selected while the dialog opens", async () => {
  const site = await serve({ js: ["model.js"] });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const field = document.querySelector<HTMLInputElement>(
          '[data-dialog-portal]:popover-open input[name="name"]',
        );
        if (field) {
          observer.disconnect();
          // A person's focus arrives in a task of its own. The dialog takes a focus
          // move in the microtask that shows its popover for the browser's own.
          setTimeout(() => field.focus(), 0);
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
  const site = await serve({ js: ["model.js"], manual: true });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    const dialog = await openAddHost(page);
    const url = dialog.getByLabel("API URL");
    expect(await url.evaluate((field) => field === document.activeElement)).toBe(true);
    const upstream = site.upstream;
    if (upstream === undefined) {
      throw new Error("Expected a host outside the gateway");
    }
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
  const site = await serve({ js: ["large-output.js"] });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^large-output\.js/ }).click();
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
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
  const site = await serve({});
  const { origin } = site;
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
  "answers a Python cell's input() in a composite notebook",
  async () => {
    const site = await serve({ compose: true });
    const page = await browser.newPage();
    try {
      await page.goto(site.open);
      await page.getByRole("link", { name: /prompt\.mori/ }).click();

      const greeting = page
        .getByRole("region", { name: "Notebook view" })
        .getByRole("article", { name: /^Cell [0-9]+: greeting$/ });
      await greeting.getByRole("button", { name: "Run cell" }).click();
      const answer = greeting.getByRole("textbox", { name: "Who is this plan for?" });
      await answer.fill("Ada");
      // The tooltip of the button under the pointer lies over Send.
      await greeting.getByRole("button", { name: "Cancel run" }).hover();
      await page.getByText("Cancel run", { exact: true }).waitFor();
      await greeting.getByRole("button", { name: "Send", exact: true }).click();
      await greeting.getByText("Welcome, Ada", { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  },
  120_000,
);

it.skipIf(!process.env.MARIMO_CHECKOUT)(
  "redraws the fireflies scene in Lua when a JavaScript or a Lua live value changes",
  async () => {
    const site = await serve({ compose: true });
    const page = await browser.newPage();
    const errors: Array<string> = [];
    try {
      page.on("pageerror", (error) => errors.push(error.message));
      const { notebook, bindings } = await openInputs(page, site, /^fireflies\.mori/);
      await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
      await notebook
        .getByRole("article", { name: /: scene$/ })
        .scrollIntoViewIfNeeded();
      await notebook
        .getByRole("img", { name: "Fireflies at coupling 1.6, from second 2" })
        .waitFor({ timeout: 60_000 });

      const coupling = bindings.getByRole("spinbutton", { name: "coupling" });
      await coupling.press("Enter");
      await coupling.fill("0.5");
      await coupling.press("Enter");
      await notebook
        .getByRole("img", { name: "Fireflies at coupling 0.5, from second 2" })
        .waitFor();

      const watch = bindings.getByRole("spinbutton", { name: "watch" });
      await watch.press("Enter");
      await watch.fill("20");
      await watch.press("Enter");
      await notebook
        .getByRole("img", { name: "Fireflies at coupling 0.5, from second 20" })
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  120_000,
);

it("previews the parameter while dragging and commits a drag or typed value once", async () => {
  const site = await serve({ js: ["slider.js"] });
  const page = await browser.newPage();
  const writes: Array<string> = [];
  const errors: Array<string> = [];
  try {
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(site.open);
    await page.getByRole("link", { name: /^slider\.js/ }).click();
    const slider = page.getByRole("spinbutton", { name: "rate" });
    const source = page.getByRole("textbox", { name: "Code of rate" });
    const doubled = page
      .getByRole("article", { name: /doubled/ })
      .locator(".media-text");
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
    // The first run also starts the runtime, so it can outlast a short poll.
    await doubled.filter({ hasText: /^4$/ }).waitFor();
    await slider.waitFor();
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().includes("/notebooks/")) {
        writes.push(new URL(req.url()).pathname);
      }
    });
    const box = await slider.boundingBox();
    if (box === null) {
      throw Error("Expected a visible rate control");
    }
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 68, box.y + box.height / 2, { steps: 4 });
    const preview = Number(await slider.inputValue());
    expect(preview).toBeGreaterThan(2);
    expect(await source.inputValue()).toBe("const rate = 2;");
    expect(await doubled.textContent()).toBe("4");
    expect(writes).toEqual([]);
    await page.mouse.up();
    await expect.poll(() => doubled.textContent()).toBe(String(preview * 2));
    await slider.press("Enter");
    await slider.fill("3.125");
    // A field that shows the earlier value for a frame reads as a refused one.
    await slider.evaluate((field: HTMLInputElement) => {
      const { get, set } =
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") ?? {};
      const shown: Array<string> = [];
      Object.defineProperty(field, "value", {
        configurable: true,
        get: () => String(get?.call(field)),
        set: (value: string) => {
          shown.push(value);
          set?.call(field, value);
        },
      });
      Object.assign(window, { shownInField: shown });
    });
    await slider.press("Enter");
    await expect.poll(() => doubled.textContent()).toBe("6.25");
    const shown = await page.evaluate<Array<string>>("window.shownInField");
    expect(shown.filter((value) => value !== "3.125")).toEqual([]);
    expect(await source.inputValue()).toBe("const rate = 3.125;");
    await slider.press("Enter");
    await slider.fill("99");
    await slider.press("Escape");
    expect(await source.inputValue()).toBe("const rate = 3.125;");
    const end = await slider.boundingBox();
    if (!end) {
      throw Error("Expected the rate control after committing");
    }
    await page.mouse.move(end.x + 2, end.y + end.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + 42, end.y + end.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect.poll(() => slider.inputValue()).toBe("3.125");
    expect(writes.filter((path) => path.endsWith("/runtime/runs"))).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

it("shows and keeps the last of several quick changes while the host is slow", async () => {
  const site = await serve({ js: ["slider-quick.js"] });
  const page = await browser.newPage();
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^slider-quick\.js/ }).click();
    const slider = page.getByRole("spinbutton", { name: "rate" });
    const doubled = page
      .getByRole("article", { name: /doubled/ })
      .locator(".media-text");
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
    await doubled.filter({ hasText: /^4$/ }).waitFor();
    let edits = 0;
    // The host answers nothing until every key is pressed.
    const pressed = Promise.withResolvers<void>();
    await page.route(/\/edits$/, async (route) => {
      edits += 1;
      await pressed.promise;
      await route.continue();
    });
    // Every value the field shows, one per frame.
    await slider.evaluate((field: HTMLInputElement) => {
      const seen: Array<string> = [field.value];
      Object.assign(window, { seen });
      const look = () => {
        if (seen.at(-1) !== field.value) {
          seen.push(field.value);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    for (let press = 0; press < 5; press++) {
      await slider.press("ArrowUp");
      // Each value is on screen for a frame of its own.
      await page.waitForTimeout(50);
    }
    pressed.resolve();

    await expect.poll(() => doubled.textContent(), { timeout: 10_000 }).toBe("14");
    expect(await page.evaluate("window.seen")).toEqual(["2", "3", "4", "5", "6", "7"]);
    expect(await slider.inputValue()).toBe("7");
    // The first change went out at once and the last one followed it.
    expect(edits).toBe(2);
    expect(await page.locator(".md-toast").count()).toBe(0);

    // The page keeps a press before the browser can do anything else, so a reload loses
    // neither the value that is out nor the one that waits for it.
    const kept = await slider.evaluate((field: HTMLInputElement) => {
      field.focus();
      for (let press = 0; press < 2; press++) {
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
        );
      }
      return sessionStorage.getItem("mori-web-sent") ?? "";
    });
    expect(kept).toContain("const rate = 8;");
    expect(kept).toContain("const rate = 9;");
    await page.reload();
    await expect.poll(() => slider.inputValue()).toBe("9");
    await expect.poll(() => doubled.textContent(), { timeout: 10_000 }).toBe("18");
    expect(await page.locator(".md-toast").count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("rejects a parameter gesture begun before a peer edits the same cell", async () => {
  const site = await serve({ js: ["slider-conflict.js"] });
  const page = await browser.newPage();
  const peer = await browser.newPage();
  try {
    for (const tab of [page, peer]) {
      await tab.goto(site.open);
      await tab.getByRole("link", { name: /^slider-conflict\.js/ }).click();
      await tab.getByRole("spinbutton", { name: "rate" }).waitFor();
    }
    const slider = page.getByRole("spinbutton", { name: "rate" });
    const button = await slider.boundingBox();
    if (button === null) {
      throw Error("Expected the rate field");
    }
    await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
    await page.mouse.down();
    await peer
      .getByRole("region", { name: "Notebook view" })
      .getByRole("button", { name: "Increase rate" })
      .click();
    const source = page.getByRole("textbox", { name: "Code of rate" });
    await expect.poll(() => source.inputValue()).toBe("const rate = 3;");
    await page.mouse.up();
    await slider.fill("14");
    const rejected = page.waitForResponse((response) => response.status() === 412);
    await slider.press("Enter");
    await rejected;
    await expect.poll(() => slider.inputValue()).toBe("3");
    expect(await source.inputValue()).toBe("const rate = 3;");
  } finally {
    await peer.close();
    await page.close();
  }
}, 60_000);

it("names SVG images using their root title in text and base64 outputs", async () => {
  const site = await serve({ images: true });
  const page = await browser.newPage();
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^Image samples/ }).click();
    await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
    const named = page.getByRole("img", { name: "Mass & énergie" });
    await expect.poll(() => named.count()).toBe(2);
    for (const image of await named.all()) {
      expect(await image.getAttribute("aria-description")).toBe("Measured at 20 °C.");
    }
    await expect
      .poll(() => page.getByRole("img", { name: "SVG output" }).count())
      .toBe(3);
  } finally {
    await page.close();
  }
}, 120_000);

it("queries and exports a retained table in the normal notebook output", async () => {
  const site = await serve({ js: ["records.js"] });
  const page = await browser.newPage({
    viewport: { width: 420, height: 850 },
    permissions: ["clipboard-read", "clipboard-write"],
    hasTouch: true,
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", { value: undefined });
  });
  const pending = Promise.withResolvers<void>();
  await page.route("**/extensions/mori.relation/**/query", async (route) => {
    if (route.request().postData()?.includes('"search":"held query"')) {
      await pending.promise;
    }
    await route.continue().catch(() => undefined);
  });
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^records\.js/ }).click();
    await page.getByRole("button", { name: /^Run document/ }).click();
    const table = page.getByRole("region", { name: "Table output for records" });
    const grid = table.getByRole("grid", { name: "Rows of records" });
    await table.getByText(/^1–\d+ of 680 rows$/).waitFor();
    expect(await grid.getByRole("row").count()).toBeLessThan(25);
    expect(await grid.getAttribute("aria-rowcount")).toBe("681");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(420);

    // A tap opens the row inspector, which reads a wide row on a phone.
    await grid.getByRole("gridcell", { name: "even", exact: true }).first().tap();
    const inspector = table.getByRole("region", { name: "Row 1" });
    await inspector.getByText("sample", { exact: true }).waitFor();
    await grid.press("ArrowRight");
    await grid.press("ControlOrMeta+C");
    await table.getByText("Copied", { exact: true }).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("0");
    await grid.press("Escape");
    await expect.poll(() => inspector.count()).toBe(0);

    await grid.getByRole("rowheader", { name: "1", exact: true }).tap();
    await table.getByText("1 selected", { exact: true }).waitFor();
    await table.getByRole("button", { name: "Copy rows", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("group\tscore\tnote\r\neven\t0\tsample");
    await table.getByRole("button", { name: "Clear", exact: true }).click();

    await table.getByRole("button", { name: "Jump to row", exact: true }).click();
    const jump = table.getByRole("spinbutton", { name: "Jump to row" });
    await jump.fill("51");
    await jump.press("Enter");
    await table.getByText(/^51–\d+ of 680 rows$/).waitFor();
    await grid
      .locator('[aria-rowindex="52"]')
      .getByRole("gridcell", { name: "50", exact: true })
      .waitFor();

    await table.getByRole("button", { name: "Search rows" }).click();
    const search = table.getByRole("searchbox", { name: "Search rows" });
    // The hint has the design's muted ink, since a browser's own grey is too faint.
    expect(
      await search.evaluate((node) => getComputedStyle(node, "::placeholder").color),
    ).toBe(rgb(lightPalette.inkMuted));
    const [superseded] = await Promise.all([
      page.waitForRequest(
        (request) => request.postData()?.includes('"search":"held query"') === true,
      ),
      search.fill("held query"),
    ]);
    const aborted = page.waitForEvent("requestfailed", {
      predicate: (request) => request === superseded,
      timeout: 5000,
    });
    await search.fill("odd");
    await aborted;
    pending.resolve();
    await table.getByText(/^1–\d+ of 340 rows · 680 total$/).waitFor();
    // On a touch screen a tap on a column's name opens its panel.
    await grid.getByRole("button", { name: "Sort by score" }).tap();
    const summary = table.getByRole("dialog", { name: "Column score" });
    await summary.getByRole("group", { name: "Distribution of score" }).waitFor();
    // The odd scores 1 to 679 that match the search: 340 rows, each its own value.
    await expect
      .poll(() =>
        summary
          .locator(".relation-stats > div")
          .evaluateAll((stats) =>
            stats.map((stat) => [
              stat.querySelector("dt")?.textContent,
              stat.querySelector("dd")?.textContent,
            ]),
          ),
      )
      .toEqual([
        ["Rows", "340"],
        ["Distinct", "340"],
        ["Null", "0"],
        ["Min", "1"],
        ["Max", "679"],
      ]);
    await summary
      .getByRole("combobox", { name: "Filter operator for score" })
      .selectOption("gte");
    await summary.getByRole("textbox", { name: "Filter value for score" }).fill("3");
    await summary.getByRole("button", { name: "Add filter" }).click();
    await table.getByText(/^1–\d+ of 339 rows · 680 total$/).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => summary.count()).toBe(0);

    await grid.getByRole("button", { name: "Sort by group" }).click();
    await grid.getByRole("button", { name: "Sort by score" }).click();
    await grid.getByRole("button", { name: "Sort by score descending" }).click();
    await grid.getByRole("button", { name: "Sort by note" }).tap();
    await table
      .getByRole("dialog", { name: "Column note" })
      .getByRole("button", { name: "Hide column" })
      .click();
    await table.getByRole("button", { name: "Show all columns" }).waitFor();
    await table.getByText(/^1–\d+ of 339 rows · 680 total$/).waitFor();
    await expect
      .poll(() => grid.getByRole("gridcell").nth(1).textContent())
      .toBe("679");
    expect(await grid.getByRole("columnheader").count()).toBe(3);

    for (const format of ["CSV", "TSV", "JSON"]) {
      const filename = "records." + format.toLowerCase();
      await table.getByRole("button", { name: "Table actions" }).click();
      await page.getByRole("menuitem", { name: "Download " + format }).click();
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 5000 }),
        table.getByRole("link", { name: "Download " + filename, exact: true }).click(),
      ]);
      expect(download.suggestedFilename()).toBe(filename);
      const path = await download.path();
      expect(path).not.toBeNull();
      if (path === null) {
        throw new Error("Expected the export file");
      }
      const text = await NodeFs.readFile(path, "utf8");
      if (format === "JSON") {
        const value: unknown = JSON.parse(text);
        expect(value).toEqual({
          columns: [
            { name: "group", type: "string" },
            { name: "score", type: "number" },
          ],
          rows: Array.from({ length: 339 }, (_, i) => ["odd", 679 - 2 * i]),
        });
      } else {
        const separator = format === "CSV" ? "," : "\t";
        expect(text.split("\r\n")).toEqual([
          ["group", "score"].join(separator),
          ...Array.from({ length: 339 }, (_, i) =>
            ["odd", String(679 - 2 * i)].join(separator),
          ),
          "",
        ]);
      }
    }

    const article = page.getByRole("article", { name: /records/ });
    // A phone has the actions of the selected cell in a bar at the notebook's foot.
    await article.getByRole("button", { name: "records", exact: true }).tap();
    await page
      .getByRole("toolbar", { name: "Actions for records" })
      .getByRole("button", { name: "Run cell", exact: true })
      .tap();
    // A rerun with the same columns keeps the search and the filter.
    await expect.poll(() => article.getAttribute("data-status")).toBe("current");
    await table.getByText(/^1–\d+ of 339 rows · 680 total$/).waitFor();
    expect(
      await table.getByRole("searchbox", { name: "Search rows" }).inputValue(),
    ).toBe("odd");
    const results = new URL(page.url());
    results.searchParams.set("panes", "results");
    await page.goto(results.toString());
    await page
      .getByRole("region", { name: "Results view" })
      .getByRole("grid", { name: "Rows of records" })
      .getByRole("gridcell", { name: "even", exact: true })
      .first()
      .waitFor();
  } finally {
    pending.resolve();
    await page.close();
  }
}, 60_000);

it("scrolls a table's rows with a touch drag on a phone", async () => {
  const site = await serve({ js: ["records.js"] });
  const page = await browser.newPage({
    viewport: { width: 420, height: 850 },
    hasTouch: true,
  });
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^records\.js/ }).click();
    await page.getByRole("button", { name: /^Run document/ }).click();
    const table = page.getByRole("region", { name: "Table output for records" });
    const grid = table.getByRole("grid", { name: "Rows of records" });
    await table.getByText(/^1–\d+ of 680 rows$/).waitFor();
    /** The last row whose whole height the grid shows. */
    const lastShown = () =>
      grid.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return Math.max(
          ...[...node.querySelectorAll("[aria-rowindex]")].flatMap((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= bounds.top && box.bottom <= bounds.bottom + 0.5
              ? [Number(row.getAttribute("aria-rowindex"))]
              : [];
          }),
        );
      });
    const before = await lastShown();
    const touch = await page.context().newCDPSession(page);
    const box = await grid.boundingBox();
    if (!box) {
      throw new Error("Expected a visible result grid");
    }
    // Linux Chromium turns `Input.synthesizeScrollGesture` into a touch without
    // moves, so drag with touch events. The finger rests for a second before it
    // lifts, which leaves no velocity for a fling.
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    const start = Date.now() / 1000;
    const drag = (
      type: "touchStart" | "touchMove" | "touchEnd",
      distance: number,
      timestamp: number,
    ) =>
      touch.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y: y - distance }],
        timestamp: start + timestamp,
      });
    await drag("touchStart", 0, 0);
    for (let step = 1; step <= 8; step++) {
      await drag("touchMove", step * 20, step * 0.016);
    }
    await drag("touchEnd", 160, 1);
    await touch.detach();
    await expect.poll(lastShown).toBeGreaterThan(before);
  } finally {
    await page.close();
  }
}, 60_000);

it("moves through a table's headers and cells from the keyboard", async () => {
  const site = await serve({ js: ["records.js"] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^records\.js/ }).click();
    await page.getByRole("button", { name: /^Run document/ }).click();
    const table = page.getByRole("region", { name: "Table output for records" });
    const grid = table.getByRole("grid", { name: "Rows of records" });
    await table.getByText(/^1–\d+ of 680 rows$/).waitFor();

    // The table is four Tab stops: the visible range, search, actions, and the grid.
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);
    await table.getByRole("button", { name: "Jump to row", exact: true }).focus();
    for (const stop of ["Search rows", "Table actions", "Rows of records"]) {
      await page.keyboard.press("Tab");
      expect(await focused()).toBe(stop);
    }
    await page.keyboard.press("Tab");
    expect(await table.evaluate((node) => node.contains(document.activeElement))).toBe(
      false,
    );

    const active = () =>
      grid.evaluate((node) => {
        const id = node.getAttribute("aria-activedescendant");
        const cell = id === null ? null : document.getElementById(id);
        return cell?.getAttribute("aria-label") ?? cell?.textContent ?? null;
      });
    await grid.focus();
    await grid.press("ArrowUp");
    await expect.poll(active).toBe("group, string");
    await grid.press("ArrowRight");
    await expect.poll(active).toBe("score, number");
    await grid.press("Enter");
    await expect.poll(active).toBe("score, number, sorted ascending");
    await grid.press(" ");
    await expect.poll(active).toBe("score, number, sorted descending");
    await grid.getByRole("gridcell", { name: "679", exact: true }).waitFor();

    const panel = table.getByRole("dialog", { name: "Column score" });
    await grid.press("f");
    await panel.getByRole("button", { name: "Hide column" }).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => panel.count()).toBe(0);
    expect(await grid.evaluate((node) => node === document.activeElement)).toBe(true);
    await grid.press("Alt+ArrowDown");
    await panel.getByRole("button", { name: "Hide column" }).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => panel.count()).toBe(0);

    await grid.press("ArrowDown");
    await expect.poll(active).toBe("679");
    await grid.press("Enter");
    const inspector = table.getByRole("region", { name: "Row 1" });
    await inspector.waitFor();
    // The inspector follows a row, so the active cell stays in the body.
    await grid.press("ArrowUp");
    await expect.poll(active).toBe("679");
    await grid.press("Escape");
    await expect.poll(() => inspector.count()).toBe(0);

    // A drag on a header's trailing edge widens its column, and a double-click fits it.
    const header = grid.getByRole("columnheader", { name: "group, string" });
    const before = await header.boundingBox();
    if (before === null) {
      throw new Error("Expected a visible column header");
    }
    const edge = before.x + before.width - 1;
    const middle = before.y + before.height / 2;
    await page.mouse.move(edge, middle);
    await page.mouse.down();
    await page.mouse.move(edge + 60, middle);
    await page.mouse.move(edge + 120, middle);
    await page.mouse.up();
    await expect
      .poll(async () => (await header.boundingBox())?.width)
      .toBeGreaterThan(before.width + 100);
    await page.mouse.dblclick(edge + 120, middle);
    await expect
      .poll(async () => (await header.boundingBox())?.width)
      .toBeCloseTo(before.width, 0);
    expect(await header.getAttribute("aria-sort")).toBeNull();
  } finally {
    await page.close();
  }
}, 30_000);

it("manages a notebook from the launcher and workspace menus", async () => {
  const site = await serve({ js: ["named-source.js", "named-settings.js"] });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  page.setDefaultNavigationTimeout(6000);
  const files = NodePath.join(site.directory, "notebooks");
  try {
    await page.goto(site.open);
    const host = page.locator(".host-card").filter({
      has: page.getByRole("heading", { name: "JavaScript", exact: true }),
    });
    await host.getByRole("button", { name: "New document" }).click();
    // One row's dialog still leaves while the next one opens.
    const dialog = page.getByRole("dialog").and(page.locator("[data-open]"));
    await dialog.getByLabel("Path").fill("named-source.js");
    await dialog.getByRole("button", { name: "New document" }).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: "A file already exists at named-source.js" })
      .waitFor();
    await dialog.getByLabel("Path").fill("named-new.js");
    await dialog.getByRole("button", { name: "New document" }).click();
    await page.waitForURL("**/h/js/n/**");
    await page.getByRole("combobox", { name: "Document: named-new.js" }).waitFor();

    await page.getByRole("button", { name: "Document actions" }).click();
    await page.getByRole("menuitem", { name: "Close document" }).click();
    await host.getByRole("link", { name: /^named-new.js/ }).waitFor();
    expect((await NodeFs.stat(NodePath.join(files, "named-new.js"))).isFile()).toBe(
      true,
    );

    await host
      .getByRole("button", { name: "Document actions for named-settings.js" })
      .click();
    await page.getByRole("menuitem", { name: "Duplicate document" }).click();
    await dialog.getByLabel("Path").fill("named-settings-copy.js");
    await dialog.getByRole("button", { name: "Duplicate document" }).click();
    await page
      .getByRole("combobox", { name: "Document: named-settings-copy.js" })
      .waitFor();
    expect(
      await NodeFs.readFile(NodePath.join(files, "named-settings-copy.js"), "utf8"),
    ).toBe(await NodeFs.readFile(NodePath.join(files, "named-settings.js"), "utf8"));
    await page.goBack();

    await host
      .getByRole("button", { name: "Document actions for named-source.js" })
      .click();
    await page.getByRole("menuitem", { name: "Duplicate document" }).click();
    await dialog.getByLabel("Path").fill("named-copy.js");
    await dialog.getByRole("button", { name: "Duplicate document" }).click();
    await page.waitForURL("**/h/js/n/**");
    await page.getByRole("combobox", { name: "Document: named-copy.js" }).waitFor();
    expect(await NodeFs.readFile(NodePath.join(files, "named-copy.js"), "utf8")).toBe(
      await NodeFs.readFile(NodePath.join(files, "named-source.js"), "utf8"),
    );

    const actions = page.getByRole("button", { name: "Document actions" });
    await actions.click();
    await page.getByRole("menuitem", { name: "Rename document" }).click();
    await dialog.getByLabel("Path").fill("named-new.js");
    await dialog.getByRole("button", { name: "Rename document" }).click();
    await dialog
      .getByRole("alert")
      .getByText(/already exists/)
      .waitFor();
    const before = new URL(page.url()).pathname;
    await dialog.getByLabel("Path").fill("named-renamed.js");
    await dialog.getByRole("button", { name: "Rename document" }).click();
    await page.getByRole("combobox", { name: "Document: named-renamed.js" }).waitFor();
    expect(new URL(page.url()).pathname).toBe(before);

    await actions.click();
    await page.getByRole("menuitem", { name: "Delete document" }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await NodeFs.readdir(files)).toContain("named-renamed.js");
    await actions.click();
    await page.getByRole("menuitem", { name: "Delete document" }).click();
    await dialog.getByRole("button", { name: "Delete document" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await host.getByRole("link", { name: /^named-source.js/ }).waitFor();
    await expect
      .poll(() => host.getByRole("link", { name: /^named-renamed.js/ }).count())
      .toBe(0);
    expect(await NodeFs.readdir(files)).not.toContain("named-renamed.js");
  } finally {
    await page.close();
  }
}, 30_000);

it("creates a named notebook in the selected memory project", async () => {
  const site = await serve({ images: true });
  const page = await browser.newPage();

  try {
    await page.goto(site.open);
    await page
      .locator(".host-card")
      .filter({
        has: page.getByRole("heading", { name: "Images", exact: true }),
      })
      .getByRole("button", { name: "New document" })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Project").selectOption("drafts");
    await dialog.getByLabel("Name").fill("Image study");
    const created = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith("/notebooks"),
    );
    await dialog.getByRole("button", { name: "New document" }).click();
    expect((await created).postDataJSON()).toEqual({
      project_id: "drafts",
      name: "Image study",
    });
    await page.getByRole("combobox", { name: "Document: Image study" }).waitFor();
  } finally {
    await page.close();
  }
});

it.each(["duckdb", "sqlite"] as const)(
  "downloads native %s values as JSON bytes",
  async (engine) => {
    const site = await serve({ sql: true });
    const sqlite = engine === "sqlite";
    const page = await browser.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "showSaveFilePicker", { value: undefined });
    });
    try {
      await page.goto(site.open);
      await page
        .getByRole("link", { name: new RegExp("^" + engine + "-typed[.]csv") })
        .click();
      const notebook = page.getByRole("region", { name: "Notebook view" });
      const editor = notebook.getByRole("textbox", { name: /Code of/ }).first();
      await editor.fill(
        sqlite
          ? "WITH items(i) AS (VALUES (0),(1),(2),(3),(4),(5),(6)) " +
              "SELECT i AS same, CASE i WHEN 0 THEN 9007199254740993 WHEN 1 THEN 1.25 " +
              "WHEN 2 THEN '' WHEN 3 THEN X'00FF' WHEN 4 THEN NULL WHEN 5 THEN 1.0 " +
              "ELSE '9007199254740993' END AS same FROM items"
          : "SELECT 42 AS same, 1.25::DOUBLE AS same, true AS flag, '' AS empty, " +
              "NULL::VARCHAR AS missing, 9007199254740993::BIGINT AS large, " +
              "123456789012345678.000001::DECIMAL(30,6) AS exact, " +
              "{name: 'Vienna', values: [1, 2, NULL], flag: false, " +
              "large: 9007199254740993::BIGINT, nested: [{'__proto__': 3}], document: JSON('true')} AS record, " +
              "'[true,{\"x\":2}]'::JSON AS document, 'null'::JSON AS json_null, " +
              "'NaN'::DOUBLE AS nonfinite, from_hex('00ff') AS bytes, " +
              "DATE '2026-12-02' AS day",
      );
      await editor.press("ControlOrMeta+Enter");
      const grid = notebook.getByRole("grid").first();
      await grid.getByRole("gridcell").first().waitFor();
      const table = notebook.getByRole("region", { name: /Table output/ }).first();
      await table.getByRole("button", { name: "Table actions" }).click();
      await page.getByRole("menuitem", { name: "Download JSON" }).click();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        table.getByRole("link", { name: /Download .*\.json/ }).click(),
      ]);
      const bytes = await NodeFs.readFile(await download.path(), "utf8");
      const exported: unknown = JSON.parse(bytes);
      if (sqlite) {
        expect(exported).toEqual({
          columns: [
            { name: "same", type: "INTEGER" },
            { name: "same", type: "MIXED" },
          ],
          rows: [
            [0, { $mori: "integer", value: "9007199254740993" }],
            [1, 1.25],
            [2, ""],
            [3, { $mori: "bytes", value: "00ff" }],
            [4, null],
            [5, { $mori: "real", value: 1 }],
            [6, "9007199254740993"],
          ],
        });
      } else {
        expect(exported).toEqual({
          columns: [
            { name: "same", type: "INTEGER" },
            { name: "same", type: "DOUBLE" },
            { name: "flag", type: "BOOLEAN" },
            { name: "empty", type: "VARCHAR" },
            { name: "missing", type: "VARCHAR" },
            { name: "large", type: "BIGINT" },
            { name: "exact", type: "DECIMAL(30,6)" },
            { name: "record", type: expect.stringMatching(/^STRUCT\(/) },
            { name: "document", type: "JSON" },
            { name: "json_null", type: "JSON" },
            { name: "nonfinite", type: "DOUBLE" },
            { name: "bytes", type: "BLOB" },
            { name: "day", type: "DATE" },
          ],
          rows: [
            [
              42,
              1.25,
              true,
              "",
              null,
              { $mori: "integer", value: "9007199254740993" },
              { $mori: "decimal", value: "123456789012345678.000001" },
              {
                name: "Vienna",
                values: [1, 2, null],
                flag: false,
                large: { $mori: "integer", value: "9007199254740993" },
                nested: [{ ["__proto__"]: 3 }],
                document: true,
              },
              [true, { x: 2 }],
              { $mori: "json", value: null },
              { $mori: "float", value: "NaN" },
              { $mori: "bytes", value: "00ff" },
              "2026-12-02",
            ],
          ],
        });
      }
    } finally {
      await page.close();
    }
  },
  30_000,
);

const exportQueries = {
  duckdb:
    "SELECT i AS id, (i / 2)::DOUBLE AS ratio, (i * 1.25)::DECIMAL(10,2) AS amount, " +
    "9007199254740993 + i AS big, DATE '2026-01-01' + i::INTEGER AS day, " +
    "TIMESTAMP '2026-01-01 00:00:00' + to_seconds(i) AS at, " +
    "CASE WHEN i % 7 = 0 THEN NULL ELSE 'item ' || i END AS label, " +
    "{k: i, tags: [i, i + 1]} AS record FROM range(1200) AS t(i) ORDER BY i",
  sqlite:
    "WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i < 1199) " +
    "SELECT i AS id, i / 2.0 AS ratio, 9007199254740993 + i AS big, " +
    "date('2026-01-01', '+' || i || ' days') AS day, " +
    "CASE WHEN i % 7 = 0 THEN NULL ELSE 'item ' || i END AS label FROM seq",
} as const;

const day = (i: number) =>
  new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
const label = (i: number) => (i % 7 === 0 ? null : "item " + i);
const big = (i: number) => ({
  $mori: "integer",
  value: String(9_007_199_254_740_993n + BigInt(i)),
});

it.each(["duckdb", "sqlite"] as const)(
  "exports a filtered %s result beyond one page as typed JSON",
  async (engine) => {
    const site = await serve({ sql: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    await page.addInitScript(() => {
      Object.defineProperty(window, "showSaveFilePicker", { value: undefined });
    });
    try {
      await page.goto(site.open);
      await page
        .getByRole("link", { name: new RegExp("^" + engine + "-export[.]csv") })
        .click();
      const notebook = page.getByRole("region", { name: "Notebook view" });
      const editor = notebook.getByRole("textbox", { name: /Code of/ }).first();
      await editor.fill(exportQueries[engine]);
      await editor.press("ControlOrMeta+Enter");
      const table = notebook.getByRole("region", { name: /Table output/ }).first();
      await table.getByText(/^1–\d+ of 1,200 rows$/).waitFor();

      await table
        .getByRole("button", { name: "Column id: summary and filters" })
        .click();
      const summary = table.getByRole("dialog", { name: "Column id" });
      await summary
        .getByRole("combobox", { name: "Filter operator for id" })
        .selectOption("gte");
      await summary.getByRole("textbox", { name: "Filter value for id" }).fill("100");
      await summary.getByRole("button", { name: "Add filter" }).click();
      await summary.getByRole("button", { name: "Descending" }).click();
      await table.getByText(/^1–\d+ of 1,100 rows · 1,200 total$/).waitFor();
      await table.getByRole("gridcell", { name: "1199", exact: true }).waitFor();

      await page.keyboard.press("Escape");
      const download = async (format: "JSON" | "CSV") => {
        await table.getByRole("button", { name: "Table actions" }).click();
        await page.getByRole("menuitem", { name: "Download " + format }).click();
        const [file] = await Promise.all([
          page.waitForEvent("download"),
          table
            .getByRole("link", {
              name: new RegExp("^Download .*[.]" + format.toLowerCase() + "$"),
            })
            .click(),
        ]);
        return NodeFs.readFile(await file.path(), "utf8");
      };
      const exported: unknown = JSON.parse(await download("JSON"));
      const ids = Array.from({ length: 1100 }, (_, i) => 1199 - i);
      if (engine === "duckdb") {
        expect(exported).toEqual({
          columns: [
            { name: "id", type: "BIGINT" },
            { name: "ratio", type: "DOUBLE" },
            { name: "amount", type: "DECIMAL(10,2)" },
            { name: "big", type: "BIGINT" },
            { name: "day", type: "DATE" },
            { name: "at", type: "TIMESTAMP" },
            { name: "label", type: "VARCHAR" },
            { name: "record", type: 'STRUCT("k" BIGINT, "tags" BIGINT[])' },
          ],
          rows: ids.map((i) => [
            i,
            i / 2,
            { $mori: "decimal", value: (i * 1.25).toFixed(2) },
            big(i),
            day(i),
            `${day(0)} ${new Date(i * 1000).toISOString().slice(11, 19)}`,
            label(i),
            { k: i, tags: [i, i + 1] },
          ]),
        });
      } else {
        expect(exported).toEqual({
          columns: [
            { name: "id", type: "INTEGER" },
            { name: "ratio", type: "REAL" },
            { name: "big", type: "INTEGER" },
            { name: "day", type: "TEXT" },
            { name: "label", type: "TEXT" },
          ],
          rows: ids.map((i) => [
            i,
            i % 2 === 0 ? { $mori: "real", value: i / 2 } : i / 2,
            big(i),
            day(i),
            label(i),
          ]),
        });
      }

      const csv = (await download("CSV")).split("\r\n");
      expect(csv).toHaveLength(1102);
      expect(csv.slice(1, -1).map((line) => Number(line.split(",")[0]))).toEqual(ids);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it.each(["duckdb", "sqlite"] as const)(
  "keeps a completed %s preview completed after a later statement fails",
  async (engine) => {
    const site = await serve({ sql: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10_000);
    try {
      await page.goto(site.open);
      await page
        .getByRole("link", { name: new RegExp("^" + engine + "-preview[.]csv") })
        .click();
      const database = page.getByRole("region", { name: "Database view" });
      await database.getByRole("button", { name: /^data/ }).click();
      await database.getByRole("button", { name: "Preview rows", exact: true }).click();
      const preview = database.getByRole("region", {
        name: "Preview · first 100 rows",
      });
      await preview.getByText("3 rows", { exact: true }).waitFor();

      const notebook = page.getByRole("region", { name: "Notebook view" });
      const editor = notebook.getByRole("textbox", { name: "Code of data" });
      await editor.fill("SELECT 1 AS one;\nCREATE TABLE extra(x INTEGER);");
      await editor.evaluate((node: HTMLTextAreaElement) => {
        node.focus();
        node.setSelectionRange(node.value.indexOf("CREATE"), node.value.length);
      });
      await editor.press("ControlOrMeta+Enter");
      await notebook
        .getByRole("region", { name: "Selected SQL result" })
        .getByText("Persistent changes require a read-write workspace.")
        .waitFor();

      await preview.getByRole("gridcell", { name: "Vienna", exact: true }).waitFor();
      expect(await preview.getByRole("status").first().textContent()).toBe("3 rows");
      expect(await preview.getByRole("button", { name: "Cancel" }).count()).toBe(0);
      expect(await preview.getByRole("button", { name: "Dismiss" }).count()).toBe(1);
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("scrolls a 12,000-row result through bounded pages and resets after selection changes", async () => {
  const site = await serve({ sql: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(8000);
  const transfers: Array<Promise<number>> = [];
  page.on("response", (response) => {
    // Column summaries share the endpoint, so count the row pages alone.
    if (
      response.ok() &&
      response.url().includes("/extensions/mori.relation/") &&
      response.url().endsWith("/query") &&
      response.request().postData()?.includes('"kind":"page"') === true
    ) {
      transfers.push(response.body().then((bytes) => bytes.length));
    }
  });
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^scroll\.csv/ }).click();
    const pane = page.getByRole("region", { name: "Notebook view" });
    const editor = pane.getByRole("textbox", { name: /Code of/ }).first();
    await editor.fill(
      "SELECT i AS id, CASE i%2 WHEN 0 THEN 'even' ELSE 'odd' END AS group FROM range(12000) AS t(i) ORDER BY i",
    );
    await editor.press("ControlOrMeta+Enter");
    const table = pane.getByRole("region", { name: /Table output/ }).first();
    const grid = table.getByRole("grid");
    await grid.getByRole("gridcell", { name: "0", exact: true }).waitFor();
    expect(await grid.getAttribute("aria-rowcount")).toBe("12001");
    const initialRows = await grid.getByRole("row").count();
    await grid.hover();
    const before = transfers.length;
    // 9,000 rows of 28px.
    await page.mouse.wheel(0, 252_000);
    await grid.getByRole("gridcell", { name: "9000", exact: true }).waitFor();
    const deepRows = await grid.getByRole("row").count();
    const deepBytes = (await Promise.all(transfers.slice(before))).reduce(
      (sum, n) => sum + n,
      0,
    );
    expect(initialRows).toBeLessThan(25);
    expect(deepRows).toBeLessThan(25);
    expect(transfers.length - before).toBeLessThanOrEqual(4);
    expect(deepBytes).toBeGreaterThan(0);
    expect(deepBytes).toBeLessThan(10_000);

    const jump = table.getByRole("spinbutton", { name: "Jump to row" });
    const jumpTo = async (row: string) => {
      await table.getByRole("button", { name: "Jump to row", exact: true }).click();
      await jump.fill(row);
      await jump.press("Enter");
    };
    await jumpTo("10001");
    await grid.getByRole("gridcell", { name: "10000", exact: true }).waitFor();
    await grid.focus();
    await grid.press("PageDown");
    await expect
      .poll(async () => (await grid.getAttribute("aria-activedescendant")) !== null)
      .toBe(true);
    await grid.press("ControlOrMeta+End");
    await grid.getByRole("gridcell", { name: "11999", exact: true }).waitFor();

    await grid.getByRole("button", { name: "Sort by id", exact: true }).click();
    await grid.getByRole("gridcell", { name: "0", exact: true }).waitFor();
    await grid.getByRole("button", { name: "Sort by id descending" }).click();
    await grid.getByRole("gridcell", { name: "11999", exact: true }).waitFor();
    await jumpTo("10001");
    await grid.getByRole("gridcell", { name: "1999", exact: true }).waitFor();
    await table.getByRole("button", { name: "Search rows" }).click();
    await table.getByRole("searchbox", { name: "Search rows" }).fill("even");
    await grid.getByRole("gridcell", { name: "11998", exact: true }).waitFor();
    expect(await grid.getAttribute("aria-rowcount")).toBe("6001");
    expect(await grid.evaluate((node) => node.scrollTop)).toBe(0);
  } finally {
    await page.close();
  }
}, 30_000);

it("draws the columns in view of a result with 100 of them", async () => {
  const site = await serve({ sql: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  page.setDefaultTimeout(8000);
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^scroll\.csv/ }).click();
    const pane = page.getByRole("region", { name: "Notebook view" });
    const editor = pane.getByRole("textbox", { name: /Code of/ }).first();
    const columns = Array.from(
      { length: 100 },
      (_, index) => `(i * ${index})::INTEGER AS column_${index}`,
    );
    await editor.fill(
      `SELECT ${columns.join(", ")} FROM range(400) AS t(i) ORDER BY i`,
    );
    await editor.press("ControlOrMeta+Enter");
    const table = pane.getByRole("region", { name: /Table output/ }).first();
    const grid = table.getByRole("grid");
    const header = (index: number) =>
      grid.getByRole("columnheader", { name: new RegExp(`^column_${index},`) });
    await header(0).waitFor();
    expect(await grid.getAttribute("aria-colcount")).toBe("101");
    const drawn = () => grid.locator("thead th[data-profile-column]").count();
    await expect.poll(drawn).toBeLessThan(30);
    expect(await header(99).count()).toBe(0);
    const width = await grid.evaluate((node) => node.scrollWidth);

    /** The headers a reader sees, each with whether its first value stands under it. */
    const seen = () =>
      grid.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const cells = [
          ...node.querySelectorAll(".relation-data-row:nth-child(1) [role=gridcell]"),
        ];
        return [...node.querySelectorAll("th[data-profile-column]")].flatMap((head) => {
          const { left, right } = head.getBoundingClientRect();
          const cell = cells.find(
            (value) => value.ariaColIndex === head.getAttribute("aria-colindex"),
          );
          return right <= box.left || left >= box.right
            ? []
            : [
                {
                  column: Number(head.getAttribute("data-profile-column")),
                  left: Math.round(left),
                  right: Math.round(right),
                  under:
                    Math.abs((cell?.getBoundingClientRect().left ?? -1) - left) < 1,
                },
              ];
        });
      });
    // Whatever comes into view is there, with its values and its place among all columns.
    for (const part of [0.25, 0.5, 0.75, 1]) {
      await grid.evaluate((node, share) => {
        node.scrollLeft = (node.scrollWidth - node.clientWidth) * share;
      }, part);
      await expect
        .poll(async () => {
          const box = await grid.boundingBox();
          // A narrow table keeps its first column in view, away from its neighbours.
          const heads = (await seen()).filter(({ column }) => column > 0);
          return (
            box !== null &&
            heads.length > 2 &&
            heads.every(({ under }) => under) &&
            heads.every(
              ({ left, column }, index) =>
                index === 0 ||
                (Math.abs(left - (heads[index - 1]?.right ?? 0)) <= 1 &&
                  column === (heads[index - 1]?.column ?? 0) + 1),
            ) &&
            (heads.at(-1)?.right ?? 0) >= box.x + box.width - 2
          );
        })
        .toBe(true);
      expect(await drawn()).toBeLessThan(30);
      // The last header's handle reaches a few pixels past the edge.
      const now = await grid.evaluate((node) => node.scrollWidth);
      expect(Math.abs(now - width)).toBeLessThan(5);
    }
    await header(99).waitFor();

    // The keyboard reaches a column that is not drawn yet, and comes back.
    const active = () =>
      grid.evaluate((node) => {
        const id = node.getAttribute("aria-activedescendant");
        const cell = id === null ? null : document.getElementById(id);
        const box = cell?.getBoundingClientRect();
        const edge = node.getBoundingClientRect();
        return {
          column: Number(cell?.getAttribute("aria-colindex")) - 2,
          shown:
            box !== undefined && box.left >= edge.left && box.right <= edge.right + 1,
        };
      });
    await grid.focus();
    await grid.press("ArrowDown");
    await grid.press("Home");
    await expect.poll(active).toEqual({ column: 0, shown: true });
    await grid.press("End");
    await expect.poll(active).toEqual({ column: 99, shown: true });
    await grid.press("ArrowLeft");
    await expect.poll(active).toEqual({ column: 98, shown: true });
  } finally {
    await page.close();
  }
}, 60_000);

it("jumps to an exact row when a result exceeds the browser scroll range", async () => {
  const site = await serve({ sql: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^scroll-cap[.]csv/ }).click();
    const pane = page.getByRole("region", { name: "Notebook view" });
    const editor = pane.getByRole("textbox", { name: /Code of/ }).first();
    await editor.fill("SELECT i AS id FROM range(300000) AS t(i) ORDER BY i");
    await editor.press("ControlOrMeta+Enter");
    const table = pane.getByRole("region", { name: /Table output/ }).first();
    await table.getByRole("gridcell", { name: "0", exact: true }).waitFor();
    await table.getByRole("button", { name: "Jump to row", exact: true }).click();
    const jump = table.getByRole("spinbutton", { name: "Jump to row" });
    await jump.fill("250005");
    await jump.press("Enter");
    await table.getByText(/^250,005–\d+,\d+ of 300,000 rows$/).waitFor();
    await table.getByRole("gridcell", { name: "250004", exact: true }).waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

it("labels a result that kept only its first million rows", async () => {
  const site = await serve({ sql: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  try {
    await page.goto(site.open);
    await page.getByRole("link", { name: /^truncated[.]csv/ }).click();
    const pane = page.getByRole("region", { name: "Notebook view" });
    const editor = pane.getByRole("textbox", { name: /Code of/ }).first();
    await editor.fill("SELECT i AS id FROM range(10000000000) AS t(i)");
    await editor.press("ControlOrMeta+Enter");
    const table = pane.getByRole("region", { name: /Table output/ }).first();
    await table.getByRole("gridcell", { name: "0", exact: true }).waitFor();
    await table
      .getByText(/of 1,000,000 rows · first rows of a larger result/)
      .waitFor();
  } finally {
    await page.close();
  }
}, 30_000);

it.each(["duckdb", "sqlite"] as const)(
  "copies and runs a %s selection in an editable notebook cell",
  async (engine) => {
    const site = await serve({ sql: true });
    const page = await browser.newPage({
      permissions: ["clipboard-read", "clipboard-write"],
    });
    page.setDefaultTimeout(8000);
    try {
      await page.goto(site.open);
      await page
        .getByRole("link", { name: new RegExp(`^${engine}-selection\\.csv`) })
        .click();
      const pane = page.getByRole("region", { name: "Notebook view" });
      const source = pane.getByRole("article", { name: /: data$/ });
      const table = source.getByRole("region", { name: "Table output for data" });
      await source.getByRole("button", { name: "Run cell", exact: true }).click();
      await table
        .getByRole("gridcell", { name: "match", exact: true })
        .first()
        .waitFor();

      await table.getByRole("button", { name: "Search rows" }).click();
      await table.getByRole("searchbox", { name: "Search rows" }).fill("MATCH");
      await table
        .getByRole("button", { name: 'Column record"id: summary and filters' })
        .click();
      const summary = table.getByRole("dialog", { name: 'Column record"id' });
      await summary
        .getByRole("combobox", { name: /Filter operator/ })
        .selectOption("gte");
      await summary.getByRole("textbox", { name: /Filter value/ }).fill("4");
      await summary.getByRole("button", { name: "Add filter" }).click();
      await page.keyboard.press("Escape");
      await table.getByRole("button", { name: "Sort by Sort by", exact: true }).click();
      await table
        .getByRole("button", { name: "Column Sort by: summary and filters" })
        .click();
      await table
        .getByRole("dialog", { name: "Column Sort by" })
        .getByRole("button", { name: "Hide column" })
        .click();
      await table.getByText("4 of 6 rows", { exact: true }).waitFor();
      const selected = await table.getByRole("gridcell").allTextContents();
      expect(selected).toEqual([
        "7",
        "match",
        "4",
        "match",
        "9",
        "MATCH",
        "6",
        "match",
      ]);

      const selectionSql = table.getByRole("region", { name: "Selection SQL" });
      await table.getByRole("button", { name: "Table actions" }).click();
      await page.getByRole("menuitem", { name: "Selection SQL" }).click();
      await selectionSql.waitFor();
      await page.keyboard.press("Escape");
      await expect.poll(() => selectionSql.count()).toBe(0);
      await table.getByRole("button", { name: "Table actions" }).click();
      await page.getByRole("menuitem", { name: "Selection SQL" }).click();
      await table.getByRole("button", { name: "Copy SQL" }).click();
      const sql = await table
        .getByRole("region", { name: "Selection SQL" })
        .locator(".md-code")
        .innerText();
      expect(sql).toContain('FROM "main"."data" AS source');
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(sql);
      await table.getByRole("button", { name: "Add query cell" }).click();
      const generated = pane.getByRole("article").last();
      const editor = generated.getByRole("textbox", { name: /Code of/ });
      await expect.poll(() => editor.inputValue()).toBe(sql);
      await editor.fill(sql + "\n-- edited selection");
      await editor.press("ControlOrMeta+Enter");
      const rendered = generated.getByRole("grid");
      await rendered.getByRole("gridcell").first().waitFor();
      expect(await rendered.getByRole("gridcell").allTextContents()).toEqual(selected);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each(["duckdb", "sqlite"] as const)(
  "joins two %s snapshots from the workbench",
  async (engine) => {
    const site = await serve({ sql: true });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    try {
      await page.goto(site.open);
      const host = page.getByRole("article").filter({
        has: page.getByRole("link", {
          name: new RegExp("^" + engine + "-selection[.]csv"),
        }),
      });
      await host.getByRole("button", { name: "Join data" }).click();
      const dialog = page.getByRole("dialog", { name: "Join data" });
      const label = engine === "duckdb" ? "DuckDB" : "SQLite";
      await dialog.getByLabel("Source 1").selectOption({
        label: engine + "-selection.csv · " + label + " snapshot",
      });
      await dialog.getByLabel("Source 2").selectOption({
        label: engine + "-inventory.csv · " + label + " snapshot",
      });
      await dialog.getByRole("button", { name: "Open join document" }).click();

      const database = page.getByRole("region", { name: "Database view" });
      const left = engine === "duckdb" ? "source_1.main" : "source_1";
      const right = engine === "duckdb" ? "source_2.main" : "source_2";
      await database.getByRole("heading", { name: left, exact: true }).waitFor();
      await database.getByRole("heading", { name: right, exact: true }).waitFor();

      const notebook = page.getByRole("region", { name: "Notebook view" });
      const joined = notebook.getByRole("article", { name: /: joined$/ });
      await joined.getByRole("button", { name: "Run cell", exact: true }).click();
      const result = joined.getByRole("region", { name: "Table output for joined" });
      await result.getByRole("gridcell", { name: "231", exact: true }).waitFor();
      expect(
        await result.getByRole("gridcell", { name: "789", exact: true }).count(),
      ).toBe(0);
      await page.reload();
      await result.getByRole("gridcell", { name: "231", exact: true }).waitFor();
    } finally {
      await page.close();
    }
  },
  30_000,
);

/** Opens a notebook with Notebook and Inputs side by side. */
async function openInputs(page: Playwright.Page, site: Site, name: RegExp) {
  await page.goto(site.open);
  await page.getByRole("link", { name }).click();
  await page.getByRole("region", { name: "Notebook view" }).waitFor();
  const url = new URL(page.url());
  url.searchParams.set("panes", "notebook,inputs");
  await page.goto(url.href);
  const inputs = page.getByRole("region", { name: "Inputs view" });
  await inputs.waitFor();
  return {
    notebook: page.getByRole("region", { name: "Notebook view" }),
    parameters: inputs.getByRole("region", { name: "Source parameters" }),
    bindings: inputs.getByRole("region", { name: "Live bindings" }),
  };
}

/** Changes a source parameter and a live value and follows the product they feed. */
async function adjust(page: Playwright.Page, site: Site, name: RegExp) {
  const { notebook, parameters, bindings } = await openInputs(page, site, name);
  const product = notebook
    .getByRole("article", { name: /product/ })
    .locator(".media-text");

  await parameters.getByRole("spinbutton", { name: "rate" }).waitFor();
  expect(await bindings.count()).toBe(0);
  await page.getByRole("button", { name: /^Run (document|stale)/ }).click();
  await product.filter({ hasText: "product 6" }).waitFor({ timeout: 30_000 });

  const speed = bindings.getByRole("spinbutton", { name: "speed" });
  await speed.focus();
  await speed.press("ArrowUp");
  await product.filter({ hasText: "product 8" }).waitFor();

  const rate = parameters.getByRole("spinbutton", { name: "rate" });
  await rate.press("Enter");
  await rate.fill("5");
  await rate.press("Enter");
  await product.filter({ hasText: "product 20" }).waitFor({ timeout: 30_000 });
  expect(await speed.inputValue()).toBe("4");
}

it("adjusts a JavaScript notebook's source parameter and live value from Inputs", async () => {
  const site = await serve({ js: ["live.js"] });
  const page = await browser.newPage();
  const errors: Array<string> = [];
  try {
    page.on("pageerror", (error) => errors.push(error.message));
    await adjust(page, site, /^live\.js/);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

it.skipIf(process.env.MARIMO_CHECKOUT === undefined)(
  "adjusts a composite notebook's SQL parameter and forwarded JavaScript live value",
  async () => {
    const site = await serve({ compose: true });
    const page = await browser.newPage();
    const errors: Array<string> = [];
    try {
      page.on("pageerror", (error) => errors.push(error.message));
      await adjust(page, site, /^inputs\.mori/);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  90_000,
);

it("edits a Lua notebook's ball count in its source and keeps the live gravity on the next run", async () => {
  const site = await serve({ lua: true });
  const page = await browser.newPage();
  try {
    const { notebook, parameters, bindings } = await openInputs(
      page,
      site,
      /^physics\.lua/,
    );
    const balls = parameters.getByRole("spinbutton", { name: "balls" });
    await balls.waitFor();
    expect(await parameters.getByRole("spinbutton").count()).toBe(2);

    const gravity = bindings.getByRole("spinbutton", { name: "gravity" });
    await page.getByRole("button", { name: /^Run document/ }).click();
    await gravity.press("Enter");
    await gravity.fill("500");
    await gravity.press("Enter");
    await notebook.getByRole("article", { name: /: scene$/ }).scrollIntoViewIfNeeded();
    const ball = notebook.getByRole("img", { name: "Bouncing balls at gravity 500" });
    await ball.waitFor();

    await balls.press("Enter");
    await balls.fill("4");
    await balls.press("Enter");
    await expect.poll(() => balls.inputValue()).toBe("4");
    await expect.poll(() => ball.getAttribute("aria-description")).toMatch(/^4 balls/);
    expect(await gravity.inputValue()).toBe("500");
  } finally {
    await page.close();
  }
}, 60_000);

it.skipIf(process.env.MARIMO_CHECKOUT === undefined)(
  "reads a stock marimo notebook's parameters by the marimo convention",
  async () => {
    const site = await serve({ python: true });
    const page = await browser.newPage();
    try {
      const { parameters, bindings } = await openInputs(page, site, /^carbon_budget/);
      for (const name of ["start_year", "emissions_now", "net_zero_year", "tcre"]) {
        await parameters.getByRole("spinbutton", { name }).waitFor();
      }
      expect(await bindings.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);
