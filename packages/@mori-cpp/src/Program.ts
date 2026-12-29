/**
 * Puts the cells of a notebook together as one C++ program, and reads from the compiler
 * what each cell defines, reads and gets wrong.
 *
 * A cell that does not compile must not stop the others, so the program is built again
 * without it and without the cells that need it. The compiler can blame the wrong cell, or
 * none, as when a macro changes what the next cell says. So a cell is only left out when
 * it also fails with nothing but the cells it needs, and otherwise the one is found whose
 * arrival makes the program fail.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import * as Compiler from "./Compiler.ts";
import type * as Reader from "./Reader.ts";

export type Part = Cells.Part<Reader.Cell>;

/** A cell's code as the program has it, with the variables that the host writes. */
export const unitOf = ({ id, code, cell }: Part): Compiler.Unit =>
  Compiler.unit(
    id,
    code,
    cell.form?.kind === "load" ? [cell.form.name] : cell.lives.map(({ name }) => name),
  );

/** Whether a part is an import whose value has not arrived, so its type is not known. */
const isWaiting = ({ code, cell }: Part) =>
  cell.form?.kind === "load" && code.includes("mori::load(");

/** A program and the cells it had to leave out. */
export interface Assembly {
  /** The build, or null when no cell compiles. */
  readonly build: Compiler.Build | null;
  /** The cells it was asked to put together, in order. */
  readonly asked: ReadonlyArray<Compiler.Unit>;
  /** The cells the build has. */
  readonly units: ReadonlyArray<Compiler.Unit>;
  /** What the compiler found wrong, by cell. */
  readonly errors: ReadonlyMap<string, ReadonlyArray<Graph.Diagnostic>>;
  /** Cells that were left out because they need one that does not compile. */
  readonly skipped: ReadonlySet<string>;
}

/** The cell that defines each name. */
const owners = (parts: ReadonlyArray<Part>) => {
  const found = new Map<string, string>();

  for (const { id, cell } of parts) {
    for (const name of cell.defs) {
      if (!found.has(name)) {
        found.set(name, id);
      }
    }
  }

  return found;
};

/** How many cells to remember something of. Without it a build takes a few more compiles. */
const enough = 10_000;

/**
 * The names of other cells that each cell used when it last compiled, by its id.
 *
 * The reader takes a name that a cell also gives to a member or a parameter for that one,
 * so without this an edit would first compile the cells in an order that fails.
 */
const used = new Map<string, ReadonlySet<string>>();

/** Remembers the names that the cells of a build use. */
function learn({ cells, uses }: Compiler.Build["facts"]) {
  if (used.size > enough) {
    used.clear();
  }
  for (const [at, { id }] of cells.entries()) {
    used.set(
      id,
      new Set(uses.flatMap(([user, , name]) => (user === at ? [name] : []))),
    );
  }
}

/** For a cell, the cells that the compiler found it needs, which the reader did not see. */
type Needs = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Orders cells so that each comes after the ones it mentions, and otherwise as they are.
 * What the compiler found counts more than a mention, which can be another thing of the
 * same name.
 */
function order(parts: ReadonlyArray<Part>, found: Needs = new Map()): Array<Part> {
  const owner = owners(parts);
  const byId = new Map(parts.map((part) => [part.id, part]));
  const placed = new Set<string>();
  const ordered: Array<Part> = [];

  const place = (part: Part) => {
    if (placed.has(part.id)) {
      return;
    }
    placed.add(part.id);
    const learned = [...(used.get(part.id) ?? [])].filter((name) =>
      part.cell.mentions.has(name),
    );
    const mentioned = [...part.cell.reads, ...learned].map(
      (name) => owner.get(name) ?? "",
    );

    for (const id of [...(found.get(part.id) ?? []), ...mentioned]) {
      const needed = byId.get(id);

      if (needed !== undefined && found.get(id)?.has(part.id) !== true) {
        place(needed);
      }
    }
    ordered.push(part);
  };

  parts.forEach(place);

  return ordered;
}

/** The cells that belong in a program, in order. */
export const membersOf = (parts: ReadonlyArray<Part>, found?: Needs) =>
  order(parts, found).filter((part) => !isWaiting(part));

/** A column that counts bytes of UTF-8 as one that counts UTF-16 units, as editors do. */
function character(line: string, column: number): number {
  const bytes = Buffer.from(line).subarray(0, Math.max(0, column - 1));

  return bytes.toString("utf8").length;
}

/** The versions of cells that were part of a program that compiled. */
const proven = new Set<string>();

const errorsOf = (outcome: Compiler.Outcome) =>
  outcome.kind === "built"
    ? []
    : outcome.diagnostics.filter(({ severity }) => severity === "error");

/** The cells of `rest`, in their order, that `id` needs, with `id` itself. */
function neededBy(
  id: string,
  rest: ReadonlyArray<Part>,
  owner: ReadonlyMap<string, string>,
  found: Needs,
): Array<Part> {
  const byId = new Map(rest.map((part) => [part.id, part]));
  const needed = new Set<string>();
  const visit = (next: string) => {
    const part = byId.get(next);

    if (part === undefined || needed.has(next)) {
      return;
    }
    needed.add(next);
    [...part.cell.reads, ...(used.get(next) ?? [])].forEach((name) => {
      visit(owner.get(name) ?? "");
    });
    found.get(next)?.forEach(visit);
  };

  visit(id);

  return rest.filter((part) => needed.has(part.id));
}

/**
 * Finds the cell whose arrival makes a program fail with `message`, and what the compiler
 * says then. The cells of `victim` are there from the start, and those that compiled
 * before come next, so a changed one is found at once.
 */
async function culprit(
  rest: ReadonlyArray<Part>,
  found: Needs,
  message: string,
  state: Uint8Array,
  victim: ReadonlyArray<Part> = [],
): Promise<{
  readonly part: Part;
  readonly errors: ReadonlyArray<Compiler.Diagnostic>;
}> {
  const known = (part: Part) => proven.has(unitOf(part).version);
  const others = rest.filter((part) => !victim.includes(part));
  const arrivals = [
    ...victim,
    ...order(
      [...others.filter(known), ...others.filter((part) => !known(part))],
      found,
    ),
  ];
  const failing = async (count: number) => {
    const there = new Set(arrivals.slice(0, count));
    const errors = errorsOf(
      await Compiler.compile(
        rest.flatMap((part) => (there.has(part) ? [unitOf(part)] : [])),
        state,
      ),
    );

    return errors.some((error) => error.message === message) ? errors : null;
  };
  // Fewer cells than `least` compile, and `most` do not.
  let least = victim.length;
  let most = arrivals.length;
  let errors: ReadonlyArray<Compiler.Diagnostic> = [];
  // Usually only the last cell is new.
  let next = arrivals.length - 1;

  while (least < most - 1) {
    const failed = await failing(next);

    if (failed === null) {
      least = next;
    } else {
      most = next;
      errors = failed;
    }
    next = Math.floor((least + most) / 2);
  }
  const part = arrivals[most - 1];

  if (part === undefined) {
    throw new Error("A program without cells cannot fail");
  }

  return { part, errors };
}

/** What the compiler found in a cell, in the protocol's form. */
function diagnostic(
  found: Compiler.Diagnostic,
  code: string,
  hint: string | null,
): Graph.Diagnostic {
  const line = code.split("\n")[found.line - 1];
  const start =
    line === undefined
      ? null
      : { line: found.line - 1, character: character(line, found.col) };
  const word = /^(?:\w+|[^\w\s]+)/.exec(line?.slice(start?.character ?? 0) ?? "")?.[0];
  const length = found.len ?? Math.max(1, word?.length ?? 1);
  const message = [found.message, found.help, hint]
    .filter((text) => text !== undefined && text !== null && text !== "")
    .join(". ");

  return {
    source: "cpp",
    kind: "compile-error",
    severity: found.severity === "error" ? "error" : "warning",
    message: message.charAt(0).toUpperCase() + message.slice(1),
    range:
      start === null
        ? null
        : { start, end: { line: start.line, character: start.character + length } },
    related: found.notes.flatMap((note) =>
      note.file === null || note.file === found.file
        ? []
        : [
            {
              cell_id: Protocol.Schemas.CellId.make(note.file),
              range: null,
              message: note.message,
            },
          ],
    ),
  };
}

/** For a cell that declares a live value with `mori.live`, as JavaScript and Lua do. */
const liveHint =
  "Declare a live value with slider(label, min, max, start, step), toggle(label, start) or input(label, start)";

/** Compiles `parts`, in any order, over the places in `state`. */
export async function assemble(
  parts: ReadonlyArray<Part>,
  state: Uint8Array,
): Promise<Assembly> {
  const errors = new Map<string, ReadonlyArray<Graph.Diagnostic>>();
  const skipped = new Set<string>();
  const owner = owners(parts);
  const asked = membersOf(parts).map(unitOf);
  const found = new Map<string, Set<string>>();
  let rest = membersOf(parts).filter(({ cell }) => cell.error === null);

  for (const { id, cell } of parts) {
    if (cell.error !== null) {
      errors.set(id, [cell.error]);
    }
  }
  for (const part of parts) {
    if (isWaiting(part)) {
      skipped.add(part.id);
    }
  }

  for (;;) {
    // Dependencies come first in the order, so one pass finds everything a broken cell stops.
    rest = rest.filter(({ id, cell }) => {
      const stopped = cell.reads.some((name) => {
        const from = owner.get(name);

        return (
          from !== undefined && from !== id && (errors.has(from) || skipped.has(from))
        );
      });

      if (stopped) {
        skipped.add(id);
      }

      return !stopped;
    });
    const units = rest.map(unitOf);

    if (units.length === 0) {
      return { build: null, asked, units, errors, skipped };
    }
    const outcome = await Compiler.compile(units, state);

    if (outcome.kind === "built") {
      const read = new Set(outcome.facts.cells.map(({ id }) => id));
      const lost = rest.findIndex(({ id }) => !read.has(id));
      const open = rest[lost - 1];

      // The compiler skips the body of a template to its semicolon, also into the next cell.
      if (open !== undefined) {
        const lines = open.code.trimEnd().split("\n");

        errors.set(open.id, [
          diagnostic(
            {
              file: open.id,
              line: lines.length,
              col: Buffer.byteLength(lines.at(-1) ?? "") + 1,
              severity: "error",
              message: "expected ';'",
              notes: [],
            },
            open.code,
            null,
          ),
        ]);
        rest = rest.filter(({ id }) => id !== open.id);
        continue;
      }
      if (proven.size > enough) {
        proven.clear();
      }
      for (const { version } of units) {
        proven.add(version);
      }
      learn(outcome.facts);

      // What was learned can change the order in which the same cells are asked for.
      return {
        build: outcome,
        asked: membersOf(parts).map(unitOf),
        units,
        errors,
        skipped,
      };
    }
    // A name that is not there yet can belong to a cell further down.
    let moved = false;

    for (const { file, message } of outcome.diagnostics) {
      const name = /undeclared identifier '(\w+)'|unknown type name '(\w+)'/i.exec(
        message,
      );
      const from = owner.get(name?.[1] ?? name?.[2] ?? "");
      const needs = found.get(file ?? "") ?? new Set();
      const places = rest.map(({ id }) => id);

      if (
        file !== null &&
        from !== undefined &&
        places.indexOf(from) > places.indexOf(file) &&
        !needs.has(from) &&
        found.get(from)?.has(file) !== true
      ) {
        found.set(file, needs.add(from));
        moved = true;
      }
    }
    if (moved) {
      const left = new Set(rest.map(({ id }) => id));

      rest = membersOf(parts, found).filter(({ id }) => left.has(id));
      continue;
    }
    const wrong = new Map<string, Array<Graph.Diagnostic>>();

    for (const found of outcome.diagnostics) {
      const part = rest.find(({ id }) => id === found.file);

      if (part === undefined || found.severity !== "error") {
        continue;
      }
      // A type in quotes can be const in any error about a value of another cell.
      const isWrite = /\bconst\b|read-only/.test(
        found.message.replaceAll(/'(?!const')[^']*'/g, ""),
      );
      const foreign = part.cell.reads.find((name) => {
        const from = owner.get(name);

        return (
          isWrite &&
          from !== undefined &&
          from !== part.id &&
          new RegExp(`\\b${name}\\b`).test(part.code.split("\n")[found.line - 1] ?? "")
        );
      });
      const list = wrong.get(part.id) ?? [];
      const hint =
        foreign !== undefined
          ? `Another cell defines ${foreign}, so this one can only read it. Change it there, or change a copy`
          : /undeclared identifier 'mori'/i.test(found.message)
            ? liveHint
            : null;

      list.push(diagnostic(found, part.code, hint));
      wrong.set(part.id, list);
    }
    const fresh = rest.filter((part) => !proven.has(unitOf(part).version));
    const fails = async (id: string, among: ReadonlyArray<Part>) =>
      errorsOf(await Compiler.compile(among.map(unitOf), state)).some(
        ({ file }) => file === id,
      );
    /** The cell that makes others fail, with the error that shows it. */
    let breaker: { readonly part: Part; readonly error: Compiler.Diagnostic } | null =
      null;

    for (const id of wrong.keys()) {
      // Nothing else is new, so the compiler is right.
      if (fresh.length === 1 && fresh[0]?.id === id) {
        continue;
      }
      const needed = neededBy(id, rest, owner, found);
      const mentions = needed.find((part) => part.id === id)?.cell.mentions;
      const macros = needed.filter(
        (part) =>
          part.id !== id && part.cell.macros.some((name) => mentions?.has(name)),
      );
      const [macro] = macros;

      if (needed.length < rest.length && !(await fails(id, needed))) {
        wrong.delete(id);
      } else if (
        macro !== undefined &&
        !(await fails(
          id,
          needed.filter((part) => !macros.includes(part)),
        ))
      ) {
        // The cell means something else by the name of a macro, and is right without it.
        const error = errorsOf(outcome).find(({ file }) => file === id);

        wrong.delete(id);
        breaker ??= error === undefined ? null : { part: macro, error };
      }
    }
    if (wrong.size === 0) {
      const [first] = errorsOf(outcome);
      const message = first?.message ?? "The C++ compiler failed";
      const { part, errors: said } =
        breaker === null
          ? await culprit(
              rest,
              found,
              message,
              state,
              first?.file ? neededBy(first.file, rest, owner, found) : [],
            )
          : { part: breaker.part, errors: [] };
      const error = breaker?.error ?? first;
      const own = said.filter(({ file }) => file === part.id);
      const elsewhere = rest.some(({ id }) => id === error?.file && id !== part.id);
      const others = rest.filter(({ id }) => id !== part.id);

      if (
        elsewhere &&
        others.some(({ cell }) =>
          cell.defs.some((name) => part.cell.defs.includes(name)),
        )
      ) {
        // The graph already says that two cells define the name.
        skipped.add(part.id);
        rest = others;
        continue;
      }
      const general: Compiler.Diagnostic = {
        file: null,
        line: 0,
        col: 0,
        severity: "error",
        message:
          elsewhere && error !== undefined
            ? `This cell breaks another one: ${error.message}`
            : message,
        notes:
          elsewhere && error !== undefined
            ? [{ ...error, message: "The compiler stopped here" }]
            : [],
      };

      wrong.set(
        part.id,
        (own.length > 0 ? own : [general]).map((item) =>
          diagnostic(item, part.code, null),
        ),
      );
    }
    for (const [id, list] of wrong) {
      errors.set(id, list);
    }
    rest = rest.filter(({ id }) => !wrong.has(id));
  }
}

/** Reads the cells of a document as the compiler understood them. */
export function readings(
  parts: ReadonlyArray<Part>,
  { build, errors }: Assembly,
): Map<string, Reader.Cell> {
  const found = new Map<string, Reader.Cell>();
  const macros = new Map(
    parts.flatMap(({ id, cell }) => cell.macros.map((name) => [name, id] as const)),
  );
  const index = new Map(build?.facts.cells.map(({ id }, at) => [id, at]));
  /**
   * The one name that each import defines, by its place in the program. The type of its
   * rows is part of the value, and no run ever binds the type by itself.
   */
  const imported = new Map(
    parts.flatMap(({ id, cell }) =>
      cell.form?.kind === "load" ? [[index.get(id), cell.form.name] as const] : [],
    ),
  );

  for (const { id, cell } of parts) {
    const at = index.get(id);

    if (build === null || at === undefined) {
      found.set(id, {
        ...cell,
        error: errors.get(id)?.[0] ?? null,
        findings: errors.get(id)?.slice(1),
      });
      continue;
    }
    const { facts } = build;
    const own = imported.get(at);
    const defs =
      own === undefined
        ? [
            ...new Set([
              ...cell.macros,
              ...facts.definitions.flatMap((definition) =>
                definition.cell === at ? [definition.name] : [],
              ),
            ]),
          ]
        : [own];
    const reads = new Set(
      facts.uses.flatMap(([user, from, name]) =>
        user === at ? [imported.get(from) ?? name] : [],
      ),
    );

    for (const name of cell.mentions) {
      if (macros.has(name) && macros.get(name) !== id) {
        reads.add(name);
      }
    }
    for (const [caller, called] of facts.calls) {
      // An operator or a specialization is used without its cell being named.
      const provider = facts.definitions.find(
        (definition) => definition.cell === called,
      );

      if (caller === at && provider !== undefined) {
        reads.add(imported.get(called) ?? provider.name);
      }
    }
    found.set(id, {
      ...cell,
      defs,
      reads: [...reads],
      findings: facts.changes.flatMap(([changer, from, name, through]) => {
        const other = facts.cells[from]?.id;

        return changer !== at || other === undefined
          ? []
          : [
              {
                source: "cpp",
                kind: "changes-other-cell",
                severity: "warning",
                message: `This cell changes ${name}, which another cell defines, through ${through}. Cells that read ${name} do not run again for it`,
                range: null,
                related: [
                  {
                    cell_id: Protocol.Schemas.CellId.make(other),
                    range: null,
                    message: `Defines ${name}`,
                  },
                ],
              } satisfies Graph.Diagnostic,
            ];
      }),
    });
  }

  return found;
}
