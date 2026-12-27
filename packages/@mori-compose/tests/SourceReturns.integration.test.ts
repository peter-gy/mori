/**
 * Links whose source notebook goes away and comes back at the same path, under a new id:
 * its host restarted, or someone deleted it and created it again. The link follows the
 * notebook that now holds the path, and a source that stalls holds up no other link.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Client } from "@marimo-team/client";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import { attach, cellFile, data } from "@mori/core/testing/Served";
import { implementation as js } from "@mori/js/host";
import { Effect, Exit, Layer, Scope } from "effect";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { document, open, until } from "./host.ts";
import type { Opened } from "./host.ts";

const follow = async (compose: Opened, notebook: string) => {
  const session = new Session.NotebookSession(
    Session.connect({ url: compose.client.url, token: "compose" }).notebook(notebook),
  );
  onTestFinished(() => session.close());
  await session.ready;

  return session;
};

const shows = (state: Session.NotebookState, name: string, preview: string) =>
  [...state.variables.values()].some(
    (variable) => variable.name === name && variable.preview === preview,
  );

/** A JavaScript host over `root` at one address, which `restart` replaces in place. */
async function restartable(root: string) {
  const start = async () => {
    const scope = Scope.makeUnsafe();
    const host = await Effect.runPromise(
      Host.build(js.host({ root })).pipe(Scope.provide(scope)),
    );
    const app = Http.toWebHandler(Layer.succeed(Host.Service, host), { token: "js" });

    return {
      host,
      listener: Http.nodeListener(app),
      stop: async () => {
        await app.dispose();
        await Effect.runPromise(Scope.close(scope, Exit.void));
      },
    };
  };
  let running = await start();
  const server = NodeHttp.createServer((request, response) => {
    running.listener(request, response);
  });
  const stop = async () => {
    server.closeAllConnections();
    await running.stop();
  };
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  onTestFinished(async () => {
    await stop();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  const url = `http://127.0.0.1:${address.port}${Protocol.basePath}`;

  return {
    url,
    restart: async () => {
      await stop();
      running = await start();
    },
    /** The notebook at `path` on the host as it runs now. */
    notebook: async (path: string) => {
      const client = new Client(url, { token: "js" });
      for await (const event of client.events()) {
        if (event.event === "notebook" && event.data.notebook.path === path) {
          return attach(client, running.host, event.data.notebook.id);
        }
        if (event.event === "ready") {
          break;
        }
      }
      throw new Error("No notebook at " + path);
    },
  };
}

it("follows a source notebook again after its host restarted", async () => {
  const root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-restart-")),
  );
  onTestFinished(() => NodeFs.rm(root, { recursive: true, force: true }));
  const path = NodePath.join(root, "rates.js");
  await NodeFs.writeFile(path, cellFile("//")({ growth: "const growth = 2;" }));
  const source = await restartable(root);
  const first = await source.notebook("rates.js");
  await first.start();
  await first.run("growth");
  const compose = await open(
    {
      "linked.mori": document({
        link: `%%link js:${path}\nrate = growth`,
        total: "%%js\nconst total = rate * 2;",
      }),
    },
    {
      grants: [
        {
          name: "source",
          engine: "js",
          url: source.url,
          token: "js",
          paths: [path],
          operations: ["mori.value.read"],
        },
      ],
    },
  );
  onTestFinished(() => compose.close());
  const linked = await compose.notebook("linked.mori");
  const session = await follow(compose, linked.id);
  await linked.start();
  await linked.run("link");
  await session.waitFor((state) => shows(state, "total", "4"));

  await source.restart();
  const second = await source.notebook("rates.js");
  expect(second.id).not.toBe(first.id);
  await second.start();
  await second.run("growth");

  // The restarted host computed the value anew, so the link holds that revision.
  await session.waitFor(
    (state) =>
      state.links?.links.link?.notebook?.id === second.id &&
      state.links.links.link.names.rate?.state === "held",
    15_000,
  );
});

it("fills a link whose source host restarted while the link read it", async () => {
  const root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-restart-")),
  );
  onTestFinished(() => NodeFs.rm(root, { recursive: true, force: true }));
  const path = NodePath.join(root, "rates.js");
  await NodeFs.writeFile(path, cellFile("//")({ growth: "const growth = 2;" }));
  const source = await restartable(root);
  const first = await source.notebook("rates.js");
  await first.start();
  await first.run("growth");
  const compose = await open(
    {
      "linked.mori": document({
        link: `%%link js:${path}\nrate = growth`,
        total: "%%js\nconst total = rate * 2;",
      }),
    },
    {
      grants: [
        {
          name: "source",
          engine: "js",
          url: source.url,
          token: "js",
          paths: [path],
          operations: ["mori.value.read"],
        },
      ],
    },
  );
  onTestFinished(() => compose.close());
  const send = globalThis.fetch.bind(globalThis);
  let restarted = false;
  const requests = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      if (!restarted && new Request(input, init).url.includes("/value")) {
        restarted = true;
        await source.restart();
      }
      return send(input, init);
    });
  onTestFinished(() => requests.mockRestore());
  const linked = await compose.notebook("linked.mori");
  const session = await follow(compose, linked.id);
  await linked.start();
  expect((await linked.run("link")).state).toMatchObject({
    outcome: { kind: "failed" },
  });

  const second = await source.notebook("rates.js");
  await second.start();
  await second.run("growth");

  await session.waitFor((state) => shows(state, "total", "4"), 15_000);
});

it("follows a notebook deleted and created again at its path", async () => {
  const compose = await open({
    "rates.mori": document({ base: "%%js\nconst rate = 3;" }),
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      total: "%%js\nconst total = rate * 2;",
    }),
  });
  onTestFinished(() => compose.close());
  const rates = await compose.notebook("rates.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await follow(compose, reader.id);
  await rates.start();
  await rates.run("base");
  await reader.start();
  await reader.run("link");
  await session.waitFor((state) => shows(state, "total", "6"));

  data(await rates.client.stop());
  await until(async () => (await rates.client.delete()).ok);
  await session.waitFor(
    (state) => state.links?.links.link?.names.rate?.state === "disconnected",
  );
  const created = data(
    await compose.client.createNotebook({ project_id: "compose", path: "rates.mori" }),
  );
  const again = await attach(compose.client, compose.host, created.id);
  // The link follows the path to the new notebook, which binds nothing yet.
  await session.waitFor((state) => state.links?.links.link?.notebook?.id === again.id);
  expect(shows(session.state, "total", "6")).toBe(true);
  await again.add("base", "%%js\nconst rate = 3;");
  await again.start();
  await again.run("base");

  await session.waitFor(
    (state) =>
      state.links?.links.link?.notebook?.id === again.id &&
      state.links.links.link.names.rate?.state === "held",
    15_000,
  );
});

it("reads a source that was created after its link first ran", async () => {
  const compose = await open({
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      total: "%%js\nconst total = rate * 2;",
    }),
  });
  onTestFinished(() => compose.close());
  const reader = await compose.notebook("reader.mori");
  const session = await follow(compose, reader.id);
  await reader.start();
  await session.settled((await reader.run("link")).id);
  expect(session.state.links?.links.link?.status).toBe("unresolved");

  const created = data(
    await compose.client.createNotebook({ project_id: "compose", path: "rates.mori" }),
  );
  const rates = await attach(compose.client, compose.host, created.id);
  await rates.add("base", "%%js\nconst rate = 3;");
  await rates.start();
  await rates.run("base");

  await session.waitFor((state) => shows(state, "total", "6"), 15_000);
});

it("follows its other sources while one of them stalls", async () => {
  const compose = await open({
    "slow.mori": document({ a: "%%js\nconst a = 1;" }),
    "rates.mori": document({ b: "%%js\nconst b = 1;" }),
    "reader.mori": document({
      first: "%%link ./slow.mori\na = a",
      second: "%%link ./rates.mori\nb = b",
    }),
  });
  onTestFinished(() => compose.close());
  const slow = await compose.notebook("slow.mori");
  const rates = await compose.notebook("rates.mori");
  const reader = await compose.notebook("reader.mori");
  const session = await follow(compose, reader.id);
  await slow.start();
  await slow.run("a");
  await rates.start();
  await rates.run("b");
  await reader.start();
  await reader.run("first", "second");
  await session.waitFor((state) => shows(state, "a", "1") && shows(state, "b", "1"));

  // The slow source accepts the read of its next value and never answers it.
  const stalled = await Effect.runPromise(compose.host.notebook(slow.id));
  const reads = vi.spyOn(stalled, "readValue").mockReturnValue(Effect.never);
  onTestFinished(() => reads.mockRestore());
  await slow.replace("a", "%%js\nconst a = 2;");
  await slow.run("a");
  await until(() => reads.mock.calls.length > 0);
  await rates.replace("b", "%%js\nconst b = 2;");
  await rates.run("b");

  await session.waitFor((state) => shows(state, "b", "2"));
  expect(shows(session.state, "a", "1")).toBe(true);
});
