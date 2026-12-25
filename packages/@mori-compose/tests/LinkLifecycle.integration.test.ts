/**
 * What ends a link's wait, and what a composite's records say after a link or a runtime
 * ended: a rerun keeps the samples results still read, two notebooks that wait for each
 * other fail at once, a source that never delivers runs into the link's bound, and an
 * edited link or a failed runtime leaves no record of a binding that is gone.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as Session from "@mori/clients/Session";
import { expect, it, onTestFinished } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { clock, controlled } from "./faults.ts";
import { document, open, until } from "./host.ts";
import type { Opened } from "./host.ts";

/** Serves `files` until the calling test ends. */
const serve = async (...args: Parameters<typeof open>) => {
  const compose = await open(...args);
  onTestFinished(() => compose.close());

  return compose;
};

/** Follows a notebook of `compose` until the calling test ends. */
const watch = async (compose: Opened, notebook: string) => {
  const session = new Session.NotebookSession(
    Session.connect({ url: compose.client.url, token: "compose" }).notebook(notebook),
  );
  onTestFinished(() => session.close());
  await session.ready;

  return session;
};

/** The error of the latest completed execution of `cell`. */
const errorOf = (state: Session.NotebookState, cell: string) => {
  const execution = [...state.executions.values()].findLast(
    (candidate) => candidate.cell_id === cell && candidate.state.status === "completed",
  );

  return execution?.state.status === "completed" &&
    execution.state.outcome.kind === "failed"
    ? execution.state.outcome.error.message
    : undefined;
};

/** A JavaScript cell that keeps its engine busy for `ms` and binds `name`. */
const slow = (name: string, ms: number) =>
  `%%js\nconst ${name} = await new Promise((resolve) => setTimeout(() => resolve(1), ${ms}));`;

const chain = {
  "rates.mori": document({ base: "%%js\nconst rate = 3;" }),
  "middle.mori": document({
    link: "%%link ./rates.mori\nrate = rate",
    z: "%%js\nconst z = rate * 2;",
  }),
  "reader.mori": document({ link: "%%link ./middle.mori\nz = z" }),
};

it("keeps the sample a result read once its link runs again, so a chain can trace it", async () => {
  const compose = await serve(chain, { onCellChange: "lazy" });
  const middle = await compose.notebook("middle.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, middle.id);
  await middle.start();
  await reader.start();
  expect((await middle.run("z")).state).toMatchObject({
    outcome: { kind: "succeeded" },
  });
  // The link runs again by itself, so z keeps the result that read the older sample.
  await middle.run("link");
  const { links } = await session.waitFor(
    (state) => state.links?.links.link?.names.rate?.samples.length === 2,
  );
  const [older, newer] = links?.links.link?.names.rate?.samples ?? [];
  expect(older?.local_revision.execution_id).not.toBe(
    newer?.local_revision.execution_id,
  );

  expect((await reader.run("link")).state).toMatchObject({
    outcome: { kind: "succeeded" },
  });

  // Once z reads the newer sample, nothing reads the older one.
  await middle.run("z");
  const settled = await session.waitFor(
    (state) => state.links?.links.link?.names.rate?.samples.length === 1,
  );
  expect(settled.links?.links.link?.names.rate?.samples).toEqual([newer]);
});

it("keeps the sample a running cell loaded when its source changes meanwhile", async () => {
  const compose = await serve(
    {
      ...chain,
      "middle.mori": document({
        link: "%%link ./rates.mori\nrate = rate",
        z: "%%js\nconst z = await new Promise((resolve) => setTimeout(() => resolve(rate * 2), 1500));",
      }),
    },
    { onCellChange: "lazy", linkTimeout: "5 seconds" },
  );
  const rates = await compose.notebook("rates.mori");
  const middle = await compose.notebook("middle.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, middle.id);
  await rates.start();
  await rates.run("base");
  await middle.start();
  await reader.start();
  await middle.run("link");

  const run = middle.run("z");
  await session.waitFor((state) =>
    [...state.executions.values()].some(
      ({ cell_id, state: { status } }) => cell_id === "z" && status === "running",
    ),
  );
  await rates.replace("base", "%%js\nconst rate = 4;");
  await rates.run("base");
  await session.waitFor((state) =>
    [...state.variables.values()].some(
      (variable) => variable.name === "rate" && variable.preview === "4",
    ),
  );
  expect((await run).state).toMatchObject({ outcome: { kind: "succeeded" } });

  // z read the older sample, so a composite that links z traces it through that one.
  const read = await reader.run("link");
  expect(read.state).toMatchObject({ outcome: { kind: "succeeded" } });
}, 30_000);

it("runs a cell on the sample it chose when its source changes before the engine takes it", async () => {
  const js = controlled(Engines.js, clock());
  const compose = await serve(chain, { onCellChange: "lazy", engines: [js.engine] });
  const rates = await compose.notebook("rates.mori");
  const middle = await compose.notebook("middle.mori");
  const session = await watch(compose, middle.id);
  await rates.start();
  await rates.run("base");
  await middle.start();
  const engine = js.execution();
  await middle.run("link");
  const written = Promise.withResolvers<void>();
  js.inject({
    operation: "edit",
    kind: "hold",
    until: written.promise,
    when: (call) => call.notebookId === engine,
  });

  const run = middle.run("z");
  await until(() =>
    js.calls.some((call) => call.notebookId === engine && call.reached === null),
  );
  await rates.replace("base", "%%js\nconst rate = 4;");
  await rates.run("base");
  await session.waitFor((state) =>
    [...state.variables.values()].some(
      (variable) => variable.name === "rate" && variable.preview === "4",
    ),
  );
  written.resolve();

  expect((await run).state).toMatchObject({ outcome: { kind: "succeeded" } });
});

it("traces a result through the name its link bound before an edit renamed it", async () => {
  const compose = await serve(chain, { onCellChange: "lazy" });
  const middle = await compose.notebook("middle.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, reader.id);
  await middle.start();
  await reader.start();
  await middle.run("z");
  await middle.replace("link", "%%link ./rates.mori\nrenamed = rate");
  await middle.run("link");

  expect((await reader.run("link")).state).toMatchObject({
    outcome: { kind: "succeeded" },
  });
  const { links } = await session.waitFor(
    (state) => state.links?.links.link?.names.z?.state === "held",
  );
  const sample = links?.links.link?.names.z?.samples.at(-1);
  expect(sample?.depth).toBe(2);
  expect(sample?.ancestry.map(({ cell_id, name }) => `${cell_id}.${name}`)).toEqual(
    expect.arrayContaining(["base.rate", "link.rate", "z.z"]),
  );
});

it("fails a cold chain of two notebooks at once, saying what to run first", async () => {
  const compose = await serve({
    "left.mori": document({
      x: "%%js\nconst x = 1;",
      link: "%%link ./right.mori\ny = y",
    }),
    "right.mori": document({
      link: "%%link ./left.mori\nx = x",
      y: "%%js\nconst y = x + 1;",
    }),
  });
  const left = await compose.notebook("left.mori");
  const right = await compose.notebook("right.mori");
  const session = await watch(compose, left.id);
  await left.start();
  await right.start();

  const run = await left.run("link");
  await session.settled(run.id);
  expect(errorOf(session.state, "link")).toBe(
    "right.mori waits for x from left.mori, and left.mori waits for y from right.mori, so none of them can finish. Run the cell that binds x in left.mori first.",
  );

  await left.run("x");
  await session.waitFor((state) =>
    [...state.variables.values()].some(
      (variable) => variable.name === "y" && variable.preview === "2",
    ),
  );
});

it("fails a link that reads a name from its own notebook", async () => {
  const compose = await serve({
    "self.mori": document({
      x: "%%js\nconst x = 1;",
      link: "%%link ./self.mori\ny = x",
    }),
  });
  const notebook = await compose.notebook("self.mori");
  const session = await watch(compose, notebook.id);
  await notebook.start();

  await session.settled((await notebook.run("link")).id);
  expect(errorOf(session.state, "link")).toBe(
    "self.mori waits for x from itself. Run the cell that binds x in self.mori first.",
  );
});

it("ends a link's wait for a busy source at its bound, and follows other links meanwhile", async () => {
  const compose = await serve(
    {
      "busy.mori": document({ late: slow("late", 12_000) }),
      "rates.mori": document({ base: "%%js\nconst rate = 3;" }),
      "reader.mori": document({
        waiting: "%%link ./busy.mori\nlate = late",
        ready: "%%link ./rates.mori\nrate = rate",
      }),
    },
    { linkTimeout: "4 seconds" },
  );
  const rates = await compose.notebook("rates.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, reader.id);
  const busy = await compose.notebook("busy.mori");
  // Only the slow cell can outlast the bound, however loaded the machine is.
  await busy.start();
  await rates.start();
  await rates.run("base");
  await reader.start();
  await reader.run("ready");

  const run = reader.run("waiting");
  await session.waitFor((state) => state.links?.links.waiting?.status === "resolved");
  await rates.replace("base", "%%js\nconst rate = 4;");
  await rates.run("base");
  await session.waitFor((state) =>
    [...state.variables.values()].some(
      (variable) => variable.name === "rate" && variable.preview === "4",
    ),
  );
  expect(errorOf(session.state, "waiting")).toBeUndefined();

  await session.settled((await run).id);
  expect(errorOf(session.state, "waiting")).toBe(
    "busy.mori did not run the cells that bind late within 4s",
  );
});

it("names what a source has yet to publish once the link's bound passes, and fills once it did", async () => {
  const source = await serve({
    "rates.mori": document({ base: "%%js\nconst rate = 3;" }),
  });
  // A host whose link records arrive late, as one that is busy halfway through.
  const held: Array<() => void> = [];
  let late = true;
  const proxy = NodeHttp.createServer((request, response) => {
    const forward = async () => {
      const upstream = await fetch(new URL(request.url ?? "/", source.client.url), {
        headers: {
          authorization: "Bearer compose",
          accept: request.headers.accept ?? "*/*",
        },
      });
      if (
        upstream.headers.get("content-type")?.startsWith("text/event-stream") !== true
      ) {
        const body = Buffer.from(await upstream.arrayBuffer());
        response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        response.end(body);
        return;
      }
      response.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") ?? "text/plain",
      });
      const reader = upstream.body?.pipeThrough(new TextDecoderStream()).getReader();
      response.on("close", () => void reader?.cancel().catch(() => {}));
      let rest = "";
      for (;;) {
        const part = await reader?.read();
        if (part === undefined || part.done) {
          response.end();
          return;
        }
        const blocks = (rest + part.value).split("\n\n");
        rest = blocks.pop() ?? "";
        for (const block of blocks) {
          const write = () => response.write(block + "\n\n");
          if (late && block.includes("event: mori.links")) {
            held.push(write);
          } else {
            write();
          }
        }
      }
    };
    forward().catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => {
    proxy.listen(0, "127.0.0.1", resolve);
  });
  onTestFinished(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  const address = proxy.address();
  if (address === null || typeof address === "string") {
    throw new Error("The proxy has no port");
  }
  const path = NodePath.join(await NodeFs.realpath(source.root), "rates.mori");
  const compose = await serve(
    { "reader.mori": document({ link: `%%link ${path}\nrate = rate` }) },
    {
      linkTimeout: "300 millis",
      grants: [
        {
          name: "source",
          engine: "compose",
          url: `http://127.0.0.1:${address.port}${new URL(source.client.url).pathname}`,
          token: "compose",
          paths: [path],
          operations: ["mori.value.read"],
        },
      ],
    },
  );
  const rates = await source.notebook("rates.mori");
  await rates.start();
  await rates.run("base");
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, reader.id);
  await reader.start();

  await session.settled((await reader.run("link")).id);
  expect(errorOf(session.state, "link")).toBe(
    "rates.mori did not publish its links, which rate derives from, within 300ms",
  );

  late = false;
  for (const write of held.splice(0)) {
    write();
  }
  await session.waitFor(
    (state) => state.links?.links.link?.names.rate?.state === "held",
  );
});

it("shows an edited link unresolved under the document that holds the edit", async () => {
  const compose = await serve({
    "rates.mori": document({ base: "%%js\nconst rate = 3;\nconst other = 4;" }),
    "reader.mori": document({ link: "%%link ./rates.mori\nrate = rate" }),
  });
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, reader.id);
  await reader.start();
  await reader.run("link");
  await session.waitFor((state) => state.links?.links.link?.status === "resolved");
  const seen: Array<unknown> = [];
  const { document: edited } = await reader.replace(
    "link",
    "%%link ./rates.mori\nrenamed = other",
  );
  session.subscribe(() => {
    const { state } = session;
    if (state.links?.document_etag === edited.etag) {
      const link = state.links.links.link;
      seen.push([link?.status, link?.grant, link?.names.renamed?.source]);
    }
  });
  const state = await session.waitFor(
    (current) => current.links?.document_etag === edited.etag,
  );

  expect(state.links?.links.link).toMatchObject({
    status: "unresolved",
    grant: null,
    notebook: null,
    names: { renamed: { source: "other", state: "disconnected", samples: [] } },
  });
  // The notebook still binds rate, which other notebooks may read, so its sample stays.
  expect(state.links?.links.link?.names.rate).toMatchObject({
    state: "disconnected",
    freshness: "unknown",
    samples: [{ depth: 1 }],
  });

  await reader.run("link");
  const rerun = await session.waitFor(
    (current) => current.links?.links.link?.names.renamed?.state === "held",
  );
  expect(Object.keys(rerun.links?.links.link?.names ?? {})).toEqual(["renamed"]);
  expect(seen.every((entry) => !JSON.stringify(entry).includes("rate"))).toBe(true);
});

it("releases the links and engines of a runtime whose engine exited", async () => {
  const compose = await serve({
    "rates.mori": document({ base: "%%js\nconst rate = 3;" }),
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      note: "%%sql\nnote = 1",
      exit: "%%js\nsetTimeout(() => process.exit(1), 10);\nconst z = 1;",
    }),
  });
  const reader = await compose.notebook("reader.mori");
  const session = await watch(compose, reader.id);
  await reader.start();
  await reader.run("link", "note");
  await session.waitFor((state) => state.links?.links.link?.status === "resolved");
  await reader.run("exit");

  const failed = await session.waitFor(
    (state) =>
      state.runtime?.state.status === "ended" &&
      Object.values(state.composite?.engines ?? {}).every(
        (engine) => engine.status === "ended",
      ) &&
      state.links?.links.link?.status === "unresolved",
  );
  expect(failed.runtime?.state).toMatchObject({ outcome: { kind: "failed" } });
  expect(failed.links?.links.link).toMatchObject({
    grant: null,
    notebook: null,
    names: { rate: { state: "disconnected", samples: [] } },
  });

  // The next runtime starts every engine again, and the link resolves in it.
  await reader.start();
  await reader.run("link");
  await session.waitFor(
    (state) =>
      state.composite?.engines.js?.status === "ready" &&
      state.links?.links.link?.names.rate?.state === "held",
  );
});
