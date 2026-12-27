import * as Http from "@mori/protocol/Http";
import * as Output from "@mori/protocol/Output";
import * as Protocol from "@mori/core/Protocol";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { cellFile, data, result, until } from "@mori/core/testing/Served";
import * as Served from "@mori/core/testing/Served";
import type { State } from "@mori/core/testing/Served";
import * as Hurl from "../src/Hurl.ts";
import { make } from "../src/host.ts";
import { open } from "./host.ts";

const notebookFile = cellFile("#");

/** How a run ended, or undefined while it has not. */
const outcome = (run: Protocol.Run) =>
  run.state.status === "completed" ? run.state.outcome.kind : undefined;

const repository = "{{github}}/repos/marimo-team/marimo";

/** Creates a document on the JavaScript host, which changes it, so the cell is manual. */
const create = `POST {{js_api}}/notebooks
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
{"project_id": "js", "path": "made-{{newUuid}}.js"}
HTTP 201
[Captures]
notebook: jsonpath "$.id"`;

/** Reads a value of the document `create` made, which answers whatever its state is. */
const probe = (execution: string) =>
  `GET {{js_api}}/extensions/mori.value/notebooks/{{notebook}}/value?name=x&execution_id=${execution}&update=0\nAuthorization: Bearer {{js_token}}\nHTTP *`;

describe("requests", () => {
  it("chains a capture into the next request and binds typed values", async () => {
    const s = await open({
      "github.hurl": notebookFile({
        repo: `GET ${repository}\nHTTP 200\n[Captures]\nstars: jsonpath "$.stargazers_count"\nlicense: jsonpath "$.license"`,
        releases: `GET ${repository}/releases\n[Query]\nper_page: 4\nHTTP 200\n[Captures]\nlatest: jsonpath "$[0].tag_name"\nlisted: jsonpath "$"`,
        release: `GET ${repository}/releases/tags/{{latest}}\nHTTP 200\n[Captures]\nname: jsonpath "$.name"`,
      }),
    });

    try {
      const notebook = await s.notebook("github.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("releases"))).toBe("succeeded");
      expect(outcome(await notebook.run("release", "repo"))).toBe("succeeded");
      const state = await notebook.state();
      const variables = Object.fromEntries(
        state.variables.map((variable) => [variable.name, variable]),
      );

      expect(variables.name?.preview).toBe('"0.26.1"');
      expect(variables.stars).toMatchObject({ type: "number", preview: "23940" });
      expect(variables.license?.type).toBe("object");
      expect(variables.listed).toMatchObject({ type: "table", preview: "4 items" });
      expect(state.analysis?.cells.release?.refs).toEqual(["latest"]);
      expect(state.analysis?.cells.release?.parents).toEqual(["releases"]);
      expect(state.analysis?.cells.releases?.defs).toEqual(["latest", "listed"]);
      expect(s.github.requests.map((request) => request.path)).toContain(
        "/repos/marimo-team/marimo/releases/tags/0.26.1",
      );
    } finally {
      await s.close();
    }
  });

  it("shows a JSON list of objects as a table that clients query", async () => {
    const s = await open({
      "list.hurl": notebookFile({
        contributors: `GET ${repository}/contributors\n[Query]\nper_page: 5\nHTTP 200`,
      }),
    });

    try {
      const notebook = await s.notebook("list.hurl");

      await notebook.start();
      await notebook.run("contributors");
      const state = await notebook.state();
      const shown = result(state, "contributors");
      const { relation } = shown;
      const { exchange } = Http.detach(shown.output);

      expect(relation?.rows).toBe(5);
      expect(relation?.columns.map((column) => column.name)).toEqual([
        "login",
        "id",
        "type",
        "contributions",
        "html_url",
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
        repo: `GET ${repository} # see {{elsewhere}}\nHTTP 200`,
      }),
    });

    try {
      const notebook = await s.notebook("comment.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("repo"))).toBe("succeeded");
      expect(result(await notebook.state(), "repo").outcome?.kind).toBe("succeeded");
    } finally {
      await s.close();
    }
  });
});

describe("long responses", () => {
  it("caps a long text response and keeps its exchange beside the preview", async () => {
    const long = await local({ "content-type": "text/plain" }, "x".repeat(20_000));
    const s = await open({
      "long.hurl": notebookFile({ long: `GET ${long.url}/\nHTTP 200` }),
    });

    try {
      const notebook = await s.notebook("long.hurl");

      await notebook.start();
      await notebook.run("long");
      const capped = Output.detach(result(await notebook.state(), "long").output);
      const shown = Http.detach(capped.media);

      expect(capped.preview?.bytes).toBe(20_000);
      expect(shown.exchange).toMatchObject({ method: "GET", status: 200 });
      expect(shown.media?.mimetype).toBe("text/plain");
      expect(shown.media?.data.length).toBeLessThan(16_384);
    } finally {
      await s.close();
      await long.close();
    }
  });
});

describe("failures", () => {
  it("fails a cell whose assert fails, keeping the response on screen", async () => {
    const s = await open({
      "bad.hurl": notebookFile({
        missing: `GET ${repository}/releases/tags/0.0.0\nHTTP 200`,
        wrong: `GET ${repository}\nHTTP 200\n[Asserts]\njsonpath "$.license.spdx_id" == "MIT"`,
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
          message: "Assert failure: actual string <Apache-2.0>, expected string <MIT>",
        },
      });
    } finally {
      await s.close();
    }
  });

  it("names the request that failed, not a try that a retry made good", async () => {
    let asked = 0;
    const server = await answering((path) =>
      path === "/run"
        ? {
            status: 200,
            body: JSON.stringify({ status: (asked += 1) < 3 ? "queued" : "completed" }),
          }
        : { status: 404, body: "{}" },
    );
    const s = await open({
      "retry.hurl": notebookFile({
        run: `GET ${server.url}/run\n[Options]\nretry: 5\nretry-interval: 10ms\nHTTP 200\n[Asserts]\njsonpath "$.status" == "completed"\n\nGET ${server.url}/moved\nHTTP 200`,
      }),
    });

    try {
      const notebook = await s.notebook("retry.hurl");

      await notebook.start();
      expect(outcome(await notebook.run("run"))).toBe("failed");
      expect(asked).toBe(3);
      expect(result(await notebook.state(), "run").outcome).toMatchObject({
        kind: "failed",
        error: {
          name: "AssertError",
          message: expect.stringContaining("actual value is <404>"),
          range: { start: { line: 9 } },
        },
      });
    } finally {
      await s.close();
      await server.close();
    }
  });

  it("fails a request whose response is larger than a cell reads, and joins its commands", async () => {
    const server = await local(
      { "content-type": "text/plain" },
      "x".repeat(Hurl.maxBodyBytes + 1),
    );
    const s = await open(
      {
        "large.hurl": notebookFile({
          large: "GET {{server}}/first\nHTTP 200",
          twice: `GET ${repository}\nHTTP 200\nGET ${repository}/releases\nHTTP 200`,
        }),
      },
      { variables: { server: server.url } },
    );

    try {
      const notebook = await s.notebook("large.hurl");

      await notebook.start();
      await notebook.run("large", "twice");
      const state = await notebook.state();
      const twice = result(state, "twice");

      expect(result(state, "large").outcome).toMatchObject({
        kind: "failed",
        error: {
          name: "HttpError",
          message: "The response is larger than 32 MiB, the most a cell reads",
        },
      });
      expect(twice.outcome).toEqual({ kind: "succeeded" });
      expect(twice.console.match(/^curl /gm)).toHaveLength(2);
      expect(
        state.consoles.filter((item) => item.execution_id === twice.execution?.id),
      ).toHaveLength(1);
    } finally {
      await s.close();
      await server.close();
    }
  });

  it("surfaces a request that outlasts its max-time as a timeout", async () => {
    const s = await open(
      {
        "stream.hurl": notebookFile({
          catalog:
            "GET {{js_api}}/events\nAuthorization: Bearer {{js_token}}\n[Options]\nmax-time: 300ms\nHTTP 200",
        }),
      },
      {},
      { protocol: true },
    );

    try {
      const notebook = await s.notebook("stream.hurl");

      await notebook.start();
      await notebook.run("catalog");
      expect(result(await notebook.state(), "catalog").outcome).toMatchObject({
        kind: "failed",
        error: { name: "TimeoutError", message: expect.stringContaining("timed out") },
      });
    } finally {
      await s.close();
    }
  });

  it("ends a request to a stream when its run is cancelled", async () => {
    const s = await open(
      {
        "follow.hurl": notebookFile({
          follow: "GET {{js_api}}/events\nAuthorization: Bearer {{js_token}}\nHTTP 200",
        }),
      },
      {},
      { protocol: true },
    );

    try {
      const notebook = await s.notebook("follow.hurl");

      await notebook.start();
      const run = data(await notebook.client.run({ cells: [{ id: "follow" }] }));

      await until(async () =>
        (await notebook.state()).executions.some(
          (execution) => execution.state.status === "running",
        ),
      );
      data(await notebook.client.cancel({ runId: run.id }));
      const done = await notebook.finish(run.id);

      expect(outcome(done)).toBe("cancelled");
      expect(result(await notebook.state(), "follow").outcome?.kind).toBe("cancelled");
    } finally {
      await s.close();
    }
  });
});

describe("manual cells", () => {
  const cells = {
    per: `GET ${repository}/releases\n[Options]\nvariable: per=3\n[Query]\nper_page: {{per}}\nHTTP 200\n[Captures]\nsize: jsonpath "$" count`,
    create: `POST {{js_api}}/notebooks\nAuthorization: Bearer {{js_token}}\nIdempotency-Key: {{newUuid}}\n{"project_id": "js", "path": "made-{{size}}-{{newUuid}}.js"}\nHTTP 201\n[Captures]\nnotebook: jsonpath "$.id"`,
    placed: probe("unknown"),
    listed: `GET ${repository}/releases\n[Query]\nper_page: {{size}}\nHTTP 200`,
  };

  it("runs a write only when a run names it", async () => {
    const s = await open({ "made.hurl": notebookFile(cells) }, {}, { protocol: true });

    try {
      const notebook = await s.notebook("made.hurl");

      await notebook.start();
      const first = await notebook.run("per");

      expect(outcome(first)).toBe("succeeded");
      let state = await notebook.state();

      expect(result(state, "listed").outcome?.kind).toBe("succeeded");
      expect(result(state, "create").execution).toBeUndefined();

      const skipped = await notebook.run("placed");

      expect(outcome(skipped)).toBe("succeeded");
      state = await notebook.state();
      expect(result(state, "placed").outcome).toMatchObject({
        kind: "skipped",
        reason: "manual",
        related: [{ cell_id: "create" }, { cell_id: "placed" }],
      });

      await notebook.run("create");
      state = await notebook.state();
      expect(result(state, "create").outcome?.kind).toBe("succeeded");
      expect(result(state, "placed").outcome?.kind).toBe("succeeded");

      const created = result(state, "create").execution?.id;

      await notebook.replace("per", cells.per.replace("per=3", "per=4"));
      await notebook.run("per");
      state = await notebook.state();
      expect(result(state, "create").execution?.id).toBe(created);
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
    const s = await open(
      {
        "held.hurl": notebookFile({
          create,
          write: `POST {{js_api}}/notebooks/{{notebook}}/edits\nAuthorization: Bearer {{js_token}}\nIdempotency-Key: {{newUuid}}\n{"changes": [{"kind": "create_cell", "cell": {"id": "x", "code": "const x = 1;"}}]}\nHTTP 200\n[Captures]\netag: jsonpath "$.cells.x.etag"`,
          status: probe("{{etag}}"),
          read: probe("unknown"),
          relayed: `GET ${repository}/releases\n[Query]\nper_page: {{etag}}\nHTTP *\n[Captures]\nkind: status`,
          reader: `GET ${repository}/releases\n[Query]\nper_page: {{kind}}\nHTTP *`,
        }),
      },
      {},
      { protocol: true },
    );

    try {
      const notebook = await s.notebook("held.hurl");

      await notebook.start();
      await notebook.run("create");
      await notebook.run("write");
      let state = await notebook.state();
      const write = result(state, "write").execution?.id;
      const status = result(state, "status");
      const read = result(state, "read").execution?.id;

      expect(status.outcome?.kind).toBe("succeeded");
      await notebook.run("create");
      state = await notebook.state();
      expect(result(state, "write").execution?.id).toBe(write);
      expect(result(state, "status").execution?.id).toBe(status.execution?.id);
      expect(result(state, "status").output).toEqual(status.output);
      expect(result(state, "read").execution?.id).not.toBe(read);
      expect(result(state, "read").outcome?.kind).toBe("succeeded");

      await notebook.run("status");
      expect(result(await notebook.state(), "status").outcome).toMatchObject({
        kind: "skipped",
        reason: "manual",
        related: [{ cell_id: "write" }, { cell_id: "status" }],
      });

      const reader = result(await notebook.state(), "reader");

      expect(reader.outcome?.kind).toBe("succeeded");
      await notebook.run("relayed");
      state = await notebook.state();
      expect(result(state, "relayed").outcome).toMatchObject({ reason: "manual" });
      expect(result(state, "reader").execution?.id).toBe(reader.execution?.id);
    } finally {
      await s.close();
    }
  });
});

describe("sessions and caches", () => {
  it("keeps a session cookie for later requests in the runtime", async () => {
    const session = await signIn();
    const s = await open({
      "session.hurl": notebookFile({
        login: `POST ${session.url}/session\nHTTP 204`,
        me: `GET ${session.url}/me\nHTTP 200`,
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
      await session.close();
    }
  });

  it("describes validators and lifetime, and a 304 as revalidated", async () => {
    const s = await open({
      "cache.hurl": notebookFile({
        repo: `GET ${repository}\nHTTP 200\n[Captures]\netag: header "ETag"`,
        check: `GET ${repository}\nIf-None-Match: {{etag}}\nHTTP 304`,
      }),
    });

    try {
      const notebook = await s.notebook("cache.hurl");

      await notebook.start();
      await notebook.run("repo", "check");
      const state = await notebook.state();
      const repo = Http.detach(result(state, "repo").output);
      const check = Http.detach(result(state, "check").output);

      expect(repo.exchange?.cache).toMatchObject({
        etag: expect.stringMatching(/^W\/"[0-9a-f]{64}"$/),
        revalidated: false,
      });
      expect(
        Date.parse(repo.exchange!.cache.expires_at!) -
          Date.parse(repo.exchange!.started_at),
      ).toBeGreaterThanOrEqual(59_000);
      expect(check.exchange?.cache.revalidated).toBe(true);
      expect(check.media).toEqual({ mimetype: "text/plain", data: "304 Not Modified" });
      expect(s.github.requests.map((request) => request.status)).toEqual([200, 304]);
    } finally {
      await s.close();
    }
  });
});

/**
 * A loopback server that signs a client in with a `session` cookie on `POST /session`
 * and answers `GET /me` with 200 while the cookie comes back, and 401 otherwise.
 */
async function signIn() {
  const server = NodeHttp.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/session") {
      response.writeHead(204, { "set-cookie": "session=s1; Path=/; HttpOnly" });
    } else {
      response.writeHead(
        /(?:^|;\s*)session=s1(?:;|$)/.test(request.headers.cookie ?? "") ? 200 : 401,
      );
    }
    response.end();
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
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

/**
 * A loopback server answering every request with `headers` and `body`, which records
 * the paths it was asked for.
 */
const local = (headers: Readonly<Record<string, string>> = {}, body = "{}") =>
  answering(() => ({ status: 200, headers, body }));

/** A loopback server that answers each path as `answer` says, with JSON by default. */
async function answering(
  answer: (path: string) => {
    readonly status: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body: string;
  },
) {
  const paths: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    const path = request.url ?? "";
    paths.push(path);
    const { status, headers, body } = answer(path);
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(body);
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
    // An allowed server whose answer names the one outside the list.
    const pointer = await local({}, JSON.stringify({ next: elsewhere.url }));
    const cells = {
      inside: `GET ${repository}?id={{newUuid}}\nHTTP 200`,
      secret: `GET ${repository}?key={{token}}\nHTTP 200`,
      trusted: `GET ${repository}\n[Options]\nlocation-trusted: true\nHTTP *`,
      option: `GET {{github}}/via-option\n[Options]\nvariable: github=${elsewhere.url}\nHTTP *`,
      capture: `GET ${pointer.url}/\nHTTP 200\n[Captures]\ngithub: jsonpath "$.next"\n\nGET {{github}}/via-capture\nHTTP *`,
      userinfo: `GET {{github}}@127.0.0.1:${elsewhere.port}/via-userinfo\nHTTP *`,
      unresolved: "GET {{github}}{{missing}}/x\nHTTP *",
      sibling: "GET {{github}}0/x\nHTTP *",
    };
    // A notebook each, because two of them set `github` and would define it twice.
    const s = await open(
      Object.fromEntries(
        Object.entries(cells).map(([id, code]) => [
          id + ".hurl",
          notebookFile({ [id]: code }),
        ]),
      ),
      ({ github }) => ({
        allow: [github, pointer.url],
        secrets: { token: Redacted.make("policy-secret") },
      }),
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
      await pointer.close();
    }
  });

  it("matches an allowed path on a segment boundary", async () => {
    const cells = {
      under: `GET ${repository}/releases/tags/0.26.1\nHTTP 200`,
      exact: `GET ${repository}/releases\nHTTP 200`,
      beside: `GET ${repository}/releases-old\nHTTP *`,
      above: `GET ${repository}/releases/../contributors\nHTTP *`,
    };
    const s = await open({ "paths.hurl": notebookFile(cells) }, ({ github }) => ({
      allow: [github + "/repos/marimo-team/marimo/releases"],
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
        saved: `GET ${repository}\n[Options]\noutput: overwritten.txt\nHTTP 200`,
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
      cacert: `GET ${repository}\n[Options]\ncacert: ${netrc}\nHTTP 200`,
      pinned: `GET ${repository}\n[Options]\npinnedpubkey: sha256//AAAA\nHTTP 200`,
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

it("refuses a transfer in scratch code, which nothing would move", async () => {
  const s = await open({ "a.hurl": notebookFile({ note: "# A note" }) });

  try {
    const notebook = await s.notebook("a.hurl");

    await notebook.start();
    for (const code of ['# x = mori.load("x.json")', "# x = mori.load(null)"]) {
      const { id } = await notebook.execute(code);
      const { executions } = await notebook.state();

      expect(executions.find((item) => item.run_id === id)?.state).toMatchObject({
        outcome: { kind: "failed", error: { kind: "transfer", name: "TransferError" } },
      });
    }
  } finally {
    await s.close();
  }
});

it("reads body files from the workspace, or else beside the document", async () => {
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-workspace-"));
  const bodies: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    void request
      .setEncoding("utf8")
      .toArray()
      .then((parts) => {
        bodies.push(parts.join(""));
        response.end();
      });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = address !== null && typeof address === "object" ? address.port : 0;

  await NodeFs.mkdir(NodePath.join(root, "sub"));
  await NodeFs.writeFile(NodePath.join(root, "body.txt"), "workspace");
  await NodeFs.writeFile(NodePath.join(root, "sub/body.txt"), "a folder of it");
  try {
    for (const workspace of [root, undefined]) {
      const s = await Served.open(
        make({ variables: { server: `http://127.0.0.1:${port}` } }),
        {
          "sub/a.hurl": notebookFile({ send: "GET {{server}}/\nfile,body.txt;" }),
          "sub/body.txt": "beside the document",
        },
        { workspace },
      );

      try {
        const notebook = await s.notebook("sub/a.hurl");

        await notebook.start();
        await notebook.run("send");
      } finally {
        await s.close();
      }
    }
    expect(bodies).toEqual(["workspace", "beside the document"]);
  } finally {
    server.close();
    await NodeFs.rm(root, { recursive: true, force: true });
  }
});
