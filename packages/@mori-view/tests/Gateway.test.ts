import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as Clients from "../src/Clients.ts";
import * as Gateway from "../src/Gateway.ts";

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
}

/** A gateway that issues the session `s1` for the launch key `launch`. */
const gateway = () => {
  const sent: Array<Sent> = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : "href" in input ? input.href : input.url,
    );
    const authorization = new Headers(init?.headers).get("authorization");
    sent.push({ method: init?.method ?? "GET", path: url.pathname, authorization });

    if (url.pathname === "/api/session" && init?.method === "POST") {
      return authorization === "Bearer launch"
        ? Response.json({ token: "s1" })
        : Response.json({ code: "session-required" }, { status: 401 });
    }

    return authorization === "Bearer s1"
      ? Response.json(url.pathname === "/api/hosts" ? [] : { canRegisterHosts: true })
      : Response.json({ code: "session-required" }, { status: 401 });
  };

  return { sent, fetch };
};

/** A `sessionStorage` stand-in that outlives the gateway values made with it. */
const storage = () => {
  const items = new Map<string, string>();

  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  };
};

const origin = "http://127.0.0.1:2780";

describe("Gateway.authenticate", () => {
  it.effect("sends the session token in a header on every later request", () => {
    const { sent, fetch } = gateway();

    return Effect.gen(function* () {
      yield* Gateway.authenticate("launch");
      const service = yield* Gateway.Service;
      yield* service.request("/api/hosts");
      // The stand-in answers no protocol body, so the run fails after it is sent.
      yield* Effect.promise(() =>
        Clients.of(service, "sql")
          .notebook("n1")
          .run({ cells: [{ id: "growth" }] })
          .catch(() => undefined),
      );

      assert.deepStrictEqual(
        sent.map(({ method, path, authorization }) => [method, path, authorization]),
        [
          ["POST", "/api/session", "Bearer launch"],
          ["GET", "/api/session", "Bearer s1"],
          ["GET", "/api/hosts", "Bearer s1"],
          ["POST", "/api/hosts/sql/marimo/notebooks/n1/runtime/runs", "Bearer s1"],
        ],
      );
    }).pipe(Effect.provide(Gateway.layer({ origin, identity: "tab", fetch })));
  });

  it.effect("keeps the tab's session across a reload", () => {
    const { sent, fetch } = gateway();
    const tab = storage();
    const load = () => Gateway.layer({ origin, identity: "tab", fetch, storage: tab });

    return Effect.gen(function* () {
      yield* Gateway.authenticate("launch").pipe(Effect.provide(load()));
      yield* Gateway.authenticate(null).pipe(Effect.provide(load()));

      assert.deepStrictEqual(sent.at(-1), {
        method: "GET",
        path: "/api/session",
        authorization: "Bearer s1",
      });
    });
  });

  it.effect("keeps the session in memory when storage is blocked", () => {
    const { fetch } = gateway();
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
    };

    return Effect.gen(function* () {
      yield* Gateway.authenticate("launch");
      const response = yield* (yield* Gateway.Service).request("/api/hosts");

      assert.strictEqual(response.status, 200);
    }).pipe(
      Effect.provide(
        Layer.succeed(
          Gateway.Service,
          Gateway.make({ origin, identity: "tab", fetch, storage: blocked }),
        ),
      ),
    );
  });

  it.effect("asks for the launch link without a session", () => {
    const { fetch } = gateway();

    return Effect.gen(function* () {
      const error = yield* Gateway.authenticate(null).pipe(Effect.flip);

      assert.strictEqual(error._tag, "@mori/view/SessionRequired");
    }).pipe(Effect.provide(Gateway.layer({ origin, identity: "tab", fetch })));
  });
});

const silent = () => new Promise<Response>(() => {});
const broken = () => Promise.reject(new TypeError("Failed to fetch"));
/** Checks the session with a gateway whose first answers are `lost`. */
const check = (lost: ReadonlyArray<() => Promise<Response>>) => {
  let asked = 0;
  const fetch: typeof globalThis.fetch = () => {
    const answer = lost[asked];
    asked += 1;
    return answer?.() ?? Promise.resolve(Response.json({ canRegisterHosts: true }));
  };
  return {
    asked: () => asked,
    result: Gateway.authenticate(null).pipe(
      Effect.provide(Gateway.layer({ origin, identity: "tab", fetch })),
    ),
  };
};

describe("Gateway.authenticate on a gateway that does not answer", () => {
  it.effect.each([
    { name: "one that broke off", lost: [broken], wait: "250 millis" },
    { name: "one that never ends", lost: [silent], wait: "10250 millis" },
  ] as const)("asks again after $name", ({ lost, wait }) =>
    Effect.gen(function* () {
      const { asked, result } = check(lost);
      const fiber = yield* Effect.forkChild(result);
      yield* TestClock.adjust(wait);

      assert.deepStrictEqual(yield* Fiber.join(fiber), { canRegisterHosts: true });
      assert.strictEqual(asked(), 2);
    }),
  );

  it.effect("says so after three tries", () =>
    Effect.gen(function* () {
      const { asked, result } = check([broken, broken, broken]);
      const fiber = yield* Effect.forkChild(Effect.flip(result));
      yield* TestClock.adjust("1 second");

      assert.strictEqual((yield* Fiber.join(fiber))._tag, "@mori/view/Unreachable");
      assert.strictEqual(asked(), 3);
    }),
  );
});

describe("Gateway.ResolveNotebook", () => {
  const address = { source: "v1.host.path.file" };
  const link = { host: "h1", notebook: "n1", source: address.source };

  /** A gateway that answers each notebook-link request with the next of `statuses`. */
  const answering = (
    statuses: ReadonlyArray<number>,
    code = "notebook-link-catalog-unavailable",
  ) => {
    let asked = 0;
    const fetch: typeof globalThis.fetch = async () => {
      const status = statuses[asked] ?? 200;
      asked += 1;
      return status === 200
        ? Response.json(link)
        : Response.json({ code, error: "Down" }, { status });
    };
    return { fetch, asked: () => asked };
  };

  const resolve = (fetch: typeof globalThis.fetch) =>
    Gateway.ResolveNotebook.make({ address }).effect.pipe(
      Effect.provide(Gateway.ResolveNotebook.layer),
      Effect.provide(Gateway.layer({ origin, identity: "tab", fetch })),
    );

  it.effect(
    "tries again while the gateway answers that the host's catalog is down",
    () =>
      Effect.gen(function* () {
        const gateway = answering([503, 502]);
        const fiber = yield* Effect.forkChild(resolve(gateway.fetch));
        yield* TestClock.adjust("2 seconds");

        assert.deepStrictEqual(yield* Fiber.join(fiber), link);
        assert.strictEqual(gateway.asked(), 3);
      }),
  );

  it.effect("gives up after three tries", () =>
    Effect.gen(function* () {
      const gateway = answering([503, 503, 503, 503]);
      const fiber = yield* Effect.forkChild(Effect.flip(resolve(gateway.fetch)));
      yield* TestClock.adjust("2 seconds");

      assert.strictEqual((yield* Fiber.join(fiber))._tag, "@mori/view/Unreachable");
      assert.strictEqual(gateway.asked(), 3);
    }),
  );

  it.effect("asks again when an answer never comes", () =>
    Effect.gen(function* () {
      const gateway = answering([]);
      let asked = 0;
      const fiber = yield* Effect.forkChild(
        resolve((input, init) => {
          asked += 1;
          return asked === 1 ? new Promise(() => {}) : gateway.fetch(input, init);
        }),
      );
      yield* TestClock.adjust("11 seconds");

      assert.deepStrictEqual(yield* Fiber.join(fiber), link);
      assert.strictEqual(asked, 2);
    }),
  );

  it.effect("says that the document's host stopped", () =>
    Effect.gen(function* () {
      const gateway = answering([404], "notebook-link-host-unavailable");
      const error = yield* Effect.flip(resolve(gateway.fetch));

      assert.strictEqual(error._tag, "@mori/view/HostAway");
      assert.strictEqual(gateway.asked(), 1);
    }),
  );

  it.effect("says that the gateway wants a new session", () =>
    Effect.gen(function* () {
      const gateway = answering([401], "session-required");
      const error = yield* Effect.flip(resolve(gateway.fetch));

      assert.strictEqual(error._tag, "@mori/view/SessionRequired");
      assert.strictEqual(gateway.asked(), 1);
    }),
  );

  it.effect("rejects a missing notebook at once", () =>
    Effect.gen(function* () {
      const gateway = answering([404]);
      const error = yield* Effect.flip(resolve(gateway.fetch));

      assert.strictEqual(error._tag, "@mori/view/Rejected");
      assert.strictEqual(gateway.asked(), 1);
    }),
  );
});
