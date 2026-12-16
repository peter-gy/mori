import * as Session from "@mori/clients/Session";
import type * as Relations from "@mori/protocol/Relations";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { implementation as js } from "@mori/js/host";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import { document, open } from "./host.ts";

const notebookFile = cellFile("//");

const connect = (url: string | URL, notebook: string, token: string) =>
  new Session.NotebookSession(Session.connect({ url, token }).notebook(notebook));

function relation(state: Session.NotebookState, cell: string | null) {
  return [...Session.tables(state).values()].find(
    ({ execution_id }) => state.executions.get(execution_id)?.cell_id === cell,
  );
}

const page = { kind: "page", offset: 0, limit: 10 } as const;

const read = (
  session: Session.NotebookSession,
  held: Relations.Relation,
  query: Relations.Query = page,
) =>
  Effect.runPromise(
    session.client.queryRelation(held.execution_id, held.revision, query),
  );

it("captures the displayed JavaScript records before any later namespace mutation", async () => {
  const source = await serve(js, {
    "table.js": notebookFile({
      data: 'const dataset = [{ n: 9007199254740993n, label: "" }, { n: 2n, label: null }, { n: 10n, late: true }]; dataset',
    }),
  });
  const notebook = await source.notebook("table.js");
  const session = connect(source.url, notebook.id, source.token);

  try {
    await session.ready;
    await notebook.start();
    await notebook.run("data");
    await session.waitFor((state) => relation(state, "data") !== undefined);
    const held = relation(session.state, "data");
    if (!held) {
      throw new Error("The relation was not published");
    }
    expect(held.id).toBe(
      [...session.state.outputs.values()].find(
        (item) => item.execution_id === held.execution_id,
      )?.id,
    );
    expect(held.columns).toEqual([
      { name: "n", type: "integer" },
      { name: "label", type: "string" },
      { name: "late", type: "boolean" },
    ]);
    await notebook.execute("dataset[0].n = 4n; dataset.push({ n: 99n });");
    await notebook.restart();
    expect(
      await read(session, held, {
        ...page,
        sort: [{ column: 0, direction: "asc" }],
        columns: [0, 1],
      }),
    ).toEqual({
      kind: "page",
      offset: 0,
      total: 3,
      rows: [
        ["2", null],
        ["10", null],
        ["9007199254740993", ""],
      ],
    });

    const scratch = await notebook.execute(
      'Arrow.tableFromArrays({ id: new BigInt64Array([9007199254740993n, 2n]), tag: ["A", null] });',
    );
    await session.waitFor((state) =>
      [...Session.tables(state).values()].some(
        (item) => state.executions.get(item.execution_id)?.run_id === scratch.id,
      ),
    );
    const arrow = [...Session.tables(session.state).values()].find(
      (item) => session.state.executions.get(item.execution_id)?.run_id === scratch.id,
    );
    if (!arrow) {
      throw new Error("The Arrow table was not published");
    }
    expect(arrow.columns[0]).toEqual({ name: "id", type: "Int64" });
    expect(
      await read(session, arrow, {
        ...page,
        filters: [{ column: 0, op: "gt", value: "9007199254740992" }],
      }),
    ).toEqual({ kind: "page", offset: 0, total: 1, rows: [["9007199254740993", "A"]] });

    await notebook.run("data");
    await session.waitFor((state) => !Session.tables(state).has(held.id));
    await expect(read(session, held)).rejects.toMatchObject({ status: 404 });
  } finally {
    session.close();
    await source.close();
  }
});

it("retains the native precision of Arrow decimals and nanosecond timestamps", async () => {
  const source = await serve(js, {
    "arrow.js": notebookFile({
      data: `
const amount = Arrow.makeVector(Arrow.makeData({
  type: new Arrow.Decimal(4, 20),
  data: new Uint32Array([1, 2097152, 0, 0, 4294954951, 4294967295, 4294967295, 4294967295]),
  length: 2,
}));
const at = Arrow.makeVector(Arrow.makeData({
  type: new Arrow.TimestampNanosecond("UTC"),
  data: new BigInt64Array([1n, -1n]),
  length: 2,
}));
new Arrow.Table({amount, at});`,
    }),
  });
  const notebook = await source.notebook("arrow.js");
  const session = connect(source.url, notebook.id, source.token);

  try {
    await session.ready;
    await notebook.start();
    await notebook.run("data");
    await session.waitFor((state) => relation(state, "data") !== undefined);
    const held = relation(session.state, "data");
    if (!held) {
      throw new Error("The Arrow table was not published");
    }
    expect(held.columns).toEqual([
      { name: "amount", type: "Decimal[20e+4]" },
      { name: "at", type: "Timestamp<NANOSECOND, UTC>" },
    ]);
    expect(
      await read(session, held, { ...page, sort: [{ column: 0, direction: "asc" }] }),
    ).toMatchObject({
      rows: [
        ["-1.2345", "1969-12-31T23:59:59.999999999Z"],
        ["900719925474.0993", "1970-01-01T00:00:00.000000001Z"],
      ],
    });
  } finally {
    session.close();
    await source.close();
  }
});

it("routes each composite result to its producing child and retires replaced results", async () => {
  const source = await open({
    "tables.mori": document({
      records:
        '%%js\n[{ n: 9007199254740993n, label: "" }, { n: 2n, label: null }, { n: 10n, label: "North" }]',
      query:
        "%%sql\nSELECT n, label FROM (VALUES (9007199254740993::BIGINT, ''), (2, NULL), (10, 'North')) AS figures(n, label)",
    }),
  });
  const notebook = await source.notebook("tables.mori");
  const session = connect(source.client.url, notebook.id, "compose");

  try {
    await session.ready;
    await notebook.start();
    expect((await notebook.run("records", "query")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    await session.waitFor(
      (state) => !!relation(state, "records") && !!relation(state, "query"),
    );
    const records = relation(session.state, "records");
    const sql = relation(session.state, "query");
    if (!records || !sql) {
      throw new Error("Both children must publish a relation");
    }
    expect(records.execution_id).not.toBe(sql.execution_id);
    for (const held of [records, sql]) {
      expect(
        await read(session, held, {
          ...page,
          sort: [{ column: 0, direction: "desc" }],
        }),
      ).toEqual({
        kind: "page",
        offset: 0,
        total: 3,
        rows: [
          ["9007199254740993", ""],
          ["10", "North"],
          ["2", null],
        ],
      });
      expect(
        await read(session, held, {
          kind: "profile",
          column: 1,
          filters: [{ column: 0, op: "lte", value: "10" }],
        }),
      ).toMatchObject({
        kind: "profile",
        total: 2,
        nulls: 1,
        distinct: 1,
        top: [{ value: "North", count: 1 }],
      });
    }

    await notebook.replace("records", '%%js\n[{ n: 17n, label: "West" }]');
    expect(await read(session, records)).toMatchObject({ total: 3 });
    await notebook.run("records");
    await session.waitFor(
      (state) =>
        !Session.tables(state).has(records.id) &&
        relation(state, "records") !== undefined,
    );
    const replacement = relation(session.state, "records");
    if (!replacement) {
      throw new Error("Missing the replacement relation");
    }
    expect(replacement.revision).not.toBe(records.revision);
    expect(await read(session, replacement)).toMatchObject({ rows: [["17", "West"]] });
    await expect(
      Effect.runPromise(
        session.client.queryRelation(replacement.execution_id, records.revision, page),
      ),
    ).rejects.toMatchObject({ status: 412, revision: replacement.revision });
    await expect(read(session, records)).rejects.toMatchObject({ status: 404 });
    expect(await read(session, sql)).toMatchObject({ total: 3 });
  } finally {
    session.close();
    await source.close();
  }
});
