/**
 * What a request that lost its answer means when a client sends it again, on a
 * JavaScript host with its notebook in a file.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Edit from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import { implementation as Js } from "@mori/js/host";
import { Effect, Exit, Result, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { serveHost } from "../src/Serve.ts";

const first = "const rate = 1;";
const second = "const rate = 2;";

let scope: Scope.Closeable;
let directory: string;
let file: string;
let connection: Session.Connection;
/** What becomes of each keyed request of the client under test. */
let answers: "arrive" | "get lost" | "never sent";
let opened: Array<{ readonly close: () => void }>;

beforeEach(async () => {
  scope = Scope.makeUnsafe();
  opened = [];
  answers = "arrive";
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-lost-"));
  file = NodePath.join(directory, "rate.js");
  await NodeFs.writeFile(file, `// @cell rate\n${first}\n`);
  const served = await Effect.runPromise(
    serveHost({ host: Js.host({ root: directory }), port: 0, discovery: false }).pipe(
      Scope.provide(scope),
    ),
  );
  connection = { url: served.api, token: served.token };
});

afterEach(async () => {
  for (const session of opened) {
    session.close();
  }
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await NodeFs.rm(directory, { recursive: true, force: true });
});

/** The client under test, whose requests can lose their answer as behind a gateway. */
const unlucky = () =>
  Session.connect({
    ...connection,
    fetch: async (input, init) => {
      if (answers === "arrive" || !new Headers(init?.headers).has("idempotency-key")) {
        return fetch(input, init);
      }
      if (answers === "get lost") {
        await (await fetch(input, init)).arrayBuffer();
      }
      return new Response("{}", { status: 502 });
    },
  });

/** Follows the notebook with a client of its own, to see what the host holds. */
const peer = async () => {
  const catalog = new Session.HostSession(Session.connect(connection));
  opened.push(catalog);
  const { notebooks } = await catalog.waitFor(({ notebooks: found }) => found.size > 0);
  const session = catalog.notebook([...notebooks.keys()][0] ?? "");
  opened.push(session);
  await session.ready;
  return session;
};

const cellOf = (state: Session.NotebookState) => {
  const [cell] = Session.cells(state);
  if (cell === undefined) {
    throw new Error("The notebook has no cell");
  }
  return cell;
};

/** The edit that gives the cell `code`, based on the document `held` shows. */
const changing = (held: Session.NotebookSession, code: string) =>
  Result.getOrThrow(
    Edit.plan(held.state, Edit.read(held.state), [
      { kind: "replace_cell", cell: { id: cellOf(held.state).id, code } },
    ]),
  ).changes;

const holds = (session: Session.NotebookSession, code: string) =>
  session.waitFor((state) => cellOf(state).code === code);

const text = () => NodeFs.readFile(file, "utf8");

/** Sends a request until the client gives up on its answer. */
const losing = async (
  request: () => Promise<object>,
  how: "get lost" | "never sent",
) => {
  answers = how;
  await expect(request()).rejects.toThrow();
  answers = "arrive";
};

describe.each([
  ["with its stream open", true],
  ["without a stream", false],
])("a client %s", (_name, streams) => {
  it("makes a change again after changing it back", async () => {
    const seen = await peer();
    const client = unlucky().notebook(seen.client.id);
    if (streams) {
      const session = new Session.NotebookSession(client);
      opened.push(session);
      await session.ready;
    }
    const change = changing(seen, second);
    const started = seen.state.document?.version ?? 0;
    await losing(() => client.edit(change), "get lost");
    await holds(seen, second);
    expect((await client.edit(changing(seen, first))).ok).toBe(true);
    await holds(seen, first);
    // The cell is what it was, so this is the first request again to the byte.
    expect(changing(seen, second)).toEqual(change);

    expect((await client.edit(change)).ok).toBe(true);
    await holds(seen, second);
    expect(seen.state.document?.version).toBe(started + 3);
  });

  it("saves content again after saving other content", async () => {
    const seen = await peer();
    const client = unlucky().notebook(seen.client.id);
    if (streams) {
      const session = new Session.NotebookSession(client);
      opened.push(session);
      await session.ready;
    }
    const save = () => client.save({ ifMatch: `"${seen.state.document?.etag ?? ""}"` });
    const third = "const rate = 3;";
    expect((await client.edit(changing(seen, second))).ok).toBe(true);
    await holds(seen, second);
    await losing(save, "get lost");
    expect(await text()).toContain(second);

    expect((await client.edit(changing(seen, third))).ok).toBe(true);
    await holds(seen, third);
    expect((await save()).ok).toBe(true);
    expect(await text()).toContain(third);
    expect((await client.edit(changing(seen, second))).ok).toBe(true);
    await holds(seen, second);

    expect((await save()).ok).toBe(true);
    expect(await text()).toContain(second);
  });

  it.each(["get lost", "never sent"] as const)(
    "does the work of a request once when nothing else happened and it was %s",
    async (how) => {
      const seen = await peer();
      const client = unlucky().notebook(seen.client.id);
      if (streams) {
        const session = new Session.NotebookSession(client);
        opened.push(session);
        await session.ready;
      }
      const change = changing(seen, second);
      const started = seen.state.document?.version ?? 0;
      await losing(() => client.edit(change), how);
      if (how === "get lost") {
        await holds(seen, second);
      }

      // Once the stream showed the client its change, the same request is a second one,
      // and what it asks for is there.
      expect((await client.edit(change)).status).toBe(200);
      await holds(seen, second);
      expect(seen.state.document?.version).toBe(started + 1);
    },
  );
});

it("creates a document again that another client deleted unseen", async () => {
  const catalog = new Session.HostSession(Session.connect(connection));
  opened.push(catalog);
  const { projects } = await catalog.waitFor(({ notebooks }) => notebooks.size > 0);
  const client = unlucky();
  const create = () =>
    client.createNotebook({
      project_id: [...projects.keys()][0] ?? "",
      path: "budget.js",
    });
  const listed = () =>
    catalog.waitFor(({ notebooks }) =>
      notebooks.values().some(({ path }) => path === "budget.js"),
    );

  await losing(create, "get lost");
  const first = (await listed()).notebooks
    .values()
    .find(({ path }) => path === "budget.js");
  expect((await catalog.client.notebook(first?.id ?? "").delete()).ok).toBe(true);
  await catalog.waitFor(({ notebooks }) => !notebooks.has(first?.id ?? ""));

  const again = await create();
  expect(again.ok).toBe(true);
  const { notebooks } = await listed();
  expect(again.ok && notebooks.has(again.data.id)).toBe(true);
  expect(await NodeFs.readdir(directory)).toContain("budget.js");
});

it("makes a change again that another client changed back unseen", async () => {
  const seen = await peer();
  const client = unlucky().notebook(seen.client.id);
  const change = changing(seen, second);
  const started = seen.state.document?.version ?? 0;
  await losing(() => client.edit(change), "get lost");
  await holds(seen, second);
  expect((await seen.client.edit(changing(seen, first))).ok).toBe(true);
  await holds(seen, first);

  // Without a stream, only the host can tell the client that its change is gone.
  expect((await client.edit(change)).ok).toBe(true);
  await holds(seen, second);
  expect(seen.state.document?.version).toBe(started + 3);
});

it("makes a change again after another client changed it back", async () => {
  const seen = await peer();
  const session = new Session.NotebookSession(unlucky().notebook(seen.client.id));
  opened.push(session);
  await session.ready;
  const change = changing(seen, second);
  const started = seen.state.document?.version ?? 0;
  await losing(() => session.client.edit(change), "get lost");
  await holds(seen, second);
  expect((await seen.client.edit(changing(seen, first))).ok).toBe(true);
  await holds(session, first);

  expect((await session.client.edit(change)).ok).toBe(true);
  await holds(session, second);
  expect(session.state.document?.version).toBe(started + 3);
});
