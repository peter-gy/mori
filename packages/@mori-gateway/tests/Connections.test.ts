/**
 * Which scan of the discovery records vouches for a request, with scans the test holds
 * open: a host that stops while one runs gets no later request, and requests share scans.
 */
import * as Discovery from "@marimo-team/client/node";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Connections from "../src/Connections.ts";

vi.mock("@marimo-team/client/node", () => ({ discoverHosts: vi.fn() }));

const record = {
  version: 1 as const,
  process: { pid: 7, started_at: "2026-01-01T00:00:00.000Z" },
  name: "mori-js",
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token: "secret",
};

/** The records on disk, and the scans under way, which end when the test lets them. */
let records: Array<typeof record> = [];
let scans: Array<PromiseWithResolvers<void>> = [];

beforeEach(() => {
  records = [record];
  scans = [];
  vi.mocked(Discovery.discoverHosts).mockImplementation(async function* () {
    const read = [...records];
    const end = Promise.withResolvers<void>();
    scans.push(end);
    yield* read;
    await end.promise;
  });
});

afterEach(() => vi.useRealTimers());

const make = () => Connections.make({ hosts: [], discover: true, stateDir: "/none" });

/** Lets started requests run until they wait. */
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 5);
  });

/** Ends the scan with this number, counting from 1. */
const end = async (number: number) => {
  await vi.waitFor(() => expect(scans.length).toBeGreaterThanOrEqual(number));
  scans[number - 1]?.resolve();
  await settle();
};

const outcome = (
  connections: Connections.Interface,
  id: string,
  use: "read" | "write",
) =>
  Effect.runPromise(
    connections.resolve(id, use).pipe(
      Effect.map(({ token }) => token),
      Effect.catch((error) => Effect.succeed(error._tag)),
    ),
  );

/** The gateway's id for the one host, from a first scan. */
async function listed(connections: Connections.Interface) {
  const list = Effect.runPromise(connections.list);
  await end(1);
  const [host] = await list;
  if (host === undefined) {
    throw new Error("Expected one host");
  }
  return host.id;
}

describe("a scan of the discovery records", () => {
  it("vouches for no change that arrives after it started", async () => {
    const connections = make();
    const id = await listed(connections);
    const second = Effect.runPromise(connections.list);
    await settle();

    // The second scan has read the record when the host stops.
    records = [];
    const change = outcome(connections, id, "write");
    await end(2);
    await second;
    await end(3);
    expect(await change).toBe("@mori/gateway/HostUnavailable");
  });

  it("vouches for no read after a request to the host failed", async () => {
    const connections = make();
    const id = await listed(connections);
    const second = Effect.runPromise(connections.list);
    await settle();

    records = [];
    connections.doubt();
    const read = outcome(connections, id, "read");
    await end(2);
    await second;
    await end(3);
    expect(await read).toBe("@mori/gateway/HostUnavailable");
  });

  it("is shared by the requests that wait for the next one", async () => {
    const connections = make();
    const id = await listed(connections);
    const second = Effect.runPromise(connections.list);
    await settle();
    const changes = [1, 2, 3].map(() => outcome(connections, id, "write"));
    await end(2);
    await second;
    await end(3);
    expect(await Promise.all(changes)).toEqual(["secret", "secret", "secret"]);
    expect(scans).toHaveLength(3);
  });

  it("refuses no change because an earlier scan failed", async () => {
    const connections = make();
    const id = await listed(connections);
    const second = Effect.runPromise(Effect.flip(connections.list));
    await settle();
    const change = outcome(connections, id, "write");
    scans[1]?.reject(new Error("ps failed"));
    expect((await second)._tag).toBe("@mori/gateway/DiscoveryFailed");
    await end(3);
    expect(await change).toBe("secret");
  });

  it("answers reads for a second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const connections = make();
    const id = await listed(connections);
    expect(await outcome(connections, id, "read")).toBe("secret");
    expect(scans).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1000);
    const later = outcome(connections, id, "read");
    await end(2);
    expect(await later).toBe("secret");
  });
});
