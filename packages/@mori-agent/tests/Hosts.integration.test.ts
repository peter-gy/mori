/**
 * The catalog reads of an agent that reads snapshots, as a page's agent does: looks
 * that overlap share one read per host, and every catalog stream closes once its
 * read ends, whether the look that started it waited for it or not.
 */
import * as NodeHttp from "node:http";
import { afterEach, expect, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Deferred, Effect, Fiber, Layer, Ref } from "effect";
import * as Failure from "../src/Failure.ts";
import * as Hosts from "../src/Hosts.ts";

const token = "hosts";
const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

/** Serves a host with one project and one notebook. */
async function serve() {
  const backend = MockBackend.make().backend;
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* Host.Service;
      yield* host.addProject(
        {
          id: Protocol.Schemas.ProjectId.make("p1"),
          name: "Scratch",
          root: null,
          status: "indexed",
          message: null,
          operations: [],
        },
        { backend },
      );
    }),
  );
  const app = Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token });
  const server = NodeHttp.createServer(Http.nodeListener(app));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await app.dispose();
  });
  return `http://127.0.0.1:${address.port}${Protocol.basePath}`;
}

/**
 * The hosts service of an agent that reads catalog snapshots, with the catalog streams
 * it opens: `opened` settles once one is open, and `idle` once every one has closed.
 */
const reading = (url: string) =>
  Effect.gen(function* () {
    const opened = yield* Deferred.make<void>();
    const idle = yield* Deferred.make<void>();
    let open = 0;
    let streams = 0;
    const counting: typeof globalThis.fetch = (input, init) => {
      if (new Headers(init?.headers).get("accept") === "text/event-stream") {
        open += 1;
        streams += 1;
        Deferred.doneUnsafe(opened, Effect.void);
        init?.signal?.addEventListener("abort", () => {
          open -= 1;
          if (open === 0) {
            Deferred.doneUnsafe(idle, Effect.void);
          }
        });
      }
      return globalThis.fetch(input, init);
    };
    const hosts = yield* Hosts.make(
      { name: "reader", follow: false },
      Effect.succeed([
        {
          id: "direct",
          name: "direct",
          url,
          process: "direct",
          fetch: globalThis.fetch,
          sharesDisk: true,
          connect: (attachment: Session.Attachment) =>
            Session.connect({ url, token, attachment, fetch: counting }),
        },
      ]),
    );
    return { hosts, opened, idle, streams: () => streams };
  });

it.live("reports a healthy host to every look that overlaps another", () =>
  Effect.gen(function* () {
    const url = yield* Effect.promise(serve);
    const { hosts, idle, streams } = yield* reading(url);

    const looks = yield* Effect.all([hosts.hosts, hosts.hosts, hosts.hosts], {
      concurrency: "unbounded",
    });

    for (const look of looks) {
      expect(look.unreachable).toEqual([]);
      expect(look.hosts.map((host) => host.id)).toEqual(["direct"]);
    }
    expect(streams()).toBe(1);
    yield* Deferred.await(idle);
  }).pipe(Effect.scoped),
);

it.live("closes the catalog stream of a look that was interrupted", () =>
  Effect.gen(function* () {
    const url = yield* Effect.promise(serve);
    const { hosts, opened, idle } = yield* reading(url);

    const look = yield* Effect.forkChild(hosts.hosts);
    yield* Deferred.await(opened);
    yield* Fiber.interrupt(look);

    yield* Deferred.await(idle);
  }).pipe(Effect.scoped),
);

it.live("keeps connected hosts through a look that failed, and says that it did", () =>
  Effect.gen(function* () {
    const url = yield* Effect.promise(serve);
    const failure = Failure.local(
      "Could not look for hosts",
      "The scan broke",
      "Retry",
    );
    const broken = yield* Ref.make(false);
    const hosts = yield* Hosts.make(
      { name: "agent" },
      Effect.gen(function* () {
        if (yield* Ref.get(broken)) {
          return yield* Effect.fail(failure);
        }
        return [
          {
            id: "direct",
            name: "direct",
            url,
            process: "direct",
            fetch: globalThis.fetch,
            sharesDisk: true,
            connect: (attachment: Session.Attachment) =>
              Session.connect({ url, token, attachment }),
          },
        ];
      }),
    );
    const [connected] = (yield* hosts.hosts).hosts;

    yield* Ref.set(broken, true);
    const look = yield* hosts.hosts;
    expect(look.failure).toEqual(failure);
    expect(look.hosts).toHaveLength(1);
    expect(look.hosts[0]?.catalog).toBe(connected?.catalog);
    expect(connected?.catalog.state.phase).toBe("live");

    // A host that look could not list may still run.
    expect(yield* Effect.flip(hosts.host("other"))).toEqual(failure);
  }).pipe(Effect.scoped),
);
