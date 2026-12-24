import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Redacted } from "effect";
import * as Hurl from "../src/Hurl.ts";
import { cellFile, data, result, until } from "@mori/core/testing/Served";
import { open } from "./host.ts";

const notebookFile = cellFile("#");

const repository = "GET {{github}}/repos/marimo-team/marimo";
const secret = "binaries-secret-5d1e";

/**
 * A directory whose `hurlfmt` is the installed one and whose `hurl` reports its version
 * and writes `report` as the run's JSON report, with `$SECRET` replaced by the first
 * secret's value.
 */
async function binaries(report: string) {
  const installed = Hurl.find();

  if (installed === undefined) {
    throw new Error("Hurl is not installed");
  }
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-bin-"));

  await NodeFs.writeFile(
    NodePath.join(directory, "hurlfmt"),
    `#!/bin/sh\nexec "${installed.hurlfmt}" "$@"\n`,
    { mode: 0o755 },
  );
  await NodeFs.writeFile(
    NodePath.join(directory, "hurl"),
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "hurl 8.1.0"; exit 0; fi',
      'while [ $# -gt 0 ]; do case "$1" in --report-json) out="$2"; shift ;; --secrets-file) secrets="$2"; shift ;; esac; shift; done',
      'secret=$(head -n 1 "$secrets" | cut -d= -f2-)',
      'mkdir -p "$out"',
      `printf '%s' '${report}' | sed "s/\\$SECRET/$secret/" > "$out/report.json"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return directory;
}

describe("a hurl that misbehaves", () => {
  it("keeps secrets out of an error reading the report", async () => {
    const call = {
      request: { method: "GET", url: "http://127.0.0.1/", headers: [] },
      response: {
        status: 200,
        http_version: "HTTP/1.1",
        headers: [],
        body: "$SECRET.bin",
      },
      timings: {
        begin_call: "",
        end_call: "",
        total: 0,
        name_lookup: 0,
        connect: 0,
        app_connect: 0,
        pre_transfer: 0,
        start_transfer: 0,
      },
    };
    // The report names a body file after the secret, which hurl never wrote.
    const directory = await binaries(
      JSON.stringify([
        {
          entries: [
            { index: 1, calls: [call], captures: [], asserts: [], curl_cmd: "" },
          ],
        },
      ]),
    );
    const s = await open(
      { "report.hurl": notebookFile({ repo: `${repository}\nHTTP 200` }) },
      { binaries: directory, secrets: { token: Redacted.make(secret) } },
    );

    try {
      const notebook = await s.notebook("report.hurl");

      await notebook.start();
      await notebook.run("repo");
      const found = result(await notebook.state(), "repo").outcome;

      expect(found).toMatchObject({ kind: "failed", error: { name: "HurlError" } });
      expect(JSON.stringify(found)).toContain("***");
      expect(JSON.stringify(found)).not.toContain(secret);
    } finally {
      await s.close();
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("leaves no runtime directory behind when hurl cannot start", async () => {
    const directory = await binaries("[]");
    const s = await open(
      { "gone.hurl": notebookFile({ repo: `${repository}\nHTTP 200` }) },
      { binaries: directory },
    );
    const temporary = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-tmp-"));
    const before = process.env.TMPDIR;

    try {
      await NodeFs.rm(NodePath.join(directory, "hurl"));
      process.env.TMPDIR = temporary;
      const notebook = await s.notebook("gone.hurl");

      await notebook.start();
      expect((await notebook.runtime())?.state.status).toBe("ended");
      expect(await NodeFs.readdir(temporary)).toEqual([]);
    } finally {
      process.env.TMPDIR = before;
      await s.close();
      await NodeFs.rm(directory, { recursive: true, force: true });
      await NodeFs.rm(temporary, { recursive: true, force: true });
    }
  });

  it("stops a runtime whose hurl never answers", async () => {
    const directory = await binaries("[]");
    const report = NodePath.join(directory, "pid");
    let pid = 0;

    await NodeFs.writeFile(
      NodePath.join(directory, "hurl"),
      `#!/bin/sh\necho $$ > "${report}"\nexec sleep 60\n`,
    );
    const s = await open(
      { "hangs.hurl": notebookFile({ repo: `${repository}\nHTTP 200` }) },
      { binaries: directory },
    );

    try {
      const notebook = await s.notebook("hangs.hurl");

      data(await notebook.client.start());
      await until(async () => {
        pid = Number(await NodeFs.readFile(report, "utf8").catch(() => ""));

        return pid > 0;
      });
      data(await notebook.client.stop());
      await until(async () => (await notebook.runtime())?.state.status === "ended");
      expect((await notebook.runtime())?.state).toMatchObject({
        outcome: { kind: "stopped" },
      });
      // Nothing goes on that could start the runtime after all.
      await until(() => {
        try {
          return !process.kill(pid, 0);
        } catch {
          return true;
        }
      });
    } finally {
      await s.close();
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps the cookies of earlier cells when a run is cancelled as hurl writes them", async () => {
    const installed = Hurl.find();
    const directory = await binaries("[]");
    const marker = NodePath.join(directory, "writing");

    // Runs the installed hurl, but stops halfway through the jar for a cell that says so.
    await NodeFs.writeFile(
      NodePath.join(directory, "hurl"),
      [
        "#!/bin/sh",
        "for last; do :; done",
        `if [ "$1" = "--version" ] || ! grep -q "# halfway" "$last"; then exec "${installed?.hurl}" "$@"; fi`,
        'while [ $# -gt 0 ]; do case "$1" in --cookie-jar) jar="$2"; shift ;; esac; shift; done',
        `printf 'half a line' > "$jar"; touch "${marker}"; exec sleep 60`,
        "",
      ].join("\n"),
    );
    const server = NodeHttp.createServer((request, response) => {
      if (request.url === "/login") {
        response.setHeader("set-cookie", "session=kept; Path=/");
      }
      response.end(request.headers.cookie ?? "no cookie");
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const port = address !== null && typeof address === "object" ? address.port : 0;
    const s = await open(
      {
        "jar.hurl": notebookFile({
          login: "GET {{server}}/login\nHTTP 200",
          halfway: "# halfway\nGET {{server}}/halfway\nHTTP 200",
          read: "GET {{server}}/read\nHTTP 200\n[Captures]\nsent: body",
        }),
      },
      { binaries: directory, variables: { server: `http://127.0.0.1:${port}` } },
    );

    try {
      const notebook = await s.notebook("jar.hurl");

      await notebook.start();
      await notebook.run("login");
      const run = data(await notebook.client.run({ cells: [{ id: "halfway" }] }));

      await until(() =>
        NodeFs.access(marker).then(
          () => true,
          () => false,
        ),
      );
      data(await notebook.client.interrupt());
      expect((await notebook.finish(run.id)).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      await notebook.run("read");
      expect(result(await notebook.state(), "read").variables[0]?.preview).toBe(
        '"session=kept"',
      );
    } finally {
      await s.close();
      server.close();
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });
});
