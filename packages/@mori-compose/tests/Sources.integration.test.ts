/**
 * Source catalogs a composite resolves links against: a catalog whose stream ended
 * gives way to a new one on the next resolve, and a link whose resolution failed
 * settles with the failure.
 */
import * as NodeHttp from "node:http";
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { implementation as js } from "@mori/js/host";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import { Sources } from "../src/Sources.ts";
import { document, open } from "./host.ts";

const notebookFile = cellFile("//");

it("reconnects to a source catalog after its stream gave up on refusals", async () => {
  const source = await serve(js, {
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  let requests = 0;
  let refusing = true;
  const root = source.project?.root ?? source.root;
  const sources = new Sources(root, [], {
    name: "source",
    url: source.url,
    token: source.token,
    root,
    waits: { current: [] },
    fetch: async (url, init) => {
      requests += 1;
      return refusing ? new Response(null, { status: 503 }) : fetch(url, init);
    },
  });
  try {
    const path = Path.join(root, "rates.js");
    const refused = await sources
      .resolve(path, () => {}, new AbortController().signal)
      .catch((error: unknown) => ({ status: "failed", error }));
    expect(refused.status).not.toBe("resolved");
    // The stream retries three refusals and gives up on the fourth.
    expect(requests).toBe(4);

    refusing = false;
    const recovered = await sources.resolve(
      path,
      () => {},
      new AbortController().signal,
    );

    expect(recovered.status).toBe("resolved");
    expect(requests).toBeGreaterThan(4);
    if (recovered.status === "resolved") {
      recovered.binding.close();
    }
  } finally {
    sources.close();
    await source.close();
  }
});

it("follows a source notebook with a new session once the shared one gave up, and keeps sharing it", async () => {
  const source = await serve(js, {
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  let refusing = false;
  // Aborting a notebook stream's response drops the connection, as a network fault does.
  const streams: Array<AbortController> = [];
  const root = source.project?.root ?? source.root;
  const sources = new Sources(root, [], {
    name: "source",
    url: source.url,
    token: source.token,
    root,
    waits: { current: [] },
    fetch: async (url, init) => {
      if (!/\/notebooks\/[^/]+\/events/.test(String(url))) {
        return fetch(url, init);
      }
      if (refusing) {
        return new Response(null, { status: 503 });
      }
      const dropped = new AbortController();
      streams.push(dropped);
      const signals = [dropped.signal, ...(init?.signal ? [init.signal] : [])];
      return fetch(url, { ...init, signal: AbortSignal.any(signals) });
    },
  });
  const resolve = async () => {
    const resolution = await sources.resolve(
      Path.join(root, "rates.js"),
      () => {},
      new AbortController().signal,
    );
    if (resolution.status !== "resolved") {
      throw new Error("The source did not resolve: " + resolution.message);
    }
    return resolution.binding;
  };
  try {
    const first = await resolve();
    // The notebook stream gives up once the source refuses four reconnects.
    refusing = true;
    for (const stream of streams) {
      stream.abort();
    }
    await first.session.waitFor(() => false, 10_000).catch(() => {});
    expect(first.session.state.status).toBe("closed");
    refusing = false;

    const second = await resolve();

    expect(second.session).not.toBe(first.session);
    expect(second.session.state.status).not.toBe("closed");

    // The old binding closing last of its session leaves the new session shared.
    first.close();
    const third = await resolve();

    expect(third.session).toBe(second.session);
    third.close();
    second.close();
  } finally {
    sources.close();
    await source.close();
  }
}, 30_000);

it("settles a link disconnected when its source catalog refuses the stream", async () => {
  // A source that refuses every request for good, so the catalog stream fails at once.
  const refusing = NodeHttp.createServer((_, response) => {
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => {
    refusing.listen(0, "127.0.0.1", resolve);
  });
  const address = refusing.address();
  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  const path = "/nowhere/rates.js";
  const compose = await open(
    { "link.mori": document({ link: "%%link " + path + "\nrate = growth" }) },
    {
      grants: [
        {
          name: "source",
          engine: "js",
          url: `http://127.0.0.1:${address.port}/api`,
          token: "js",
          paths: [path],
          operations: ["mori.value.read"],
        },
      ],
    },
  );
  try {
    const nb = await compose.notebook("link.mori");
    const session = new Session.NotebookSession(
      Session.connect({ url: compose.client.url, token: "compose" }).notebook(nb.id),
    );
    try {
      await session.ready;
      await nb.start();
      expect((await nb.run("link")).state).toMatchObject({
        outcome: { kind: "failed" },
      });

      const state = await session
        .waitFor((s) => s.links?.links.link?.status === "disconnected", 2000)
        .catch(() => session.state);
      expect(state.links?.links.link).toMatchObject({
        status: "disconnected",
        message: expect.stringContaining("404"),
      });
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
    refusing.closeAllConnections();
    await new Promise((resolve) => {
      refusing.close(resolve);
    });
  }
});
