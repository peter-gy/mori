/**
 * One value reads the same wherever it is met: every engine binds the same row, and its
 * drawn table, its table's rows, and its variable's value all spell it as
 * `@mori/relations/Text` says.
 */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { Readable, Writable } from "node:stream";
import * as NodeTimers from "node:timers/promises";
import * as NodeUrl from "node:url";
import { Format } from "@mori/compose";
import { Schemas } from "@mori/core/Protocol";
import * as Text from "@mori/relations/Text";
import { Schema } from "effect";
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
    code: '%%js\nconst js_row = [{ price: 1234.5678, sum: 0.1 + 0.2, cost: 1999.99, tiny: 0.00001, year: 2024, id: 9007199254740993n, bytes: new Uint8Array([97]), none: null, long: "x".repeat(300) }];\njs_row',
    has: [...names, "id", "bytes", "none", "long"],
  },
  lua: {
    code: '%%lua\nlua_row = { { price = 1234.5678, sum = 0.1 + 0.2, cost = 1999.99, tiny = 0.00001, year = 2024, long = string.rep("x", 300) } }\nreturn lua_row',
    has: [...names, "long"],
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
let host: NodeChild.ChildProcess;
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
    moments_row: '%%js\n[{ instant: new Date("2026-01-02T03:04:05.678Z") }]',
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
  host = NodeChild.spawn("bun", [main, "serve", "compose", root, "--port", "0"], {
    cwd: state,
    // A session zone east of UTC, which no reading may show.
    env: { ...process.env, XDG_STATE_HOME: state, TZ: "Europe/Vienna" },
    stdio: "ignore",
  });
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
  await Promise.all([stop(host), stop(session)]);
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

it("reads the same from every engine, in every place", async () => {
  const target = { host: "mori-compose", notebook: "readings.mori" };
  const Listed = Schema.Struct({ hosts: Schema.Array(Schema.Json) });

  for (let attempt = 0; attempt < 100; attempt++) {
    const { hosts } = await call(Listed, "catalog", {});
    if (hosts.length > 0) {
      break;
    }
    await NodeTimers.setTimeout(100);
  }
  const { run } = await call(Ran, "notebook_run", target);
  const executions = new Map(run.executions.map((entry) => [entry.cell, entry]));
  const expected = (has: ReadonlyArray<string>) =>
    Object.fromEntries(Object.entries(readings).filter(([name]) => has.includes(name)));
  const wrong: Array<unknown> = [];
  const check = (engine: string, place: string, found: unknown, wanted: unknown) => {
    if (JSON.stringify(found) !== JSON.stringify(wanted)) {
      wrong.push({ engine, place, found, wanted });
    }
  };
  const hurl = [...names, "id", "none", "long"];

  for (const [engine, has] of [
    ...Object.entries(engines).map(([engine, { has }]) => [engine, has] as const),
    ["hurl", hurl] as const,
    ["moments", ["instant"]] as const,
  ]) {
    const execution = executions.get(`${engine}_row`);
    const table = execution?.table;

    if (table === undefined) {
      wrong.push({ engine, execution });
      continue;
    }
    const wanted = expected(has);
    const columns = table.columns.map((column) => column.split(":")[0] ?? "");
    const { rows } = await call(Page, "data_query", {
      ...target,
      source: {
        kind: "table",
        execution_id: table.execution_id,
        revision: table.revision,
      },
    });
    const order = Object.keys(wanted);

    check(
      engine,
      "table",
      Object.fromEntries(order.map((name) => [name, rows[0]?.[columns.indexOf(name)]])),
      wanted,
    );
    const drawn = execution?.output?.text
      .split("\n")
      .map((line) => line.split("\t"))
      .find((cells) => cells.includes(wanted["price"] ?? wanted["instant"] ?? ""));

    // An agent's text of a drawn table ends before the long value does.
    const short = order.filter((name) => name !== "long");

    check(
      engine,
      "drawn table",
      Object.fromEntries(
        short.map((name) => [name, drawn?.[columns.indexOf(name)]?.trim()]),
      ),
      Object.fromEntries(short.map((name) => [name, wanted[name] ?? Text.missing])),
    );
    if (engine === "hurl" || engine === "moments") {
      continue;
    }
    const { value } = await call(Value, "data_query", {
      ...target,
      source: { kind: "variable", name: `${engine}_row` },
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
  expect(wrong).toEqual([]);
  expect(JSON.parse(executions.get("record")?.output?.text ?? "null")).toEqual({
    sum: 0.1 + 0.2,
    id: readings.id,
    instant: readings.instant,
    bytes: readings.bytes,
  });
}, 120_000);
