/**
 * How the render endpoint reads a notebook: it waits for the whole snapshot, and gives up
 * on a host that does not finish one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Effect } from "effect";
import * as Endpoint from "../src/Endpoint.ts";
import { RenderProblem } from "../src/Problem.ts";
import * as Render from "../src/Render.ts";

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const ready = "event: ready\nid: 1\ndata: {}\n\n";
const project = frame("project", {
  project: {
    id: "p1",
    name: "Lab",
    root: null,
    status: "indexed",
    message: null,
    operations: [],
  },
});
const notebook = frame("notebook", {
  notebook: {
    id: "n1",
    project_id: "p1",
    name: "Orders",
    path: null,
    modified_at: null,
    operations: [],
  },
});

/** A stream the test writes to. */
const stream = () => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  return {
    body: readable,
    push: (text: string) => {
      void writer.write(new TextEncoder().encode(text));
    },
  };
};

/** Asks for a render of `Orders` on a host whose two streams the test writes. */
async function ask() {
  const catalog = stream();
  const document = stream();
  const drawn: Array<string | null> = [];
  const handler = await Effect.runPromise(
    Endpoint.make.pipe(
      Effect.provideService(
        Render.Service,
        Render.Service.of({
          render: ({ snapshot }) => {
            drawn.push(snapshot.name);
            return Effect.fail(
              new RenderProblem({ title: "Drawn", detail: "", next: "" }),
            );
          },
        }),
      ),
    ),
  );
  const answer = handler(
    {
      id: "lab",
      url: "http://127.0.0.1:1/api/marimo/v1",
      fetch: async (input) =>
        new Response(
          new Request(input).url.includes("/notebooks/") ? document.body : catalog.body,
          { headers: { "content-type": "text/event-stream" } },
        ),
      layout: async () => null,
    },
    JSON.stringify({ notebook: "Orders", show: { kind: "cell", cell: "a" } }),
    { kind: "agent", name: "test" },
    new AbortController().signal,
  );
  let settled = false;
  void answer.then(() => {
    settled = true;
  });
  return { catalog, document, drawn, answer, settled: () => settled };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const pass = (millis: number) => vi.advanceTimersByTimeAsync(millis);

describe("a render's read of its notebook", () => {
  it("waits until the catalog and the notebook are whole", async () => {
    const { catalog, document, drawn, answer, settled } = await ask();
    // The notebook is not listed yet, which is no reason to call it unknown.
    catalog.push(project);
    await pass(1000);
    expect(settled()).toBe(false);
    catalog.push(notebook + ready);
    await pass(1000);
    document.push(notebook);
    await pass(1000);
    expect(drawn).toEqual([]);
    document.push(ready);
    await pass(100);
    expect((await answer).body).toMatchObject({ problem: { title: "Drawn" } });
    expect(drawn).toEqual(["Orders"]);
  });

  it.each(["catalog", "notebook"])(
    "gives up on a host whose %s never ends",
    async (part) => {
      const { catalog, settled, answer } = await ask();
      catalog.push(part === "catalog" ? project : project + notebook + ready);
      await pass(4500);
      expect(settled()).toBe(false);
      await pass(1000);
      expect(settled()).toBe(true);
      expect(await answer).toMatchObject({
        status: 503,
        body: { problem: { title: "The host does not answer" } },
      });
    },
  );
});
