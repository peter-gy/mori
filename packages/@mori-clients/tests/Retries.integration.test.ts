/**
 * What a client is told when it sends a request again whose answer was lost, against a
 * real host: the document holds what the client believes it does.
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { NotebookClient } from "../src/Client.ts";
import * as Session from "../src/Session.ts";
import { replay } from "@mori/protocol";
import { notebookId, serve, token } from "./fixtures.ts";
import type { Served } from "./fixtures.ts";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

type Request = (options: { readonly signal?: AbortSignal }) => Promise<object>;

/**
 * A client whose host does the work of a request and never gets its answer through. With
 * `plain`, the host does not say when an answer it repeats is out of date.
 */
const lossy = (served: Served, plain = false) => {
  let losing = false;
  let lost: (() => void) | undefined;
  const client = Session.connect({
    url: served.url,
    token,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (losing && init?.method !== "GET") {
        await response.text();
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          lost?.();
        });
      }
      if (plain) {
        const headers = new Headers(response.headers);
        headers.delete(replay.header);
        return new Response(response.body, { status: response.status, headers });
      }
      return response;
    },
  });
  /** Sends a request the host accepts, and gives up on its answer. */
  const unanswered = async (request: Request) => {
    const controller = new AbortController();
    const arrived = new Promise<void>((resolve) => {
      lost = resolve;
    });
    losing = true;
    const sent = request({ signal: controller.signal }).catch(() => "unknown");
    await arrived;
    controller.abort();
    expect(await sent).toBe("unknown");
    losing = false;
  };
  return { client, unanswered };
};

const host = async (options?: Parameters<typeof serve>[1]) => {
  const served = await serve(
    [
      ["a", "let x = 1"],
      ["b", "use x"],
    ],
    options,
  );
  cleanup.push(() => served.close());
  return served;
};

const follow = async (client: NotebookClient) => {
  const session = new Session.NotebookSession(client);
  cleanup.push(() => session.close());
  await session.ready;
  return session;
};

/** The cells of the document as the host holds them now, in order. */
const held = async (served: Served) => {
  const session = new Session.NotebookSession(served.client.notebook(notebookId));
  const state = await session.ready;
  session.close();
  return Session.cells(state).map(({ id, code }) => `${id}: ${code}`);
};

const code = (id: string, text: string, base_etag: string) => ({
  kind: "replace_cell" as const,
  base_etag,
  cell: { id, code: text },
});

const etags = async (served: Served) => {
  const session = new Session.NotebookSession(served.client.notebook(notebookId));
  const state = await session.ready;
  session.close();
  const etag = (id: string) => state.cells.get(id)?.etag ?? "";
  return { a: etag("a"), b: etag("b"), order: state.document?.order_etag ?? "" };
};

describe("a change whose answer was lost", () => {
  it.each([
    ["a host that says so", false],
    ["what its stream showed", true],
  ])("is made again after another client took it back, by %s", async (_, plain) => {
    const served = await host();
    const { client, unanswered } = lossy(served, plain);
    const notebook = client.notebook(notebookId);
    const base = await etags(served);
    const change = [code("a", "let x = 2", base.a)];
    await unanswered((options) => notebook.edit(change, options));
    const { a } = await etags(served);
    await served.client.notebook(notebookId).edit([code("a", "let x = 1", a)]);
    // The client comes back and sees the cell as it was before its change.
    await follow(notebook);

    expect(await notebook.edit(change)).toMatchObject({ ok: true });
    expect(await held(served)).toEqual(["a: let x = 2", "b: use x"]);
  });

  it.each([
    [
      "is made again though the client did not see it go, by a host that says so",
      false,
    ],
    ["stays taken back while neither the host nor the stream says so", true],
  ])("%s", async (_, plain) => {
    const served = await host();
    const { client, unanswered } = lossy(served, plain);
    const notebook = client.notebook(notebookId);
    const base = await etags(served);
    const change = [code("a", "let x = 2", base.a)];
    await unanswered((options) => notebook.edit(change, options));
    const { a } = await etags(served);
    await served.client.notebook(notebookId).edit([code("a", "let x = 1", a)]);

    expect(await notebook.edit(change)).toMatchObject({ ok: true });
    expect(await held(served)).toEqual([`a: let x = ${plain ? 1 : 2}`, "b: use x"]);
  });

  it.each([
    [
      "replaced a cell",
      (base: Awaited<ReturnType<typeof etags>>) => [code("a", "let x = 2", base.a)],
      ["a: let x = 2", "b: use x"],
    ],
    [
      "created and placed a cell",
      (base: Awaited<ReturnType<typeof etags>>) => [
        { kind: "create_cell" as const, cell: { id: "c", code: "show hi" } },
        {
          kind: "set_order" as const,
          base_etag: base.order,
          order: ["c", "a", "b"],
        },
      ],
      ["c: show hi", "a: let x = 1", "b: use x"],
    ],
    [
      "deleted a cell",
      (base: Awaited<ReturnType<typeof etags>>) => [
        { kind: "delete_cell" as const, id: "b", base_etag: base.b },
      ],
      ["a: let x = 1"],
    ],
    [
      "did several things",
      (base: Awaited<ReturnType<typeof etags>>) => [
        { kind: "delete_cell" as const, id: "b", base_etag: base.b },
        code("a", "let x = 2", base.a),
      ],
      ["a: let x = 2"],
    ],
  ])("is not refused by a host that forgot it %s", async (_, plan, expected) => {
    const served = await host({ host: { window: 0 } });
    const { client, unanswered } = lossy(served);
    const notebook = client.notebook(notebookId);
    const change = plan(await etags(served));
    await unanswered((options) => notebook.edit(change, options));

    expect(await notebook.edit(change)).toMatchObject({ ok: true });
    expect(await held(served)).toEqual(expected);
  });

  it("of the app config is not refused by a host that forgot it", async () => {
    const served = await host({ host: { window: 0 } });
    const { client, unanswered } = lossy(served);
    const notebook = client.notebook(notebookId);
    const session = await follow(served.client.notebook(notebookId));
    const change = {
      base_etag: session.state.document?.app_config_etag ?? "",
      set: { width: "full" },
    };
    await unanswered((options) => notebook.configure(change, options));

    expect(await notebook.configure(change)).toMatchObject({ ok: true });
    expect(
      await notebook.configure({ ...change, set: { width: "slim" } }),
    ).toMatchObject({ ok: false, status: 412 });
  });

  it("is refused once another change took its place", async () => {
    const served = await host({ host: { window: 0 } });
    const { client, unanswered } = lossy(served);
    const notebook = client.notebook(notebookId);
    const change = [code("a", "let x = 2", (await etags(served)).a)];
    await unanswered((options) => notebook.edit(change, options));
    const { a } = await etags(served);
    await served.client.notebook(notebookId).edit([code("a", "let x = 3", a)]);

    expect(await notebook.edit(change)).toMatchObject({ ok: false, status: 412 });
    expect(await held(served)).toEqual(["a: let x = 3", "b: use x"]);
  });

  it.each([
    ["a host that says so", false],
    ["what its stream showed", true],
  ])("of the app config is made again by %s", async (_, plain) => {
    const served = await host();
    const { client, unanswered } = lossy(served, plain);
    const notebook = client.notebook(notebookId);
    const session = await follow(served.client.notebook(notebookId));
    const base_etag = session.state.document?.app_config_etag ?? "";
    const change = { base_etag, set: { width: "full" } };
    await unanswered((options) => notebook.configure(change, options));
    await session.waitFor(({ document }) => document?.app_config.width === "full");
    await session.client.configure({
      base_etag: session.state.document?.app_config_etag ?? "",
      remove: ["width"],
    });
    await follow(notebook);

    expect(await notebook.configure(change)).toMatchObject({ ok: true });
    await session.waitFor(({ document }) => document?.app_config.width === "full");
  });
});

describe("a start whose answer was lost", () => {
  it("starts another runtime once the client saw the first one end", async () => {
    const served = await host();
    const { client, unanswered } = lossy(served);
    const notebook = client.notebook(notebookId);
    const watcher = await follow(served.client.notebook(notebookId));
    await unanswered((options) => notebook.start(options));
    await watcher.waitFor(({ runtime }) => runtime?.state.status === "ready");
    await watcher.client.stop();
    await watcher.waitFor(({ runtime }) => runtime?.state.status === "ended");
    const first = watcher.state.runtime?.id;
    await follow(notebook);

    expect(await notebook.start()).toMatchObject({ ok: true });
    await watcher.waitFor(
      ({ runtime }) => runtime?.id !== first && runtime?.state.status === "ready",
    );
  });
});

describe("a run whose answer was lost", () => {
  it("runs again once the client saw that it finished", async () => {
    const served = await host();
    const { client, unanswered } = lossy(served);
    const notebook = client.notebook(notebookId);
    const watcher = await follow(served.client.notebook(notebookId));
    await watcher.client.start();
    await watcher.waitFor(({ runtime }) => runtime?.state.status === "ready");
    await unanswered((options) => notebook.run({ cells: [{ id: "a" }], ...options }));
    await watcher.waitFor(({ runs }) =>
      [...runs.values()].some(({ state }) => state.status === "completed"),
    );
    const [first] = watcher.state.runs.keys();
    const session = await follow(notebook);
    expect([...session.state.runs.keys()]).toEqual([first]);

    const again = await notebook.run({ cells: [{ id: "a" }] });
    expect(again.ok && again.data.id).not.toBe(first);
  });
});

describe("a notebook whose creation was not answered", () => {
  it("is created again once it was deleted", async () => {
    const served = await host();
    const { client, unanswered } = lossy(served);
    const create = (options: { readonly signal?: AbortSignal } = {}) =>
      client.createNotebook({ project_id: "p1", name: "Costs" }, options);
    await unanswered(create);
    const catalog = new Session.HostSession(client);
    cleanup.push(() => catalog.close());
    const found = await catalog.waitFor(({ notebooks }) => notebooks.size === 2);
    const made = Session.notebookNamed(found.notebooks.values(), "Costs");
    expect(await client.notebook(made?.id ?? "").delete()).toMatchObject({ ok: true });

    const again = await create();
    await catalog.waitFor(
      ({ notebooks }) => again.ok && notebooks.has(again.data.id),
      2000,
    );
  });

  it("is another one once the client was shown the first", async () => {
    const served = await host();
    const { client, unanswered } = lossy(served);
    const create = (options: { readonly signal?: AbortSignal } = {}) =>
      client.createNotebook({ project_id: "p1", name: "Costs" }, options);
    await unanswered(create);
    // The catalog opens after the creation, so nothing in it names the request.
    const catalog = new Session.HostSession(client);
    cleanup.push(() => catalog.close());
    const found = await catalog.waitFor(({ notebooks }) => notebooks.size === 2);
    const shown = [...found.notebooks.keys()];

    const again = await create();
    expect(again).toMatchObject({ ok: true });
    expect(shown).not.toContain(again.ok && again.data.id);
  });

  it("is the first one while nothing showed it to the client", async () => {
    const served = await host();
    const { client, unanswered } = lossy(served);
    const create = (options: { readonly signal?: AbortSignal } = {}) =>
      client.createNotebook({ project_id: "p1", name: "Costs" }, options);
    await unanswered(create);

    const again = await create();
    const catalog = new Session.HostSession(client);
    cleanup.push(() => catalog.close());
    const { notebooks } = await catalog.ready;
    expect([...notebooks.keys()]).toHaveLength(2);
    expect([...notebooks.keys()]).toContain(again.ok && again.data.id);
  });
});
