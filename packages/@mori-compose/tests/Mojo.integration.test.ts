import * as Served from "@mori/core/testing/Served";
import * as Relations from "@mori/protocol/Relations";
import * as Mojo from "@mori/mojo/host";
import { describe, expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.mojo];

describe.skipIf(!Served.installed(Mojo.implementation))("%%mojo cells", () => {
  it("hand a list of structs to JavaScript and SQL", async () => {
    const source = await open(
      {
        "falls.mori": document({
          fall: [
            "%%mojo",
            "@fieldwise_init",
            "struct Fall(Copyable, Movable):",
            "    var second: Int",
            "    var meters: Float64",
          ].join("\n"),
          falls: "%%mojo\nvar falls = [Fall(1, 4.5), Fall(2, 18.0)]\nfalls",
          last: "%%js\nconst last = falls.at(-1).meters;",
          far: "%%sql\nSELECT second FROM falls WHERE meters > 10",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("falls.mori");
    const stream = follow(notebook.client);

    try {
      await until(() => stream.state.ready);
      await notebook.start();
      await notebook.run("fall");
      await until(
        () =>
          latest(stream.state, "last").outcome !== undefined &&
          latest(stream.state, "far").outcome !== undefined,
      );
      const shown = latest(stream.state, "falls").output;

      expect(
        Relations.detach(shown ?? null).descriptor?.columns.map(({ name }) => name),
      ).toEqual(["second", "meters"]);
      expect(latest(stream.state, "last").variables[0]?.preview).toBe("18");
      expect(latest(stream.state, "far").output?.data).toMatch(/<td[^>]*>2</);
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);

  it("place a compile error on its line below the marker", async () => {
    const source = await open(
      {
        "broken.mori": document({
          broken: "%%mojo\nvar fine = 1\nvar bad = nowhere + fine",
          beside: "%%js\nconst beside = 2;",
        }),
      },
      { engines },
    );
    const notebook = await source.notebook("broken.mori");
    const stream = follow(notebook.client);

    try {
      await until(
        () => (stream.state.analysis?.cells["broken"]?.diagnostics.length ?? 0) > 0,
      );
      expect(stream.state.analysis?.cells["broken"]?.diagnostics[0]).toMatchObject({
        message: expect.stringContaining("nowhere"),
        range: { start: { line: 2 }, end: { line: 2 } },
      });
      await notebook.start();
      await notebook.run("broken", "beside");
      await until(() => latest(stream.state, "beside").outcome !== undefined);
      expect(latest(stream.state, "broken").outcome).toMatchObject({ kind: "failed" });
      expect(latest(stream.state, "beside").outcome).toMatchObject({
        kind: "succeeded",
      });
    } finally {
      stream.close();
      await source.close();
    }
  }, 60_000);
});
