import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Session from "@mori/clients/Session";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Exit, Scope } from "effect";
import { Marimo } from "../src/index.ts";
import type { ComposeHost } from "../src/index.ts";
import * as Sources from "../src/Sources.ts";
import * as Spool from "../src/Spool.ts";
import { document, open, until } from "./host.ts";

/**
 * A marimo checkout at the revision mori vendors. The source is a stock `marimo edit`
 * started from it, so these cases run only where one is configured.
 */
const checkout = process.env["MARIMO_CHECKOUT"];
const live = describe.skipIf(checkout === undefined);

const notebook = (rate: number) => `import marimo

app = marimo.App()


@app.cell
def _():
    rate = ${rate}
    return (rate,)


if __name__ == "__main__":
    app.run()
`;

const preview = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((variable) => variable.name === name)?.preview;

/** Serves `rates.py` from a stock marimo and starts it with `rate` bound. */
async function source(scope: Scope.Closeable) {
  const root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-sampler-")),
  );
  await NodeFs.writeFile(NodePath.join(root, "rates.py"), notebook(4));
  const server = await Effect.runPromise(
    Marimo.serve({
      checkout: checkout ?? "",
      notebooks: root,
      state: NodePath.join(root, ".state"),
    }).pipe(Scope.provide(scope)),
  );
  const host = new Session.HostSession(
    Session.connect({ url: server.url, token: server.token }),
  );
  const catalog = await host.waitFor(
    (s) =>
      s.phase === "live" &&
      [...s.notebooks.values()].some((entry) => entry.path === "rates.py"),
    60_000,
  );
  const entry = [...catalog.notebooks.values()].find((nb) => nb.path === "rates.py");
  const rates = host.notebook(entry?.id ?? "");
  await rates.ready;
  const started = await rates.client.start();
  if (!started.ok) {
    throw new Error(started.problem.title);
  }
  await rates.waitFor((s) => s.runtime?.state.status === "ready", 60_000);
  /** Runs the cell at `etag`, or at the etag the stream last showed. */
  const run = async (etag?: string) => {
    const [cell] = Session.cells(rates.state);
    const submitted = await rates.client.run({
      cells: [{ id: cell?.id ?? "", etag: etag ?? cell?.etag }],
    });
    if (!submitted.ok) {
      throw new Error(submitted.problem.title);
    }
    return rates.settled(submitted.data.id, 60_000);
  };
  await run();
  /** Gives the source's cell other code and runs it. */
  const bind = async (code: string) => {
    const [cell] = Session.cells(rates.state);
    const id = cell?.id ?? "";
    const edited = await rates.client.edit([
      {
        kind: "replace_cell",
        cell: {
          id,
          code,
          name: "_",
          config: {
            column: null,
            disabled: false,
            hide_code: false,
            expand_output: false,
          },
        },
        base_etag: cell?.etag ?? "",
      },
    ]);
    if (!edited.ok) {
      throw new Error(edited.problem.title);
    }
    // The stream may not show the edit yet, so run the etag the edit returned.
    await run(edited.data.cells[id]?.etag);
  };
  const grant = (operations: ComposeHost.Grant["operations"]): ComposeHost.Grant => ({
    name: "marimo",
    engine: "python",
    url: server.url,
    token: server.token,
    paths: [NodePath.join(root, "rates.py")],
    operations,
  });
  return { root, host, rates, bind, grant, path: NodePath.join(root, "rates.py") };
}

live("the stock marimo sampler", () => {
  it("samples a stock marimo notebook through a visible scratch run under runtime.execute", async () => {
    const scope = Scope.makeUnsafe();
    try {
      const marimo = await source(scope);
      try {
        const linked = document({
          link: "%%link python:" + marimo.path + "\nlevel = rate",
          total: "%%js\nconst total = level * 2;",
        });
        const compose = await open(
          { "linked.mori": linked },
          { grants: [marimo.grant(["runtime.execute"])] },
        );
        try {
          const nb = await compose.notebook("linked.mori");
          const session = new Session.NotebookSession(
            Session.connect({ url: compose.client.url, token: "compose" }).notebook(
              nb.id,
            ),
          );
          try {
            await session.ready;
            await nb.start();
            expect((await nb.run("link")).state).toMatchObject({
              outcome: { kind: "succeeded" },
            });
            const held = await session.waitFor(
              (s) =>
                preview(s, "total") === "8" &&
                s.links?.links.link?.names.level?.state === "held",
              30_000,
            );
            const rate = [...marimo.rates.state.variables.values()].find(
              (variable) => variable.name === "rate",
            );
            const [sample] = held.links?.links.link?.names.level?.samples ?? [];
            expect(held.links?.links.link).toMatchObject({
              grant: "marimo",
              status: "resolved",
              notebook: { path: "rates.py" },
            });
            expect(sample).toMatchObject({
              capture: "sample",
              source_revision: rate?.revision,
              digest: expect.stringMatching(/^[0-9a-f]{64}$/),
            });
            expect(Number.isFinite(Date.parse(sample?.captured_at ?? ""))).toBe(true);
            // The sampler ran as scratch code the source's own clients can see.
            expect(
              [...marimo.rates.state.runs.values()].some(
                (run) => run.origin.kind === "code",
              ),
            ).toBe(true);

            // A new source revision becomes a new sample, and autorun carries it on.
            await marimo.bind("rate = 5");
            const updated = await session.waitFor(
              (s) => preview(s, "total") === "10",
              30_000,
            );
            expect(
              updated.links?.links.link?.names.level?.samples.at(-1)?.local_revision
                .update,
            ).toBe(1);
          } finally {
            session.close();
          }
        } finally {
          await compose.close();
        }
      } finally {
        marimo.rates.close();
        marimo.host.close();
        await NodeFs.rm(marimo.root, { recursive: true, force: true });
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  }, 180_000);

  it("goes on with the other names when one holds a value that cannot leave", async () => {
    const scope = Scope.makeUnsafe();
    try {
      const marimo = await source(scope);
      const compose = await open(
        {
          "linked.mori": document({
            link: "%%link python:" + marimo.path + "\nlevel = rate\nnote = label",
            total: "%%js\nconst total = level * 2;",
          }),
        },
        { grants: [marimo.grant(["runtime.execute"])] },
      );
      try {
        await marimo.bind('rate = 4\nlabel = "four"');
        const nb = await compose.notebook("linked.mori");
        const session = new Session.NotebookSession(
          Session.connect({ url: compose.client.url, token: "compose" }).notebook(
            nb.id,
          ),
        );
        try {
          await session.ready;
          await nb.start();
          await nb.run("link");
          await session.waitFor((s) => preview(s, "total") === "8", 30_000);

          await marimo.bind("rate = 5\nlabel = object()");
          // The name keeps the value it had, and the link says why.
          const moved = await session.waitFor(
            (s) =>
              preview(s, "total") === "10" &&
              s.links?.links.link?.message?.includes("JSON cannot carry") === true,
            30_000,
          );

          expect(preview(moved, "note")).toContain("four");
          expect(moved.links?.links.link?.names).toMatchObject({
            level: { state: "held" },
            note: { state: "disconnected" },
          });
        } finally {
          session.close();
        }
      } finally {
        await compose.close();
        marimo.rates.close();
        marimo.host.close();
        await NodeFs.rm(marimo.root, { recursive: true, force: true });
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  }, 180_000);

  it("releases each scratch directory after success, refusal, and cancellation", async () => {
    const scope = Scope.makeUnsafe();
    try {
      const marimo = await source(scope);
      const sources = new Sources.Sources(marimo.root, [
        marimo.grant(["runtime.execute"]),
      ]);
      try {
        const directory = NodePath.join(marimo.root, ".spool");
        const spool = await Effect.runPromise(Spool.make({ directory, budget: 1 }));
        const entries = () => NodeFs.readdir(NodePath.join(directory, "incoming"));
        const baseline = await entries();
        const resolved = await sources.resolve(
          marimo.path,
          () => {},
          new AbortController().signal,
        );
        if (resolved.status !== "resolved") {
          throw new Error(resolved.message);
        }
        const take = Sources.take(resolved.binding, {
          name: "rate",
          local: "level",
          spool,
          owner: "sample",
          reader: { notebook: "reader", patience: Duration.seconds(30) },
        });
        await Effect.runPromise(take);
        expect(await entries()).toEqual(baseline);
        // The retained one-byte sample leaves no room for another scratch run to write.
        await expect(Effect.runPromise(take)).rejects.toThrow(/budget/);
        expect(await entries()).toEqual(baseline);
        await Effect.runPromise(spool.release("sample"));

        const resume = NodePath.join(marimo.root, ".resume");
        const blocked = await marimo.rates.client.execute({
          code: `import pathlib, time\nwhile not pathlib.Path(${JSON.stringify(resume)}).exists():\n    time.sleep(0.05)`,
        });
        if (!blocked.ok) {
          throw new Error(blocked.problem.title);
        }
        const controller = new AbortController();
        const cancelled = Effect.runPromiseExit(take, { signal: controller.signal });
        try {
          await until(async () => (await entries()).length === baseline.length + 1);
        } finally {
          controller.abort();
          await NodeFs.writeFile(resume, "");
        }
        expect(Exit.hasInterrupts(await cancelled)).toBe(true);
        await marimo.rates.settled(blocked.data.id);
        expect(await entries()).toEqual(baseline);
        expect(spool.resident()).toBe(0);
      } finally {
        sources.close();
        marimo.rates.close();
        marimo.host.close();
        await NodeFs.rm(marimo.root, { recursive: true, force: true });
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  }, 120_000);

  it("refuses a stock marimo source without the runtime.execute grant", async () => {
    const scope = Scope.makeUnsafe();
    try {
      const marimo = await source(scope);
      try {
        const compose = await open(
          {
            "linked.mori": document({
              link: "%%link python:" + marimo.path + "\nrate = rate",
            }),
          },
          { grants: [marimo.grant(["mori.value.read"])] },
        );
        try {
          const nb = await compose.notebook("linked.mori");
          await nb.start();
          expect((await nb.run("link")).state).toMatchObject({
            outcome: { kind: "failed" },
          });
          expect(
            [...marimo.rates.state.runs.values()].some(
              (run) => run.origin.kind === "code",
            ),
          ).toBe(false);
        } finally {
          await compose.close();
        }
      } finally {
        marimo.rates.close();
        marimo.host.close();
        await NodeFs.rm(marimo.root, { recursive: true, force: true });
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  }, 180_000);
});
