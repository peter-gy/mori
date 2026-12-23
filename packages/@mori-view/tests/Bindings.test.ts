import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Gateway from "../src/Gateway.ts";
import * as Notebook from "../src/Notebook.ts";

const target = { host: "local", notebook: "game" };
const commit = { runtime_id: "r1", revision: 4, value: 48 };
const binding = {
  id: "radius",
  runtime_id: "r1",
  revision: 5,
  control: { kind: "number", min: 2, max: 100, step: 1 },
  value: 48,
};

describe("Runtime input commits", () => {
  it("sends the captured revision to the named binding and returns the host's receipt", async () => {
    let sent: Request | undefined;
    const layer = Gateway.layer({
      origin: "http://localhost",
      identity: "tab",
      fetch: async (url, init) => {
        sent = new Request(url, init);
        return Response.json(binding);
      },
    });
    const result = await Effect.runPromise(
      Notebook.CommitBinding.make({ target, id: "radius", commit }).effect.pipe(
        Effect.provide(Notebook.CommitBinding.layer),
        Effect.provide(layer),
      ),
    );
    expect(result).toEqual(binding);
    expect(sent?.method).toBe("POST");
    expect(sent?.url).toBe(
      "http://localhost/api/hosts/local/marimo/extensions/mori.binding/notebooks/game/bindings/radius/commit",
    );
    expect(sent?.headers.get("idempotency-key")).toBeTruthy();
    expect(await sent?.json()).toEqual(commit);
  });
  it("reuses the commit key when the host applied an edit but the reply was lost", async () => {
    const keys: Array<string | null> = [];
    const layer = Gateway.layer({
      origin: "http://localhost",
      identity: "tab",
      fetch: async (url, init) => {
        keys.push(new Request(url, init).headers.get("idempotency-key"));
        if (keys.length === 1) {
          throw new Error("connection closed");
        }
        return Response.json(binding);
      },
    });
    const result = await Effect.runPromise(
      Notebook.CommitBinding.make({ target, id: "radius", commit }).effect.pipe(
        Effect.provide(Notebook.CommitBinding.layer),
        Effect.provide(layer),
      ),
    );
    expect(result).toEqual(binding);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });
  it("distinguishes a stale edit from a lost connection", async () => {
    const layer = Gateway.layer({
      origin: "http://localhost",
      identity: "tab",
      fetch: async () =>
        Response.json(
          {
            type: "urn:mori:problem:stale-binding",
            title: "Stale binding",
            status: 412,
            binding,
          },
          { status: 412, headers: { "content-type": "application/problem+json" } },
        ),
    });
    const error = await Effect.runPromise(
      Notebook.CommitBinding.make({ target, id: "radius", commit }).effect.pipe(
        Effect.flip,
        Effect.provide(Notebook.CommitBinding.layer),
        Effect.provide(layer),
      ),
    );
    expect(error).toMatchObject({ operation: "mori.binding.commit", status: 412 });
  });
});
