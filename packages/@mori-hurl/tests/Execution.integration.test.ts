import * as Http from "@mori/protocol/Http";
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import * as Protocol from "@mori/core/Protocol";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { data, notebookFile, open, result, until } from "./host.ts";
import type { State } from "./host.ts";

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

  it("reads no template from a comment that ends a line", async () => {
    const s = await open({
      "comment.hurl": notebookFile({
        health: "GET {{api}}/health # see {{elsewhere}}\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("comment.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("health"))).toBe("succeeded");
      expect(result(await notebook.state(), "health").outcome?.kind).toBe("succeeded");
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

describe("response lifetime", () => {
  it("counts max-age and leaves s-maxage to shared caches", async () => {
    const both = await local({ "cache-control": "s-maxage=600, max-age=30" });
    const shared = await local({ "cache-control": "s-maxage=600" });
    const s = await open({
      "age.hurl": notebookFile({
        both: `GET ${both.url}/\nHTTP 200`,
        shared: `GET ${shared.url}/\nHTTP 200`,
      }),
    });

    try {
      const notebook = await s.notebook("age.hurl");

      await notebook.start();
      await notebook.run("both", "shared");
      const state = await notebook.state();
      const lifetime = (id: string) => {
        const exchange = Http.detach(result(state, id).output).exchange;

        return exchange?.cache.expires_at === null || exchange === undefined
          ? null
          : (Date.parse(exchange.cache.expires_at) - Date.parse(exchange.started_at)) /
              1000;
      };

      expect(lifetime("both")).toBeGreaterThanOrEqual(29);
      expect(lifetime("both")).toBeLessThan(60);
      expect(lifetime("shared")).toBeNull();
    } finally {
      await s.close();
      await both.close();
      await shared.close();
    }
  });
});

describe("held dependents", () => {
  it("leaves a dependent a manual ancestor holds out of the run, with its result", async () => {
    const s = await open({
      "held.hurl": notebookFile({
        login,
        order: `POST {{api}}/orders\nAuthorization: Bearer {{token}}\n{"product_id": 1, "quantity": 1}\nHTTP 201\n[Captures]\norder_id: jsonpath "$.id"`,
        status:
          "GET {{api}}/orders/{{order_id}}\nAuthorization: Bearer {{token}}\nHTTP 200",
        me: "GET {{api}}/me\nAuthorization: Bearer {{token}}\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("held.hurl");

      await notebook.start();
      await notebook.run("login");
      await notebook.run("order");
      let state = await notebook.state();
      const order = result(state, "order").execution?.id;
      const status = result(state, "status");
      const me = result(state, "me").execution?.id;

      expect(status.outcome?.kind).toBe("succeeded");
      await notebook.run("login");
      state = await notebook.state();
      expect(result(state, "order").execution?.id).toBe(order);
      expect(result(state, "status").execution?.id).toBe(status.execution?.id);
      expect(result(state, "status").output).toEqual(status.output);
      expect(result(state, "me").execution?.id).not.toBe(me);
      expect(result(state, "me").outcome?.kind).toBe("succeeded");

      await notebook.run("status");
      expect(result(await notebook.state(), "status").outcome).toMatchObject({
        kind: "skipped",
        reason: "manual",
        related: [{ cell_id: "order" }, { cell_id: "status" }],
      });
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
});

/** A loopback server answering with `headers`, which records the paths it was asked for. */
async function local(headers: Readonly<Record<string, string>> = {}) {
  const paths: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(200, { "content-type": "application/json", ...headers });
    response.end("{}");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    paths,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/** A loopback server outside every allow list. */
const outside = () => local();

/** How a cell ended: `blocked` when the host refused its requests, or its outcome. */
const ended = (state: State, id: string) => {
  const found = result(state, id).outcome;

  return found?.kind === "failed" && found.error.name === "BlockedRequest"
    ? "blocked"
    : found?.kind;
};

describe("request policy", () => {
  it("sends requests under the allowed URLs and refuses every way around them", async () => {
    const elsewhere = await outside();
    const cells = {
      inside: "GET {{api}}/health?id={{newUuid}}\nHTTP 200",
      secret: "GET {{api}}/health?key={{api_password}}\nHTTP 200",
      trusted: "GET {{api}}/health\n[Options]\nlocation-trusted: true\nHTTP *",
      option: `GET {{api}}/via-option\n[Options]\nvariable: api=${elsewhere.url}\nHTTP *`,
      capture: `POST {{api}}/echo\n{"next": "${elsewhere.url}"}\nHTTP 200\n[Captures]\napi: jsonpath "$.next"\n\nGET {{api}}/via-capture\nHTTP *`,
      userinfo: `GET {{api}}@127.0.0.1:${elsewhere.port}/via-userinfo\nHTTP *`,
      unresolved: "GET {{api}}{{missing}}/x\nHTTP *",
      sibling: "GET {{api}}0/x\nHTTP *",
    };
    // A notebook each, because two of them set `api` and would define it twice.
    const s = await open(
      Object.fromEntries(
        Object.entries(cells).map(([id, code]) => [
          id + ".hurl",
          notebookFile({ [id]: code }),
        ]),
      ),
      (api) => ({ allow: [api] }),
    );

    try {
      const outcomes: Record<string, string | undefined> = {};

      for (const id of Object.keys(cells)) {
        const notebook = await s.notebook(id + ".hurl");

        await notebook.start();
        await notebook.run(id);
        outcomes[id] = ended(await notebook.state(), id);
      }
      expect(outcomes).toEqual({
        inside: "succeeded",
        secret: "succeeded",
        trusted: "blocked",
        option: "blocked",
        capture: "blocked",
        userinfo: "blocked",
        unresolved: "blocked",
        sibling: "blocked",
      });
      expect(elsewhere.paths).toEqual([]);
    } finally {
      await s.close();
      await elsewhere.close();
    }
  });

  it("matches an allowed path on a segment boundary", async () => {
    const cells = {
      under: "GET {{api}}/products/1\nHTTP 200",
      exact: "GET {{api}}/products\nHTTP 200",
      beside: "GET {{api}}/products-old\nHTTP *",
      above: "GET {{api}}/products/../health\nHTTP *",
    };
    const s = await open({ "paths.hurl": notebookFile(cells) }, (api) => ({
      allow: [api + "/products"],
    }));

    try {
      const notebook = await s.notebook("paths.hurl");

      await notebook.start();
      await notebook.run(...Object.keys(cells));
      const state = await notebook.state();

      expect(
        Object.fromEntries(Object.keys(cells).map((id) => [id, ended(state, id)])),
      ).toEqual({
        under: "succeeded",
        exact: "succeeded",
        beside: "blocked",
        above: "blocked",
      });
    } finally {
      await s.close();
    }
  });

  it("refuses an allow entry that is not a URL prefix", async () => {
    await expect(open({}, { allow: ["http://user@127.0.0.1/"] })).rejects.toThrow(
      /allow takes http or https URLs/,
    );
  });

  it("never writes a response to a file, even from a GET", async () => {
    const s = await open({
      "output.hurl": notebookFile({
        saved: "GET {{api}}/health\n[Options]\noutput: overwritten.txt\nHTTP 200",
      }),
    });

    try {
      const notebook = await s.notebook("output.hurl");

      await notebook.start();
      await notebook.run("saved");
      expect(ended(await notebook.state(), "saved")).toBe("blocked");
      await expect(
        NodeFs.access(NodePath.join(s.root, "overwritten.txt")),
      ).rejects.toThrow();
    } finally {
      await s.close();
    }
  });

  it("reads a host file an option names only on a host that allows it", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-hurl-netrc-"),
    );
    const netrc = NodePath.join(directory, "netrc");
    const elsewhere = await outside();
    const cells = {
      netrc: `GET ${elsewhere.url}/with-netrc\n[Options]\nnetrc-file: ${netrc}\nHTTP 200`,
      cacert: `GET {{api}}/health\n[Options]\ncacert: ${netrc}\nHTTP 200`,
      pinned: "GET {{api}}/health\n[Options]\npinnedpubkey: sha256//AAAA\nHTTP 200",
    };

    await NodeFs.writeFile(netrc, "machine 127.0.0.1 login ada password hunter2\n");
    const closed = await open({ "files.hurl": notebookFile(cells) });
    const trusted = await open(
      { "files.hurl": notebookFile({ netrc: cells.netrc }) },
      { hostFiles: true },
    );

    try {
      const notebook = await closed.notebook("files.hurl");

      await notebook.start();
      await notebook.run(...Object.keys(cells));
      const state = await notebook.state();

      expect(ended(state, "netrc")).toBe("blocked");
      expect(ended(state, "cacert")).toBe("blocked");
      expect(ended(state, "pinned")).toBe("succeeded");
      expect(elsewhere.paths).toEqual([]);

      const opened = await trusted.notebook("files.hurl");

      await opened.start();
      await opened.run("netrc");
      expect(ended(await opened.state(), "netrc")).toBe("succeeded");
      expect(elsewhere.paths).toEqual(["/with-netrc"]);
    } finally {
      await closed.close();
      await trusted.close();
      await elsewhere.close();
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });
});
