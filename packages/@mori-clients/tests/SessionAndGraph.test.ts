import { Schema } from "effect";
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
    [503, 5, 4],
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
    catalog.subscribe((state) => {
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

describe("NotebookSession", () => {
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
    const served = await host([["a", "let x = 1"]], { host: { history: 3 } });
    let gate: (() => void) | undefined;
    let streams = 0;

    // The first stream connects at once. Reconnects wait until the history the
    // stream needs has expired, so the host must ask for a reset.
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
    session.subscribe((_state, event: NotebookStreamEvent | null) => {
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
      .emit({ type: "mori.test.ping", data: { n: 1 } }, { idempotencyKey: "ping-1" });

    expect(emitted.ok).toBe(true);
    const state = await session.waitFor((current) => current.custom.length === 1);
    expect(state.custom[0]).toMatchObject({
      type: "mori.test.ping",
      data: { n: 1 },
      requestId: "ping-1",
    });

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
