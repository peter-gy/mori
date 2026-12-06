import * as Http from "@mori/protocol/Http";
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { data, notebookFile, open, result, until } from "./host.ts";

/** How a run ended, or undefined while it has not. */
const outcome = (run: Protocol.Run) =>
  run.state.status === "completed" ? run.state.outcome.kind : undefined;

const login = `POST {{api}}/login
{"username": "ada", "password": "{{api_password}}"}
HTTP 200
[Captures]
token: jsonpath "$.token"`;

describe("requests", () => {
  it("chains a capture into the next request and binds typed values", async () => {
    const s = await open({
      "shop.hurl": notebookFile({
        login,
        me: `GET {{api}}/me\nAuthorization: Bearer {{token}}\nHTTP 200\n[Captures]\nrole: jsonpath "$.role"\nname: jsonpath "$.name"`,
        count: `GET {{api}}/products\n[Query]\nper_page: 4\nHTTP 200\n[Captures]\ntotal: header "X-Total-Count" toInt\nfirst: jsonpath "$[0]"\nlisted: jsonpath "$"`,
      }),
    });

    try {
      const notebook = await s.notebook("shop.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("login"))).toBe("succeeded");
      expect(outcome(await notebook.run("me", "count"))).toBe("succeeded");
      const state = await notebook.state();
      const variables = Object.fromEntries(
        state.variables.map((variable) => [variable.name, variable]),
      );

      expect(variables.role?.preview).toBe('"buyer"');
      expect(variables.total).toMatchObject({ type: "number", preview: "18" });
      expect(variables.first?.type).toBe("object");
      expect(variables.listed).toMatchObject({ type: "table", preview: "4 items" });
      expect(state.analysis?.cells.me?.refs).toEqual(["token"]);
      expect(state.analysis?.cells.me?.parents).toEqual(["login"]);
      expect(state.analysis?.cells.login?.defs).toEqual(["token"]);
    } finally {
      await s.close();
    }
  });

  it("shows a JSON list of objects as a table that clients query", async () => {
    const s = await open({
      "list.hurl": notebookFile({
        products: "GET {{api}}/products\n[Query]\nper_page: 5\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("list.hurl");

      await notebook.start();
      await notebook.run("products");
      const state = await notebook.state();
      const shown = result(state, "products");
      const { media, descriptor: relation } = Relations.detach(shown.output);
      const { exchange } = Http.detach(media);

      expect(relation?.rows).toBe(5);
      expect(relation?.columns.map((column) => column.name)).toEqual([
        "id",
        "name",
        "category",
        "origin",
        "price",
        "stock",
      ]);
      expect(exchange).toMatchObject({ method: "GET", status: 200, requests: 1 });
      const page = await Effect.runPromise(
        s.host.queryRelation(
          Protocol.Schemas.NotebookId.make(notebook.id),
          shown.execution!.id,
          relation!.revision,
          { kind: "page", offset: 0, limit: 2 },
        ),
      );

      expect(page).toMatchObject({ kind: "page", total: 5 });
    } finally {
      await s.close();
    }
  });
});

describe("long responses", () => {
  it("caps a long text response and keeps its exchange beside the preview", async () => {
    const s = await open({
      "long.hurl": notebookFile({
        long: "POST {{api}}/echo\n```\n" + "x".repeat(20_000) + "\n```\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("long.hurl");

      await notebook.start();
      await notebook.run("long");
      const capped = Output.detach(result(await notebook.state(), "long").output);
      const shown = Http.detach(capped.media);

      expect(capped.preview?.bytes).toBe(20_001);
      expect(shown.exchange).toMatchObject({ method: "POST", status: 200 });
      expect(shown.media?.mimetype).toBe("text/plain");
      expect(shown.media?.data.length).toBeLessThan(16_384);
    } finally {
      await s.close();
    }
  });
});

describe("failures", () => {
  it("fails a cell whose assert fails, keeping the response on screen", async () => {
    const s = await open({
      "bad.hurl": notebookFile({
        missing: "GET {{api}}/products/99\nHTTP 200",
        wrong: 'GET {{api}}/catalog\nHTTP 200\n[Asserts]\njsonpath "$" count == 20',
      }),
    });

    try {
      const notebook = await s.notebook("bad.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("missing", "wrong"))).toBe("failed");
      const state = await notebook.state();
      const missing = result(state, "missing");
      const wrong = result(state, "wrong");

      expect(missing.outcome).toMatchObject({
        kind: "failed",
        error: {
          name: "AssertError",
          message: expect.stringContaining("actual value is <404>"),
          range: { start: { line: 1 } },
        },
      });
      expect(Http.detach(missing.output).exchange?.status).toBe(404);
      expect(wrong.outcome).toMatchObject({
        kind: "failed",
        error: {
          message: "Assert failure: actual integer <18>, expected integer <20>",
        },
      });
    } finally {
      await s.close();
    }
  });

  it("surfaces a request that outlasts its max-time as a timeout", async () => {
    const s = await open({
      "slow.hurl": notebookFile({
        slow: "GET {{api}}/slow\n[Query]\nms: 5000\n[Options]\nmax-time: 300ms\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("slow.hurl");

      await notebook.start();
      await notebook.run("slow");
      expect(result(await notebook.state(), "slow").outcome).toMatchObject({
        kind: "failed",
        error: { name: "TimeoutError", message: expect.stringContaining("timed out") },
      });
    } finally {
      await s.close();
    }
  });

  it("ends a slow request when its run is cancelled", async () => {
    const s = await open({
      "wait.hurl": notebookFile({
        wait: "GET {{api}}/slow\n[Query]\nms: 60000\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("wait.hurl");

      await notebook.start();
      const run = data(await notebook.client.run({ cells: [{ id: "wait" }] }));

      await until(async () =>
        (await notebook.state()).executions.some(
          (execution) => execution.state.status === "running",
        ),
      );
      data(await notebook.client.cancel({ runId: run.id }));
      const done = await notebook.finish(run.id);

      expect(outcome(done)).toBe("cancelled");
      expect(result(await notebook.state(), "wait").outcome?.kind).toBe("cancelled");
    } finally {
      await s.close();
    }
  });
});

describe("manual cells", () => {
  const cells = {
    login,
    per: 'GET {{api}}/products\n[Options]\nvariable: per=3\nHTTP 200\n[Captures]\nsize: jsonpath "$" count',
    order: `POST {{api}}/orders\nAuthorization: Bearer {{token}}\n[Options]\nvariable: quantity={{size}}\n{"product_id": 1, "quantity": {{quantity}}}\nHTTP 201\n[Captures]\norder_id: jsonpath "$.id"`,
    placed:
      "GET {{api}}/orders/{{order_id}}\nAuthorization: Bearer {{token}}\nHTTP 200",
    listed: "GET {{api}}/products\n[Query]\nper_page: {{size}}\nHTTP 200",
  };

  it("runs a write only when a run names it", async () => {
    const s = await open({ "orders.hurl": notebookFile(cells) });

    try {
      const notebook = await s.notebook("orders.hurl");

      await notebook.start();
      const first = await notebook.run("per");

      expect(outcome(first)).toBe("succeeded");
      let state = await notebook.state();

      expect(result(state, "listed").outcome?.kind).toBe("succeeded");
      expect(result(state, "order").execution).toBeUndefined();

      const skipped = await notebook.run("placed");

      expect(outcome(skipped)).toBe("succeeded");
      state = await notebook.state();
      expect(result(state, "placed").outcome).toMatchObject({
        kind: "skipped",
        reason: "manual",
        related: [{ cell_id: "order" }, { cell_id: "placed" }],
      });
      expect(result(state, "login").execution).toBeUndefined();

      await notebook.run("login");
      await notebook.run("order");
      state = await notebook.state();
      expect(result(state, "order").outcome?.kind).toBe("succeeded");
      expect(result(state, "placed").outcome?.kind).toBe("succeeded");

      const ordered = result(state, "order").execution?.id;

      await notebook.replace("per", cells.per.replace("per=3", "per=4"));
      await notebook.run("per");
      state = await notebook.state();
      expect(result(state, "order").execution?.id).toBe(ordered);
      expect(result(state, "listed").outcome?.kind).toBe("succeeded");
    } finally {
      await s.close();
    }
  });
});

describe("sessions and caches", () => {
  it("keeps the login's session cookie for later requests in the runtime", async () => {
    const s = await open({
      "session.hurl": notebookFile({
        login,
        me: 'GET {{api}}/me\nHTTP 200\n[Asserts]\njsonpath "$.username" == "ada"',
      }),
    });

    try {
      const notebook = await s.notebook("session.hurl");

      await notebook.start();
      await notebook.run("login");
      expect(outcome(await notebook.run("me"))).toBe("succeeded");
      await notebook.restart();
      await notebook.run("me");
      expect(result(await notebook.state(), "me").outcome).toMatchObject({
        kind: "failed",
        error: { message: expect.stringContaining("actual value is <401>") },
      });
    } finally {
      await s.close();
    }
  });

  it("describes validators and lifetime, and a 304 as revalidated", async () => {
    const s = await open({
      "cache.hurl": notebookFile({
        catalog: 'GET {{api}}/catalog\nHTTP 200\n[Captures]\netag: header "ETag"',
        check: "GET {{api}}/catalog\nIf-None-Match: {{etag}}\nHTTP 304",
      }),
    });

    try {
      const notebook = await s.notebook("cache.hurl");

      await notebook.start();
      await notebook.run("catalog", "check");
      const state = await notebook.state();
      const catalog = Http.detach(
        Relations.detach(result(state, "catalog").output).media,
      );
      const check = Http.detach(result(state, "check").output);

      expect(catalog.exchange?.cache).toMatchObject({
        etag: '"catalog-1"',
        revalidated: false,
      });
      expect(
        Date.parse(catalog.exchange!.cache.expires_at!) -
          Date.parse(catalog.exchange!.started_at),
      ).toBeGreaterThanOrEqual(29_000);
      expect(check.exchange?.cache.revalidated).toBe(true);
      expect(check.media).toEqual({ mimetype: "text/plain", data: "304 Not Modified" });
    } finally {
      await s.close();
    }
  });

  it("refuses a request outside the allowed URL prefixes", async () => {
    const s = await open(
      {
        "allow.hurl": notebookFile({
          inside: "GET {{api}}/health\nHTTP 200",
          outside: "GET http://localhost:9/elsewhere\nHTTP 200",
        }),
      },
      { allow: ["http://127.0.0.1:"] },
    );

    try {
      const notebook = await s.notebook("allow.hurl");

      await notebook.start();
      await notebook.run("outside");
      expect(result(await notebook.state(), "outside").outcome).toMatchObject({
        kind: "failed",
        error: { name: "BlockedRequest" },
      });
    } finally {
      await s.close();
    }
  });
});
