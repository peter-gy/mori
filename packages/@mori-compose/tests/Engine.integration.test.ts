/**
 * An engine defined here, which no source file of mori names, serves its documents as
 * a standalone host and runs its cells in a composite document beside JavaScript.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Session from "@mori/clients/Session";
import * as CellFile from "@mori/core/CellFile";
import * as Cells from "@mori/core/Cells";
import type * as Engine from "@mori/core/Engine";
import * as Host from "@mori/core/Host";
import * as Value from "@mori/core/Value";
import * as Guide from "@mori/protocol/Guide";
import { data, open as serve, result } from "@mori/core/testing/Served";
import { Effect, Layer } from "effect";
import { ComposeHost, Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

/**
 * A cell binds a name to a sum of numbers and names, such as `total = price + 3`, or to a
 * number that clients can move, such as `rate = live(3, 0, 10)`.
 */
function parse(code: string): Cells.Cell {
  const load = /^(\w+) = mori\.load\((?:null|"([^"]*)")\)$/.exec(code);
  const live = /^([a-z]\w*) = live\((\d+), (\d+), (\d+)\)$/.exec(code);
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
  if (live?.[1] !== undefined) {
    const [, id, value, min, max] = live;

    return {
      defs: [id],
      reads: [],
      error: null,
      form: {
        kind: "live",
        name: id,
        value: Number(value),
        control: { kind: "number", min: Number(min), max: Number(max), step: 1 },
        problem: null,
      },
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

/** The numbers of a runtime, which clients can change when they are live. */
interface Numbers extends Cells.Session<Cells.Cell> {
  readonly assign: (commit: Cells.Commit<Cells.Cell>) => Effect.Effect<void>;
}

/** A runtime's namespace of numbers, which each execution reads and binds. */
const launch = () =>
  Effect.sync((): Numbers => {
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
      assign: ({ name, text }) =>
        Effect.sync(() => void values.set(name, Number(text))),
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
  formats: [CellFile.make("#")],
  parse,
  open: () => Effect.succeed({ launch }),
  assign: (session: Numbers, commit) => session.assign(commit),
  forms: {
    accepts: (name) => /^[a-z]\w*$/.test(name),
    load: (name, handle) => `${name} = mori.load(${JSON.stringify(handle)})`,
  },
});

it("serves a document of sums through the stock client, writes it back, and reopens it", async () => {
  const file = "# @cell price\nprice = 4\n\n# @cell total\ntotal = price + 3\n";
  const saved = file.replace("price = 4", "price = 10");
  const s = await serve(implementation, { "prices.sums": file });

  try {
    const notebook = await s.notebook("prices.sums");

    await notebook.start();
    expect((await notebook.run("total")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(result(await notebook.state(), "total").output?.data).toBe("7");

    await notebook.replace("price", "price = 10");
    await notebook.run("price");
    expect(result(await notebook.state(), "total").output?.data).toBe("13");

    data(await notebook.client.save());
    expect(await NodeFs.readFile(NodePath.join(s.root, "prices.sums"), "utf8")).toBe(
      saved,
    );
  } finally {
    await s.close();
  }

  const reopened = await serve(implementation, { "prices.sums": saved });

  try {
    const notebook = await reopened.notebook("prices.sums");

    await notebook.start();
    await notebook.run("total");
    expect(result(await notebook.state(), "total").output?.data).toBe("13");
  } finally {
    await reopened.close();
  }
});

it("moves a live number through the engine's own host and through a composite", async () => {
  const engines = [sums, Engines.js];
  const alone = await serve(implementation, {
    "prices.sums":
      "# @cell price\nprice = live(4, 0, 10)\n\n# @cell total\ntotal = price + 3\n",
  });
  const composite = await open(
    {
      "prices.mori": document({
        price: "%%sums\nprice = live(4, 0, 10)",
        total: "%%js\nconst total = price + 3;",
      }),
    },
    { engines },
  );

  try {
    for (const { notebook: book, target } of [
      { notebook: await alone.notebook("prices.sums"), target: alone },
      {
        notebook: await composite.notebook("prices.mori"),
        target: { url: composite.client.url, token: "compose" },
      },
    ]) {
      const session = new Session.NotebookSession(
        Session.connect({ url: target.url, token: target.token }).notebook(book.id),
      );
      const shows = (total: string) =>
        session.waitFor(({ variables }) =>
          variables
            .values()
            .some(({ name, preview }) => name === "total" && preview === total),
        );

      try {
        await session.ready;
        await book.start();
        await book.run("price");
        await shows("7");
        const held = session.state.bindings.get("price");

        expect(held).toMatchObject({ value: 4, control: { min: 0, max: 10, step: 1 } });
        const committed = await session.client.commitBinding("price", {
          runtime_id: held?.runtime_id ?? "",
          revision: 0,
          value: 9,
        });

        expect(committed).toMatchObject({ ok: true, data: { value: 9 } });
        await shows("12");
      } finally {
        session.close();
      }
    }
  } finally {
    await alone.close();
    await composite.close();
  }
});

it("runs sums cells in a composite document, hands values both ways, and rebuilds them after a restart", async () => {
  const state = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-sums-state-"),
  );
  const s = await open(
    {
      "prices.mori": document({
        price: "%%sums\nprice = 4",
        total: "%%sums\ntotal = price + 3",
        doubled: "%%js\nconst doubled = total * 2;",
        again: "%%sums\nagain = doubled + 0",
      }),
    },
    { engines: [sums, Engines.js], state },
  );
  /** The engine folders of the host's instance directory, by engine kind. */
  const folders = async () =>
    (
      await Promise.all(
        (await NodeFs.readdir(state)).map((instance) =>
          NodeFs.readdir(NodePath.join(state, instance, "engines")).catch(() => []),
        ),
      )
    ).flat();

  try {
    const catalog = new Session.HostSession(
      Session.connect({ url: s.client.url, token: "compose" }),
    );
    try {
      const live = await catalog.waitFor((current) => current.phase === "live");
      const guide = live.guides.get("mori.compose");
      expect(guide?.body).toContain("`%%sums`");
      expect(guide?.body).not.toContain("`%%sql`");
      // The guide for every notebook comes before the ones for the cells of an engine.
      expect([...live.guides.values()].map(({ id, layer }) => [id, layer])).toEqual([
        ["mori.compose", "host"],
        ["mori.compose.sums", "host"],
        ["mori.compose.js", "host"],
      ]);

      // An engine whose language says nothing of it still reaches agents with its guide.
      const { id } = await s.notebook("prices.mori");
      const session = new Session.NotebookSession(
        Session.connect({ url: s.client.url, token: "compose" }).notebook(id),
      );
      try {
        const engines = Session.engines(
          await session.waitFor((current) => current.phase === "live"),
        );
        expect(engines).toEqual(["sums", "js"]);
        expect(
          Guide.compose({
            guides: live.guides.values(),
            projectId: null,
            engines,
          }).text,
        ).toContain("`%%sums` cells bind a name");
      } finally {
        session.close();
      }
    } finally {
      catalog.close();
    }
    const notebook = await s.notebook("prices.mori");
    const stream = follow(notebook.client);

    try {
      await until(() => stream.state.ready);
      await notebook.start();
      expect((await notebook.run("again")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "again").outcome !== undefined);
      expect(latest(stream.state, "total").output?.data).toBe("7");
      expect(latest(stream.state, "doubled").variables[0]?.preview).toBe("14");
      expect(latest(stream.state, "again").output?.data).toBe("14");
      expect(stream.state.analysis?.cells["doubled"]?.parents).toEqual(["total"]);
      expect(stream.state.analysis?.cells["again"]?.parents).toEqual(["doubled"]);
      expect(await folders()).toEqual(expect.arrayContaining(["js", "sums"]));

      const before = latest(stream.state, "again").execution?.id;
      await notebook.restart();
      await notebook.run("again");
      await until(() => latest(stream.state, "again").execution?.id !== before);
      await until(() => latest(stream.state, "again").outcome !== undefined);
      expect(latest(stream.state, "again").output?.data).toBe("14");
    } finally {
      stream.close();
    }
  } finally {
    await s.close();
  }

  try {
    expect(await folders()).toEqual([]);
  } finally {
    await NodeFs.rm(state, { recursive: true, force: true });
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
          Session.isComposite(current),
      );
      expect(state.analysis?.cells.price?.diagnostics[0]).toMatchObject({
        kind: "engine-unavailable",
        message: "This host has no sums engine. Install sums.",
      });
      expect(state.analysis?.cells.query?.diagnostics[0]?.kind).toBe("unknown-engine");
      expect(Session.engines(state)).toEqual(["sums"]);
    } finally {
      session.close();
    }
  } finally {
    await s.close();
  }
});

it.each([
  {
    step: "load",
    declaration: {
      ...sums,
      load: () => Promise.reject(new Error("Cannot find module '@mori/sums/host'")),
    },
    detail: "The Sums engine failed to load: Cannot find module '@mori/sums/host'",
  },
  {
    step: "find its program",
    declaration: {
      ...sums,
      load: async () => ({
        ...implementation,
        requires: {
          program: "sums",
          hint: "Install sums.",
          find: () => {
            throw new Error("Cannot search PATH");
          },
        },
      }),
    },
    detail: "The Sums engine failed to load: Cannot search PATH",
  },
  {
    step: "start",
    declaration: {
      ...sums,
      load: async () => ({
        ...implementation,
        host: () =>
          Layer.effect(
            Host.Service,
            Effect.sync(() => {
              throw new Error("The sums service is down");
            }),
          ),
      }),
    },
    detail: "The Sums engine failed to start: The sums service is down",
  },
])(
  "fails the composite host with the engine's name when the engine cannot $step, and releases what it started",
  async ({ declaration, detail }) => {
    const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-sums-"));
    const state = NodePath.join(root, ".state");

    try {
      const exit = await Effect.runPromiseExit(
        ComposeHost.make({ root, state, engines: [Engines.js, declaration] }).pipe(
          Effect.scoped,
        ),
      );

      expect(exit).toMatchObject({
        _tag: "Failure",
        cause: { reasons: [{ error: { detail } }] },
      });
      expect(await NodeFs.readdir(state)).toEqual([]);
    } finally {
      await NodeFs.rm(root, { recursive: true, force: true });
    }
  },
);
