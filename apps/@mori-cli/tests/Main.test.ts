import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { discoverHosts } from "@mori/protocol/Discovery";
import { Schema } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));
const running = new Set<NodeChild.ChildProcess>();
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }));

afterEach(async () => {
  await Promise.all(
    [...running].map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolve();

            return;
          }

          child.once("exit", () => resolve());
          child.kill("SIGKILL");
        }),
    ),
  );
  running.clear();
});

const temporary = (prefix: string) =>
  NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), prefix));

/** Starts `mori` with its own state directory. The child stops after the test. */
async function spawn(args: ReadonlyArray<string>) {
  const cwd = await temporary("mori-cli-");
  const child = NodeChild.spawn("bun", [main, ...args], {
    cwd,
    env: { ...process.env, XDG_STATE_HOME: cwd, MARIMO_CHECKOUT: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  running.add(child);
  let output = "";
  const read = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", resolve);
  });

  return {
    child,
    exited,
    cwd,
    stateDir: NodePath.join(cwd, "marimo"),
    output: () => output,
  };
}

/** Starts `mori` and waits until its output matches `ready`. */
async function launch(args: ReadonlyArray<string>, ready: RegExp) {
  const run = await spawn(args);
  const match = await new Promise<RegExpExecArray>((resolve, reject) => {
    const check = () => {
      const found = ready.exec(run.output());

      if (found !== null) {
        clearInterval(timer);
        resolve(found);
      }
    };
    const timer = setInterval(check, 50);
    void run.exited.then(() => {
      clearInterval(timer);
      reject(new Error(`mori ${args.join(" ")} exited:\n${run.output()}`));
    });
  });

  return { ...run, match };
}

async function records(stateDir: string) {
  const found = [];

  for await (const record of discoverHosts({ stateDir })) {
    found.push(record.name);
  }

  return found.toSorted();
}

/** A stand-in for the built web app. */
async function webBuild() {
  const web = await temporary("mori-web-");
  await NodeFs.writeFile(NodePath.join(web, "index.html"), "<main>mori</main>");

  return web;
}

describe("mori serve", () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    it(`removes its discovery record and exits cleanly on ${signal}`, async () => {
      const examples = await temporary("mori-js-");
      const run = await launch(
        ["serve", "js", examples, "--port", "0"],
        /record (\S+\.json)/,
      );
      const record = run.match[1] ?? "";
      const published = await NodeFs.stat(record).then(() => true);
      run.child.kill(signal);
      const code = await run.exited;
      const remains = await NodeFs.stat(record).then(
        () => true,
        () => false,
      );
      expect({ published, code, remains }).toEqual({
        published: true,
        code: 0,
        remains: false,
      });
    }, 60_000);
  }
});

describe("mori query", () => {
  it("exits with an error when the query cell fails", async () => {
    const examples = await temporary("mori-js-");
    await NodeFs.writeFile(
      NodePath.join(examples, "a.js"),
      "// @cell seed\nconst seed = 1;\n",
    );
    const host = await launch(
      ["serve", "js", examples, "--port", "0", "--token", "t", "--no-discovery"],
      /api +(http:\S+)/,
    );
    const url = host.match[1] ?? "";
    const catalog = await fetch(`${url}/events?kinds=notebook`, {
      headers: { authorization: "Bearer t" },
    });
    const first = await catalog.body?.getReader().read();
    const notebook = /"id":"([^"]+)"/.exec(new TextDecoder().decode(first?.value))?.[1];

    const query = await spawn([
      "query",
      notebook ?? "",
      'throw new Error("broken")',
      "--url",
      url,
      "--token",
      "t",
    ]);
    expect(await query.exited).toBe(1);
    expect(query.output()).toContain("broken");
  }, 60_000);
});

describe("mori web", () => {
  it("refuses to start without a built web app", async () => {
    const empty = await temporary("mori-web-");
    const run = await spawn(["web", "--port", "0", "--web", empty]);
    expect(await run.exited).toBe(1);
    expect(run.output()).toContain(`No index.html in ${empty}`);
  });
});

describe("mori demo", () => {
  it("serves the example hosts in the web app and stops them on SIGTERM", async () => {
    const web = await webBuild();
    const run = await launch(
      [
        "demo",
        "examples",
        "--port",
        "0",
        "--key",
        "demo-key",
        "--no-discovery",
        "--web",
        web,
      ],
      /web +(http:\/\/127\.0\.0\.1:\d+)\/#key=demo-key/,
    );
    const origin = run.match[1] ?? "";
    expect(await records(run.stateDir)).toEqual([
      "mori-compose",
      "mori-js",
      "mori-sql",
    ]);

    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, authorization: "Bearer demo-key" },
    });
    const { token } = decodeSession(await session.json());
    const hosts = await fetch(`${origin}/api/hosts`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await hosts.json()).toMatchObject([
      { id: "sql", engine: "sql", source: "managed" },
      { id: "js", engine: "js", source: "managed" },
      { id: "compose", engine: "compose", source: "managed" },
    ]);
    const files = await NodeFs.readdir(NodePath.join(run.cwd, "examples", "js"));
    expect(files.toSorted()).toEqual(["epidemic.js", "pipeline.js", "pricing.js"]);
    const composite = await NodeFs.readdir(
      NodePath.join(run.cwd, "examples", "compose"),
    );
    expect(composite.toSorted()).toEqual(["revenue.mori", "tier.mori"]);

    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
    expect(await records(run.stateDir)).toEqual([]);
  }, 90_000);
});
