import { UnknownProblem } from "@mori/protocol";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { Client, isDefinitiveRejection } from "../src/Client.ts";
import type { NotebookStreamEvent } from "../src/Client.ts";
import * as Session from "../src/Session.ts";

function sseResponse(frames: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const quotaExceededFetch: typeof fetch = () =>
  Promise.resolve(
    new Response(
      JSON.stringify({
        type: "urn:marimo:problem:quota-exceeded",
        title: "Quota exceeded",
        status: 429,
        detail: "Wait before retrying.",
        retry_after: 12,
      }),
      {
        status: 429,
        headers: { "content-type": "application/problem+json" },
      },
    ),
  );

const marimoExtensionStreamFetch: typeof fetch = () =>
  Promise.resolve(
    sseResponse([
      `event: marimo.breakpoints\ndata: ${JSON.stringify({
        "marimo.breakpoints": { cells: { c1: [3, 7] } },
      })}\n\n`,
      `event: marimo.configuration\ndata: ${JSON.stringify({
        "marimo.configuration": {
          effective_config: { runtime: { auto_instantiate: true } },
          source_values: {},
          sources: [{ id: "user", label: "User", writable: true }],
          provenance: [],
        },
      })}\n\n`,
      `event: future.extension\nid: 1-9\ndata: ${JSON.stringify({
        request_id: "sess-a-4",
        payload: "ok",
      })}\n\n`,
      `event: ready\nid: 1-10\ndata: {}\n\n`,
    ]),
  );

describe("Client protocol forward compatibility and attribution", () => {
  it("generates session-prefixed idempotency keys and recognizes own requests", async () => {
    const sentKeys: Array<string> = [];
    const customFetch: typeof fetch = (_input, init) => {
      const headers = new Headers(init?.headers);
      const key = headers.get("idempotency-key");
      if (key !== null) {
        sentKeys.push(key);
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            type: "urn:marimo:problem:conflict",
            title: "Already busy",
            status: 409,
          }),
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        ),
      );
    };

    const client = new Client("http://127.0.0.1:2718/api/marimo/v1", {
      fetch: customFetch,
      sessionId: "cli-session-1",
    });

    const first = await client.notebook("n1").stop();
    const second = await client.notebook("n1").stop();

    expect(first.ok).toBe(false);
    expect(second.ok).toBe(false);
    expect(sentKeys).toEqual(["cli-session-1-1", "cli-session-1-2"]);
    expect(client.isOwnRequest("cli-session-1-1")).toBe(true);
    expect(client.isOwnRequest("other-session-1")).toBe(false);
    expect(client.isOwnRequest(null)).toBe(false);
  });

  it("decodes unknown RFC 9457 problems without throwing a transport error", async () => {
    const client = new Client("http://127.0.0.1:2718/api/marimo/v1", {
      fetch: quotaExceededFetch,
    });

    const result = await client.notebook("n1").stop();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(429);
      expect(Schema.is(UnknownProblem)(result.problem)).toBe(true);
      expect(result.problem._tag).toBe("UnknownProblem");
      expect(result.problem.type).toBe("urn:marimo:problem:quota-exceeded");
      expect(result.problem.detail).toBe("Wait before retrying.");
      if (result.problem._tag === "UnknownProblem") {
        expect(result.problem.extensions).toEqual({ retry_after: 12 });
      }
      expect(isDefinitiveRejection(result.problem)).toBe(true);
    }

    const serverError = new UnknownProblem({
      type: "urn:marimo:problem:upstream-down",
      title: "Upstream unavailable",
      status: 503,
      extensions: {},
    });
    expect(isDefinitiveRejection(serverError)).toBe(false);
  });

  it("passes unknown stream events and marimo extensions cleanly through NotebookSession", async () => {
    const client = Session.connect({
      url: "http://127.0.0.1:2718/api/marimo/v1",
      fetch: marimoExtensionStreamFetch,
      sessionId: "sess-a",
    });
    const session = new Session.NotebookSession(client.notebook("n1"));
    const seen: Array<NotebookStreamEvent> = [];
    session.subscribe((_state, event) => {
      if (event !== null) {
        seen.push(event);
      }
    });

    try {
      const state = await session.ready;
      expect(state.breakpoints).toEqual({ cells: { c1: [3, 7] } });
      expect(state.configuration?.sources).toEqual([
        { id: "user", label: "User", writable: true },
      ]);
      const unknown = seen.find((event) => event.event === "unknown");
      expect(unknown).toEqual({
        event: "unknown",
        name: "future.extension",
        id: "1-9",
        data: { request_id: "sess-a-4", payload: "ok" },
      });
      expect(unknown !== undefined && session.isOwnEvent(unknown)).toBe(true);
    } finally {
      session.close();
    }
  });
});

describe("a refused read of a value or a file", () => {
  it("leaves the host's problem for the caller to read", async () => {
    const problem = {
      type: "urn:marimo:problem:not-found",
      title: "Not found",
      status: 404,
      detail: "The execution has no retained table",
    };
    const notebook = new Client("http://localhost/api/marimo/v1", {
      fetch: () =>
        Promise.resolve(
          Response.json(problem, {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          }),
        ),
    }).notebook("n1");

    const refused = await Effect.runPromise(notebook.exportRelation("e1", "r1", {}));

    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual(problem);
  });
});

describe("a change's reply", () => {
  it("names the key the host took the request under", async () => {
    const keys: Array<string | null> = [];
    const notebook = new Client("http://localhost/api/marimo/v1", {
      sessionId: "agent",
      fetch: (input, init) => {
        keys.push(new Request(input, init).headers.get("idempotency-key"));
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    }).notebook("n1");

    const sent = await notebook.emit({ type: "x.y", data: null });

    expect(sent).toMatchObject({ ok: true, requestId: keys[0] });
    expect(keys[0]).toMatch(/^agent-/);
  });
});
