import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import { Effect } from "effect";
import { expect, it, vi } from "vite-plus/test";
import { implementation as js } from "@mori/js/host";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import { document, open } from "./host.ts";

const notebookFile = cellFile("//");

it("samples a custom source and queues its reader when the source changes", async () => {
  const source = await serve(js, {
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
            token: source.token,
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
  const source = await serve(js, {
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
            token: source.token,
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

/** A JavaScript cell defining `name` as `value` after keeping its engine busy for `ms`. */
const slow = (name: string, value: string, ms: number) =>
  `%%js\nconst ${name} = (() => {\n  const until = Date.now() + ${ms};\n  while (Date.now() < until) {}\n  return ${value};\n})();`;

/** Resolves once `notebook` on `compose` has a run that has not completed. */
async function running(compose: Awaited<ReturnType<typeof open>>, notebook: string) {
  const session = new Session.NotebookSession(
    Session.connect({ url: compose.client.url, token: "compose" }).notebook(notebook),
  );
  try {
    await session.waitFor((state) =>
      [...state.runs.values()].some((run) => run.state.status !== "completed"),
    );
  } finally {
    session.close();
  }
}

it("waits for a linked composite's run in progress before a subset run reads it", async () => {
  // An agent ran members.mori and, at once, a cell of checkout.mori downstream of its
  // link, which read members.mori mid-run and failed.
  const compose = await open({
    "rates.mori": document({
      base: "%%sql\nbase = 2",
      rate: slow("rate", "base * 3", 1500),
    }),
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      total: "%%js\nconst total = rate * 2;",
    }),
  });
  try {
    const rates = await compose.notebook("rates.mori");
    const reader = await compose.notebook("reader.mori");
    await rates.start();
    await reader.start();
    const source = rates.run("rate");
    await running(compose, rates.id);
    const read = await reader.run("total");
    expect(read.state).toMatchObject({ outcome: { kind: "succeeded" } });
    expect((await source).state).toMatchObject({ outcome: { kind: "succeeded" } });
  } finally {
    await compose.close();
  }
});

it("runs a source once when two composites need the same name from it", async () => {
  const reader = document({ link: "%%link ./rates.mori\nrate = rate" });
  const compose = await open({
    "rates.mori": document({ rate: slow("rate", "2", 500) }),
    "left.mori": reader,
    "right.mori": reader,
  });
  try {
    const rates = await compose.notebook("rates.mori");
    const left = await compose.notebook("left.mori");
    const right = await compose.notebook("right.mori");
    await rates.start();
    await left.start();
    await right.start();
    const session = new Session.NotebookSession(
      Session.connect({ url: compose.client.url, token: "compose" }).notebook(rates.id),
    );
    const admitted = new Set<string>();
    session.subscribe(() => {
      const { state } = session;
      for (const id of state.runs.keys()) {
        admitted.add(id);
      }
    });
    // The source takes a while to admit a run, so both readers find it idle.
    const admit = compose.host.run;
    const admissions = vi
      .spyOn(compose.host, "run")
      .mockImplementation((request) =>
        request.notebookId === rates.id
          ? Effect.delay(admit(request), "500 millis")
          : admit(request),
      );
    try {
      await session.ready;
      const runs = await Promise.all([left.run("link"), right.run("link")]);
      expect(runs.map((run) => run.state)).toMatchObject([
        { outcome: { kind: "succeeded" } },
        { outcome: { kind: "succeeded" } },
      ]);
      expect(admitted.size).toBe(1);
    } finally {
      admissions.mockRestore();
      session.close();
    }
  } finally {
    await compose.close();
  }
});

const shows = (name: string, preview: string) => (state: Session.NotebookState) =>
  [...state.variables.values()].some(
    (variable) => variable.name === name && variable.preview === preview,
  );

it("runs a reader once for two samples that arrive before its run begins", async () => {
  const compose = await open({
    "rates.mori": document({ rate: "%%js\nconst rate = 1;" }),
    "reader.mori": document({
      link: "%%link ./rates.mori\nrate = rate",
      total: "%%js\nconst total = rate * 2;",
      busy: "%%js\nawait new Promise((resolve) => setTimeout(resolve, 4000));",
    }),
  });
  try {
    const rates = await compose.notebook("rates.mori");
    const reader = await compose.notebook("reader.mori");
    await rates.start();
    await rates.run("rate");
    await reader.start();
    const session = new Session.NotebookSession(
      Session.connect({ url: compose.client.url, token: "compose" }).notebook(
        reader.id,
      ),
    );
    try {
      await session.ready;
      await reader.run("link");
      await session.waitFor(shows("total", "2"));
      const busy = reader.run("busy");
      const scheduled = new Set<string>();
      session.subscribe(() => {
        const { state } = session;
        for (const run of state.runs.values()) {
          if (run.origin.kind === "runtime" && run.state.status !== "completed") {
            scheduled.add(run.id);
          }
        }
      });
      await rates.replace("rate", "%%js\nconst rate = 2;");
      await rates.run("rate");
      await session.waitFor(shows("rate", "2"));
      await rates.replace("rate", "%%js\nconst rate = 3;");
      await rates.run("rate");
      await session.waitFor(shows("rate", "3"));
      expect((await busy).state.status).toBe("completed");
      await session.waitFor(shows("total", "6"));
      await new Promise((resolve) => {
        setTimeout(resolve, 500);
      });
      expect(scheduled.size).toBe(1);
    } finally {
      session.close();
    }
  } finally {
    await compose.close();
  }
});

it("lets two composites that link each other run at once", async () => {
  const compose = await open({
    "left.mori": document({
      x: slow("x", "1", 500),
      link: "%%link ./right.mori\ny = y",
      sum: "%%js\nconst sum = x + y;",
    }),
    "right.mori": document({
      y: slow("y", "2", 500),
      link: "%%link ./left.mori\nx = x",
      sum: "%%js\nconst sum = x + y;",
    }),
  });
  try {
    const left = await compose.notebook("left.mori");
    const right = await compose.notebook("right.mori");
    await left.start();
    await right.start();
    const runs = await Promise.all([left.run("sum"), right.run("sum")]);
    expect(runs.map((run) => run.state.status)).toEqual(["completed", "completed"]);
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

it("reads what its source holds now after the composite was reopened, and leaves the document as it was", async () => {
  const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-link-site-"));
  const source = await serve(js, {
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
          token: source.token,
          paths: [path],
          operations: ["mori.value.read" as const],
        },
      ],
    };
    const text = document({ link: code });
    const initial = await open({ "link.mori": text }, options);
    try {
      const nb = await initial.notebook("link.mori");
      await nb.start();
      expect((await nb.run("link")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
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
        const before = session.state.document;
        expect(before?.saved_etag).toBe(before?.etag);
        expect((await nb.run("link")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const { links } = await session.waitFor(
          (s) => s.links?.links.link?.names.rate?.state === "held",
        );
        expect(links?.links.link).toMatchObject({
          status: "resolved",
          notebook: { id: src.id },
        });
        expect(
          [...session.state.variables.values()].map(({ name, preview }) => [
            name,
            preview,
          ]),
        ).toEqual([["rate", "8"]]);
        // Running a link is no edit: the document stays the one that was saved.
        expect(session.state.document).toEqual(before);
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
