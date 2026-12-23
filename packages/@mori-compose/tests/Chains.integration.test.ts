import * as NodeFs from "node:fs/promises";
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { implementation as js } from "@mori/js/host";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import { document, open } from "./host.ts";

const notebookFile = cellFile("//");

const watch = (url: string | URL, notebookId: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebookId),
  );

type Name = NonNullable<
  Session.NotebookState["links"]
>["links"][string]["names"][string];

const linked = (
  state: Session.NotebookState,
  cell: string,
  name: string,
): Name | undefined => state.links?.links[cell]?.names[name];

/** Waits for `predicate`, naming `what` and the link state when it times out. */
const until = async (
  session: Session.NotebookSession,
  what: string,
  predicate: (state: Session.NotebookState) => boolean,
) => {
  try {
    return await session.waitFor(predicate);
  } catch {
    throw new Error(
      `Timed out waiting for ${what}: ${JSON.stringify({
        links: session.state.links?.links,
        variables: [...session.state.variables.values()].map(
          (variable) => `${variable.name}=${variable.preview}`,
        ),
      })}`,
    );
  }
};

/** A binding a sample derives from, as `ancestry` names it. */
const ancestor = (
  host: string | null,
  notebook: string,
  cell: string,
  name: string,
  locator: string,
) => ({ host_id: host, notebook_id: notebook, cell_id: cell, name, locator });

const preview = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((variable) => variable.name === name)?.preview;

it("carries a source's staleness through a chain of two composites and back", async () => {
  const source = await serve(js, {
    "rates.js": notebookFile({ rate: "const rate = 2;" }),
  });
  try {
    const rates = await source.notebook("rates.js");
    await rates.start();
    await rates.run("rate");
    const path = Path.join(source.project?.root ?? source.root, "rates.js");
    const compose = await open(
      {
        "first.mori": document({
          link: "%%link js:" + path + "\nrate = rate",
          total: "%%js\nconst total = rate * 10;",
        }),
        "second.mori": document({
          link: "%%link ./first.mori\ntotal = total",
          report: "%%js\nconst report = total + 1;",
        }),
      },
      {
        grants: [
          {
            name: "mori-js",
            engine: "js",
            paths: [path],
            operations: ["mori.value.read"],
            url: source.url,
            token: source.token,
          },
        ],
      },
    );
    try {
      const first = await compose.notebook("first.mori");
      const second = await compose.notebook("second.mori");
      const upstream = watch(compose.client.url, first.id);
      const downstream = watch(compose.client.url, second.id);
      try {
        await Promise.all([upstream.ready, downstream.ready]);
        await first.start();
        await second.start();
        expect((await first.run("link")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        await until(upstream, "wait 2", (s) => preview(s, "total") === "20");
        expect((await second.run("link")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const current = await until(
          downstream,
          "wait 3",
          (s) =>
            preview(s, "report") === "21" &&
            linked(s, "link", "total")?.freshness === "current",
        );
        const total = linked(current, "link", "total")?.samples.at(-1);
        const firstPath = Path.join(await NodeFs.realpath(compose.root), "first.mori");
        const host = upstream.state.links?.host_id ?? null;
        expect(host).toEqual(expect.any(String));
        expect(total?.depth).toBe(2);
        expect(total?.ancestry).toHaveLength(3);
        expect(total?.ancestry).toEqual(
          expect.arrayContaining([
            ancestor(host, first.id, "link", "rate", firstPath),
            ancestor(host, first.id, "total", "total", firstPath),
            ancestor(null, rates.id, "rate", "rate", path),
          ]),
        );

        // An edit the source has not run yet outdates its result, and both hops see it.
        await rates.replace("rate", "const rate = 3;");
        await until(
          upstream,
          "wait 4",
          (s) => linked(s, "link", "rate")?.freshness === "outdated",
        );
        await until(
          downstream,
          "wait 5",
          (s) => linked(s, "link", "total")?.freshness === "outdated",
        );

        // Running it publishes a new sample that autorun carries through both composites.
        await rates.run("rate");
        const settled = await until(
          downstream,
          "wait 6",
          (s) =>
            preview(s, "report") === "31" &&
            linked(s, "link", "total")?.freshness === "current",
        );
        expect(linked(settled, "link", "total")?.state).toBe("held");
        expect(linked(upstream.state, "link", "rate")?.freshness).toBe("current");
      } finally {
        upstream.close();
        downstream.close();
      }
    } finally {
      await compose.close();
    }
  } finally {
    await source.close();
  }
}, 60_000);

/** The digests of the blobs installed in the spools under `root`. */
const blobs = async (root: string) =>
  (await NodeFs.readdir(root, { recursive: true }))
    .filter((path) => /(^|\/)spool\/sha256\/.+\.[a-z]+$/.test(path))
    .map((path) => Path.basename(path))
    .sort();

it("keeps independent values flowing both ways and refuses a value that feeds back", async () => {
  const compose = await open({
    "left.mori": document({
      link: "%%link ./right.mori\nseed = seed",
      grown: "%%js\nconst grown = seed + 1;",
    }),
    "right.mori": document({
      seed: "%%js\nconst seed = 1;",
      back: "%%link ./left.mori\ngrown = grown",
      doubled: "%%js\nconst doubled = grown * 2;",
    }),
  });
  try {
    const left = await compose.notebook("left.mori");
    const right = await compose.notebook("right.mori");
    const leftStream = watch(compose.client.url, left.id);
    const rightStream = watch(compose.client.url, right.id);
    try {
      await Promise.all([leftStream.ready, rightStream.ready]);
      await left.start();
      await right.start();
      await right.run("seed");
      expect((await left.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(leftStream, "wait 7", (s) => preview(s, "grown") === "2");

      // right reads grown, which derives from seed, which no cell reading the link feeds.
      expect((await right.run("back")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(rightStream, "wait 8", (s) => preview(s, "doubled") === "4");

      const held = await blobs(compose.root);

      // Now seed reads what the link brings back, so left's next sample of seed derives
      // from left's own link and the commit refuses it.
      await right.replace("seed", "%%js\nconst seed = grown + 100;");
      await right.run("seed");
      const cyclic = await until(
        leftStream,
        "wait 9",
        (s) => s.links?.links.link?.status === "cyclic",
      );
      expect(cyclic.links?.links.link?.message).toMatch(
        /^seed derives from cell grown of this document, which reads the link/,
      );
      // The refused sample published nothing, so left keeps its previous value.
      expect(
        linked(cyclic, "link", "seed")?.samples.at(-1)?.local_revision.update,
      ).toBe(0);
      expect(preview(cyclic, "grown")).toBe("2");
      // The refused sample's bytes leave the spool once the refused commit settles,
      // which happens after the link publishes its status.
      await expect.poll(() => blobs(compose.root)).toEqual(held);

      const rerun = await left.run("link");
      expect(rerun.state).toMatchObject({ outcome: { kind: "failed" } });
      const execution = [...leftStream.state.executions.values()].find(
        (candidate) => candidate.run_id === rerun.id && candidate.cell_id === "link",
      );
      await until(
        leftStream,
        "wait 10",
        (s) => s.executions.get(execution?.id ?? "")?.state.status === "completed",
      );
      expect(leftStream.state.executions.get(execution?.id ?? "")?.state).toMatchObject(
        {
          outcome: { kind: "failed", error: { kind: "link-cycle", source: "mori" } },
        },
      );
    } finally {
      leftStream.close();
      rightStream.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("follows the revisions an execution read, not every name its link imports", async () => {
  const compose = await open({
    "a.mori": document({
      x: "%%js\nconst x = 1;",
      y: "%%js\nconst y = 2;",
    }),
    "b.mori": document({
      link: "%%link ./a.mori\nx = x\ny = y",
      z: "%%js\nconst z = x + 10;",
    }),
    "c.mori": document({ link: "%%link ./b.mori\nz = z" }),
  });
  try {
    const [a, b, c] = await Promise.all(
      ["a.mori", "b.mori", "c.mori"].map((path) => compose.notebook(path)),
    );
    const middle = watch(compose.client.url, b.id);
    const downstream = watch(compose.client.url, c.id);
    try {
      await Promise.all([middle.ready, downstream.ready]);
      for (const notebook of [a, b, c]) {
        await notebook.start();
      }
      await a.run("x", "y");
      expect((await b.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect((await c.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const held = await until(
        downstream,
        "z held",
        (s) => linked(s, "link", "z")?.freshness === "current",
      );
      const root = await NodeFs.realpath(compose.root);
      const host = held.links?.host_id ?? null;
      expect(linked(held, "link", "z")?.samples.at(-1)?.ancestry).toEqual([
        ancestor(host, a.id, "x", "x", Path.join(root, "a.mori")),
        ancestor(host, b.id, "link", "x", Path.join(root, "b.mori")),
        ancestor(host, b.id, "z", "z", Path.join(root, "b.mori")),
      ]);

      // An edit to y that has not run outdates y in the middle notebook and leaves z,
      // which read only x, current downstream.
      await a.replace("y", "%%js\nconst y = 3;");
      await until(
        middle,
        "y outdated",
        (s) =>
          linked(s, "link", "y")?.freshness === "outdated" &&
          linked(s, "link", "x")?.freshness === "current",
      );
      const rerun = await c.run("link");
      expect(rerun.state).toMatchObject({ outcome: { kind: "succeeded" } });
      const resampled = await until(downstream, "z resampled", (s) =>
        [...s.executions.values()].some(
          (execution) =>
            execution.run_id === rerun.id &&
            execution.id ===
              linked(s, "link", "z")?.samples.at(-1)?.local_revision.execution_id,
        ),
      );
      expect(linked(resampled, "link", "z")?.freshness).toBe("current");

      // An edit to x outdates z downstream.
      await a.replace("x", "%%js\nconst x = 5;");
      await until(
        downstream,
        "z outdated",
        (s) => linked(s, "link", "z")?.freshness === "outdated",
      );
    } finally {
      middle.close();
      downstream.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("accepts a value that returns through a link it did not derive from", async () => {
  const compose = await open({
    "a.mori": document({
      x: "%%js\nconst x = 1;",
      y: "%%js\nconst y = 2;",
      back: "%%link ./b.mori\nback = z",
    }),
    "b.mori": document({
      link: "%%link ./a.mori\nx = x\ny = y",
      z: "%%js\nconst z = x + 10;",
    }),
  });
  try {
    const a = await compose.notebook("a.mori");
    const b = await compose.notebook("b.mori");
    const source = watch(compose.client.url, a.id);
    const middle = watch(compose.client.url, b.id);
    try {
      await Promise.all([source.ready, middle.ready]);
      await a.start();
      await b.start();
      await a.run("x", "y");
      expect((await b.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(middle, "z", (s) => preview(s, "z") === "11");

      // y now reads z back, so x reaches y through both notebooks: x → z → back → y.
      await a.replace("y", "%%js\nconst y = back * 2;");
      expect((await a.run("back")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(source, "y", (s) => preview(s, "y") === "22");
      const settled = await until(
        middle,
        "y sampled",
        (s) => preview(s, "y") === "22" && linked(s, "link", "y")?.state === "held",
      );
      expect(settled.links?.links.link?.status).toBe("resolved");
      expect(source.state.links?.links.back?.status).toBe("resolved");
    } finally {
      source.close();
      middle.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);

it("refuses a sample that crossed more links than the host allows", async () => {
  const compose = await open(
    {
      "a.mori": document({ value: "%%js\nconst value = 1;" }),
      "b.mori": document({ link: "%%link ./a.mori\nvalue = value" }),
      "c.mori": document({ link: "%%link ./b.mori\nvalue = value" }),
    },
    { linkDepth: 1 },
  );
  try {
    const [a, b, c] = await Promise.all(
      ["a.mori", "b.mori", "c.mori"].map((path) => compose.notebook(path)),
    );
    for (const notebook of [a, b, c]) {
      await notebook?.start();
    }
    await a?.run("value");
    expect((await b?.run("link"))?.state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const stream = watch(compose.client.url, c?.id ?? "");
    try {
      await stream.ready;
      expect((await c?.run("link"))?.state).toMatchObject({
        outcome: { kind: "failed" },
      });
      const refused = await until(
        stream,
        "wait 11",
        (s) => s.links?.links.link?.status === "cyclic",
      );
      expect(refused.links?.links.link?.message).toBe(
        "value crossed 2 links, more than this host's limit of 1, so a chain of composites may be feeding back into itself",
      );
    } finally {
      stream.close();
    }
  } finally {
    await compose.close();
  }
}, 60_000);
