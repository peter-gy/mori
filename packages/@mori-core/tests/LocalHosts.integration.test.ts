/**
 * Requests to a host found by its discovery record: they carry the token while the record
 * and its process stand, and never to a program that took over the address.
 */
import * as NodeChildProcess from "node:child_process";
import { once } from "node:events";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { discoverHosts } from "@marimo-team/client/node";
import { Predicate } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type * as Processes from "../src/internal/processes.ts";
import * as LocalHosts from "../src/LocalHosts.ts";

/** What happens while `ps` answers, which a test sets to let time pass meanwhile. */
const answering = vi.hoisted(() => ({ meanwhile: () => {} }));
vi.mock("../src/internal/processes.ts", async (load) => {
  const processes = await load<typeof Processes>();
  return {
    ...processes,
    starts: async (pids: ReadonlyArray<number>) => {
      const found = await processes.starts(pids);
      answering.meanwhile();
      return found;
    },
  };
});

let stateDir: string;
let cleanup: Array<() => Promise<void>>;

beforeEach(async () => {
  stateDir = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-local-"));
  cleanup = [() => NodeFs.rm(stateDir, { recursive: true, force: true })];
});

afterEach(async () => {
  for (const step of cleanup.reverse()) {
    await step();
  }
});

/** A program that listens and keeps the authorization of each request. */
async function listen(port = 0) {
  const received: Array<string | undefined> = [];
  const server = NodeHttp.createServer((request, response) => {
    received.push(request.headers.authorization);
    response.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  cleanup.push(stop);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("No TCP address");
  }
  return {
    received,
    stop,
    port: address.port,
    url: `http://127.0.0.1:${address.port}/api/marimo/v1`,
  };
}

/** A process of its own, which a record can name and a test can end. */
async function spawn() {
  const child = NodeChildProcess.spawn(process.execPath, [
    "-e",
    "process.stdout.write('up'); setInterval(() => {}, 1000)",
  ]);
  await once(child.stdout, "data");
  const end = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  };
  cleanup.push(end);
  if (child.pid === undefined) {
    throw new Error("No process");
  }
  return { pid: child.pid, end };
}

const startOf = (pid: number) => {
  const text = NodeChildProcess.execFileSync(
    "/bin/ps",
    ["-p", `${pid}`, "-o", "lstart="],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    },
  );
  return new Date(Date.parse(`${text.trim()} UTC`)).toISOString();
};

let written = 0;

/** Publishes a record and answers how to remove it. */
async function publish(
  url: string,
  token: string,
  pid = process.pid,
  at = startOf(pid),
) {
  const directory = NodePath.join(stateDir, "hosts-v1");
  await NodeFs.mkdir(directory, { recursive: true, mode: 0o700 });
  written += 1;
  const path = NodePath.join(directory, `${written}.json`);
  await NodeFs.writeFile(
    path,
    JSON.stringify({
      version: 1,
      process: { pid, started_at: at },
      name: "mori-js",
      url,
      token,
    }),
    { mode: 0o600 },
  );
  return () => NodeFs.rm(path);
}

async function only(hosts: LocalHosts.Interface) {
  const [host] = await hosts.list();
  if (host === undefined) {
    throw new Error("Expected a host");
  }
  return host;
}

const answer = async (host: LocalHosts.LocalHost) => {
  const response = await host.fetch(`${host.url}/events`);
  return { status: response.status, body: await response.json() };
};

const unavailable = { status: 404, body: { code: "host-unavailable" } };

/** Ids that no process has. */
const unused = function* () {
  for (let pid = 98_000; pid > 1; pid--) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (Predicate.hasProperty(error, "code") && error.code === "ESRCH") {
        yield pid;
      }
    }
  }
};

describe("the records of other hosts", () => {
  it("neither refuse a request nor delay it", async () => {
    const server = await listen();
    await publish(server.url, "secret");
    const elsewhere = "http://127.0.0.1:1/api/marimo/v1";
    const start = startOf(process.pid);
    const ids = unused();
    for (let count = 0; count < 100; count++) {
      await publish(elsewhere, "t", ids.next().value ?? 0, start);
    }
    // `ps` refuses to answer for an id this large.
    await publish(elsewhere, "t", 4_000_000_000, start);
    const host = await only(LocalHosts.make({ stateDir }));
    expect(host.url).toBe(server.url);

    // Another host starts at every request, and the last check is over a second old.
    for (let count = 0; count < 5; count++) {
      await new Promise((resolve) => {
        setTimeout(resolve, count === 0 ? 1100 : 0);
      });
      await publish(`${elsewhere}/${count}`, "t");
      expect((await answer(host)).status).toBe(200);
    }
  });

  it("list the same hosts as marimo's own discovery", async () => {
    const running = await spawn();
    const loopback = "http://127.0.0.1:2718/api/marimo/v1";
    const start = startOf(process.pid);
    await publish(loopback, "a");
    await publish("http://[::1]:2719/api/marimo/v1", "b", running.pid);
    await publish(loopback, "wrong start", process.pid, "2020-01-01T00:00:00.000Z");
    await publish(loopback, "no process", unused().next().value ?? 0, start);
    for (const url of [
      "https://127.0.0.1:2718/api",
      "http://127.1:2718/api",
      "http://localhost:2718/api",
      "http://me@127.0.0.1:2718/api",
      "http://127.0.0.1:2718/api?a=b",
      "http://10.0.0.1:2718/api",
    ]) {
      await publish(url, "no loopback");
    }
    await publish(loopback, "public");
    await NodeFs.chmod(NodePath.join(stateDir, "hosts-v1", `${written}.json`), 0o644);
    await NodeFs.writeFile(NodePath.join(stateDir, "hosts-v1", "x.json"), "{", {
      mode: 0o600,
    });

    const theirs = await Array.fromAsync(discoverHosts({ stateDir }));
    const ours = await LocalHosts.make({ stateDir }).list();
    expect(theirs).toHaveLength(2);
    expect(ours.map(({ url }) => url).toSorted()).toEqual(
      theirs.map(({ url }) => url).toSorted(),
    );
  });
});

it("lists a host whose check runs out while another host is checked", async () => {
  const [first, second] = [await listen(), await listen()];
  const [one, two] = [await spawn(), await spawn()];
  await publish(first.url, "first", one.pid);
  await publish(second.url, "second", two.pid);
  const hosts = LocalHosts.make({ stateDir });
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const both = await hosts.list();
    expect(both).toHaveLength(2);
    // A request checks the first host alone, so the two checks differ in age.
    vi.setSystemTime(Date.now() + 1500);
    const asked = both.find(({ url }) => url === first.url);
    expect((await asked?.fetch(`${first.url}/events`))?.status).toBe(200);
    vi.setSystemTime(Date.now() + 990);
    answering.meanwhile = () => vi.setSystemTime(Date.now() + 20);
    expect(await hosts.list()).toHaveLength(2);

    // A process that ended is left out, however fresh its check was.
    await one.end();
    expect((await hosts.list()).map(({ url }) => url)).toEqual([second.url]);
  } finally {
    answering.meanwhile = () => {};
    vi.useRealTimers();
  }
});

describe("a local host's fetch", () => {
  it("adds the token, which the host itself does not show", async () => {
    const server = await listen();
    await publish(server.url, "secret");
    const host = await only(LocalHosts.make({ stateDir }));
    expect((await answer(host)).status).toBe(200);
    expect(server.received).toEqual(["Bearer secret"]);
    expect(JSON.stringify(host)).not.toContain("secret");
  });

  it("sends nothing from the moment the record is gone", async () => {
    const server = await listen();
    const remove = await publish(server.url, "secret");
    const host = await only(LocalHosts.make({ stateDir }));
    await answer(host);
    await remove();
    expect(await answer(host)).toMatchObject(unavailable);
    expect(server.received).toHaveLength(1);
  });

  it("sends nothing from the moment the process is gone, though its record stays", async () => {
    const server = await listen();
    const other = await spawn();
    await publish(server.url, "secret", other.pid);
    const host = await only(LocalHosts.make({ stateDir }));
    await answer(host);
    await other.end();
    expect(await answer(host)).toMatchObject(unavailable);
    expect(server.received).toHaveLength(1);
  });

  it("sends nothing on a record that others can read or that was replaced", async () => {
    const server = await listen();
    await publish(server.url, "secret");
    const host = await only(LocalHosts.make({ stateDir }));
    const path = NodePath.join(stateDir, "hosts-v1", `${written}.json`);
    await NodeFs.chmod(path, 0o644);
    expect(await answer(host)).toMatchObject(unavailable);
    await NodeFs.chmod(path, 0o600);
    expect((await answer(host)).status).toBe(200);
    const text = await NodeFs.readFile(path, "utf8");
    await NodeFs.writeFile(`${path}.tmp`, text.replace("secret", "other"), {
      mode: 0o600,
    });
    await NodeFs.rename(`${path}.tmp`, path);
    expect(await answer(host)).toMatchObject(unavailable);
    expect(server.received).toEqual(["Bearer secret"]);
  });

  it("sends nothing while a second running host claims the address", async () => {
    const server = await listen();
    await publish(server.url, "secret");
    const host = await only(LocalHosts.make({ stateDir }));
    await answer(host);
    const remove = await publish(`${server.url}/`, "other");
    expect(await answer(host)).toMatchObject({
      status: 409,
      body: { code: "host-ambiguous" },
    });
    await remove();
    expect((await answer(host)).status).toBe(200);
    expect(server.received).toHaveLength(2);
  });

  it("ignores the record a crashed host left for the address", async () => {
    const server = await listen();
    // Its process id runs again as this process, with another start time.
    await publish(server.url, "old", process.pid, "2020-01-01T00:00:00.000Z");
    await publish(server.url, "secret");
    const host = await only(LocalHosts.make({ stateDir }));
    expect((await answer(host)).status).toBe(200);
    expect(server.received).toEqual(["Bearer secret"]);
  });

  it("reaches a host again that restarted with the same token", async () => {
    const server = await listen();
    const first = await spawn();
    const remove = await publish(server.url, "secret", first.pid);
    const hosts = LocalHosts.make({ stateDir });
    const host = await only(hosts);
    await remove();
    await first.end();
    expect((await answer(host)).status).toBe(404);
    await publish(server.url, "secret");
    expect((await answer(host)).status).toBe(200);
    // The id named the process that ended.
    await expect(hosts.resolve(host.id)).rejects.toMatchObject({
      _tag: "@mori/core/HostUnavailable",
    });
    expect((await only(hosts)).id).not.toBe(host.id);
  });

  it("finds a host whose record appeared after the last scan", async () => {
    const hosts = LocalHosts.make({ stateDir });
    expect(await hosts.list()).toEqual([]);
    const server = await listen();
    await publish(server.url, "secret");
    const found = await hosts.find(({ url }) => url === server.url);
    expect((await answer(found)).status).toBe(200);
  });
});
