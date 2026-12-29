/**
 * One value reads the same wherever it is met: every engine binds the same row, and its
 * drawn table, its table's rows, its variable's value, and its CSV export all spell it as
 * `@mori/relations/Text` says. Every engine also reads a clock time as the same moment,
 * and takes a large double of a SQL table, on a server whose own zone is not UTC.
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
import * as Served from "@mori/core/testing/Served";
import { implementation as Mojo } from "@mori/mojo/host";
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
const mojo = Served.installed(Mojo);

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
  ...(mojo && {
    mojo: {
      code: [
        "%%mojo",
        "@fieldwise_init",
        "struct Row(Copyable, Movable):",
        "    var price: Float64",
        "    var sum: Float64",
        "    var cost: Float64",
        "    var tiny: Float64",
        "    var year: Int",
        "    var id: Int64",
        "    var none: Optional[String]",
        "    var long: String",
        // Runtime operands, since the compiler adds two literals exactly.
        "var tenth: Float64 = 0.1",
        'var mojo_row = [Row(1234.5678, tenth + 0.2, 1999.99, 0.00001, 2024, 9007199254740993, None, "x" * 300)]',
        "mojo_row",
      ].join("\n"),
      has: [...names, "id", "none", "long"],
    },
  }),
} satisfies Record<
  string,
  { readonly code: string; readonly has: ReadonlyArray<string> }
>;

/** The hours around the night when clocks in Vienna skip from 02:00 to 03:00. */
const night = [0, 1, 2, 3].map((hour) => String(Date.UTC(2026, 2, 29, hour) / 1000));

/** Cells that read a clock time in their own language, as seconds since 1970. */
const clocks = {
  clock_sql: "%%sql\nSELECT epoch(ts::TIMESTAMPTZ)::BIGINT AS n FROM night ORDER BY n",
  clock_js:
    "%%js\nconst clock_js = night.map(({ ts }) => ({ n: new Date(ts).getTime() / 1000 }));\nclock_js",
  clock_lua: [
    "%%lua",
    "clock_lua = {}",
    "for i, row in ipairs(night) do",
    '  local y, m, d, h = row.ts:match("(%d+)-(%d+)-(%d+) (%d+)")',
    "  clock_lua[i] = { n = os.time({ year = y, month = m, day = d, hour = h }) }",
    '  assert(os.date("%H", clock_lua[i].n) == h)',
    "end",
    "return clock_lua",
  ].join("\n"),
  clock_r:
    "%%r\nclock_r <- data.frame(n = as.numeric(as.POSIXct(night$ts)))\nstopifnot(format(as.POSIXct(night$ts[3]), '%H') == '02')\nclock_r",
  clock_malloy:
    "%%malloy\nquery: clock_malloy is night -> { select: n is seconds(@1970-01-01 00:00:00 to ts); order_by: n }",
  // Mojo reads a clock time as text and has no calendar, so these cells count the hours.
  ...(mojo && {
    clock_mojo: [
      "%%mojo",
      "@fieldwise_init",
      "struct Moment(Copyable, Movable):",
      "    var n: Int",
      "var clock_mojo = List[Moment]()",
      "for row in night:",
      `    clock_mojo.append(Moment(${night[0]} + 3600 * Int(row.ts[byte=11:13])))`,
      "clock_mojo",
    ].join("\n"),
  }),
};

/** Cells that read the two large doubles of the SQL table `far`. */
const far = {
  far_js: "%%js\nconst far_js = far.map((row) => ({ ...row }));\nfar_js",
  far_lua:
    '%%lua\nassert(math.type(far[1].b) == "float")\nfar_lua = { { a = far[1].a, b = far[1].b } }\nreturn far_lua',
  far_r: "%%r\nfar_r <- data.frame(a = far$a, b = far$b)\nfar_r",
  ...(mojo && {
    far_mojo: "%%mojo\nvar far_mojo = far.copy()\nfar_mojo",
  }),
  // Through a scalar of each engine, back into a column of SQL.
  far_sql: `%%sql\nfar_sql = mo.sql(f"""SELECT {js_far} AS a, {r_far} AS b""")`,
};

const crossings = {
  night:
    "%%sql\nSELECT TIMESTAMP '2026-03-29 00:00:00' + INTERVAL (i) HOUR AS ts FROM range(4) t(i) ORDER BY ts",
  ...clocks,
  moments: "%%sql\nSELECT ts::TIMESTAMPTZ AS at FROM night",
  clock_chart:
    "%%js\nchart.line(night.map(({ ts }, v) => ({ ts: new Date(ts), v })), { x: 'ts', y: 'v' })",
  far: "%%sql\nSELECT 1e300::DOUBLE AS a, 1e17::DOUBLE AS b",
  js_far: "%%js\nconst js_far = far[0].a;",
  r_far: "%%r\nr_far <- far$b",
  ...far,
};

/** A composite document of these cells, by name. */
const encode = (cells: Readonly<Record<string, string>>) =>
  Format.encode({
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Schemas.CellId.make(id),
      name: id,
      code,
    })),
  });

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
  await NodeFs.writeFile(NodePath.join(root, "readings.mori"), encode(cells));
  await NodeFs.writeFile(NodePath.join(root, "crossings.mori"), encode(crossings));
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
            export: Schema.optionalKey(Schema.Array(Schema.String)),
          }),
        ),
      }),
    ),
  }),
});
const Selection = Schema.Struct({ sql: Schema.String });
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

/** The notebooks called `name`, once `count` hosts serve one. */
async function targets(name: string, count: number) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = (await call(Hosts, "catalog", {})).hosts.flatMap(
      ({ id, notebooks }) =>
        notebooks.flatMap((notebook) =>
          (notebook.name ?? notebook.path)?.startsWith(name + ".")
            ? [{ host: id, notebook: notebook.id }]
            : [],
        ),
    );

    if (found.length === count) {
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
  /** The tables whose query an agent read, which are those that list `sql`. */
  const queried = new Set<string>();

  for (const target of await targets("readings", 2)) {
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
      if (table.export?.includes("sql") === true) {
        const { sql } = await call(Selection, "data_query", {
          ...target,
          source: {
            kind: "selection_sql",
            execution_id: execution,
            revision,
            selection: {},
          },
        });

        check(engine, "query", /select/i.test(sql), true);
        queried.add(engine);
      }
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
        source: { kind: "host", execution, revision, exports: [] },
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
  expect([...queried]).toEqual(["reading"]);
  expect([...seen].toSorted()).toEqual(
    [...has.keys(), "endless_js", "endless_lua", "endless_r", "endless_sql"].toSorted(),
  );
}, 120_000);

it("reads a clock time as one moment, and a double of any size, in every engine", async () => {
  const [target] = await targets("crossings", 1);
  const doubles = [Text.number(1e300), Text.number(1e17)];
  const wanted = new Map<string, ReadonlyArray<ReadonlyArray<string>>>([
    ["moments", [["2026-03-29T02:00:00Z"]]],
    [
      "clock_chart",
      [["2026-03-29 00:00", "00:30", "01:00", "01:30", "02:00", "02:30", "03:00"]],
    ],
    ...Object.keys(clocks).map(
      (cell) => [cell, night.map((seconds) => [seconds])] as const,
    ),
    ...Object.keys(far).map((cell) => [cell, [doubles]] as const),
  ]);
  const found = new Map<string, unknown>();

  // Few cells at a time, whose results the reply then shows in full.
  for (const cells of [
    Object.keys(clocks),
    Object.keys(far),
    ["clock_chart", "moments"],
  ]) {
    const { run } = await call(Ran, "notebook_run", { ...target, cells });

    for (const { cell, error, output, table } of run.executions) {
      if (cell === "clock_chart") {
        // The axis starts with the first hour's date, and names no hour twice.
        found.set(cell, [output?.text.match(/\d{4}-\d\d-\d\d \d\d:\d\d|\d\d:\d\d/g)]);
      } else if (cell === "moments") {
        // A viewer's filter without a zone means UTC, as the column shows it.
        const { rows } = await call(Page, "data_query", {
          ...target,
          source: {
            kind: "table",
            execution_id: table?.execution_id ?? "",
            revision: table?.revision ?? "",
            query: {
              kind: "page",
              offset: 0,
              limit: 10,
              filters: [{ column: 0, op: "eq", value: "2026-03-29 02:00:00" }],
            },
          },
        });

        found.set(cell, rows);
      } else if (wanted.has(cell)) {
        if (cell in far) {
          // Neither double turned into an integer on its way.
          expect(table?.columns).toEqual([
            expect.stringMatching(/^a: (?:DOUBLE|number)$/),
            expect.stringMatching(/^b: (?:DOUBLE|number)$/),
          ]);
        }
        found.set(
          cell,
          table === undefined
            ? error
            : (
                await call(Page, "data_query", {
                  ...target,
                  source: {
                    kind: "table",
                    execution_id: table.execution_id,
                    revision: table.revision,
                  },
                })
              ).rows,
        );
      }
    }
  }
  expect(found).toEqual(wanted);
}, 120_000);

it("reads the local time of a SQLite cell as UTC", async () => {
  const [composite] = await targets("crossings", 1);
  const target = (await targets("readings", 2)).find(
    ({ host }) => host !== composite?.host,
  );
  const reply = await request("tools/call", {
    name: "notebook_execute",
    arguments: {
      ...target,
      code: "SELECT strftime('%s', '2026-03-29 02:30:00', 'utc') AS n",
    },
  });

  expect(reply).toContain(String(Date.UTC(2026, 2, 29, 2, 30) / 1000));
}, 60_000);
