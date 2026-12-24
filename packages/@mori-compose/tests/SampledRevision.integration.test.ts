/**
 * The revision a scratch sample is filed under, when the source's stream dropped while the
 * scratch run read the value.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Session from "@mori/clients/Session";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import { implementation as js } from "@mori/js/host";
import { Duration, Effect, Exit, Scope } from "effect";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import * as Sources from "../src/Sources.ts";
import * as Spool from "../src/Spool.ts";

it("refuses a sample whose start the stream never showed", async () => {
  const source = await serve(js, {
    "rates.js": cellFile("//")({ growth: "const growth = 2;" }),
  });
  onTestFinished(() => source.close());
  const directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-spool-"));
  onTestFinished(() => NodeFs.rm(directory, { recursive: true, force: true }));
  const scope = Scope.makeUnsafe();
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const spool = await Effect.runPromise(
    Spool.make({ directory }).pipe(Scope.provide(scope)),
  );
  const notebook = await source.notebook("rates.js");
  await notebook.start();
  await notebook.run("growth");
  const root = source.project?.root ?? source.root;
  const path = NodePath.join(root, "rates.js");
  const sources = new Sources.Sources(root, [
    {
      name: "source",
      engine: "js",
      url: source.url,
      token: source.token,
      paths: [path],
      operations: ["mori.value.read"],
    },
  ]);
  onTestFinished(() => sources.close());
  const resolved = await sources.resolve(path, () => {}, new AbortController().signal);
  if (resolved.status !== "resolved") {
    throw new Error(resolved.message);
  }
  const { session } = resolved.binding;
  await session.waitFor((state) => state.variables.size > 0);
  const runtime = session.state.runtime?.id ?? null;
  let shown: Session.NotebookState = session.state;
  const listeners = new Set<() => void>();
  vi.spyOn(session, "state", "get").mockImplementation(() => shown);
  vi.spyOn(session, "subscribe").mockImplementation((listener) => {
    const call = () => listener(shown, null);
    listeners.add(call);
    return () => listeners.delete(call);
  });
  // The scratch run reads 2. The connection drops, the source binds growth again, and the
  // snapshot of the next connection shows both at once.
  vi.spyOn(session.client, "execute").mockImplementation(async () => {
    const incoming = NodePath.join(directory, "incoming");
    const [own] = await NodeFs.readdir(incoming);
    const file = `${"0".repeat(32)}.part`;
    await NodeFs.writeFile(NodePath.join(incoming, own ?? "", file), "2");
    const at = Protocol.Schemas.Timestamp.make(new Date().toISOString());
    const run = Ids.run();
    const execution = Ids.execution();
    const completed = {
      status: "completed" as const,
      started_at: at,
      completed_at: at,
      outcome: { kind: "succeeded" as const },
    };
    const record = {
      id: run,
      notebook_id: Protocol.Schemas.NotebookId.make(notebook.id),
      runtime_id: Protocol.Schemas.RuntimeId.make(runtime ?? ""),
      origin: { kind: "code" as const, code: "" },
      created_at: at,
      state: completed,
    };
    const [first] = [...shown.executions.values()];
    const [variable] = [...shown.variables.values()];
    if (first === undefined || variable === undefined) {
      throw new Error("The source bound nothing");
    }
    const again = Ids.execution();
    const receipt = {
      mori: "receipt",
      version: 1,
      name: "growth",
      encoding: "json",
      file,
      bytes: 1,
      sha256: NodeCrypto.createHash("sha256").update("2").digest("hex"),
    };
    const item = Ids.item();
    shown = {
      ...shown,
      runs: new Map(shown.runs).set(run, record),
      executions: new Map(shown.executions)
        .set(again, { ...first, id: again })
        .set(execution, {
          ...first,
          id: execution,
          run_id: run,
          cell_id: null,
          state: { ...completed, depends_on: {} },
        }),
      variables: new Map([
        [
          variable.id,
          {
            ...variable,
            execution_id: again,
            revision: { execution_id: again, update: 0 },
          },
        ],
      ]),
      outputs: new Map(shown.outputs).set(item, {
        id: item,
        execution_id: execution,
        media: { mimetype: "application/json", data: JSON.stringify(receipt) },
      }),
    };
    for (const listener of listeners) {
      listener();
    }
    return { ok: true, status: 202, requestId: null, data: record };
  });

  const taken = await Effect.runPromise(
    Sources.take(
      { ...resolved.binding, read: "sampler" },
      {
        name: "growth",
        local: "rate",
        spool,
        owner: "sample",
        reader: { notebook: "reader", patience: Duration.seconds(5) },
      },
    ).pipe(Effect.flip),
  );
  expect(taken).toMatchObject({ kind: "moved" });
});
