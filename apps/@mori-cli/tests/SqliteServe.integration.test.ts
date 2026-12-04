/**
 * `mori serve sql --data-engine sqlite` under Bun, as `mori demo` runs it: the host
 * forks its SQLite worker with Node.js, so every query crosses a Bun-to-Node.js channel.
 */
import * as NodeChild from "node:child_process";
import { once } from "node:events";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { Client } from "@mori/clients/Client";
import { NotebookSession } from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));

function data<A>(reply: { ok: true; data: A } | { ok: false; problem: unknown }) {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }
  return reply.data;
}

async function record(state: string, host: NodeChild.ChildProcess) {
  const records = NodePath.join(state, "marimo", "hosts-v1");
  for (let attempt = 0; attempt < 300; attempt++) {
    const names = await NodeFs.readdir(records).catch(() => []);
    if (names[0] !== undefined) {
      const text = await NodeFs.readFile(NodePath.join(records, names[0]), "utf8");
      const parsed: { url: string; token: string } = JSON.parse(text);
      return parsed;
    }
    if (host.exitCode !== null) {
      throw new Error("The SQL host stopped before publishing its record.");
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error("Timed out waiting for the SQL host's discovery record.");
}

it("runs a SQLite join notebook on a host served by Bun", async () => {
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-bun-"));
  const sources = NodePath.join(directory, "sources");
  const state = NodePath.join(directory, "state");
  await NodeFs.mkdir(sources);
  await NodeFs.writeFile(
    NodePath.join(sources, "items.csv"),
    "id,item\n7,paper\n8,ink\n",
  );
  await NodeFs.writeFile(
    NodePath.join(sources, "stock.csv"),
    "id,stock\n7,231\n9,789\n",
  );
  const host = NodeChild.spawn(
    "bun",
    [main, "serve", "sql", sources, "--data-engine", "sqlite", "--port", "0"],
    { env: { ...process.env, XDG_STATE_HOME: state }, stdio: "ignore" },
  );
  let session: NotebookSession | undefined;
  try {
    const { url, token } = await record(state, host);
    const client = new Client(url, { token });
    const listed = data(await client.sqlSources("sql"));
    const id = (name: string) =>
      listed.find((source) => source.name === name)?.id ?? "";
    const joined = data(await client.sqlJoin("sql", id("items.csv"), id("stock.csv")));
    const notebook = client.notebook(joined.id);
    session = new NotebookSession(notebook);
    await session.ready;
    data(await notebook.start());
    const run = data(await notebook.run({ cells: [{ id: "join" }] }));
    expect((await session.settled(run.id, 15_000)).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const rendered = [...session.state.outputs.values()]
      .map((output) => output.media?.data ?? "")
      .join("");
    // Match whole table cells: the output's timing line can also hold these digits.
    expect(rendered).toMatch(/>\s*231\s*</);
    expect(rendered).not.toMatch(/>\s*789\s*</);
  } finally {
    session?.close();
    if (host.exitCode === null && host.signalCode === null) {
      host.kill("SIGTERM");
      await once(host, "exit");
    }
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
}, 60_000);
