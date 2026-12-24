/** What an agent in the page hears when the gateway does not answer with what it asked for. */
import { assert, describe, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Canvas from "@mori/protocol/Canvas";
import * as Gateway from "@mori/view/Gateway";
import { Effect, Layer, Result } from "effect";
import * as Browser from "../src/Browser.ts";
import * as Hosts from "../src/Hosts.ts";
import * as Layouts from "../src/Layouts.ts";

const answering = (answer: (method: string) => Response) =>
  Gateway.layer({
    origin: "http://localhost",
    identity: "tab",
    fetch: async (_input, init) => answer(init?.method ?? "GET"),
  });

describe("Browser.hosts", () => {
  for (const [name, answer, detail] of [
    [
      "an expired session",
      () => Response.json({ error: "Open the launch link." }, { status: 401 }),
      "The gateway answered 401. Open the launch link.",
    ],
    [
      "a broken gateway",
      () => new Response("<html>", { status: 502 }),
      "The gateway answered 502.",
    ],
    [
      "an answer that is no list",
      () => new Response("{"),
      "The gateway's answer is not a list of hosts.",
    ],
  ] as const) {
    it.effect(`reports ${name} instead of an empty list`, () =>
      Effect.gen(function* () {
        const look = yield* (yield* Hosts.Service).hosts;
        assert.strictEqual(look.failure?.problem.detail, detail);
      }).pipe(
        Effect.provide(
          Browser.hosts({ name: "agent" }).pipe(Layer.provide(answering(answer))),
        ),
      ),
    );
  }
});

const client = Session.connect({ url: "http://localhost/api" });
const opened: Hosts.Opened = {
  host: {
    id: "python",
    name: "marimo",
    url: "http://localhost/api",
    process: "python",
    fetch: globalThis.fetch,
    sharesDisk: false,
    client,
    catalog: new Session.HostSession(client),
  },
  record: {
    id: "n1",
    project_id: "p1",
    name: "a.py",
    path: "a.py",
    modified_at: null,
    operations: ["notebook.edit"],
  },
  session: new Session.NotebookSession(client.notebook("n1")),
};
const layouts = (answer: (method: string) => Response) =>
  Browser.layouts.pipe(Layer.provide(answering(answer)));
const refusal = (status: number, code: string) =>
  Response.json({ code, error: `Because ${code}` }, { status });
const read = (answer: () => Response) =>
  Effect.flatMap(Layouts.Service, (service) => service.read(opened)).pipe(
    Effect.provide(layouts(answer)),
  );

describe("Browser.layouts", () => {
  it.effect("fails a read the gateway refused, and answers null only for no file", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(read(() => refusal(422, "layout-unreadable")));
      assert.strictEqual(failure.problem.detail, "Because layout-unreadable");
      assert.strictEqual(failure.outcome, "refused");
      assert.isNull(yield* read(() => refusal(404, "layout-unavailable")));
    }),
  );

  it.effect(
    "builds on what another writer left, and writes nothing it did not read",
    () =>
      Effect.gen(function* () {
        const written: Array<string> = [];
        let round = 0;
        const edited = yield* Effect.flatMap(Layouts.Service, (service) =>
          service.edit(opened, (canvas) =>
            Result.succeed({ ...canvas, arrangement: "across" as const }),
          ),
        ).pipe(
          Effect.provide(
            layouts((method) => {
              if (method === "GET") {
                round += 1;
              } else {
                written.push(`write ${round}`);
              }
              return method === "PUT" && round === 1
                ? refusal(412, "layout-stale")
                : Response.json({
                    canvas: { ...Canvas.empty, arrangement: "across" },
                    etag: `e${round}`,
                    readOnly: null,
                  });
            }),
          ),
        );
        assert.strictEqual(edited.canvas.arrangement, "across");
        assert.deepStrictEqual(written, ["write 1", "write 2"]);
      }),
  );
});
