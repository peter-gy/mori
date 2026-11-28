import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { open as openJs, notebookFile } from "../../@mori-js/tests/host.ts";
import { document, open } from "./host.ts";

it("samples a granted binding and queues its reader when the source changes", async () => {
  const source = await openJs({
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  try {
    const sourceNotebook = await source.notebook("rates.js");
    await sourceNotebook.start();
    await sourceNotebook.run("growth");
    const path = Path.join(source.project?.root ?? source.root, "rates.js");
    const compose = await open(
      {
        "linked.mori": document({
          link: "%%link js:" + path + "\nrate = growth",
          total: "%%js\nconst total = rate * 2;",
          slow: "%%js\nawait new Promise(resolve=>setTimeout(resolve,750));",
        }),
      },
      {
        grants: [
          {
            name: "source",
            engine: "js",
            paths: [path],
            operations: ["mori.value.read"],
            url: source.url,
            token: "js",
          },
        ],
      },
    );
    try {
      const nb = await compose.notebook("linked.mori");
      const session = new Session.NotebookSession(
        Session.connect({ url: compose.client.url, token: "compose" }).notebook(nb.id),
      );
      try {
        await session.ready;
        await nb.start();
        const initial = await nb.run("link");
        await session.settled(initial.id);
        expect(
          initial.state,
          JSON.stringify([...session.state.executions.values()].map((e) => e.state)),
        ).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const before = await session.waitFor(
          (s) =>
            s.composite?.links.link?.names.rate?.state === "held" &&
            [...s.variables.values()].some(
              (v) => v.name === "total" && v.preview === "4",
            ),
        );
        const sourceRevision =
          before.composite?.links.link?.names.rate?.samples[0]?.source_revision;
        expect(sourceRevision?.update).toBe(0);
        const submitted = await session.client.run({ cells: [{ id: "slow" }] });
        if (!submitted.ok) {
          throw new Error(submitted.problem.title);
        }
        await session.waitFor(
          (s) => s.runs.get(submitted.data.id)?.state.status === "running",
        );
        await sourceNotebook.replace(
          "growth",
          "await new Promise(resolve=>setTimeout(resolve,80)); const growth = 3;",
        );
        const rerun = sourceNotebook.run("growth");
        const waiting = await session.waitFor(
          (s) => s.composite?.links.link?.names.rate?.state === "pending",
        );
        expect(
          [...waiting.variables.values()].find((v) => v.name === "rate")?.revision
            .update,
        ).toBe(0);
        await rerun;
        const queued = await session.waitFor((s) =>
          [...s.runs.values()].some(
            (r) => r.origin.kind === "runtime" && r.state.status === "queued",
          ),
        );
        expect(queued.runs.get(submitted.data.id)?.state.status).toBe("running");
        const after = await session.waitFor((s) =>
          [...s.variables.values()].some(
            (v) => v.name === "total" && v.preview === "6",
          ),
        );
        expect([...after.runs.values()].some((r) => r.origin.kind === "runtime")).toBe(
          true,
        );
        expect(
          [...after.variables.values()].find((v) => v.name === "rate")?.revision.update,
        ).toBe(1);
      } finally {
        session.close();
      }
    } finally {
      await compose.close();
    }
  } finally {
    await source.close();
  }
});

it("fails a link whose path has no grant", async () => {
  const compose = await open({
    "denied.mori": document({ link: "%%link ../source.js\nvalue = value" }),
  });
  try {
    const nb = await compose.notebook("denied.mori");
    await nb.start();
    expect((await nb.run("link")).state).toMatchObject({ outcome: { kind: "failed" } });
  } finally {
    await compose.close();
  }
});
