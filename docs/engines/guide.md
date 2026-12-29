# Write an engine

An engine teaches mori a language: how a cell of it reads, how a runtime evaluates it, and how a composite host moves values in and out of it. Its package declares it once, and both a standalone host and the composite host serve it from that declaration.

This page builds Sums, an engine whose cells bind a name to a sum, such as `total = price + 3`. The same engine runs in [Engine.integration.test.ts](../../packages/@mori-compose/tests/Engine.integration.test.ts), which serves a document of it to the stock marimo client and runs its cells beside JavaScript in a composite document.

## The engine

```ts
import * as CellFile from "@mori/core/CellFile";
import * as Cells from "@mori/core/Cells";
import type * as Engine from "@mori/core/Engine";
import * as Value from "@mori/core/Value";
import { Effect } from "effect";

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
```

`Cells.implement` builds a host from what is particular to the language. `parse` reads one cell on its own into the names it defines, the names it reads, the error that keeps it from running, and its form when it is an import or a live value. `provided` tells which names the language itself has, such as its functions, so a cell that reads one refers to no other cell. `isPrivate` tells which names stay in the cell that binds them, by default those that start with `_`. `describe` tells clients the language of a cell and the parameters and SQL in it, for their editors and controls. Core joins those readings into the dependency graph, with `multiple-definitions` and `cycle-dependencies` diagnostics and the order a run follows.

`open` answers `launch`, which starts the session of one runtime. The session holds its namespace. Core plans each run, retires the previous executions of the cells it runs, skips the cells below a failure, and asks the session to evaluate one execution at a time. Closing the scope `launch` runs in stops the session.

The session's side of the work comes with three promises:

- Send what an execution prints through `launch`'s `console` while it runs, joined into entries, and everything it printed before its result. `Console.merge` from `@mori/core/Console` joins the output of a process into one entry per 10 milliseconds or 16 KiB, and a `Console.Budget` per execution drops what passes the 1 MiB of text or the 10,000 entries a host keeps. An engine on `Worker.session` writes with `Console.writer` instead, so text arrives while the worker is busy.
- Answer `cancelled` for an execution that `stops` ended, with the namespace as it was. `stops.all` ends all work under way and `stops.run` the work of one token. When the engine has to end its worker, call `reset`, and report nothing for that runtime afterwards. A session without `stops`, as those of Malloy and Hurl are, has the effect of its work interrupted instead. The effect ends its query or process before it completes, and the session's scope closes after that.
- Decode what a worker or a process sends with a `Schema`, and end the runtime with `exit` when it does not match.

`CellsContract.suite` from `@mori/core/testing/CellsContract` runs an engine through the stock client with cells you write in its language. It checks which cells a run evaluates, that a value and a table reach a client, that a live value is declared, committed, and withdrawn, and the first two promises for a cell that prints forever. It does not check what a worker sends. It needs cells that bind records and a function, declare a live value, and print, so an engine without those, as Sums is, tests its own cells through `open` from `@mori/core/testing/Served`.

A language whose cells only make sense together, such as one with types, answers `refine` from `open` beside `launch`. It gets all cells of a document with the readings of `parse` and answers better ones, and it may take its time, as Hurl does to ask `hurlfmt` and Malloy to read imported files. A session's `plan` hears which cells a run evaluates before the first of them, with the parents of every cell, so C++ compiles them once and Malloy builds the model of each.

A cell declares a live value when `parse` answers a `form` of kind `live`: the name, the value the code gives, and the `control` that says which values a client may commit. A `problem` in it says why a declaration is wrong. Core binds the value through the session's `load`, as it does an import, and runs the readers after each commit. `assign` puts the committed value into the session, and without it documents offer no commit. A cell that declares live values among other code lists them in `lives` instead, as C++ does, and its session gets their values with each execution.

`open` runs once for each document, and what it acquires lives until the host lets go of the document. Malloy keeps the tables of its results there, so clients page through them after the runtime ended. It gets the document's place: the directory of the project's documents, the document's path in it, and the `workspace` that a composite host names when the project's files are elsewhere.

A cell whose reading has `manual`, such as `sends a POST request`, changes something outside its runtime. It runs only when a run names it, and a cell that reads from it is held back until then. `parse` has to find it in the code alone, since clients learn from it which cells they may run unasked. When a slower parser finds what `parse` missed, answer an error for that cell, as Hurl does.

An engine whose cells reach no files, no network, and no other program sets `contained` in its declaration, as SQL, C++, and Lua do. A composite host then runs them beside the cells of any other engine. Without it, the cells run in document order with those of the other engines that reach outside, as far as the names allow, so a file that one cell writes is there for the next.

A result carries what the engine has to say about it. A table's `rows` are a snapshot in memory, which `fromRecords` and `fromColumns` of `@mori/relations` make, or a `Kept` table that the engine pages itself and that the spec's `exportTable` writes as a file. A failure can name its `kind`, such as `timeout`, and show an `output`, such as the response that an assert refused. `launch`'s `show` adds HTML or another medium to the console. A session with `tables` takes a table of another engine as SQL, where one without gets JSON records.

An engine whose runs can be taken back adds `trials` to its specification, and its cells then run while someone types them. A run is quick, it can be stopped at any moment, and it touches nothing but the values of the document. `trials` takes the runtime's session and answers three functions. `run` evaluates a cell of a document that nobody else has seen, and leaves nothing behind unless the cell succeeds. `keep` then makes what it did count, and `undo` takes it back. The runtime calls nothing else of the session in between. C++ copies its memory before a trial and goes back to the copy.

An engine that can run the same cells many times without a trace adds `solve`, which takes the session and the cells between a live number and a result, runs them with other numbers, and answers the one that gives the target. Clients see both abilities because the functions are there, so there is nothing else to declare. The engine's host offers the operations that follow from them before any document opens, and a composite host asks that host what the engine's cells can do. [`Search`](../../packages/@mori-core/src/Search.ts) in `@mori/core` chooses which numbers to try, for results that are rounded, move in steps, or turn around. The cell's result carries what it shows as `parts`, which the web app draws and lets a person move.

A worker that keeps its namespace in shared memory sends `saved` with what another needs to continue. When it does not stop in time, the supervisor starts the next one from that, the execution ends `cancelled`, and every value stays.

`forms` writes the import cells a composite host puts into the engine's private documents, which `parse` reads back as the cell's `form`. The session's `read` hands a value to the cells of other engines and to clients. It answers null once the name holds another revision, and `{ refused }` with the reason when the value has no JSON or Arrow form.

The declaration carries what clients show without loading the engine: its name, the LSP language of its cells, the logos `@mori/design` draws for it, the extensions of its files, and the guides agents read through `catalog` (`guide`). `formats` lists the kinds of file the engine reads, and a new document takes the first. `CellFile.make("#")` makes a Sums document a plain file whose cells start at `# @cell` lines:

```text
# @cell price
price = live(4, 0, 10)

# @cell total
total = price + 3
```

## Serve it

The implementation's `host` serves a directory of documents as one project, with discovery, file saves, moves, and deletes from `@mori/core/FileHost`. Discovery reads at most 16 directory levels and 10,000 files, and a project it stopped short in has the status `partial`:

```ts
import * as Http from "@mori/core/Http";

const app = Http.toWebHandler(implementation.host({ root: "prices" }), {
  token: "secret",
});
```

Any marimo host client now lists `prices.sums`, starts a runtime, runs `total`, and reads `7`. Saving writes the file back in the form it was read. Tests reach the host the same way through `open` from `@mori/core/testing/Served`, which writes the files into a fresh directory, serves them on loopback, and drives each notebook with the stock client.

## Register it

An engine package splits the declaration from the code that runs it, so a browser can read every engine's name and logos. `src/index.ts` exports the declaration, whose `load` imports `src/host.ts` through a specifier browser bundles leave out, and `src/host.ts` exports the implementation:

```ts
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

const host = "@mori/sums/host";

export const engine: Engine.Engine = {
  kind: "sums",
  // name, description, language, logos, extensions, and guides as before
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
```

Register the engine by adding its declaration to `engines` in [Engines.ts](../../packages/@mori-compose/src/Engines.ts) and its package to the `dependencies` of [@mori/compose](../../packages/@mori-compose/package.json), then run `pixi run setup` to link it:

```ts
export const engines: ReadonlyArray<Engine.Engine> = [
  sql,
  python,
  js,
  cpp,
  mojo,
  lua,
  malloy,
  hurl,
  r,
  sums,
];
```

From then on `mori serve sums <dir>` serves its documents, `mori examples` writes the files its implementation's `examples` copies, `%%sums` cells run in composite documents, and the web app names its cells. The web app imports every declaration through `@mori/compose/Engines`, so `src/index.ts` may import types only and reach `src/host.ts` through `load`. A composite host runs the engines passed in its `engines` option, so an embedder can also give `ComposeHost.layer` a declaration that `Engines.ts` leaves out. The composite host reads a sum from the engine that holds it and writes the import into the engine that needs it, so a `%%js` cell reads one by name:

```text
%%sums
price = 4
```

```text
%%sums
total = price + 3
```

```text
%%js
const doubled = total * 2;
```

## When the shared pieces do not fit

`Cells.implement` serves engines whose documents are files and whose cells share one namespace per runtime, as those of JavaScript, C++, Mojo, Lua, R, Malloy, and Hurl do. An engine that evaluates in a worker thread starts its session with `Worker.session` from `@mori/core/Worker`, which owns the thread and stops a busy cell, as JavaScript, C++, and Lua do. An engine of another shape implements `Engine.Implementation` itself and takes the pieces it can use. `Host.operationsOf` answers what a host offers from the commands that its backends have, such as `queryRelation`:

| Piece                           | Module                | Used by                                          |
| ------------------------------- | --------------------- | ------------------------------------------------ |
| Run loop over a session         | `@mori/core/Cells`    | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy      |
| Documents as files in a project | `@mori/core/FileHost` | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy      |
| Cell file format                | `@mori/core/CellFile` | JavaScript, C++, Mojo, Lua, R, Hurl              |
| Name resolution and currency    | `@mori/core/Graph`    | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy      |
| Cycles, order, and skips        | `@mori/core/Graph`    | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy, SQL |
| Which cells a run evaluates     | `@mori/core/Graph`    | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy, SQL |
| Which cells wait to be named    | `@mori/core/Graph`    | Hurl, composite documents                        |
| One end for every run           | `@mori/core/Runner`   | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy, SQL |
| Tables of displayed results     | `@mori/core/Retained` | JavaScript, C++, Mojo, Lua, R, Hurl, Malloy      |
| Console entries                 | `@mori/core/Console`  | JavaScript, C++, Mojo, Lua, R, Hurl              |
| Worker thread supervisor        | `@mori/core/Worker`   | JavaScript, C++, Lua                             |

A run that never reports `RunDone` blocks every later run of its notebook, so an engine with a run loop of its own hands each run to `Runner.accept`, which reports the end once, however the work ends. `Graph.Results` holds what a runtime's executions bound and read, and `Graph.plan` and `Graph.skip` decide what a run evaluates from it, so the same document [behaves the same way](../principles.md#give-every-language-the-same-rules) in every language. `Graph.select` holds back the cells that wait to be named, for an engine that plans in a way of its own as the composite host does. Register `EngineContract.runs` from `@mori/core/testing/EngineContract` in the engine's tests, which stops runs at different moments and breaks them, and `EngineContract.suite` when its variables also change outside runs.

SQL serves database files with sidecars and scratch databases, and its results change with transactions, so it keeps its own host and record of what is current. It plans its runs with `Graph.plan` like the others. Python cells run in a stock `marimo edit` that the composite host starts.
