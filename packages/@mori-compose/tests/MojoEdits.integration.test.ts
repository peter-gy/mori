/**
 * Random edits of a Mojo document leave its cells as a fresh runtime shows them.
 *
 * A seed gives a small document and edits of it: values, types, the fields of a struct,
 * names, order, cells that come and go, and code that breaks and gets repaired. Every
 * second document also has JavaScript cells, whose values Mojo reads and whose types
 * change. After some of the edits the client runs the stale cells, which has to leave none.
 * A false assertion ends the program, so it is taken out before the end.
 *
 * At the end, every output, value and mistake has to equal what a second host shows that
 * opens the last document, and the outputs that the test can work out itself have to be
 * right.
 *
 * ```sh
 * pixi run -e all bunx vp test run --project integration packages/@mori-compose/tests/MojoEdits.integration.test.ts
 * MORI_MOJO_SEEDS=1-40 MORI_MOJO_EDITS=10 pixi run -e all bunx vp test run ...  # a longer hunt
 * ```
 *
 * A failure names its seed and the shortest list of edits found that still fails.
 */
import { isDeepStrictEqual } from "node:util";
import * as Served from "@mori/core/testing/Served";
import * as Judgments from "@mori/clients/Judgments";
import * as Session from "@mori/clients/Session";
import * as Graph from "@mori/core/Graph";
import * as Mojo from "@mori/mojo/host";
import { Effect } from "effect";
import { describe, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document as composite, open } from "./host.ts";
import * as Programs from "./programs.ts";

/** What the name of a cell stands for. `pair` and `labelled` are the fields of a struct. */
type Kind =
  | "number"
  | "text"
  | "list"
  | "function"
  | "pair"
  | "labelled"
  | "record"
  // What JavaScript makes: a number, which is no integer in Mojo, two records with the
  // fields `a` and `b`, the same without the last `b`, and an empty list.
  | "real"
  | "rows"
  | "gappy"
  | "none";

/** A cell's value, or undefined where the test cannot tell. */
type Value = number | string | ReadonlyArray<number> | undefined;

/** How a cell is written, from a number `k` and the name of the cell it reads. */
interface Form {
  /** The engine it is written for. Defaults to Mojo. */
  readonly engine?: "js";
  readonly makes: Kind;
  readonly reads: ReadonlyArray<Kind>;
  readonly code: (name: string, k: number, from: string) => string;
  /** The value it has when the cell it reads is of the kind it was written for. */
  readonly value: (k: number, from: Value) => Value;
}

const long = "a text that is too long to be kept inside of the string itself";
const struct = (name: string, ...fields: ReadonlyArray<string>) =>
  [
    "@fieldwise_init",
    `struct ${name}(Copyable, Movable):`,
    ...fields.map((field) => `    ${field}`),
  ].join("\n");
/** Computes with a value that is known to be a number. */
const count = (from: Value, then: (from: number) => Value) =>
  typeof from === "number" ? then(from) : undefined;
/** Computes with a value that is known to be a list. */
const items = (from: Value, then: (from: ReadonlyArray<number>) => Value) =>
  typeof from === "object" ? then(from) : undefined;

const forms: ReadonlyArray<Form> = [
  {
    makes: "number",
    reads: [],
    code: (name, k) => `var ${name} = ${k}`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: [],
    code: (name, k) => `comptime ${name} = ${k} * 2`,
    value: (k) => k * 2,
  },
  {
    makes: "number",
    reads: [],
    code: (name, k) => `var ${name} = 0\nfor i in range(${k}):\n    ${name} += i`,
    value: (k) => (k * (k - 1)) / 2,
  },
  {
    makes: "number",
    reads: [],
    code: (name, k) => `var ${name} = mori.live(${k}, min=0, max=100, step=1)`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: [],
    // Every cell can have its own private name for an import.
    code: (name, k) =>
      `from std.math import sqrt as _root\nvar ${name} = Int(_root(Float64(${k * k})))`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: [],
    code: (name, k) =>
      `from std.math import *\nvar ${name} = Int(sqrt(Float64(${k * k})))`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: [],
    code: (name, k) =>
      `var _held: Dict[String, Int] = {"a": ${k}}\nvar ${name} = _held["a"]`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: ["number"],
    code: (name, k, from) => `var ${name} = ${from} * 2 + ${k}`,
    value: (k, from) => count(from, (n) => n * 2 + k),
  },
  {
    makes: "number",
    reads: ["text"],
    code: (name, k, from) => `var ${name} = ${from}.byte_length() + ${k}`,
    value: (k, from) => (typeof from === "string" ? from.length + k : undefined),
  },
  {
    makes: "number",
    reads: ["list"],
    code: (name, k, from) => `var ${name} = len(${from}) * ${k} + ${from}[0]`,
    value: (k, from) => items(from, (all) => all.length * k + (all[0] ?? 0)),
  },
  {
    makes: "number",
    reads: ["function"],
    code: (name, k, from) => `var ${name} = ${from}(${k})`,
    // The value of a function is what it adds.
    value: (k, from) => count(from, (n) => k + n),
  },
  {
    makes: "number",
    reads: ["record"],
    code: (name, k, from) => `var ${name} = ${from}.a + ${k}`,
    value: (k, from) => count(from, (n) => n + k),
  },
  {
    makes: "text",
    reads: [],
    code: (name, k) => `var ${name} = String("cell ${k}")`,
    value: (k) => `cell ${k}`,
  },
  {
    makes: "text",
    reads: [],
    code: (name, k) => `var ${name} = String("${long} ${k}")`,
    value: (k) => `${long} ${k}`,
  },
  {
    makes: "text",
    reads: ["number"],
    code: (name, k, from) => `var ${name} = String(${from}) + "/" + String(${k})`,
    value: (k, from) => count(from, (n) => `${n}/${k}`),
  },
  {
    makes: "text",
    reads: ["text"],
    code: (name, k, from) => `var ${name} = ${from}.copy()\n${name} += "+${k}"`,
    value: (k, from) => (typeof from === "string" ? `${from}+${k}` : undefined),
  },
  {
    makes: "list",
    reads: [],
    code: (name, k) => `var ${name}: List[Int] = [${k}, ${k + 1}]`,
    value: (k) => [k, k + 1],
  },
  {
    makes: "list",
    reads: [],
    code: (name, k) => `var _made: List[Int] = [${k}]\nvar ${name} = _made^`,
    value: (k) => [k],
  },
  {
    makes: "list",
    reads: ["number"],
    code: (name, k, from) => `var ${name}: List[Int] = [${from}, ${k}]`,
    value: (k, from) => count(from, (n) => [n, k]),
  },
  {
    makes: "list",
    reads: ["list"],
    code: (name, k, from) => `var ${name} = ${from}.copy()\n${name}.append(${k})`,
    value: (k, from) => items(from, (all) => [...all, k]),
  },
  {
    makes: "function",
    reads: [],
    code: (name, k) => `def ${name}(x: Int) -> Int:\n    return x + ${k}`,
    value: (k) => k,
  },
  {
    makes: "function",
    reads: [],
    code: (name, k) =>
      `def ${name}[T: Intable](x: T) -> Int:\n    return Int(x) + ${k}`,
    value: (k) => k,
  },
  {
    makes: "function",
    reads: [],
    code: (name, k) =>
      `var _more = ${k}\ndef ${name}(x: Int) -> Int:\n    return x + _more`,
    value: (k) => k,
  },
  {
    makes: "function",
    reads: ["number"],
    code: (name, k, from) =>
      `def ${name}(x: Int) -> Int:\n    return x + ${from} * ${k}`,
    value: (k, from) => count(from, (n) => n * k),
  },
  {
    makes: "pair",
    reads: [],
    code: (name) => struct(name, "var a: Int", "var b: Int"),
    value: () => 0,
  },
  {
    makes: "pair",
    reads: [],
    code: (name) =>
      struct(`${name}[T: Copyable & Deinitable]`, "var a: Self.T", "var b: Self.T"),
    value: () => 0,
  },
  {
    makes: "labelled",
    reads: [],
    code: (name) => struct(name, "var label: String", "var a: Int"),
    value: () => 0,
  },
  {
    makes: "record",
    reads: ["pair"],
    code: (name, k, from) => `var ${name} = ${from}(${k}, ${k + 1})`,
    value: (k) => k,
  },
  {
    makes: "record",
    reads: ["labelled"],
    code: (name, k, from) => `var ${name} = ${from}(String("r"), ${k})`,
    value: (k) => k,
  },
  {
    makes: "number",
    reads: ["real"],
    code: (name, k, from) => `var ${name} = Int(${from}) + ${k}`,
    value: (k, from) => count(from, (n) => n + k),
  },
  {
    makes: "number",
    reads: ["rows", "gappy"],
    code: (name, k, from) =>
      `var ${name} = ${k}\nfor row in ${from}:\n    ${name} += Int(row.a)`,
    value: (k, from) => count(from, (n) => k + n + n + 1),
  },
  {
    makes: "number",
    reads: ["rows", "gappy", "none"],
    code: (name, k, from) => `var ${name} = len(${from}) + ${k}`,
    value: (k, from) => (from === undefined ? undefined : (from === 0 ? 0 : 2) + k),
  },
  {
    makes: "number",
    reads: ["rows"],
    code: (name, k, from) => `var ${name} = Int(${from}[1].b) * len(${from}) + ${k}`,
    value: (k, from) => count(from, (n) => (n + 3) * 2 + k),
  },
  {
    makes: "number",
    reads: ["gappy"],
    code: (name, k, from) =>
      `var ${name} = Int(${from}[1].b.or_else(${k})) + len(${from})`,
    value: (k, from) => count(from, () => k + 2),
  },
  {
    engine: "js",
    makes: "real",
    reads: [],
    code: (name, k) => `const ${name} = ${k};`,
    value: (k) => k,
  },
  {
    engine: "js",
    makes: "text",
    reads: [],
    code: (name, k) => `const ${name} = "${long} ${k}";`,
    value: (k) => `${long} ${k}`,
  },
  {
    engine: "js",
    makes: "rows",
    reads: [],
    code: (name, k) =>
      `const ${name} = [{ a: ${k}, b: ${k + 2} }, { a: ${k + 1}, b: ${k + 3} }];`,
    value: (k) => k,
  },
  {
    engine: "js",
    makes: "gappy",
    reads: [],
    code: (name, k) => `const ${name} = [{ a: ${k}, b: ${k + 2} }, { a: ${k + 1} }];`,
    value: (k) => k,
  },
  {
    engine: "js",
    makes: "none",
    reads: [],
    code: (name) => `const ${name} = [];`,
    value: () => 0,
  },
  {
    engine: "js",
    makes: "real",
    reads: ["number"],
    code: (name, k, from) => `const ${name} = ${from} * 2 + ${k};`,
    value: (k, from) => count(from, (n) => n * 2 + k),
  },
];

/** What JavaScript hands to Mojo, for one cell to switch between. */
const values = forms.filter(
  ({ engine, reads }) => engine === "js" && reads.length === 0,
);

/** The mistakes a cell can have, around its own code. */
const mistakes = {
  "a syntax error": (code: string) => `${code}\nvar = (`,
  "a type error": (code: string) => `${code}\nvar _wrong: Int = "text"`,
  "an unknown name": (code: string) => `${code}\nvar _wrong = nowhere + 1`,
  "an exception": (code: string) => `${code}\nraise Error("stopped")`,
  // Ends the program, so the values of all Mojo cells are gone.
  "a false assertion": (code: string) => `${code}\nassert False, "stopped"`,
};
type Mistake = keyof typeof mistakes;

interface Cell {
  readonly id: string;
  readonly name: string;
  readonly form: Form;
  readonly k: number;
  /** The name it reads, which may be gone or stand for something else by now. */
  readonly from: string;
  /** Whether it shows its value and prints. */
  readonly shows: boolean;
  readonly mistake: Mistake | null;
}
type Document = ReadonlyArray<Cell>;

/** The document without its false assertions, which leave no value to compare. */
const withoutAssertions = (document: Document): Document =>
  document.map((cell) =>
    cell.mistake === "a false assertion" ? { ...cell, mistake: null } : cell,
  );

const isShown = ({ form, shows }: Cell) =>
  shows && form.engine === undefined && ["number", "text", "list"].includes(form.makes);

const codeOf = (cell: Cell) => {
  const { form, from, k, mistake, name } = cell;
  const code = form.code(name, k, from);

  if (form.engine !== undefined) {
    return `%%${form.engine}\n${code}${mistake === null ? "" : '\nthrow new Error("stopped");'}`;
  }
  const written = isShown(cell) ? `print("${name}", ${k})\n${code}` : code;

  if (mistake !== null) {
    return mistakes[mistake](written);
  }
  return isShown(cell)
    ? `${written}\n${name}${k % 3 === 0 ? "  # shown" : ""}`
    : written;
};

/** The value of a cell, or undefined where it fails or the test cannot tell. */
function valueOf(
  document: Document,
  cell: Cell,
  above: ReadonlyArray<string> = [],
): Value {
  const { form, from, id, k, mistake, name } = cell;

  if (
    mistake !== null ||
    above.includes(id) ||
    document.filter((other) => other.name === name).length > 1
  ) {
    return undefined;
  }
  if (form.reads.length === 0) {
    return form.value(k, undefined);
  }
  const source = document.find((other) => other.name === from);
  const value =
    source !== undefined && form.reads.includes(source.form.makes)
      ? valueOf(document, source, [...above, id])
      : undefined;

  return value === undefined ? undefined : form.value(k, value);
}

/** Whether `cell` leads to the cell `id`. */
const leadsTo = (document: Document, cell: Cell, id: string): boolean => {
  const seen = new Set<string>();
  const open = [cell];

  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    const { form, from } = at;

    if (at.id === id) {
      return true;
    }
    if (!seen.has(at.id)) {
      seen.add(at.id);
      open.push(
        ...document.filter(({ name }) => form.reads.length > 0 && name === from),
      );
    }
  }
  return false;
};

const actions = [
  "add",
  "value",
  "value",
  "type",
  "rename",
  "rename",
  "delete",
  "break",
  "repair",
  "fields",
  "move",
] as const;

/** An edit, whose numbers pick among what the document has when it is played. */
interface Step {
  readonly action: (typeof actions)[number] | "switch";
  readonly cell: number;
  readonly pick: number;
  readonly k: number;
  /** Whether the document has cells of JavaScript as well. */
  readonly mixed: boolean;
}

const at = <A>(items: ReadonlyArray<A>, index: number): A | undefined =>
  items[index % items.length];
/** Few names, so that a cell can take the name of another one or bring one back. */
const names = ["ash", "birch", "cedar", "elm", "fir", "oak", "pine", "yew"];
const without = (document: Document, cell: Cell) =>
  document.filter(({ id }) => id !== cell.id);

/** Writes the cell `id` anew, mostly from another cell that does not read from it. */
function written(document: Document, id: string, name: string, step: Step): Cell {
  const sources = document.filter(
    (cell) => cell.id !== id && (step.k === 1 || !leadsTo(document, cell, id)),
  );
  // The first cells of a mixed document are a value from JavaScript and its reader.
  const alone = step.mixed ? document.length === 0 : step.pick % 5 === 0;
  const source =
    alone || (document.length > 1 && step.pick % 5 === 0)
      ? undefined
      : at(sources, step.pick);
  const usable = forms.filter(
    ({ engine, reads }) =>
      (step.mixed || engine === undefined) &&
      (source === undefined ? reads.length === 0 : reads.includes(source.form.makes)),
  );
  const form = at(
    step.mixed && document.length === 0 ? values : usable,
    Math.floor(step.pick / 5),
  );

  if (form === undefined) {
    throw new Error("Every kind has a form that reads it");
  }
  return {
    id,
    name,
    form,
    k: step.k,
    from: source?.name ?? "",
    shows: step.pick % 3 > 0,
    mistake: null,
  };
}

/** The document after an edit. */
function edited(document: Document, step: Step): Document {
  const cell = at(document, step.cell);
  const change = (next: Partial<Cell>) =>
    document.map((other) => (other === cell ? { ...other, ...next } : other));

  if (cell === undefined || step.action === "add") {
    const free = names.filter((name) => document.every((other) => other.name !== name));
    const id = `c${1 + Math.max(0, ...document.map((other) => Number(other.id.slice(1))))}`;

    return [
      ...document,
      written(document, id, at(free, step.cell) ?? `${id}_name`, step),
    ];
  }
  switch (step.action) {
    case "value":
      return change({ k: step.k });
    case "type":
      return change(written(document, cell.id, cell.name, step));
    case "switch": {
      const value = document.find(({ form }) => values.includes(form));

      // The type of a value from JavaScript changes, and its readers stay as they are.
      return value === undefined
        ? change({ k: step.k })
        : document.map((other) =>
            other === value
              ? { ...other, form: at(values, step.pick) ?? other.form, k: step.k }
              : other,
          );
    }
    case "rename": {
      const name = at(names, step.pick) ?? cell.name;

      // An author renames the readers with it, or forgets them.
      return change({ name }).map((other) =>
        step.pick % 3 > 0 && other.from === cell.name
          ? { ...other, from: name }
          : other,
      );
    }
    case "delete":
      return without(document, cell);
    case "break": {
      const mistake = at(
        [
          "a syntax error",
          "a type error",
          "an unknown name",
          "an exception",
          "a false assertion",
        ] as const,
        step.pick,
      );

      return change({ mistake: mistake ?? null });
    }
    case "repair": {
      const broken = document.find(({ mistake }) => mistake !== null);

      return document.map((other) =>
        other === broken ? { ...other, mistake: null } : other,
      );
    }
    case "fields": {
      const shape = document.find(({ form }) =>
        ["pair", "labelled"].includes(form.makes),
      );
      const makes = shape?.form.makes === "pair" ? "labelled" : "pair";
      const form = forms.find((other) => other.makes === makes);
      const maker = forms.find(({ reads }) => reads.includes(makes));

      return form === undefined || maker === undefined || shape === undefined
        ? change({ k: step.k })
        : document.map((other) =>
            other === shape
              ? { ...other, form }
              : step.pick % 3 > 0 && other.from === shape.name
                ? { ...other, form: maker }
                : other,
          );
    }
    case "move": {
      const rest = without(document, cell);
      const to = step.pick % (rest.length + 1);

      return [...rest.slice(0, to), cell, ...rest.slice(to)];
    }
  }
}

/** The document after an edit, and what the client does then. */
interface Turn {
  readonly action: Step["action"] | "undo";
  readonly document: Document;
  /** Whether it runs the stale cells, and waits for them before the next edit. */
  readonly then: "nothing" | "run" | "run without waiting";
}

/** The documents of a seed: some cells are added and run, and `edits` more follow. */
function historyOf(seed: number, edits: number, mixed: boolean): ReadonlyArray<Turn> {
  const next = Programs.random(seed);
  const cells = 3 + next(3);
  const turns: Array<Turn> = [];

  for (let index = 0; index < cells + edits; index++) {
    const undone = index > cells && next(5) === 0 ? turns.at(-2) : undefined;
    const picked = at(actions, next(actions.length)) ?? "add";
    const action: Step["action"] =
      index < cells ? "add" : mixed && next(3) === 0 ? "switch" : picked;
    const step = { action, cell: next(60), pick: next(60), k: 1 + next(9), mixed };

    turns.push({
      action: undone === undefined ? action : "undo",
      document: undone?.document ?? edited(turns.at(-1)?.document ?? [], step),
      then:
        index < cells - 1
          ? "nothing"
          : (at(["run", "run", "run without waiting", "nothing"], next(4)) ?? "run"),
    });
  }
  return turns;
}

/** How long an edit and the runs before it may take, in milliseconds. */
const patience = 30_000;
/** The first cell of every document, since a file without one is no notebook. */
const note = "note";
/**
 * Whether every run is over, and with it the runtime that a false assertion ended, which
 * a client hears of a moment later.
 */
const isIdle = ({ executions, runs, runtime }: Session.NotebookState) =>
  [...runs.values()].every((run) => run.state.status === "completed") &&
  (runtime === null ||
    runtime.state.status === "ended" ||
    ![...executions.values()].some(
      ({ runtime_id, state }) =>
        runtime_id === runtime.id &&
        state.status === "completed" &&
        state.outcome.kind === "failed" &&
        state.outcome.error.message.includes("The program ended"),
    ));
/** Serves a document of Mojo cells, or a composite one when it is `mixed`. */
const serve = async (document: Document, mixed: boolean) => {
  const write = (cell: Cell) =>
    mixed && cell.form.engine === undefined ? `%%mojo\n${codeOf(cell)}` : codeOf(cell);
  const cells = document.map((cell) => [cell.id, write(cell)] as const);
  const opened = async () => {
    if (mixed) {
      const { client, close, host, notebook } = await open(
        { "edits.mori": composite(Object.fromEntries([[note, "%%js"], ...cells])) },
        { engines: [Engines.js, Engines.mojo] },
      );
      const { id } = await notebook("edits.mori");

      return {
        close,
        notebook: await Served.attach(client, host, id),
        address: { url: String(client.url), token: "compose" },
      };
    }
    const served = await Served.open(Mojo.implementation, {
      "edits.mojo": Served.cellFile("#")(Object.fromEntries([[note, "#"], ...cells])),
    });

    return {
      close: served.close,
      notebook: await served.notebook("edits.mojo"),
      address: { url: served.url, token: served.token },
    };
  };
  const { address, close, notebook } = await opened();
  const session = new Session.NotebookSession(
    Session.connect(address).notebook(notebook.id),
  );

  await notebook.start();

  /** What a client calls stale once it has seen every edit and run. */
  const staleCells = async () => {
    const state = await notebook.state();
    const seen = await session.waitFor(
      (now) =>
        isIdle(now) &&
        Session.analysis(now) !== null &&
        now.cells.size === state.cells.length &&
        state.cells.every(({ id, etag }) => now.cells.get(id)?.etag === etag),
      patience,
    );

    return Judgments.of(seen).needs.stale;
  };

  /**
   * Runs cells, and answers once the run has ended when it `waits`. A false assertion
   * ended the runtime, so the next run needs a new one.
   */
  const run = async (ids: ReadonlyArray<string>, waits: boolean) => {
    await Effect.runPromise(Session.readyRuntime(session));
    const { id } = Served.data(
      await notebook.client.run({ cells: ids.map((cell) => ({ id: cell })) }),
    );

    if (waits) {
      await session.settled(id);
    }
  };
  /** What a client reads about each cell, without what differs from run to run. */
  const read = async () => {
    const state = await notebook.state();
    const analyzed = state.analysis?.cells ?? {};
    /** Whether a mistake in the cell or in one above it keeps it from running. */
    const isHeld = (id: string, below: ReadonlyArray<string> = []): boolean =>
      !below.includes(id) &&
      (Graph.blocking(analyzed[id]) !== undefined ||
        (analyzed[id]?.parents ?? []).some((parent) => isHeld(parent, [...below, id])));

    return Object.fromEntries(
      state.cells.map(({ id }) => {
        const { console, outcome, output, variables } = Served.result(state, id);
        const found = analyzed[id]?.diagnostics.map(({ message }) => message);

        return [
          id,
          // A cell that cannot run now keeps the result it had, as in every engine.
          isHeld(id)
            ? { found }
            : {
                found,
                ended: outcome?.kind,
                error: outcome?.kind === "failed" ? outcome.error.message : null,
                output: output?.data ?? null,
                console,
                values: variables
                  .map(({ name, preview, type }) => ({ name, preview, type }))
                  .toSorted((a, b) => a.name.localeCompare(b.name)),
              },
        ] as const;
      }),
    );
  };

  return {
    notebook,
    write,
    read,
    /**
     * Runs the stale cells, and expects to find none after them when it `waits`, unless
     * the run `ends` the program and all values with it.
     */
    catchUp: async (waits = true, ends = false) => {
      const stale = await staleCells();

      if (stale.length === 0) {
        return;
      }
      await run(stale, waits);
      const left = waits && !ends ? await staleCells() : [];

      if (left.length > 0) {
        throw new Error(
          `A run of ${stale.join()} leaves ${left.join()} stale: ${JSON.stringify(await read())}`,
        );
      }
    },
    close: async () => {
      session.close();
      await close();
    },
  };
};

type Changes = Parameters<Served.Notebook["client"]["edit"]>[0];

/** What a client sends to bring one document to the other. */
function changed(
  before: Document,
  after: Document,
  write: (cell: Cell) => string,
): Changes {
  const ids = after.map(({ id }) => id);
  const kept = before.map(({ id }) => id).filter((id) => ids.includes(id));
  const added = ids.filter((id) => !kept.includes(id));
  const order: Changes =
    [...kept, ...added].join() === ids.join()
      ? []
      : [{ kind: "set_order", base_etag: "*", order: [note, ...ids] }];

  return [
    ...before.flatMap(({ id }) =>
      kept.includes(id) ? [] : [{ kind: "delete_cell", id, base_etag: "*" } as const],
    ),
    ...after.flatMap((cell): Changes => {
      const old = before.find(({ id }) => id === cell.id);
      const sent = { id: cell.id, name: cell.id, code: write(cell) };

      return old === undefined
        ? [{ kind: "create_cell", cell: sent }]
        : write(old) === sent.code
          ? []
          : [{ kind: "replace_cell", base_etag: "*", cell: sent }];
    }),
    ...order,
  ];
}

const spelled = (value: Value) =>
  typeof value === "object" ? `[${value.join(", ")}]` : `${value}`;

/** Plays the turns, and says how the document ends unlike a fresh one, or null. */
async function play(
  history: ReadonlyArray<Turn>,
  mixed: boolean,
): Promise<string | null> {
  const live = await serve([], mixed);
  let document: Document = [];

  try {
    for (const turn of [
      ...history,
      {
        document: withoutAssertions(history.at(-1)?.document ?? []),
        then: "nothing",
      } as const,
    ]) {
      const changes = changed(document, turn.document, live.write);

      document = turn.document;
      if (changes.length > 0) {
        Served.data(await live.notebook.client.edit(changes));
      }
      if (turn.then !== "nothing") {
        await live.catchUp(
          turn.then === "run",
          turn.document.some(({ mistake }) => mistake === "a false assertion"),
        );
      }
    }
    await live.catchUp();
    const shown = await live.read();
    const fresh = await serve(document, mixed);

    try {
      await fresh.catchUp();
      const expected = await fresh.read();
      const wrong = document.flatMap((cell) => {
        const [seen, opened] = [shown[cell.id], expected[cell.id]];
        const value = valueOf(document, cell);
        const output = isShown(cell) ? spelled(value) : null;

        return [
          ...(isDeepStrictEqual(seen, opened)
            ? []
            : [
                `${cell.id} is ${JSON.stringify(seen)} after the edits\nand ${JSON.stringify(opened)} in a fresh runtime`,
              ]),
          ...(value === undefined ||
          (opened?.ended === "succeeded" && opened.output === output)
            ? []
            : [
                `${cell.id} is ${JSON.stringify(opened)} in a fresh runtime\nand has to show ${output}`,
              ]),
        ];
      });

      return wrong.length === 0 ? null : wrong.join("\n");
    } finally {
      await fresh.close();
    }
  } finally {
    await live.close();
  }
}

/** What is wrong after the turns, also when a request fails or a wait ends. */
const failure = (history: ReadonlyArray<Turn>, mixed: boolean) =>
  play(history, mixed).catch(String);

/** How long a failure is made shorter, in milliseconds. */
const shrinkFor = 120_000;

/** Every history that lacks some turns, a half first and then less, or one cell. */
function* shorter(history: ReadonlyArray<Turn>) {
  for (let size = history.length >> 1; size > 0; size >>= 1) {
    for (let from = 0; from < history.length; from += size) {
      yield [...history.slice(0, from), ...history.slice(from + size)];
    }
  }
  for (const gone of new Set(
    history.flatMap(({ document }) => document.map(({ id }) => id)),
  )) {
    yield history.map((turn) => ({
      ...turn,
      document: turn.document.filter(({ id }) => id !== gone),
    }));
  }
}

/** The shortest history found that still fails, and how. */
async function shortest(history: ReadonlyArray<Turn>, mixed: boolean, message: string) {
  const deadline = performance.now() + shrinkFor;
  let found = { history, message };

  for (let candidates = shorter(history); ;) {
    const { done, value } = candidates.next();

    if (done === true || performance.now() > deadline) {
      return found;
    }
    const said = await failure(value, mixed);

    if (said !== null) {
      found = { history: value, message: said };
      candidates = shorter(value);
    }
  }
}

/** The code that each turn changes. */
const told = (history: ReadonlyArray<Turn>) =>
  history
    .map(({ action, document, then }, index) => {
      const before = history[index - 1]?.document ?? [];

      return [
        `${action}, then ${then}, with ${document.map(({ id }) => id).join(" ")}`,
        ...document.flatMap((cell) =>
          before.some((old) => old.id === cell.id && codeOf(old) === codeOf(cell))
            ? []
            : [`# @cell ${cell.id}\n${codeOf(cell)}`],
        ),
      ].join("\n");
    })
    .join("\n\n");

const [first = 1, last = first] = (process.env["MORI_MOJO_SEEDS"] ?? "6-8")
  .split("-")
  .map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, index) => first + index);
const edits = Number(process.env["MORI_MOJO_EDITS"] ?? 5);

describe.skipIf(!Served.installed(Mojo.implementation))(
  "edits of a Mojo document",
  () => {
    it.each(seeds)(
      "end as a fresh runtime shows the document, seed %i",
      async (seed) => {
        // Every second document has cells of JavaScript as well.
        const mixed = seed % 2 === 0;
        const history = historyOf(seed, edits, mixed);
        const message = await failure(history, mixed);

        if (message !== null) {
          const found = await shortest(history, mixed, message);

          throw new Error(
            [
              `Seed ${seed} fails. Play it again with MORI_MOJO_SEEDS=${seed} MORI_MOJO_EDITS=${edits}.`,
              told(found.history),
              found.message,
            ].join("\n\n"),
          );
        }
      },
      // A sequence takes a few seconds. The rest is for making one that fails shorter.
      60_000 + shrinkFor,
    );
  },
);
