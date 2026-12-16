/**
 * An engine defined here, which no source file of mori names, serves its documents as
 * a standalone host and runs its cells in a composite document beside JavaScript.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Client } from "@marimo-team/client";
import { expect, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as Cells from "@mori/core/Cells";
import type * as Engine from "@mori/core/Engine";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { Engines } from "../src/index.ts";
import { data, document, follow, latest, open, until } from "./host.ts";

/** A cell binds a name to a sum of numbers and names, such as `total = price + 3`. */
function parse(code: string): Cells.Cell {
  const load = /^(\w+) = mori\.load\((?:null|"([^"]*)")\)$/.exec(code);
  const exported = /^mori\.export\((\w+)\)$/.exec(code);
  const [name = "", sum = ""] = code.split(" = ");
  const terms = sum.split("+").map((term) => term.trim());

  if (load?.[1] !== undefined) {
    const handle = load[2] ?? null;

    return {
      defs: [load[1]],
      reads: [],
      error: null,
      form: { kind: "load", name: load[1], handle },
    };
  }
  if (exported?.[1] !== undefined) {
    return {
      defs: [],
      reads: [exported[1]],
      error: null,
      form: { kind: "export", name: exported[1] },
    };
  }
  if (!/^[a-z]\w*$/.test(name) || terms.some((term) => !/^(\w+|\d+)$/.test(term))) {
    const message = "Write a cell as name = term + term";

    return {
      defs: [],
      reads: [],
      error: {
        source: "sums",
        kind: "syntax-error",
        severity: "error",
        message,
        range: null,
        related: [],
      },
      form: null,
    };
  }

  return {
    defs: [name],
    reads: terms.filter((term) => /^\D/.test(term)),
    error: null,
    form: null,
  };
}

/** A runtime's namespace of numbers, which each execution reads and binds. */
const launch = () =>
  Effect.sync((): Cells.Session<Cells.Cell> => {
    const values = new Map<string, number>();
    const bind = (name: string, value: number): Cells.Done => {
      values.set(name, value);
      const preview = String(value);

      return {
        result: {
          status: "succeeded",
          output: { mimetype: "text/plain", data: preview },
          variables: [{ name, type: "number", preview }],
        },
        updated: [],
      };
    };
    const sum = (code: string) =>
      (code.split(" = ")[1] ?? "")
        .split("+")
        .reduce((total, term) => total + (values.get(term.trim()) ?? Number(term)), 0);

    return {
      run: ({ code, cell }) => Effect.sync(() => bind(cell.defs[0] ?? "", sum(code))),
      load: ({ name, text }) => Effect.sync(() => bind(name, Number(text))),
      export: ({ name }) =>
        Effect.succeed({
          result: {
            status: "succeeded",
            output: null,
            variables: [],
            json: String(values.get(name)),
          },
          updated: [],
        }),
      assign: (name, text) => Effect.sync(() => void values.set(name, Number(text))),
      forget: (names) =>
        Effect.sync(() => names.forEach((name) => values.delete(name))),
      read: (name) =>
        Effect.sync(() => {
          const value = values.get(name);

          return value === undefined ? null : Value.json(value);
        }),
    };
  });

const sums: Engine.Engine = {
  kind: "sums",
  name: "Sums",
  description: "Documents of named sums",
  language: "plaintext",
  logos: [],
  extensions: ["sums"],
  guides: {
    host: {
      title: "Sums",
      body: "Each cell binds a name to a sum, such as `total = price + 3`.",
    },
    cells: "`%%sums` cells bind a name to a sum, such as `total = price + 3`.",
  },
  load: async () => implementation,
};

const implementation = Cells.implement(sums, {
  comment: "#",
  parse,
  launch,
  forms: {
    accepts: (name) => /^[a-z]\w*$/.test(name),
    load: (name, handle) => `${name} = mori.load(${JSON.stringify(handle)})`,
    export: (name) => `mori.export(${name})`,
  },
});

/** The text of the latest output of `cellId` in a snapshot of `notebook`'s records. */
async function shown(notebook: ReturnType<Client["notebook"]>, cellId: string) {
  const stream = follow(notebook);

  try {
    await until(() => stream.state.ready);

    return latest(stream.state, cellId).output?.data;
  } finally {
    stream.close();
  }
}

it("serves a document of sums through the stock client and writes it back", async () => {
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-sums-"));
  const file = "# @cell price\nprice = 4\n\n# @cell total\ntotal = price + 3\n";
  const scope = Scope.makeUnsafe();

  try {
    await NodeFs.writeFile(NodePath.join(root, "prices.sums"), file);
    const host = await Effect.runPromise(
      Host.build(implementation.host({ root })).pipe(Scope.provide(scope)),
    );
    const app = Http.toWebHandler(Layer.succeed(Host.Service, host), { token: "sums" });
    const client = new Client("http://127.0.0.1" + Protocol.basePath, {
      token: "sums",
      // The host answers only requests addressed to it, as a listener on loopback would.
      fetch: (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);

        headers.set("host", "127.0.0.1");

        return app.handler(new Request(request, { headers }), {
          remoteAddress: "127.0.0.1",
          localPort: 80,
        });
      },
    });
    const records: Array<Protocol.NotebookRecord> = [];

    for await (const event of client.events()) {
      if (event.event === "notebook") {
        records.push(
          Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(event.data.notebook),
        );
      }
      if (event.event === "ready") {
        break;
      }
    }
    const record = records.find((item) => item.path === "prices.sums");

    if (record === undefined) {
      throw new Error("The host found no prices.sums");
    }

    const notebook = client.notebook(record.id);
    const handle = await Effect.runPromise(host.notebook(record.id));
    const finish = async (runId: string) =>
      (await Effect.runPromise(handle.awaitRun(runId)))?.state;

    await Effect.runPromise(handle.awaitRuntime(data(await notebook.start()).id));
    expect(
      await finish(data(await notebook.run({ cells: [{ id: "total" }] })).id),
    ).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(await shown(notebook, "total")).toBe("7");

    data(
      await notebook.edit([
        {
          kind: "replace_cell",
          base_etag: "*",
          cell: { id: "price", name: "price", code: "price = 10" },
        },
      ]),
    );
    await finish(data(await notebook.run({ cells: [{ id: "price" }] })).id);
    expect(await shown(notebook, "total")).toBe("13");

    data(await notebook.save());
    expect(await NodeFs.readFile(NodePath.join(root, "prices.sums"), "utf8")).toBe(
      file.replace("price = 4", "price = 10"),
    );
    await app.dispose();
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await NodeFs.rm(root, { recursive: true, force: true });
  }
});

it("runs sums cells in a composite document whose JavaScript reads them", async () => {
  const s = await open(
    {
      "prices.mori": document({
        price: "%%sums\nprice = 4",
        total: "%%sums\ntotal = price + 3",
        doubled: "%%js\nconst doubled = total * 2;",
      }),
    },
    { engines: [sums, Engines.js] },
  );

  try {
    const catalog = new Session.HostSession(
      Session.connect({ url: s.client.url, token: "compose" }),
    );
    try {
      const state = await catalog.waitFor((current) => current.phase === "live");
      const guide = state.guides.get("mori.compose");
      expect(guide?.body).toContain("`%%sums`");
      expect(guide?.body).not.toContain("`%%sql`");
    } finally {
      catalog.close();
    }
    const notebook = await s.notebook("prices.mori");
    const stream = follow(notebook.client);

    await until(() => stream.state.ready);
    await notebook.start();
    expect((await notebook.run("doubled")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    await until(() => latest(stream.state, "doubled").outcome !== undefined);
    expect(latest(stream.state, "total").output?.data).toBe("7");
    expect(latest(stream.state, "doubled").variables[0]?.preview).toBe("14");
    expect(stream.state.analysis?.cells["doubled"]?.parents).toEqual(["total"]);
    stream.close();
  } finally {
    await s.close();
  }
});

it("distinguishes a missing engine program from an unregistered marker", async () => {
  const missing = {
    ...sums,
    load: async () => ({
      ...implementation,
      requires: { program: "sums", find: () => undefined, hint: "Install sums." },
    }),
  };
  const s = await open(
    {
      "missing.mori": document({
        price: "%%sums\nprice = 4",
        query: "%%sql\nSELECT 1",
      }),
    },
    { engines: [missing] },
  );
  try {
    const notebook = await s.notebook("missing.mori");
    const session = new Session.NotebookSession(
      Session.connect({ url: s.client.url, token: "compose" }).notebook(notebook.id),
    );
    try {
      const state = await session.waitFor(
        (current) =>
          current.phase === "live" &&
          current.analysis !== null &&
          current.composite !== null,
      );
      expect(state.analysis?.cells.price?.diagnostics[0]?.kind).toBe(
        "engine-unavailable",
      );
      expect(state.analysis?.cells.query?.diagnostics[0]?.kind).toBe("unknown-engine");
      expect(Object.keys(state.composite?.engines ?? {})).toEqual(["sums"]);
      expect(state.composite?.engines.sums?.status).toBe("unavailable");
    } finally {
      session.close();
    }
  } finally {
    await s.close();
  }
});
