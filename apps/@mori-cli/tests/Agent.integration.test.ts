import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTimers from "node:timers/promises";
import * as NodeUrl from "node:url";
import * as AgentTools from "@mori/agent/Tools";
import * as WebMcp from "@mori/agent/WebMcp";
import { Marimo } from "@mori/compose";
import * as Served from "@mori/core/testing/Served";
import * as GitHub from "@mori/hurl/testing/GitHub";
import { implementation as Mojo } from "@mori/mojo/host";
import { Effect, Exit, Schema, Scope } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import * as WebBuild from "../src/WebBuild.ts";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));
const checkout = process.env.MARIMO_CHECKOUT;

let state: string;
let demo: NodeChild.ChildProcess;
/** The recorded GitHub API the demo's GitHub documents read, so no test reaches GitHub. */
let github: GitHub.Served;
const children = new Set<NodeChild.ChildProcess>();

const stop = (child: NodeChild.ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill("SIGTERM");
  });

/** Starts the demo hosts with their records in a private state directory. */
beforeAll(async () => {
  state = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-agent-"));
  github = await GitHub.serve();
  const web = NodePath.join(state, "web");
  await NodeFs.mkdir(web);
  await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>mori</main>");
  demo = NodeChild.spawn(
    "bun",
    [
      main,
      "demo",
      NodePath.join(state, "examples"),
      "--port",
      "0",
      "--no-discovery",
      "--web",
      web,
      "--variable",
      `github=${github.url}`,
      ...(checkout ? ["--marimo", checkout] : []),
    ],
    {
      cwd: state,
      env: {
        ...process.env,
        XDG_STATE_HOME: state,
        MARIMO_CHECKOUT: "",
        GITHUB_TOKEN: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(demo);
  let output = "";
  demo.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  demo.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => {
      if (output.includes("Done running the documents that others link to.")) {
        clearInterval(timer);
        resolve();
      }
    }, 100);
    demo.once("exit", () => {
      clearInterval(timer);
      reject(new Error(`mori demo exited:\n${output}`));
    });
  });
}, 180_000);

afterAll(async () => {
  await Promise.all([...children].map(stop));
  await github?.close();
  await NodeFs.rm(state, { recursive: true, force: true });
}, 30_000);

/** The token in the discovery record of the demo host named `name`. */
async function token(name: string) {
  const directory = NodePath.join(state, "marimo", "hosts-v1");
  const Record = Schema.fromJsonString(
    Schema.Struct({ name: Schema.String, token: Schema.String }),
  );

  for (const file of await NodeFs.readdir(directory)) {
    const record = Schema.decodeUnknownSync(Record)(
      await NodeFs.readFile(NodePath.join(directory, file), "utf8"),
    );

    if (record.name === name) {
      return record.token;
    }
  }
  throw new Error("No record named " + name);
}

/** Runs `mori agent` with the demo's discovery records. */
async function agent(...args: ReadonlyArray<string>) {
  const child = NodeChild.spawn("bun", [main, "agent", ...args], {
    cwd: state,
    env: { ...process.env, XDG_STATE_HOME: state, XDG_CACHE_HOME: state },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on("exit", resolve);
  });
  return { code, stdout, stderr };
}

const Message = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Number),
    method: Schema.optionalKey(Schema.String),
    result: Schema.optionalKey(Schema.Json),
    error: Schema.optionalKey(Schema.Json),
  }),
);
const Initialized = Schema.Struct({ instructions: Schema.String });
const Listed = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.String }),
  ),
});
const ListedSchemas = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      inputSchema: Schema.Record(Schema.String, Schema.Json),
    }),
  ),
});
/** Whether a page binds a field: a workspace fills in its host and notebook. */
const bound = (field: string) => field === "host" || field === "notebook";
const InputFields = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Called = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
  isError: Schema.optionalKey(Schema.Boolean),
});

/** A tool's failure, as every tool reports one. */
const Failed = Schema.Struct({
  problem: Schema.Struct({
    title: Schema.String,
    status: Schema.Number,
    detail: Schema.NullOr(Schema.String),
  }),
  next: Schema.String,
  outcome: Schema.String,
});

/**
 * Spawns `mori mcp` and speaks newline-delimited JSON-RPC to it, as a harness does. It
 * finds the hosts whose records are under `home`, the demo's state by default.
 */
async function mcp(home = state, verbose: NodeJS.ProcessEnv = {}) {
  const child = NodeChild.spawn("bun", [main, "mcp", "--name", "test-agent"], {
    cwd: home,
    env: { ...process.env, XDG_STATE_HOME: home, XDG_CACHE_HOME: home, ...verbose },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  /** Every line of standard output, which must be a message, and what went to stderr. */
  const lines: Array<string> = [];
  let logged = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    logged += chunk;
  });
  const pending = new Map<number, (message: typeof Message.Type) => void>();
  const notified: Array<string> = [];
  let next = 1;
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    const message = Schema.decodeUnknownSync(Message)(line);
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    } else if (message.method !== undefined) {
      notified.push(message.method);
    }
  });
  const request = <S extends Schema.ConstraintDecoder<unknown, never>>(
    schema: S,
    method: string,
    params?: unknown,
  ) =>
    new Promise<S["Type"]>((resolve, reject) => {
      const id = next++;
      pending.set(id, (message) => {
        if (message.error === undefined) {
          resolve(Schema.decodeUnknownSync(schema)(message.result));
        } else {
          reject(new Error(JSON.stringify(message.error)));
        }
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const { instructions } = await request(Initialized, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-harness", version: "1.0.0" },
  });
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
  );
  /** Calls a tool and decodes its JSON result, or its failure. */
  const call = async <S extends Schema.ConstraintDecoder<unknown, never>>(
    schema: S,
    name: string,
    args: Readonly<Record<string, Schema.Json>>,
  ): Promise<S["Type"]> => {
    const result = await request(Called, "tools/call", { name, arguments: args });
    const text = result.content[0]?.text ?? "";
    if (result.isError === true) {
      throw Object.assign(new Error(text), {
        failure: Schema.decodeUnknownSync(Schema.fromJsonString(Failed))(text),
      });
    }
    return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text);
  };
  /** Calls a tool that should fail and decodes its failure. */
  const fail = async (name: string, args: Readonly<Record<string, Schema.Json>>) => {
    const result = await request(Called, "tools/call", { name, arguments: args });
    expect(result.isError).toBe(true);
    return Schema.decodeUnknownSync(Schema.fromJsonString(Failed))(
      result.content[0]?.text ?? "",
    );
  };
  /** Calls a tool and returns its result as the harness receives it, as text. */
  const text = async (name: string, args: Readonly<Record<string, Schema.Json>>) =>
    (await request(Called, "tools/call", { name, arguments: args })).content[0]?.text ??
    "";
  return {
    instructions,
    lines,
    logged: () => logged,
    notified,
    request,
    text,
    listed: () => request(Listed, "tools/list"),
    tools: async () =>
      (await request(Listed, "tools/list")).tools.map((tool) => tool.name),
    call,
    fail,
    close: async () => {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
      children.delete(child);
    },
  };
}

const Catalog = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      notebooks: Schema.Array(
        Schema.Struct({
          path: Schema.NullOr(Schema.String),
          attached: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
});

const Read = Schema.Struct({
  notebook: Schema.Struct({ path: Schema.NullOr(Schema.String) }),
  languages: Schema.Array(Schema.String),
  cells: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      status: Schema.String,
      // A field that would say nothing is left out.
      defines: Schema.optionalKey(Schema.Array(Schema.String)),
      reads: Schema.optionalKey(Schema.Array(Schema.String)),
      parameters: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            value: Schema.Json,
            kind: Schema.String,
          }),
        ),
      ),
      // A cell read in full has its code and etag, and an overview row a line of output.
      code: Schema.optionalKey(Schema.NullOr(Schema.String)),
      etag: Schema.optionalKey(Schema.String),
      output: Schema.optionalKey(Schema.String),
    }),
  ),
  next: Schema.NullOr(Schema.String),
  bindings: Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Json })),
  /** The guidance the agent has not read yet. */
  guide: Schema.NullOr(Schema.String),
  cursor: Schema.NullOr(Schema.String),
});

/** Cells read in full, with the ids of the ones that did not fit. */
const Cells = Schema.Struct({
  cells: Read.fields.cells,
  more: Schema.Array(Schema.String),
  next: Schema.NullOr(Schema.String),
  cursor: Schema.NullOr(Schema.String),
});

/** Reads the cells `cells` names in full, or every cell without it. */
const inFull = (cells?: ReadonlyArray<string>) => ({
  view: cells === undefined ? { kind: "cells" } : { kind: "cells", cells },
});

/** The id of the cell a read lists as declaring the source parameter `name`. */
const declaring = (read: typeof Read.Type, name: string) =>
  read.cells.find((cell) =>
    cell.parameters?.some((parameter) => parameter.name === name),
  )?.id ?? "";

/** What catalog (`guide`) returns. */
const Guided = Schema.Struct({
  sections: Schema.Array(Schema.String),
  text: Schema.String,
});

describe("mori mcp", () => {
  it("keeps standard output to the protocol at the most verbose level", async () => {
    // Nothing listens at the collector's address, so the process has a failure to log.
    const session = await mcp(state, {
      MORI_LOG_LEVEL: "all",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
    });
    try {
      await session.call(Catalog, "catalog", {});
      await expect.poll(session.logged, { timeout: 20_000 }).toContain("exporter");
      await session.listed();
    } finally {
      await session.close();
    }
    expect(session.lines.length).toBeGreaterThanOrEqual(3);
    for (const line of session.lines) {
      expect(Schema.decodeUnknownSync(Message)(line)).toBeDefined();
    }
    // Every line on standard error is one entry.
    for (const line of session.logged().trim().split("\n")) {
      expect(line).toMatch(/^timestamp=\S+ level=[A-Z]+ fiber=/);
    }
  });

  it("lists the hosts and reads a notebook with its guide", async () => {
    const session = await mcp();
    try {
      expect(session.instructions).toContain("`mori-sql`");
      expect(session.instructions).toContain("catalog");
      expect(await session.tools()).toEqual(
        expect.arrayContaining([
          "catalog",
          "notebook_read",
          "data_query",
          "notebook_run",
        ]),
      );

      const catalog = await session.call(Catalog, "catalog", {});
      expect(catalog.hosts.map((host) => host.id)).toEqual(
        expect.arrayContaining([
          "mori-compose",
          "mori-cpp",
          "mori-js",
          "mori-lua",
          "mori-malloy",
          ...(Served.installed(Mojo) ? ["mori-mojo"] : []),
          "mori-r",
          "mori-sql",
        ]),
      );
      const sql = catalog.hosts.find((host) => host.id === "mori-sql");
      expect(sql?.notebooks.map((notebook) => notebook.path)).toContain(
        "ecommerce_analytics.duckdb",
      );

      const read = await session.call(Read, "notebook_read", {
        host: "mori-sql",
        notebook: "ecommerce_analytics.duckdb",
      });
      expect(read.languages).toContain("sql");
      expect(read.cells.find((cell) => cell.name === "since")?.parameters).toEqual([
        { name: "since", value: "2024-01-01", kind: "text" },
      ]);
      expect(read.guide).toContain("## Working with mori notebooks");
      expect(read.guide).toContain("## SQL notebooks on DuckDB and SQLite");
      expect(read.cursor).toEqual(expect.any(String));

      const again = await session.call(Read, "notebook_read", {
        host: "mori-sql",
        notebook: "ecommerce_analytics.duckdb",
      });
      expect(again.guide).toBeNull();
    } finally {
      await session.close();
    }
  }, 60_000);

  it("lists an operation's tool once a host advertises it, and says when that changes", async () => {
    const home = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-tools-"));
    const session = await mcp(home);
    let host: NodeChild.ChildProcess | undefined;
    try {
      expect(await session.tools()).toEqual([
        "catalog",
        "notebook_read",
        "notebook_render",
      ]);

      const root = NodePath.join(home, "lua");
      await NodeFs.mkdir(root);
      host = NodeChild.spawn("bun", [main, "serve", "lua", root, "--port", "0"], {
        cwd: home,
        env: { ...process.env, XDG_STATE_HOME: home },
        stdio: "ignore",
      });
      children.add(host);
      for (
        let attempt = 0;
        attempt < 150 && !session.notified.includes("notifications/tools/list_changed");
        attempt++
      ) {
        await NodeTimers.setTimeout(100);
      }
      expect(session.notified).toContain("notifications/tools/list_changed");
      const tools = await session.tools();
      expect(tools).toEqual(
        expect.arrayContaining([
          "notebook_run",
          "notebook_interact",
          "notebook_edit",
          "runtime_control",
        ]),
      );
      await stop(host);
      children.delete(host);
      host = undefined;
      for (
        let attempt = 0;
        attempt < 150 && (await session.tools()).includes("notebook_run");
        attempt++
      ) {
        await NodeTimers.setTimeout(100);
      }
      expect(await session.tools()).toEqual([
        "catalog",
        "notebook_read",
        "notebook_render",
      ]);
    } finally {
      await session.close();
      if (host !== undefined) {
        await stop(host);
        children.delete(host);
      }
      await NodeFs.rm(home, { recursive: true, force: true });
    }
  }, 60_000);

  it("lists each tool's input schema as a page registers it over WebMCP", async () => {
    const session = await mcp();
    try {
      const { tools } = await session.request(ListedSchemas, "tools/list");
      const toolkit = new Map(Object.entries(AgentTools.toolkit.tools));
      expect(tools.length).toBeLessThanOrEqual(14);
      expect(tools.length).toBeGreaterThanOrEqual(10);
      for (const listed of tools) {
        const tool = toolkit.get(listed.name);
        if (tool === undefined) {
          throw new Error(`${listed.name} is not a toolkit tool`);
        }
        const fields = Schema.decodeUnknownSync(InputFields)(listed.inputSchema);
        const requiredSet = new Set(fields.required ?? []);
        /** MCP's schema without `left` fields, as a page registers it. */
        const without = (left: (field: string) => boolean) => {
          const expected = new Map<string, Schema.Json>(
            Object.entries(listed.inputSchema),
          );
          expected.set(
            "properties",
            Object.fromEntries(
              Object.entries(fields.properties ?? {}).filter(([field]) => !left(field)),
            ),
          );
          if (fields.required !== undefined) {
            expected.set(
              "required",
              fields.required.filter((field) => !left(field)),
            );
          }
          return Object.fromEntries(expected);
        };
        // Only the person in the page answers a save's decisions.
        const personal = (field: string) =>
          listed.name === "notebook_save" && field === "decisions";

        expect(WebMcp.inputOf(tool, undefined).schema, listed.name).toEqual(
          personal("decisions") ? without(personal) : listed.inputSchema,
        );
        expect(
          WebMcp.inputOf(tool, { host: "sql", notebook: "n1" }).schema,
          listed.name,
        ).toEqual(
          without(
            (field) => (bound(field) && requiredSet.has(field)) || personal(field),
          ),
        );
      }
    } finally {
      await session.close();
    }
  }, 60_000);

  it("shows the agent attached to the notebook it reads", async () => {
    const session = await mcp();
    try {
      await session.call(Read, "notebook_read", {
        host: "mori-js",
        notebook: "pricing.js",
      });
      const catalog = await session.call(Catalog, "catalog", { host: "mori-js" });
      const pricing = catalog.hosts[0]?.notebooks.find(
        (notebook) => notebook.path === "pricing.js",
      );
      expect(pricing?.attached).toContain("test-agent");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("discards its reads and resumes from a fresh snapshot when a follow resets", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-js", notebook: "pricing.js" };
      const read = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull(),
      });
      const cell = read.cells[0];
      if (cell === undefined) {
        throw new Error("Expected a cell in pricing.js");
      }

      const followed = await session.call(
        Schema.Struct({ reset: Schema.Boolean, cursor: Schema.String }),
        "notebook_read",
        {
          ...target,
          view: {
            kind: "changes",
            cursor: "a cursor the host never issued",
            timeout_ms: 1000,
          },
        },
      );
      expect(followed.reset).toBe(true);

      const refused = await session.fail("notebook_edit", {
        ...target,
        edit: { kind: "cells", changes: [{ kind: "delete_cell", id: cell.id }] },
      });
      expect(refused.next).toContain("notebook_read");
      const resumed = await session.call(
        Schema.Struct({ cursor: Schema.String }),
        "notebook_read",
        {
          ...target,
          view: { kind: "changes", cursor: followed.cursor, timeout_ms: 500 },
        },
      );
      expect(resumed.cursor).toEqual(expect.any(String));
    } finally {
      await session.close();
    }
  }, 60_000);

  it("answers an unknown notebook with the step that finds it", async () => {
    const session = await mcp();
    try {
      const failed = await session.fail("notebook_read", {
        host: "mori-sql",
        notebook: "missing.duckdb",
      });
      expect(failed.problem.title).toBe("Unknown notebook");
      expect(failed.next).toContain("catalog");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("reads a large notebook as an overview, then the cells it names a page at a time", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-sql", notebook: "ecommerce_analytics.duckdb" };
      await session.call(Ran, "notebook_run", { ...target, cells: ["monthly"] });

      const text = await session.text("notebook_read", target);
      expect(Buffer.byteLength(text)).toBeLessThan(16_000);
      const overview = Schema.decodeUnknownSync(Schema.fromJsonString(Read))(text);
      expect(overview.cells.length).toBeGreaterThan(30);
      expect(overview.cells.every((cell) => cell.code === undefined)).toBe(true);
      expect(overview.next).toContain("cells");
      const monthly = overview.cells.find((cell) => cell.name === "monthly");
      expect(monthly).toMatchObject({ status: "current", defines: ["monthly"] });
      expect(monthly?.reads).toContain("since");
      expect(monthly?.output).toMatch(/^table: \d+ rows × 7 columns \(month, /);

      // An overview shows no code, so it is no read of a cell to replace.
      const unread = await session.fail("notebook_edit", {
        ...target,
        edit: {
          kind: "cells",
          changes: [
            {
              kind: "replace_cell",
              cell: { id: monthly?.id ?? "", code: "monthly = 1" },
            },
          ],
        },
      });
      expect(unread.problem.title).toBe("Read it first");
      expect(unread.next).toContain("cells");

      const named = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull(["monthly"]),
      });
      expect(named.cells.map((cell) => cell.name)).toEqual(["monthly"]);
      expect(named.cells[0]?.code).toContain("analytics.monthly_revenue");

      const first = await session.text("notebook_read", { ...target, ...inFull() });
      expect(Buffer.byteLength(first)).toBeLessThan(20_000);
      const page = Schema.decodeUnknownSync(Schema.fromJsonString(Cells))(first);
      expect(page.more.length).toBeGreaterThan(0);
      expect(page.next).toContain("more");
      const rest = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull([...page.more]),
      });
      expect(rest.cells[0]?.id).toBe(page.more[0]);
      expect(rest.cells.every((cell) => typeof cell.code === "string")).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("says what each output shows in the overview, so similar names read apart", async () => {
    const session = await mcp();
    const Overview = Schema.Struct({
      cells: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          output: Schema.optionalKey(Schema.String),
        }),
      ),
    });
    const outputs = async (host: string, notebook: string) => {
      await session.call(Ran, "notebook_run", { host, notebook });
      const read = await session.call(Overview, "notebook_read", { host, notebook });
      return new Map(read.cells.map((cell) => [cell.name, cell.output]));
    };
    try {
      const pricing = await outputs("mori-js", "pricing.js");
      expect(pricing.get("trend")).toBe(
        "line chart: Monthly recurring revenue and costs, USD",
      );
      expect(pricing.get("forecast")).toBe(
        "table: 36 rows × 8 columns (month, customers, signups, churned, mrr, costs, profit, cash)",
      );
      const shop = await outputs("mori-malloy", "shop.malloynb");
      expect(shop.get("regions")).toBe(
        "table: 4 rows × 4 columns (region, revenue, order_count, by_category)",
      );
      expect(shop.get("regional")).toMatch(/^text: regional source · 9 dimensions/);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("finds a cell by a variable it defines, and names the cell that defines the closest one", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-js", notebook: "pricing.js" };
      const read = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull(["effectiveChurn"]),
      });
      expect(read.cells.map((cell) => cell.name)).toEqual(["economics"]);
      expect(read.cells[0]?.defines).toContain("effectiveChurn");

      const ran = await session.call(Ran, "notebook_run", {
        ...target,
        cells: ["effectiveChurn"],
      });
      expect(ran.run.executions.map((execution) => execution.cell)).toContain(
        "economics",
      );

      const missing = await session.fail("notebook_read", {
        ...target,
        ...inFull(["effectiveChrun"]),
      });
      expect(missing.problem.title).toBe("Unknown cell");
      expect(missing.problem.detail).toContain(
        "`effectiveChurn`, which cell `economics` defines",
      );
      const unrun = await session.fail("notebook_run", {
        ...target,
        cells: ["effectiveChrun"],
      });
      expect(unrun.problem.detail).toContain("which cell `economics` defines");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("lists a database's relations by name, then the ones it names in full", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-sql", notebook: "ecommerce_analytics.duckdb" };
      const Relations = Schema.Struct({
        relations: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            columns: Schema.String,
            reference: Schema.optionalKey(Schema.String),
            revision: Schema.optionalKey(Schema.NullOr(Schema.String)),
          }),
        ),
      });
      const text = await session.text("data_query", {
        ...target,
        source: { kind: "schema" },
      });
      expect(Buffer.byteLength(text)).toBeLessThan(10_000);
      const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Relations))(text);
      const orders = listed.relations.find(
        (relation) => relation.name === "shop.orders",
      );
      expect(orders?.columns).toContain("customer_id, placed_at");
      expect(orders?.reference).toBeUndefined();

      const full = await session.call(Relations, "data_query", {
        ...target,
        source: { kind: "schema", relations: ["orders"] },
      });
      expect(full.relations.map((relation) => relation.name)).toEqual(["shop.orders"]);
      expect(full.relations[0]?.columns).toContain("customer_id INTEGER not null");
      const rows = await session.call(
        Schema.Struct({ rows: Schema.Array(Schema.Json) }),
        "data_query",
        {
          ...target,
          source: {
            kind: "relation",
            reference: full.relations[0]?.reference ?? "",
            revision: full.relations[0]?.revision ?? "",
            query: { kind: "page", offset: 0, limit: 2 },
          },
        },
      );
      expect(rows.rows).toHaveLength(2);

      const unknown = await session.fail("data_query", {
        ...target,
        source: { kind: "schema", relations: ["shipments"] },
      });
      expect(unknown.problem.title).toBe("Unknown relation");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("serves Streamable HTTP MCP to clients that send the token it keeps", async () => {
    const home = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-mcp-"));
    try {
      const first = await mcpHttp(home);
      const file = NodePath.join(home, "mori", "mcp-token");
      const token = (await NodeFs.readFile(file, "utf8")).trim();
      try {
        expect((await NodeFs.stat(file)).mode & 0o777).toBe(0o600);
        expect(first.printed).toContain(file);
        expect(first.printed).not.toContain(token);

        for (const authorization of [undefined, "Bearer nope", `Basic ${token}`]) {
          const refused = await initialize(first.endpoint, authorization);
          expect(refused.status).toBe(401);
          expect(refused.headers.get("www-authenticate")).toBe("Bearer");
          expect(refused.headers.get("mcp-session-id")).toBeNull();
        }
        expect(await foreignHost(first.endpoint, token)).toBe(403);

        const authorization = `Bearer ${token}`;
        const init = await initialize(first.endpoint, authorization);
        expect(init.status).toBe(200);
        const listed = await fetch(first.endpoint, {
          method: "POST",
          headers: {
            authorization,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-session-id": init.headers.get("mcp-session-id") ?? "",
            "mcp-protocol-version": "2025-11-25",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          }),
        });
        expect(listed.status).toBe(200);
        const body = await listed.text();
        expect(body).toContain('"catalog"');
        expect(body).toContain('"notebook_read"');
      } finally {
        await first.close();
      }

      const second = await mcpHttp(home, "--print-token");
      try {
        expect(second.printed).toContain(`token       ${token}`);
        expect((await initialize(second.endpoint, `Bearer ${token}`)).status).toBe(200);
      } finally {
        await second.close();
      }
    } finally {
      await NodeFs.rm(home, { recursive: true, force: true });
    }
  }, 90_000);

  it("takes the MCP token from a private file and refuses one others can read", async () => {
    const home = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-mcp-"));
    const file = NodePath.join(home, "chosen");
    try {
      await NodeFs.writeFile(file, "chosen-token\n", { mode: 0o600 });
      const server = await mcpHttp(home, "--mcp-token-file", file);
      try {
        expect((await initialize(server.endpoint, "Bearer chosen-token")).status).toBe(
          200,
        );
      } finally {
        await server.close();
      }

      await NodeFs.chmod(file, 0o644);
      await expect(mcpHttp(home, "--mcp-token-file", file)).rejects.toThrow(
        /chmod 600/,
      );
    } finally {
      await NodeFs.rm(home, { recursive: true, force: true });
    }
  }, 90_000);
});

/** Starts `mori mcp --http` with its state under `home`, and answers what it printed. */
async function mcpHttp(home: string, ...flags: ReadonlyArray<string>) {
  const child = NodeChild.spawn(
    "bun",
    [main, "mcp", "--http", "--port", "0", "--name", "http-agent", ...flags],
    {
      cwd: home,
      env: { ...process.env, XDG_STATE_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  let printed = "";
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for HTTP MCP: ${printed}`)),
      30_000,
    );
    const collect = (chunk: string) => {
      printed += chunk;
      const match = /listening on (\S+)[\s\S]*claude mcp add/.exec(printed);
      if (match?.[1] !== undefined) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`mori mcp --http exited (${code}): ${printed}`));
    });
  });

  return {
    endpoint,
    printed,
    close: async () => {
      await stop(child);
      children.delete(child);
    },
  };
}

const initialize = (endpoint: string, authorization: string | undefined) => {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  return fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "http-test", version: "0.0.0" },
      },
    }),
  });
};

/** The status of a request that carries the token under another site's `Host`. */
const foreignHost = (endpoint: string, token: string) =>
  new Promise<number | undefined>((resolve, reject) => {
    NodeHttp.request(
      endpoint,
      {
        method: "POST",
        headers: { host: "rebound.example", authorization: `Bearer ${token}` },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    )
      .on("error", reject)
      .end("{}");
  });

/** One execution of a run, as tool results report it. */
const Execution = Schema.Struct({
  cell: Schema.optionalKey(Schema.NullOr(Schema.String)),
  outcome: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.Struct({ text: Schema.NullOr(Schema.String) })),
  line: Schema.optionalKey(Schema.String),
  console: Schema.optionalKey(Schema.String),
  table: Schema.optionalKey(Schema.Struct({ rows: Schema.Number })),
  pending_inputs: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String })),
  ),
});

const Run = Schema.Struct({
  status: Schema.String,
  outcome: Schema.optionalKey(Schema.String),
  executions: Schema.Array(Execution),
  engines: Schema.optionalKey(Schema.Array(Schema.String)),
});

const Ran = Schema.Struct({ run: Run, next: Schema.NullOr(Schema.String) });

const Edited = Schema.Struct({
  cells: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  saved: Schema.Boolean,
  run: Schema.NullOr(Run),
});

const Committed = Schema.Struct({
  binding: Schema.Struct({
    id: Schema.String,
    value: Schema.Json,
    revision: Schema.Number,
  }),
  undo: Schema.Struct({ kind: Schema.String, id: Schema.String, value: Schema.Json }),
  run: Schema.NullOr(Run),
});

/** Stops a notebook's runtime when it has one. */
const stopped = async (
  session: Awaited<ReturnType<typeof mcp>>,
  target: { readonly host: string; readonly notebook: string },
) => {
  const read = await session.call(
    Schema.Struct({ runtime: Schema.NullOr(Schema.Struct({ status: Schema.String })) }),
    "notebook_read",
    target,
  );
  if (read.runtime !== null && read.runtime.status !== "ended") {
    await session.call(Schema.Json, "runtime_control", {
      ...target,
      action: { kind: "stop" },
    });
  }
};

const ran = (run: typeof Run.Type, cell: string) =>
  run.executions.find((execution) => execution.cell === cell);

describe("guides for agents", () => {
  it("keeps first contact short enough to read whole", async () => {
    const session = await mcp();
    try {
      expect(Buffer.byteLength(session.instructions)).toBeLessThan(2048);
      const listed = await session.listed();
      expect(listed.tools.length).toBeLessThanOrEqual(14);
      // Decoded as JSON, because the size that counts includes every input schema.
      const whole = await session.request(Schema.Json, "tools/list");
      expect(Buffer.byteLength(JSON.stringify(whole))).toBeLessThan(22_000);
      for (const tool of listed.tools) {
        expect(tool.description.length, tool.name).toBeLessThan(150);
      }
    } finally {
      await session.close();
    }
  }, 60_000);

  it("reads the shared rules, a host's guides, and one notebook's guide", async () => {
    const session = await mcp();
    try {
      const rules = await session.call(Guided, "catalog", { show: { kind: "guide" } });
      expect(rules.sections).toEqual(["Working with mori notebooks"]);
      expect(rules.text).toContain("Read before you write");

      const lua = await session.call(Guided, "catalog", {
        host: "mori-lua",
        show: { kind: "guide" },
      });
      expect(lua.sections).toEqual(["Lua notebooks with live bindings and drawings"]);

      const r = await session.call(Guided, "catalog", {
        host: "mori-r",
        show: { kind: "guide" },
      });
      expect(r.sections).toEqual(["R notebooks with live bindings and ggplot2 charts"]);

      const conference = await session.call(Guided, "catalog", {
        show: { kind: "guide", notebook: "conference.mori" },
      });
      expect(conference.sections).toEqual(
        expect.arrayContaining([
          "Working with mori notebooks",
          "Composite notebooks",
          "%%lua cells",
          "%%malloy cells",
        ]),
      );

      // A notebook read leads with only the guidance the agent has not read yet.
      const read = await session.call(Read, "notebook_read", {
        host: "mori-compose",
        notebook: "members.mori",
      });
      expect(read.guide ?? "").not.toContain("## Composite notebooks");
      expect(read.guide ?? "").not.toContain("## Working with mori notebooks");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("serves the protocol guide and each notebook's composed guide as resources", async () => {
    const session = await mcp();
    try {
      const listed = await session.request(
        Schema.Struct({
          resources: Schema.Array(Schema.Struct({ uri: Schema.String })),
        }),
        "resources/list",
      );
      expect(listed.resources.map((resource) => resource.uri)).toEqual(
        expect.arrayContaining(["mori://guide", "mori://canvas/schema"]),
      );
      const Contents = Schema.Struct({
        contents: Schema.Array(Schema.Struct({ text: Schema.String })),
      });
      const guide = await session.request(Contents, "resources/read", {
        uri: "mori://hosts/mori-compose/notebooks/conference.mori/guide",
      });
      const text = guide.contents[0]?.text ?? "";
      expect(text).toContain("## Composite notebooks");
      expect(text).toContain("## %%malloy cells");
      expect(text).toContain("## %%lua cells");

      const sql = await session.request(Contents, "resources/read", {
        uri: "mori://hosts/mori-sql/notebooks/ecommerce_analytics.duckdb/guide",
      });
      expect(sql.contents[0]?.text).toContain("Read the schema with data_query");
      expect(sql.contents[0]?.text).not.toContain("Composite notebooks");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("writes the mori-notebooks skill with a reference for each host guide", async () => {
    const target = NodePath.join(state, "skills");
    const run = await agent("skill", target);
    expect(run.code).toBe(0);
    const skill = await NodeFs.readFile(
      NodePath.join(target, "mori-notebooks", "SKILL.md"),
      "utf8",
    );
    expect(skill).toMatch(/^---\nname: mori-notebooks\n/);
    expect(skill).toContain("references/mori.sql.md");
    const sql = await NodeFs.readFile(
      NodePath.join(target, "mori-notebooks", "references", "mori.sql.md"),
      "utf8",
    );
    expect(sql).toContain("SQL notebooks on DuckDB and SQLite");
  }, 60_000);
});

describe("mori mcp drives every host type", () => {
  it("writes a named SQL cell that reads a parameter, runs it, and saves", async () => {
    const session = await mcp();
    try {
      const since = await session.call(Cells, "notebook_read", {
        host: "mori-sql",
        notebook: "ecommerce_analytics.duckdb",
        ...inFull(["since"]),
      });
      const edited = await session.call(Edited, "notebook_edit", {
        host: "mori-sql",
        notebook: "ecommerce_analytics.duckdb",
        edit: {
          kind: "cells",
          changes: [
            {
              kind: "create_cell",
              after: since.cells[0]?.id ?? "",
              cell: {
                name: "top_customers",
                code: 'top_customers = mo.sql(f"""SELECT c.name, count(*) AS orders FROM shop.orders o JOIN shop.customers c ON c.id = o.customer_id WHERE o.placed_at >= {since}::DATE GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5""")',
              },
            },
          ],
          run: true,
        },
      });
      expect(edited.cells.map((cell) => cell.name)).toEqual(["top_customers"]);
      expect(edited.saved).toBe(false);
      const result = edited.run === null ? undefined : ran(edited.run, "top_customers");
      expect(result?.outcome).toBe("succeeded");
      expect(result?.table?.rows).toBe(5);

      const saved = await session.call(
        Schema.Struct({ saved: Schema.Boolean }),
        "notebook_save",
        { host: "mori-sql", notebook: "ecommerce_analytics.duckdb" },
      );
      expect(saved.saved).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("previews a SQL draft that reads the notebook's parameter", async () => {
    const session = await mcp();
    try {
      const previewed = await session.call(
        Schema.Struct({ output: Schema.Struct({ text: Schema.String }) }),
        "data_query",
        {
          host: "mori-sql",
          notebook: "ecommerce_analytics.duckdb",
          source: {
            kind: "draft",
            code: 'mo.sql(f"""SELECT min(placed_at)::DATE >= {since}::DATE AS after_since FROM shop.orders WHERE placed_at >= {since}::DATE""")',
          },
        },
      );
      expect(previewed.output.text).toContain("after_since");
      expect(previewed.output.text).toContain("true");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("rewrites a SQLite source parameter and reruns the cells that read it", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-sql", notebook: "research_graph.sqlite" };
      const overview = await session.call(Read, "notebook_read", { ...target });
      const edited = await session.call(Edited, "notebook_edit", {
        ...target,
        edit: {
          kind: "cells",
          changes: [
            {
              kind: "set_parameter",
              cell: declaring(overview, "min_papers"),
              name: "min_papers",
              value: 6,
            },
          ],
          run: true,
        },
      });
      expect(edited.run?.executions.map((execution) => execution.cell)).toEqual(
        expect.arrayContaining(["min_papers", "leaders"]),
      );
      const read = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull(["min_papers"]),
      });
      expect(read.cells[0]?.parameters?.[0]?.value).toBe(6);
      expect(read.cells[0]?.code).toContain("min_papers = 6");
    } finally {
      await session.close();
    }
  }, 120_000);

  it("tells how far a result goes in the words the web app uses", async () => {
    const session = await mcp();
    const notebook = { host: "mori-cpp", notebook: "savings.cpp" };

    try {
      await session.call(Schema.Json, "notebook_run", {
        ...notebook,
      });
      const solved = await session.call(
        Schema.Struct({
          kind: Schema.String,
          text: Schema.String,
          message: Schema.String,
        }),
        "data_query",
        {
          ...notebook,
          source: { kind: "input", cell: "savings", target: 1e12, binding: "monthly" },
        },
      );

      expect(solved).toMatchObject({
        kind: "most",
        message: `Found nothing above ${solved.text}`,
      });
    } finally {
      await session.close();
    }
  }, 120_000);

  it("keeps a C++ cell's new code only if it works", async () => {
    const session = await mcp();
    const notebook = { host: "mori-cpp", notebook: "savings.cpp" };
    const attempt = (code: string) => ({
      ...notebook,
      edit: {
        kind: "cells",
        try: true,
        changes: [{ kind: "replace_cell", cell: { id: "monthly", code } }],
      },
    });

    try {
      await session.call(Schema.Json, "notebook_read", {
        ...notebook,
        view: { kind: "cells", cells: ["monthly"] },
      });
      const refused = await session.fail(
        "notebook_edit",
        attempt("double monthly = ;"),
      );

      expect(refused.problem.title).toBe("The code does not work");
      expect(refused.next).toContain("Nothing changed");
      const broken = await session.fail(
        "notebook_edit",
        attempt("double monthly = 5;"),
      );

      expect(broken.problem.detail).toContain("could not run with it");
      const edited = await session.call(
        Schema.Struct({ undo: Schema.Json, run: Schema.Json }),
        "notebook_edit",
        attempt("double monthly = 5, rate = 6;"),
      );

      expect(edited.undo).not.toBeNull();
      expect(edited.run).not.toBeNull();
    } finally {
      await session.close();
    }
  }, 60_000);

  it("refuses to replace a cell it has not read", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-sql", notebook: "research_graph.sqlite" };
      const unread = await session.fail("notebook_edit", {
        ...target,
        edit: {
          kind: "cells",
          changes: [
            {
              kind: "replace_cell",
              cell: { id: "since_year", code: "since_year = 2020" },
            },
          ],
        },
      });
      expect(unread.problem.title).toBe("Read it first");
      expect(unread.outcome).toBe("refused");
    } finally {
      await session.close();
    }
  }, 60_000);

  it("commits a JavaScript binding and returns the cells it reran", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-js", notebook: "pricing.js" };
      await stopped(session, target);
      const committed = await session.call(Committed, "notebook_interact", {
        ...target,
        action: { kind: "binding", id: "churn", value: 0.05 },
      });
      expect(committed.binding.value).toBe(0.05);
      expect(committed.run?.executions.map((execution) => execution.cell)).toContain(
        "forecast",
      );
    } finally {
      await session.close();
    }
  }, 120_000);

  it("reads a JavaScript table value as rows, a page at a time", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-js", notebook: "pricing.js" };
      await session.call(Ran, "notebook_run", { ...target, cells: ["forecast"] });
      const Value = Schema.Struct({
        value: Schema.Array(
          Schema.Struct({ month: Schema.Number, mrr: Schema.Number }),
        ),
        table: Schema.Struct({
          rows: Schema.Number,
          columns: Schema.Array(Schema.String),
        }),
      });
      const first = await session.call(Value, "data_query", {
        ...target,
        source: { kind: "variable", name: "forecast", limit: 2 },
      });
      expect(first.value.map((row) => row.month)).toEqual([1, 2]);
      expect(first.table.columns).toContain("mrr: Float64");
      const last = await session.call(Value, "data_query", {
        ...target,
        source: { kind: "variable", name: "forecast", offset: first.table.rows - 1 },
      });
      expect(last.value.map((row) => row.month)).toEqual([first.table.rows]);
    } finally {
      await session.close();
    }
  }, 120_000);

  it.each([
    { host: "mori-js", notebook: "pricing.js" },
    { host: "mori-lua", notebook: "physics.lua" },
    { host: "mori-sql", notebook: "research_graph.sqlite" },
    { host: "mori-malloy", notebook: "shop.malloynb" },
    ...(checkout
      ? [
          { host: "mori-compose", notebook: "members.mori" },
          { host: "marimo", notebook: "queueing.py" },
        ]
      : []),
  ])(
    "runs the cells of $notebook again once its runtime restarts",
    async (target) => {
      const session = await mcp();
      try {
        // Every cell runs, so each one reads current before the restart.
        await session.call(Schema.Json, "notebook_run", target);
        const before = await session.call(Read, "notebook_read", {
          ...target,
        });
        const current = before.cells.filter((cell) => cell.status === "current");
        expect(current.length).toBeGreaterThan(0);

        await session.call(Schema.Json, "runtime_control", {
          ...target,
          action: { kind: "restart" },
        });
        const restarted = await session.call(Read, "notebook_read", {
          ...target,
        });
        const ended = restarted.cells.filter((cell) => cell.status.endsWith(", ended"));
        expect(ended.map((cell) => cell.name)).toEqual(
          expect.arrayContaining(current.map((cell) => cell.name)),
        );

        const rerun = await session.call(Ran, "notebook_run", {
          ...target,
        });
        for (const cell of current) {
          expect(ran(rerun.run, cell.name)?.outcome, cell.name).toBe("succeeded");
        }
        const after = await session.call(Read, "notebook_read", {
          ...target,
        });
        expect(after.cells.filter((cell) => cell.status.endsWith(", ended"))).toEqual(
          [],
        );
      } finally {
        await session.close();
      }
    },
    240_000,
  );

  it.each([
    {
      host: "mori-js",
      path: "wedged.js",
      base: "const base = 2;",
      double: "const double = base * 2;",
      stuck: 'new Function("while (true) {}")();',
    },
    {
      host: "mori-lua",
      path: "wedged.lua",
      base: "local base = 2",
      double: "local double = base * 2",
      stuck: 'string.find(string.rep("a", 40), string.rep("a*", 40) .. "b")',
    },
  ])(
    "reads $host cells as ended once an interrupt replaces a stuck worker, and runs them again",
    async ({ host, path, base, double, stuck }) => {
      const session = await mcp();
      try {
        const created = await session.call(
          Schema.Struct({ notebook: Schema.Struct({ id: Schema.String }) }),
          "notebook_create",
          { host, from: { kind: "blank", path } },
        );
        const target = { host, notebook: created.notebook.id };
        await session.call(Read, "notebook_read", target);
        await session.call(Edited, "notebook_edit", {
          ...target,
          edit: {
            kind: "cells",
            changes: [
              { kind: "create_cell", cell: { name: "base", code: base } },
              { kind: "create_cell", cell: { name: "double", code: double } },
              { kind: "create_cell", cell: { name: "stuck", code: stuck } },
            ],
          },
        });
        const first = await session.call(Ran, "notebook_run", {
          ...target,
          cells: ["base", "double"],
        });
        expect(first.run.outcome).toBe("succeeded");

        const running = session.text("notebook_run", { ...target, cells: ["stuck"] });
        const status = async () =>
          new Map(
            (await session.call(Read, "notebook_read", target)).cells.map((cell) => [
              cell.name,
              cell.status,
            ]),
          );
        while (!(await status()).get("stuck")?.startsWith("running")) {
          await NodeTimers.setTimeout(50);
        }
        await session.call(Schema.Json, "runtime_control", {
          ...target,
          action: { kind: "interrupt" },
        });
        // The interrupt cannot stop the cell, so the engine ends the worker that held
        // the namespace, and no result of the runtime it served stays current.
        let shown = await status();
        for (
          let attempt = 0;
          attempt < 50 && shown.get("base") === "current";
          attempt++
        ) {
          await NodeTimers.setTimeout(100);
          shown = await status();
        }
        expect(shown.get("base")).toBe("current, ended");
        expect(shown.get("double")).toBe("current, ended");

        await running;
        const looping = await session.call(Cells, "notebook_read", {
          ...target,
          ...inFull(["stuck"]),
        });
        await session.call(Edited, "notebook_edit", {
          ...target,
          edit: {
            kind: "cells",
            changes: [{ kind: "delete_cell", id: looping.cells[0]?.id ?? "" }],
          },
        });
        const rerun = await session.call(Ran, "notebook_run", target);
        expect(ran(rerun.run, "base")?.outcome).toBe("succeeded");
        expect(ran(rerun.run, "double")?.outcome).toBe("succeeded");
        const after = await status();
        expect([after.get("base"), after.get("double")]).toEqual([
          "current",
          "current",
        ]);
      } finally {
        await session.close();
      }
    },
    60_000,
  );

  it("moves a Lua notebook's live gravity with no runtime running, keeping the source", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-lua", notebook: "physics.lua" };
      await stopped(session, target);
      const unknown = await session.fail("notebook_interact", {
        ...target,
        action: { kind: "binding", id: "gravitas", value: 120 },
      });
      expect(unknown.problem.detail).toContain("gravity");
      const committed = await session.call(Committed, "notebook_interact", {
        ...target,
        action: { kind: "binding", id: "gravity", value: 120 },
      });
      expect(committed.binding.revision).toBeGreaterThan(0);
      expect(committed.run?.executions.map((execution) => execution.cell)).toContain(
        "simulate",
      );

      // A commit answers with the value it set and a line for each cell it reran.
      const again = await session.call(Committed, "notebook_interact", {
        ...target,
        action: { kind: "binding", id: "gravity", value: 60 },
      });
      expect(again.binding).toMatchObject({
        id: "gravity",
        value: 60,
        revision: committed.binding.revision + 1,
      });
      expect(again.run?.outcome).toBe("succeeded");
      const summary = again.run === null ? undefined : ran(again.run, "summary");
      expect(summary?.outcome).toBe("succeeded");
      expect(summary?.line).toMatch(/^table: 7 rows .*bounces/);
      expect(Buffer.byteLength(JSON.stringify(again))).toBeLessThan(2000);
      expect(again.undo).toEqual({ kind: "binding", id: "gravity", value: 120 });
      const back = await session.call(Committed, "notebook_interact", {
        ...target,
        action: again.undo,
      });
      expect(back.binding.value).toBe(120);
      expect(back.undo.value).toBe(60);
      await session.call(Committed, "notebook_interact", {
        ...target,
        action: back.undo,
      });

      const read = await session.call(Cells, "notebook_read", {
        ...target,
        ...inFull(["gravity"]),
      });
      expect(read.cells[0]?.code).toContain("mori.live(240");
      const overview = await session.call(Read, "notebook_read", target);
      expect(overview.bindings.find((binding) => binding.id === "gravity")?.value).toBe(
        60,
      );
    } finally {
      await session.close();
    }
  }, 120_000);

  it("changes a Malloy given and reruns the queries that use it", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-malloy", notebook: "shop.malloynb" };
      const overview = await session.call(Read, "notebook_read", { ...target });
      const edited = await session.call(Edited, "notebook_edit", {
        ...target,
        edit: {
          kind: "cells",
          changes: [
            {
              kind: "set_parameter",
              cell: declaring(overview, "region"),
              name: "region",
              value: "North",
            },
          ],
          run: true,
        },
      });
      const regulars = edited.run === null ? undefined : ran(edited.run, "regulars");
      expect(regulars?.outcome).toBe("succeeded");
      expect(regulars?.table?.rows).toBeGreaterThan(0);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("arranges a notebook's canvas, which every reader then sees", async () => {
    const session = await mcp();
    try {
      const target = { host: "mori-compose", notebook: "conference.mori" };
      const Configured = Schema.Struct({
        canvas: Schema.Struct({
          arrangement: Schema.String,
          frames: Schema.Array(
            Schema.Struct({ id: Schema.String, title: Schema.String }),
          ),
        }),
        saved: Schema.Boolean,
      });
      const configured = await session.call(Configured, "notebook_edit", {
        ...target,
        edit: {
          kind: "canvas",
          patch: {
            arrangement: "engines",
            positions: { "frame:bill": { right_of: "cells" } },
            frames: [
              {
                id: "bill",
                title: "What the conference costs",
                layout: {
                  row: [
                    { cell: "travel", width: 620 },
                    { column: ["journeys", "by_mode"] },
                  ],
                },
              },
            ],
          },
        },
      });
      expect(configured.canvas.arrangement).toBe("engines");
      expect(configured.saved).toBe(false);

      const Shown = Schema.Struct({
        canvas: Schema.Struct({
          arrangement: Schema.String,
          positions: Schema.Record(Schema.String, Schema.Json),
          frames: Schema.Array(Schema.Struct({ id: Schema.String })),
        }),
      });
      const other = await mcp();
      try {
        const read = await other.call(Shown, "notebook_read", {
          ...target,
        });
        expect(read.canvas.arrangement).toBe("engines");
        expect(read.canvas.frames.map((frame) => frame.id)).toEqual(["bill"]);
        expect(read.canvas.positions["frame:bill"]).toEqual({ right_of: "cells" });
      } finally {
        await other.close();
      }

      // The tool's parameter schema refuses a frame id that cannot name a node.
      await expect(
        session.call(Configured, "notebook_edit", {
          ...target,
          edit: {
            kind: "canvas",
            patch: { frames: [{ id: "has space", title: "x", layout: "travel" }] },
          },
        }),
      ).rejects.toThrow(/frames/);
    } finally {
      await session.close();
    }
  }, 120_000);

  it.skipIf(!checkout)(
    "leaves breakpoints and a canvas file that changed since the agent read them",
    async () => {
      const [agent, person] = await Promise.all([mcp(), mcp()]);
      try {
        const target = { host: "marimo", notebook: "queueing.py" };
        const edit = (change: Schema.Json) => ({ ...target, edit: change });
        const Undone = Schema.Struct({ undo: Schema.Json });
        const read = await agent.call(Read, "notebook_read", target);
        await person.call(Read, "notebook_read", target);
        const [first, second] = read.cells.map((cell) => cell.id);
        const lines = (...ids: ReadonlyArray<string | undefined>) =>
          edit({
            kind: "breakpoints",
            lines: Object.fromEntries(ids.map((id) => [id ?? "", [1]])),
          });

        const mine = await agent.call(Undone, "notebook_edit", lines(first));
        await person.call(Schema.Json, "notebook_read", target);
        await person.call(Undone, "notebook_edit", lines(first, second));
        const kept = await agent.fail("notebook_edit", edit(mine.undo));
        expect(kept.problem.status).toBe(412);
        await agent.call(Schema.Json, "notebook_read", target);
        await agent.call(Undone, "notebook_edit", lines());

        const arrange = (arrangement: string) =>
          edit({ kind: "canvas", patch: { arrangement } });
        const across = await agent.call(Undone, "notebook_edit", arrange("across"));
        await person.call(Schema.Json, "notebook_read", target);
        await person.call(Undone, "notebook_edit", arrange("free"));
        const undone = await agent.fail("notebook_edit", edit(across.undo));
        expect(undone.next).toContain("notebook_read");
        const Arranged = Schema.Struct({
          canvas: Schema.Struct({ arrangement: Schema.String }),
        });
        const now = await agent.call(Arranged, "notebook_read", target);
        expect(now.canvas.arrangement).toBe("free");
        await agent.call(Undone, "notebook_edit", arrange("down"));

        // An agent whose reads nobody records names the etag it was shown.
        const Etags = Schema.Struct({
          canvas_etag: Schema.String,
          breakpoints_etag: Schema.String,
        });
        const etags = await agent.call(Etags, "notebook_read", target);
        const based = (change: Schema.Json, base: string) =>
          edit(Object.assign({ base }, change));
        const marked = { kind: "breakpoints", lines: { [first ?? ""]: [1] } };
        const free = { kind: "canvas", patch: { arrangement: "free" } };
        await person.call(Undone, "notebook_edit", based(free, etags.canvas_etag));
        await person.call(
          Undone,
          "notebook_edit",
          based(marked, etags.breakpoints_etag),
        );
        const across2 = { kind: "canvas", patch: { arrangement: "across" } };
        for (const stale of [
          based(across2, etags.canvas_etag),
          based({ kind: "breakpoints", lines: {} }, etags.breakpoints_etag),
        ]) {
          const refused = await agent.fail("notebook_edit", stale);
          expect(refused.problem.status).toBe(412);
        }
        await person.call(Undone, "notebook_edit", lines());
        await person.call(Undone, "notebook_edit", arrange("down"));
      } finally {
        await Promise.all([agent.close(), person.close()]);
      }
    },
    120_000,
  );

  it.skipIf(!checkout)(
    "arranges a marimo notebook's canvas when stock marimo is the only host",
    async () => {
      const home = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-stock-"));
      const notebooks = NodePath.join(home, "notebooks");
      await NodeFs.mkdir(notebooks);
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
      const session = await mcp(home);
      try {
        await Effect.runPromise(
          Marimo.serve({ checkout: checkout ?? "", notebooks, state: home }).pipe(
            Scope.provide(scope),
          ),
        );
        let tools = await session.tools();
        for (
          let attempt = 0;
          attempt < 150 && !tools.includes("notebook_run");
          attempt++
        ) {
          await NodeTimers.setTimeout(100);
          tools = await session.tools();
        }
        expect(tools).toEqual(
          expect.arrayContaining(["notebook_run", "notebook_edit"]),
        );

        const catalog = await session.call(Catalog, "catalog", {});
        expect(catalog.hosts).toHaveLength(1);
        const target = { host: catalog.hosts[0]?.id ?? "", notebook: "budget.py" };
        const stored = await session.call(
          Schema.Struct({ stored: Schema.String }),
          "notebook_edit",
          { ...target, edit: { kind: "canvas", patch: { arrangement: "across" } } },
        );
        expect(await NodeFs.realpath(stored.stored)).toBe(
          NodePath.join(
            await NodeFs.realpath(notebooks),
            "layouts",
            "budget.canvas.json",
          ),
        );
        const file = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ arrangement: Schema.String })),
        )(await NodeFs.readFile(stored.stored, "utf8"));
        expect(file.arrangement).toBe("across");
        const read = await session.call(
          Schema.Struct({ canvas: Schema.Struct({ arrangement: Schema.String }) }),
          "notebook_read",
          target,
        );
        expect(read.canvas.arrangement).toBe("across");
      } finally {
        await session.close();
        await Effect.runPromise(Scope.close(scope, Exit.void));
        await NodeFs.rm(home, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it.skipIf(!checkout)(
    "describes carbon_budget.py's steady pathway with the numbers its series holds",
    async () => {
      const session = await mcp();
      const target = { host: "marimo", notebook: "carbon_budget.py" };
      const Cells = Schema.Struct({
        cells: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            output: Schema.optionalKey(Schema.String),
          }),
        ),
      });
      try {
        const overview = await session.call(Cells, "notebook_read", target);
        const id = overview.cells.find((cell) =>
          cell.output?.includes("Three ways down"),
        )?.id;
        expect(id).toBeDefined();
        const read = await session.call(
          Schema.Struct({
            cells: Schema.Array(
              Schema.Struct({
                result: Schema.Struct({
                  output: Schema.Struct({ text: Schema.String }),
                }),
              }),
            ),
          }),
          "notebook_read",
          { ...target, ...inFull([id ?? ""]) },
        );
        // 42 Gt a year falls by the same share each year to 4.62 Gt in 2049, then stops.
        expect(read.cells[0]?.result.output.text.replaceAll(/\s+/g, " ")).toContain(
          "down to 4.62 Gt CO2 in 2049, 11% of today's emissions, and stops",
        );
      } finally {
        await session.close();
      }
    },
    180_000,
  );

  it.skipIf(!checkout)(
    "runs docstrings.py's concordance with the word its code sets",
    async () => {
      // marimo answers input() only in its own editor, so the example asks nobody.
      const session = await mcp();
      try {
        const ran = await session.call(Ran, "notebook_run", {
          host: "marimo",
          notebook: "docstrings.py",
          cells: ["concordance"],
        });
        const concordance = ran.run.executions.find(
          (run) => run.cell === "concordance",
        );
        expect(concordance?.outcome).toBe("succeeded");
        expect(concordance?.output?.text).toMatch(/iterator appears \d+ times/);
      } finally {
        await session.close();
      }
    },
    180_000,
  );

  it.skipIf(!checkout)(
    "reaches marimo's code mode and adds a Python cell on a marimo host",
    async () => {
      const session = await mcp();
      try {
        const target = { host: "marimo", notebook: "queueing.py" };
        const help = await session.call(Ran, "notebook_execute", {
          ...target,
          code: "import marimo._code_mode as cm\nhelp(cm)",
        });
        expect(help.run.executions[0]?.console).toContain("get_context");
        await session.call(Read, "notebook_read", { ...target });
        const edited = await session.call(Edited, "notebook_edit", {
          ...target,
          edit: {
            kind: "cells",
            changes: [
              { kind: "create_cell", cell: { name: "doubled", code: "21 * 2" } },
            ],
            run: true,
          },
        });
        const doubled = edited.run === null ? undefined : ran(edited.run, "doubled");
        expect(doubled?.outcome).toBe("succeeded");
        expect(doubled?.output?.text).toContain("42");
      } finally {
        await session.close();
      }
    },
    180_000,
  );

  it.skipIf(!checkout)(
    "commits a composite notebook's live fee with no runtime running",
    async () => {
      const session = await mcp();
      try {
        const target = { host: "mori-compose", notebook: "members.mori" };
        await stopped(session, target);
        const committed = await session.call(Committed, "notebook_interact", {
          ...target,
          action: { kind: "binding", id: "fee", value: 12 },
        });
        expect(committed.binding).toMatchObject({ value: 12, revision: 1 });
      } finally {
        await session.close();
      }
    },
    240_000,
  );

  it.skipIf(!checkout)(
    "links growth from pricing.js again after pricing.js restarts",
    async () => {
      const session = await mcp();
      try {
        const pricing = { host: "mori-js", notebook: "pricing.js" };
        const members = { host: "mori-compose", notebook: "members.mori" };
        await session.call(Schema.Json, "notebook_run", pricing);
        const linked = await session.call(Ran, "notebook_run", {
          ...members,
          cells: ["assumptions"],
        });
        expect(ran(linked.run, "assumptions")?.outcome).toBe("succeeded");

        await session.call(Schema.Json, "runtime_control", {
          ...pricing,
          action: { kind: "restart" },
        });
        const unbound = await session.call(Schema.Json, "notebook_run", {
          ...members,
          cells: ["assumptions"],
        });
        expect(JSON.stringify(unbound)).toContain(
          "pricing.js does not bind growth yet",
        );
        const stale = await session.call(Ran, "notebook_run", pricing);
        expect(ran(stale.run, "growth")?.outcome).toBe("succeeded");
        const relinked = await session.call(Ran, "notebook_run", {
          ...members,
          cells: ["assumptions"],
        });
        expect(ran(relinked.run, "assumptions")?.outcome).toBe("succeeded");
      } finally {
        await session.close();
      }
    },
    240_000,
  );

  it.skipIf(!checkout)(
    "runs a composite notebook through its input across engines",
    async () => {
      const session = await mcp();
      try {
        const target = { host: "mori-compose", notebook: "checkout.mori" };
        const first = await session.call(Ran, "notebook_run", {
          ...target,
        });
        expect(first.next).toContain("notebook_interact");
        const asked = ran(first.run, "wage")?.pending_inputs?.[0]?.id ?? "";
        const answered = await session.call(Ran, "notebook_interact", {
          ...target,
          action: { kind: "input", id: asked, value: "42" },
        });
        expect(answered.run.outcome).toBe("succeeded");
        expect(answered.run.engines).toEqual(
          expect.arrayContaining(["sql", "lua", "js"]),
        );
        expect(ran(answered.run, "verdict")?.output?.text).toContain("$");
      } finally {
        await session.close();
      }
    },
    240_000,
  );
});

describe("mori agent", () => {
  it("prints the connect instructions and the tools", async () => {
    const run = await agent();
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("# mori notebooks");
    expect(run.stdout).toContain("catalog");
    expect(run.stdout).toContain("notebook_read");
  }, 60_000);

  it("gives each guide section once across separate calls", async () => {
    const target = JSON.stringify({
      host: "mori-lua",
      notebook: "physics.lua",
    });
    const first = await agent("--name", "guided", "notebook_read", target);
    expect(first.code).toBe(0);
    const read = Schema.decodeUnknownSync(Schema.fromJsonString(Read));
    expect(read(first.stdout).guide).toContain("## Lua notebooks");
    // The guide leads the result, so a reader that cuts a long result short keeps it.
    expect(first.stdout.indexOf('"guide"')).toBeLessThan(
      first.stdout.indexOf('"cells"'),
    );
    const second = await agent("--name", "guided", "notebook_read", target);
    expect(read(second.stdout).guide).toBeNull();
  }, 60_000);

  it("calls a tool with JSON and prints its JSON result", async () => {
    const run = await agent(
      "notebook_read",
      JSON.stringify({ host: "mori-lua", notebook: "physics.lua" }),
    );
    expect(run.code).toBe(0);
    const read = Schema.decodeUnknownSync(Schema.fromJsonString(Read))(run.stdout);
    expect(read.notebook.path).toBe("physics.lua");
    expect(read.languages).toContain("lua");
  }, 60_000);

  it("prints a failure with its next step and exits nonzero", async () => {
    const run = await agent(
      "notebook_read",
      JSON.stringify({ host: "nowhere", notebook: "x" }),
    );
    expect(run.code).toBe(1);
    const failed = Schema.decodeUnknownSync(Schema.fromJsonString(Failed))(run.stderr);
    expect(failed.next).toContain("catalog");
  }, 60_000);

  it("checks an edit against a read from an earlier call of the same agent", async () => {
    const target = { host: "mori-js", notebook: "orbits.js" };
    const read = Schema.decodeUnknownSync(Schema.fromJsonString(Read));
    const refusal = Schema.decodeUnknownSync(Schema.fromJsonString(Failed));
    const setYears = (cell: string, value: number) =>
      JSON.stringify({
        ...target,
        edit: {
          kind: "cells",
          changes: [{ kind: "set_parameter", cell, name: "years", value }],
        },
      });
    const scouted = await agent(
      "--name",
      "scout",
      "notebook_read",
      JSON.stringify(target),
    );
    const years = declaring(read(scouted.stdout), "years");

    // A read vouches for nothing another agent edits, whether that one has a name or not.
    const other = await agent("--name", "other", "notebook_edit", setYears(years, 2));
    expect(other.code).toBe(1);
    expect(refusal(other.stderr).next).toContain("notebook_read");
    expect((await agent("notebook_read", JSON.stringify(target))).code).toBe(0);
    const unnamed = await agent("notebook_edit", setYears(years, 2));
    expect(unnamed.code).toBe(1);
    expect(refusal(unnamed.stderr).next).toContain("mori agent --name <name>");

    const edited = await agent("--name", "scout", "notebook_edit", setYears(years, 2));
    expect(edited.code, edited.stderr).toBe(0);
    // Another agent that reads and edits now leaves the first one's read out of date.
    await agent("--name", "other", "notebook_read", JSON.stringify(target));
    const theirs = await agent("--name", "other", "notebook_edit", setYears(years, 4));
    expect(theirs.code, theirs.stderr).toBe(0);
    const stale = await agent("--name", "scout", "notebook_edit", setYears(years, 3));
    expect(refusal(stale.stderr).problem.status).toBe(412);
  }, 90_000);
});

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(
    Schema.Struct({ mimeType: Schema.String, text: Schema.String }),
  ),
});
/** A notebook_render result as MCP carries it: metadata text, then an image or a resource. */
const Drawn = Schema.Struct({
  content: Schema.Array(Block),
  isError: Schema.optionalKey(Schema.Boolean),
});
const Rendered = Schema.Struct({
  target: Schema.Struct({ kind: Schema.String, id: Schema.String }),
  format: Schema.String,
  mime_type: Schema.String,
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
  alt: Schema.String,
  renderer: Schema.String,
  key: Schema.String,
  cached: Schema.Boolean,
});

/** A PNG's size from its header. */
const pngSize = (bytes: Buffer) => ({
  signature: bytes.subarray(1, 4).toString("latin1"),
  width: bytes.readUInt32BE(16),
  height: bytes.readUInt32BE(20),
});

/** Runs a notebook, then renders one of its cells over MCP. */
async function rendered(
  target: { readonly host: string; readonly notebook: string },
  cell: string,
  options: Readonly<Record<string, Schema.Json>> = {},
) {
  const session = await mcp();
  try {
    await session.call(Schema.Json, "notebook_run", { ...target });
    const result = await session.request(Drawn, "tools/call", {
      name: "notebook_render",
      arguments: { ...target, show: { kind: "cell", cell, ...options } },
    });
    expect(result.isError ?? false, result.content[0]?.text).toBe(false);
    const [text, body] = result.content;
    return {
      metadata: Schema.decodeUnknownSync(Schema.fromJsonString(Rendered))(
        text?.text ?? "",
      ),
      body,
    };
  } finally {
    await session.close();
  }
}

/** The image block of a render, checked against the size its metadata reports. */
function image(render: Awaited<ReturnType<typeof rendered>>) {
  expect(render.body?.type).toBe("image");
  expect(render.body?.mimeType).toBe("image/png");
  const size = pngSize(Buffer.from(render.body?.data ?? "", "base64"));
  expect(size).toEqual({
    signature: "PNG",
    width: render.metadata.width,
    height: render.metadata.height,
  });
  return size;
}

describe("notebook_render", () => {
  it("draws a Lua scene with resvg and labels it with the scene's title", async () => {
    const render = await rendered(
      { host: "mori-lua", notebook: "automata.lua" },
      "pattern",
    );
    expect(render.metadata).toMatchObject({ renderer: "resvg", format: "png" });
    expect(render.metadata.alt).toContain("Rule 30");
    expect(image(render).width).toBeGreaterThan(1000);
  }, 120_000);

  it("draws a JavaScript chart, which arrives as HTML holding one SVG", async () => {
    const render = await rendered(
      { host: "mori-js", notebook: "pricing.js" },
      "trend",
      {
        width: 480,
      },
    );
    expect(render.metadata.renderer).toBe("resvg");
    expect(render.metadata.alt).toBe("Monthly recurring revenue and costs, USD");
    expect(image(render).width).toBe(960);
  }, 120_000);

  it("draws a composite notebook's Lua chart from its Malloy and JavaScript cells", async () => {
    const render = await rendered(
      { host: "mori-compose", notebook: "coffee.mori" },
      "chart",
    );
    expect(render.metadata).toMatchObject({
      renderer: "resvg",
      target: { id: "chart" },
    });
    image(render);
  }, 120_000);

  it("renders a SQL result's rows on the server, read through the host", async () => {
    const render = await rendered(
      { host: "mori-sql", notebook: "ecommerce_analytics.duckdb" },
      "monthly",
      { format: "html" },
    );
    expect(render.metadata).toMatchObject({
      renderer: "server",
      mime_type: "text/html",
    });
    expect(render.body?.resource?.mimeType).toBe("text/html");
    expect(render.body?.resource?.text).toMatch(/role="gridcell"[^>]*>2024-01-01</);
  }, 120_000);

  it("renders a Malloy query's rows on the server", async () => {
    const render = await rendered(
      { host: "mori-malloy", notebook: "shop.malloynb" },
      "regions",
      { format: "html" },
    );
    expect(render.body?.resource?.text).toContain('role="gridcell"');
  }, 120_000);

  it.skipIf(!checkout)(
    "draws a Python chart that marimo sends as an inline SVG",
    async () => {
      const render = await rendered(
        { host: "marimo", notebook: "carbon_budget.py" },
        "emissions_chart",
      );
      expect(render.metadata.renderer).toBe("resvg");
      image(render);
    },
    180_000,
  );

  it("writes a render from the shell to a file and prints its path", async () => {
    const target = { host: "mori-lua", notebook: "automata.lua" };
    await agent("notebook_run", JSON.stringify(target));
    const run = await agent(
      "notebook_render",
      JSON.stringify({ ...target, show: { kind: "cell", cell: "pattern" } }),
    );
    expect(run.code, run.stderr).toBe(0);
    const printed = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ ...Rendered.fields, path: Schema.String })),
    )(run.stdout);
    expect(printed.path.startsWith(NodePath.join(state, "mori", "renders"))).toBe(true);
    expect(pngSize(await NodeFs.readFile(printed.path))).toMatchObject({
      signature: "PNG",
      width: printed.width,
    });
    // A later call, in a process of its own, answers from the render cache on disk.
    const again = await agent(
      "notebook_render",
      JSON.stringify({ ...target, show: { kind: "cell", cell: "pattern" } }),
    );
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(Rendered))(again.stdout),
    ).toMatchObject({ key: printed.key, cached: true });
  }, 120_000);

  it("draws a picture once and answers it again until the cell reruns", async () => {
    const target = { host: "mori-lua", notebook: "automata.lua" };
    const session = await mcp();
    try {
      await session.call(Schema.Json, "notebook_run", { ...target });
      const draw = async () => {
        const result = await session.request(Drawn, "tools/call", {
          name: "notebook_render",
          arguments: { ...target, show: { kind: "cell", cell: "pattern", width: 320 } },
        });
        return Schema.decodeUnknownSync(Schema.fromJsonString(Rendered))(
          result.content[0]?.text ?? "",
        );
      };
      const first = await draw();
      const second = await draw();
      expect(second).toMatchObject({ key: first.key, cached: true });
      await session.call(Schema.Json, "notebook_run", {
        ...target,
        cells: ["pattern"],
      });
      const rerun = await draw();
      expect(rerun.key).not.toBe(first.key);
      expect(rerun.cached).toBe(false);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("keeps serving after an SVG that crashes resvg", async () => {
    const target = { host: "mori-lua", notebook: "physics.lua" };
    const session = await mcp();
    try {
      await session.call(Schema.Json, "notebook_run", target);
      const scene = await session.request(Drawn, "tools/call", {
        name: "notebook_render",
        arguments: { ...target, show: { kind: "cell", cell: "scene" } },
      });
      const text = scene.content[0]?.text ?? "";
      // Chromium draws the scene in resvg's place when `mori mcp` finds the web build.
      if (WebBuild.built() === undefined) {
        expect(scene.isError).toBe(true);
        const failed = Schema.decodeUnknownSync(Schema.fromJsonString(Failed))(text);
        expect(failed.problem.title).toBe("The SVG did not render");
        expect(failed.problem.detail).toContain("resvg panicked");
      } else {
        expect(scene.isError ?? false, text).toBe(false);
        expect(
          Schema.decodeUnknownSync(Schema.fromJsonString(Rendered))(text),
        ).toMatchObject({ renderer: "chromium", format: "png" });
        expect(scene.content[1]?.type).toBe("image");
      }
      const heights = await session.request(Drawn, "tools/call", {
        name: "notebook_render",
        arguments: { ...target, show: { kind: "cell", cell: "heights" } },
      });
      expect(heights.content[1]?.type).toBe("image");
    } finally {
      await session.close();
    }
  }, 120_000);

  it("names the cell it can't find, with the step that lists cells", async () => {
    const session = await mcp();
    try {
      const failed = await session.fail("notebook_render", {
        host: "mori-lua",
        notebook: "automata.lua",
        show: { kind: "cell", cell: "nowhere" },
      });
      expect(failed.problem.title).toBe("Unknown cell");
      expect(failed.next).toContain("notebook_read");
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe("Hurl notebooks over MCP", () => {
  it("never runs a cell a manual cell holds to fill a link", async () => {
    const session = await mcp();
    const Created = Schema.Struct({ notebook: Schema.Struct({ id: Schema.String }) });
    const create = async (path: string, cells: Readonly<Record<string, string>>) => {
      const made = await session.call(Created, "notebook_create", {
        host: "mori-compose",
        from: { kind: "blank", path },
      });
      const target = { host: "mori-compose", notebook: made.notebook.id };
      await session.call(Read, "notebook_read", target);
      await session.call(Edited, "notebook_edit", {
        ...target,
        edit: {
          kind: "cells",
          changes: Object.entries(cells).map(([name, code]) => ({
            kind: "create_cell",
            cell: { name, code },
          })),
        },
      });
      return target;
    };
    try {
      const source = await create("made.mori", {
        make: '%%hurl\nPOST {{js_api}}/notebooks\nAuthorization: Bearer {{js_token}}\nIdempotency-Key: {{newUuid}}\n{"project_id": "js", "path": "made-{{newUuid}}.js"}\nHTTP 201\n[Captures]\nnotebook: jsonpath "$.id"',
        look: "%%hurl\nGET {{js_api}}/extensions/mori.value/notebooks/{{notebook}}/value?name=x&execution_id=e&update=0\nAuthorization: Bearer {{js_token}}\nHTTP *\n[Captures]\nanswer: status",
      });
      const linking = await create("made-link.mori", {
        link: "%%link ./made.mori\nanswer = answer",
      });
      await session.call(Schema.Json, "notebook_run", { ...linking, cells: ["link"] });
      const read = await session.call(Read, "notebook_read", source);
      expect(read.cells.find((cell) => cell.name === "look")?.status).toBe(
        "unexecuted",
      );
      expect(read.cells.find((cell) => cell.name === "make")?.status).toBe(
        "unexecuted",
      );
    } finally {
      await session.close();
    }
  }, 120_000);

  it("never runs a manual cell downstream of a binding it commits", async () => {
    const session = await mcp();
    const target = { host: "mori-compose", notebook: "marimo.mori" };
    try {
      await stopped(session, target);
      const committed = await session.call(Committed, "notebook_interact", {
        ...target,
        action: { kind: "binding", id: "recent", value: 20 },
      });
      const cells = committed.run?.executions.map((execution) => execution.cell) ?? [];
      expect(cells).toContain("releases");
      expect(cells).toContain("cadence");
      expect(cells).not.toContain("publish");
      expect(cells).not.toContain("write");
      expect(
        github.requests.some((request) => request.path.includes("per_page=20")),
      ).toBe(true);
    } finally {
      await session.close();
    }
  }, 120_000);

  it("runs reads, holds writes for a named run, and never shows a secret", async () => {
    const session = await mcp();
    const target = { host: "mori-hurl", notebook: "protocol.hurl" };
    const texts: Array<string> = [];
    const text = async (name: string, args: Readonly<Record<string, Schema.Json>>) => {
      const result = await session.text(name, args);
      texts.push(result);
      return result;
    };
    const Cells = Schema.Struct({
      cells: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          status: Schema.String,
          manual: Schema.optionalKey(Schema.Boolean),
          waits_for: Schema.optionalKey(Schema.String),
          output: Schema.optionalKey(Schema.String),
        }),
      ),
    });
    const Exchanged = Schema.Struct({
      run: Schema.NullOr(
        Schema.Struct({
          executions: Schema.Array(
            Schema.Struct({
              cell: Schema.optionalKey(Schema.NullOr(Schema.String)),
              outcome: Schema.optionalKey(Schema.String),
              http: Schema.optionalKey(
                Schema.Struct({
                  method: Schema.String,
                  status: Schema.Number,
                }),
              ),
            }),
          ),
        }),
      ),
      next: Schema.NullOr(Schema.String),
    });
    const cells = async () =>
      new Map(
        Schema.decodeUnknownSync(Schema.fromJsonString(Cells))(
          await text("notebook_read", target),
        ).cells.map((cell) => [cell.name, cell]),
      );
    const run = async (named?: ReadonlyArray<string>) =>
      Schema.decodeUnknownSync(Schema.fromJsonString(Exchanged))(
        await text(
          "notebook_run",
          named === undefined ? target : { ...target, cells: named },
        ),
      );
    try {
      // The demo ran the tour as it started, so every step is current.
      let read = await cells();
      const manual = [...read.values()].flatMap((cell) =>
        cell.manual === true ? [cell.name] : [],
      );
      expect(manual).toEqual(["create", "write", "start", "run", "stop", "delete"]);
      expect(read.get("value")).toMatchObject({ status: "current" });
      expect(read.get("value")?.output).toMatch(/^GET 200/);

      // A new document outdates every step after it, and value waits for run.
      await run(["create"]);
      read = await cells();
      expect(read.get("value")).toMatchObject({ waits_for: "run" });
      const stale = (await run()).run?.executions.map((execution) => execution.cell);
      expect(stale ?? []).not.toContain("value");
      expect(stale ?? []).not.toContain("write");

      await run(["write"]);
      await run(["start"]);
      const ran = await run(["run"]);
      expect(ran.run?.executions.map((execution) => execution.cell)).toEqual([
        "run",
        "value",
      ]);
      read = await cells();
      expect(read.get("value")?.status).toBe("current");
      await run(["stop"]);
      expect((await run(["delete"])).run?.executions[0]?.http).toMatchObject({
        method: "DELETE",
        status: 204,
      });

      const scratch = await text("notebook_execute", {
        ...target,
        code: "GET {{js_api}}/extensions/mori.value/notebooks/nb-0000000000000000/value?name=x&execution_id=e&update=0\nAuthorization: Bearer {{js_token}}\nHTTP 404",
      });
      expect(scratch).toContain("***");
      expect(
        Schema.decodeUnknownSync(Schema.fromJsonString(Exchanged))(scratch).run
          ?.executions[0]?.http,
      ).toMatchObject({ method: "GET", status: 404 });
      const value = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ value: Schema.String })),
      )(
        await text("data_query", {
          ...target,
          source: { kind: "variable", name: "sentence" },
        }),
      );
      expect(value.value).toBe("written over HTTP");
      const secret = await token("mori-js");
      for (const result of texts) {
        expect(result).not.toContain(secret);
      }
    } finally {
      await session.close();
    }
  }, 120_000);

  it("keeps an edited manual cell for a named run", async () => {
    const session = await mcp();
    const target = { host: "mori-hurl", notebook: "protocol.hurl" };
    try {
      await session.call(Read, "notebook_read", target);
      const edited = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ run: Schema.Null, next: Schema.String })),
      )(
        await session.text("notebook_edit", {
          ...target,
          edit: {
            kind: "cells",
            changes: [
              { kind: "set_parameter", cell: "create", name: "name", value: "walk" },
            ],
            run: true,
          },
        }),
      );
      expect(edited.next).toContain("create is manual");
      const read = await session.call(Read, "notebook_read", target);
      expect(read.cells.find((cell) => cell.name === "create")?.status).toBe(
        "outdated (edited)",
      );
    } finally {
      await session.close();
    }
  }, 120_000);
});
