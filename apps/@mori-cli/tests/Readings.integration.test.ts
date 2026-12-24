/**
 * One value reads the same wherever it is met: every engine binds the same row, and its
 * drawn table, its table's rows, its variable's value, and its CSV export all spell it as
 * `@mori/relations/Text` says.
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as NodeReadline from "node:readline";
import type { Readable, Writable } from "node:stream";
import * as NodeTimers from "node:timers/promises";
import * as NodeUrl from "node:url";
import { Format } from "@mori/compose";
import { Schemas } from "@mori/core/Protocol";
import * as Text from "@mori/relations/Text";
import * as Gateway from "@mori/view/Gateway";
import * as Table from "@mori/view/Table";
import { Effect, Layer, Option, Schema } from "effect";
import { Query, Renderer } from "effect/ui";
import { Html } from "effect/ui/html";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** How each value reads. An engine leaves out the kinds it does not have. */
const readings = {
  price: "1234.5678",
  sum: "0.30000000000000004",
  cost: "1999.99",
  tiny: "0.00001",
  year: "2024",
  id: "9007199254740993",
  paid: "12.30",
  day: "2026-01-02",
  clock: "2026-01-02 03:04:05.678",
  instant: "2026-01-02T03:04:05.678Z",
  bytes: "0x61",
  none: null,
  long: "x".repeat(300),
} as const;

const selected = [
  "1234.5678::DOUBLE AS price",
  "0.1::DOUBLE + 0.2::DOUBLE AS sum",
  "1999.99::DOUBLE AS cost",
  "0.00001::DOUBLE AS tiny",
  "2024::INTEGER AS year",
  "9007199254740993::BIGINT AS id",
  "12.30::DECIMAL(6,2) AS paid",
  "DATE '2026-01-02' AS day",
  "TIMESTAMP '2026-01-02 03:04:05.678' AS clock",
  "TIMESTAMPTZ '2026-01-02 03:04:05.678+00' AS instant",
  "'a'::BLOB AS bytes",
  "NULL::VARCHAR AS none",
  "repeat('x', 300) AS long",
];
const names = ["price", "sum", "cost", "tiny", "year"] as const;

/** Each engine's cell, which binds and shows `<engine>_row`, and the names it has. */
const engines = {
  sql: {
    code: `%%sql\nSELECT ${selected.join(", ")}`,
    has: Object.keys(readings),
  },
  malloy: {
    code: `%%malloy\nquery: malloy_row is duckdb.sql("""SELECT ${selected.filter((column) => !/instant|bytes/.test(column)).join(", ")}""") -> { select: * }`,
    has: Object.keys(readings).filter((name) => name !== "instant" && name !== "bytes"),
  },
  js: {
    code: '%%js\nconst js_row = [{ price: 1234.5678, sum: 0.1 + 0.2, cost: 1999.99, tiny: 0.00001, year: 2024, id: 9007199254740993n, instant: new Date("2026-01-02T03:04:05.678Z"), bytes: new Uint8Array([97]), none: null, long: "x".repeat(300) }];\njs_row',
    has: [...names, "id", "instant", "bytes", "none", "long"],
  },
  lua: {
    code: '%%lua\nlua_row = { { price = 1234.5678, sum = 0.1 + 0.2, cost = 1999.99, tiny = 0.00001, year = 2024, id = 9007199254740993, long = string.rep("x", 300) } }\nreturn lua_row',
    has: [...names, "id", "long"],
  },
  r: {
    code: '%%r\nr_row <- data.frame(price = 1234.5678, sum = 0.1 + 0.2, cost = 1999.99, tiny = 0.00001, year = 2024L, day = as.Date("2026-01-02"), instant = as.POSIXct("2026-01-02 03:04:05.678", tz = "UTC"), bytes = as.raw(97), none = NA_character_, long = strrep("x", 300))\nr_row',
    has: [...names, "day", "instant", "bytes", "none", "long"],
  },
} satisfies Record<
  string,
  { readonly code: string; readonly has: ReadonlyArray<string> }
>;

let state: string;
let hosts: ReadonlyArray<NodeChild.ChildProcess> = [];
let session: NodeChild.ChildProcessByStdio<Writable, Readable, null>;
let api: NodeHttp.Server;

const Reply = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.Number),
    result: Schema.optionalKey(
      Schema.Struct({
        content: Schema.optionalKey(
          Schema.Array(Schema.Struct({ text: Schema.String })),
        ),
      }),
    ),
  }),
);
const replies = new Map<number, (text: string) => void>();
let sent = 0;

/** Sends one MCP request and answers its text. */
const request = (method: string, params: Schema.JsonObject) =>
  new Promise<string>((resolve) => {
    sent += 1;
    replies.set(sent, resolve);
    session.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: sent, method, params }) + "\n",
    );
  });

const stop = (child: NodeChild.ChildProcess) =>
  new Promise<void>((resolve) => {
    child.once("exit", () => {
      resolve();
    });
    child.kill("SIGTERM");
  });

beforeAll(async () => {
  state = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-readings-"));
  api = NodeHttp.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      `[{"price":1234.5678,"sum":0.30000000000000004,"cost":1999.99,"tiny":0.00001,"year":2024,"id":9007199254740993,"none":null,"long":"${readings.long}"}]`,
    );
  });
  await new Promise<void>((resolve) => {
    api.listen(0, "127.0.0.1", resolve);
  });
  const address = api.address();
  const port = typeof address === "object" ? (address?.port ?? 0) : 0;
  const cells = {
    ...Object.fromEntries(
      Object.entries(engines).map(([engine, { code }]) => [`${engine}_row`, code]),
    ),
    hurl_row: `%%hurl\nGET http://127.0.0.1:${port}/\nHTTP 200`,
    record:
      '%%js\n({ sum: 0.1 + 0.2, id: 9007199254740993n, instant: new Date("2026-01-02T03:04:05.678Z"), bytes: new Uint8Array([97]) })',
    endless_r:
      "%%r\nendless_r <- data.frame(n = c(Inf, -Inf, NaN, NA, 2.5))\nendless_r",
    endless_js:
      "%%js\nconst endless_js = [Infinity, -Infinity, NaN, null, 2.5].map((n) => ({ n }));\nendless_js",
    // A Lua table has no missing values.
    endless_lua:
      "%%lua\nendless_lua = { { n = 1/0 }, { n = -1/0 }, { n = 0/0 }, { n = 2.5 } }\nreturn endless_lua",
    endless_sql:
      "%%sql\nSELECT unnest(['inf', '-inf', 'nan', NULL, '2.5'])::DOUBLE AS n",
  };
  const root = NodePath.join(state, "root");
  await NodeFs.mkdir(root);
  await NodeFs.writeFile(
    NodePath.join(root, "readings.mori"),
    Format.encode({
      cells: Object.entries(cells).map(([id, code]) => ({
        id: Schemas.CellId.make(id),
        name: id,
        code,
      })),
    }),
  );
  const file = NodePath.join(state, "readings.db");
  const db = new DatabaseSync(file);
  db.exec(
    `CREATE TABLE reading(price REAL, sum REAL, cost REAL, tiny REAL, year INTEGER, id INTEGER, bytes BLOB, none TEXT, long TEXT);
     INSERT INTO reading VALUES (1234.5678, 0.1 + 0.2, 1999.99, 0.00001, 2024, 9007199254740993, X'61', NULL, '${readings.long}')`,
  );
  db.close();
  hosts = [
    ["compose", root],
    ["sql", file],
  ].map(([kind = "", path = ""]) =>
    NodeChild.spawn("bun", [main, "serve", kind, path, "--port", "0"], {
      cwd: state,
      // A session zone east of UTC, which no reading may show.
      env: { ...process.env, XDG_STATE_HOME: state, TZ: "Europe/Vienna" },
      stdio: "ignore",
    }),
  );
  session = NodeChild.spawn("bun", [main, "mcp", "--name", "reader"], {
    cwd: state,
    env: { ...process.env, XDG_STATE_HOME: state, XDG_CACHE_HOME: state },
    stdio: ["pipe", "pipe", "ignore"],
  });
  NodeReadline.createInterface({ input: session.stdout }).on("line", (line) => {
    const { id, result } = Schema.decodeUnknownSync(Reply)(line);

    if (id !== undefined) {
      replies.get(id)?.(result?.content?.[0]?.text ?? "null");
      replies.delete(id);
    }
  });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "readings", version: "1.0.0" },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([...hosts, session].map(stop));
  api.close();
  await NodeFs.rm(state, { recursive: true, force: true });
}, 30_000);

/** Calls one tool and answers its JSON. */
const call = async <S extends Schema.ConstraintDecoder<unknown, never>>(
  schema: S,
  name: string,
  input: Schema.JsonObject,
): Promise<S["Type"]> =>
  Schema.decodeUnknownSync(Schema.fromJsonString(schema))(
    await request("tools/call", { name, arguments: input }),
  );

const Ran = Schema.Struct({
  run: Schema.Struct({
    executions: Schema.Array(
      Schema.Struct({
        cell: Schema.String,
        outcome: Schema.String,
        error: Schema.optionalKey(Schema.Json),
        output: Schema.optionalKey(Schema.Struct({ text: Schema.String })),
        table: Schema.optionalKey(
          Schema.Struct({
            execution_id: Schema.String,
            revision: Schema.String,
            columns: Schema.Array(Schema.String),
          }),
        ),
      }),
    ),
  }),
});
const Page = Schema.Struct({
  rows: Schema.Array(Schema.Array(Schema.NullOr(Schema.String))),
});
const Value = Schema.Struct({
  value: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
});
const Hosts = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      notebooks: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          path: Schema.NullOr(Schema.String),
          /** Listed where it differs from the path. */
          name: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
const Discovered = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String, url: Schema.String, token: Schema.String }),
);

/** The hosts the web app reaches through its gateway, each with its address and token. */
async function records() {
  const directory = NodePath.join(state, "marimo", "hosts-v1");
  const files = await NodeFs.readdir(directory);

  return Promise.all(
    files.map(async (file) =>
      Schema.decodeUnknownSync(Discovered)(
        await NodeFs.readFile(NodePath.join(directory, file), "utf8"),
      ),
    ),
  );
}

/** Answers the page's requests from the hosts, as the gateway does. */
const gateway: typeof globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname, search } = new URL(request.url);
  const [, name, rest] = /^\/api\/hosts\/([^/]+)\/marimo(\/.*)$/.exec(pathname) ?? [];
  const record = (await records()).find((entry) => entry.name === name);

  if (record === undefined || rest === undefined) {
    return new Response(null, { status: 404 });
  }
  const headers = new Headers(request.headers);
  headers.set("authorization", `Bearer ${record.token}`);

  return fetch(record.url + rest + search, {
    method: request.method,
    headers,
    body: request.method === "GET" ? null : await request.text(),
  });
};

const nothing = () => {};
const page = Layer.mergeAll(
  Query.layer(),
  Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
  Layer.succeed(Html.Host, {
    focus: nothing,
    blur: nothing,
    scrollIntoView: nothing,
    select: nothing,
    requestSubmit: () => false,
    showPicker: () => false,
    measure: () => ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
    }),
  }),
  Table.Deliver.layer.pipe(
    Layer.provide(Gateway.layer({ origin: "http://gateway.test", fetch: gateway })),
  ),
);

/** The rows of the CSV file that the web app's Export menu downloads. */
async function csv(args: Omit<Parameters<typeof Table.Deliver.make>[0], "format">) {
  const file = await Effect.runPromise(
    Effect.flatMap(Table.Deliver, (run) => run({ ...args, format: "csv" })).pipe(
      Effect.scoped,
      Effect.provide(page),
    ),
  );

  // No value here holds a comma, a quote, or a line break.
  return ((await file?.text()) ?? "")
    .trimEnd()
    .split("\r\n")
    .map((line) => line.split(","));
}

/** The hosts once both answer, with the notebook each serves. */
async function targets() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = (await call(Hosts, "catalog", {})).hosts.flatMap(
      ({ id, notebooks }) =>
        notebooks.flatMap((notebook) =>
          (notebook.name ?? notebook.path)?.startsWith("readings.")
            ? [{ host: id, notebook: notebook.id }]
            : [],
        ),
    );

    if (found.length === 2) {
      return found;
    }
    await NodeTimers.setTimeout(100);
  }
  throw new Error("The hosts did not start");
}

it("reads the same from every engine, in every place", async () => {
  const wrong: Array<unknown> = [];
  const check = (engine: string, place: string, found: unknown, wanted: unknown) => {
    if (JSON.stringify(found) !== JSON.stringify(wanted)) {
      wrong.push({ engine, place, found, wanted });
    }
  };
  const has = new Map<string, ReadonlyArray<string>>([
    ...Object.entries(engines).map(
      ([engine, { has }]) => [`${engine}_row`, has] as const,
    ),
    ["hurl_row", [...names, "id", "none", "long"]],
    ["reading", [...names, "id", "bytes", "none", "long"]],
  ]);
  const seen = new Set<string>();

  for (const target of await targets()) {
    const { run } = await call(Ran, "notebook_run", target);

    for (const { cell, output, table } of run.executions) {
      const engine = [...has.keys()].find((name) => cell.endsWith(name)) ?? cell;

      if (cell.startsWith("endless") && table !== undefined) {
        const { execution_id: execution, revision } = table;
        const { rows } = await call(Page, "data_query", {
          ...target,
          source: { kind: "table", execution_id: execution, revision },
        });

        const spelled = ["Infinity", "-Infinity", "NaN", null, "2.5"].filter(
          (text) => text !== null || cell !== "endless_lua",
        );
        check(cell, "table", rows.flat(), spelled);
        const { value } = await call(Value, "data_query", {
          ...target,
          source: { kind: "variable", name: cell },
        });
        check(
          cell,
          "variable",
          value.map(({ n = null }) => (typeof n === "number" ? Text.number(n) : n)),
          spelled,
        );
        check(
          cell,
          "drawn table",
          spelled.flatMap((text) => {
            const wanted = text ?? Text.missing;
            const lines = output?.text.split("\n") ?? [];
            return lines.some((line) => line.trim() === wanted) ? [] : [wanted];
          }),
          [],
        );
        check(cell, "type", /number|DOUBLE/.test(table.columns[0] ?? ""), true);
        seen.add(cell);
      }
      if (cell === "record") {
        expect(JSON.parse(output?.text ?? "null")).toEqual({
          sum: 0.1 + 0.2,
          id: readings.id,
          instant: readings.instant,
          bytes: readings.bytes,
        });
      }
      const kinds = has.get(engine);

      if (kinds === undefined || table === undefined) {
        continue;
      }
      seen.add(engine);
      const wanted = Object.fromEntries(
        Object.entries(readings).filter(([name]) => kinds.includes(name)),
      );
      const order = Object.keys(wanted);
      const columns = table.columns.map((column) => {
        const [name = "", type = ""] = column.split(": ");
        return { name, type };
      });
      const pick = (cells: ReadonlyArray<string | null | undefined> | undefined) =>
        Object.fromEntries(
          order.map((name) => [
            name,
            cells?.[columns.findIndex((column) => column.name === name)],
          ]),
        );
      const { execution_id: execution, revision } = table;
      const { rows } = await call(Page, "data_query", {
        ...target,
        source: { kind: "table", execution_id: execution, revision },
      });

      check(engine, "table", pick(rows[0]), wanted);
      const drawn = output?.text
        .split("\n")
        .map((line) => line.split("\t").map((text) => text.trim()))
        .find((cells) => cells.includes(readings.price));

      // An agent's text of a drawn table ends before the long value does.
      check(
        engine,
        "drawn table",
        { ...pick(drawn), long: null },
        {
          ...Object.fromEntries(
            order.map((name) => [name, wanted[name] ?? Text.missing]),
          ),
          long: null,
        },
      );
      const [header, ...exported] = await csv({
        target,
        source: { kind: "host", execution, revision },
        columns,
        query: { kind: "page", offset: 0, limit: 10 },
        label: engine,
      });

      check(
        engine,
        "CSV header",
        header,
        columns.map(({ name }) => name),
      );
      // CSV has no missing value, so an empty field stands for it.
      check(engine, "CSV", exported.map(pick), [
        Object.fromEntries(order.map((name) => [name, wanted[name] ?? ""])),
      ]);
      if (engine === "hurl_row") {
        continue;
      }
      const { value } = await call(Value, "data_query", {
        ...target,
        source: { kind: "variable", name: engine },
      });

      check(
        engine,
        "variable",
        Object.fromEntries(
          order.map((name) => {
            const field = value[0]?.[name] ?? null;
            return [name, typeof field === "number" ? Text.number(field) : field];
          }),
        ),
        wanted,
      );
    }
  }
  expect(wrong).toEqual([]);
  expect([...seen].toSorted()).toEqual(
    [...has.keys(), "endless_js", "endless_lua", "endless_r", "endless_sql"].toSorted(),
  );
}, 120_000);
