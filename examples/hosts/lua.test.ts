import * as NodeFs from "node:fs/promises";
import { LuaFactory } from "wasmoon";
import { expect, it } from "@effect/vitest";
import { serveHost } from "@mori/cli/Serve";
import * as Session from "@mori/clients/Session";
import * as Syntax from "@mori/protocol/Syntax";
import { Effect, Exit, Scope } from "effect";
import { layer } from "./lua.ts";

it.each([
  {
    file: "physics.lua",
    input: "gravity",
    initial: 240,
    value: 500,
    title: "Bouncing ball at gravity 500",
  },
  {
    file: "level.lua",
    input: "width",
    initial: 160,
    value: 250,
    title: "Landing platform, 250 units wide",
  },
])(
  "changes $input in the running $file scene and exposes its new revision",
  async ({ file, input, initial, value, title }) => {
    const scope = Scope.makeUnsafe();
    try {
      const served = await Effect.runPromise(
        serveHost({ host: layer, port: 0, discovery: false }).pipe(
          Scope.provide(scope),
        ),
      );
      const client = Session.connect({ url: served.api, token: served.token });
      const host = new Session.HostSession(client);
      try {
        const record = [...(await host.ready).notebooks.values()].find(
          (item) => item.name === file,
        );
        if (!record) {
          throw new Error("Scene missing from catalog");
        }
        const notebook = client.notebook(record.id);
        const session = new Session.NotebookSession(notebook);
        try {
          await session.ready;
          expect((await notebook.start()).ok).toBe(true);
          const ready = await session.waitFor((state) => state.bindings.has(input));
          const binding = ready.bindings.get(input);
          if (!binding) {
            throw new Error("Scene did not expose its binding");
          }
          expect(binding.value).toBe(initial);
          const run = await notebook.run({ cells: [{ id: "scene" }] });
          if (!run.ok) {
            throw new Error(run.problem.title);
          }
          expect((await session.settled(run.data.id)).state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const output = [...session.state.outputs.values()][0];
          expect(output.media?.mimetype).toBe("image/svg+xml");
          const commit = await notebook.commitBinding(input, {
            runtime_id: binding.runtime_id,
            revision: binding.revision,
            value,
          });
          expect(commit).toMatchObject({ ok: true, data: { value, revision: 1 } });
          const updated = await session.waitFor((state) =>
            [...state.variables.values()].some(
              (v) => v.name === input && v.revision.update === 1,
            ),
          );
          expect(updated.outputs.get(output.id)?.media?.data).toContain(title);
          expect(updated.runs.size).toBe(1);
          expect(updated.document?.etag).toBe(ready.document?.etag);
          const variable = [...updated.variables.values()].find(
            (v) => v.name === input,
          );
          if (!variable) {
            throw new Error("Input has no variable revision");
          }
          const response = await Effect.runPromise(
            notebook.readValue(input, variable.revision),
          );
          expect(await response.json()).toBe(value);

          const reconnected = new Session.NotebookSession(notebook);
          try {
            expect((await reconnected.ready).bindings.get(input)).toMatchObject({
              value,
              revision: 1,
              runtime_id: binding.runtime_id,
            });
          } finally {
            reconnected.close();
          }
          expect((await notebook.restart()).ok).toBe(true);
          const restarted = await session.waitFor(
            (state) =>
              state.runtime?.state.status === "ready" &&
              state.runtime.id !== binding.runtime_id &&
              state.bindings.has(input),
          );
          expect(restarted.bindings.get(input)?.value).toBe(initial);
          expect(
            await notebook.commitBinding(input, {
              runtime_id: binding.runtime_id,
              revision: 1,
              value,
            }),
          ).toMatchObject({ ok: false, status: 412 });
        } finally {
          session.close();
        }
      } finally {
        host.close();
      }
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  },
  30_000,
);

it("carries the ball's position and velocity through changes of gravity", async () => {
  const engine = await new LuaFactory().createEngine();
  try {
    const source = await NodeFs.readFile(
      new URL("./lua/physics.lua", import.meta.url),
      "utf8",
    );
    engine.doStringSync(source);
    for (const [seconds, gravity] of [
      [0.42, 500],
      [2.17, 40],
      [3.29, 800],
      [11.65, 240],
    ]) {
      const [y, v] = engine.global.call("position", seconds);
      engine.global.call("configure", "gravity", gravity, seconds);
      const [changedY, changedV] = engine.global.call("position", seconds);
      expect(changedY).toBeCloseTo(y, 8);
      expect(changedV).toBeCloseTo(v, 8);
      for (let tick = 0; tick < 120; tick++) {
        const [nextY] = engine.global.call("position", seconds + tick / 60);
        expect(nextY).toBeGreaterThanOrEqual(12 - 1e-8);
        expect(nextY).toBeLessThanOrEqual(148 + 1e-8);
      }
    }
  } finally {
    engine.global.close();
  }
});

it("declares scene literals that are not live inputs and keeps live values when an edited scene runs", async () => {
  const scope = Scope.makeUnsafe();
  try {
    const served = await Effect.runPromise(
      serveHost({ host: layer, port: 0, discovery: false }).pipe(Scope.provide(scope)),
    );
    const client = Session.connect({ url: served.api, token: served.token });
    const host = new Session.HostSession(client);
    try {
      const record = [...(await host.ready).notebooks.values()].find(
        (item) => item.name === "physics.lua",
      );
      if (!record) {
        throw new Error("Scene missing from catalog");
      }
      const notebook = client.notebook(record.id);
      const session = new Session.NotebookSession(notebook);
      try {
        const ready = await session.waitFor((state) => state.syntax !== null);
        const scene = ready.syntax?.cells.scene;
        expect(ready.syntax?.language).toBe("lua");
        expect(scene?.parameters).toEqual([
          {
            name: "floor",
            range: {
              start: { line: 2, character: 14 },
              end: { line: 2, character: 17 },
            },
            literal: { kind: "number", value: 160, integer: true },
          },
        ]);

        expect((await notebook.start()).ok).toBe(true);
        const started = await session.waitFor((state) => state.bindings.has("gravity"));
        const gravity = started.bindings.get("gravity")!;
        expect(
          await notebook.commitBinding("gravity", {
            runtime_id: gravity.runtime_id,
            revision: 0,
            value: 500,
          }),
        ).toMatchObject({ ok: true });

        const cell = started.cells.get("scene");
        const parameter = scene?.parameters[0];
        if (!cell?.code || !parameter) {
          throw new Error("The scene cell is missing");
        }
        const code = Syntax.rewrite(cell.code, parameter, 200);
        const edited = await notebook.edit([
          {
            kind: "replace_cell",
            base_etag: cell.etag,
            cell: { id: "scene", code: code! },
          },
        ]);
        expect(edited.ok).toBe(true);
        const run = await notebook.run({ cells: [{ id: "scene" }] });
        if (!run.ok) {
          throw new Error(run.problem.title);
        }
        expect((await session.settled(run.data.id)).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const output = [...session.state.outputs.values()].at(-1);
        expect(output?.media?.data).toContain("Bouncing ball at gravity 500");
        expect(session.state.bindings.get("gravity")).toMatchObject({
          value: 500,
          revision: 1,
        });
      } finally {
        session.close();
      }
    } finally {
      host.close();
    }
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}, 30_000);
