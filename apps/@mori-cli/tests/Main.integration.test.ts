import * as NodeChild from "node:child_process";
import { existsSync } from "node:fs";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { text } from "node:stream/consumers";
import * as NodeUtil from "node:util";
import * as NodeUrl from "node:url";
import * as Session from "@mori/clients/Session";
import { examples as composeExamples, Format, Marimo } from "@mori/compose";
import * as GitHub from "@mori/hurl/testing/GitHub";
import * as FileHost from "@mori/core/FileHost";
import * as Served from "@mori/core/testing/Served";
import { implementation as Lua } from "@mori/lua/host";
import { implementation as Malloy } from "@mori/malloy/host";
import { implementation as Mojo } from "@mori/mojo/host";
import { implementation as R } from "@mori/r/host";
import { Schemas } from "@mori/protocol/Schemas";
import { discoverHosts } from "@marimo-team/client/node";
import { Effect, Exit, Schema, Scope } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));
const checkout = process.env.MARIMO_CHECKOUT;
const mojo = Served.installed(Mojo);
const running = new Set<NodeChild.ChildProcess>();
const directories = new Set<string>();
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));

afterEach(async () => {
  await Promise.all(
    [...running].map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();

            return;
          }

          const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
          child.once("exit", () => {
            clearTimeout(timeout);
            resolve();
          });
          child.kill("SIGTERM");
        }),
    ),
  );
  running.clear();
  await Promise.all(
    [...directories].map((path) => NodeFs.rm(path, { recursive: true, force: true })),
  );
  directories.clear();
});

const temporary = async (prefix: string) => {
  const path = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), prefix));
  directories.add(path);

  return path;
};

/** Starts `mori` with its own state directory. The child stops after the test. */
async function spawn(args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) {
  const cwd = await temporary("mori-cli-");
  const child = NodeChild.spawn("bun", [main, ...args], {
    cwd,
    env: { ...process.env, XDG_STATE_HOME: cwd, MARIMO_CHECKOUT: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.add(child);
  let output = "";
  const read = (chunk: string) => {
    output += chunk;
  };
  child.stdout.setEncoding("utf8").on("data", read);
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    read(chunk);
  });
  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", resolve);
  });

  return {
    child,
    exited,
    cwd,
    stateDir: NodePath.join(cwd, "marimo"),
    output: () => output,
    stderr: () => stderr,
  };
}

/** Starts `mori` and waits until its output matches `ready`. */
async function launch(
  args: ReadonlyArray<string>,
  ready: RegExp,
  env?: NodeJS.ProcessEnv,
) {
  const run = await spawn(args, env);
  const match = await new Promise<RegExpExecArray>((resolve, reject) => {
    const check = () => {
      const found = ready.exec(run.output());

      if (found !== null) {
        clearInterval(timer);
        resolve(found);
      }
    };
    const timer = setInterval(check, 50);
    void run.exited.then(() => {
      clearInterval(timer);
      reject(new Error(`mori ${args.join(" ")} exited:\n${run.output()}`));
    });
  });

  return { ...run, match };
}

async function records(stateDir: string) {
  const found = [];

  for await (const record of discoverHosts({ stateDir })) {
    found.push(record.name);
  }

  return found.toSorted();
}

/** A stand-in for the built web app. */
async function webBuild() {
  const web = await temporary("mori-web-");
  await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>mori</main>");

  return web;
}

async function runCell(notebook: Session.NotebookSession, id: string) {
  await Effect.runPromise(Session.readyRuntime(notebook));
  const submitted = await notebook.client.run({ cells: [{ id }] });
  if (!submitted.ok) {
    throw new Error(submitted.problem.title);
  }
  return notebook.settled(submitted.data.id);
}

async function notebookAt(host: Session.HostSession, path: string) {
  const state = await host.ready;
  const record = [...state.notebooks.values()].find((item) => item.path === path);
  if (record === undefined) {
    throw new Error(`Missing ${path} in the catalog`);
  }
  return host.notebook(record.id);
}

describe("mori serve", () => {
  it.each(["duckdb", "sqlite"] as const)(
    "serves distinct named %s scratch query documents",
    async (engine) => {
      const directory = await temporary("mori-sql-documents-");
      const database = NodePath.join(directory, "research.sqlite");
      const sqlite = new NodeSqlite.DatabaseSync(database);
      sqlite.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)");
      sqlite.close();
      const token = "sql-documents-test";
      const tokenFile = await credential("sql-documents", token);
      const rooted = engine === "duckdb";
      const served = await launch(
        [
          "serve",
          "sql",
          rooted ? directory : database,
          "--port",
          "0",
          "--scratch-engine",
          engine,
          "--no-discovery",
          "--token-file",
          tokenFile,
        ],
        /api +(http:\S+)/,
      );
      const client = Session.connect({ url: served.match[1] ?? "", token });
      const catalog = new Session.HostSession(client);

      try {
        const state = await catalog.ready;
        const project = [...state.projects.values()].find((record) =>
          record.operations.includes("notebook.create"),
        );

        if (!project) {
          throw new Error("The SQL host did not grant creation.");
        }
        expect(project.name).toBe(
          engine === "duckdb" ? "DuckDB scratch documents" : "SQLite scratch documents",
        );
        expect(project.root).toBe(rooted ? await NodeFs.realpath(directory) : null);
        const result = await client.createNotebook({
          project_id: project.id,
          ...(rooted ? { path: "named.sql" } : { name: "Named queries" }),
        });
        const second = await client.createNotebook({
          project_id: project.id,
          ...(rooted ? { path: "other.sql" } : { name: "Other queries" }),
        });

        if (!result.ok || !second.ok) {
          throw new Error("The SQL host refused a scratch notebook.");
        }
        expect(result.data.id).not.toBe(second.data.id);
        expect(result.data.path).toBe(rooted ? "named.sql" : null);
        const first = catalog.notebook(result.data.id);
        const other = catalog.notebook(second.data.id);

        try {
          const initial = await first.ready;
          await other.ready;
          if (!rooted) {
            expect(initial.document?.saved_etag).toBeNull();
            expect(result.data.operations).not.toContain("notebook.save");
          }
          const query =
            engine === "duckdb"
              ? "SELECT version() AS engine"
              : "SELECT sqlite_version() AS engine";
          const edit = await first.client.edit([
            { kind: "create_cell", cell: { id: "query", name: "query", code: query } },
          ]);
          expect(edit.ok).toBe(true);
          expect((await runCell(first, "query")).state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          expect(other.state.cells.has("query")).toBe(false);
          const renamed = await other.client.update(
            rooted ? { path: "renamed.sql" } : { name: "Renamed queries" },
          );
          expect(renamed).toMatchObject({
            ok: true,
            data: {
              id: second.data.id,
              name: rooted ? "renamed.sql" : "Renamed queries",
            },
          });
          expect((await other.client.delete()).ok).toBe(true);
          expect(await NodeFs.readdir(directory)).not.toContain("renamed.sql");
        } finally {
          first.close();
          other.close();
        }
      } finally {
        catalog.close();
      }
    },
  );

  it("exports spans and logs to the collector the environment names", async () => {
    const received: Array<{ readonly path: string; readonly body: string }> = [];
    const collector = NodeHttp.createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8").on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        received.push({ path: request.url ?? "", body });
        response.writeHead(200, { "content-type": "application/json" }).end("{}");
      });
    });
    await new Promise<void>((resolve) => {
      collector.listen(0, "127.0.0.1", resolve);
    });
    const address = collector.address();
    const port = typeof address === "object" ? address?.port : undefined;

    try {
      const directory = await temporary("mori-traced-");
      await NodeFs.writeFile(
        NodePath.join(directory, "a.js"),
        "// @cell one\nconst hidden_name = 1;\n",
      );
      const token = "token-kept-from-the-collector";
      const served = await launch(
        [
          "serve",
          "js",
          directory,
          "--port",
          "0",
          "--no-discovery",
          "--token-file",
          await credential("traced", token),
        ],
        /api +(http:\S+)/,
        { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}` },
      );
      const catalog = new Session.HostSession(
        Session.connect({ url: served.match[1] ?? "", token }),
      );
      try {
        const notebook = await notebookAt(catalog, "a.js");
        await notebook.ready;
        await runCell(notebook, "one");
        notebook.close();
      } finally {
        catalog.close();
      }
      served.child.kill("SIGTERM");
      expect(await served.exited).toBe(0);

      const sent = (path: string) =>
        received
          .flatMap((request) => (request.path === path ? [request.body] : []))
          .join("");
      for (const name of ["runtime.run", "Backend.runCells"]) {
        expect(sent("/v1/traces")).toContain(`"name":"${name}"`);
      }
      expect(sent("/v1/traces")).toContain('"stringValue":"mori"');
      expect(sent("/v1/metrics")).toBe("");
      for (const hidden of [token, "hidden_name"]) {
        expect(received.map((request) => request.body).join("")).not.toContain(hidden);
      }
      expect(served.stderr()).toBe("");
    } finally {
      collector.closeAllConnections();
      collector.close();
    }
  });

  it("serves a directory of Lua notebooks whose live input reruns its readers", async () => {
    const directory = await FileHost.examples(
      await temporary("mori-lua-serve-"),
      Lua.examples,
    );
    const token = "lua-serve-test";
    const tokenFile = await credential("lua-serve", token);
    const served = await launch(
      [
        "serve",
        "lua",
        directory,
        "--port",
        "0",
        "--no-discovery",
        "--token-file",
        tokenFile,
      ],
      /api +(http:\S+)/,
    );
    const client = Session.connect({ url: served.match[1] ?? "", token });
    const catalog = new Session.HostSession(client);

    try {
      const notebook = await notebookAt(catalog, "physics.lua");

      try {
        await notebook.ready;
        const runtime = await notebook.client.start();

        if (!runtime.ok) {
          throw new Error(runtime.problem.title);
        }
        expect((await runCell(notebook, "gravity")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect(
          await notebook.client.commitBinding("gravity", {
            runtime_id: runtime.data.id,
            revision: 0,
            value: 400,
          }),
        ).toMatchObject({ ok: true, data: { value: 400, revision: 1 } });
        await notebook.waitFor((state) =>
          [...state.outputs.values()].some((output) =>
            output.media?.data.includes("<title>Bouncing balls at gravity 400</title>"),
          ),
        );
      } finally {
        notebook.close();
      }
    } finally {
      catalog.close();
    }
  }, 30_000);

  it("stops an endless C++ loop and keeps the values of the other cells", async () => {
    const directory = await temporary("mori-cpp-serve-");
    await NodeFs.writeFile(
      NodePath.join(directory, "loop.cpp"),
      "// @cell base\nint base = 5;\n\n// @cell loop\nfor (;;) {}\n\n// @cell after\nbase + 1\n",
    );
    const token = "cpp-serve-test";
    const tokenFile = await credential("cpp-serve", token);
    const served = await launch(
      [
        "serve",
        "cpp",
        directory,
        "--port",
        "0",
        "--no-discovery",
        "--token-file",
        tokenFile,
      ],
      /api +(http:\S+)/,
    );
    const client = Session.connect({ url: served.match[1] ?? "", token });
    const catalog = new Session.HostSession(client);

    try {
      const notebook = await notebookAt(catalog, "loop.cpp");

      try {
        await notebook.ready;
        const runtime = await notebook.client.start();

        if (!runtime.ok) {
          throw new Error(runtime.problem.title);
        }
        const base = await runCell(notebook, "base");
        const looping = runCell(notebook, "loop");
        await notebook.waitFor((state) =>
          [...state.executions.values()].some(
            (execution) =>
              execution.cell_id === "loop" && execution.state.status === "running",
          ),
        );
        expect((await notebook.client.interrupt()).ok).toBe(true);
        expect((await looping).state).toMatchObject({ outcome: { kind: "cancelled" } });
        expect((await runCell(notebook, "after")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        // The value of `base` was still there, so its cell did not run again.
        expect(
          [...notebook.state.executions.values()].filter(
            (execution) => execution.cell_id === "base",
          ),
        ).toHaveLength(1);
        expect(base.state).toMatchObject({ outcome: { kind: "succeeded" } });
      } finally {
        notebook.close();
      }
    } finally {
      catalog.close();
    }
  }, 30_000);

  it.skipIf(!mojo)(
    "serves a directory of Mojo notebooks whose live binding reruns its readers",
    async () => {
      const directory = await FileHost.examples(
        await temporary("mori-mojo-serve-"),
        Mojo.examples,
      );
      const token = "mojo-serve-test";
      const tokenFile = await credential("mojo-serve", token);
      const served = await launch(
        [
          "serve",
          "mojo",
          directory,
          "--port",
          "0",
          "--no-discovery",
          "--token-file",
          tokenFile,
        ],
        /api +(http:\S+)/,
      );
      const client = Session.connect({ url: served.match[1] ?? "", token });
      const catalog = new Session.HostSession(client);

      try {
        const notebook = await notebookAt(catalog, "basics.mojo");

        try {
          await notebook.ready;
          const runtime = await notebook.client.start();

          if (!runtime.ok) {
            throw new Error(runtime.problem.title);
          }
          expect((await runCell(notebook, "summary")).state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          expect(
            await notebook.client.commitBinding("rate", {
              runtime_id: runtime.data.id,
              revision: 0,
              value: 5,
            }),
          ).toMatchObject({ ok: true, data: { value: 5, revision: 1 } });
          await notebook.waitFor((state) =>
            [...state.outputs.values()].some((output) =>
              output.media?.data.includes("50.0"),
            ),
          );
        } finally {
          notebook.close();
        }
      } finally {
        catalog.close();
      }
    },
    60_000,
  );

  it.each([
    {
      missing: "Mojo",
      tools: ["bun", "node", "cc"],
      hint: "Install Mojo 1.3.0 or newer",
    },
    {
      missing: "a C compiler",
      tools: ["bun", "node", "mojo"],
      hint: "so `cc` is on PATH",
    },
  ])(
    "says what to install without $missing, and shows the other examples",
    async ({ tools, hint }) => {
      const bin = await temporary("mori-no-mojo-");
      for (const tool of tools) {
        const path = (process.env.PATH ?? "")
          .split(NodePath.delimiter)
          .map((entry) => NodePath.join(entry, tool))
          .find((candidate) => existsSync(candidate));

        // Neither command starts Mojo, so any program of that name stands in for it.
        await NodeFs.symlink(path ?? "/bin/sh", NodePath.join(bin, tool));
      }
      const env = { PATH: bin, MOJO_BIN: "", MODULAR_MOJO_MAX_DRIVER_PATH: "" };
      const served = await spawn(["serve", "mojo", bin, "--port", "0"], env);

      expect(await served.exited).toBe(1);
      expect(served.stderr()).toContain(hint);

      const demo = await launch(
        ["demo", "--port", "0", "--no-discovery", "--web", await webBuild()],
        /Ctrl-C to stop/,
        env,
      );

      expect(demo.output()).toMatch(new RegExp(`mojo skipped.*${hint}`));
      expect(await records(demo.stateDir)).toEqual(
        expect.arrayContaining(["mori-compose", "mori-js"]),
      );
      demo.child.kill("SIGTERM");
      expect(await demo.exited).toBe(0);
    },
    60_000,
  );

  it("serves a directory of R notebooks whose live input reruns its ggplot2 charts", async () => {
    const directory = await FileHost.examples(
      await temporary("mori-r-serve-"),
      R.examples,
    );
    const token = "r-serve-test";
    const tokenFile = await credential("r-serve", token);
    const served = await launch(
      [
        "serve",
        "r",
        directory,
        "--port",
        "0",
        "--no-discovery",
        "--token-file",
        tokenFile,
      ],
      /api +(http:\S+)/,
    );
    const client = Session.connect({ url: served.match[1] ?? "", token });
    const catalog = new Session.HostSession(client);

    try {
      const notebook = await notebookAt(catalog, "fuel_economy.R");

      try {
        await notebook.ready;
        const runtime = await notebook.client.start();

        if (!runtime.ok) {
          throw new Error(runtime.problem.title);
        }
        expect((await runCell(notebook, "max_weight")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect(
          await notebook.client.commitBinding("max_weight", {
            runtime_id: runtime.data.id,
            revision: 0,
            value: 3.5,
          }),
        ).toMatchObject({ ok: true, data: { value: 3.5, revision: 1 } });
        await notebook.waitFor((state) =>
          [...state.outputs.values()].some((output) =>
            output.media?.data.includes("up to 3.50 thousand lb"),
          ),
        );
      } finally {
        notebook.close();
      }
    } finally {
      catalog.close();
    }
  }, 60_000);

  it("serves a Malloy project whose notebook queries its imported models", async () => {
    const directory = await FileHost.examples(
      await temporary("mori-malloy-serve-"),
      Malloy.examples,
    );
    const token = "malloy-serve-test";
    const tokenFile = await credential("malloy-serve", token);
    const served = await launch(
      [
        "serve",
        "malloy",
        directory,
        "--port",
        "0",
        "--no-discovery",
        "--token-file",
        tokenFile,
      ],
      /api +(http:\S+)/,
    );
    const client = Session.connect({ url: served.match[1] ?? "", token });
    const catalog = new Session.HostSession(client);

    try {
      const state = await catalog.ready;

      expect(
        [...state.notebooks.values()]
          .map((notebook) => notebook.path ?? "")
          .toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(["models/catalog.malloy", "models/orders.malloy", "shop.malloynb"]);
      const notebook = await notebookAt(catalog, "shop.malloynb");

      try {
        await notebook.ready;
        const runtime = await notebook.client.start();

        if (!runtime.ok) {
          throw new Error(runtime.problem.title);
        }
        expect((await runCell(notebook, "regulars")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const regulars = [...notebook.state.variables.values()].find(
          (variable) => variable.name === "regulars",
        );
        expect(regulars).toMatchObject({ type: "query", preview: "6 rows" });
      } finally {
        notebook.close();
      }
    } finally {
      catalog.close();
    }
  }, 30_000);

  it("grants a single catalog path on a local source host", async () => {
    const workspace = await temporary("mori-grants-");
    const sources = NodePath.join(workspace, "sources");
    const notebooks = NodePath.join(workspace, "notebooks");
    await NodeFs.mkdir(sources);
    await NodeFs.mkdir(notebooks);
    for (const name of ["pricing", "private"]) {
      await NodeFs.writeFile(
        NodePath.join(sources, name + ".js"),
        "// @cell rate\nconst rate = 1;\n",
      );
      const id = Schemas.CellId.make("link");
      await NodeFs.writeFile(
        NodePath.join(notebooks, name + ".mori"),
        Format.encode({
          cells: [{ id, code: `%%link js:../sources/${name}.js\nrate = rate` }],
        }),
      );
    }
    const ready = /api +(http:\S+).*\n[\s\S]*Ctrl-C to stop/;
    const source = await launch(["serve", "js", sources, "--port", "0"], ready);
    const env = { XDG_STATE_HOME: source.cwd };
    const missing = await spawn(
      ["serve", "compose", notebooks, "--port", "0", "--grant", "mori-js:missing.js"],
      env,
    );
    expect(await missing.exited).toBe(1);
    expect(missing.stderr()).toContain(
      "Expected one document permitting mori.value.read at mori-js:missing.js",
    );

    const sourceRecord = (
      await Array.fromAsync(discoverHosts({ stateDir: source.stateDir }))
    )[0];
    const js = new Session.HostSession(
      Session.connect({
        url: sourceRecord.url,
        token: sourceRecord.token,
      }),
    );
    try {
      for (const path of ["pricing.js", "private.js"]) {
        const notebook = await notebookAt(js, path);
        try {
          expect((await runCell(notebook, "rate")).state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
        } finally {
          notebook.close();
        }
      }
    } finally {
      js.close();
    }

    const token = "test-compose-token";
    const composite = await launch(
      [
        "serve",
        "compose",
        notebooks,
        "--port",
        "0",
        "--grant",
        "mori-js:pricing.js",
        "--no-discovery",
        "--token-file",
        await credential("token", token),
      ],
      ready,
      env,
    );
    const host = new Session.HostSession(
      Session.connect({ url: composite.match[1], token }),
    );
    try {
      const pricing = await notebookAt(host, "pricing.mori");
      const privateNotebook = await notebookAt(host, "private.mori");
      try {
        expect((await runCell(pricing, "link")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect((await runCell(privateNotebook, "link")).state).toMatchObject({
          outcome: { kind: "failed" },
        });
        expect(privateNotebook.state.links?.links.link?.status).toBe("unresolved");

        // The composite goes on asking for its source, and the next program at the
        // source's address learns nothing from it.
        source.child.kill("SIGTERM");
        await source.exited;
        const received: Array<string | undefined> = [];
        const taker = NodeHttp.createServer((request, response) => {
          received.push(request.headers.authorization);
          response.writeHead(503).end();
        });
        await new Promise<void>((resolve) => {
          taker.listen(Number(new URL(sourceRecord.url).port), "127.0.0.1", () =>
            resolve(),
          );
        });
        await new Promise((resolve) => {
          setTimeout(resolve, 2000);
        });
        taker.closeAllConnections();
        await new Promise<void>((resolve) => {
          taker.close(() => resolve());
        });
        expect(received).toEqual([]);
      } finally {
        pricing.close();
        privateNotebook.close();
      }
    } finally {
      host.close();
    }
  }, 30_000);

  it("requires an owner-private regular file for a bearer token", async () => {
    const examples = await temporary("mori-js-");
    const path = await credential("token", "test-host-token");
    await NodeFs.chmod(path, 0o640);
    const run = await spawn([
      "serve",
      "js",
      examples,
      "--port",
      "0",
      "--token-file",
      path,
    ]);
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain("--token-file requires a regular file you own");
  });

  it("keeps serving under nohup when its terminal closes", async () => {
    const examples = await temporary("mori-js-");
    const cwd = await temporary("mori-cli-");
    const child = NodeChild.spawn(
      "nohup",
      ["bun", main, "serve", "js", examples, "--port", "0"],
      {
        env: { ...process.env, XDG_STATE_HOME: cwd },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    running.add(child);
    const exited = new Promise<number | null>((resolve) => {
      child.on("exit", resolve);
    });
    const [line] = await new Promise<RegExpExecArray>((resolve) => {
      let output = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        const found = /http:\/\/127\.0\.0\.1:\d+\S*/.exec(output);
        if (found !== null && output.includes("Ctrl-C to stop")) {
          resolve(found);
        }
      });
    });
    child.kill("SIGHUP");
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    // It still answers, here that the request has no token.
    expect((await fetch(`${line}/events`)).status).toBe(401);
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
  }, 60_000);

  it("exits on SIGINT while a client follows a notebook", async () => {
    const { host, url, token, notebook } = await jsHost();
    const session = Session.connect({ url, token }).notebook(notebook);
    const followed = new Session.NotebookSession(session);
    try {
      await followed.ready;
      host.child.kill("SIGINT");
      expect(await host.exited).toBe(0);
    } finally {
      followed.close();
    }
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    it(`removes its discovery record and exits cleanly on ${signal}`, async () => {
      const examples = await temporary("mori-js-");
      const run = await launch(
        ["serve", "js", examples, "--port", "0"],
        /record (\S+\.json)/,
      );
      const record = run.match[1] ?? "";
      const published = await NodeFs.stat(record).then(() => true);
      run.child.kill(signal);
      const code = await run.exited;
      const remains = await NodeFs.stat(record).then(
        () => true,
        () => false,
      );
      expect({ published, code, remains }).toEqual({
        published: true,
        code: 0,
        remains: false,
      });
    }, 60_000);
  }
});

async function credential(name: string, value: string) {
  const path = NodePath.join(await temporary("mori-credentials-"), name);
  await NodeFs.writeFile(path, value + "\n", { mode: 0o600 });

  return path;
}

async function jsHost() {
  const examples = await temporary("mori-js-");
  await NodeFs.writeFile(
    NodePath.join(examples, "a.js"),
    "// @cell seed\nconst seed = 1;\n",
  );
  const token = "test-host-token";
  const tokenFile = await credential("token", token);
  const host = await launch(
    [
      "serve",
      "js",
      examples,
      "--port",
      "0",
      "--token-file",
      tokenFile,
      "--no-discovery",
    ],
    /api +(http:\S+).*\n[\s\S]*Ctrl-C to stop/,
  );
  const url = host.match[1] ?? "";
  const session = new Session.HostSession(Session.connect({ url, token }));

  try {
    const notebook = [...(await session.ready).notebooks.keys()][0];

    if (notebook === undefined) {
      throw new Error("Expected a notebook in the JavaScript catalog");
    }

    return { host, url, token, tokenFile, notebook, directory: examples };
  } finally {
    session.close();
  }
}

describe("mori usage", () => {
  it.each([
    { args: ["inspect", "--no-run"], reason: "Unrecognized flag: --no-run" },
    {
      args: ["query", "n", "SELECT 1", "--start"],
      reason: "Unrecognized flag: --start",
    },
    {
      args: ["serve", "js", ".", "--read-write"],
      reason: "Unrecognized flag: --read-write",
    },
    {
      args: ["serve", "sql", ".", "--on-cell-change", "lazy"],
      reason: "Unrecognized flag: --on-cell-change",
    },
    { args: ["demo", "a", "b"], reason: 'Unexpected positional argument: "b"' },
    {
      args: ["hosts", "--url", "invalid"],
      reason: "--url takes a host's http or https URL",
    },
  ])("rejects $args", async ({ args, reason }) => {
    const run = await spawn(args);
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain(reason);
  });

  it("prints the host token on explicit request", async () => {
    const notebooks = await temporary("mori-js-");
    const tokenFile = await credential("token", "requested-test-token");
    const run = await launch(
      [
        "serve",
        "js",
        notebooks,
        "--port",
        "0",
        "--token-file",
        tokenFile,
        "--print-token",
        "--no-discovery",
      ],
      /token +requested-test-token/,
    );

    expect(run.stderr()).toBe("");
  });

  it("tells a direct caller when the token was refused", async () => {
    const { host, url, notebook, token, tokenFile } = await jsHost();
    expect(host.output()).not.toContain(token);
    const denied = await spawn(["inspect", notebook, "--url", url]);
    expect(await denied.exited).toBe(1);
    expect(denied.stderr()).toContain("refused the token");
    const authorized = await spawn([
      "inspect",
      notebook,
      "--url",
      url,
      "--token-file",
      tokenFile,
    ]);
    expect(await authorized.exited).toBe(0);
    expect(authorized.output()).toContain("a.js");
  });
});

/** The id of the first notebook a host lists. */
async function firstNotebook(url: string, token: string) {
  const catalog = new Session.HostSession(Session.connect({ url, token }));
  try {
    const notebook = [...(await catalog.ready).notebooks.keys()][0];
    if (notebook === undefined) {
      throw new Error("Expected a notebook in the catalog");
    }
    return notebook;
  } finally {
    catalog.close();
  }
}

/** A notebook's cell ids and document version, which an edit changes. */
async function documentOf(url: string, token: string, notebook: string) {
  const session = new Session.NotebookSession(
    Session.connect({ url, token }).notebook(notebook),
  );
  try {
    const state = await session.ready;
    return { cells: [...state.cells.keys()], version: state.document?.version };
  } finally {
    session.close();
  }
}

async function sqlHost() {
  const sources = await temporary("mori-sql-");
  await NodeFs.writeFile(NodePath.join(sources, "items.csv"), "id,item\n7,paper\n");
  const token = "sql-test-token";
  const tokenFile = await credential("sql-token", token);
  const host = await launch(
    [
      "serve",
      "sql",
      sources,
      "--port",
      "0",
      "--token-file",
      tokenFile,
      "--no-discovery",
    ],
    /api +(http:\S+)/,
  );
  const url = host.match[1] ?? "";
  const notebook = await firstNotebook(url, token);
  return { url, token, tokenFile, notebook };
}

it("mori audit reports without writing until --patch requests a summary", async () => {
  const { url, token, tokenFile, notebook } = await sqlHost();
  const before = await documentOf(url, token, notebook);
  const args = ["audit", notebook, "--no-run", "--url", url, "--token-file", tokenFile];
  const report = await spawn(args);
  expect(await report.exited, report.output()).toBe(0);
  expect(await documentOf(url, token, notebook)).toEqual(before);

  const patched = await spawn([...args, "--patch"]);
  expect(await patched.exited, patched.output()).toBe(0);
  expect(patched.output()).toContain("Wrote mori_audit");
  const session = new Session.NotebookSession(
    Session.connect({ url, token }).notebook(notebook),
  );
  try {
    const state = await session.ready;
    const cell = state.cells.get("mori_audit");
    expect(cell?.code).toContain("## mori audit");
    await Effect.runPromise(
      Session.readyRuntime(session, { start: true, timeout: 30_000 }),
    );
    const run = await session.client.run({ cells: [{ id: "mori_audit" }] });
    if (!run.ok) {
      throw new Error(run.problem.title);
    }
    expect((await session.settled(run.data.id)).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  } finally {
    session.close();
  }
}, 60_000);

describe("mori query", () => {
  it("exits with an error when the query cell fails", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    const query = await spawn([
      "query",
      notebook,
      'throw new Error("broken")',
      "--url",
      url,
      "--token-file",
      tokenFile,
    ]);
    expect(await query.exited).toBe(1);
    expect(query.output()).toContain("broken");
    expect(query.stderr()).toContain("The scratch query did not succeed.");
  }, 60_000);

  it("refuses --no-start before editing a notebook without a runtime", async () => {
    const { url, tokenFile, token, notebook } = await jsHost();
    const query = await spawn([
      "query",
      notebook,
      "2 + 3",
      "--no-start",
      "--url",
      url,
      "--token-file",
      tokenFile,
    ]);
    expect(await query.exited).toBe(1);
    expect(query.stderr()).toContain("The document has no running runtime");

    const session = new Session.NotebookSession(
      Session.connect({ url, token }).notebook(notebook),
    );
    try {
      expect([...(await session.ready).cells.keys()]).toEqual(["seed"]);
    } finally {
      session.close();
    }
  });

  it("writes bare SQL under the SQL marker in a composite notebook", async () => {
    const examples = await temporary("mori-compose-");
    await FileHost.examples(examples, composeExamples);
    const token = "compose-test-token";
    const tokenFile = await credential("compose-token", token);
    const host = await launch(
      [
        "serve",
        "compose",
        examples,
        "--port",
        "0",
        "--token-file",
        tokenFile,
        "--no-discovery",
      ],
      /api +(http:\S+)/,
    );
    const url = host.match[1] ?? "";
    const catalog = new Session.HostSession(Session.connect({ url, token }));
    try {
      const notebook = [...(await catalog.ready).notebooks.values()].find(
        (entry) => entry.path === "fireflies.mori",
      )?.id;

      if (notebook === undefined) {
        throw new Error("Expected a notebook in the composite catalog");
      }

      const query = await spawn([
        "query",
        notebook,
        "SELECT 'forty two' AS answer",
        "--url",
        url,
        "--token-file",
        tokenFile,
      ]);
      expect(await query.exited, query.output()).toBe(0);
      // A value no timing or count line prints, so only the query's result matches.
      expect(query.output()).toContain("forty two");

      const session = new Session.NotebookSession(
        Session.connect({ url, token }).notebook(notebook),
      );

      try {
        expect((await session.ready).cells.get("mori_query")?.code).toBe(
          "%%sql\nSELECT 'forty two' AS answer",
        );
      } finally {
        session.close();
      }
    } finally {
      catalog.close();
    }
  }, 60_000);

  it("prints a long result whole to a reader that falls behind", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    // The command would end long before its reader starts.
    const query = NodeChild.spawn(
      "sh",
      [
        "-c",
        '"$@" | (sleep 3; cat)',
        "sh",
        "bun",
        main,
        "query",
        notebook,
        '"x".repeat(400_000) + "end of output"',
        "--url",
        url,
        "--token-file",
        tokenFile,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    running.add(query);
    const output = await text(query.stdout);
    expect(output.length).toBeGreaterThan(400_000);
    expect(output).toContain("end of output");
  });

  it("prints the whole query result and retires its cell's preview after a rerun", async () => {
    const { url, tokenFile, token, notebook } = await jsHost();
    const args = ["--cell", "mori_query", "--url", url, "--token-file", tokenFile];
    const data = "🌱".repeat(6000) + "end of output";
    const query = await spawn([
      "query",
      notebook,
      '"🌱".repeat(6000) + "end of output"',
      ...args,
    ]);
    expect(await query.exited, query.stderr()).toBe(0);
    expect(query.output()).toContain(data);

    const session = new Session.NotebookSession(
      Session.connect({ url, token }).notebook(notebook),
    );

    try {
      const state = await session.ready;
      const preview = [...Session.previews(state).values()][0];
      if (preview === undefined) {
        throw new Error("Expected a bounded output preview in the notebook stream");
      }

      expect(preview.bytes).toBe(Buffer.byteLength(data, "utf8"));
      const short = await spawn(["query", notebook, '"short output"', ...args]);
      expect(await short.exited).toBe(0);
      expect(short.output()).toContain("short output");
      const old = await Effect.runPromise(
        session.client.readOutput(preview.id, preview.revision).pipe(Effect.result),
      );
      expect(old).toMatchObject({ _tag: "Failure", failure: { status: 404 } });
    } finally {
      session.close();
    }
  }, 60_000);

  it("runs SQL on the SQL host as a scratch execution that leaves the document", async () => {
    const { url, token, tokenFile, notebook } = await sqlHost();
    const before = await documentOf(url, token, notebook);

    const query = await spawn([
      "query",
      notebook,
      "SELECT 40 + 2 AS answer",
      "--url",
      url,
      "--token-file",
      tokenFile,
    ]);
    expect(await query.exited, query.output()).toBe(0);
    expect(query.output()).toMatch(/\b42\b/);
    expect(await documentOf(url, token, notebook)).toEqual(before);
  }, 60_000);

  it.skipIf(!checkout)(
    "runs Python and SQL on stock marimo as scratch and retains SQL on request",
    async () => {
      const notebooks = await temporary("mori-stock-");
      await NodeFs.writeFile(
        NodePath.join(notebooks, "budget.py"),
        [
          "import marimo",
          "",
          "app = marimo.App()",
          "",
          "",
          "@app.cell",
          "def total():",
          "    total = 40",
          "    return (total,)",
          "",
          "",
          'if __name__ == "__main__":',
          "    app.run()",
          "",
        ].join("\n"),
      );
      const scope = await Effect.runPromise(Scope.make());
      try {
        const server = await Effect.runPromise(
          Marimo.serve({ checkout: checkout ?? "", notebooks, state: notebooks }).pipe(
            Scope.provide(scope),
          ),
        );
        const tokenFile = await credential("marimo-token", server.token);
        const notebook = await firstNotebook(server.url, server.token);
        const args = ["--url", server.url, "--token-file", tokenFile];
        const session = new Session.NotebookSession(
          Session.connect({ url: server.url, token: server.token }).notebook(notebook),
        );
        try {
          const state = await session.ready;
          expect(state.syntax).toBeNull();
          expect(state.configuration).not.toBeNull();
        } finally {
          session.close();
        }
        const before = await documentOf(server.url, server.token, notebook);

        const query = await spawn(["query", notebook, "sum([40, 2])", ...args]);
        expect(await query.exited, query.output()).toBe(0);
        expect(query.output()).toMatch(/\b42\b/);
        const sql = await spawn([
          "query",
          notebook,
          "SELECT 81 + 36 AS answer",
          ...args,
        ]);
        expect(await sql.exited, sql.output()).toBe(0);
        expect(sql.output()).toMatch(/\b117\b/);
        expect(await documentOf(server.url, server.token, notebook)).toEqual(before);
        const retained = await spawn([
          "query",
          notebook,
          "SELECT 27 * 15 AS answer",
          "--cell",
          "answer",
          ...args,
        ]);
        expect(await retained.exited, retained.output()).toBe(0);
        expect(retained.output()).toMatch(/\b405\b/);
        expect((await documentOf(server.url, server.token, notebook)).cells).toContain(
          "answer",
        );
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
    },
    180_000,
  );

  it("preserves output lines while removing terminal control characters", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    const query = await spawn([
      "query",
      notebook,
      String.raw`console.log("first\u0007\nsecond"); "third\u0000\nfourth"`,
      "--url",
      url,
      "--token-file",
      tokenFile,
    ]);
    expect(await query.exited).toBe(0);
    expect(query.output()).toContain("first\nsecond");
    expect(query.output()).toContain("third\nfourth");
  }, 60_000);
});

describe("mori examples", () => {
  it("finishes the folder under way when a signal stops it", async () => {
    const run = await spawn(["examples", "examples"]);
    const folder = NodePath.join(run.cwd, "examples");
    const hidden = async () =>
      (await NodeFs.readdir(folder).catch(() => [])).filter((name) =>
        name.startsWith("."),
      );
    // The SQL databases take longest, so the signal lands while they are staged.
    await expect.poll(hidden, { timeout: 20_000, interval: 10 }).not.toEqual([]);
    run.child.kill("SIGTERM");
    await run.exited;
    expect(await hidden()).toEqual([]);
  });
});

describe("mori agent", () => {
  it("says that a file changed again since the last question, and offers a way out", async () => {
    const { url, tokenFile, notebook, directory } = await jsHost();
    const file = NodePath.join(directory, "a.js");
    const call = async (
      tool: string,
      input: { readonly decisions?: { readonly file: string | undefined } },
    ) => {
      const run = await spawn([
        "agent",
        "--url",
        url,
        "--token-file",
        tokenFile,
        tool,
        JSON.stringify({ host: "direct", notebook, ...input }),
      ]);
      const code = await run.exited;

      return { code, output: run.output(), stderr: run.stderr() };
    };
    const refusal = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          problem: Schema.Struct({ detail: Schema.String }),
          current: Schema.Array(
            Schema.Struct({
              options: Schema.Array(
                Schema.Struct({ id: Schema.String, label: Schema.String }),
              ),
            }),
          ),
        }),
      ),
    );
    const writes = (value: number) =>
      NodeFs.writeFile(file, `// @cell seed\nconst seed = ${value};\n`);

    await writes(2);
    const asked = refusal((await call("notebook_save", {})).stderr);
    await writes(3);
    const late = refusal(
      (
        await call("notebook_save", {
          decisions: { file: asked.current[0]?.options.at(-1)?.id },
        })
      ).stderr,
    );
    expect(late.problem.detail).toMatch(/changed again at \d\d:\d\d:\d\d/);
    const way = late.current[0]?.options.find(
      ({ label }) => label === "Save over whatever is there, unseen",
    );

    await writes(4);
    const saved = await call("notebook_save", { decisions: { file: way?.id } });
    expect(saved.code, saved.output).toBe(0);
    expect(await NodeFs.readFile(file, "utf8")).toContain("const seed = 1;");
  }, 60_000);

  it("shuts down on a signal and reports it in its status", async () => {
    // A host that accepts the call's stream and never says anything.
    const asked = Promise.withResolvers<void>();
    const silent = NodeHttp.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      asked.resolve();
    });
    await new Promise<void>((resolve) => {
      silent.listen(0, "127.0.0.1", () => resolve());
    });
    const address = silent.address();

    try {
      if (address === null || typeof address === "string") {
        throw new Error("Expected a TCP address");
      }
      const url = `http://127.0.0.1:${address.port}`;
      const run = await spawn(["agent", "--url", url, "catalog"]);
      await asked.promise;
      run.child.kill("SIGTERM");
      // A process that the signal ended itself has no status.
      expect(await run.exited).toBe(143);
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });
});

describe("mori watch", () => {
  it("ends once nobody reads its output", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    const watch = NodeChild.spawn(
      "sh",
      [
        "-c",
        '"$@" | head -n 1',
        "sh",
        "bun",
        main,
        "watch",
        "--url",
        url,
        "--token-file",
        tokenFile,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    running.add(watch);
    const output = text(watch.stdout);
    const ended = new Promise((resolve) => {
      watch.on("exit", resolve);
    });
    // Each query is an event that the command tries to print.
    const query = setInterval(() => {
      void spawn(["query", notebook, "1 + 1", "--url", url, "--token-file", tokenFile]);
    }, 1000);
    await ended.finally(() => clearInterval(query));
    expect(await output).toContain("Ctrl-C to stop");
  }, 20_000);
  it("exits successfully on operator shutdown", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    const run = await launch(
      ["watch", notebook, "--url", url, "--token-file", tokenFile],
      /Ctrl-C to stop/,
    );
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
    expect(run.stderr()).toBe("");
  });

  it("reports a terminal notebook stream refusal on stderr", async () => {
    const { url, tokenFile, notebook } = await jsHost();
    const proxy = NodeHttp.createServer((request, response) => {
      if (request.url?.startsWith("/api/marimo/v1/events")) {
        const catalog = NodeHttp.get(
          new URL(request.url, url),
          { headers: { ...request.headers, host: new URL(url).host } },
          (source) => {
            response.writeHead(source.statusCode ?? 502, source.headers);
            source.pipe(response);
            response.on("close", () => source.destroy());
          },
        );
        catalog.on("error", () => response.destroy());

        return;
      }

      response.writeHead(403).end();
    });

    try {
      const { promise, resolve } = Promise.withResolvers<void>();
      proxy.listen(0, "127.0.0.1", resolve);
      await promise;
      const address = proxy.address();

      if (address === null || typeof address === "string") {
        throw new Error("Expected a loopback port for the test proxy");
      }

      const run = await spawn([
        "watch",
        notebook,
        "--url",
        `http://127.0.0.1:${address.port}`,
        "--token-file",
        tokenFile,
      ]);
      expect(await run.exited).toBe(1);
      expect(run.stderr()).toContain(
        "The stream stopped: Event stream returned HTTP 403",
      );
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
      });
    }
  });
});

describe("mori web", () => {
  it("requires a regular file for a launch key", async () => {
    const path = await credential("key", "test-launch-key");
    const link = path + "-link";
    await NodeFs.symlink(path, link);
    const run = await spawn([
      "web",
      "--port",
      "0",
      "--key-file",
      link,
      "--web",
      await webBuild(),
    ]);
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain("Could not open the credential file for --key-file");
  });

  it("keeps the launch key out of ordinary startup output", async () => {
    const key = "test-launch-key";
    const keyFile = await credential("key", key);
    const web = await webBuild();
    const run = await launch(
      ["web", "--port", "0", "--key-file", keyFile, "--web", web, "--no-discovery"],
      /web +(http:\/\/127\.0\.0\.1:\d+).*\n[\s\S]*Ctrl-C to stop/,
    );
    expect(run.output()).not.toContain(key);
    expect(run.output()).toContain("--print-launch-link");
  });

  it("refuses to start without a built web app", async () => {
    const empty = await temporary("mori-web-");
    const run = await spawn(["web", "--port", "0", "--web", empty]);
    expect(await run.exited).toBe(1);
    expect(run.output()).toContain(`No index.html in ${empty}`);
  });
});

const processes = async () => {
  const { stdout } = await NodeUtil.promisify(NodeChild.execFile)("ps", [
    "-axo",
    "pid=,ppid=,pgid=,stat=",
  ]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, group, state] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        parent: Number(parent),
        group: Number(group),
        state,
      };
    })
    .filter((row) => !row.state?.startsWith("Z"));
};

describe("mori demo", () => {
  it("describes gateway scanning and demo record publication in help", async () => {
    const run = await spawn(["demo", "--help"]);
    expect(await run.exited).toBe(0);
    expect(run.output()).toContain(
      "the gateway from scanning for hosts. Demo hosts still publish records.",
    );
  });

  it.skipIf(!process.env.MARIMO_CHECKOUT)(
    "lists a mori notebook with a ready runtime in marimo pair list",
    async () => {
      const root = await temporary("mori-pair-");
      await FileHost.examples(root, Lua.examples);
      const run = await spawn(["serve", "lua", root, "--port", "0"]);
      await expect
        .poll(() => records(run.stateDir), { timeout: 30_000 })
        .toHaveLength(1);
      const [record] = await Array.fromAsync(discoverHosts({ stateDir: run.stateDir }));
      let started: { readonly id: string; readonly path: string | null } | undefined;
      if (record === undefined) {
        throw new Error("Missing the Lua host's record");
      }
      const host = new Session.HostSession(
        Session.connect({ url: record.url, token: record.token }),
      );
      try {
        const catalog = await host.waitFor(
          (state) => state.phase === "live" && state.notebooks.size > 0,
        );
        const [notebook] = catalog.notebooks.values();
        if (notebook === undefined) {
          throw new Error("The Lua host lists no notebook");
        }
        started = notebook;
        const session = new Session.NotebookSession(
          Session.connect({ url: record.url, token: record.token }).notebook(
            notebook.id,
          ),
        );
        try {
          await Effect.runPromise(Session.readyRuntime(session));
        } finally {
          session.close();
        }
      } finally {
        host.close();
      }

      // pair reads the catalog through local discovery and lists notebooks whose
      // runtime is ready, with their absolute paths.
      const listed = NodeChild.spawnSync(
        "uv",
        [
          "run",
          "--no-sync",
          "--project",
          process.env.MARIMO_CHECKOUT ?? "",
          "marimo",
          "pair",
          "list",
        ],
        { env: { ...process.env, XDG_STATE_HOME: run.cwd }, encoding: "utf8" },
      );
      expect(listed.status, listed.stderr).toBe(0);
      const listing = Schema.decodeUnknownSync(
        Schema.fromJsonString(
          Schema.Struct({
            notebooks: Schema.Array(
              Schema.Struct({ id: Schema.String, path: Schema.NullOr(Schema.String) }),
            ),
            warnings: Schema.Array(Schema.String),
          }),
        ),
      )(listed.stdout);
      expect(listing.warnings).toEqual([]);
      expect(listing.notebooks).toEqual([
        {
          id: started?.id,
          path: NodePath.join(await NodeFs.realpath(root), started?.path ?? ""),
        },
      ]);
    },
    60_000,
  );

  it.skipIf(!process.env.MARIMO_CHECKOUT)(
    "starts private Python on notebook use and reaps both marimo process groups when the demo dies",
    async () => {
      const run = await spawn([
        "demo",
        "--port",
        "0",
        "--marimo",
        process.env.MARIMO_CHECKOUT ?? "",
        "--no-discovery",
        "--web",
        await webBuild(),
      ]);
      await expect
        .poll(() => run.output().includes("Ctrl-C to stop"), { timeout: 60_000 })
        .toBe(true);
      const groupsOf = (rows: Awaited<ReturnType<typeof processes>>) => {
        const supervisors = new Set(
          rows.filter((row) => row.parent === run.child.pid).map((row) => row.pid),
        );
        return rows
          .filter((row) => supervisors.has(row.parent) && row.pid === row.group)
          .map((row) => row.group);
      };
      const catalogRecord = (
        await Array.fromAsync(discoverHosts({ stateDir: run.stateDir }))
      ).find((record) => record.name === "mori-compose");
      if (!catalogRecord) {
        throw new Error("Missing composite host record");
      }
      const host = new Session.HostSession(
        Session.connect({
          url: catalogRecord.url,
          token: catalogRecord.token,
        }),
      );
      try {
        const catalog = await host.waitFor(
          (s) =>
            s.phase === "live" &&
            [...s.notebooks.values()].some(
              (nb) =>
                nb.path === "members.mori" &&
                s.composites.get(nb.id)?.engines.includes("python") === true,
            ),
        );
        expect(groupsOf(await processes())).toHaveLength(1);
        const members = [...catalog.notebooks.values()].find(
          (nb) => nb.path === "members.mori",
        );
        if (members === undefined) {
          throw new Error("Missing members notebook");
        }
        const notebook = host.notebook(members.id);
        try {
          await notebook.waitFor((s) => s.analysis !== null, 30_000);
        } finally {
          notebook.close();
        }
      } finally {
        host.close();
      }
      const before = await processes();
      const supervisors = new Set(
        before.filter((row) => row.parent === run.child.pid).map((row) => row.pid),
      );
      const groups = groupsOf(before);
      expect(groups).toHaveLength(2);
      expect(
        groups.every((group) =>
          before.some((row) => row.group === group && row.pid !== group),
        ),
      ).toBe(true);
      const descendants = new Set<number>();
      const pending = [...supervisors];
      for (const pid of pending) {
        descendants.add(pid);
        pending.push(
          ...before.filter((row) => row.parent === pid).map((row) => row.pid),
        );
      }
      const surviving = async () =>
        (await processes()).filter(
          (row) => descendants.has(row.pid) || groups.includes(row.group),
        );
      run.child.kill("SIGKILL");
      await run.exited;
      await expect
        .poll(surviving, { timeout: 15_000 })
        .toEqual([])
        .catch(async (error: unknown) => {
          for (const { pid } of await surviving()) {
            process.kill(pid, "SIGKILL");
          }
          throw error;
        });
    },
    85_000,
  );

  it("starts when an example fails, and says which one and why", async () => {
    const examples = NodePath.join(await temporary("mori-demo-broken-"), "examples");
    await (
      await spawn(["examples", examples])
    ).exited;
    await NodeFs.writeFile(
      NodePath.join(examples, "js/pricing.js"),
      '// @cell growth\nthrow new Error("no growth this year");\n\n// @cell churn\nconst churn = 1;\n\n// @cell months\nconst months = 1;\n\n// @cell economics\nconst economics = 1;\n',
    );
    const run = await launch(
      ["demo", examples, "--port", "0", "--no-discovery", "--web", await webBuild()],
      /Done running the documents that others link to/,
    );

    expect(run.output()).toMatch(
      /pricing\.js did not run: growth failed with .*no growth this year.*\. Required by members\.mori/,
    );
  }, 85_000);

  it.skipIf(!process.env.MARIMO_CHECKOUT)(
    "runs the seeded membership and checkout chain through a demo directory alias",
    async () => {
      const workspace = await temporary("mori-demo-alias-");
      const alias = NodePath.join(workspace, "alias");
      const root = NodePath.join(workspace, "real");
      await NodeFs.mkdir(root);
      await NodeFs.symlink(root, alias, "dir");
      const run = await launch(
        [
          "demo",
          NodePath.join(alias, "examples"),
          "--port",
          "0",
          "--no-discovery",
          "--marimo",
          process.env.MARIMO_CHECKOUT ?? "",
          "--web",
          await webBuild(),
        ],
        /Ctrl-C to stop/,
      );
      const record = (
        await Array.fromAsync(discoverHosts({ stateDir: run.stateDir }))
      ).find((host) => host.name === "mori-compose");
      if (!record) {
        throw new Error("Missing composite host record");
      }
      const host = new Session.HostSession(
        Session.connect({ url: record.url, token: record.token }),
      );
      try {
        for (const path of ["members.mori", "checkout.mori"]) {
          const notebook = await notebookAt(host, path);
          // checkout.mori asks for the hourly cost of a till once.
          const answered = new Set<string>();
          const answer = notebook.subscribe(() => {
            const { state } = notebook;
            for (const input of state.inputs.values()) {
              if (input.status === "pending" && !answered.has(input.id)) {
                answered.add(input.id);
                void notebook.client.input(input.id, { value: "31" });
              }
            }
          });
          try {
            await Effect.runPromise(
              Session.readyRuntime(notebook, { timeout: 30_000 }),
            );
            const cells = Session.cells(notebook.state).map(({ id, etag }) => ({
              id,
              etag,
            }));
            const submitted = await notebook.client.run({ cells });
            if (!submitted.ok) {
              throw new Error(submitted.problem.title);
            }
            expect(
              (await notebook.settled(submitted.data.id, 60_000)).state,
            ).toMatchObject({
              outcome: { kind: "succeeded" },
            });
            if (path === "checkout.mori") {
              const html = [...notebook.state.outputs.values()].find(
                (o) =>
                  o.media?.mimetype === "text/html" &&
                  o.media.data.includes("member pickups"),
              )?.media?.data;
              expect(html).toContain("<strong>6.9 min</strong>");
              expect(html).toContain("<strong>6.4</strong> member pickups");
              expect(html).toContain("<strong>5 tills</strong>");
              expect(html).toContain("$155 an hour");
            }
          } finally {
            answer();
            notebook.close();
          }
        }
      } finally {
        host.close();
      }
    },
    120_000,
  );

  it("runs the seeded bike map without a marimo checkout", async () => {
    const run = await launch(
      [
        "demo",
        await temporary("mori-demo-rides-"),
        "--port",
        "0",
        "--no-discovery",
        "--web",
        await webBuild(),
      ],
      /Ctrl-C to stop/,
    );
    const record = (
      await Array.fromAsync(discoverHosts({ stateDir: run.stateDir }))
    ).find((host) => host.name === "mori-compose");
    if (!record) {
      throw new Error("Missing composite host record");
    }
    const host = new Session.HostSession(
      Session.connect({ url: record.url, token: record.token }),
    );
    try {
      const notebook = await notebookAt(host, "rides.mori");
      try {
        await Effect.runPromise(Session.readyRuntime(notebook, { timeout: 30_000 }));
        const cells = Session.cells(notebook.state).map(({ id, etag }) => ({
          id,
          etag,
        }));
        const submitted = await notebook.client.run({ cells });
        if (!submitted.ok) {
          throw new Error(submitted.problem.title);
        }
        expect((await notebook.settled(submitted.data.id, 60_000)).state).toMatchObject(
          {
            outcome: { kind: "succeeded" },
          },
        );
        const map = [...notebook.state.outputs.values()].find(
          (o) =>
            o.media?.mimetype === "image/svg+xml" && o.media.data.includes("Riverton"),
        )?.media?.data;
        expect(map).toContain("<title>Riverton at 08:00 on Monday 2 June</title>");
      } finally {
        notebook.close();
      }
    } finally {
      host.close();
    }
  }, 120_000);

  it("reopens edited examples and identifies links that need the missing pricing notebook", async () => {
    const workspace = await temporary("mori-edited-demo-");
    const examples = await spawn(["examples", workspace]);
    expect(await examples.exited).toBe(0);
    const js = NodePath.join(workspace, "js");
    await NodeFs.rename(
      NodePath.join(js, "pricing.js"),
      NodePath.join(js, "custom.js"),
    );
    const run = await launch(
      ["demo", workspace, "--port", "0", "--no-discovery", "--web", await webBuild()],
      /Ctrl-C to stop/,
    );
    expect(run.output()).toMatch(
      /Missing .*pricing\.js.*members\.mori.*checkout\.mori/,
    );
    const record = (
      await Array.fromAsync(discoverHosts({ stateDir: run.stateDir }))
    ).find((host) => host.name === "mori-js");
    if (!record) {
      throw new Error("Missing JavaScript host record");
    }
    const host = new Session.HostSession(
      Session.connect({ url: record.url, token: record.token }),
    );
    try {
      const notebook = await notebookAt(host, "custom.js");
      try {
        expect((await runCell(notebook, "growth")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
      } finally {
        notebook.close();
      }
    } finally {
      host.close();
    }
  }, 60_000);

  it("names the missing uv executable when starting a Python demo", async () => {
    const bin = await temporary("mori-demo-bin-");
    const { stdout } = await NodeUtil.promisify(NodeChild.execFile)("bun", [
      "-p",
      "process.execPath",
    ]);
    await NodeFs.symlink(stdout.trim(), NodePath.join(bin, "bun"));
    await NodeFs.symlink(process.execPath, NodePath.join(bin, "node"));
    const run = await spawn(
      ["demo", "--port", "0", "--marimo", ".", "--web", await webBuild()],
      { PATH: bin },
    );
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toMatch(/(?:spawn uv|not found[^\n]*uv)/i);
  }, 30_000);

  it("reports an older Node.js before writing examples", async () => {
    const bin = await temporary("mori-node-bin-");
    await NodeFs.writeFile(NodePath.join(bin, "node"), "#!/bin/sh\necho v24.15.0\n", {
      mode: 0o700,
    });
    const web = await webBuild();
    const run = await spawn(["demo", "--port", "0", "--web", web], {
      PATH: [bin, process.env.PATH ?? ""].join(NodePath.delimiter),
    });
    expect(await run.exited).toBe(1);
    expect(run.stderr()).toContain("SQLite requires Node.js 24.16+");
    expect(run.stderr()).toContain("Found v24.15.0");
    await expect(
      NodeFs.stat(NodePath.join(run.cwd, "mori-examples")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("serves the example hosts in the web app and stops them on SIGTERM", async () => {
    const web = await webBuild();
    const key = await credential("key", "demo-key");
    const github = await GitHub.serve();
    const run = await launch(
      [
        "demo",
        "examples",
        "--port",
        "0",
        "--key-file",
        key,
        "--print-launch-link",
        "--no-discovery",
        "--web",
        web,
        "--variable",
        `github=${github.url}`,
      ],
      /web +(http:\/\/127\.0\.0\.1:\d+)\/#key=demo-key/,
    );
    // Startup is over once the launch link shows, so the recording is complete.
    await github.close();
    const origin = run.match[1] ?? "";
    expect(await records(run.stateDir)).toEqual([
      "mori-compose",
      "mori-cpp",
      "mori-hurl",
      "mori-js",
      "mori-lua",
      "mori-malloy",
      ...(mojo ? ["mori-mojo"] : []),
      "mori-r",
      "mori-sql",
    ]);

    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, authorization: "Bearer demo-key" },
    });
    const { token } = decodeSession(await session.json());
    const hosts = await fetch(`${origin}/api/hosts`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await hosts.json()).toMatchObject([
      { id: "sql", engine: "sql", source: "managed" },
      { id: "js", engine: "js", source: "managed" },
      { id: "cpp", engine: "cpp", source: "managed" },
      ...(mojo ? [{ id: "mojo", engine: "mojo", source: "managed" }] : []),
      { id: "lua", engine: "lua", source: "managed" },
      { id: "malloy", engine: "malloy", source: "managed" },
      { id: "hurl", engine: "hurl", source: "managed" },
      { id: "r", engine: "r", source: "managed" },
      { id: "compose", engine: "compose", source: "managed" },
    ]);
    const files = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "js"));
    expect(files.toSorted()).toEqual(["automata.js", "orbits.js", "pricing.js"]);
    const cpp = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "cpp"));
    expect(cpp.toSorted()).toEqual(["julia.cpp", "savings.cpp"]);
    const written = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "mojo"));
    expect(written.toSorted()).toEqual(["basics.mojo", "tables.mojo"]);
    const lua = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "lua"));
    expect(lua.toSorted()).toEqual(["automata.lua", "physics.lua"]);
    const hurl = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "hurl"));
    expect(hurl.toSorted()).toEqual(["failures.hurl", "github.hurl", "protocol.hurl"]);
    const r = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "r"));
    expect(r.toSorted()).toEqual(["ab_experiment.R", "fuel_economy.R"]);
    // Startup runs the protocol tour, which deletes the document it made, and never
    // calls GitHub.
    expect(github.requests).toEqual([]);
    const malloy = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "malloy"), {
      recursive: true,
    });
    expect(malloy.toSorted()).toEqual([
      "data",
      "data/customers.parquet",
      "data/orders.parquet",
      "data/products.parquet",
      "models",
      "models/catalog.malloy",
      "models/orders.malloy",
      "shop.malloynb",
    ]);
    const composite = await NodeFs.readdir(
      NodePath.join(run.cwd, "examples", "compose"),
    );
    expect(composite.toSorted()).toEqual([
      "checkout.mori",
      "coffee.mori",
      "conference.mori",
      "deliveries.mori",
      "fireflies.mori",
      "marimo.mori",
      "members.mori",
      "rides.mori",
      "trials.mori",
    ]);

    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
    expect(await records(run.stateDir)).toEqual([]);
  }, 90_000);
});
