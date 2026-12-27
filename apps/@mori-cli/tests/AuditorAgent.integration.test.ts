import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as AuditorAgent from "../src/AuditorAgent.ts";
import * as Freshness from "@mori/clients/Freshness";
import * as Session from "@mori/clients/Session";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import { notebookId, serve, token } from "@mori/clients/testing/Served";
import type { Served } from "@mori/clients/testing/Served";

const cleanup: Array<() => void | Promise<void>> = [];

/** The document order as plain strings, for comparing with literal ids. */
const order = (state: Session.NotebookState): ReadonlyArray<string> =>
  state.document?.order ?? [];

afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) {
    await step();
  }
});

/** A host with a person's browser attached and a runtime started. */
async function collaborate(
  cells: ReadonlyArray<readonly [string, string]>,
  language = "python",
) {
  const served: Served = await serve(cells, {
    mock: { syntax: { engine: "mock", language, describe: MarimoSyntax.describe } },
  });
  cleanup.push(() => served.close());

  const human = new Session.NotebookSession(
    Session.connect({
      url: served.url,
      token,
      attachment: { kind: "browser", name: "Ada's browser" },
    }).notebook(notebookId),
  );

  cleanup.push(() => human.close());
  await human.ready;
  expect((await human.client.start()).ok).toBe(true);
  await human.waitFor((state) => state.runtime?.state.status === "ready");

  return { served, human };
}

const options = (served: Served): AuditorAgent.Options => ({
  url: served.url,
  token,
  notebookId,
  timeout: 5000,
});

describe("audit", () => {
  it("publishes the report without editing the document by default", async () => {
    const { served, human } = await collaborate([["a", "let x = 1"]]);
    const before = human.state.document?.etag;
    const report = await Effect.runPromise(AuditorAgent.audit(options(served)));
    const state = await human.waitFor((current) =>
      current.custom.some((event) => event.type === AuditorAgent.eventType),
    );

    expect(report.summary).toBeNull();
    expect(state.document?.etag).toBe(before);
    expect(order(state)).toEqual(["a"]);
  });

  it("runs stale cells, records their lineage, writes the summary, and tells everyone", async () => {
    const { served, human } = await collaborate([
      ["load", "let orders = 3"],
      ["total", "use orders\nshow 9"],
    ]);

    const kinds = new Set<string>();
    human.subscribe(() => {
      const { state } = human;
      for (const attachment of state.attachments.values()) {
        kinds.add(`${attachment.kind}:${attachment.name}`);
      }
    });

    const heard = human.waitFor((state) =>
      state.custom.some((event) => event.type === AuditorAgent.eventType),
    );

    const report = await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), patch: true }),
    );

    expect(kinds).toEqual(new Set(["browser:Ada's browser", "agent:mori-auditor"]));
    expect(report.run).toMatchObject({
      cells: ["load", "total"],
      outcome: "succeeded",
    });
    expect(report.stale).toEqual([]);
    expect(report.roots).toEqual(["load"]);
    expect(report.leaves).toEqual(["total"]);
    expect(report.cells.map((cell) => cell.freshness)).toEqual(["current", "current"]);

    const state = await human.waitFor((current) => current.cells.has("mori_audit"));
    const loaded = Freshness.cellExecutions(state.executions).current.get("load")!;
    expect(report.lineage.total).toEqual({
      orders: { execution_id: loaded.id, update: 0 },
    });
    expect(report.summary).toMatchObject({ cell_id: "mori_audit", attempts: 1 });
    const summary = state.cells.get("mori_audit")?.code ?? "";
    expect(summary).toContain("_mo.md(");
    expect(summary).toContain("| `total` | current |");

    const event = (await heard).custom.find(
      (item) => item.type === AuditorAgent.eventType,
    )!;

    const decoded = AuditorAgent.decodeReport(event.data);
    expect(decoded._tag).toBe("Some");
    expect(decoded._tag === "Some" && decoded.value).toEqual(report);

    // The auditor detaches once it is done.
    const alone = await human.waitFor((current) => current.attachments.size === 1);
    expect([...alone.attachments.values()][0]?.kind).toBe("browser");
  });

  it("leaves a document without a supported summary syntax unchanged", async () => {
    const { served, human } = await collaborate([["a", "let x = 1"]], "javascript");
    const before = human.state.document?.etag;
    const result = await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), patch: true }),
    );

    expect(result.summary).toBeNull();
    expect(result.cells.map((cell) => cell.id)).toEqual(["a"]);
    await human.waitFor((state) =>
      state.custom.some((event) => event.type === AuditorAgent.eventType),
    );
    expect(human.state.document?.etag).toBe(before);
  });

  it("reports outdated cells and diagnostics without running when told not to", async () => {
    const { served, human } = await collaborate([
      ["a", "let x = 1"],
      ["b", "use x"],
    ]);

    const run = await human.client.run({ cells: [{ id: "a" }, { id: "b" }] });

    if (!run.ok) {
      throw new Error(run.problem.title);
    }
    await human.settled(run.data.id);
    await human.client.edit([
      { kind: "replace_cell", base_etag: "*", cell: { id: "a", code: "let x = 2" } },
    ]);
    await human.waitFor(
      (state) =>
        Session.analysis(state)?.cells.a !== undefined &&
        state.cells.get("a")?.code === "let x = 2",
    );

    const report = await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), run: false, emit: false }),
    );

    expect(report.run).toBeNull();
    expect(report.stale).toEqual(["a", "b"]);
    expect(report.outdated).toEqual([
      { id: "a", reason: "edited", detail: "Cell a changed since it ran" },
      {
        id: "b",
        reason: "edited",
        detail: expect.stringContaining("x comes from cell a"),
      },
    ]);
  });
});

describe("run order", () => {
  it("runs stale cells parents first, whatever the document order", async () => {
    const { served } = await collaborate([
      ["total", "use orders\nshow 9"],
      ["load", "let orders = 3"],
    ]);

    const report = await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), emit: false }),
    );

    expect(report.run?.cells).toEqual(["load", "total"]);
    expect(report.stale).toEqual([]);
    expect(report.cells.map((cell) => cell.freshness)).toEqual(["current", "current"]);
  });

  it("runs readers a run left outdated in a further pass", async () => {
    const { served, human } = await collaborate([
      ["load", "let orders = 3"],
      ["total", "use orders\nshow 9"],
    ]);

    // total ran while orders was unbound, so it is current and only load is stale.
    const first = await human.client.run({ cells: [{ id: "total" }] });

    if (!first.ok) {
      throw new Error(first.problem.title);
    }
    await human.settled(first.data.id);

    const before = await Effect.runPromise(
      AuditorAgent.audit({
        ...options(served),
        run: false,
        patch: false,
        emit: false,
      }),
    );

    expect(before.stale).toEqual(["load"]);

    // Running load binds orders, which outdates total, so a second pass runs it.
    const report = await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), emit: false }),
    );

    expect(report.run?.cells).toEqual(["load", "total"]);
    expect(report.run?.outcome).toBe("succeeded");
    expect(report.stale).toEqual([]);
  });
});

describe("concurrent edits", () => {
  it("rebases the new summary cell onto a cell a person added meanwhile", async () => {
    const { served, human } = await collaborate([["a", "let x = 1"]]);

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const auditor = yield* AuditorAgent.make({ ...options(served), patch: true });
        const findings = yield* auditor.inspect;

        // The person adds a cell after the auditor read the document.
        const added = yield* Effect.promise(() =>
          human.client.edit([
            { kind: "create_cell", cell: { id: "h", code: "use x" } },
          ]),
        );

        expect(added.ok).toBe(true);

        return yield* auditor.patch(findings, AuditorAgent.report(findings));
      }).pipe(Effect.scoped),
    );

    expect(result.summary?.attempts).toBe(2);
    expect(result.summary?.bases[0]).not.toBe(result.summary?.bases[1]);

    const state = await human.waitFor((current) =>
      order(current).includes("mori_audit"),
    );

    expect(state.document?.order).toEqual(["a", "h", "mori_audit"]);
    expect(state.cells.get("h")?.code).toBe("use x");
    // The summary describes the revision it was written on, with the person's cell.
    expect(result.document_etag).toBe(result.summary?.bases[1]);
    expect(result.cells.map((cell) => cell.id)).toEqual(["a", "h"]);
    const summary = state.cells.get("mori_audit")?.code ?? "";
    expect(summary).toContain(`Audited revision \`${result.summary?.bases[1]}\``);
    expect(summary).toContain("| `h` | unexecuted |");
  });

  it("preserves a person's edit of the summary cell", async () => {
    const { served, human } = await collaborate([["a", "let x = 1"]]);
    await Effect.runPromise(
      AuditorAgent.audit({ ...options(served), patch: true, run: false, emit: false }),
    );
    await human.waitFor((state) => order(state).includes("mori_audit"));

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const auditor = yield* AuditorAgent.make({ ...options(served), patch: true });
        const findings = yield* auditor.inspect;

        const edited = yield* Effect.promise(() =>
          human.client.edit([
            {
              kind: "replace_cell",
              base_etag: findings.state.cells.get("mori_audit")!.etag,
              cell: { id: "mori_audit", code: MarimoSyntax.markdown("Ada's notes") },
            },
          ]),
        );

        expect(edited.ok).toBe(true);

        return yield* auditor.patch(findings, AuditorAgent.report(findings));
      }).pipe(Effect.scoped),
    );

    expect(result.summary).toBeNull();
    const state = await human.waitFor(
      (current) =>
        current.cells.get("mori_audit")?.code === MarimoSyntax.markdown("Ada's notes"),
    );
    expect(state.document?.order).toEqual(["a", "mori_audit"]);
  });

  it("leaves a summary id that another client claimed after the audit", async () => {
    const { served, human } = await collaborate([["a", "let x = 1"]]);
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const auditor = yield* AuditorAgent.make({ ...options(served), patch: true });
        const findings = yield* auditor.inspect;
        const added = yield* Effect.promise(() =>
          human.client.edit([
            { kind: "create_cell", cell: { id: "mori_audit", code: "notes" } },
          ]),
        );
        expect(added.ok).toBe(true);
        return yield* auditor.patch(findings, AuditorAgent.report(findings));
      }).pipe(Effect.scoped),
    );

    expect(result.summary).toBeNull();
    const state = await human.waitFor((current) => current.cells.has("mori_audit"));
    expect(state.cells.get("mori_audit")?.code).toBe("notes");
  });
});
