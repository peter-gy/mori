import { Query, Renderer } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Relations from "@mori/protocol/Relations";
import { Schemas } from "@mori/protocol/Schemas";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";
import { vi } from "vite-plus/test";
import * as Gateway from "../src/Gateway.ts";
import * as Snapshot from "../src/Snapshot.ts";
import * as Table from "../src/Table.ts";
import { cell, ran, state } from "./fixtures.ts";

const target = { host: "custom", notebook: "n1" };
const tableActions = ["mori.relation.query"];
const columns = [
  { name: "revenue", type: "BIGINT" },
  { name: "revenue", type: "VARCHAR" },
];

const tableLayer = Layer.merge(Table.Read.layer, Query.layer()).pipe(
  Layer.provide(
    Layer.succeed(
      Gateway.Service,
      Gateway.make({
        origin: "http://example.test",
        fetch: () =>
          Promise.reject(new Error("An inline result has no network request")),
      }),
    ),
  ),
);

it("uses a retained descriptor only for the displayed execution and advertised operation", () => {
  const source = cell("price", "price()");
  const execution = ran("previous", source);
  const next = ran("next", source, {}, "2026-11-27T12:00:02.000Z");
  const running = Schema.decodeUnknownSync(Schemas.Execution)({
    ...next,
    state: { status: "running", started_at: next.created_at },
  });
  const descriptor = {
    revision: Relations.Revision.make("previous-table"),
    columns,
    rows: 300,
  };
  const output = Schema.decodeUnknownSync(Schemas.Output)({
    id: "output",
    execution_id: execution.id,
    media: Relations.attach(
      { mimetype: "text/html", data: "<table></table>" },
      descriptor,
    ),
  });
  const current = state({
    cells: [source],
    graph: {},
    executions: [execution, running],
  });
  const projected = Snapshot.projector();
  const results = {
    ...current,
    outputs: new Map([[output.id, output]]),
  };
  const visible = projected(results).cells[0].output;
  assert.equal(projected(results).cells[0].execution, "next");
  assert.deepEqual(Table.source(visible, tableActions), {
    revision: Relations.Revision.make("previous-table"),
    columns,
    rows: 300,
    source: {
      kind: "host",
      execution: "previous",
      revision: "previous-table",
      exports: [],
    },
  });
  assert.isNull(Table.source(visible, []));
  const truncated = {
    ...output,
    media: Relations.attach(
      { mimetype: "text/html", data: "<table></table>" },
      { ...descriptor, truncated: true },
    ),
  };
  assert.isTrue(
    Table.source(
      projected({ ...results, outputs: new Map([[output.id, truncated]]) }).cells[0]
        .output,
      tableActions,
    )?.truncated,
  );
  const aged = {
    ...output,
    media: Relations.attach(
      { mimetype: "text/html", data: "<table></table>" },
      { ...descriptor, since_run: "changed" },
    ),
  };
  assert.equal(
    Table.source(
      projected({ ...results, outputs: new Map([[output.id, aged]]) }).cells[0].output,
      tableActions,
    )?.since_run,
    "changed",
  );
  const recycledId = Schema.decodeUnknownSync(Schemas.Output)({
    ...output,
    execution_id: next.id,
    media: { mimetype: "text/plain", data: "3" },
  });
  assert.isNull(
    Table.source(
      projected({
        ...results,
        outputs: new Map([[output.id, recycledId]]),
      }).cells[0].output,
      tableActions,
    ),
  );
});

it("offers Parquet only for a table whose descriptor lists it", () => {
  const source = cell("mixed", "mixed()");
  const execution = ran("mixed", source);
  const current = state({ cells: [source], graph: {}, executions: [execution] });
  const shown = (descriptor: Relations.Descriptor) =>
    Snapshot.projector()({
      ...current,
      outputs: new Map([
        [
          "result",
          Schema.decodeUnknownSync(Schemas.Output)({
            id: "result",
            execution_id: execution.id,
            media: Relations.attach({ mimetype: "text/plain", data: "n" }, descriptor),
          }),
        ],
      ]),
    }).cells[0].output;
  const operations = ["mori.relation.query", "mori.relation.export"];
  const descriptor = { revision: Relations.Revision.make("t1"), columns, rows: 2 };

  assert.deepEqual(Table.source(shown(descriptor), operations)?.source, {
    kind: "host",
    execution: "mixed",
    revision: "t1",
    exports: [],
  });
  assert.deepEqual(
    Table.source(shown({ ...descriptor, export: ["parquet", "sql"] }), operations)
      ?.source,
    { kind: "host", execution: "mixed", revision: "t1", exports: ["parquet", "sql"] },
  );
  assert.deepEqual(
    Table.source(shown({ ...descriptor, export: ["parquet"] }), tableActions)?.source,
    { kind: "host", execution: "mixed", revision: "t1", exports: [] },
  );
});

it("projects a descriptor when the output describes a table and nothing to draw", () => {
  const source = cell("price", "price()");
  const execution = ran("query", source);
  const output = Schema.decodeUnknownSync(Schemas.Output)({
    id: "result",
    execution_id: execution.id,
    media: Relations.attach(null, {
      revision: Relations.Revision.make("query-table"),
      columns,
      rows: 13,
    }),
  });
  const current = state({ cells: [source], graph: {}, executions: [execution] });
  if (current.notebook === null) {
    throw new Error("Expected a notebook");
  }
  const snapshot = Snapshot.fromState({
    ...current,
    notebook: { ...current.notebook, operations: tableActions },
    outputs: new Map([[output.id, output]]),
  });
  assert.equal(Table.source(snapshot.cells[0].output, snapshot.operations)?.rows, 13);
});

it.effect(
  "queries compatible inline rows by ordinal and profiles beyond the current page",
  () =>
    Effect.gen(function* () {
      const table = Table.source(
        {
          mimetype: "text/csv; charset=utf-8",
          data: 'revenue,revenue,region\r\n9007199254740993,first,East\r\n9007199254740992,second,East\r\n2,third,West\r\n,"",East\r\n',
        },
        [],
      );
      if (table === null) {
        return yield* Effect.die("Expected a CSV relation");
      }
      const args = {
        target,
        source: table.source,
      };
      const filters: ReadonlyArray<Relations.Filter> = [
        { column: 2, op: "eq", value: "East" },
      ];
      const page = yield* Table.Read.get({
        ...args,
        query: {
          kind: "page",
          columns: [1, 0],
          limit: 1,
          offset: 1,
          filters,
          sort: [{ column: 0, direction: "asc" }],
        },
      });
      assert.deepEqual(page, {
        kind: "page",
        offset: 1,
        total: 3,
        rows: [["first", "9007199254740993"]],
      });
      const summary = yield* Table.Read.get({
        ...args,
        query: { kind: "profile", column: 0, filters },
      });
      assert.include(summary, {
        kind: "profile",
        total: 3,
        distinct: 2,
        nulls: 1,
        min: "9007199254740992",
        max: "9007199254740993",
      });
    }).pipe(Effect.provide(tableLayer)),
);

it("keeps scalar JSON and authored HTML as media", () => {
  for (const media of [
    { mimetype: "application/json", data: '{"x":2}' },
    { mimetype: "application/json", data: "[1,2,3]" },
    { mimetype: "text/html", data: "<table><tr><td>text</td></tr></table>" },
  ]) {
    assert.isNull(Table.source(media, tableActions));
  }
});

const exportArgs = {
  target,
  source: {
    kind: "host",
    execution: "previous",
    revision: "previous-table",
    exports: ["parquet"],
  },
  columns,
  query: { kind: "page", offset: 10, limit: 10, columns: [1], search: "large" },
  label: "Revenue",
  format: "parquet",
} as const;

const commandFramework = Layer.mergeAll(
  Query.layer(),
  Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
  Layer.succeed(Html.Host, {
    focus: () => {},
    blur: () => {},
    scrollIntoView: () => {},
    select: () => {},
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
);

function exportToFile(fetch: typeof globalThis.fetch, args: ExportArgs = exportArgs) {
  const write = vi.fn(() => Promise.resolve());
  const close = vi.fn(() => Promise.resolve());
  const abort = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  vi.stubGlobal("showSaveFilePicker", () =>
    Promise.resolve({ createWritable: () => Promise.resolve({ write, close, abort }) }),
  );
  return {
    write,
    close,
    abort,
    run: deliver(args, fetch),
  };
}

type ExportArgs = Parameters<typeof Table.Deliver.make>[0];

function deliver(args: ExportArgs, fetch: typeof globalThis.fetch) {
  return Effect.flatMap(Table.Deliver, (run) => run(args)).pipe(
    Effect.scoped,
    Effect.provide(commandFramework),
    Effect.provide(
      Table.Deliver.layer.pipe(
        Layer.provide(Gateway.layer({ origin: "http://example.test", fetch })),
      ),
    ),
  );
}

it("aborts the save file if a Parquet response ends early", async () => {
  const requested = vi.fn();
  const file = exportToFile(async (input, init) => {
    const request = new Request(input, init);
    requested(new URL(request.url).pathname, await request.json());
    return new Response(Uint8Array.of(1, 2, 3), {
      headers: {
        "content-type": Relations.exportMediaTypes.parquet,
        "content-length": "20",
      },
    });
  });
  try {
    const result = await Effect.runPromise(Effect.result(file.run));
    assert.equal(result._tag, "Failure");
    assert.deepEqual(requested.mock.calls, [
      [
        "/api/hosts/custom/marimo/extensions/mori.relation/notebooks/n1/executions/previous/export",
        {
          format: "parquet",
          revision: "previous-table",
          selection: { columns: [1], search: "large" },
        },
      ],
    ]);
    assert.equal(file.write.mock.calls.length, 1);
    assert.equal(file.close.mock.calls.length, 0);
    assert.equal(file.abort.mock.calls.length, 1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("cancels the Parquet response and discards the save file", async () => {
  const started = Promise.withResolvers<void>();
  const canceled = Promise.withResolvers<void>();
  const file = exportToFile(() =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            started.resolve();
            return canceled.promise;
          },
          cancel() {
            canceled.resolve();
          },
        }),
        {
          headers: {
            "content-type": Relations.exportMediaTypes.parquet,
            "content-length": "20",
          },
        },
      ),
    ),
  );
  try {
    const controller = new AbortController();
    const exported = Effect.runPromiseExit(file.run, { signal: controller.signal });
    await started.promise;
    controller.abort();
    assert.equal((await exported)._tag, "Failure");
    await canceled.promise;
    assert.equal(file.close.mock.calls.length, 0);
    assert.equal(file.abort.mock.calls.length, 1);
  } finally {
    vi.unstubAllGlobals();
  }
});

const textExport = {
  ...exportArgs,
  query: {
    ...exportArgs.query,
    columns: [1, 0],
    sort: [{ column: 1, direction: "asc" }],
  },
  format: "csv",
} as const;

async function pageRequest(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const body = Schema.decodeUnknownSync(
    Schema.Struct({ revision: Schema.String, query: Table.PageQuery }),
  )(await request.json());
  return { request, ...body };
}

it.each([
  ["csv", 'revenue,revenue\r\n"a,b",1\r\n"",2\r\n,3\r\n'],
  ["tsv", 'revenue\trevenue\r\na,b\t1\r\n""\t2\r\n\t3\r\n'],
  [
    "json",
    '{"columns":[{"name":"revenue","type":"VARCHAR"},{"name":"revenue","type":"BIGINT"}],"rows":[["a,b",1],["",2],[null,3]]}',
  ],
] as const)(
  "delivers the full %s selection as a file without a picker",
  async (format, expected) => {
    const offsets: Array<number> = [];
    const file = await Effect.runPromise(
      deliver({ ...textExport, format }, async (input, init) => {
        const { request, revision, query } = await pageRequest(input, init);
        assert.equal(
          new URL(request.url).pathname,
          "/api/hosts/custom/marimo/extensions/mori.relation/notebooks/n1/executions/previous/query",
        );
        assert.equal(revision, "previous-table");
        assert.deepEqual(query.columns, [1, 0]);
        assert.deepEqual(query.sort, [{ column: 1, direction: "asc" }]);
        assert.equal(query.search, "large");
        offsets.push(query.offset);
        const rows = [
          ["a,b", "1"],
          ["", "2"],
          [null, "3"],
        ];
        assert.equal(query.encoding, format === "json" ? "json" : undefined);
        const page = rows.slice(query.offset, query.offset + 1);
        return Response.json({
          kind: "page",
          encoding: query.encoding,
          offset: query.offset,
          total: rows.length,
          rows:
            format === "json"
              ? page.map(([text, number]) => [
                  text === null ? null : JSON.stringify(text),
                  number,
                ])
              : page,
        });
      }),
    );
    assert.equal(file?.name, `Revenue.${format}`);
    assert.equal(await file?.text(), expected);
    assert.deepEqual(offsets, [0, 1, 2]);
  },
);

it("reports a dismissed save picker before requesting any rows", async () => {
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  vi.stubGlobal("showSaveFilePicker", () =>
    Promise.reject(new DOMException("", "AbortError")),
  );
  const fetch = vi.fn(() => Promise.reject(new Error("Unexpected request")));
  try {
    const result = await Effect.runPromise(Effect.flip(deliver(textExport, fetch)));
    assert.equal(result.message, "Export cancelled.");
    assert.equal(fetch.mock.calls.length, 0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("bounds a pickerless export by UTF-8 bytes", async () => {
  const offsets: Array<number> = [];
  const value = "ü".repeat(384 * 1024);
  const result = await Effect.runPromise(
    Effect.flip(
      deliver(textExport, async (input, init) => {
        const { query } = await pageRequest(input, init);
        offsets.push(query.offset);
        return Response.json({
          kind: "page",
          offset: query.offset,
          total: 1000,
          rows: Array.from({ length: 4 }, () => [value, "1"]),
        });
      }),
    ),
  );
  assert.include(result.message, "64 MiB browser download limit");
  assert.lengthOf(offsets, 22);
  assert.equal(offsets.at(-1), 84);
});

it("closes a native save file after writing the last JSON page", async () => {
  const file = exportToFile(
    async (input, init) => {
      const { query } = await pageRequest(input, init);
      return Response.json({
        kind: "page",
        offset: query.offset,
        total: 2,
        encoding: "json",
        rows: [[String(query.offset), null]],
      });
    },
    { ...textExport, format: "json" },
  );
  try {
    assert.isNull(await Effect.runPromise(file.run));
    assert.deepEqual(file.write.mock.calls, [
      [
        '{"columns":[{"name":"revenue","type":"VARCHAR"},{"name":"revenue","type":"BIGINT"}],"rows":[',
      ],
      ["[0,null]"],
      [",[1,null]"],
      ["]}"],
    ]);
    assert.equal(file.close.mock.calls.length, 1);
    assert.equal(file.abort.mock.calls.length, 0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["stale", "failed", "inconsistent"] as const)(
  "discards a text export when a later page is %s",
  async (kind) => {
    const file = exportToFile(async (input, init) => {
      const { query } = await pageRequest(input, init);
      if (query.offset === 0) {
        return Response.json({
          kind: "page",
          offset: 0,
          total: 2,
          rows: [["a", "1"]],
        });
      }
      switch (kind) {
        case "stale":
          return Response.json(
            {
              type: "urn:mori:problem:stale-relation",
              title: "Stale relation",
              status: 412,
              revision: "new",
            },
            { status: 412, headers: { "content-type": "application/problem+json" } },
          );
        case "failed":
          return Response.json({ detail: "The next page failed." }, { status: 500 });
        case "inconsistent":
          return Response.json({ kind: "page", offset: 1, total: 1, rows: [] });
      }
    }, textExport);
    try {
      const error = await Effect.runPromise(Effect.flip(file.run));
      assert.equal(error.stale === true, kind === "stale");
      assert.equal(file.write.mock.calls.length, 2);
      assert.equal(file.close.mock.calls.length, 0);
      assert.equal(file.abort.mock.calls.length, 1);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
