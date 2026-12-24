import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { until } from "@mori/core/testing/Served";
import { expect, it } from "@effect/vitest";

it("ends a running hurl and removes its secrets when its host is killed", async () => {
  const temporary = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-killed-"),
  );
  let waiting = 0;
  let left = 0;
  // Never answers, so hurl goes on until it is ended.
  const server = NodeHttp.createServer((request) => {
    waiting += 1;
    request.socket.once("close", () => {
      left += 1;
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = address !== null && typeof address === "object" ? address.port : 0;
  const host = NodeChildProcess.spawn(
    "bun",
    [
      NodePath.join(import.meta.dirname, "Killed.worker.ts"),
      `GET http://127.0.0.1:${port}/\n[Options]\nmax-time: 60s\nHTTP 200`,
    ],
    { env: { ...process.env, TMPDIR: temporary }, stdio: "ignore" },
  );
  const directories = async () =>
    (await NodeFs.readdir(temporary)).filter((name) => name.startsWith("mori-hurl-"));

  try {
    await until(() => waiting === 1, 20_000);
    expect(await directories()).toHaveLength(1);
    host.kill("SIGKILL");
    await until(() => left === 1);
    await until(async () => (await directories()).length === 0);
  } finally {
    host.kill("SIGKILL");
    server.closeAllConnections();
    server.close();
    await NodeFs.rm(temporary, { recursive: true, force: true });
  }
});
