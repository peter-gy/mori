/**
 * Canvas writes against their model in `specs/CanvasWrites.tla.ts`: clients that write
 * the shared canvas at once all see their changes land.
 */
import { afterAll, describe, expect, it, vi } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import { Schemas } from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import { Arbitrary, Effect, Equal, Layer, Schema } from "effect";
import * as CanvasWrites from "../src/CanvasWrites.ts";

type Client = "a" | "b";
type Node = "n1" | "n2";

/** The patch a client sends when it drops `node` at a place that names the client. */
const move = (client: Client, node: Node): Canvas.Patch => ({
  positions: { [node]: { x: client === "a" ? 1 : 2, y: 0 } },
});

/** Which client's place a node holds in a canvas, as the model names values. */
const holder = (canvas: Canvas.Canvas, node: Node) => {
  const place = canvas.positions[node];
  const x = place !== undefined && Canvas.isPosition(place) ? place.x : undefined;
  return x === 1 ? "a" : x === 2 ? "b" : x === 3 ? "agent" : "start";
};

describe("two clients writing one canvas through a host", () => {
  const { backend } = MockBackend.make();
  const projectId = Schemas.ProjectId.make("p1");
  const app = Http.toWebHandler(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const host = yield* Host.Service;
          yield* host.addProject(
            {
              id: projectId,
              name: "Canvas",
              root: null,
              status: "indexed",
              message: null,
              operations: [],
            },
            { backend },
          );
          yield* host.registerNotebook({
            projectId,
            id: Schemas.NotebookId.make("n1"),
            name: "Shared",
            cells: [{ id: Schemas.CellId.make("c1"), code: "1" }],
            backend,
          });
        }),
      ),
      Host.layer(),
    ),
    { token: "secret" },
  );
  afterAll(() => app.dispose());
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init);
    request.headers.set("host", "127.0.0.1:2718");
    return app.handler(request, { remoteAddress: "127.0.0.1", localPort: 2718 });
  };
  const connect = () =>
    new Session.NotebookSession(
      Session.connect({
        url: "http://127.0.0.1:2718/api/marimo/v1",
        token: "secret",
        fetch,
      }).notebook("n1"),
    );

  it.live("lands both changes when one write meets the other's newer canvas", () =>
    Effect.promise(async () => {
      // The trace tla-ts found when a stale write dropped its patch.
      const sessions = { a: connect(), b: connect() };
      const state = { a: CanvasWrites.initial, b: CanvasWrites.initial };
      // Each client's stream as it last showed it, which `observe` advances.
      const shown = {
        a: (await sessions.a.ready).document,
        b: (await sessions.b.ready).document,
      };
      /** The app config etag of each accepted write. */
      const answers: Partial<Record<Client, string>> = {};

      const send = async (client: Client) => {
        const sent = CanvasWrites.send(
          state[client],
          shown[client]?.app_config_etag ?? null,
        );
        if (sent === null) {
          return;
        }
        state[client] = sent.state;
        const canvas = Canvas.apply(
          Canvas.read(shown[client]?.app_config ?? {}),
          sent.write.patch,
        );
        const result = await sessions[client].client.configure({
          base_etag: sent.write.base,
          set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(canvas) },
        });
        if (result.ok) {
          answers[client] = result.data.document.app_config_etag;
        } else {
          delete answers[client];
          expect(result.status).toBe(412);
        }
      };
      const respond = (client: Client) => {
        state[client] =
          answers[client] !== undefined
            ? CanvasWrites.succeeded(state[client], {
                written: answers[client],
                shown: shown[client]?.app_config_etag ?? null,
              })
            : CanvasWrites.failed(state[client], true);
      };
      const observe = async (client: Client) => {
        const latest = await sessions[client].waitFor(
          (current) => current.document?.version !== shown[client]?.version,
        );
        shown[client] = latest.document;
        state[client] = CanvasWrites.observed(
          state[client],
          shown[client]?.app_config_etag ?? null,
        );
      };

      state.a = CanvasWrites.change(state.a, move("a", "n1"));
      state.b = CanvasWrites.change(state.b, move("b", "n2"));
      await send("a");
      await send("b");
      respond("a");
      respond("b");
      await observe("a");
      await observe("b");
      // b's patch went back to pending, and goes again on the canvas b now shows.
      await send("b");
      respond("b");
      await observe("a");
      await observe("b");

      const canvas = Canvas.read(sessions.a.state.document?.app_config ?? {});
      expect(holder(canvas, "n1")).toBe("a");
      expect(holder(canvas, "n2")).toBe("b");
      for (const client of ["a", "b"] as const) {
        expect(CanvasWrites.settled(state[client])).toBe(true);
        sessions[client].close();
      }
    }),
  );
});

describe("a write that changes nothing", () => {
  it("settles at once on a canvas named by its content, so the next one goes out", () => {
    const across: Canvas.Patch = { arrangement: "across" };
    const first = CanvasWrites.send(
      CanvasWrites.change(CanvasWrites.initial, across),
      "e1",
    );
    expect(first).not.toBeNull();
    const settled = CanvasWrites.succeeded(first?.state ?? CanvasWrites.initial, {
      written: "e1",
      shown: "e1",
    });
    expect(CanvasWrites.settled(settled)).toBe(true);

    const next = CanvasWrites.change(settled, { arrangement: "document" });
    expect(CanvasWrites.send(next, "e1")?.write.patch).toEqual({
      arrangement: "document",
    });
  });
});

describe("canvas writes against their model", () => {
  const commands = (["a", "b"] as const).flatMap((client) => [
    { _tag: "Change", client } as const,
    { _tag: "Reapply", client: "a" } as const,
    { _tag: "Send", client } as const,
    { _tag: "Commit", client } as const,
    { _tag: "Respond", client } as const,
    { _tag: "Observe", client } as const,
    { _tag: "AgentRead", client } as const,
    { _tag: "AgentWrite", client } as const,
  ]);
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? { _tag: "Observe", client: "a" as const },
  );

  it.effect.prop(
    "keeps the file where the model keeps it, and settles on it",
    { commands: Arbitrary.array(command, { maxLength: 32 }) },
    ({ commands: steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        // A canvas that a writer replaces only while it is the revision the writer read.
        const file = { canvas: Canvas.empty, etag: 0 };
        const install = (next: Staged) => {
          if (next.on !== file.etag) {
            return null;
          }
          // An app config's etag names its content, so an equal canvas keeps it.
          if (!Equal.equals(next.canvas, file.canvas)) {
            file.canvas = next.canvas;
            file.etag += 1;
          }
          return file.etag;
        };
        const clients = { a: browser(), b: browser() };
        const agent = { staged: null as Staged | null, done: false };
        const observed = () => ({
          canvas: { n1: holder(file.canvas, "n1"), n2: holder(file.canvas, "n2") },
          etag: file.etag,
        });
        const step = (tag: (typeof commands)[number]["_tag"], name: Client) => {
          const client = clients[name];
          switch (tag) {
            case "Change":
              model.change(name);
              if (!client.changed) {
                client.changed = true;
                client.state = CanvasWrites.change(
                  client.state,
                  move(name, name === "a" ? "n1" : "n2"),
                );
              }
              break;
            case "Reapply":
              model.reapply();
              if (!client.changed) {
                client.changed = true;
                client.state = CanvasWrites.change(client.state, {});
              }
              break;
            case "Send": {
              model.send(name);
              const sent = CanvasWrites.send(client.state, String(client.seen));
              if (sent !== null) {
                client.state = sent.state;
                if (sent.write.base === String(file.etag)) {
                  client.staged = {
                    canvas: Canvas.apply(file.canvas, sent.write.patch),
                    on: file.etag,
                  };
                } else {
                  client.answer = "stale";
                }
              }
              break;
            }
            case "Commit":
              model.commitByContent(name);
              if (client.staged !== null) {
                client.answer = install(client.staged) ?? "stale";
                client.staged = null;
              }
              break;
            case "Respond":
              model.respond(name);
              if (client.answer !== null) {
                client.state =
                  client.answer === "stale"
                    ? CanvasWrites.failed(client.state, true)
                    : CanvasWrites.succeeded(client.state, {
                        written: String(client.answer),
                        shown: String(client.seen),
                      });
                client.answer = null;
              }
              break;
            case "Observe":
              model.observe(name);
              if (client.seen < file.etag) {
                client.seen += 1;
                client.state = CanvasWrites.observed(client.state, String(client.seen));
              }
              break;
            case "AgentRead":
              model.agentRead();
              if (!agent.done && agent.staged === null) {
                agent.staged = {
                  canvas: Canvas.apply(file.canvas, {
                    positions: { n1: { x: 3, y: 0 } },
                  }),
                  on: file.etag,
                };
              }
              break;
            case "AgentWrite":
              model.agentWrite();
              if (agent.staged !== null) {
                agent.done = install(agent.staged) !== null;
                agent.staged = null;
              }
              break;
          }
          expect(observed()).toEqual(model.observeModel());
        };

        for (const { _tag, client } of steps) {
          step(_tag, client);
        }

        // Drained, every client settles on the file's canvas.
        for (let round = 0; round < 8; round++) {
          for (const name of ["a", "b"] as const) {
            for (const tag of [
              "Commit",
              "Respond",
              "AgentRead",
              "AgentWrite",
            ] as const) {
              step(tag, name);
            }
            while (clients[name].seen < file.etag) {
              step("Observe", name);
            }
            step("Send", name);
          }
        }
        for (const name of ["a", "b"] as const) {
          const { state } = clients[name];
          expect(CanvasWrites.settled(state)).toBe(true);
          expect(CanvasWrites.shown(file.canvas, state)).toEqual(file.canvas);
        }
      }),
    { timeout: 60_000, arbitrary: { runs: 300, seed: 11 } },
  );
});

/** A whole canvas about to replace the revision it was built on. */
interface Staged {
  readonly canvas: Canvas.Canvas;
  readonly on: number;
}

/** One browser: its writes, the revision it shows, and its write's progress. */
const browser = () => ({
  state: CanvasWrites.initial,
  seen: 0,
  staged: null as Staged | null,
  answer: null as number | "stale" | null,
  changed: false,
});

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/CanvasWrites.tla.ts");
};
