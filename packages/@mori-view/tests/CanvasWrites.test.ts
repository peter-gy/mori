/**
 * Canvas writes against their model in `specs/CanvasWrites.tla.ts`: two clients that
 * write the shared canvas at once both see their changes land.
 */
import { afterAll, describe, expect, it, vi } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import { Schemas } from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import { Arbitrary, Effect, Layer, Schema } from "effect";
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
  return x === 1 ? "a" : x === 2 ? "b" : "start";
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
      const answers: Partial<Record<Client, boolean>> = {};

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
        answers[client] = result.ok;
        if (!result.ok) {
          expect(result.status).toBe(412);
        }
      };
      const respond = (client: Client) => {
        state[client] =
          answers[client] === true
            ? CanvasWrites.succeeded(
                state[client],
                shown[client]?.app_config_etag ?? null,
              )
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

describe("canvas writes against their model", () => {
  const commands = (["a", "b"] as const).flatMap((client) => [
    { _tag: "Change", client, node: "n1" } as const,
    { _tag: "Change", client, node: "n2" } as const,
    { _tag: "Send", client } as const,
    { _tag: "Respond", client } as const,
    { _tag: "Observe", client } as const,
  ]);
  const command = Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: commands.length - 1 })),
    ),
    (index) => commands[index] ?? { _tag: "Observe", client: "a" as const },
  );

  it.effect.prop(
    "keeps the host's canvas where the model keeps it, and settles on it",
    { commands: Arbitrary.array(command, { maxLength: 24 }) },
    ({ commands: steps }) =>
      Effect.gen(function* () {
        const model = yield* Effect.promise(() => fresh());
        // A host that applies a write only when its base is the current revision.
        const host = { canvas: Canvas.empty, etag: 0, history: [Canvas.empty] };
        const clients = {
          a: {
            state: CanvasWrites.initial,
            seen: 0,
            answer: null as boolean | null,
            changes: 0,
          },
          b: {
            state: CanvasWrites.initial,
            seen: 0,
            answer: null as boolean | null,
            changes: 0,
          },
        };
        const observed = () => ({
          canvas: { n1: holder(host.canvas, "n1"), n2: holder(host.canvas, "n2") },
          etag: host.etag,
        });

        for (const step of steps) {
          const client = clients[step.client];
          switch (step._tag) {
            case "Change":
              model.change(step.client, step.node);
              if (client.changes < 1) {
                client.changes += 1;
                client.state = CanvasWrites.change(
                  client.state,
                  move(step.client, step.node),
                );
              }
              break;
            case "Send": {
              model.send(step.client);
              const sent = CanvasWrites.send(client.state, String(client.seen));
              if (sent !== null) {
                client.state = sent.state;
                client.answer = sent.write.base === String(host.etag);
                if (client.answer) {
                  host.canvas = Canvas.apply(
                    host.history[client.seen] ?? Canvas.empty,
                    sent.write.patch,
                  );
                  host.etag += 1;
                  host.history.push(host.canvas);
                }
              }
              break;
            }
            case "Respond":
              model.respond(step.client);
              if (client.answer !== null) {
                client.state = client.answer
                  ? CanvasWrites.succeeded(client.state, String(client.seen))
                  : CanvasWrites.failed(client.state, true);
                client.answer = null;
              }
              break;
            case "Observe":
              model.observe(step.client);
              if (client.seen < host.etag) {
                client.seen += 1;
                client.state = CanvasWrites.observed(client.state, String(client.seen));
              }
              break;
          }
          expect(observed()).toEqual(model.observeModel());
        }

        // Drained, every client settles on the host's canvas.
        for (let round = 0; round < 8; round++) {
          for (const name of ["a", "b"] as const) {
            const client = clients[name];
            model.respond(name);
            for (let at = 0; at < 8; at++) {
              model.observe(name);
            }
            model.send(name);
            if (client.answer !== null) {
              client.state = client.answer
                ? CanvasWrites.succeeded(client.state, String(client.seen))
                : CanvasWrites.failed(client.state, true);
              client.answer = null;
            }
            while (client.seen < host.etag) {
              client.seen += 1;
              client.state = CanvasWrites.observed(client.state, String(client.seen));
            }
            const sent = CanvasWrites.send(client.state, String(client.seen));
            if (sent !== null) {
              client.state = sent.state;
              client.answer = sent.write.base === String(host.etag);
              if (client.answer) {
                host.canvas = Canvas.apply(host.canvas, sent.write.patch);
                host.etag += 1;
                host.history.push(host.canvas);
              }
            }
          }
        }
        expect(observed()).toEqual(model.observeModel());
        for (const name of ["a", "b"] as const) {
          expect(CanvasWrites.settled(clients[name].state)).toBe(true);
          expect(CanvasWrites.shown(host.canvas, clients[name].state)).toEqual(
            host.canvas,
          );
        }
      }),
    { timeout: 60_000, arbitrary: { runs: 300, seed: 11 } },
  );
});

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/CanvasWrites.tla.ts");
};
