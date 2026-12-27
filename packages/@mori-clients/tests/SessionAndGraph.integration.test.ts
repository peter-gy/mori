import { Effect, Schema } from "effect";
import * as Output from "@mori/protocol/Output";
import { Schemas } from "@mori/protocol/Schemas";
import type { NotebookStreamEvent } from "@mori/clients/Client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as AsciiGraph from "../src/AsciiGraph.ts";
import * as Graph from "../src/Graph.ts";
import * as Session from "../src/Session.ts";
import { notebookId, serve, token } from "./fixtures.ts";
import type { Served } from "./fixtures.ts";

const cleanup: Array<() => void | Promise<void>> = [];

/** The document order as plain strings, for comparing with literal ids. */
const order = (state: Session.NotebookState): ReadonlyArray<string> =>
  state.document?.order ?? [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

async function host(...args: Parameters<typeof serve>): Promise<Served> {
  const served = await serve(...args);
  cleanup.push(() => served.close());

  return served;
}

function follow(
  served: Served,
  connection: Partial<Session.Connection> = {},
): Session.NotebookSession {
  const session = new Session.NotebookSession(
    Session.connect({ url: served.url, token, ...connection }).notebook(notebookId),
  );

  cleanup.push(() => session.close());

  return session;
}

describe("HostSession", () => {
  it.each([
    [503, 1, 2],
    [503, 5, 6],
    [500, 5, 4],
    [401, 1, 1],
  ])(
    "handles HTTP %i for %i responses with %i catalog requests",
    async (status, refused, expected) => {
      const served = await host([]);
      let requests = 0;
      const catalog = new Session.HostSession(
        Session.connect({
          url: served.url,
          token,
          fetch: (input, init) =>
            ++requests <= refused
              ? Promise.resolve(new Response(null, { status }))
              : fetch(input, init),
        }),
      );
      cleanup.push(() => catalog.close());
      if (expected > refused) {
        expect((await catalog.ready).phase).toBe("live");
      } else {
        await expect(catalog.ready).rejects.toMatchObject({ status });
      }
      expect(requests).toBe(expected);
    },
  );

  it("follows the catalog and the attachments of every client", async () => {
    const served = await host([["a", "let x = 1"]]);

    const catalog = new Session.HostSession(
      Session.connect({ url: served.url, token }),
    );

    cleanup.push(() => catalog.close());
    const ready = await catalog.ready;
    expect(ready.host?.operations).toContain("runtime.run");
    expect([...ready.projects.keys()]).toEqual(["p1"]);
    expect(ready.notebooks.get(notebookId)?.name).toBe("Revenue");

    const browser = follow(served, {
      attachment: { kind: "browser", name: "Firefox" },
    });

    const agent = follow(served, {
      attachment: { kind: "agent", name: "mori-auditor" },
    });

    const attached = await catalog.waitFor((state) => state.attachments.size === 2);
    expect(
      [...(Session.attachmentsByNotebook(attached).get(notebookId) ?? [])]
        .map((attachment) => `${attachment.kind}:${attachment.name}`)
        .sort(),
    ).toEqual(["agent:mori-auditor", "browser:Firefox"]);

    agent.close();
    const left = await catalog.waitFor((state) => state.attachments.size === 1);
    expect([...left.attachments.values()][0]?.kind).toBe("browser");
    browser.close();
  });

  it("replays after a disconnect and is live again only after the next ready", async () => {
    const served = await host([["a", "let x = 1"]]);

    const catalog = new Session.HostSession(
      Session.connect({ url: served.url, token }),
    );

    cleanup.push(() => catalog.close());
    await catalog.ready;
    const phases: Array<string> = [];
    catalog.subscribe(() => {
      const { state } = catalog;
      if (phases.at(-1) !== state.phase) {
        phases.push(state.phase);
      }
    });
    served.drop();

    const disconnected = await catalog.waitFor(
      (state) => state.status === "connecting",
    );

    expect(disconnected.phase).toBe("replay");
    expect(disconnected.notebooks.has(notebookId)).toBe(true);
    await catalog.waitFor(
      (state) => state.status === "connected" && state.phase === "live",
    );
    expect(phases).toEqual(["replay", "live"]);
  });

  it("rejects pending waits at once when it closes", async () => {
    const served = await host([["a", "let x = 1"]]);

    const catalog = new Session.HostSession(
      Session.connect({ url: served.url, token }),
    );

    await catalog.ready;
    const waiting = catalog.waitFor(() => false, 60_000);
    catalog.close();
    await expect(waiting).rejects.toBeInstanceOf(Session.SessionClosed);
    await expect(catalog.waitFor(() => false)).rejects.toBeInstanceOf(
      Session.SessionClosed,
    );
  });
});

/** A console entry of execution `e1` whose id and text are `id`. */
const entry = (id: string) => ({
  console: {
    id,
    execution_id: "e1",
    seq: 0,
    content: { kind: "text", stream: "stdout", text: id },
  },
});

describe("NotebookSession", () => {
  it("discards its records and cursor on reset and rebuilds them from the fresh snapshot", async () => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const session = new Session.NotebookSession(
      Session.connect({
        url: "http://localhost/api/marimo/v1",
        fetch: async () =>
          new Response(stream.readable, {
            headers: { "content-type": "text/event-stream" },
          }),
      }).notebook(notebookId),
    );
    cleanup.push(() => session.close());
    const emit = (event: string, data: unknown, id?: string) =>
      writer.write(
        new TextEncoder().encode(
          `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
        ),
      );

    await emit("console", entry("before"));
    await emit("ready", {}, "1");
    await session.ready;
    await emit("console", entry("live"), "2");
    await session.waitFor((state) => state.consoles.has("live"));
    expect(session.cursor).toBe("2");

    await emit("reset", {});
    await emit("console", entry("after"));
    await emit("ready", {}, "7");
    const rebuilt = await session.waitFor(
      (state) => state.phase === "live" && state.consoles.has("after"),
    );
    expect([...rebuilt.consoles.keys()]).toEqual(["after"]);
    expect(session.cursor).toBe("7");
  });

  it("keeps snapshot items received before their execution and removes them together", async () => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const session = new Session.NotebookSession(
      Session.connect({
        url: "http://localhost/api/marimo/v1",
        fetch: async () =>
          new Response(stream.readable, {
            headers: { "content-type": "text/event-stream" },
          }),
      }).notebook(notebookId),
    );
    cleanup.push(() => session.close());
    let cursor = 0;
    const emit = (event: string, data: unknown) =>
      writer.write(
        new TextEncoder().encode(
          `id: ${++cursor}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
        ),
      );

    for (const id of ["first", "other"]) {
      await emit("output", {
        output: {
          id: id + "-output",
          execution_id: id,
          media: Output.attach("42", {
            revision: Output.Revision.make(id + "-full"),
            bytes: 64_000,
          }),
        },
      });
      await emit("console", {
        console: {
          id: id + "-log",
          execution_id: id,
          seq: 0,
          content: { kind: "text", stream: "stdout", text: "hello" },
        },
      });
      await emit("input", {
        input: {
          id: id + "-input",
          execution_id: id,
          seq: 1,
          prompt: "Name?",
          password: false,
          status: "answered",
        },
      });
      await emit("variable", {
        variable: {
          id: id + "-x",
          execution_id: id,
          name: "x",
          revision: { execution_id: id, update: 0 },
          type: "int",
          preview: "42",
        },
      });
      await emit("execution", {
        execution: {
          id,
          run_id: null,
          cell_id: id + "-cell",
          code_fingerprint: "code",
          runtime_id: "runtime",
          caused_by_id: null,
          created_at: null,
          state: {
            status: "completed",
            started_at: null,
            completed_at: null,
            outcome: { kind: "succeeded" },
            depends_on: {},
          },
        },
      });
    }
    await emit("ready", {});
    const before = await session.ready;
    expect(Session.results(before, "first")).toMatchObject({
      output: { id: "first-output" },
      console: [{ id: "first-log" }],
      inputs: [{ id: "first-input" }],
      variables: [{ id: "first-x" }],
    });
    expect(Session.previews(before).get("first-output")?.bytes).toBe(64_000);
    await emit("execution.removed", { id: "first" });
    const after = await session.waitFor((s) => !s.executions.has("first"));
    expect(Session.results(after, "first")).toEqual({
      output: null,
      console: [],
      inputs: [],
      variables: [],
    });
    expect([...Session.previews(after).keys()]).toEqual(["other-output"]);
    expect(Session.results(after, "other")).toEqual(Session.results(before, "other"));
  });

  it("rejects pending waits at once when it closes", async () => {
    const served = await host([["a", "let x = 1"]]);
    const session = follow(served);
    await session.ready;
    const started = Date.now();
    const waiting = session.waitFor(() => false, 60_000);
    const settling = session.settled("run-that-never-comes", 60_000);
    session.close();
    await expect(waiting).rejects.toBeInstanceOf(Session.SessionClosed);
    await expect(settling).rejects.toBeInstanceOf(Session.SessionClosed);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("delivers a consistent snapshot, then live edits", async () => {
    const served = await host([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);

    const session = follow(served);
    const snapshot = await session.ready;
    expect(snapshot.phase).toBe("live");
    expect(snapshot.notebook?.id).toBe(notebookId);
    expect(Session.cells(snapshot).map((cell) => cell.code)).toEqual([
      "let x = 1",
      "use x",
    ]);
    expect(snapshot.attachments.size).toBe(1);

    const edited = await served.client
      .notebook(notebookId)
      .edit([{ kind: "create_cell", cell: { id: "c", code: "use x" } }]);

    expect(edited.ok).toBe(true);
    // A cell arrives before the document that orders it, in one group of events.
    const live = await session.waitFor((state) => order(state).includes("c"));
    expect(live.document?.order).toEqual(["a", "b", "c"]);
    expect(Session.cells(live).map((cell) => cell.id)).toEqual(["a", "b", "c"]);
  });

  it("publishes each live cell edit together with its document revision", async () => {
    const served = await host([["anchor", "let x = 1"]]);
    const session = follow(served);
    const before = await session.ready;
    const observed: Array<{
      event: string;
      code: string | null | undefined;
      revision: string | undefined;
    }> = [];
    session.subscribe((event) => {
      const { state } = session;
      if (event?.event === "cell" || event?.event === "document") {
        observed.push({
          event: event.event,
          code: state.cells.get("anchor")?.code,
          revision: state.document?.etag,
        });
      }
    });
    expect(
      (
        await session.client.edit([
          {
            kind: "replace_cell",
            base_etag: "*",
            cell: { id: "anchor", code: "let x = 2" },
          },
        ])
      ).ok,
    ).toBe(true);
    const after = await session.waitFor(
      (s) => s.document?.etag !== before.document?.etag,
    );
    expect(observed).toEqual([
      { event: "cell", code: "let x = 1", revision: before.document?.etag },
      { event: "document", code: "let x = 2", revision: after.document?.etag },
    ]);
  });

  it("exposes an edit's syntax record together with the cells it describes", async () => {
    const served = await host([["anchor", "let x = 1"]], {
      mock: {
        syntax: {
          engine: "mock",
          language: "mock",
          describe: () => ({
            language: "mock",
            parameters: [],
            sql: null,
            manual: false,
          }),
        },
      },
    });
    const session = follow(served);
    const before = await session.ready;
    const described: Array<boolean> = [];
    session.subscribe(() => {
      const { state } = session;
      const etag = state.cells.get("anchor")?.etag;
      described.push(state.syntax?.cells["anchor"]?.etag === etag);
    });
    await session.client.edit([
      {
        kind: "replace_cell",
        base_etag: "*",
        cell: { id: "anchor", code: "let x = 2" },
      },
    ]);
    const after = await session.waitFor(
      (state) =>
        state.document?.etag !== before.document?.etag &&
        state.syntax?.document_etag === state.document?.etag,
    );

    expect(after.syntax?.cells["anchor"]?.etag).toBe(after.cells.get("anchor")?.etag);
    expect(described.length).toBeGreaterThan(1);
    expect(described.every(Boolean)).toBe(true);
  });

  it("exposes each cell change at once when the subscription leaves out the document", async () => {
    const served = await host([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);
    const session = new Session.NotebookSession(
      Session.connect({ url: served.url, token }).notebook(notebookId),
      { kinds: ["cell"] },
    );
    cleanup.push(() => session.close());
    const before = await session.ready;
    expect(before.document).toBeNull();
    expect([...before.cells.keys()].toSorted()).toEqual(["a", "b"]);

    const applied = (kind: string) =>
      new Promise<{ state: Session.NotebookState; id: string | undefined }>(
        (resolve) => {
          const stop = session.subscribe((event) => {
            const { state } = session;
            if (event?.event === kind) {
              stop();
              resolve({ state, id: event.id });
            }
          });
        },
      );

    const replaced = applied("cell");
    await session.client.edit([
      { kind: "replace_cell", base_etag: "*", cell: { id: "a", code: "let x = 2" } },
    ]);
    const edit = await replaced;
    expect(edit.state.cells.get("a")?.code).toBe("let x = 2");
    expect(session.cursor).toBe(edit.id);

    const removal = applied("cell.removed");
    await session.client.edit([{ kind: "delete_cell", base_etag: "*", id: "b" }]);
    expect([...(await removal).state.cells.keys()]).toEqual(["a"]);
  });

  it("exposes each syntax record when the subscription selects only syntax", async () => {
    const served = await host([["anchor", "let x = 1"]], {
      mock: {
        syntax: {
          engine: "mock",
          language: "mock",
          describe: () => ({
            language: "mock",
            parameters: [],
            sql: null,
            manual: false,
          }),
        },
      },
    });
    const session = new Session.NotebookSession(
      Session.connect({ url: served.url, token }).notebook(notebookId),
      { kinds: ["mori.syntax"] },
    );
    cleanup.push(() => session.close());
    const before = await session.ready;
    expect(before.syntax?.cells["anchor"]).toBeDefined();

    await served.client.notebook(notebookId).edit([
      {
        kind: "replace_cell",
        base_etag: "*",
        cell: { id: "anchor", code: "let x = 2" },
      },
    ]);
    const after = await session.waitFor(
      (state) => state.syntax?.document_etag !== before.syntax?.document_etag,
    );
    expect(after.syntax?.cells["anchor"]?.etag).not.toBe(
      before.syntax?.cells["anchor"]?.etag,
    );
  });

  it("trusts the analysis only while it describes the current document", async () => {
    const served = await host(
      [
        ["a", "let x = 1"],
        ["b", "use x"],
      ],
      { mock: { analysisDelay: 300 } },
    );

    const session = follow(served);
    const analyzed = await session.waitFor((state) => Session.analysis(state) !== null);
    expect(Session.analysis(analyzed)?.cells.b?.parents).toEqual(["a"]);

    await served.client
      .notebook(notebookId)
      .edit([
        { kind: "replace_cell", base_etag: "*", cell: { id: "b", code: "let y = 2" } },
      ]);

    const pending = await session.waitFor(
      (state) => state.document?.etag !== analyzed.document?.etag,
    );

    expect(pending.cells.get("b")?.code).toBe("let y = 2");
    // The previous analysis is still there, but it describes the earlier revision.
    expect(pending.analysis?.document_etag).not.toBe(pending.document?.etag);
    expect(Session.analysis(pending)).toBeNull();
    expect(
      Graph.build(pending.document!.order, Session.analysis(pending)).edges,
    ).toEqual([]);

    const current = await session.waitFor((state) => Session.analysis(state) !== null);
    expect(Session.analysis(current)?.cells.b?.defs).toEqual(["y"]);
  });

  it("discards its state on reset and rebuilds it from the fresh snapshot", async () => {
    const served = await host([["a", "let x = 1"]], { host: { history: 0 } });
    let gate: (() => void) | undefined;
    let streams = 0;

    // The first stream connects at once. Reconnects wait until the document changed.
    // The host keeps no removals, and the attachment the stream lost was one, so it
    // must ask for a reset.
    const held: typeof fetch = async (input, init) => {
      if (
        new Headers(init?.headers).get("accept") === "text/event-stream" &&
        streams++ > 0
      ) {
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
      }

      return fetch(input, init);
    };

    const session = follow(served, { fetch: held });
    const seen: Array<string> = [];
    session.subscribe((event: NotebookStreamEvent | null) => {
      if (event) {
        seen.push(event.event);
      }
    });
    await session.ready;

    served.drop();
    await session.waitFor((state) => state.status === "connecting");
    const notebook = served.client.notebook(notebookId);

    for (const id of ["b", "c", "d", "e"]) {
      const result = await notebook.edit([
        { kind: "create_cell", cell: { id, code: "use x" } },
      ]);

      expect(result.ok).toBe(true);
    }

    await new Promise<void>((resolve) => {
      const wait = () => (gate ? resolve() : setTimeout(wait, 10));
      wait();
    });
    gate!();

    const rebuilt = await session.waitFor(
      (state) => state.phase === "live" && state.cells.size === 5,
    );

    expect(seen).toContain("reset");
    expect(seen.lastIndexOf("reset")).toBeGreaterThan(seen.indexOf("ready"));
    expect(rebuilt.document?.order).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("collects custom events, which never arrive in a snapshot", async () => {
    const served = await host([["a", "let x = 1"]]);
    const session = follow(served);
    await session.ready;

    const emitted = await served.client
      .notebook(notebookId)
      .emit({ type: "mori.test.ping", data: { n: 1 } });

    expect(emitted.ok).toBe(true);
    const state = await session.waitFor((current) => current.custom.length === 1);
    expect(state.custom[0]).toMatchObject({
      type: "mori.test.ping",
      data: { n: 1 },
    });
    expect(served.client.isOwnRequest(state.custom[0]?.requestId)).toBe(true);

    const late = follow(served);
    expect((await late.ready).custom).toEqual([]);
  });
});

// The analysis goes through the protocol's schema, which brands its ids.
const analysis = (
  cells: Record<
    string,
    { defs: Array<string>; refs: Array<string>; parents?: Array<string> }
  >,
) =>
  Schema.decodeUnknownSync(Schemas.Analysis)({
    notebook_id: notebookId,
    document_etag: "e",
    cells: Object.fromEntries(
      Object.entries(cells).map(([id, cell]) => [id, { ...cell, diagnostics: [] }]),
    ),
  });

describe("Graph", () => {
  it("layers cells by their deepest parent and labels wires with shared names", () => {
    const graph = Graph.build(
      ["a", "b", "c", "d"],
      analysis({
        a: { defs: ["x", "z"], refs: [], parents: [] },
        b: { defs: ["y"], refs: ["x"], parents: ["a"] },
        c: { defs: [], refs: ["x", "y"], parents: ["a", "b"] },
        d: { defs: [], refs: [], parents: [] },
      }),
    );

    expect(graph.layers).toEqual([["a", "d"], ["b"], ["c"]]);
    expect(graph.edges).toEqual([
      { from: "a", to: "b", names: ["x"], cyclic: false },
      { from: "a", to: "c", names: ["x"], cyclic: false },
      { from: "b", to: "c", names: ["y"], cyclic: false },
    ]);
    expect(graph.roots).toEqual(["a", "d"]);
    expect(graph.leaves).toEqual(["c", "d"]);
  });

  it("derives parents from definitions when the host leaves the graph out", () => {
    const graph = Graph.build(
      ["a", "b"],
      analysis({ a: { defs: ["x"], refs: [] }, b: { defs: [], refs: ["x"] } }),
    );

    expect(graph.nodes.map((node) => node.parents)).toEqual([[], ["a"]]);
  });

  it("uses reported dependencies, including unnamed and self edges, before inferring external references", () => {
    const order = ["source", "local", "consumer"];
    const build = (cells: Parameters<typeof analysis>[0]) =>
      Graph.build(order, analysis(cells));
    const cells = {
      source: { defs: ["x"], refs: [], parents: [] },
      local: { defs: ["y"], refs: ["y", "x"] },
      consumer: { defs: [], refs: ["y"], parents: ["source"] },
    };
    const graph = build(cells);
    expect(graph.nodes.map((node) => node.parents)).toEqual([
      [],
      ["source"],
      ["source"],
    ]);
    expect(graph.edges.find((edge) => edge.to === "consumer")?.names).toEqual([]);
    expect(graph.cycles).toEqual([]);
    expect(
      build({ ...cells, local: { ...cells.local, parents: ["local"] } }).cycles,
    ).toEqual([["local"]]);
  });

  it("puts a cycle on one layer and keeps going below it", () => {
    const graph = Graph.build(
      ["root", "p", "q", "leaf"],
      analysis({
        root: { defs: ["r"], refs: [], parents: [] },
        p: { defs: ["p"], refs: ["r", "q"], parents: ["root", "q"] },
        q: { defs: ["q"], refs: ["p"], parents: ["p"] },
        leaf: { defs: [], refs: ["q"], parents: ["q"] },
      }),
    );

    expect(graph.layers).toEqual([["root"], ["p", "q"], ["leaf"]]);
    expect(graph.cycles).toEqual([["p", "q"]]);
    expect(
      graph.edges
        .filter((edge) => edge.cyclic)
        .map((edge) => `${edge.from}>${edge.to}`),
    ).toEqual(["q>p", "p>q"]);
  });
});

describe("AsciiGraph", () => {
  it("renders a live notebook's graph, freshness, previews, and cycles", async () => {
    const served = await host([
      ["load", "let orders = 3"],
      ["total", "use orders\nlet sum = 9"],
      ["p", "let p = 1\nuse q"],
      ["q", "let q = 1\nuse p"],
    ]);

    const session = follow(served);
    await session.waitFor((state) => Session.analysis(state) !== null);
    expect((await session.client.start()).ok).toBe(true);
    await session.waitFor((state) => state.runtime?.state.status === "ready");
    const run = await session.client.run({ cells: [{ id: "load" }] });

    if (!run.ok) {
      throw new Error(run.problem.title);
    }
    await session.settled(run.data.id);

    const text = AsciiGraph.render(session.state);
    const lines = text.split("\n");
    expect(lines[0]).toBe("layer 0");
    expect(text).toContain("● load      defs orders = 3");
    expect(text).toContain("└─ orders ─▶ total");
    expect(text).toMatch(/layer 1\n {2}◌ total {5}defs sum · refs orders/);
    expect(text).toContain("─▷ q (cycle)");
    expect(text).toContain("cycles\n  ⟲ p ⇄ q");
    expect(AsciiGraph.render(session.state, { color: true })).toContain(
      "\u001b[32m●\u001b[0m",
    );
  });
});

describe("readyRuntime", () => {
  it("confirms no runtime once its session closed", async () => {
    const served = await host([["a", "let x = 1"]]);
    const session = follow(served);
    const ready = await Effect.runPromise(Session.readyRuntime(session));
    expect(ready?.state.status).toBe("ready");

    session.close();
    const after = await Effect.runPromise(Effect.result(Session.readyRuntime(session)));

    expect(session.state.status).toBe("closed");
    expect(after._tag).toBe("Failure");
  });

  it("confirms no runtime once the host refused the session for good", async () => {
    const served = await host([["a", "let x = 1"]]);
    let refusing = false;
    const session = follow(served, {
      fetch: (input, init) =>
        refusing
          ? Promise.resolve(new Response(null, { status: 401 }))
          : fetch(input, init),
    });
    await Effect.runPromise(Session.readyRuntime(session));

    refusing = true;
    served.drop();
    await session.waitFor(() => false, 5000).catch(() => {});
    const after = await Effect.runPromise(Effect.result(Session.readyRuntime(session)));

    expect(session.state.status).toBe("closed");
    expect(after._tag).toBe("Failure");
  });
});

describe("a run that came and went", () => {
  it("ends the wait of a client that never saw it", async () => {
    const served = await host([["a", "let x = 1"]]);
    const worker = follow(served);
    await Effect.runPromise(Session.readyRuntime(worker));
    const runs = [];
    for (let count = 0; count < 2; count += 1) {
      const run = await worker.client.run({ cells: [{ id: "a" }] });
      if (!run.ok) {
        throw new Error(run.problem.title);
      }
      await worker.settled(run.data.id);
      runs.push(run.data.id);
    }
    const [replaced = "", kept = ""] = runs;
    const late = follow(served);
    await late.ready;

    await expect(late.settled(replaced, 10_000)).rejects.toBeInstanceOf(
      Session.RunLost,
    );
    expect((await late.settled(kept)).id).toBe(kept);
    // The question left no attachment behind.
    await late.waitFor(({ attachments }) => attachments.size === 2);
  });
});
