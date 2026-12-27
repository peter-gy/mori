import * as NodeFs from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import type { Duration } from "effect";
import { vi } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import type * as Launchers from "../src/internal/engines.ts";
import { data, document, follow, latest, open, until } from "./host.ts";

/** The port the next search for a free one finds, though another program listens on it. */
const taken = vi.hoisted(() => ({ port: 0 }));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeNet>();

  return {
    ...actual,
    createServer: (...args: Parameters<typeof actual.createServer>) => {
      const server = actual.createServer(...args);
      const address = server.address.bind(server);

      server.address = () => {
        const found = address();
        const { port } = taken;

        if (port === 0 || found === null || typeof found === "string") {
          return found;
        }
        taken.port = 0;

        return { ...found, port };
      };

      return server;
    },
  };
});

/**
 * Lets another program listen on the port the engine finds next. It takes connections and
 * answers none, and calls `asked` for each.
 */
async function occupied(asked: () => void = () => {}) {
  const other = NodeNet.createServer(asked);

  await new Promise<void>((resolve) => {
    other.listen(0, "127.0.0.1", resolve);
  });
  const address = other.address();

  taken.port = typeof address === "object" ? (address?.port ?? 0) : 0;

  return other;
}

/** A marimo checkout at the revision mori vendors. These cases run only with one. */
const checkout = process.env["MARIMO_CHECKOUT"];
const live = describe.skipIf(checkout === undefined);

/** A request the engine sent to its private marimo, and how it was answered. */
interface Sent {
  readonly method: string;
  readonly path: string;
  readonly port: string;
  /** The status marimo answered with, or null while it has not. */
  status: number | null;
}

/**
 * What happens to the next request `matches` accepts: `hold` keeps it from marimo until
 * `until` settles, `answer` keeps marimo's answer from the engine until then, and `lose`
 * fails the request then, or once marimo answered it.
 */
interface Fault {
  readonly kind: "hold" | "answer" | "lose";
  readonly matches: (sent: Sent) => boolean;
  readonly until?: Promise<void>;
  /** Runs as marimo answered the request, before the engine learns of it. */
  readonly answered?: () => void;
}

/** A Python engine whose requests a test records and breaks one at a time. */
function watched(bound: Duration.Input = "30 seconds") {
  const sent: Array<Sent> = [];
  const faults: Array<Fault> = [];
  const fetcher: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "object" && "url" in input ? input.url : input,
    );
    const request: Sent = {
      method: init?.method ?? "GET",
      path: url.pathname.replace(/^.*\/api\/marimo\/v1/, ""),
      port: url.port,
      status: null,
    };
    const index = faults.findIndex((fault) => fault.matches(request));
    const fault = index === -1 ? undefined : faults.splice(index, 1)[0];

    sent.push(request);

    if (fault?.kind === "hold") {
      await fault.until;
    }
    // A request goes on in marimo though the engine stopped waiting for its answer.
    const { signal, ...rest } = init ?? {};
    const response = await fetch(input, fault === undefined ? init : rest);

    request.status = response.status;
    fault?.answered?.();

    if (fault?.kind === "answer") {
      await fault.until;
      signal?.throwIfAborted();
    }

    if (fault?.kind === "lose") {
      await fault.until;
      throw new Error("The connection reset before the answer arrived");
    }

    return response;
  };
  const python: Launchers.PythonOptions = {
    checkout: checkout ?? "",
    fetch: fetcher,
    bound,
  };

  return {
    options: { engines: [Engines.sql, Engines.python, Engines.js], python },
    sent,
    inject: (fault: Fault) => {
      faults.push(fault);
    },
    /** The ports of the processes the engine sent requests to, oldest first. */
    ports: () => [...new Set(sent.map(({ port }) => port))],
  };
}

const latch = () => {
  const { promise, resolve } = Promise.withResolvers<void>();

  return { until: promise, open: () => resolve() };
};

/** The process id of the private marimo a host serving `root` runs, from its record. */
async function pidOf(root: string) {
  const files = await NodeFs.readdir(NodePath.join(root, ".state"), {
    recursive: true,
  });
  const record = files.find((file) => /hosts-v1\/[^/]+\.json$/.test(file)) ?? "";
  const text = await NodeFs.readFile(NodePath.join(root, ".state", record), "utf8");

  return Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ process: Schema.Struct({ pid: Schema.Number }) }),
    ),
  )(text).process.pid;
}

/** Whether nothing listens on a loopback port any more. */
const closed = (port: string) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => false,
    () => true,
  );

const edits = ({ method, path }: Sent) => method === "POST" && path.endsWith("/edits");
const starts = ({ method, path }: Sent) =>
  method === "PUT" && path.endsWith("/runtime");
const runs = ({ method, path }: Sent) =>
  method === "POST" && path.endsWith("/runtime/runs");
const creates = ({ method, path }: Sent) => method === "POST" && path === "/notebooks";

/** Opens `text` and follows it until it is ready. */
async function opened(text: string, python: ReturnType<typeof watched>) {
  const s = await open({ "doc.mori": text }, python.options);
  const notebook = await s.notebook("doc.mori");
  const stream = follow(notebook.client);

  await until(() => stream.state.ready);

  return { s, notebook, stream };
}

live("a write into a Python child", () => {
  it("leaves the child writable when a restart gave up on its answer", async () => {
    const python = watched();
    const { s, notebook, stream } = await opened(
      document({ value: "%%python\nvalue = 1" }),
      python,
    );

    try {
      await notebook.start();
      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      // The child that runs the cells is the last whose runtime the engine started.
      const child = python.sent.findLast(starts)?.path.split("/")[2] ?? "";
      const held = latch();

      python.inject({
        kind: "answer",
        matches: (sent) => edits(sent) && sent.path.includes(child),
        until: held.until,
      });
      const { cells } = await notebook.replace("value", "%%python\nvalue = 2");
      const run = data(
        await notebook.client.run({
          cells: [{ id: "value", etag: cells["value"]?.etag ?? "" }],
        }),
      );

      await until(() => python.sent.findLast(edits)?.path.includes(child) === true);
      const before = stream.state.runtime?.id;

      data(await notebook.client.restart());
      await notebook.finish(run.id);
      setTimeout(held.open, 500);
      await until(
        () =>
          stream.state.runtime?.id !== before &&
          stream.state.runtime?.state.status === "ready",
        30_000,
      );
      await notebook.replace("value", "%%python\nvalue = 3\nvalue");

      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(python.ports()).toHaveLength(1);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);
});

live("a Python process", () => {
  it("is replaced for a child it created while it was being retired", async () => {
    const python = watched("10 seconds");
    const s = await open(
      {
        "a.mori": document({ a: "%%python\na = 1" }),
        "b.mori": document({ b: "%%python\nb = 1" }),
      },
      python.options,
    );

    try {
      const a = await s.notebook("a.mori");
      await a.start();
      expect((await a.run("a")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const [first] = python.ports();
      const answered = latch();
      const b = await s.notebook("b.mori");
      const stream = follow(b.client);

      python.inject({ kind: "answer", matches: creates, until: answered.until });
      const starting = b.start();
      await until(() => python.sent.findLast(creates)?.status === 201);

      python.inject({ kind: "lose", matches: runs });
      await a.replace("a", "%%python\na = 2");
      await a.run("a");
      const began = performance.now();

      answered.open();
      await starting;
      // The document's first attempt may end with the process it was opening on, but not
      // by waiting out the bound on a process that is gone.
      expect(performance.now() - began).toBeLessThan(8000);

      if (stream.state.runtime?.state.status !== "ready") {
        await b.start();
      }
      expect((await b.run("b")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(python.ports()).not.toEqual([first]);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("says what a start waited for when its probe gets no news", async () => {
    const python = watched("3 seconds");
    const send = python.options.python.fetch ?? fetch;
    // marimo's prompts never arrive, so the cell that asks for a line never ends.
    const silent: typeof fetch = async (input, init) => {
      const response = await send(input, init);

      return response.body === null ||
        !(response.headers.get("content-type") ?? "").includes("event-stream")
        ? response
        : new Response(
            response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
              new TransformStream<string, Uint8Array>({
                transform: (text, controller) => {
                  if (!text.includes("event: input\n")) {
                    controller.enqueue(new TextEncoder().encode(text));
                  }
                },
              }),
            ),
            { status: response.status, headers: response.headers },
          );
    };
    const s = await open(
      { "doc.mori": document({ value: "%%python\nvalue = 1" }) },
      {
        ...python.options,
        python: { ...python.options.python, fetch: silent },
      },
    );

    try {
      const notebook = await s.notebook("doc.mori");
      const stream = follow(notebook.client);

      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ended", 30_000);
      expect(stream.state.runtime?.state).toMatchObject({
        outcome: {
          kind: "failed",
          message: expect.stringContaining("marimo did not finish a test cell in 6s"),
        },
      });
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("ends with a stop that interrupts its readiness probe", async () => {
    const python = watched();
    const never = new Promise<void>(() => {});

    python.inject({ kind: "answer", matches: runs, until: never });
    const { s, notebook, stream } = await opened(
      document({ value: "%%python\nvalue = 1" }),
      python,
    );

    try {
      const starting = notebook.client.start();

      await until(() => python.sent.some(runs), 60_000);
      const [probed] = python.ports();
      // The analysis waits for the same process, so the document goes with the stop.
      data(await notebook.client.delete());
      await starting;
      await until(() => closed(probed ?? ""), 20_000);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("keeps no notebook of a document that left while its cell ran", async () => {
    const python = watched();
    const { s, notebook, stream } = await opened(
      document({
        slow: "%%python\nimport time\ntime.sleep(60)\nslow = 1",
      }),
      python,
    );

    try {
      await notebook.start();
      data(
        await notebook.client.run({
          cells: [{ id: "slow", etag: stream.state.cells.get("slow")?.etag ?? "" }],
        }),
      );
      await until(
        () => latest(stream.state, "slow").execution?.state.status === "running",
      );
      const child = python.sent.findLast(starts)?.path.split("/")[2] ?? "";

      await Effect.runPromise(s.host.removeNotebook(notebook.id));

      const deletion = python.sent.findLast(
        ({ method, path }) => method === "DELETE" && path === `/notebooks/${child}`,
      );
      expect(deletion?.status).toBe(204);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("has exited with what its cells started before the next runtime runs one", async () => {
    const python = watched();
    const { s, notebook, stream } = await opened(document({ value: "x = 1" }), python);

    try {
      const beats = NodePath.join(s.root, "beats.txt");
      const count = () =>
        NodeFs.readFile(beats, "utf8").then(
          (text) => text.length,
          () => 0,
        );
      // A program the cell starts ignores the signal that asks the process to end.
      const program = [
        "import signal, time",
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)",
        "while True:",
        `    open(${JSON.stringify(beats)}, "a").write("x")`,
        "    time.sleep(0.05)",
      ].join("\n");

      await notebook.start();
      await notebook.replace(
        "value",
        `%%python\nimport subprocess, sys\nvalue = subprocess.Popen([sys.executable, "-c", ${JSON.stringify(program)}]).wait()`,
      );
      const beating = latch();

      // The answer to the run is lost once its cell works, which retires the process.
      python.inject({ kind: "lose", matches: runs, until: beating.until });
      const running = notebook.run("value");

      await until(async () => (await count()) > 0);
      beating.open();
      expect((await running).state).toMatchObject({ outcome: { kind: "failed" } });
      await until(() => stream.state.runtime?.state.status === "ended", 30_000);
      await notebook.replace("value", "%%python\nvalue = 2");
      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ready", 60_000);
      const before = await count();

      expect((await notebook.run("value")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await NodeTimers.setTimeout(500);
      expect(await count()).toBe(before);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("takes the cell it was running along when it crashes, and the next document opens on a fresh one", async () => {
    const python = watched();
    const { s, notebook, stream } = await opened(document({ value: "x = 1" }), python);

    try {
      const beats = NodePath.join(s.root, "beats.txt");
      const count = () =>
        NodeFs.readFile(beats, "utf8").then(
          (text) => text.length,
          () => 0,
        );

      await notebook.start();
      const { cells } = await notebook.replace(
        "value",
        `%%python\nimport time\nwhile True:\n    open(${JSON.stringify(beats)}, "a").write("x")\n    time.sleep(0.05)\nvalue = 1`,
      );
      data(
        await notebook.client.run({
          cells: [{ id: "value", etag: cells["value"]?.etag ?? "" }],
        }),
      );
      await until(async () => (await count()) > 0);
      process.kill(await pidOf(s.root), "SIGKILL");
      await until(() => stream.state.runtime?.state.status === "ended", 30_000);
      await notebook.replace("value", "%%python\nvalue = 2");
      await notebook.start();
      await until(() => stream.state.runtime?.state.status === "ready", 60_000);
      const before = await count();

      await NodeTimers.setTimeout(500);
      expect(await count()).toBe(before);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("keeps no notebook of a document that left while its kernel started", async () => {
    const python = watched();
    const { s, notebook, stream } = await opened(
      document({ value: "%%python\nvalue = 1" }),
      python,
    );

    try {
      const removed = Promise.withResolvers<void>();
      const { promise: launched, resolve: launch } = Promise.withResolvers<void>();

      // The probe's runtime is the first the engine starts, the document's the second.
      python.inject({ kind: "answer", matches: starts, answered: launch });
      const starting = notebook.client.start();

      await launched;
      python.inject({
        kind: "answer",
        matches: starts,
        answered: () => {
          Effect.runPromise(s.host.removeNotebook(notebook.id)).then(
            removed.resolve,
            removed.reject,
          );
        },
      });
      await removed.promise;
      const child = python.sent.findLast(starts)?.path.split("/")[2] ?? "";

      await starting;

      const deletions = python.sent.filter(
        ({ method, path }) => method === "DELETE" && path === `/notebooks/${child}`,
      );
      expect(deletions.at(-1)?.status).toBe(204);
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("is replaced before a document needs one when it exits unused", async () => {
    const python = watched();
    const s = await open(
      {
        "a.mori": document({ a: "%%python\na = 1" }),
        "b.mori": document({ b: "%%python\nb = 1" }),
      },
      python.options,
    );

    try {
      const a = await s.notebook("a.mori");

      await a.start();
      expect((await a.run("a")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await Effect.runPromise(s.host.removeNotebook(a.id));

      const [first = ""] = python.ports();

      process.kill(await pidOf(s.root), "SIGKILL");
      await until(() => closed(first), 20_000);

      const b = await s.notebook("b.mori");
      const stream = follow(b.client);

      // The page of the document needs its analysis, which nothing asks for again.
      await until(() => stream.state.analysis !== null, 20_000);
      await b.start();
      expect((await b.run("b")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      stream.close();
    } finally {
      await s.close();
    }
  }, 120_000);

  it("starts though another program took the port it was given", async () => {
    const other = await occupied();
    const python = watched();
    const { s, stream } = await opened(
      document({ value: "%%python\nvalue = 1" }),
      python,
    );

    try {
      // The analysis of the document is the first to need the process.
      await until(() => stream.state.analysis !== null, 30_000);
      expect(taken.port).toBe(0);
      stream.close();
    } finally {
      await s.close();
      other.close();
    }
  }, 120_000);

  it("starts though the program that took its port never answers", async () => {
    const folder = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-port-"));
    const asked = NodePath.join(folder, "asked");
    const heard = latch();
    const other = await occupied(() => {
      void NodeFs.writeFile(asked, "").then(heard.open);
    });

    // marimo publishes its address before it listens there. Python loads this file first,
    // which keeps marimo between the two until the engine asked the other program.
    await NodeFs.writeFile(
      NodePath.join(folder, "sitecustomize.py"),
      [
        "import asyncio, os",
        "listen = asyncio.BaseEventLoop.create_server",
        "async def late(*args, **kwargs):",
        `    while not os.path.exists(${JSON.stringify(asked)}):`,
        "        await asyncio.sleep(0.01)",
        "    return await listen(*args, **kwargs)",
        "asyncio.BaseEventLoop.create_server = late",
      ].join("\n"),
    );
    vi.stubEnv("PYTHONPATH", folder);
    const python = watched();
    const { s, stream } = await opened(
      document({ value: "%%python\nvalue = 1" }),
      python,
    );

    try {
      await heard.until;
      await until(() => stream.state.analysis !== null, 30_000);
      stream.close();
    } finally {
      vi.unstubAllEnvs();
      await s.close();
      other.close();
      await NodeFs.rm(folder, { recursive: true, force: true });
    }
  }, 120_000);
});
