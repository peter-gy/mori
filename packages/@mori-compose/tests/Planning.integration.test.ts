/**
 * Every engine runs the same cells of the same document, and each ends the same way.
 *
 * A random document of numbers is written in each language: a cell holds a number plus
 * the cells it reads. The same edits, switches and runs are played on every engine. A
 * client then runs the stale cells once, which has to show the sums that the test adds up
 * itself and leave nothing stale.
 */
import * as NodeHttp from "node:http";
import * as Served from "@mori/core/testing/Served";
import * as Judgments from "@mori/clients/Judgments";
import * as Session from "@mori/clients/Session";
import type * as Engine from "@mori/core/Engine";
import * as Cpp from "@mori/cpp/host";
import * as Hurl from "@mori/hurl";
import * as HurlHost from "@mori/hurl/host";
import * as Js from "@mori/js/host";
import * as Lua from "@mori/lua/host";
import * as Malloy from "@mori/malloy/host";
import * as Mojo from "@mori/mojo/host";
import * as R from "@mori/r/host";
import * as Sql from "@mori/sql/host";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, open } from "./host.ts";
import * as Programs from "./programs.ts";

/** A cell of the document. */
interface Slot {
  readonly number: number;
  readonly reads: ReadonlyArray<string>;
  /** Whether its code throws. */
  readonly broken: boolean;
  readonly disabled: boolean;
  /** Whether it changes something, so that it runs only when a run names it. */
  readonly manual?: boolean;
  /** The name it defines. Defaults to its id. */
  readonly defines?: string;
}

/** An empty document an engine serves, and how the engine writes a cell of it. */
interface Language {
  readonly write: (id: string, slot: Slot) => string;
  readonly serve: (onCellChange: "autorun" | "lazy") => Promise<{
    readonly notebook: Served.Notebook;
    /** What a client sees of it. */
    readonly session: Session.NotebookSession;
    readonly close: () => Promise<void>;
  }>;
}

const follow = (
  { url, token }: { readonly url: string; readonly token: string },
  { id }: Served.Notebook,
) => new Session.NotebookSession(Session.connect({ url, token }).notebook(id));

const sum = ({ number, reads }: Slot) => [number, ...reads].join(" + ");
const query = (id: string, slot: Slot, error: string) =>
  `${id} = mo.sql(f"""SELECT ${[slot.broken ? error : slot.number, ...slot.reads.map((name) => `(SELECT v FROM ${name})`)].join(" + ")} AS v""")`;

/** An engine whose documents are files, which start with a cell that only holds a note. */
const file = (
  engine: Engine.Implementation,
  path: string,
  comment: string,
  write: Language["write"],
  text = Served.cellFile(comment)({ note: comment }),
): Language => ({
  write,
  serve: async (onCellChange) => {
    const served = await Served.open(engine, { [path]: text }, { onCellChange });

    const notebook = await served.notebook(path);

    return { notebook, session: follow(served, notebook), close: served.close };
  },
});

/** A scratch database of the SQL engine. */
const database = (
  scratchEngine: "duckdb" | "sqlite",
  write: Language["write"],
): Language => ({
  write,
  serve: async (onCellChange) => {
    const served = await Served.open(Sql.make({ scratchEngine }), async () => {}, {
      onCellChange,
    });
    const { id } = Served.data(
      await served.client.createNotebook({ name: "sums", project_id: "sql" }),
    );

    const notebook = await Served.attach(served.client, served.host, id);

    return { notebook, session: follow(served, notebook), close: served.close };
  },
});

/** Cells of one engine in a composite document. */
const composite = (
  write: Language["write"],
  engines: ReadonlyArray<Engine.Engine> = [Engines.js, Engines.sql],
): Language => ({
  write,
  serve: async (onCellChange) => {
    const source = await open({ "sums.mori": document({}) }, { engines, onCellChange });
    const { id } = await source.notebook("sums.mori");

    const notebook = await Served.attach(source.client, source.host, id);

    return {
      notebook,
      session: follow({ url: String(source.client.url), token: "compose" }, notebook),
      close: source.close,
    };
  },
});

const request: Language["write"] = (id, { number, reads, broken, manual }) => {
  const terms = [number, ...reads.map((name) => `{{${name}}}`)];
  const query = terms.map((term) => `of=${term}`).join("&");

  return [
    `${manual === true ? "POST" : "GET"} {{server}}/${broken ? "broken" : "sum"}?${query}`,
    "HTTP 200",
    "[Captures]",
    `${id}: jsonpath "$.sum"`,
  ].join("\n");
};

/** Requests to a server that adds the numbers of a query, `/sum?of=1&of=2`. */
const requests = (language: (settings: Hurl.Settings) => Language): Language => ({
  write: language({}).write,
  serve: async (onCellChange) => {
    const server = NodeHttp.createServer((incoming, response) => {
      const { pathname, searchParams } = new URL(
        incoming.url ?? "/",
        "http://localhost",
      );
      const added = searchParams
        .getAll("of")
        .reduce((left, of) => left + Number(of), 0);

      response.statusCode = pathname === "/sum" ? 200 : 500;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ sum: added }));
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const port = address !== null && typeof address === "object" ? address.port : 0;
    const { close, ...served } = await language({
      variables: { server: `http://127.0.0.1:${port}` },
    }).serve(onCellChange);

    return {
      ...served,
      close: async () => {
        await close();
        server.close();
      },
    };
  },
});

const js: Language["write"] = (id, slot) =>
  `const ${id} = ${slot.broken ? `(() => { throw new Error("broken"); })() + ` : ""}${sum(slot)};`;
const duckdb: Language["write"] = (id, slot) =>
  query(id, slot, "error('broken')::INTEGER");

const languages = {
  JavaScript: file(Js.implementation, "sums.js", "//", js),
  Lua: file(
    Lua.implementation,
    "sums.lua",
    "--",
    (id, slot) =>
      `local ${id} = ${slot.broken ? `error("broken") + ` : ""}${sum(slot)}`,
  ),
  R: file(
    R.implementation,
    "sums.R",
    "#",
    (id, slot) => `${id} <- ${slot.broken ? `stop("broken") + ` : ""}${sum(slot)}`,
  ),
  "C++": file(
    Cpp.implementation,
    "sums.cpp",
    "//",
    (id, slot) =>
      `double ${id} = ${slot.broken ? "vector<double>{}.at(9) + " : ""}${sum(slot)};`,
  ),
  // A cell is a query of one row, which joins the rows of the cells it reads.
  Malloy: file(
    Malloy.implementation,
    "sums.malloynb",
    "",
    (id, { number, reads, broken }) =>
      [
        `query: ${id} is duckdb.sql("""SELECT ${broken ? "error('broken')::INTEGER" : number} AS n""")`,
        ...(reads.length === 0 ? [] : [` extend { join_cross: ${reads.join(", ")} }`]),
        ` -> { select: v is ${["n", ...reads.map((name) => name + ".v")].join(" + ")} }`,
      ].join(""),
    ">>>markdown // @cell note\nSums\n",
  ),
  Hurl: requests((settings) =>
    file(HurlHost.make(settings), "sums.hurl", "#", request),
  ),
  DuckDB: database("duckdb", duckdb),
  SQLite: database("sqlite", (id, slot) =>
    query(id, slot, "abs(-9223372036854775807 - 1)"),
  ),
  "composite JavaScript": composite((id, slot) => "%%js\n" + js(id, slot)),
  "composite SQL": composite((id, slot) => "%%sql\n" + duckdb(id, slot)),
} satisfies Readonly<Record<string, Language>>;

/** Mojo, where it is installed. Every edit takes a compiler run of up to a second. */
const compiled: Readonly<Record<string, Language>> = Served.installed(
  Mojo.implementation,
)
  ? {
      Mojo: file(
        Mojo.implementation,
        "sums.mojo",
        "#",
        (id, slot) =>
          `${slot.broken ? 'if True:\n    raise Error("broken")\n' : ""}var ${id} = ${sum(slot)}`,
      ),
    }
  : {};

/** The languages with cells that change something, alone and in a composite document. */
const changing = {
  Hurl: languages.Hurl,
  "composite Hurl": requests((settings) =>
    composite((id, slot) => "%%hurl\n" + request(id, slot), [Hurl.make(settings)]),
  ),
} satisfies Readonly<Record<string, Language>>;

const ids = ["x1", "x2", "x3", "x4", "x5"];

type Step =
  | { readonly kind: "write"; readonly id: string; readonly slot: Slot }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "run"; readonly ids: ReadonlyArray<string> };

/**
 * Steps on a document with `turns` edits, and what a run of the whole document shows after
 * the last. With `changes`, some of its cells change something.
 */
function play(seed: number, { changes = false, turns = 12 } = {}) {
  const next = Programs.random(seed);
  const cells = new Map<string, Slot>();
  const steps: Array<Step> = [];
  const write = (id: string, slot: Slot) => {
    cells.set(id, slot);
    steps.push({ kind: "write", id, slot });
  };
  const fresh = (id: string): Slot => ({
    number: 1 + next(50),
    reads: ids
      .slice(0, ids.indexOf(id))
      .filter((name) => cells.has(name) && next(10) < 4),
    broken: next(8) === 0,
    disabled: next(10) === 0,
    ...(changes && { manual: next(3) === 0 }),
  });

  for (const id of ids) {
    write(id, fresh(id));
  }
  steps.push({ kind: "run", ids });

  for (let turn = 0; turn < turns; turn++) {
    const id = ids[next(ids.length)] ?? "x1";
    const slot = cells.get(id);

    if (slot === undefined) {
      write(id, fresh(id));
    } else {
      switch (next(6)) {
        case 0:
          // A compiler refuses a name nothing defines, where an interpreter first runs the
          // cell, so no cell is left reading a deleted one.
          if (![...cells.values()].some(({ reads }) => reads.includes(id))) {
            cells.delete(id);
            steps.push({ kind: "delete", id });
          }
          break;
        case 1:
        case 2:
          write(id, { ...slot, disabled: !slot.disabled });
          break;
        case 3:
          write(id, { ...slot, broken: !slot.broken });
          break;
        case 4:
          // Every other cell may read from `x5` as well, which closes a cycle now and then.
          write(id, { ...slot, reads: id === "x5" || !cells.has("x5") ? [] : ["x5"] });
          break;
        default:
          write(id, fresh(id));
      }
    }
    const named = ids.filter((name) => cells.has(name) && next(3) === 0);

    if (named.length > 0) {
      steps.push({ kind: "run", ids: named });
    }
  }

  return { steps, cells };
}

/** Whether every run skips a cell, because it or a cell above it is disabled. */
const isIdle = (
  cells: ReadonlyMap<string, Slot>,
  id: string,
  above: ReadonlyArray<string> = [],
): boolean =>
  !above.includes(id) &&
  (cells.get(id)?.disabled === true ||
    (cells.get(id)?.reads ?? []).some((name) => isIdle(cells, name, [...above, id])));

/** The sum a cell holds, or null while it or a cell it needs cannot run. */
function total(
  cells: ReadonlyMap<string, Slot>,
  id: string,
  above: ReadonlyArray<string> = [],
): number | null {
  const slot = cells.get(id);

  if (slot === undefined || slot.broken || slot.disabled || above.includes(id)) {
    return null;
  }
  const parts = slot.reads.map((name) => total(cells, name, [...above, id]));

  return parts.reduce<number | null>(
    (left, right) => (left === null || right === null ? null : left + right),
    slot.number,
  );
}

/** What a run evaluated, and how each cell ended, or why it was skipped. */
const ended = (state: Served.State, runId: string) =>
  state.executions
    .filter(({ run_id }) => run_id === runId)
    .map(({ cell_id, state: { status, ...rest } }) => {
      const outcome = status === "completed" && "outcome" in rest ? rest.outcome : null;

      return `${cell_id} ${outcome?.kind === "skipped" ? outcome.reason : outcome?.kind}`;
    })
    .toSorted();

/** The number a cell shows, in a table or as the value it bound. */
const shown = (state: Served.State, id: string) => {
  const { outcome, output, variables } = Served.result(state, id);

  return outcome?.kind === "succeeded"
    ? Number(
        /<td[^>]*>(-?\d+)/.exec(output?.data ?? "")?.[1] ??
          variables[0]?.preview?.replace(/^\[1\] /, ""),
      )
    : null;
};

/** Plays `steps` in one language and answers how every run ended, and the last sums. */
async function run(
  { write, serve }: Language,
  steps: ReadonlyArray<Step>,
  onCellChange: "autorun" | "lazy",
) {
  const { notebook, session, close } = await serve(onCellChange);
  const known = new Set<string>();

  try {
    await notebook.start();
    const runs: Array<ReadonlyArray<string>> = [];

    for (const step of steps) {
      if (step.kind === "run") {
        const { id } = await notebook.run(...step.ids);

        runs.push(ended(await notebook.state(), id));
        continue;
      }
      if (step.kind === "delete") {
        known.delete(step.id);
        Served.data(
          await notebook.client.edit([
            { kind: "delete_cell", id: step.id, base_etag: "*" },
          ]),
        );
        continue;
      }
      const cell = {
        id: step.id,
        name: step.id,
        code: write(step.slot.defines ?? step.id, step.slot),
        config: { disabled: step.slot.disabled },
      };

      Served.data(
        await notebook.client.edit([
          known.has(step.id)
            ? { kind: "replace_cell", base_etag: "*", cell }
            : { kind: "create_cell", cell },
        ]),
      );
      known.add(step.id);
    }
    /** What a client that knows the document as it is would run. */
    const stale = async (): Promise<ReadonlyArray<string>> => {
      const { cells } = await notebook.state();
      const state = await session.waitFor(
        (seen) =>
          Session.analysis(seen) !== null &&
          cells.every(({ id, etag }) => seen.cells.get(id)?.etag === etag) &&
          [...seen.runs.values()].every((item) => item.state.status === "completed"),
      );

      return Judgments.of(state).needs.stale.filter((id) => known.has(id));
    };
    const pressed = await stale();

    if (pressed.length > 0) {
      const { id } = await notebook.run(...pressed);

      await session.settled(id);
    }
    // One run of the stale cells leaves nothing that running it again would change.
    expect(await stale(), `stale after running ${pressed.join(", ")}`).toEqual([]);
    const state = await notebook.state();

    return {
      runs,
      sums: Object.fromEntries(
        [...known].toSorted().map((id) => [id, shown(state, id)]),
      ),
    };
  } finally {
    session.close();
    await close();
  }
}

/**
 * Plays `steps` in every language, and expects the same runs and `sums` of each. A cell
 * that every run skips keeps what it showed before, which `sums` leaves out.
 */
async function agree(
  steps: ReadonlyArray<Step>,
  sums: Readonly<Record<string, number | null>>,
  mode: "autorun" | "lazy",
  among: Readonly<Record<string, Language>> = { ...languages, ...compiled },
) {
  const told = steps.map((step) => JSON.stringify(step)).join("\n");
  const played = await Promise.all(
    Object.entries(among).map(
      async ([name, language]) => [name, await run(language, steps, mode)] as const,
    ),
  );
  const runs = played[0]?.[1].runs ?? [];

  for (const [name, result] of played) {
    expect(result, `${name}\n${told}`).toMatchObject({ runs, sums });
  }

  return runs;
}

const plain = (number: number, ...reads: ReadonlyArray<string>): Slot => ({
  number,
  reads,
  broken: false,
  disabled: false,
});
/** A document where `x3` reads `x2`, which reads `x1`, after a run of it. */
const chain: ReadonlyArray<Step> = [
  { kind: "write", id: "x1", slot: plain(1) },
  { kind: "write", id: "x2", slot: plain(10, "x1") },
  { kind: "write", id: "x3", slot: plain(100, "x2") },
  { kind: "run", ids: ["x1", "x2", "x3"] },
];

it("skips every cell below a disabled one", async () => {
  const disabled = { ...plain(1), disabled: true };
  const runs = await agree(
    [
      ...chain,
      { kind: "write", id: "x1", slot: disabled },
      { kind: "run", ids: ["x3"] },
    ],
    {},
    "autorun",
  );

  expect(runs.at(-1)).toEqual(["x1 disabled", "x2 disabled", "x3 disabled"]);
}, 60_000);

it("names the disabled parent of a cell, though another one failed before", async () => {
  const runs = await agree(
    [
      { kind: "write", id: "x1", slot: { ...plain(1), broken: true } },
      { kind: "write", id: "x2", slot: { ...plain(10), disabled: true } },
      { kind: "write", id: "x3", slot: plain(100, "x1", "x2") },
      { kind: "run", ids: ["x1", "x2", "x3"] },
    ],
    {},
    "autorun",
  );

  expect(runs).toEqual([["x1 failed", "x2 disabled", "x3 disabled"]]);
}, 60_000);

it("runs the outdated cell between two that a lazy run names", async () => {
  const runs = await agree(
    [...chain, { kind: "run", ids: ["x1", "x3"] }],
    { x1: 1, x2: 11, x3: 111 },
    "lazy",
  );

  expect(runs.at(-1)).toEqual(["x1 succeeded", "x2 succeeded", "x3 succeeded"]);
}, 60_000);

it("fails every cell of a cycle and skips the cells that read from it", async () => {
  const runs = await agree(
    [
      ...chain,
      { kind: "write", id: "x1", slot: plain(1, "x2") },
      { kind: "run", ids: ["x1", "x2", "x3"] },
    ],
    { x1: null, x2: null, x3: null },
    "autorun",
  );

  expect(runs.at(-1)).toEqual(["x1 failed", "x2 failed", "x3 upstream-failed"]);
}, 60_000);

it("fails the cell whose name is gone, and skips the cells below it", async () => {
  const runs = await agree(
    [
      ...chain,
      { kind: "write", id: "x1", slot: { ...plain(1), defines: "z1" } },
      { kind: "run", ids: ["x3"] },
    ],
    { x1: 1, x2: null, x3: null },
    "autorun",
  );

  expect(runs.at(-1)).toEqual(["x2 failed", "x3 upstream-failed"]);
}, 60_000);

it("runs a cell again once another one defines the name it lacked", async () => {
  await agree(
    [
      { kind: "write", id: "x2", slot: plain(10, "x1") },
      { kind: "write", id: "x3", slot: plain(100, "x2") },
      { kind: "run", ids: ["x2", "x3"] },
      { kind: "write", id: "x1", slot: plain(1) },
    ],
    { x1: 1, x2: 11, x3: 111 },
    "lazy",
  );
}, 60_000);

it("runs a cell again once another one lets go of its name", async () => {
  await agree(
    [
      { kind: "write", id: "x1", slot: plain(1) },
      { kind: "write", id: "x2", slot: plain(10, "x1") },
      { kind: "write", id: "x3", slot: { ...plain(100), defines: "x1" } },
      { kind: "run", ids: ["x1", "x2", "x3"] },
      { kind: "write", id: "x3", slot: plain(100) },
    ],
    { x1: 1, x2: 11, x3: 100 },
    "autorun",
  );
}, 60_000);

it("holds a cell back that reads from one that only a named run changes", async () => {
  const change = { ...plain(10, "x1"), manual: true };
  const runs = await agree(
    [
      { kind: "write", id: "x1", slot: plain(1) },
      { kind: "write", id: "x2", slot: change },
      { kind: "write", id: "x3", slot: plain(100, "x2") },
      { kind: "run", ids: ["x1"] },
      { kind: "run", ids: ["x3"] },
      { kind: "run", ids: ["x2"] },
      { kind: "write", id: "x1", slot: plain(2) },
      { kind: "run", ids: ["x1"] },
    ],
    { x1: 2, x2: 11, x3: 111 },
    "autorun",
    changing,
  );

  expect(runs).toEqual([
    ["x1 succeeded"],
    ["x3 manual"],
    ["x2 succeeded", "x3 succeeded"],
    ["x1 succeeded"],
  ]);
}, 60_000);

/** `MORI_PLAN_SEEDS` plays other documents, such as `1-40`. */
const [first = 17, last = first] = (process.env["MORI_PLAN_SEEDS"] ?? "17-22")
  .split("-")
  .map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, at) => first + at);

/** Plays a random document in `among`, and expects its cells to show their sums. */
const random = async (
  { steps, cells }: ReturnType<typeof play>,
  mode: "autorun" | "lazy",
  among: Readonly<Record<string, Language>>,
) => {
  const sums = Object.fromEntries(
    [...cells.keys()].flatMap((id) =>
      isIdle(cells, id) ? [] : [[id, total(cells, id)] as const],
    ),
  );

  expect((await agree(steps, sums, mode, among)).length).toBeGreaterThan(1);
};

it.each(
  (["autorun", "lazy"] as const).flatMap((mode) =>
    seeds.map((seed) => [mode, seed] as const),
  ),
)(
  "runs the same cells of a random document in every engine, %s, seed %i",
  (mode, seed) => random(play(seed), mode, languages),
  60_000,
);

it.skipIf(Object.keys(compiled).length === 0).each([
  ["autorun", first],
  ["lazy", first],
] as const)(
  "runs the same cells of a short random document in Mojo, %s, seed %i",
  (mode, seed) =>
    random(play(seed, { turns: 3 }), mode, {
      JavaScript: languages.JavaScript,
      ...compiled,
    }),
  60_000,
);

it.each(
  (["autorun", "lazy"] as const).flatMap((mode) =>
    seeds.map((seed) => [mode, seed] as const),
  ),
)(
  "holds the same cells back that change something, %s, seed %i",
  async (mode, seed) => {
    const { steps } = play(seed, { changes: true });

    expect((await agree(steps, {}, mode, changing)).length).toBeGreaterThan(1);
  },
  60_000,
);
