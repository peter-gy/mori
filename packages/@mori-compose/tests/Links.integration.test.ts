import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { open as openJs, notebookFile } from "../../@mori-js/tests/host.ts";
import { document, open } from "./host.ts";

it("samples a custom source and queues its reader when the source changes", async () => {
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
          link: "%%link pricing:" + path + "\nrate = growth",
          total: "%%js\nconst total = rate * 2;",
          slow: "%%js\nawait new Promise(resolve=>setTimeout(resolve,750));",
        }),
      },
      {
        grants: [
          {
            name: "source",
            engine: "pricing",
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
            s.links?.links.link?.names.rate?.state === "held" &&
            [...s.variables.values()].some(
              (v) => v.name === "total" && v.preview === "4",
            ),
        );
        const sourceRevision =
          before.links?.links.link?.names.rate?.samples[0]?.source_revision;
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
          (s) => s.links?.links.link?.names.rate?.state === "pending",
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
        await sourceNotebook.replace("growth", "const replacement = 3;");
        await sourceNotebook.run("growth");
        const missing = await session.waitFor(
          (s) => s.links?.links.link?.names.rate?.state === "unbound",
        );
        expect(
          [...missing.variables.values()].some((variable) => variable.name === "rate"),
        ).toBe(false);
        await sourceNotebook.client.stop();
        await session.waitFor(
          (s) => s.links?.links.link?.names.rate?.state === "ended",
        );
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

it("runs a link again once its source binds the name it reads", async () => {
  const source = await openJs({
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  try {
    const path = Path.join(source.project?.root ?? source.root, "rates.js");
    const compose = await open(
      {
        "linked.mori": document({
          link: "%%link js:" + path + "\nrate = growth",
          total: "%%js\nconst total = rate * 2;",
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
        expect((await nb.run("link")).state).toMatchObject({
          outcome: { kind: "failed" },
        });
        const waiting = await session.waitFor(
          (s) => s.links?.links.link?.names.rate?.state === "unbound",
        );
        const failure = [...waiting.executions.values()].find(
          (execution) => execution.cell_id === "link",
        )?.state;
        expect(failure).toMatchObject({
          outcome: {
            kind: "failed",
            error: {
              message: "rates.js does not bind growth yet. Run rates.js to bind it.",
            },
          },
        });

        const sourceNotebook = await source.notebook("rates.js");
        await sourceNotebook.start();
        await sourceNotebook.run("growth");
        await session.waitFor((s) =>
          [...s.variables.values()].some(
            (v) => v.name === "total" && v.preview === "4",
          ),
        );
        expect(session.state.links?.links.link?.names.rate?.state).toBe("held");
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

it("runs a composite on its own host for a name the link reads", async () => {
  const compose = await open({
    "rates.mori": document({
      base: "%%sql\nbase = 2",
      rate: "%%js\nconst rate = base * 3;",
    }),
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      total: "%%js\nconst total = rate * 2;",
    }),
  });
  try {
    const nb = await compose.notebook("reader.mori");
    await nb.start();
    expect((await nb.run("link")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const session = new Session.NotebookSession(
      Session.connect({ url: compose.client.url, token: "compose" }).notebook(nb.id),
    );
    try {
      await session.waitFor((s) =>
        [...s.variables.values()].some((v) => v.name === "total" && v.preview === "12"),
      );
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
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

it("requires an edited link to accept a different source document after reopening the composite", async () => {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-link-site-"));
  const source = await openJs({
    "source.js": notebookFile({ rate: "const rate = 5;" }),
  });
  try {
    const src = await source.notebook("source.js");
    await src.start();
    await src.run("rate");
    const path = Path.join(source.project?.root ?? source.root, "source.js");
    const code = "%%link " + path + "\nrate = rate";
    const options = {
      root,
      grants: [
        {
          name: "source",
          engine: "js" as const,
          url: source.url,
          token: "js",
          paths: [path],
          operations: ["mori.value.read" as const],
        },
      ],
    };
    const initial = await open({ "link.mori": document({ link: code }) }, options);
    try {
      const nb = await initial.notebook("link.mori");
      await nb.start();
      expect((await nb.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect((await nb.client.save()).ok).toBe(true);
    } finally {
      await initial.close();
    }
    await src.replace("rate", "const rate = 8;");
    await src.run("rate");
    const reopened = await open({}, options);
    try {
      const nb = await reopened.notebook("link.mori");
      await nb.start();
      const session = new Session.NotebookSession(
        Session.connect({ url: reopened.client.url, token: "compose" }).notebook(nb.id),
      );
      try {
        await session.ready;
        expect((await nb.run("link")).state).toMatchObject({
          outcome: { kind: "failed" },
        });
        await session.waitFor((s) => s.links?.links.link?.status === "replaced");
        await nb.replace("link", code + " # confirmed");
        expect((await nb.run("link")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        await session.waitFor((s) => s.links?.links.link?.names.rate?.state === "held");
      } finally {
        session.close();
      }
    } finally {
      await reopened.close();
    }
  } finally {
    await source.close();
    await Fs.rm(root, { recursive: true, force: true });
  }
});
