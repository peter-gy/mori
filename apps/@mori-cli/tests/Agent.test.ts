import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUrl from "node:url";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));
const checkout = process.env.MARIMO_CHECKOUT;

let state: string;
let demo: NodeChild.ChildProcess;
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
      ...(checkout ? ["--marimo", checkout] : []),
    ],
    {
      cwd: state,
      env: { ...process.env, XDG_STATE_HOME: state, MARIMO_CHECKOUT: "" },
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
      if (output.includes("Ctrl-C to stop")) {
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
  await NodeFs.rm(state, { recursive: true, force: true });
}, 30_000);

/** Runs `mori agent` with the demo's discovery records. */
async function agent(...args: ReadonlyArray<string>) {
  const child = NodeChild.spawn("bun", [main, "agent", ...args], {
    cwd: state,
    env: { ...process.env, XDG_STATE_HOME: state },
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
    result: Schema.optionalKey(Schema.Json),
    error: Schema.optionalKey(Schema.Json),
  }),
);
const Initialized = Schema.Struct({ instructions: Schema.String });
const Listed = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
});
const Called = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
  isError: Schema.optionalKey(Schema.Boolean),
});

/** A tool's failure, as every tool reports one. */
const Failed = Schema.Struct({
  problem: Schema.Struct({ title: Schema.String, status: Schema.Number }),
  next: Schema.String,
  outcome: Schema.String,
});

/** Spawns `mori mcp` and speaks newline-delimited JSON-RPC to it, as a harness does. */
async function mcp() {
  const child = NodeChild.spawn("bun", [main, "mcp", "--name", "test-agent"], {
    cwd: state,
    env: { ...process.env, XDG_STATE_HOME: state },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  const pending = new Map<number, (message: typeof Message.Type) => void>();
  let next = 1;
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = Schema.decodeUnknownSync(Message)(line);
    if (message.id !== undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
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
  return {
    instructions,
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
          attached: Schema.Array(Schema.String),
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
      name: Schema.String,
      parameters: Schema.Array(
        Schema.Struct({ name: Schema.String, value: Schema.Json, kind: Schema.String }),
      ),
    }),
  ),
  guide: Schema.Union([Schema.String, Schema.Struct({ unchanged: Schema.Boolean })]),
  cursor: Schema.NullOr(Schema.String),
});

describe("mori mcp", () => {
  it("lists the hosts and reads a notebook with its guide", async () => {
    const session = await mcp();
    try {
      expect(session.instructions).toContain("Working with mori notebooks");
      expect(session.instructions).toContain("`mori-sql`");
      expect(await session.tools()).toEqual(
        expect.arrayContaining(["catalog_read", "notebook_read", "notebook_follow"]),
      );

      const catalog = await session.call(Catalog, "catalog_read", {});
      expect(catalog.hosts.map((host) => host.id)).toEqual(
        expect.arrayContaining([
          "mori-compose",
          "mori-js",
          "mori-lua",
          "mori-malloy",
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
        cells: ["since", "monthly"],
      });
      expect(read.languages).toContain("sql");
      expect(read.cells.find((cell) => cell.name === "since")?.parameters).toEqual([
        { name: "since", value: "2024-01-01", kind: "text" },
      ]);
      expect(read.guide).toEqual(
        expect.stringContaining("Working with mori notebooks"),
      );
      expect(read.cursor).toEqual(expect.any(String));

      const again = await session.call(Read, "notebook_read", {
        host: "mori-sql",
        notebook: "ecommerce_analytics.duckdb",
        code: false,
      });
      expect(again.guide).toEqual(expect.objectContaining({ unchanged: true }));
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
      const catalog = await session.call(Catalog, "catalog_read", { host: "mori-js" });
      const pricing = catalog.hosts[0]?.notebooks.find(
        (notebook) => notebook.path === "pricing.js",
      );
      expect(pricing?.attached).toContain("test-agent");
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
      expect(failed.next).toContain("catalog_read");
    } finally {
      await session.close();
    }
  }, 60_000);
});

describe("mori agent", () => {
  it("prints the connect instructions and the tools", async () => {
    const run = await agent();
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Working with mori notebooks");
    expect(run.stdout).toContain("notebook_read");
  }, 60_000);

  it("calls a tool with JSON and prints its JSON result", async () => {
    const run = await agent(
      "notebook_read",
      JSON.stringify({ host: "mori-lua", notebook: "physics.lua", code: false }),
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
    expect(failed.next).toContain("catalog_read");
  }, 60_000);
});
