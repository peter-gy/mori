import * as NodeTimers from "node:timers/promises";
import * as Session from "@mori/clients/Session";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { clock, controlled } from "./faults.ts";
import { document, open } from "./host.ts";

const connect = (url: string | URL, notebook: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebook),
  );

const preview = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((variable) => variable.name === name)?.preview;

it("describes each cell with the parser of the engine its marker names", async () => {
  const source = await open({
    "inputs.mori": document({
      threshold: "%%sql\nthreshold = 40",
      speed: "%%js\nconst speed = 3;",
      ratio: "ratio = 0.5",
      note: "%%md\n# Notes",
      query: "%%sql\nSELECT 1 AS one",
    }),
  });
  const notebook = await source.notebook("inputs.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    await session.waitFor((state) => state.syntax !== null);
    const syntax = session.state.syntax!;

    expect(syntax.language).toBe("python");
    expect(syntax.cells.threshold).toMatchObject({
      parameters: [
        {
          name: "threshold",
          range: { start: { line: 1, character: 12 }, end: { line: 1, character: 14 } },
          literal: { kind: "number", value: 40, integer: true },
        },
      ],
    });
    expect(syntax.cells.speed).toMatchObject({
      language: "javascript",
      parameters: [
        {
          name: "speed",
          range: { start: { line: 1, character: 14 }, end: { line: 1, character: 15 } },
        },
      ],
    });
    expect(syntax.cells.ratio?.parameters[0]?.range.start).toEqual({
      line: 0,
      character: 8,
    });
    expect(syntax.cells.note).toMatchObject({ language: "markdown", parameters: [] });
    expect(syntax.cells.query).toMatchObject({
      language: "sql",
      sql: {
        range: { start: { line: 1, character: 0 }, end: { line: 1, character: 15 } },
        quoted: null,
      },
    });
  } finally {
    session.close();
    await source.close();
  }
});

it("forwards a JavaScript live value and reruns its readers on commit", async () => {
  const source = await open({
    "scene.mori": document({
      gravity: "%%js\nconst gravity = mori.live(9.8, { min: 0, max: 20, step: 0.1 });",
      fall: "%%js\nconst fall = gravity * 2;",
    }),
  });
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    expect(session.state.notebook?.operations).toContain("mori.binding.commit");
    const runtime = await notebook.start();
    await session.waitFor((state) => state.bindings.has("gravity"));
    expect(session.state.bindings.get("gravity")).toMatchObject({
      runtime_id: runtime.id,
      revision: 0,
      value: 9.8,
      control: { kind: "number", min: 0, max: 20, step: 0.1 },
    });

    await notebook.run("gravity");
    await session.waitFor((state) => preview(state, "fall") === "19.6");
    const changes: Array<readonly [string | undefined, number]> = [];
    session.subscribe((event) => {
      if (event?.event === "variable" && event.data.variable.name === "gravity") {
        const { request_id: key, variable } = event.data;
        changes.push([key, variable.revision.update]);
      }
    });
    const binding = await session.client.commitBinding("gravity", {
      runtime_id: runtime.id,
      revision: 0,
      value: 10,
    });

    expect(binding).toMatchObject({ ok: true, data: { revision: 1, value: 10 } });
    await session.waitFor((state) => preview(state, "fall") === "20");
    const requestId = binding.ok ? binding.requestId : null;
    const run = session.state.requests.get(requestId ?? "");
    const fall = session.state.executions
      .values()
      .find(({ cell_id: cell }) => cell === "fall");

    // The commit's key crosses into the engine and back, and out to the run of its reader.
    expect(run).toBe(fall?.run_id);
    expect(changes).toEqual([[requestId, 1]]);
    expect(
      await session.client.commitBinding("gravity", {
        runtime_id: runtime.id,
        revision: 0,
        value: 12,
      }),
    ).toMatchObject({ ok: false, problem: { status: 412, binding: { revision: 1 } } });
  } finally {
    session.close();
    await source.close();
  }
});

it("reruns the readers of a value committed while another cell is edited", async () => {
  const source = await open({
    "scene.mori": document({
      gravity: "%%js\nconst gravity = mori.live(9, { min: 0, max: 50, step: 1 });",
      fall: "%%js\nconst fall = gravity * 2;",
      other: "%%js\nconst other = 0;",
    }),
  });
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    const runtime = await notebook.start();
    await session.waitFor((state) => state.bindings.has("gravity"));
    await notebook.run("gravity");

    for (const [revision, value] of [10, 11, 12, 13, 14].entries()) {
      const committing = session.client.commitBinding("gravity", {
        runtime_id: runtime.id,
        revision,
        value,
      });
      // Someone types in another cell, so the document changes under the commit.
      for (let index = 0; index < 8; index++) {
        const edited = await session.client.edit([
          {
            kind: "replace_cell",
            base_etag: "*",
            cell: {
              id: "other",
              name: "other",
              code: `%%js\nconst other = ${revision * 10 + index};`,
            },
          },
        ]);

        expect(edited.ok).toBe(true);
      }
      expect(await committing).toMatchObject({ ok: true });
      await session.waitFor((state) => preview(state, "fall") === String(value * 2));
    }
  } finally {
    session.close();
    await source.close();
  }
});

it("answers a commit and a stop while an engine never finishes an analysis", async () => {
  const lua = controlled(Engines.lua, clock());
  const source = await open(
    {
      "scene.mori": document({
        gravity: "%%js\nconst gravity = mori.live(9, { min: 0, max: 50, step: 1 });",
        fall: "%%js\nconst fall = gravity * 2;",
        other: "%%lua\nlocal other = 0",
      }),
    },
    { engines: [Engines.js, lua.engine] },
  );
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    const runtime = await notebook.start();
    await session.waitFor((state) => state.bindings.has("gravity"));
    await notebook.run("gravity", "other");
    const { promise: analyzed, resolve: analyze } = Promise.withResolvers<void>();

    // The engine that analyzes the edited cell holds the analysis of the whole document.
    lua.inject({
      operation: "edit",
      kind: "hold",
      until: analyzed,
      when: (call) => call.notebookId !== lua.execution(),
    });
    await notebook.replace("other", "%%lua\nlocal other = 1");
    const commit = session.client.commitBinding("gravity", {
      runtime_id: runtime.id,
      revision: 0,
      value: 10,
    });

    expect(
      await Promise.race([commit, NodeTimers.setTimeout(5000, "waits")]),
    ).toMatchObject({ ok: true });
    // The readers run once the analysis says which cells they are.
    analyze();
    await session.waitFor((state) => preview(state, "fall") === "20");

    lua.inject({
      operation: "edit",
      kind: "hold",
      until: new Promise(() => {}),
      when: (call) => call.notebookId !== lua.execution(),
    });
    await notebook.replace("other", "%%lua\nlocal other = 2");
    void session.client.commitBinding("gravity", {
      runtime_id: runtime.id,
      revision: 1,
      value: 11,
    });
    expect(
      await Promise.race([
        notebook.client.stop().then((stopped) => stopped.ok),
        NodeTimers.setTimeout(5000, "waits"),
      ]),
    ).toBe(true);
  } finally {
    session.close();
    await source.close();
  }
});

it("exports a SQL result as rows and as the query that selects them again", async () => {
  const source = await open({
    "tables.mori": document({
      base: "%%sql\nSELECT 1 AS n, 'a' AS label",
      query: "%%sql\nSELECT n, label FROM base",
      again: "%%sql\n",
    }),
  });
  const notebook = await source.notebook("tables.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    await notebook.start();
    await notebook.run("base", "query");
    await session.waitFor((state) => Session.tables(state).size === 2);
    const held = [...Session.tables(session.state).values()].find(
      (relation) =>
        session.state.executions.get(relation.execution_id)?.cell_id === "query",
    );

    const response = await Effect.runPromise(
      session.client.exportRelation(held!.execution_id, held!.revision, "parquet", {}),
    );
    const bytes = new Uint8Array(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("PAR1");

    const query = await Effect.runPromise(
      session.client.exportRelation(held!.execution_id, held!.revision, "sql", {
        columns: [1],
      }),
    );
    const sql = await query.text();

    expect(query.headers.get("content-type")).toBe("application/sql");
    await notebook.replace("again", `%%sql\n${sql}`);
    await notebook.run("again");
    await session.waitFor((state) =>
      [...Session.tables(state).values()].some(
        ({ columns }) => columns.map(({ name }) => name).join() === "label",
      ),
    );

    // The rows outlive the session, and the relation that the query names does not.
    await notebook.restart();
    const changed = await Effect.runPromise(
      session.client.exportRelation(held!.execution_id, held!.revision, "sql", {}),
    );
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      detail: "This result belongs to a previous SQL session.",
    });
  } finally {
    session.close();
    await source.close();
  }
});

it("offers export on each table whose engine writes it", async () => {
  const source = await open({
    "mixed.mori": document({
      query: "%%sql\nSELECT 1 AS n, 'a' AS label",
      records: '%%js\n[{ n: 1, label: "a" }, { n: 2, label: "b" }]',
    }),
  });
  const notebook = await source.notebook("mixed.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    expect(session.state.notebook?.operations).toContain("mori.relation.export");
    await notebook.start();
    await notebook.run("query", "records");
    await session.waitFor((state) => Session.tables(state).size === 2);
    const table = (cell: string) =>
      [...Session.tables(session.state).values()].find(
        (relation) =>
          session.state.executions.get(relation.execution_id)?.cell_id === cell,
      )!;

    expect(table("query").export).toEqual(["parquet", "sql"]);
    expect(table("records")).toMatchObject({ rows: 2 });
    expect(table("records").export).toBeUndefined();

    const exported = await Effect.runPromise(
      session.client.exportRelation(
        table("query").execution_id,
        table("query").revision,
        "parquet",
        {},
      ),
    );
    expect(exported.status).toBe(200);
    for (const format of ["parquet", "sql"] as const) {
      const refused = await Effect.runPromise(
        session.client.exportRelation(
          table("records").execution_id,
          table("records").revision,
          format,
          {},
        ),
      );
      expect(refused.status).toBe(501);
      expect(await refused.json()).toMatchObject({
        detail: `This table cannot be exported as ${format}`,
      });
    }
  } finally {
    session.close();
    await source.close();
  }
});
