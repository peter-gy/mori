/**
 * Hosts that start, stop and come back between two calls of an agent, served in process.
 */
import { expect, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Effect, Layer } from "effect";
import { vi } from "vite-plus/test";
import * as Hosts from "../src/Hosts.ts";

/** A host with the notebooks `n1` and `n2`, reached at `port` with `token`. */
const serve = Effect.fnUntraced(function* (port: number, token = "t") {
  const { backend } = MockBackend.make();
  const projectId = Protocol.Schemas.ProjectId.make("p1");
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(
        {
          id: projectId,
          name: "Scratch",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend },
      );
      for (const id of ["n1", "n2"]) {
        yield* host.registerNotebook({
          projectId,
          id: Protocol.Schemas.NotebookId.make(id),
          name: id,
          cells: [],
          backend,
        });
      }
    }),
  );
  const app = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token }),
    ),
    (served) => Effect.promise(() => served.dispose()),
  );
  const url = `http://127.0.0.1:${port}${Protocol.basePath}`;
  /** The notebook streams open now. */
  const open = new Set<string>();
  const found: Hosts.Found = {
    name: "mori-js",
    url,
    process: `${port} ${token}`,
    fetch: globalThis.fetch,
    sharesDisk: true,
    connect: (attachment) =>
      Session.connect({
        url,
        token,
        attachment,
        fetch: (input, init) => {
          const request = new Request(input, init);
          request.headers.set("host", `127.0.0.1:${port}`);
          const path = new URL(request.url).pathname;
          if (path.includes("/notebooks/") && path.endsWith("/events")) {
            open.add(path);
            init?.signal?.addEventListener("abort", () => open.delete(path));
          }
          return app.handler(request, { remoteAddress: "127.0.0.1", localPort: port });
        },
      }),
  };
  return { found, open };
});

/** Waits until `count` notebook streams of a host are open. */
const streaming = ({ open }: { readonly open: ReadonlySet<string> }, count: number) =>
  Effect.promise(() => vi.waitFor(() => expect(open.size).toBe(count)));

/** The service over a list of hosts that a test changes. */
const looking = Effect.fnUntraced(function* (options: Partial<Hosts.Options> = {}) {
  let running: ReadonlyArray<Hosts.Found> = [];
  const hosts = yield* Hosts.make(
    { name: "agent", timeout: 1000, ...options },
    Effect.sync(() => running),
  );
  const look = (...found: ReadonlyArray<{ readonly found: Hosts.Found }>) => {
    running = found.map((host) => host.found);
    return Effect.map(hosts.hosts, (seen) =>
      seen.hosts.map(({ id, url }) => [id, new URL(url).port]),
    );
  };
  return { hosts, look };
});

it.live("keeps a host's id while another of its name comes and goes", () =>
  Effect.gen(function* () {
    const [low, high] = [yield* serve(4000), yield* serve(5000)];
    const { hosts, look } = yield* looking();
    expect(yield* look(high)).toEqual([["mori-js", "5000"]]);
    // The new one comes first in every order a look could use.
    expect(yield* look(low, high)).toEqual([
      ["mori-js-4000", "4000"],
      ["mori-js", "5000"],
    ]);
    expect(yield* look(low)).toEqual([["mori-js-4000", "4000"]]);

    // The agent still means the host that is gone.
    const failure = yield* Effect.flip(hosts.host("mori-js"));
    expect(failure.problem.title).toBe("Unknown host");
    expect(failure.problem.detail).toContain("mori-js-4000");
  }).pipe(Effect.scoped),
);

it.live("asks which host a name shared by several means", () =>
  Effect.gen(function* () {
    const [low, high] = [yield* serve(4000), yield* serve(5000)];
    const { hosts, look } = yield* looking();
    yield* look(low, high);
    const failure = yield* Effect.flip(hosts.host("mori-js"));
    expect(failure.problem.title).toBe("Which host?");
    expect((yield* hosts.host("mori-js-5000")).url).toContain(":5000");

    // Another process may have named a lone host by its port.
    yield* look(low);
    expect((yield* hosts.host("mori-js-4000")).url).toContain(":4000");
  }).pipe(Effect.scoped),
);

it.live("opens a notebook of a host that came back at once with another token", () =>
  Effect.gen(function* () {
    const { hosts, look } = yield* looking();
    const old = yield* serve(4000, "old");
    yield* look(old);
    yield* Effect.scoped(hosts.open({ host: "mori-js", notebook: "n1" }));
    yield* look(yield* serve(4000, "new"));
    const { host } = yield* hosts.open({ host: "mori-js", notebook: "n1" });
    expect(host.process).toBe("4000 new");
    yield* streaming(old, 0);
  }).pipe(Effect.scoped),
);

it.live("closes the streams of a host that is gone", () =>
  Effect.gen(function* () {
    const { hosts, look } = yield* looking();
    const host = yield* serve(4000);
    yield* look(host);
    yield* Effect.scoped(hosts.open({ host: "mori-js", notebook: "n1" }));
    yield* streaming(host, 1);
    yield* look();
    yield* streaming(host, 0);
  }).pipe(Effect.scoped),
);

it.live("leaves a page's stream open while a call uses it", () =>
  Effect.gen(function* () {
    const { hosts, look } = yield* looking({ follow: false });
    const host = yield* serve(4000);
    yield* look(host);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const [first, second] = yield* Effect.all(
          [
            hosts.open({ host: "mori-js", notebook: "n1" }),
            hosts.open({ host: "mori-js", notebook: "n2" }),
          ],
          { concurrency: "unbounded" },
        );
        expect([first, second].map(({ session }) => session.state.status)).toEqual([
          "connected",
          "connected",
        ]);
      }),
    );
    // Both calls are over, so only the notebook opened last keeps its stream.
    yield* streaming(host, 1);
  }).pipe(Effect.scoped),
);
