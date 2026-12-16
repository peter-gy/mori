import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Redacted } from "effect";
import * as Hurl from "../src/Hurl.ts";
import { cellFile, result } from "@mori/core/testing/Served";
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
});
