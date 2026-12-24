/**
 * Clients that write one shared canvas through a host at once all see their changes land.
 * `specs/CanvasWrites.tla.ts` checks the same functions in every order.
 */
import { afterAll, describe, expect, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import { Schemas } from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Layer, Schema } from "effect";
import * as CanvasWrites from "../src/CanvasWrites.ts";

type Client = "a" | "b";
type Node = "n1" | "n2";

/** The patch a client sends when it drops `node` at a place that names the client. */
const move = (client: Client, node: Node): Canvas.Patch => ({
  positions: { [node]: { x: client === "a" ? 1 : 2, y: 0 } },
});

/** The revision of the canvas a document holds. */
const revisionOf = (document: {
  readonly app_config_etag: string;
  readonly version: number;
}): CanvasWrites.Revision => ({
  etag: document.app_config_etag,
  version: document.version,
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
      /** The revision of each accepted write. */
      const answers: Partial<Record<Client, CanvasWrites.Revision>> = {};
      const visible = (client: Client) => {
        const document = shown[client];
        return document === null ? null : revisionOf(document);
      };

      const send = async (client: Client) => {
        const sent = CanvasWrites.send(state[client], visible(client));
        if (sent === null) {
          return;
        }
        state[client] = sent.state;
        const canvas = Canvas.apply(
          Canvas.read(shown[client]?.app_config ?? {}),
          sent.write.patch,
        );
        const result = await sessions[client].client.configure({
          base_etag: sent.write.base.etag,
          set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(canvas) },
        });
        if (result.ok) {
          answers[client] = revisionOf(result.data.document);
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
                shown: visible(client),
              })
            : CanvasWrites.failed(state[client], "stale");
      };
      const observe = async (client: Client) => {
        const latest = await sessions[client].waitFor(
          (current) => current.document?.version !== shown[client]?.version,
        );
        shown[client] = latest.document;
        state[client] = CanvasWrites.observed(state[client], visible(client));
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

  it.live("settles a write another client took back before the page looked", () =>
    Effect.promise(async () => {
      const session = connect();
      const first = (await session.ready).document;
      const put = async (base: string, canvas: Canvas.Canvas) => {
        const result = await session.client.configure({
          base_etag: base,
          set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(canvas) },
        });
        if (!result.ok || first === null) {
          throw new Error("The host refused the canvas");
        }
        return revisionOf(result.data.document);
      };
      if (first === null) {
        throw new Error("The host sent no document");
      }
      const before = Canvas.read(first.app_config);
      const sent = CanvasWrites.send(
        CanvasWrites.change(CanvasWrites.initial, { arrangement: "across" }),
        await put(first.app_config_etag, before),
      );
      const written = await put(sent?.write.base.etag ?? "", {
        ...before,
        arrangement: "across",
      });
      const back = await put(written.etag, before);
      const { document } = await session.waitFor(
        (state) => state.document?.version === back.version,
      );
      expect(back.etag).toBe(sent?.write.base.etag);

      const state = CanvasWrites.observed(
        CanvasWrites.succeeded(sent?.state ?? CanvasWrites.initial, {
          written,
          shown: sent?.write.base ?? null,
        }),
        document === null ? null : revisionOf(document),
      );
      expect(CanvasWrites.settled(state)).toBe(true);
      session.close();
    }),
  );
});

describe("a write that changes nothing", () => {
  it("settles at once on a canvas named by its content, so the next one goes out", () => {
    const e1 = { etag: "e1", version: 1 };
    const across: Canvas.Patch = { arrangement: "across" };
    const first = CanvasWrites.send(
      CanvasWrites.change(CanvasWrites.initial, across),
      e1,
    );
    expect(first).not.toBeNull();
    const settled = CanvasWrites.succeeded(first?.state ?? CanvasWrites.initial, {
      written: e1,
      shown: e1,
    });
    expect(CanvasWrites.settled(settled)).toBe(true);

    const next = CanvasWrites.change(settled, { arrangement: "document" });
    expect(CanvasWrites.send(next, e1)?.write.patch).toEqual({
      arrangement: "document",
    });
  });
});
